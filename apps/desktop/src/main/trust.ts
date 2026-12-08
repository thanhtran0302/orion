/**
 * Les niveaux de confiance (ticket 7 ; apps/sync/src/trust.ts, access.ts, journal.ts) : ce que l'app en garde et en
 * demande au service.
 *
 * - **Les autorisations** (`grant`) : écrites par l'appareil (« Toujours autoriser exactement cette commande pour
 *   Léa ») ou par le service (une carte de lecture ou de modification), retirées d'un toucher dans les Réglages, sur
 *   tous les appareils. Rangées dans userData/grants.json (retirées : `data: null`, gardées avec leur date) ; elles ne
 *   partent qu'à un service qui annonce `trust` (sync.ts).
 * - **Les cartes de lecture et de modification** (`access`) : écrites par le service seul, gardées dans
 *   userData/access.json pour s'afficher tout de suite au lancement ; la réponse repart au service.
 * - **Le journal** (« Ce que tes agents ont fait ») : lu au service page par page, exporté en tableur.
 *
 * Ni Electron ni Node au-delà de ce que l'app iOS sait faire (apps/mobile/src/shims) : le même code y tourne.
 */
import { app, Notification } from "electron";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accessTitle, accessWhere, commandGrant, isGrant } from "../shared/trust";
import type { AccessChoice, AccessRequest, Grant, JournalPage } from "../shared/types";
import { changed } from "./changes";
import { saveDownload } from "./downloads";
import { journalFileName } from "./localDates";
import { callService, fetchService, serviceHas } from "./sync";

type Stored = { data: Omit<Grant, "id"> | null; at: number };

const grantsFile = () => join(app.getPath("userData"), "grants.json");
const accessFile = () => join(app.getPath("userData"), "access.json");
let grants: Record<string, Stored> | null = null;
let requests: Record<string, AccessRequest> | null = null;
const listeners = new Set<() => void>();
let attention: ((request: AccessRequest) => void) | undefined;
let device = () => "";

function write(file: string, data: unknown): void {
  const tmp = file + ".tmp";
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  renameSync(tmp, file);
}

function read<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback; // premier lancement
  }
}

function loadGrants(): Record<string, Stored> {
  grants ??= read<{ grants?: Record<string, Stored> }>(grantsFile(), {}).grants ?? {};
  return grants;
}

function loadRequests(): Record<string, AccessRequest> {
  requests ??= read<Record<string, AccessRequest>>(accessFile(), {});
  return requests;
}

function announce(): void {
  for (const listener of listeners) listener();
}

/** L'interface suit les cartes et les autorisations (`orion:trust`). */
export function onTrust(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Une carte vient d'arriver : la fenêtre la montre, ou une notification de macOS si elle n'est pas devant. */
export function onAccessAttention(listener: (request: AccessRequest) => void): void {
  attention = listener;
}

/** L'identifiant de cet appareil, noté sur les autorisations qu'il crée (`createdBy`). */
export function setTrustDevice(id: () => string): void {
  device = id;
}

export function trustAvailable(): boolean {
  return serviceHas("trust");
}

// ---------------------------------------------------------------- Les autorisations

export function listGrants(): Grant[] {
  if (!trustAvailable()) return [];
  return Object.entries(loadGrants())
    .flatMap(([id, g]) => (g.data && isGrant(g.data) ? [{ ...g.data, id }] : []))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** « Toujours autoriser exactement cette commande pour {Agent} » : la même déjà là est rendue telle quelle. */
export function allowCommand(agentId: string, command: string): Grant {
  if (!trustAvailable()) throw new Error("Ton serveur ne sait pas encore garder cette autorisation.");
  if (!agentId || !command) throw new Error("Cette demande ne se retient pas.");
  const existing = listGrants().find((g) => g.type === "agent_command" && g.agentId === agentId && g.command === command);
  if (existing) return existing;
  const id = `g_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const at = Date.now();
  const data = commandGrant(agentId, command.slice(0, 20_000), at, device() || undefined);
  loadGrants()[id] = { data, at };
  write(grantsFile(), { grants: loadGrants() });
  changed();
  announce();
  return { ...data, id };
}

/** « Retirer » : tout de suite, sur tous tes appareils. */
export function removeGrant(id: string): void {
  const mine = loadGrants()[id];
  if (!mine?.data) return;
  loadGrants()[id] = { data: null, at: Date.now() };
  write(grantsFile(), { grants: loadGrants() });
  changed();
  announce();
}

/** Les fiches d'ici, pour l'envoi, retirées comprises (`data: null`) : avec leur date, la plus récente gagne. */
export function grantRecords(): { id: string; parent: string; data: Omit<Grant, "id"> | null; at: number }[] {
  return Object.entries(loadGrants()).map(([id, g]) => ({ id, parent: g.data ? (g.data.scope === "conversation" && g.data.conversationId ? g.data.conversationId : g.data.agentId) : "", data: g.data, at: g.at }));
}

/** Une fiche reçue du serveur (`data: null` : retirée). Faux si celle d'ici est plus récente, ou la même. */
export function putGrantRecord(id: string, data: object | null, at: number): boolean {
  const mine = loadGrants()[id];
  if (mine && mine.at > at) return false;
  if (mine && mine.at === at && JSON.stringify(mine.data) === JSON.stringify(data)) return false;
  if (!mine && !data) return false;
  loadGrants()[id] = { data: data as Omit<Grant, "id"> | null, at };
  write(grantsFile(), { grants: loadGrants() });
  announce();
  return true;
}

// ---------------------------------------------------------------- Les cartes de lecture et de modification

/** Celles qui attendent, et les 50 dernières réglées (leur ligne sous la réponse). */
export function listRequests(): AccessRequest[] {
  if (!trustAvailable()) return [];
  return Object.values(loadRequests()).sort((a, b) => a.createdAt - b.createdAt);
}

/** Une fiche venue du serveur (synchro). Renvoie true si elle a changé. */
export function putRequest(request: AccessRequest): boolean {
  const all = loadRequests();
  const before = all[request.id];
  if (JSON.stringify(before) === JSON.stringify(request)) return false;
  all[request.id] = request;
  const done = Object.values(all)
    .filter((r) => r.state !== "pending")
    .sort((a, b) => b.createdAt - a.createdAt);
  for (const old of done.slice(50)) delete all[old.id];
  write(accessFile(), all);
  announce();
  if (!before && request.state === "pending") attention?.(request);
  return true;
}

export function dropRequest(id: string): boolean {
  const all = loadRequests();
  if (!all[id]) return false;
  delete all[id];
  write(accessFile(), all);
  announce();
  return true;
}

/** Un autre serveur : ses cartes et ses autorisations viendront de lui. */
export function clearTrust(): void {
  requests = {};
  grants = {};
  write(accessFile(), requests);
  write(grantsFile(), { grants });
  announce();
}

/** La réponse à une carte : le service relaie l'appel (ou pas), et écrit l'autorisation demandée. */
export async function answerRequest(id: string, choice: AccessChoice): Promise<AccessRequest> {
  const res = await fetchService(`/access/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision: choice }),
    signal: AbortSignal.timeout(60_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access?: Omit<AccessRequest, "id">; error?: { message?: string } };
  if (!res.ok || !data.access) throw new Error(data.error?.message ?? "Ta réponse n'est pas arrivée au serveur. Réessaie.");
  const request = { ...data.access, id };
  putRequest(request);
  return request;
}

/** La notification de macOS pour une carte qui attend (iOS : celle du serveur). */
export function notifyRequest(request: AccessRequest, show: () => void): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: accessTitle(request), body: accessWhere(request) });
  n.on("click", show);
  n.show();
}

// ---------------------------------------------------------------- Le journal

export function journal(options: { before?: number; agentId?: string; conversationId?: string; limit?: number } = {}): Promise<JournalPage> {
  const query = new URLSearchParams();
  if (options.before) query.set("before", String(options.before));
  if (options.agentId) query.set("agent", options.agentId);
  if (options.conversationId) query.set("conversation", options.conversationId);
  query.set("limit", String(Math.min(200, Math.max(1, options.limit ?? 50))));
  return callService<JournalPage>(`/journal?${query}`);
}

/** Le tableur des dates choisies : sur le Mac dans Téléchargements, sur iOS dans la feuille de partage. */
export async function exportJournal(from: number, to: number): Promise<{ saved: string | null }> {
  const res = await fetchService(`/journal.csv?from=${Math.floor(from)}&to=${Math.floor(to)}`);
  if (!res.ok) {
    const message = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
    throw new Error(message ?? `Le serveur a répondu ${res.status}.`);
  }
  // Les jours choisis, à l'heure de l'appareil (localDates.ts) : en UTC, le nom reculait ou avançait d'un jour.
  return { saved: await saveDownload(journalFileName(from, to), new Uint8Array(await res.arrayBuffer())) };
}

export async function clearJournal(): Promise<void> {
  const res = await fetchService("/journal", { method: "DELETE" });
  if (!res.ok && res.status !== 204) throw new Error(`Le serveur a répondu ${res.status}.`);
}
