/**
 * L'historique de la mémoire de Hermes (ticket #19) : celle d'Orion (`memories/MEMORY.md` et `USER.md` du profil par
 * défaut) et celle des profils dédiés. L'outil `memory` de l'agent écrit tout de suite sur le disque, sans date, sans
 * dire qui, sans historique : le service compare la mémoire au début et à la fin de chaque run qu'il voit, et tient
 * l'historique dans Postgres (tables `memory_journal` et `memory_denied`), hors de portée de l'agent.
 *
 * - **Au départ d'un run** (`memoryBefore`) : une photo des deux fichiers, par le tableau de bord (memory.ts). Les runs
 *   des conversations directes (watch.ts, quand l'app demande le suivi) et ceux des tours de groupe (groups.ts).
 * - **À la fin** (`memoryAfter`) : on relit, on compare les entrées (texte normalisé), une ligne par ajout, retrait ou
 *   remplacement (une entrée remplacée garde sa place dans le fichier). Ce que l'agent a changé avec son terminal plutôt
 *   qu'avec son outil est attrapé de la même façon.
 *   - Run arrêté, échoué ou interrompu, sans autre run du même profil pendant ce temps : ce qu'il a **ajouté** est
 *     retiré (lignes `reverted`), et la ligne sous la réponse dit « Rien n'a été retenu : la tâche a été arrêtée ». Ses
 *     retraits restent (l'historique permet de les annuler). Avec un autre run en même temps : on garde tout, et on le dit.
 *   - Garde-fou : au plus un cinquième des entrées oubliées d'un coup (une seule sous cinq) ; les suivantes sont remises.
 *   - Un ajout que l'utilisateur avait retiré (`memory_denied`), ou qui ressemble à un secret, est retiré aussitôt.
 * - **Les lignes sous la réponse** : une fiche `memoryNote` écrite par le service seul (comme `document`), `id` = le
 *   message, `parent` = la conversation, `data: { items, profile }`. L'appareil mène le message pendant le run : y
 *   écrire ferait perdre l'une des deux écritures. Les vieilles apps ignorent cette sorte de fiche.
 * - **Écrire** (défaire, annuler, retirer, ajouter depuis la fiche) passe par l'outil `memory` de l'agent, dans une
 *   tâche jetable : il verrouille et vérifie les fichiers. Puis on relit, et chaque changement doit y être.
 *
 * Limites connues : deux runs du même profil qui se chevauchent, le premier qui finit prend les changements de l'autre ;
 * un changement fait par une tâche discrète de l'app (une app sans cette fonction) pendant un run lui est attribué.
 */
import { createHash, randomUUID } from "node:crypto";
import { keyFor } from "./auth.ts";
import { addMemoryJournalRows, allowMemory, deniedMemory, denyMemory, force, memoryJournalOf, memoryJournalRow, markUndone, record, type MemoryJournalRow } from "./db.ts";
import { SERVICE_DEVICE } from "./groups.ts";
import { Hermes, HERMES_URL } from "./hermes/api.ts";
import { memoryAvailable, MemoryError, readMemory, type Memory } from "./memory.ts";

export type Target = "memory" | "user";
export type Lists = Record<Target, string[]>;
export type Change = { target: Target; text: string };
export type Op = Change & { action: "add" | "remove" };
/** Comme l'app (apps/desktop/src/shared/types.ts, `MemoryNoteItem`). */
export type NoteItem = { action: "added" | "updated" | "struck" | "refused" | "denied" | "stopped"; text: string; before?: string; journalId?: string; reason?: "many" | "secret" | "kept" };
export type Outcome = "completed" | "stopped" | "failed";
/** D'où vient un run : la conversation, la réponse, l'agent. */
export type Source = { conversationId?: string; messageId?: string; agentId?: string };

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps | undefined;

export const DELIMITER = "\n§\n";
const TARGETS: Target[] = ["user", "memory"];
/** Les changements du rêve de nuit (facts.ts) : leur `runId` commence ainsi, et l'app les dit « appris la nuit ». */
export const NIGHT_RUN = "night:";
const night = (r: Pick<MemoryJournalRow, "runId">) => (r.runId?.startsWith(NIGHT_RUN) ? { night: true } : {});

export function startMemoryJournal(next: Deps): void {
  deps = next;
}

/** Le service tient l'historique : il lit la mémoire par le tableau de bord (MEMORY_JOURNAL=false le coupe). */
export function memoryJournalAvailable(): boolean {
  return memoryAvailable() && process.env.MEMORY_JOURNAL !== "false";
}

/** Le même souvenir écrit autrement (espaces, casse, accents, puce, point final) : la même empreinte. */
export function identity(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^\s*(?:[-*•·]|\d+[.)])\s+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.!?;…]+$/, "");
}

/** L'identifiant d'un souvenir de Hermes pour l'app : l'empreinte de son texte. */
export const entryIdOf = (target: string, text: string) => `h_${createHash("sha1").update(`${target}:${identity(text)}`).digest("hex").slice(0, 12)}`;

const split = (raw: string) =>
  raw
    .split(DELIMITER)
    .map((e) => e.trim())
    .filter(Boolean);
export const listsOf = (m: Memory): Lists => ({ memory: split(m.memory), user: split(m.user) });

const has = (lists: Lists, c: Change) => lists[c.target].some((t) => identity(t) === identity(c.text));

/** Ce qui ressemble à un secret (mot de passe ou code, numéro de carte, IBAN, clé d'accès) : jamais gardé en mémoire. */
export function looksSecret(text: string): boolean {
  const word = /\b(?:mots? de passe|password|passwd|passcode|mdp|digicode|code (?:pin|secret|confidentiel|d'acc[eè]s|de (?:la )?porte|d'entr[ée]e|wi-?fi|de (?:la )?carte))\b/i;
  if (new RegExp(`${word.source}[^:=\\n]{0,30}[:=]\\s*\\S{3,}`, "i").test(text) || new RegExp(`${word.source}\\s+\\S*\\d\\S*`, "i").test(text)) return true;
  if (/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|\bBearer\s+[\w.~+/-]{16,}/.test(text)) return true;
  if (/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/.test(text)) return true;
  for (const m of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) if (luhn(m[0].replace(/\D/g, ""))) return true;
  return false;
}

function luhn(digits: string): boolean {
  if (digits.length < 13) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

// ---------------------------------------------------------------- Ce qu'un run a changé (sans effet de bord)

export type Planned = {
  /** Les lignes de l'historique, sans identifiant ni date. */
  rows: { action: "added" | "struck" | "updated" | "reverted"; target: Target; text: string; before?: string }[];
  /** Ce qu'il faut écrire pour défaire ou retenir (un retrait de trop remis, un ajout retiré). */
  ops: Op[];
  /** La ligne sous la réponse : `row` renvoie à la ligne d'historique de même rang dans `rows`. */
  notes: (Omit<NoteItem, "journalId"> & { row?: number })[];
};

/**
 * La différence entre la photo du départ et la mémoire de la fin, et ce qu'il faut en faire (voir en tête du fichier).
 * `denied` : les empreintes `cible:texte` de ce que l'utilisateur a retiré.
 */
export function planRun(before: Lists, after: Lists, outcome: Outcome, overlapped: boolean, denied: Set<string>): Planned {
  const plan: Planned = { rows: [], ops: [], notes: [] };
  const updates: { target: Target; before: string; text: string }[] = [];
  const added: Change[] = [];
  const removed: Change[] = [];
  for (const target of TARGETS) {
    const gone = before[target].map((text, i) => ({ text, i })).filter((e) => !has(after, { target, text: e.text }));
    const fresh = after[target].map((text, i) => ({ text, i })).filter((e) => !has(before, { target, text: e.text }));
    // L'outil remplace une entrée à sa place dans le fichier : un retrait et un ajout au même rang, c'est une mise à jour.
    const paired = new Set<number>();
    for (const g of gone) {
      const f = fresh.find((x) => x.i === g.i && !paired.has(x.i));
      if (f) {
        paired.add(f.i);
        updates.push({ target, before: g.text, text: f.text });
      } else removed.push({ target, text: g.text });
    }
    for (const f of fresh) if (!paired.has(f.i)) added.push({ target, text: f.text });
  }
  const push = (row: Planned["rows"][number], note: Omit<NoteItem, "journalId">) => {
    plan.rows.push(row);
    plan.notes.push({ ...note, row: plan.rows.length - 1 });
  };

  if (outcome !== "completed") {
    if (overlapped) {
      for (const c of added) plan.rows.push({ action: "added", ...c });
      for (const u of updates) plan.rows.push({ action: "updated", target: u.target, text: u.text, before: u.before });
      for (const c of removed) plan.rows.push({ action: "struck", ...c });
      if (plan.rows.length) plan.notes.push({ action: "stopped", text: "", reason: "kept" });
      return plan;
    }
    // On défait seulement ce qu'il a ajouté (le texte d'une mise à jour revient à l'ancien) ; ses retraits restent.
    for (const c of added) {
      plan.rows.push({ action: "reverted", ...c });
      plan.ops.push({ action: "remove", ...c });
    }
    for (const u of updates) {
      plan.rows.push({ action: "reverted", target: u.target, text: u.text, before: u.before });
      plan.ops.push({ action: "remove", target: u.target, text: u.text }, { action: "add", target: u.target, text: u.before });
    }
    for (const c of removed) plan.rows.push({ action: "struck", ...c });
    if (added.length || updates.length) plan.notes.push({ action: "stopped", text: "" });
    return plan;
  }

  for (const c of added) {
    if (looksSecret(c.text)) {
      plan.rows.push({ action: "reverted", ...c });
      plan.ops.push({ action: "remove", ...c });
      plan.notes.push({ action: "refused", reason: "secret", text: "" });
    } else if (denied.has(`${c.target}:${identity(c.text)}`)) {
      plan.rows.push({ action: "reverted", ...c });
      plan.ops.push({ action: "remove", ...c });
      plan.notes.push({ action: "denied", text: c.text });
    } else push({ action: "added", ...c }, { action: "added", text: c.text });
  }
  for (const u of updates) push({ action: "updated", target: u.target, text: u.text, before: u.before }, { action: "updated", text: u.text, before: u.before });
  // Le garde-fou : au plus un cinquième des entrées oubliées d'un coup ; les suivantes sont remises.
  let budget = Math.max(1, Math.floor((before.user.length + before.memory.length) / 5));
  for (const c of removed) {
    if (budget-- > 0) push({ action: "struck", ...c }, { action: "struck", text: c.text });
    else {
      plan.ops.push({ action: "add", ...c });
      plan.notes.push({ action: "refused", reason: "many", text: c.text });
    }
  }
  return plan;
}

// ---------------------------------------------------------------- Les runs suivis

type Photo = { profile: string; lists: Promise<Lists | null>; overlapped: boolean };
/** Les runs en cours dont on a la photo du départ, par run. */
const photos = new Map<string, Photo>();

async function read(profile: string): Promise<Lists | null> {
  try {
    return listsOf(await readMemory(profile || undefined));
  } catch {
    return null;
  }
}

/** La photo de la mémoire, à prendre juste avant de lancer un run (son identifiant n'existe pas encore). */
export function photoOf(profile: string): Promise<Lists | null> {
  return memoryJournalAvailable() ? read(profile) : Promise.resolve(null);
}

/** Au départ d'un run : sa photo (déjà prise, ou prise maintenant). Un autre run du même profil en cours : les deux se chevauchent. */
export function memoryBefore(runId: string, profile: string, photo?: Promise<Lists | null>): void {
  if (!memoryJournalAvailable() || photos.has(runId)) return;
  let overlapped = false;
  for (const p of photos.values()) {
    if (p.profile !== profile) continue;
    p.overlapped = true;
    overlapped = true;
  }
  photos.set(runId, { profile, lists: photo ?? read(profile), overlapped });
}

/**
 * Le suivi d'un run s'arrête sans sa fin (repris par un run plus récent, 12 heures passées, Hermes injoignable) : sa
 * photo s'en va. Restée, elle faisait passer tous les runs suivants du profil pour des runs qui se chevauchent.
 */
export function memoryForget(runId: string): void {
  photos.delete(runId);
}

/** Le statut d'un run de Hermes, ou d'une réponse de groupe, dans les mots du journal. */
export function outcomeOf(status: string | undefined): Outcome {
  return status === "completed" || status === "done" ? "completed" : status === "cancelled" || status === "stopped" ? "stopped" : "failed";
}

/** À la fin d'un run : la différence, écrite dans l'historique, défaite si besoin, et les lignes sous la réponse. */
export async function memoryAfter(runId: string, status: string | undefined, source: Source): Promise<void> {
  const photo = photos.get(runId);
  if (!photo) return;
  photos.delete(runId);
  try {
    const before = await photo.lists;
    const after = before && (await read(photo.profile));
    if (!before || !after) return;
    const denied = new Set((await deniedMemory(photo.profile)).map((d) => `${d.target}:${d.identity}`));
    const plan = planRun(before, after, outcomeOf(status), photo.overlapped, denied);
    if (!plan.rows.length && !plan.ops.length) return;
    let kept = false;
    if (plan.ops.length) {
      try {
        await writeMemory(photo.profile, plan.ops);
      } catch (e) {
        // Rien n'a pu être défait : l'historique dit ce qui est vraiment dans la mémoire.
        console.error("Mémoire : impossible de défaire un run :", e instanceof Error ? e.message : e);
        kept = true;
      }
    }
    const now = Date.now();
    const rows: MemoryJournalRow[] = plan.rows.map((r) => ({
      id: `mjh_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      profile: photo.profile,
      target: r.target,
      action: kept && r.action === "reverted" ? (r.before ? "updated" : "added") : r.action,
      text: r.text,
      before: r.before ?? null,
      runId,
      conversationId: source.conversationId ?? null,
      messageId: source.messageId ?? null,
      agentId: source.agentId ?? null,
      at: now,
      undoOf: null,
      undoneAt: null,
    }));
    await addMemoryJournalRows(rows);
    const notes: NoteItem[] = kept
      ? rows.filter((r) => r.action !== "struck").map((r) => ({ action: r.action === "updated" ? "updated" : "added", text: r.text, ...(r.before ? { before: r.before } : {}), journalId: r.id }))
      : plan.notes.map(({ row, ...n }) => (row === undefined ? n : { ...n, journalId: rows[row].id }));
    if (notes.length && source.messageId && source.conversationId) await writeNotes(source.messageId, source.conversationId, photo.profile, notes);
  } catch (e) {
    console.error("Mémoire : historique du run", runId, ":", e instanceof Error ? e.message : e);
  }
}

/** La fiche `memoryNote` de la réponse (plusieurs runs pour une réponse de groupe : leurs lignes s'ajoutent). */
async function writeNotes(messageId: string, conversationId: string, profile: string, items: NoteItem[]): Promise<void> {
  if (!deps) return;
  const { serialize, broadcast } = deps;
  const rev = await serialize(async () => {
    const old = (await record("memoryNote", messageId))?.data as { items?: NoteItem[] } | null | undefined;
    const all = [...(old?.items ?? []), ...items];
    return force(SERVICE_DEVICE, [{ kind: "memoryNote", id: messageId, parent: conversationId, data: { items: all, profile }, at: Date.now() }]);
  });
  broadcast(rev);
}

// ---------------------------------------------------------------- Écrire par l'outil memory de l'agent

const WRITE_RULES =
  "Tu fais une petite tâche technique pour Orion : appelle ton outil memory exactement comme demandé, sans rien changer d'autre ni rien ajouter, puis réponds seulement « Fait. ».";
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
const WRITE_MS = Number(process.env.MEMORY_WRITE_MS ?? 120_000);

export class WriteError extends Error {
  readonly full: boolean;
  constructor(message: string, full = false) {
    super(message);
    this.full = full;
  }
}

/**
 * Fait appeler l'outil memory de l'agent (un appel par changement, dans l'ordre), dans une session jetable, puis relit :
 * chaque changement doit y être. Les photos des autres runs du même profil suivent : ce changement n'est pas le leur.
 */
export async function writeMemory(profile: string, ops: Op[]): Promise<Lists> {
  const client = new Hermes(HERMES_URL, await keyFor(profile || undefined), profile || undefined);
  const session = `orion-memory-${randomUUID().slice(0, 8)}`;
  const lines = ops.map((o) => JSON.stringify(o.action === "add" ? { target: o.target, action: "add", content: o.text } : { target: o.target, action: "remove", old_text: o.text }));
  const how = lines.length > 1 ? `${lines.length} fois, une fois par ligne, dans cet ordre,` : "une seule fois,";
  const text = `Appelle ton outil memory ${how} avec exactement ces paramètres, sans rien changer :\n\n${lines.join("\n")}`;
  let full = false;
  try {
    const run = await client.createRun({ text }, session, randomUUID(), WRITE_RULES);
    if (!run.run_id) throw new WriteError("L'agent n'a pas pu commencer.");
    const deadline = Date.now() + WRITE_MS;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const state = await client.getRun(run.run_id);
      if (state.status && TERMINAL.has(state.status)) break;
      if (state.pending_controls?.length || Date.now() > deadline) {
        await client.stop(run.run_id);
        break;
      }
    }
    const messages = await client.sessionMessages(session, 40).catch(() => []);
    full = messages.some((m) => m.role === "tool" && m.tool_name === "memory" && /limit|full|exceed|capacity|would put memory at/i.test(String(m.content ?? "")));
  } finally {
    setTimeout(() => void client.deleteSession(session).catch(() => {}), 3000);
  }
  const now = await read(profile);
  if (!now) throw new WriteError("La mémoire n'a pas pu être relue.");
  for (const p of photos.values()) {
    if (p.profile !== profile) continue;
    p.lists = p.lists.then((lists) => (lists ? applyOps(lists, ops) : lists));
  }
  const missing = ops.filter((op) => has(now, op) !== (op.action === "add"));
  if (missing.length) throw new WriteError(full ? "Sa mémoire est pleine : retire d'abord un souvenir." : "L'agent n'a pas fait ce changement. Réessaie dans un instant.", full);
  return now;
}

function applyOps(lists: Lists, ops: Op[]): Lists {
  const next: Lists = { memory: [...lists.memory], user: [...lists.user] };
  for (const op of ops) {
    if (op.action === "remove") next[op.target] = next[op.target].filter((t) => identity(t) !== identity(op.text));
    else if (!has(next, op)) next[op.target].push(op.text);
  }
  return next;
}

// ---------------------------------------------------------------- Pour les apps

/** Une ligne de l'historique, dans la forme de l'app (`MemoryJournalRow`). */
function appRow(r: MemoryJournalRow): Record<string, unknown> {
  const by = r.agentId ? { kind: "agent", agentId: r.agentId, ...(r.conversationId ? { conversationId: r.conversationId } : {}), ...(r.messageId ? { messageId: r.messageId } : {}), ...night(r) } : { kind: "user" };
  const texts =
    r.action === "updated" ? { before: r.before ?? "", after: r.text } : r.action === "added" || r.action === "restored" ? { after: r.text } : { before: r.text };
  return {
    id: r.id,
    at: r.at,
    entryId: entryIdOf(r.target, r.text),
    action: r.action,
    target: r.target,
    ...texts,
    by,
    ...(r.undoOf ? { undoOf: r.undoOf } : {}),
    ...(r.undoneAt ? { undoneAt: r.undoneAt } : {}),
  };
}

/**
 * La mémoire, pour la fiche : les deux fichiers (comme avant), chaque souvenir avec la date et l'auteur de son dernier
 * ajout dans l'historique (sinon « déjà là »), et les 200 dernières lignes, la plus ancienne d'abord.
 */
export async function memoryView(profile: string): Promise<Memory & { entries: unknown[]; journal: unknown[] }> {
  const files = await readMemory(profile || undefined);
  const rows = await memoryJournalOf(profile, 200);
  const lists = listsOf(files);
  const entries = TARGETS.flatMap((target) =>
    lists[target].map((text) => {
      const key = identity(text);
      const row = rows.find((r) => r.target === target && identity(r.text) === key && ["added", "updated", "restored"].includes(r.action) && !r.undoneAt);
      const by = row?.agentId ? { kind: "agent", agentId: row.agentId, ...(row.conversationId ? { conversationId: row.conversationId } : {}), ...night(row) } : row ? { kind: "user" } : { kind: "user", legacy: true };
      return { id: entryIdOf(target, text), target, text, createdAt: row?.at ?? 0, by };
    }),
  );
  return { ...files, entries, journal: rows.toReversed().map(appRow) };
}

export async function journalRows(profile: string, limit: number): Promise<unknown[]> {
  return (await memoryJournalOf(profile, limit)).map(appRow);
}

export async function deniedFor(profile: string): Promise<{ target: string; text: string; at: number }[]> {
  return (await deniedMemory(profile, 20)).map(({ target, text, at }) => ({ target, text, at }));
}

/** Une ligne écrite par l'utilisateur (la fiche, « Annuler »). */
function userRow(profile: string, action: string, c: Change, extra: Partial<MemoryJournalRow> = {}): MemoryJournalRow {
  return {
    id: `mjh_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
    profile,
    target: c.target,
    action,
    text: c.text,
    before: null,
    runId: null,
    conversationId: null,
    messageId: null,
    agentId: null,
    at: Date.now(),
    undoOf: null,
    undoneAt: null,
    ...extra,
  };
}

/** « Annuler » une ligne : l'inverse, par l'outil memory, puis sa propre ligne (et l'originale marquée annulée). */
export async function undoRow(profile: string, id: string): Promise<void> {
  const row = await memoryJournalRow(id);
  if (!row || row.profile !== profile) throw new MemoryError(404, "Ce changement n'est plus dans l'historique.");
  if (row.undoneAt) throw new MemoryError(409, "Ce changement est déjà annulé.");
  const target = row.target as Target;
  const now = await read(profile);
  if (!now) throw new MemoryError(503, "La mémoire est momentanément indisponible.");
  const text = { target, text: row.text };
  const changed = () => new MemoryError(409, "Ce souvenir a changé depuis : regarde sa mémoire pour le corriger.");
  let ops: Op[];
  let inverse: MemoryJournalRow;
  switch (row.action) {
    case "added":
    case "restored":
      if (!has(now, text)) throw changed();
      ops = [{ action: "remove", ...text }];
      inverse = userRow(profile, "struck", text, { undoOf: id });
      break;
    case "struck":
    case "reverted":
      if (has(now, text) || (row.before && row.action === "reverted" && !has(now, { target, text: row.before }))) throw changed();
      ops = row.action === "reverted" && row.before ? [{ action: "remove", target, text: row.before }, { action: "add", ...text }] : [{ action: "add", ...text }];
      inverse = row.action === "reverted" && row.before ? userRow(profile, "updated", text, { before: row.before, undoOf: id }) : userRow(profile, "restored", text, { undoOf: id });
      break;
    case "updated":
      if (!has(now, text) || !row.before || has(now, { target, text: row.before })) throw changed();
      ops = [{ action: "remove", ...text }, { action: "add", target, text: row.before }];
      inverse = userRow(profile, "updated", { target, text: row.before }, { before: row.text, undoOf: id });
      break;
    default:
      throw new MemoryError(400, "Ce changement ne s'annule pas.");
  }
  await write(profile, ops);
  await addMemoryJournalRows([inverse]);
  await markUndone(id, inverse.at);
}

/** « Retirer » (ou « Oublier ») depuis la fiche ; `deny` : aucun agent ne le remet. */
export async function removeEntry(profile: string, change: Change, deny: boolean): Promise<void> {
  const now = await read(profile);
  if (!now) throw new MemoryError(503, "La mémoire est momentanément indisponible.");
  const exact = now[change.target].find((t) => identity(t) === identity(change.text));
  if (exact) {
    await write(profile, [{ action: "remove", target: change.target, text: exact }]);
    await addMemoryJournalRows([userRow(profile, "struck", { target: change.target, text: exact })]);
  }
  if (deny) await denyMemory(profile, change.target, identity(change.text), change.text);
}

/** « Ajouter » depuis la fiche : il redevient permis s'il avait été retiré. */
export async function addEntry(profile: string, change: Change): Promise<void> {
  if (looksSecret(change.text)) throw new MemoryError(422, "Je ne retiens pas ce genre d'information : un mot de passe, un code, une clé ou un numéro de carte.");
  await allowMemory(profile, change.target, identity(change.text));
  const now = await read(profile);
  if (now && has(now, change)) return;
  await write(profile, [{ action: "add", ...change }]);
  await addMemoryJournalRows([userRow(profile, "added", change)]);
}

async function write(profile: string, ops: Op[]): Promise<void> {
  try {
    await writeMemory(profile, ops);
  } catch (e) {
    if (e instanceof WriteError) throw new MemoryError(e.full ? 422 : 502, e.message);
    throw new MemoryError(502, "L'agent n'a pas pu changer sa mémoire. Réessaie dans un instant.");
  }
}
