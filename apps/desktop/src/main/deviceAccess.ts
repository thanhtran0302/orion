/**
 * Ce que les agents peuvent lire sur cet appareil, une fois autorisé (apps/sync/src/device.ts) : la position, les
 * contacts, l'agenda, les rappels, les photos, les dossiers partagés, et sur le Mac les notes. Le même code sur le Mac
 * et sur l'iPhone ; seul l'accès au système change (deviceNative.ts, remplacé sur iOS).
 *
 * - Deux clés pour chaque donnée : l'interrupteur d'Orion (Réglages, « Ce que tes agents peuvent lire ») et
 *   l'autorisation de macOS ou d'iOS, demandée quand on l'allume. Couper l'interrupteur suffit à tout arrêter.
 * - Tant qu'au moins une donnée est permise, l'app garde un flux ouvert avec le service, qui y relaie les demandes des
 *   agents (outils device_*). L'app revérifie l'autorisation, lit, met en mots (deviceText.ts) et rend le résultat.
 * - Lecture, sauf l'agenda, les rappels et les contacts, qui se changent aussi (ticket 13) : le serveur ne transmet
 *   l'ajout, la modification ou la suppression qu'après l'accord de l'utilisateur (ou si le niveau de confiance de
 *   l'agent le permet), et l'app revérifie ses interrupteurs et l'accès du système avant de le faire. Les fichiers :
 *   seulement ceux des dossiers partagés, jamais ce qui ressemble à un secret.
 * - Journal : les 100 dernières lectures et modifications, avec l'agent qui a demandé (userData/device-access.json). Rien n'est
 *   synchronisé : chaque appareil a ses autorisations et son journal.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DeviceAccessState, DeviceEntry, DeviceKind, DevicePermission, LoginCodePrefs } from "../shared/types";
import { getAgent } from "./agents";
import { readableContent } from "./attachments";
import { allConversations } from "./conversations";
import { thisDevice } from "./device";
import * as native from "./deviceNative";
import { CHANGES, fileLines, format, hostOf, nativeArgs, tagIds, type Args, type FileEntry, type Formatted } from "./deviceText";
import { sensitivePath } from "./macCommand";
import { getPreferences } from "./preferences";
import { resolveSettings } from "./settings";
import { readSse } from "./sse";
import { callService, deviceId, onServiceReady, serviceHas } from "./sync";

const JOURNAL_MAX = 100;
const RETRY_MS = 10_000;
const TEXT_MAX = 100_000;
const ENTRIES_MAX = 200;

type Saved = { enabled: Partial<Record<DeviceKind, boolean>>; folders: native.Folder[]; journal: DeviceEntry[]; codes?: LoginCodePrefs };
type Ask = { type?: string; id: string; kind: DeviceKind; args: Args };
type Reply = { ok: true; text: string; image?: { data: string; mime: string } } | { ok: false; error: string };

export type DeviceAccessDeps = {
  changed: (state: DeviceAccessState) => void;
  /** Le Mac vient de taper un code de connexion (ou d'ouvrir un lien) dans la page des agents : la notification (ticket #41). */
  codeUsed?: (used: CodeUsed) => void;
};

/** Un code tapé par le Mac : pour quel site, d'où il venait (« SMS de LUMEN »), et la réponse qui l'attendait. */
export type CodeUsed = { site: string; link: boolean; from?: string; agent?: string; conversationId?: string };

const file = () => join(app.getPath("userData"), "device-access.json");

let deps: DeviceAccessDeps = { changed: () => {} };
let saved: Saved | null = null;
let permissions: Partial<Record<DeviceKind, DevicePermission>> = {};
let stream: AbortController | null = null;
/** Ce que le flux ouvert annonce au service : on le rouvre quand ça change. */
let announced = "";
let connected = false;
let retry: ReturnType<typeof setTimeout> | undefined;
/** Les demandes en cours de lecture : on ne rouvre pas le flux sous leurs pieds. */
let reading = 0;

export function startDeviceAccess(next: DeviceAccessDeps): void {
  deps = next;
  onServiceReady(() => void refresh());
  void refresh();
}

/**
 * Orion revient au premier plan : les autorisations ont pu changer dans les réglages du système. Sur iOS, le flux a pu
 * mourir en arrière-plan sans le dire : on le rouvre, sauf pendant une lecture. Sur le Mac, il tient.
 */
export function deviceAccessOnFocus(): void {
  void refresh(native.deviceModel() !== "mac" && reading === 0);
}

export async function deviceAccessState(): Promise<DeviceAccessState> {
  await refresh();
  return snapshot();
}

/** Allumer demande d'abord l'accès au système ; refusé, l'interrupteur reste coupé (et l'état dit pourquoi). */
export async function setDeviceKind(kind: DeviceKind, enabled: boolean): Promise<DeviceAccessState> {
  if (!native.deviceKinds().includes(kind)) throw new Error("Cet appareil ne permet pas de lire cette donnée.");
  const s = load();
  if (enabled) {
    const answer = await native.request(kind);
    permissions[kind] = answer;
    if (answer !== "granted" && answer !== "limited") {
      s.enabled[kind] = false;
      save();
      return publish();
    }
    if (kind === "files" && s.folders.length === 0) {
      // Le Mac propose ses dossiers habituels (macOS demande l'accès à chacun) ; l'iPhone fait choisir un dossier.
      const first = native.defaultFolders();
      for (const folder of first) if (await native.touchFolder(folder)) s.folders.push(folder);
      if (first.length === 0) {
        const picked = await native.pickFolder();
        if (!picked) return publish();
        s.folders.push(picked);
      }
    }
  }
  s.enabled[kind] = enabled;
  save();
  reconnect();
  return publish();
}

export async function openDeviceSettings(kind: DeviceKind): Promise<void> {
  await native.openSettings(kind);
}

export async function addDeviceFolder(): Promise<DeviceAccessState> {
  const folder = await native.pickFolder();
  if (!folder) return snapshot();
  const s = load();
  if (folder.path && s.folders.some((f) => f.path === folder.path)) return snapshot();
  // Deux dossiers du même nom : « Factures (2) », pour que l'agent les distingue.
  let name = folder.name;
  for (let i = 2; s.folders.some((f) => f.name.toLowerCase() === name.toLowerCase()); i++) name = `${folder.name} (${i})`;
  await native.touchFolder(folder);
  s.folders.push({ ...folder, name });
  s.enabled.files = true;
  save();
  reconnect();
  return publish();
}

export function removeDeviceFolder(id: string): DeviceAccessState {
  const s = load();
  s.folders = s.folders.filter((f) => f.id !== id);
  save();
  reconnect();
  return publish();
}

/** Les sites de « Ne jamais lire les codes de… » : 50 au plus. */
const NEVER_MAX = 50;

/**
 * Les codes de connexion (ticket #41), sur cet appareil : les chercher aussi dans les mails (Gmail, par le service), et
 * les sites jamais lus. Un site s'écrit comme son adresse (leboncoin.fr, https://www.leboncoin.fr/…) : on garde son
 * nom de domaine, et la lecture refuse ensuite tout le site (macMessages.ts, `neverListed`) ; une adresse qui n'en est
 * pas une est refusée, avec une phrase pour l'utilisateur.
 */
export function setLoginCodes(patch: Partial<LoginCodePrefs>): DeviceAccessState {
  const s = load();
  const codes = { ...codePrefs(), ...(typeof patch.mail === "boolean" ? { mail: patch.mail } : {}) };
  if (Array.isArray(patch.never)) {
    const never: string[] = [];
    for (const entry of patch.never) {
      const host = typeof entry === "string" ? hostOf(entry) : null;
      if (!host) throw new Error(`« ${String(entry).slice(0, 60)} » n'est pas l'adresse d'un site. Écris-la comme leboncoin.fr.`);
      if (!never.includes(host)) never.push(host);
    }
    codes.never = never.slice(0, NEVER_MAX);
  }
  s.codes = codes;
  save();
  return publish();
}

function codePrefs(): LoginCodePrefs {
  const codes = load().codes;
  return { mail: codes?.mail === true, never: Array.isArray(codes?.never) ? codes.never.filter((n) => typeof n === "string").slice(0, NEVER_MAX) : [] };
}

function snapshot(): DeviceAccessState {
  const s = load();
  return {
    available: serviceHas("device"),
    changes: serviceHas("device-write"),
    connected,
    kinds: native.deviceKinds().map((kind) => ({ kind, enabled: s.enabled[kind] === true, permission: permissions[kind] ?? "not_determined" })),
    folders: s.folders.map(({ id, name, path }) => ({ id, name, ...(path ? { path } : {}) })),
    journal: s.journal,
    // Les codes de connexion (ticket #41) : là où ils se lisent (le Mac) ; Gmail, si le service sait le lire.
    ...(native.deviceKinds().includes("codes") ? { codes: { ...codePrefs(), mailAvailable: serviceHas("codes-mail") } } : {}),
  };
}

function publish(): DeviceAccessState {
  const state = snapshot();
  deps.changed(state);
  return state;
}

/** Relit les autorisations du système (sans rien demander), puis rouvre le flux si ce qu'il annonce a changé. */
async function refresh(force = false): Promise<void> {
  const before = JSON.stringify(permissions);
  for (const kind of native.deviceKinds()) {
    permissions[kind] = await native.permission(kind).catch(() => permissions[kind] ?? "not_determined");
  }
  if (JSON.stringify(permissions) !== before) publish();
  if (force || !stream || ready().join(",") !== announced) reconnect();
}

/** Cette donnée est allumée dans Orion et permise par le système (les routines « Quand un message arrive », messageTriggers.ts). */
export function kindReady(kind: DeviceKind): boolean {
  return ready().includes(kind);
}

/** Les données que les agents peuvent demander maintenant : allumées dans Orion et permises par le système. */
function ready(): DeviceKind[] {
  const s = load();
  return native.deviceKinds().filter((k) => s.enabled[k] && (permissions[k] === "granted" || permissions[k] === "limited") && (k !== "files" || s.folders.length > 0));
}

// ---------------------------------------------------------------- Le flux du service

function shouldListen(): boolean {
  const { url, token } = resolveSettings();
  return ready().length > 0 && serviceHas("device") && Boolean(url && token && deviceId());
}

function reconnect(): void {
  clearTimeout(retry);
  stream?.abort();
  stream = null;
  announced = "";
  if (connected) {
    connected = false;
    publish();
  }
  if (shouldListen()) listen();
}

function listen(): void {
  const { url, token } = resolveSettings();
  const abort = new AbortController();
  stream = abort;
  const kinds = ready();
  announced = kinds.join(",");
  const query = new URLSearchParams({ device: deviceId()!, name: thisDevice(getPreferences().name).name, model: native.deviceModel(), kinds: announced });
  void (async () => {
    const res = await fetch(`${url!.replace(/\/+$/, "")}/orion/v1/device/channel?${query}`, { headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" }, signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`Le service a répondu ${res.status}.`);
    connected = true;
    publish();
    for await (const event of readSse(res.body)) {
      const ask = JSON.parse(event.data) as Ask;
      if (ask.type === "ask" && typeof ask.id === "string" && typeof ask.kind === "string") void handle(ask);
    }
  })()
    .catch((e: unknown) => {
      if (!abort.signal.aborted) console.error(`Données de l'appareil : ${(e as Error).message}`);
    })
    .finally(() => {
      if (stream !== abort) return;
      stream = null;
      connected = false;
      publish();
      if (shouldListen()) retry = setTimeout(() => !stream && shouldListen() && listen(), RETRY_MS);
    });
}

// ---------------------------------------------------------------- Une demande d'agent

const WHERE: Record<ReturnType<typeof native.deviceModel>, string> = { mac: "le Mac", iphone: "l'iPhone", ipad: "l'iPad", web: "le navigateur" };
const LABEL: Record<DeviceKind, string> = {
  location: "sa position",
  contacts: "ses contacts",
  calendar: "son agenda",
  reminders: "ses rappels",
  photos: "ses photos",
  files: "ses fichiers",
  notes: "ses notes",
  messages: "ses messages",
  calls: "ses appels",
  codes: "ses codes de connexion",
};

async function handle(ask: Ask): Promise<void> {
  reading++;
  try {
    await answer(ask);
  } finally {
    reading--;
  }
}

async function answer(ask: Ask): Promise<void> {
  const agent = agentAtWork();
  let reply: Reply;
  let summary = askedFor(ask.kind, ask.args ?? {});
  try {
    const result = await read(ask.kind, ask.args ?? {});
    summary = result.summary;
    reply = { ok: true, text: result.text, ...(result.image ? { image: result.image } : {}) };
  } catch (e) {
    reply = { ok: false, error: (e as Error).message };
  }
  // Préparer un message, relire un élément pour la carte d'accord : seul ce qui suit (l'envoi, la modification) entre au journal.
  if (ask.args?.action !== "prepare" && ask.args?.action !== "lookup") {
    const s = load();
    s.journal = [{ at: Date.now(), kind: ask.kind, summary, ok: reply.ok, ...(agent ? { agent } : {}) }, ...s.journal].slice(0, JOURNAL_MAX);
    save();
    publish();
  }
  try {
    await callService("/device/result", { id: ask.id, device: deviceId(), ...reply });
  } catch (e) {
    // L'agent n'attend plus (délai du service passé) : rien à faire de plus.
    console.error(`Données de l'appareil : ${(e as Error).message}`);
  }
}

const CHANGE_VERB = { add: "ajouter", update: "modifier", delete: "supprimer" } as const;
const CHANGE_WHAT: Partial<Record<DeviceKind, string>> = { calendar: "un événement", reminders: "un rappel", contacts: "un contact" };

/** Ce que l'agent demandait, pour le journal quand la lecture échoue. */
function askedFor(kind: DeviceKind, args: Args): string {
  const text = (key: string) => (typeof args[key] === "string" ? (args[key] as string).slice(0, 80) : "");
  if (kind === "files" && text("path")) return `fichier ${text("path")}`;
  if ((kind === "files" || kind === "notes") && text("query")) return `recherche « ${text("query")} »`;
  if (kind === "contacts" && text("query")) return `contacts « ${text("query")} »`;
  if (kind === "messages" && args.action === "send") return `message à ${text("display") || text("target")}`;
  if (args.action === "add" || args.action === "update" || args.action === "delete") {
    return `${CHANGE_VERB[args.action]} ${CHANGE_WHAT[kind] ?? ""}${text("title") ? ` « ${text("title")} »` : ""}`;
  }
  if (kind === "messages" && text("with")) return `messages avec ${text("with")}`;
  if (kind === "calls" && text("call")) return `appel vers ${text("call")}`;
  if (kind === "codes" && text("site")) return `code de connexion pour ${text("site")}`;
  return LABEL[kind] ?? kind;
}

/** Lit `kind` pour l'agent. Une erreur porte une phrase pour lui. */
async function read(kind: DeviceKind, raw: Args): Promise<Formatted> {
  const where = WHERE[native.deviceModel()];
  if (!native.deviceKinds().includes(kind) || !load().enabled[kind]) {
    throw new Error(`L'utilisateur n'a pas autorisé ses agents à lire ${LABEL[kind] ?? kind} sur ${where}. Dis-lui qu'il peut l'autoriser dans Orion, Réglages, « Ce que tes agents peuvent lire ».`);
  }
  const allowed = await native.permission(kind);
  permissions[kind] = allowed;
  if (allowed !== "granted" && allowed !== "limited") {
    throw new Error(`${native.systemName} ne permet plus à Orion de lire ${LABEL[kind] ?? kind} sur ${where} : l'utilisateur doit l'autoriser dans les réglages du système.`);
  }
  const parsed = nativeArgs(kind, raw);
  if ("error" in parsed) throw new Error(parsed.error);
  if (kind === "files") return files(parsed.args);
  const model = native.deviceModel();
  // Ajouter, modifier, supprimer (ticket 13) : le serveur a eu l'accord de l'utilisateur (ou son niveau le permet).
  if (isChange(kind, parsed.args)) return format(kind, parsed.args, tagIds(await native.change(kind, parsed.args), model), where);
  if (kind === "codes") {
    // Les codes de connexion (ticket #41) : les sites jamais lus, et les mails seulement si l'utilisateur le permet ici
    // et que le service sait les lire. Ajoutés ici, après `nativeArgs` : le service ne peut pas les donner lui-même.
    const { mail, never } = codePrefs();
    const args = { ...parsed.args, never, ...(mail && serviceHas("codes-mail") ? { mail: true } : {}) };
    const result = await native.query(kind, args);
    noteCodeUsed(result);
    return format(kind, args, result, where);
  }
  return format(kind, parsed.args, tagIds(await native.query(kind, parsed.args), model), where);
}

/** Une demande qui change l'agenda, les rappels ou les contacts (ou qui relit un élément pour la carte d'accord). */
function isChange(kind: DeviceKind, args: Args): boolean {
  return (kind === "calendar" || kind === "reminders" || kind === "contacts") && (CHANGES as readonly unknown[]).includes(args.action);
}

// ---------------------------------------------------------------- Les dossiers partagés

async function files(args: Args): Promise<Formatted> {
  const folders = load().folders;
  if (folders.length === 0) throw new Error("L'utilisateur ne partage encore aucun dossier avec ses agents : il peut en choisir dans Orion, Réglages.");
  const label = (folder: native.Folder, entry: FileEntry) => ({ ...entry, path: `${folder.name}/${entry.path}` });

  if (typeof args.path === "string") {
    const place = locate(args.path, folders);
    if (!place) throw new Error(`« ${args.path} » n'est pas dans un dossier partagé. Les dossiers partagés : ${folders.map((f) => f.name).join(", ")}.`);
    const { folder, rel } = place;
    const shown = rel ? `${folder.name}/${rel}` : folder.name;
    const info = await native.fileInfo(folder, rel);
    if (!info) throw new Error(`« ${shown} » est introuvable.`);
    if (info.dir) {
      const entries = (await native.listFiles(folder, rel, ENTRIES_MAX)).filter((e) => !sensitivePath(e.path)).map((e) => label(folder, e));
      return { text: entries.length ? `Le dossier « ${shown} » :\n${fileLines(entries)}` : `Le dossier « ${shown} » est vide.`, summary: `dossier ${shown}` };
    }
    if (sensitivePath(rel)) throw new Error(`« ${shown} » ressemble à un fichier secret (clé, mot de passe, jeton) : Orion ne le lit pas pour les agents.`);
    const data = await native.readFile(folder, rel);
    const content = await readableContent(rel.split("/").pop() ?? rel, data);
    if (!content) throw new Error(`Orion ne sait pas lire « ${shown} » (son format). Il sait lire le texte, les PDF, Word, RTF, ODT, HTML et les images.`);
    if ("image" in content) return { text: `L'image « ${shown} » (réduite) suit.`, summary: `fichier ${shown}`, image: content.image };
    const text = content.text.trim();
    const cut = text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}\n[… fichier tronqué]` : text;
    return { text: text ? `Le fichier « ${shown} » :\n\n${cut}` : `« ${shown} » ne contient pas de texte lisible (un document scanné ?).`, summary: `fichier ${shown}` };
  }

  if (typeof args.query === "string") {
    const found = (await Promise.all(folders.map(async (f) => (await native.searchFiles(f, args.query as string, 30).catch(() => [])).filter((e) => !sensitivePath(e.path)).map((e) => label(f, e))))).flat().slice(0, 60);
    const text = found.length ? `${found.length} résultat${found.length > 1 ? "s" : ""} pour « ${args.query} » :\n${fileLines(found)}\nPour lire un fichier : device_files avec son chemin.` : `Rien ne correspond à « ${args.query} » dans les dossiers partagés (${folders.map((f) => f.name).join(", ")}).`;
    return { text, summary: `recherche « ${args.query} »` };
  }

  const parts = await Promise.all(
    folders.map(async (f) => {
      const entries = await native.listFiles(f, "", 40).catch(() => null);
      if (!entries) return `${f.name}/ : inaccessible (${native.systemName} en refuse l'accès à Orion).`;
      return `${f.name}/\n${fileLines(entries.filter((e) => !sensitivePath(e.path)).map((e) => label(f, e))) || "  (vide)"}`;
    }),
  );
  return { text: `Les dossiers partagés :\n\n${parts.join("\n\n")}\n\nAvec « path », un dossier ou un fichier ; avec « query », une recherche.`, summary: "dossiers partagés" };
}

/** « Documents/Factures/edf.pdf » (ou, sur le Mac, un chemin absolu dans un dossier partagé) : le dossier et le chemin dedans. */
function locate(path: string, folders: native.Folder[]): { folder: native.Folder; rel: string } | null {
  const absolute = native.locate(path, folders);
  if (absolute) return absolute;
  const parts = path.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === ".." || p === ".")) return null;
  const folder = folders.find((f) => f.name.toLowerCase() === parts[0].toLowerCase());
  return folder ? { folder, rel: parts.slice(1).join("/") } : null;
}

// ---------------------------------------------------------------- Qui demande

/** L'agent dont la réponse en cours utilise un outil device_* (le plus récent s'il y en a plusieurs). */
function agentAtWork(): string | undefined {
  return replyAtWork()?.name;
}

/** Cette réponse, avec sa conversation (la notification d'un code tapé l'ouvre). */
function replyAtWork(): { at: number; name: string; conversationId: string } | undefined {
  let found: { at: number; name: string; conversationId: string } | undefined;
  for (const conversation of allConversations()) {
    for (const m of conversation.messages) {
      if (m.role !== "assistant" || m.status !== "running") continue;
      if (!m.tools?.some((t) => t.status === "running" && /device_/.test(t.tool))) continue;
      if (found && found.at > m.createdAt) continue;
      found = { at: m.createdAt, name: (m.agentId && getAgent(m.agentId)?.name) || "Orion", conversationId: conversation.id };
    }
  }
  return found;
}

/** Un code de connexion que le Mac vient de taper (ou un lien ouvert) : l'app prévient (index.ts, notify.ts). */
function noteCodeUsed(result: Args): void {
  if (result.filled !== true && result.opened !== true) return;
  const reply = replyAtWork();
  const from = typeof result.sender !== "string" ? undefined : result.via === "mail" ? `mail de ${result.sender}` : `${result.service === "iMessage" ? "iMessage" : "SMS"} de ${result.sender}`;
  deps.codeUsed?.({
    site: String(result.site ?? ""),
    link: result.opened === true,
    ...(from ? { from } : {}),
    ...(reply ? { agent: reply.name, conversationId: reply.conversationId } : {}),
  });
}

// ---------------------------------------------------------------- Réglages et journal

function load(): Saved {
  if (saved) return saved;
  const fresh: Saved = { enabled: {}, folders: [], journal: [] };
  try {
    const data = JSON.parse(readFileSync(file(), "utf8")) as Partial<Saved>;
    const enabled: Saved["enabled"] = {};
    for (const [k, v] of Object.entries(data.enabled ?? {})) if (v === true) enabled[k as DeviceKind] = true;
    saved = {
      enabled,
      folders: Array.isArray(data.folders) ? data.folders.filter((f) => f && typeof f.id === "string" && typeof f.name === "string") : [],
      journal: Array.isArray(data.journal) ? data.journal.slice(0, JOURNAL_MAX) : [],
      ...(data.codes && typeof data.codes === "object" ? { codes: data.codes } : {}),
    };
  } catch {
    saved = fresh; // premier lancement, ou fichier abîmé : tout est coupé
  }
  return saved;
}

function save(): void {
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 });
  renameSync(tmp, file());
}
