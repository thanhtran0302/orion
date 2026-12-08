/**
 * Les données de ce Mac pour les agents, côté système (deviceAccess.ts décide, celui-ci lit). Sur iOS, remplacé par
 * apps/mobile/src/main/deviceNative.ts, avec la même interface.
 *
 * - Position, contacts, agenda, rappels, photos : OrionAccess.app (native/, construit par scripts/build-access.mjs),
 *   lancé à la première demande et gardé ouvert, en lignes JSON sur son entrée et sa sortie. macOS demande l'accès à
 *   Contacts, Calendrier, Rappels et Photos au nom d'Orion, qui le lance ; la position, au nom d'OrionAccess lui-même
 *   (Core Location ne passe pas l'autorisation d'Orion à ses enfants). Ses deux noms s'affichent « Orion ».
 * - Notes : l'app Notes, par JavaScript for Automation (`osascript`). macOS demande une fois « Orion souhaite
 *   contrôler Notes » ; la réponse est retenue ici (userData/device-notes.json), macOS ne la donnant pas sans demander.
 * - Fichiers : les dossiers partagés, lus directement. Spotlight (`mdfind`) cherche dans les noms et le contenu.
 *   macOS demande l'accès à Documents, Bureau et Téléchargements la première fois qu'Orion les ouvre.
 * - Messages et appels : leurs bases, lues par macMessages.ts, avec l'accès complet au disque (aucune fenêtre ne le
 *   demande : « Réglages » ouvre la bonne page de Réglages Système). Un message part par l'app Messages (AppleScript),
 *   seulement quand le serveur l'a fait valider par l'utilisateur (« Avant que ça parte ») ; un appel s'ouvre par
 *   `tel:`, et macOS demande lui-même de confirmer. Les noms viennent des contacts, s'ils sont autorisés.
 */
import { app, dialog, shell } from "electron";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DEVICE_KINDS, type DeviceFolder, type DeviceKind, type DevicePermission } from "../shared/types";
import type { FileEntry } from "./deviceText";
import { fillLoginCode, openLoginLink } from "./browserControl";
import { linkOnSite } from "./macBrowser";
import * as mm from "./macMessages";
import { callService } from "./sync";

/** Un dossier partagé : sur le Mac, son chemin ; sur iOS, son signet. */
export type Folder = DeviceFolder & { bookmark?: string };

const HELPER_KINDS: DeviceKind[] = ["location", "contacts", "calendar", "reminders", "photos"];
const ASK_MS = 5 * 60_000;
const QUERY_MS = 90_000;

export function deviceModel(): "mac" | "iphone" | "ipad" | "web" {
  return "mac";
}

/** Ce que ce Mac peut donner (les autres données ne s'affichent pas). */
export function deviceKinds(): DeviceKind[] {
  return [...DEVICE_KINDS];
}

/** Une phrase pour l'agent quand le système refuse : « macOS ». */
export const systemName = "macOS";

export async function permission(kind: DeviceKind): Promise<DevicePermission> {
  if (kind === "files") return "granted";
  if (kind === "notes") return notesPermission();
  if (kind === "messages" || kind === "calls" || kind === "codes") return diskPermission(kind);
  if (!HELPER_KINDS.includes(kind) || !helperPath()) return "unsupported";
  return ((await callHelper("status", kind)).permission as DevicePermission) ?? "unsupported";
}

/** Demande l'accès à macOS (sa fenêtre s'affiche la première fois) et rend la réponse. */
export async function request(kind: DeviceKind): Promise<DevicePermission> {
  if (kind === "files") return "granted";
  if (kind === "notes") return probeNotes();
  if (kind === "messages" || kind === "calls" || kind === "codes") return requestDisk(kind);
  if (!HELPER_KINDS.includes(kind) || !helperPath()) return "unsupported";
  return ((await callHelper("request", kind, undefined, ASK_MS)).permission as DevicePermission) ?? "unsupported";
}

/** Lit pour l'agent ; une erreur porte une phrase pour lui. */
export async function query(kind: DeviceKind, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (kind === "notes") return readNotes(args);
  if (kind === "messages") return messages(args);
  if (kind === "calls") return calls(args);
  if (kind === "codes") return loginCode(args);
  if (!HELPER_KINDS.includes(kind) || !helperPath()) throw new Error("Cette donnée ne se lit pas sur ce Mac.");
  return callHelper("query", kind, args);
}

/** Ajoute, modifie ou supprime (agenda, rappels, contacts ; `args.action`), après l'accord de l'utilisateur. */
export async function change(kind: DeviceKind, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!["calendar", "reminders", "contacts"].includes(kind) || !helperPath()) throw new Error("Cette donnée ne se change pas sur ce Mac.");
  return callHelper("change", kind, args);
}

const PRIVACY: Record<DeviceKind, string> = {
  location: "Privacy_LocationServices",
  contacts: "Privacy_Contacts",
  calendar: "Privacy_Calendars",
  reminders: "Privacy_Reminders",
  photos: "Privacy_Photos",
  files: "Privacy_FilesAndFolders",
  notes: "Privacy_Automation",
  messages: "Privacy_AllFiles",
  calls: "Privacy_AllFiles",
  codes: "Privacy_AllFiles",
};

/** Réglages Système, Confidentialité et sécurité, à la bonne rubrique. */
export async function openSettings(kind: DeviceKind): Promise<void> {
  await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${PRIVACY[kind]}`);
}

// ---------------------------------------------------------------- OrionAccess.app

let helper: ChildProcessWithoutNullStreams | null = null;
let buffer = "";
let counter = 0;
const waiting = new Map<string, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

function helperPath(): string | null {
  const path = app.isPackaged
    ? join((process as unknown as { resourcesPath: string }).resourcesPath, "OrionAccess.app/Contents/MacOS/OrionAccess")
    : join(app.getAppPath(), "native/build/OrionAccess.app/Contents/MacOS/OrionAccess");
  return existsSync(path) ? path : null;
}

function startHelper(path: string): ChildProcessWithoutNullStreams {
  const child = spawn(path, [], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message: { id?: string; ok?: boolean; result?: Record<string, unknown>; error?: string };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const waiter = message.id ? waiting.get(message.id) : undefined;
      if (!waiter) continue;
      waiting.delete(message.id!);
      clearTimeout(waiter.timer);
      if (message.ok) waiter.resolve(message.result ?? {});
      else waiter.reject(new Error(message.error === "not_allowed" ? `${systemName} ne permet pas à Orion de lire cette donnée.` : (message.error ?? "Lecture impossible.")));
    }
  });
  child.stderr.on("data", (chunk: Buffer) => console.error(`OrionAccess : ${chunk.toString().trim()}`));
  child.on("exit", () => {
    if (helper === child) helper = null;
    buffer = "";
    for (const [id, waiter] of waiting) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("La lecture s'est arrêtée en route : réessaie."));
      waiting.delete(id);
    }
  });
  // Rien ne doit survivre à Orion (le programme s'arrête aussi quand son entrée se ferme).
  process.once("exit", () => child.kill());
  return child;
}

function callHelper(op: string, kind: DeviceKind, args?: Record<string, unknown>, ms = QUERY_MS): Promise<Record<string, unknown>> {
  const path = helperPath();
  if (!path) return Promise.reject(new Error("OrionAccess manque à cette version d'Orion."));
  helper ??= startHelper(path);
  const id = String(++counter);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error("Le Mac n'a pas fini de lire à temps."));
    }, ms);
    waiting.set(id, { resolve, reject, timer });
    helper!.stdin.write(`${JSON.stringify({ id, op, kind, ...(args ? { args } : {}) })}\n`);
  });
}

// ---------------------------------------------------------------- Notes

const notesFile = () => join(app.getPath("userData"), "device-notes.json");
let notesState: DevicePermission | null = null;

function notesPermission(): DevicePermission {
  if (notesState) return notesState;
  try {
    const saved = JSON.parse(readFileSync(notesFile(), "utf8")) as { permission?: DevicePermission };
    notesState = saved.permission === "granted" || saved.permission === "denied" ? saved.permission : "not_determined";
  } catch {
    notesState = "not_determined";
  }
  return notesState;
}

function rememberNotes(next: DevicePermission): DevicePermission {
  if (next !== notesState) {
    notesState = next;
    const tmp = `${notesFile()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ permission: next }), { mode: 0o600 });
    renameSync(tmp, notesFile());
  }
  return next;
}

/** Le script lancé par osascript : `argv[0]`, la demande en JSON ; il rend du JSON. */
const NOTES_SCRIPT = `
function run(argv) {
  const input = JSON.parse(argv[0]);
  const Notes = Application("Notes");
  if (input.op === "probe") { Notes.folders.length; return "{}"; }
  const folderOf = (note) => { try { return note.container().name(); } catch (e) { return ""; } };
  const trash = /^(Recently Deleted|Suppressions récentes|Supprimés récemment)$/i;
  if (input.id) {
    const note = Notes.notes.byId(input.id);
    return JSON.stringify({ id: note.id(), name: note.name(), folder: folderOf(note), modified: note.modificationDate().getTime(), text: note.plaintext() });
  }
  const set = input.query ? Notes.notes.whose({ _or: [{ name: { _contains: input.query } }, { plaintext: { _contains: input.query } }] }) : Notes.notes;
  const ids = set.id(), names = set.name(), dates = set.modificationDate();
  const order = ids.map((_, i) => i).sort((a, b) => dates[b] - dates[a]);
  const notes = [];
  let skipped = 0;
  for (const i of order) {
    if (notes.length >= input.limit) break;
    const note = Notes.notes.byId(ids[i]);
    const folder = folderOf(note);
    if (trash.test(folder)) { skipped++; continue; }
    notes.push({ id: ids[i], name: names[i], folder, modified: dates[i].getTime(), snippet: note.plaintext().slice(0, 240) });
  }
  return JSON.stringify({ notes, total: ids.length - skipped });
}`;

function runNotes(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", NOTES_SCRIPT, JSON.stringify(input)], { timeout: QUERY_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) {
        try {
          return done(JSON.parse(stdout) as Record<string, unknown>);
        } catch {
          return fail(new Error("Notes a répondu quelque chose d'illisible."));
        }
      }
      const text = `${stderr}`;
      if (/-1743/.test(text)) {
        rememberNotes("denied");
        return fail(new Error("macOS ne permet pas à Orion de lire les notes (Réglages Système, Confidentialité, Automatisation)."));
      }
      if (/-1728|-1719/.test(text)) return fail(new Error("Cette note n'existe plus (ou l'identifiant est faux) : redemande la liste."));
      if (/-2700|-10814|can.t be found|introuvable/i.test(text)) return fail(new Error("L'app Notes est introuvable sur ce Mac."));
      fail(new Error(error.killed ? "Notes n'a pas répondu à temps." : `Notes n'a pas pu être lue (${text.trim().slice(0, 200) || error.message}).`));
    });
  });
}

/** Demande à macOS « Orion souhaite contrôler Notes » (la première fois) ; la réponse est retenue. */
async function probeNotes(): Promise<DevicePermission> {
  try {
    await runNotes({ op: "probe" });
    return rememberNotes("granted");
  } catch (e) {
    return notesPermission() === "denied" ? "denied" : /introuvable/.test((e as Error).message) ? "unsupported" : notesPermission();
  }
}

async function readNotes(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const limit = Math.min(Math.max(typeof args.limit === "number" ? args.limit : 15, 1), 50);
  const result = await runNotes({ ...(typeof args.id === "string" ? { id: args.id } : {}), ...(typeof args.query === "string" ? { query: args.query } : {}), limit });
  rememberNotes("granted");
  return result;
}

// ---------------------------------------------------------------- Fichiers

const READ_MAX = 50 * 1024 * 1024;

/** Ce qu'on propose de partager au premier « Fichiers » : Documents, Bureau, Téléchargements. */
export function defaultFolders(): Folder[] {
  const home = homedir();
  return [
    { id: "documents", name: "Documents", path: join(home, "Documents") },
    { id: "desktop", name: "Bureau", path: join(home, "Desktop") },
    { id: "downloads", name: "Téléchargements", path: join(home, "Downloads") },
  ];
}

export async function pickFolder(): Promise<Folder | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: "Partager un dossier avec tes agents",
    buttonLabel: "Partager",
    message: "Tes agents pourront lire les fichiers de ce dossier, et seulement eux.",
    properties: ["openDirectory"],
  });
  if (canceled || !filePaths[0]) return null;
  return { id: randomUUID(), name: basename(filePaths[0]) || filePaths[0], path: filePaths[0] };
}

/** Ouvre le dossier : macOS demande l'accès la première fois (Documents, Bureau…). False s'il refuse. */
export async function touchFolder(folder: Folder): Promise<boolean> {
  try {
    await readdir(folder.path!);
    return true;
  } catch {
    return false;
  }
}

/** Le chemin absolu de `rel` dans le dossier, s'il y reste (liens symboliques compris) ; sinon null. */
async function inside(folder: Folder, rel: string): Promise<string | null> {
  const root = await realpath(folder.path!).catch(() => null);
  if (!root) return null;
  const full = await realpath(resolve(root, rel)).catch(() => null);
  if (!full) return null;
  return full === root || full.startsWith(root + sep) ? full : null;
}

const hidden = (rel: string) => rel.split("/").some((part) => part.startsWith("."));

/** Un chemin absolu (ou ~/…) d'un des dossiers partagés : le dossier et le chemin dedans. */
export function locate(path: string, folders: Folder[]): { folder: Folder; rel: string } | null {
  const full = path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  if (!isAbsolute(full)) return null;
  for (const folder of folders) {
    const rel = relative(folder.path!, resolve(full));
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return { folder, rel };
  }
  return null;
}

export async function fileInfo(folder: Folder, rel: string): Promise<{ dir: boolean; size: number; modified: number } | null> {
  const full = await inside(folder, rel);
  if (!full) return null;
  const info = await stat(full).catch(() => null);
  return info ? { dir: info.isDirectory(), size: info.size, modified: info.mtimeMs } : null;
}

export async function listFiles(folder: Folder, rel: string, limit: number): Promise<FileEntry[]> {
  const full = await inside(folder, rel);
  if (!full) return [];
  const names = (await readdir(full, { withFileTypes: true })).filter((d) => !d.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name, "fr"));
  const entries: FileEntry[] = [];
  for (const d of names.slice(0, limit)) {
    const path = rel ? `${rel}/${d.name}` : d.name;
    const info = await stat(join(full, d.name)).catch(() => null);
    entries.push({ path, dir: info?.isDirectory() ?? d.isDirectory(), ...(info && !info.isDirectory() ? { size: info.size, modified: info.mtimeMs } : {}) });
  }
  return entries;
}

/** Spotlight (noms et contenu) ; sans résultat, les noms seulement, en parcourant le dossier. */
export async function searchFiles(folder: Folder, text: string, limit: number): Promise<FileEntry[]> {
  const root = await realpath(folder.path!).catch(() => null);
  if (!root) return [];
  const found = await new Promise<string[] | null>((done) => {
    execFile("/usr/bin/mdfind", ["-onlyin", root, text], { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => done(error ? null : stdout.split("\n").filter(Boolean)));
  });
  // Spotlight n'indexe pas tout (un disque externe, /tmp, un index coupé) : sans résultat, on cherche dans les noms.
  const paths = found?.length ? found : await walk(root, text, limit);
  const entries: FileEntry[] = [];
  for (const path of paths) {
    if (entries.length >= limit) break;
    const rel = relative(root, path);
    if (!rel || rel.startsWith("..") || hidden(rel)) continue;
    const info = await stat(path).catch(() => null);
    if (info) entries.push({ path: rel, dir: info.isDirectory(), ...(info.isDirectory() ? {} : { size: info.size, modified: info.mtimeMs }) });
  }
  return entries;
}

/** Les noms qui contiennent `text` (sans accents ni majuscules), 20 000 entrées parcourues au plus. */
async function walk(root: string, text: string, limit: number): Promise<string[]> {
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const wanted = fold(text);
  const found: string[] = [];
  const queue = [root];
  let seen = 0;
  while (queue.length && found.length < limit && seen < 20_000) {
    const dir = queue.shift()!;
    for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (d.name.startsWith(".")) continue;
      seen++;
      const path = join(dir, d.name);
      if (fold(d.name).includes(wanted)) found.push(path);
      if (d.isDirectory()) queue.push(path);
    }
  }
  return found;
}

export async function readFile(folder: Folder, rel: string): Promise<Uint8Array> {
  const full = await inside(folder, rel);
  if (!full) throw new Error("Ce fichier n'est pas dans un dossier partagé.");
  const file = await open(full, "r");
  try {
    const { size } = await file.stat();
    const bytes = Buffer.alloc(Math.min(size, READ_MAX));
    await file.read(bytes, 0, bytes.length, 0);
    return bytes;
  } finally {
    await file.close();
  }
}

// ---------------------------------------------------------------- Messages et appels

/** Déjà envoyé vers Réglages Système pour l'accès complet au disque : sans lui, c'est un refus, plus une attente. */
const diskAsked = new Set<DeviceKind>();
const dbOf = (kind: DeviceKind) => (kind === "calls" ? mm.callsDb() : mm.messagesDb());

function diskPermission(kind: DeviceKind): DevicePermission {
  if (mm.canRead(dbOf(kind))) return "granted";
  return diskAsked.has(kind) ? "denied" : "not_determined";
}

/** Aucune fenêtre ne demande l'accès complet au disque : on ouvre la page de Réglages Système où l'activer. */
async function requestDisk(kind: DeviceKind): Promise<DevicePermission> {
  if (!mm.canRead(dbOf(kind))) {
    diskAsked.add(kind);
    await openSettings(kind);
    return "denied";
  }
  // Envoyer passe par l'app Messages : macOS demande ici « Orion souhaite contrôler Messages », pas pendant un envoi.
  if (kind === "messages") await runScript(PROBE_MESSAGES, []).catch(() => {});
  return "granted";
}

const PROBE_MESSAGES = `tell application "Messages" to count of accounts`;

/** Envoie par une conversation de la base (`chat`), ou à un numéro ou une adresse, en iMessage puis en SMS. */
const SEND_MESSAGE = `
on run argv
  set theTarget to item 1 of argv
  set theText to item 2 of argv
  set theVia to item 3 of argv
  tell application "Messages"
    if theVia is "chat" then
      send theText to chat id theTarget
    else
      try
        send theText to participant theTarget of (1st account whose service type = iMessage)
      on error
        send theText to participant theTarget of (1st account whose service type = SMS)
      end try
    end if
  end tell
  return "ok"
end run`;

function runScript(script: string, argv: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile("/usr/bin/osascript", ["-e", script, ...argv], { timeout: 120_000 }, (error, stdout, stderr) => {
      if (!error) return done(stdout.trim());
      const text = `${stderr}`;
      if (/-1743/.test(text)) return fail(new Error("macOS ne permet pas à Orion de piloter Messages : Réglages Système, Confidentialité et sécurité, Automatisation, Orion, Messages."));
      if (/-1728|-1719|-1700/.test(text)) return fail(new Error("Messages ne connaît pas ce destinataire (ni en iMessage, ni en SMS) : vérifie le numéro."));
      fail(new Error(error.killed ? "Messages n'a pas répondu à temps." : `Messages n'a pas pu l'envoyer (${text.trim().slice(0, 200) || error.message}).`));
    });
  });
}

/** Les noms de contact de ces numéros ou e-mails, si les contacts sont autorisés. */
async function namesOf(handles: string[]): Promise<Record<string, string>> {
  const wanted = [...new Set(handles.filter(Boolean))];
  if (!wanted.length || !helperPath()) return {};
  try {
    return ((await callHelper("names", "contacts", { handles: wanted })).names as Record<string, string>) ?? {};
  } catch {
    return {};
  }
}

type Person = { name: string; phones: { label: string; value: string }[]; emails: string[] };

/** Les contacts qui portent ce nom (Contacts doit être autorisé dans macOS). */
async function peopleNamed(name: string): Promise<Person[]> {
  if (!helperPath() || !["granted", "limited"].includes(await permission("contacts"))) return [];
  const found = (await callHelper("query", "contacts", { query: name, limit: 5 }).catch(() => ({ contacts: [] }))) as { contacts?: Record<string, unknown>[] };
  return (found.contacts ?? []).map((c) => ({
    name: String(c.name ?? ""),
    phones: ((c.phones as { label: string; value: string }[]) ?? []).filter((p) => p.value),
    emails: ((c.emails as { value: string }[]) ?? []).map((e) => e.value).filter(Boolean),
  }));
}

/** Un numéro, ou une adresse e-mail : pas un nom à chercher. */
const isHandle = (who: string) => who.includes("@") || mm.phoneKey(who) !== null;

/** La seule personne qui porte ce nom, ou une phrase pour l'agent. */
async function onePerson(who: string): Promise<Person | string> {
  const people = await peopleNamed(who);
  if (people.length === 0) {
    return ["granted", "limited"].includes(await permission("contacts"))
      ? `Aucun contact ne correspond à « ${who} » : demande son numéro.`
      : `Je ne peux pas chercher « ${who} » : ses contacts ne sont pas autorisés dans Orion. Demande son numéro.`;
  }
  const exact = people.filter((p) => p.name.toLowerCase() === who.trim().toLowerCase());
  if (people.length > 1 && exact.length !== 1) return `Plusieurs contacts correspondent à « ${who} » : ${people.map((p) => p.name).join(", ")}. Précise lequel.`;
  return exact[0] ?? people[0];
}

/** Le numéro de mobile d'abord. */
function mainPhone(person: Person): string | undefined {
  return (person.phones.find((p) => /mobile|iphone|portable|cell/i.test(p.label)) ?? person.phones[0])?.value;
}

const chatTitle = (chat: mm.Chat, names: Record<string, string>) => chat.title || chat.members.map((m) => names[m] ?? m).join(", ") || chat.guid;

/** Les conversations avec quelqu'un : l'identifiant d'une conversation, un numéro ou un e-mail, un groupe nommé, un contact. */
async function findChats(db: ReturnType<typeof mm.open>, who: string): Promise<mm.Chat[] | string> {
  const byId = mm.chatsWith(db, [], who);
  if (byId.length) return byId;
  if (isHandle(who)) return mm.chatsWith(db, [who]);
  const named = mm.chatsNamed(db, who);
  if (named.length) return named;
  const person = await onePerson(who);
  if (typeof person === "string") return person;
  return mm.chatsWith(db, [...person.phones.map((p) => p.value), ...person.emails]);
}

async function messages(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (args.action === "prepare") return { text: JSON.stringify(await prepareMessage(String(args.to ?? ""))) };
  if (args.action === "send") return { text: await sendMessage(args) };
  const limit = typeof args.limit === "number" ? args.limit : undefined;
  const db = mm.open(mm.messagesDb());
  try {
    if (typeof args.with === "string") {
      const chats = await findChats(db, args.with);
      if (typeof chats === "string") throw new Error(chats);
      if (!chats.length) throw new Error(`Aucune conversation avec « ${args.with} » dans Messages.`);
      const list = mm.chatMessages(db, chats.map((c) => c.id), Math.min(limit ?? 40, 100));
      const names = await namesOf([...chats.flatMap((c) => c.members), ...list.map((m) => m.sender ?? "")]);
      return {
        mode: "chat",
        title: chats.map((c) => chatTitle(c, names)).join(" ; "),
        ids: chats.map((c) => c.guid),
        services: [...new Set(chats.map((c) => c.service))],
        messages: list.map((m) => ({ ...m, who: m.fromMe ? "Moi" : (m.sender && (names[m.sender] ?? m.sender)) || "?" })),
      };
    }
    if (typeof args.query === "string") {
      const list = mm.searchMessages(db, args.query, Math.min(limit ?? 30, 100));
      const chats = new Map(list.map((m) => [m.chat, mm.chatById(db, m.chat)]));
      const names = await namesOf([...[...chats.values()].flatMap((c) => c?.members ?? []), ...list.map((m) => m.sender ?? "")]);
      return {
        mode: "search",
        query: args.query,
        messages: list.map((m) => {
          const chat = chats.get(m.chat);
          return { ...m, who: m.fromMe ? "Moi" : (m.sender && (names[m.sender] ?? m.sender)) || "?", title: chat ? chatTitle(chat, names) : "", id: chat?.guid ?? "" };
        }),
      };
    }
    const recent = mm.recentChats(db, { unread: args.unread === true, limit: Math.min(limit ?? 20, 100) });
    const names = await namesOf(recent.flatMap((r) => [...r.chat.members, r.last.sender ?? ""]));
    return {
      mode: "list",
      chats: recent.map(({ chat, last, unread }) => ({
        id: chat.guid,
        title: chatTitle(chat, names),
        service: chat.service,
        group: chat.group,
        unread,
        last: { ...last, who: last.fromMe ? "Moi" : (last.sender && (names[last.sender] ?? last.sender)) || "?" },
      })),
    };
  } finally {
    db.close();
  }
}

/** Le destinataire d'un message : une conversation existante si possible (elle garde le bon service), sinon un numéro. */
async function prepareMessage(to: string): Promise<{ display: string; target: string; via: "chat" | "handle"; service: string }> {
  const who = to.trim();
  if (!who) throw new Error("Il faut un destinataire.");
  const db = mm.canRead(mm.messagesDb()) ? mm.open(mm.messagesDb()) : null;
  try {
    const fromChat = (chats: mm.Chat[], names: Record<string, string>) => {
      const chat = chats[0];
      const title = chatTitle(chat, names);
      const member = chat.members[0] ?? "";
      // « Marie Dupont (+33 6…) » ; le numéro seul quand on ne connaît pas son nom, et le nom seul pour un groupe.
      const display = chat.group || !member || title === member ? title : `${title} (${member})`;
      return { display, target: chat.guid, via: "chat" as const, service: chat.service || "iMessage" };
    };
    if (db) {
      const byId = mm.chatsWith(db, [], who);
      if (byId.length) return fromChat(byId, await namesOf(byId[0].members));
    }
    if (isHandle(who)) {
      const chats = db ? mm.chatsWith(db, [who]) : [];
      const names = await namesOf([who, ...chats.flatMap((c) => c.members)]);
      if (chats.length) return fromChat(chats, names);
      return { display: names[who] ? `${names[who]} (${who})` : who, target: who.replace(/[^\d+@.\w-]/g, ""), via: "handle", service: "iMessage" };
    }
    if (db) {
      const named = mm.chatsNamed(db, who);
      if (named.length === 1) return fromChat(named, await namesOf(named[0].members));
    }
    const person = await onePerson(who);
    if (typeof person === "string") throw new Error(person);
    const handles = [...person.phones.map((p) => p.value), ...person.emails];
    const chats = db ? mm.chatsWith(db, handles) : [];
    if (chats.length) return { ...fromChat(chats, {}), display: `${person.name} (${chats[0].members[0] ?? ""})` };
    const handle = mainPhone(person) ?? person.emails[0];
    if (!handle) throw new Error(`${person.name} n'a ni numéro ni e-mail dans ses contacts.`);
    return { display: `${person.name} (${handle})`, target: handle.replace(/[^\d+@.\w-]/g, ""), via: "handle", service: "iMessage" };
  } finally {
    db?.close();
  }
}

/** Envoie par Messages, puis vérifie dans la base qu'il est parti (quelques secondes au plus). */
async function sendMessage(args: Record<string, unknown>): Promise<string> {
  const target = String(args.target ?? "");
  const text = String(args.text ?? "");
  const display = String(args.display ?? target);
  if (!target || !text.trim()) throw new Error("Message incomplet.");
  const since = Date.now();
  await runScript(SEND_MESSAGE, [target, text, args.via === "chat" ? "chat" : "handle"]);
  if (!mm.canRead(mm.messagesDb())) return `Message remis à Messages pour ${display}.`;
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 750));
    const db = mm.open(mm.messagesDb());
    try {
      const sent = mm.sentSince(db, target, text, since);
      if (sent?.error) throw new Error(`Messages n'a pas pu l'envoyer à ${display} (ni iMessage ni SMS) : il est marqué « Non distribué » dans Messages.`);
      if (sent) return `Message envoyé à ${display}.`;
    } finally {
      db.close();
    }
  }
  return `Message remis à Messages pour ${display} ; il n'apparaît pas encore dans la conversation.`;
}

async function calls(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (typeof args.call === "string") return { text: await startCall(args.call) };
  const db = mm.open(mm.callsDb());
  try {
    const from = Number(args.from);
    const to = Number(args.to);
    let list = mm.callHistory(db, { from, to, limit: 1000 });
    if (typeof args.with === "string") {
      const keys = new Set<string>();
      if (isHandle(args.with)) keys.add(mm.handleKey(args.with));
      else {
        const person = await onePerson(args.with);
        if (typeof person === "string") throw new Error(person);
        for (const h of [...person.phones.map((p) => p.value), ...person.emails]) keys.add(mm.handleKey(h));
      }
      list = list.filter((c) => keys.has(mm.handleKey(c.number)));
    }
    if (args.missed === true) list = list.filter((c) => !c.outgoing && !c.answered);
    const shown = list.slice(0, Math.min(typeof args.limit === "number" ? args.limit : 50, 200));
    const names = await namesOf(shown.filter((c) => !c.name).map((c) => c.number));
    return { from, to, total: list.length, calls: shown.map((c) => ({ ...c, ...(c.name || !names[c.number] ? {} : { name: names[c.number] }) })) };
  } finally {
    db.close();
  }
}

/** Ouvre l'appel sur le Mac (il passe par l'iPhone) : macOS demande à l'utilisateur de confirmer. */
async function startCall(who: string): Promise<string> {
  let number = who.trim();
  let display = number;
  if (!mm.phoneKey(number)) {
    const person = await onePerson(number);
    if (typeof person === "string") throw new Error(person);
    const phone = mainPhone(person);
    if (!phone) throw new Error(`${person.name} n'a pas de numéro dans ses contacts.`);
    number = phone;
    display = `${person.name} (${phone})`;
  } else {
    const names = await namesOf([number]);
    if (names[number]) display = `${names[number]} (${number})`;
  }
  const dial = number.replace(/[^\d+]/g, "");
  if (!/^\+?\d{3,15}$/.test(dial)) throw new Error(`« ${who} » n'est pas un numéro qu'on peut appeler.`);
  await shell.openExternal(`tel:${dial}`);
  return `L'appel vers ${display} est proposé sur le Mac : l'utilisateur doit le confirmer dans la fenêtre de macOS (il passe par son iPhone, avec « Appels depuis l'iPhone » dans FaceTime). C'est lui qui parle : tu n'entends rien.`;
}

// ---------------------------------------------------------------- Les codes de connexion (ticket #41)

/** Un code ne sert qu'une fois : les messages déjà lus pour un code, gardés une heure. */
const usedCodes = new Map<number, number>();
/** Ce que le Mac a tapé (ou ouvert) dans l'heure, pour les limites (`codeLimit` : 10 par heure, 3 par site). */
const typedCodes: { at: number; domain: string }[] = [];
const CODE_SINCE_MS = 5 * 60_000;
const CODE_WAIT_MS = 75_000;
const CODE_POLL_MS = 1500;
/** Les mails, par le service (« codes-mail ») : une première fois après 4 s (le SMS a sa chance), puis toutes les 10 s. */
const MAIL_FIRST_MS = 4000;
const MAIL_EVERY_MS = 10_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * L'agent se connecte à un site pour l'utilisateur, et la page demande le code qu'elle vient d'envoyer : attendre le SMS
 * (5 minutes en arrière, 75 secondes en avant), et, si l'utilisateur le permet, le mail (le service le cherche dans
 * Gmail : `mailWatch`) ; vérifier qu'il vient du site et qu'il peut se lire seul, puis le taper dans la page des agents,
 * seulement si elle est sur ce site. Un lien de connexion reçu par mail s'ouvre dans la même page, s'il est sur ce site.
 * Le code ne va jamais à l'agent (une page piégée ne peut pas lui faire taper ailleurs le code d'un autre site), ni le
 * texte du message. `never` : « Ne jamais lire les codes de… » ; `mail`, `request` : deviceAccess.ts.
 */
async function loginCode(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const site = mm.siteOf(String(args.site ?? ""));
  if (!site) throw new Error("Il faut le site de la page qui demande le code (son adresse, par exemple lumen.fr).");
  const never = Array.isArray(args.never) ? args.never.filter((s): s is string => typeof s === "string") : [];
  const before = mm.refusedCategory(site) ?? (mm.neverListed(never, site) ? "user" : null);
  if (before) return { site: site.domain, refused: before };
  const now = Date.now();
  const limit = mm.codeLimit(typedCodes, site.domain, now);
  if (limit) return { site: site.domain, limit };
  for (const [id, at] of usedCodes) if (now - at > 60 * 60_000) usedCodes.delete(id);
  const since = now - CODE_SINCE_MS;
  const deadline = now + Math.min(typeof args.waitMs === "number" ? args.waitMs : CODE_WAIT_MS, CODE_WAIT_MS);
  const db = mm.open(mm.messagesDb());
  const mail = args.mail === true && typeof args.request === "string" ? mailWatch(args.request) : null;
  try {
    for (;;) {
      for (const message of mm.receivedSince(db, since)) {
        if (usedCodes.has(message.id)) continue;
        const found = mm.extractCode(message.text);
        if (!found || !mm.belongsTo(message, found, site)) continue;
        const refused = mm.refusedCategory(site, message) ?? (mm.neverListed(never, site, message.sender) ? "user" : null);
        const from = { site: site.domain, sender: message.sender, service: message.service, at: message.at };
        if (refused) return { ...from, refused };
        // Le code ne va jamais à l'agent : le Mac le tape dans la page des agents, si elle est sur ce site.
        const filled = await fillLoginCode(found.code, site.domain);
        if (filled === "filled") {
          usedCodes.set(message.id, Date.now());
          typedCodes.push({ at: Date.now(), domain: site.domain });
        }
        return { ...from, found: true, filled: filled === "filled", ...(filled === "filled" ? {} : { page: filled }) };
      }
      const got = mail?.take();
      if (got) return fromMail(got, site, never);
      if (Date.now() >= deadline) return { site: site.domain, found: false, waited: Math.round((Date.now() - now) / 1000), ...(mail ? { mail: true } : {}) };
      await sleep(CODE_POLL_MS);
    }
  } finally {
    db.close();
    mail?.stop();
  }
}

/** Ce que le service a trouvé dans les mails (apps/sync/src/codes.ts) : jamais le texte d'un mail. */
type MailCode = {
  found?: boolean;
  code?: string;
  link?: string;
  elsewhere?: string;
  ambiguous?: boolean;
  refused?: string;
  sender?: string;
  address?: string;
  account?: string;
  at?: number;
};

/**
 * Pendant l'attente du SMS, le service cherche le code dans les mails (`POST /orion/v1/codes/mail`, avec la clé de cet
 * appareil) : la première réponse qui compte (un code, un lien, un refus) est gardée pour `take`. Un 409 : la demande est
 * finie (le service n'attend plus) ; une erreur : les mails s'arrêtent là, le SMS continue.
 */
function mailWatch(request: string): { take: () => MailCode | null; stop: () => void } {
  let stopped = false;
  let result: MailCode | null = null;
  void (async () => {
    await sleep(MAIL_FIRST_MS);
    while (!stopped) {
      const reply = await callService<MailCode>("/codes/mail", { request }).catch((e: Error) => {
        if ((e as { status?: number }).status !== 409) console.error(`Codes de connexion : ${e.message}`);
        return null;
      });
      if (!reply || stopped) return;
      if (reply.found || reply.refused || reply.elsewhere || reply.ambiguous) {
        result = reply;
        return;
      }
      await sleep(MAIL_EVERY_MS);
    }
  })();
  return {
    take: () => {
      const got = result;
      result = null;
      return got;
    },
    stop: () => {
      stopped = true;
    },
  };
}

/** Un code (ou un lien) trouvé dans un mail : revérifié ici (« jamais », le domaine du lien), puis tapé ou ouvert par le Mac. */
async function fromMail(got: MailCode, site: mm.Site, never: string[]): Promise<Record<string, unknown>> {
  const from = { site: site.domain, via: "mail", ...(got.sender ? { sender: got.sender } : {}), ...(got.account ? { account: got.account } : {}), ...(got.at ? { at: got.at } : {}) };
  const refused = got.refused ?? (mm.neverListed(never, site, `${got.sender ?? ""} <${got.address ?? ""}>`) ? "user" : null);
  if (refused) return { ...from, refused };
  if (got.ambiguous) return { ...from, found: false, ambiguous: true };
  if (got.code) {
    const filled = await fillLoginCode(got.code, site.domain);
    if (filled === "filled") typedCodes.push({ at: Date.now(), domain: site.domain });
    return { ...from, found: true, filled: filled === "filled", ...(filled === "filled" ? {} : { page: filled }) };
  }
  if (got.link && linkOnSite(got.link, site.domain)) {
    const opened = await openLoginLink(got.link, site.domain);
    if (opened === "opened") typedCodes.push({ at: Date.now(), domain: site.domain });
    return { ...from, found: true, link: true, opened: opened === "opened", ...(opened === "opened" ? {} : { page: opened }) };
  }
  // Un lien qui mène ailleurs (un traceur) : jamais ouvert, on dit seulement où.
  let elsewhere = got.elsewhere ?? "";
  if (!elsewhere && got.link) {
    try {
      elsewhere = new URL(got.link).hostname;
    } catch {
      elsewhere = "une autre adresse";
    }
  }
  return { ...from, found: false, elsewhere };
}
