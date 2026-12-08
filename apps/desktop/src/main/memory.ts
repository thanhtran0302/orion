/**
 * Mémoire d'un agent, sur le serveur : `$HERMES_HOME/memories/MEMORY.md` (ses notes) et `USER.md` (ce qu'il sait de
 * l'utilisateur), entrées séparées par « \n§\n ». Un agent sans profil dédié partage celle de l'agent Hermes par défaut.
 *
 * Hermes n'a pas d'API pour la mémoire. Le service du serveur la lit par le tableau de bord de Hermes (fonction
 * « memory », apps/sync/src/memory.ts) : en moins d'une seconde, sans faire travailler l'agent. Sans lui, Orion fait
 * lancer une commande à l'agent dans une session à part, puis récupère le résultat exact de l'outil par l'API des
 * sessions : rien n'est recopié par le modèle. Ce chemin ne marche plus quand le terminal de l'agent est dans le bac à
 * sable, qui ne voit pas les fichiers de Hermes. Les changements passent par l'outil `memory` de l'agent, qui verrouille
 * et vérifie les fichiers. La session temporaire est supprimée ensuite.
 */
import { MASTER_ID, type AgentMemory, type ImportedFact, type ImportResult, type ImportSort, type ImportSource, type MemoryChange } from "../shared/types";
import type { MemoryEntry, MemoryJournalRow, MemoryNoteItem } from "../shared/types";
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findSecret, intrudersOf, parseImport, planOf, restDocument, restOf, sortFacts } from "../shared/memoryImport";
import type { HermesClient, SessionMessage } from "./hermes";
import { json, quietTask } from "./quiet";
import { fetchService, serviceHas } from "./sync";
import { sortImport, undoWrite, writeImport, type Current, type WriteDeps } from "./memoryImport";
import { deleteDocument, keepNote } from "./documents";
import { allConversations, scheduleSave } from "./conversations";
import { setPreferences } from "./preferences";
import { usage } from "./runs";

const DELIMITER = "\n§\n";
/** Limites par défaut de Hermes (section `memory` de sa configuration). */
const LIMITS = { memory: 2200, user: 1375 };
/** Dernière mémoire lue, par profil ("" : l'agent Hermes par défaut), pour l'afficher tout de suite. En RAM seulement. */
const cache = new Map<string, AgentMemory>();
/** Lectures en cours, par profil : deux demandes simultanées partagent la même tâche. */
const reading = new Map<string, Promise<AgentMemory>>();

export function cachedMemory(profile?: string): AgentMemory | undefined {
  return cache.get(profile ?? "");
}

const BEGIN = "ORION_MEMORY_BEGIN";
const END = "ORION_MEMORY_END";
const READ_COMMAND = `python -c "import os,json; h=os.environ.get('HERMES_HOME') or os.path.expanduser('~/.hermes'); d=os.path.join(h,'memories'); r=lambda f: open(os.path.join(d,f),encoding='utf-8-sig').read() if os.path.exists(os.path.join(d,f)) else ''; print('${BEGIN}'+json.dumps({'memory': r('MEMORY.md'), 'user': r('USER.md')})+'${END}')"`;

const READ_STEP = `Lance exactement cette commande avec ton terminal, une seule fois, sans rien changer :\n\n${READ_COMMAND}`;

export function readMemory(client: HermesClient, kind: AgentMemory["kind"]): Promise<AgentMemory> {
  const key = client.profile ?? "";
  const pending = reading.get(key);
  if (pending) return pending;
  const raw = serviceHas("memory") ? fromService(client.profile) : quietTask(client, READ_STEP).then(memoryIn);
  const read = raw.then((files) => remember(key, shaped(files, kind))).finally(() => reading.delete(key));
  reading.set(key, read);
  return read;
}

/** Les deux fichiers, lus par le service du serveur. */
async function fromService(profile?: string): Promise<RawMemory> {
  let res: Response;
  try {
    // Avec l'historique (ticket #19) : les souvenirs datés et les dernières lignes.
    const query = [...(profile ? [`profile=${encodeURIComponent(profile)}`] : []), ...(serviceHas("memory-journal") ? ["journal=1"] : [])];
    res = await fetchService(`/memory${query.length ? `?${query.join("&")}` : ""}`, { signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error("La mémoire n'a pas pu être lue. Vérifie ta connexion à Internet.");
  }
  const data = (await res.json().catch(() => null)) as ServiceMemory | null;
  if (!res.ok || !data) throw new Error(data?.error?.message ?? "La mémoire n'a pas pu être lue. Réessaie dans un instant.");
  return rawOf(data);
}

function remember(key: string, memory: AgentMemory): AgentMemory {
  cache.set(key, memory);
  return memory;
}

/** Ajoute ou retire un souvenir, puis relit la mémoire : par le service, sinon dans la même tâche. */
export async function changeMemory(client: HermesClient, change: MemoryChange, kind: AgentMemory["kind"]): Promise<AgentMemory> {
  const target = change.target === "user" ? "user" : "memory";
  const text = change.text.trim();
  if (!text) throw new Error("Écris d'abord le souvenir.");
  if (text.length > LIMITS[target]) throw new Error("Ce souvenir est trop long.");
  // Avec l'historique (ticket #19) : le service fait le changement et le note (« Toi, depuis la fiche ») ; ce que tu
  // retires, aucun agent ne le remet.
  if (serviceHas("memory-journal")) {
    const path = change.action === "add" ? "/memory/add" : "/memory/remove";
    const files = await postMemory(path, { profile: client.profile ?? "", target, text, ...(change.action === "remove" ? { deny: true } : {}) }, "Ce changement n'a pas pu être fait. Réessaie.");
    if (change.action === "remove") staleDenied(client.profile ?? "");
    return remember(client.profile ?? "", shaped(files, kind));
  }
  const call =
    change.action === "add" ? { target, action: "add", content: text } : { target, action: "remove", old_text: text };
  const service = serviceHas("memory");
  const step = `Appelle une seule fois ton outil memory, avec exactement ces paramètres :\n\n${JSON.stringify(call)}`;
  const messages = await quietTask(client, service ? step : `1. ${step}\n\n2. Ensuite, ${READ_STEP.charAt(0).toLowerCase()}${READ_STEP.slice(1)}`);
  const result = messages.findLast((m) => m.role === "tool" && m.tool_name === "memory");
  if (!result) throw new Error("L'agent n'a pas modifié sa mémoire. Réessaie dans un instant.");
  const outcome = json(String(result.content ?? "")) as { success?: boolean; error?: string } | null;
  if (outcome?.success === false) {
    const full = /limit|full|exceed|capacity/i.test(outcome.error ?? "");
    throw new Error(full ? "Sa mémoire est pleine : retire d'abord un souvenir." : "Ce changement n'a pas pu être fait. Réessaie.");
  }
  const files = service ? await fromService(client.profile) : memoryIn(messages);
  return remember(client.profile ?? "", shaped(files, kind));
}

/** Les deux fichiers ; avec la fonction « memory-journal » du service, les souvenirs datés et l'historique (ticket #19). */
type RawMemory = { memory: string; user: string; entries?: MemoryEntry[]; journal?: MemoryJournalRow[] };

function shaped(files: RawMemory, kind: AgentMemory["kind"]): AgentMemory {
  return { memory: entries(files.memory), user: entries(files.user), kind, limits: LIMITS, ...(files.entries ? { entries: files.entries } : {}), ...(files.journal ? { journal: files.journal } : {}) };
}

/** La mémoire lue par la commande, dans les résultats d'outils de la session. */
function memoryIn(messages: SessionMessage[]): RawMemory {
  for (const message of messages.toReversed()) {
    if (message.role !== "tool") continue;
    const found = extract(String(message.content ?? ""));
    if (found) return found;
  }
  throw new Error("L'agent n'a pas réussi à ouvrir sa mémoire. Réessaie dans un instant.");
}

/** Le contenu des deux fichiers, entre les marqueurs de la commande (la sortie du terminal est elle-même en JSON). */
function extract(content: string): RawMemory | null {
  const wrapped = json(content) as { output?: unknown } | null;
  const output = typeof wrapped?.output === "string" ? wrapped.output : content;
  const start = output.indexOf(BEGIN);
  const end = output.indexOf(END, start);
  if (start < 0 || end < 0) return null;
  const data = json(output.slice(start + BEGIN.length, end)) as { memory?: unknown; user?: unknown } | null;
  if (!data) return null;
  return { memory: String(data.memory ?? ""), user: String(data.user ?? "") };
}

function entries(raw: string): string[] {
  return raw
    .split(DELIMITER)
    .map((e) => e.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------- Importer sa mémoire (ticket #43)

/**
 * L'import en cours, en RAM : d'où vient la réponse, la mémoire lue avant le tri (le garde-fou contre la relecture de
 * fond de Hermes) et les lignes collées, pour reconnaître ce qu'elle aurait écrit d'elle-même. Le texte collé, lui,
 * n'est gardé nulle part.
 */
let importing: { source: ImportSource; before: Current; pasted: string[] } | null = null;
/** Ce que coûte le tri reste 5 semaines, comme une question à côté (aside.ts). */
const USAGE_KEPT_MS = 35 * 24 * 3600_000;

/** La mémoire générale, relue maintenant (par le service, sinon par une tâche discrète), et gardée pour la fiche. */
async function currentMemory(client: HermesClient): Promise<Current> {
  const files = serviceHas("memory") ? await fromService(client.profile) : memoryIn(await quietTask(client, READ_STEP));
  const memory = remember(client.profile ?? "", shaped(files, "general"));
  return { user: memory.user, memory: memory.memory };
}

/** Sans le service, la tâche qui écrit relit aussi la mémoire, dans la foulée. */
function writeDeps(client: HermesClient): WriteDeps {
  const read = () => currentMemory(client);
  if (serviceHas("memory")) return { read };
  return { read, readStep: READ_STEP, readFrom: (messages) => (({ user, memory }) => ({ user, memory }))(shaped(memoryIn(messages), "general")) };
}

/** Orion sait déjà quelque chose de toi (la carte d'accueil). null : on ne peut pas le savoir sans faire travailler l'agent. */
export async function knowsYou(client: () => HermesClient): Promise<boolean | null> {
  const known = cachedMemory();
  if (known) return known.user.length > 0;
  if (!serviceHas("memory")) return null;
  try {
    return (await readMemory(client(), "general")).user.length > 0;
  } catch {
    return null;
  }
}

/** Lit la réponse collée, relit la mémoire, puis la fait trier par Orion ; s'il n'y arrive pas, les règles seules. */
export async function sortPasted(client: HermesClient, source: ImportSource, raw: string): Promise<ImportSort> {
  const facts = parseImport(raw);
  const known = cachedMemory();
  const before = await currentMemory(client).catch((): Current => (known ? { user: known.user, memory: known.memory } : { user: [], memory: [] }));
  importing = { source, before, pasted: facts.filter((f) => !findSecret(f.text)).map((f) => f.text) };
  const base = { current: before, limits: LIMITS, documents: serviceHas("documents") };
  if (!facts.length) return { ...base, facts, sortedBy: "rules" };
  const today = new Date();
  const proposed = await sortImport(client, facts, before, LIMITS, { today, spent: spentOnImport });
  if (proposed) importing.pasted.push(...proposed.map((f) => f.text));
  return { ...base, facts: sortFacts(proposed ?? facts, before, LIMITS, today, proposed ? "orion" : "rules"), sortedBy: proposed ? "orion" : "rules" };
}

/** « Faire tenir » : Orion raccourcit les lignes cochées pour qu'elles tiennent dans la place qui reste. */
export async function fitImport(client: HermesClient, facts: ImportedFact[]): Promise<ImportedFact[]> {
  const known = cachedMemory();
  const current = importing?.before ?? (known ? { user: known.user, memory: known.memory } : { user: [], memory: [] });
  const fitted = await sortImport(client, facts, current, LIMITS, { today: new Date(), fit: true, spent: spentOnImport });
  if (!fitted) throw new Error("Orion n'a pas pu raccourcir ces souvenirs. Réessaie, ou décoche quelques lignes.");
  importing?.pasted.push(...fitted.map((f) => f.text));
  return fitted;
}

/**
 * « Ajouter » : relit la mémoire juste avant (le garde-fou), puis ajoute en une tâche les lignes cochées qui tiennent,
 * en retirant ce que la relecture de fond aurait pris d'elle-même. Le reste va dans un document si `keepRest` et si le
 * service garde les documents. Avec l'écriture par le service (ticket #20), une route remplacera la tâche discrète.
 */
export async function applyImport(client: HermesClient, facts: ImportedFact[], keepRest: boolean): Promise<ImportResult> {
  const session = importing;
  const before = session?.before ?? { user: [], memory: [] };
  const now = await currentMemory(client).catch(() => before);
  // Rien de secret ne part, même corrigé à la main.
  const safe = facts.map((f) => (f.target !== "skip" && findSecret(f.text) ? { ...f, target: "skip" as const, reason: "secret" as const, checked: false } : f));
  const plan = planOf(safe, now, LIMITS);
  const adds = [...plan.add.user, ...plan.add.memory].map((f) => ({ id: f.id, target: f.target as "user" | "memory", text: f.text }));
  const keep = { user: plan.add.user.map((f) => f.text), memory: plan.add.memory.map((f) => f.text) };
  const intruders = session ? intrudersOf(before, now, session.pasted, keep) : [];
  const written = adds.length || intruders.length ? await writeImport(client, adds, intruders, writeDeps(client)) : { added: [], refused: [], missing: [], removed: 0, after: now };
  remember(client.profile ?? "", { ...written.after, kind: "general", limits: LIMITS });
  const result: ImportResult = {
    added: written.added.map(({ target, text }) => ({ target, text })),
    refused: written.refused,
    missing: written.missing,
    intruders: written.removed,
  };
  const rest = restOf(safe, plan.overflow).filter((f) => !written.refused.includes(f.id));
  if (keepRest && rest.length && serviceHas("documents")) {
    const doc = restDocument(session?.source ?? "other", rest, new Date());
    try {
      const kept = await keepNote(doc.name, doc.text, { category: "Autre", description: doc.description });
      result.document = { id: kept.id, name: kept.name.replace(/\.md$/, "") };
    } catch (e) {
      console.warn("Import de mémoire : le reste n'a pas été gardé :", (e as Error).message);
    }
  }
  if (result.added.length) setPreferences({ memoryImport: { state: "done", at: Date.now(), ...(session ? { source: session.source } : {}) } });
  return result;
}

/** « Annuler l'import » : retire ce qui vient d'être ajouté, et le document du reste. */
export async function undoImport(client: HermesClient, result: ImportResult): Promise<void> {
  const after = await undoWrite(client, result.added, writeDeps(client));
  remember(client.profile ?? "", { ...after, kind: "general", limits: LIMITS });
  if (result.document) await deleteDocument(result.document.id).catch((e: Error) => console.warn("Import de mémoire : document non retiré :", e.message));
}

/**
 * Ce qu'a coûté le tri compte dans l'utilisation de la semaine, au nom d'Orion, comme une question à côté : dans la
 * conversation avec Orion (ou la plus récente). Sans aucune conversation, il n'est pas compté.
 */
function spentOnImport(raw: unknown): void {
  const spent = usage(raw);
  if (!spent) return;
  const conversations = allConversations();
  const home = conversations.find((c) => c.kind === "direct" && c.agentIds[0] === MASTER_ID) ?? conversations.toSorted((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!home) return;
  const now = Date.now();
  home.asideUsage = [...(home.asideUsage ?? []).filter((u) => now - u.at < USAGE_KEPT_MS), { at: now, usage: spent }];
  scheduleSave();
}

// ---------------------------------------------------------------- L'historique de la mémoire de Hermes (ticket #19)

/**
 * Avec la fonction « memory-journal », le service tient l'historique de la mémoire de Hermes (Orion, profils dédiés) :
 * il compare la mémoire au début et à la fin de chaque run, défait ce qu'a ajouté une tâche arrêtée, retient au plus un
 * cinquième d'oublis d'un coup, et retire ce que l'utilisateur avait retiré (apps/sync/src/memoryJournal.ts). L'app lit
 * l'historique avec la mémoire, l'annule ou retire un souvenir par ses routes, et reçoit les lignes d'une réponse dans
 * une fiche `memoryNote` écrite par le service seul.
 */
type ServiceMemory = { memory?: unknown; user?: unknown; entries?: unknown; journal?: unknown; error?: { message?: string } };

function rawOf(data: ServiceMemory): RawMemory {
  return {
    memory: String(data.memory ?? ""),
    user: String(data.user ?? ""),
    ...(Array.isArray(data.entries) ? { entries: data.entries as MemoryEntry[] } : {}),
    ...(Array.isArray(data.journal) ? { journal: data.journal as MemoryJournalRow[] } : {}),
  };
}

async function postMemory(path: string, body: object, failure: string): Promise<RawMemory> {
  if (!serviceHas("memory-journal")) throw new Error("Mets Orion à jour sur ton serveur pour annuler un changement de cette mémoire.");
  let res: Response;
  try {
    res = await fetchService(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new Error("Pas de connexion à ton serveur. Réessaie dans un instant.");
  }
  const data = (await res.json().catch(() => null)) as ServiceMemory | null;
  if (!res.ok || !data) throw new Error(data?.error?.message ?? failure);
  return rawOf(data);
}

/** « Annuler » une ligne de l'historique de la mémoire de Hermes : le service fait l'inverse et le note. */
export async function undoHermesMemory(client: HermesClient, journalId: string, kind: AgentMemory["kind"]): Promise<AgentMemory> {
  const files = await postMemory(`/memory/journal/${encodeURIComponent(journalId)}/undo`, { profile: client.profile ?? "" }, "Ce changement n'a pas pu être annulé. Réessaie.");
  return remember(client.profile ?? "", shaped(files, kind));
}

/** « Retirer » (ou « Oublier ») un souvenir de la mémoire de Hermes ; `deny` : aucun agent ne le remettra. */
export async function removeHermesMemory(client: HermesClient, entryId: string, deny: boolean, kind: AgentMemory["kind"]): Promise<AgentMemory> {
  const entry = cachedMemory(client.profile)?.entries?.find((e) => e.id === entryId);
  if (!entry) throw new Error("Ce souvenir n'est plus là. Actualise sa mémoire.");
  const files = await postMemory("/memory/remove", { profile: client.profile ?? "", target: entry.target, text: entry.text, deny }, "Ce souvenir n'a pas pu être retiré. Réessaie.");
  const memory = remember(client.profile ?? "", shaped(files, kind));
  if (deny) staleDenied(client.profile ?? "");
  return memory;
}

/** Ce que l'utilisateur a retiré, par profil, pour la consigne : relu au plus toutes les 5 minutes, en arrière-plan. */
const denied = new Map<string, { at: number; texts: string[] }>();
const DENIED_MS = 5 * 60_000;

/**
 * Un souvenir vient d'être retiré : la liste se relit à la prochaine consigne, qui garde d'ici là celle d'avant. L'effacer
 * faisait partir la tâche suivante sans aucune liste (ni ce souvenir, ni les anciens), le temps de la relire.
 */
function staleDenied(profile: string): void {
  const known = denied.get(profile);
  if (known) known.at = 0;
}

export function deniedNotes(profile?: string): string {
  if (!serviceHas("memory-journal")) return "";
  const key = profile ?? "";
  const known = denied.get(key);
  if (!known || Date.now() - known.at > DENIED_MS) {
    denied.set(key, { at: Date.now(), texts: known?.texts ?? [] });
    void fetchService(`/memory/denied${key ? `?profile=${encodeURIComponent(key)}` : ""}`, { signal: AbortSignal.timeout(20_000) })
      .then((res) => (res.ok ? (res.json() as Promise<{ items?: { text?: unknown }[] }>) : null))
      .then((data) => {
        // Un secret retiré (un code, un mot de passe) ne repart pas dans la consigne, sinon le modèle le relirait à chaque
        // tâche : le service retire de toute façon ce qui serait réappris (apps/sync/src/memoryJournal.ts).
        if (data && Array.isArray(data.items)) denied.set(key, { at: Date.now(), texts: data.items.map((i) => String(i.text ?? "")).filter((t) => t && !findSecret(t)).slice(0, 20) });
      })
      .catch(() => {});
  }
  const texts = known?.texts ?? [];
  return texts.length ? `Ne retiens plus ces informations, l'utilisateur les a retirées de ta mémoire : ${texts.map((t) => `« ${t} »`).join(" ; ")}.` : "";
}

/** Les lignes d'une réponse, écrites par le service (fiches `memoryNote`), gardées sur l'appareil : les 500 dernières. */
const notesFile = () => join(app.getPath("userData"), "memory-notes.json");
let notes: Record<string, { items: MemoryNoteItem[]; at: number }> | null = null;
const NOTES_KEPT = 500;

function loadNotes(): Record<string, { items: MemoryNoteItem[]; at: number }> {
  if (!notes) {
    try {
      notes = JSON.parse(readFileSync(notesFile(), "utf8")) as Record<string, { items: MemoryNoteItem[]; at: number }>;
    } catch {
      notes = {};
    }
  }
  return notes;
}

const noteListeners = new Set<(messageId: string) => void>();

/** L'interface suit : les lignes sous cette réponse. */
export function onMemoryNotes(listener: (messageId: string) => void): () => void {
  noteListeners.add(listener);
  return () => noteListeners.delete(listener);
}

export function memoryNoteOf(messageId: string): MemoryNoteItem[] | null {
  return loadNotes()[messageId]?.items ?? null;
}

/** Synchro : la fiche `memoryNote` d'une réponse (`null` : supprimée). Renvoie vrai si quelque chose a changé. */
export function putMemoryNote(messageId: string, data: { items?: unknown } | null, at: number): boolean {
  const all = loadNotes();
  if (!data) {
    if (!(messageId in all)) return false;
    delete all[messageId];
  } else {
    all[messageId] = { items: (Array.isArray(data.items) ? data.items : []) as MemoryNoteItem[], at };
    const ids = Object.keys(all);
    if (ids.length > NOTES_KEPT) for (const id of ids.toSorted((a, b) => all[a].at - all[b].at).slice(0, ids.length - NOTES_KEPT)) delete all[id];
  }
  const tmp = notesFile() + ".tmp";
  writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
  renameSync(tmp, notesFile());
  for (const listener of noteListeners) listener(messageId);
  return true;
}
