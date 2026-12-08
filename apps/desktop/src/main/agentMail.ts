/**
 * Le courrier des agents (ticket #50, phase 1 : la réception seule ; fonction « agent-mail » d'Orion Sync) : chaque agent
 * peut avoir sa propre adresse (`lea.exemple@orionspace.app`), pour s'inscrire sur un site, recevoir un code, un devis,
 * une facture ou une confirmation, sans passer par la boîte de l'utilisateur. Rien ne part de ces adresses.
 *
 * - Les adresses (`mailAddress`, une par agent) et les mails (`agentMail`, `parent` : l'agent) arrivent par la synchro
 *   (sync.ts), écrits par le service seul : l'app ne les renvoie jamais. Gardés ici (userData/agent-mail.json), sans le
 *   corps des mails, pour que l'onglet Courrier et la boîte s'affichent tout de suite.
 * - Le reste passe par les routes d'Orion Sync, avec la clé de cet appareil : créer, couper ou rouvrir une adresse, lire
 *   un mail (le serveur le marque lu), le marquer, le supprimer, ranger une pièce jointe dans Documents, bloquer un
 *   expéditeur, l'usage du mois. Le service met ensuite les fiches à jour, sur tous les appareils.
 * - « Supprimer » cache le mail tout de suite ; la route DELETE ne part qu'après quelques secondes, sans « Annuler »
 *   entre-temps (`PendingRemovals`, shared/agentMail.ts). L'app qui se ferme les fait partir tout de suite.
 * - La consigne de l'agent (`mailNotes`, persona.ts) : seulement avec « agent-mail » et une adresse ouverte.
 *
 * Ni Electron ni Node au-delà de ce que l'app iOS sait faire (apps/mobile/src/shims) : le même code y tourne.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_MAIL_UNDO_MS,
  PendingRemovals,
  accountOf,
  agentMailOf,
  displayName,
  inbox,
  mailAddressOf,
  mailNotesText,
  mailReadOf,
  serviceErrorOf,
  usageOf,
} from "../shared/agentMail";
import type { Agent, AgentMail, AgentMailAccount, AgentMailRead, AgentMailUsage, MailAddress, MailAddressResult } from "../shared/types";
import { getPreferences } from "./preferences";
import { fetchService, serviceHas } from "./sync";

type Store = { addresses: Record<string, MailAddress>; mails: Record<string, AgentMail> };

const file = () => join(app.getPath("userData"), "agent-mail.json");
let store: Store | null = null;
const listeners = new Set<() => void>();
const removals = new PendingRemovals(AGENT_MAIL_UNDO_MS, () => notify());

function load(): Store {
  if (!store) {
    try {
      const saved = JSON.parse(readFileSync(file(), "utf8")) as Partial<Store>;
      store = { addresses: saved.addresses ?? {}, mails: saved.mails ?? {} };
    } catch {
      store = { addresses: {}, mails: {} }; // premier lancement
    }
  }
  return store;
}

function notify(): void {
  for (const listener of listeners) listener();
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
  renameSync(tmp, file());
  notify();
}

/** L'interface suit les adresses et les boîtes (`orion:agentMail`). */
export function onAgentMail(listener: () => void): void {
  listeners.add(listener);
}

/** Le serveur donne une adresse à chaque agent qui le veut (fonction « agent-mail »). */
export function agentMailAvailable(): boolean {
  return serviceHas("agent-mail");
}

// ---------------------------------------------------------------- Les fiches (sync.ts)

/** Synchro : la fiche `mailAddress` d'un agent (`null` : retirée). Renvoie true si elle a changé ici. */
export function putMailAddress(agentId: string, data: unknown): boolean {
  const all = load().addresses;
  const address = data === null ? null : mailAddressOf(agentId, data);
  if (data !== null && !address) return false;
  if (!address) {
    if (!(agentId in all)) return false;
    delete all[agentId];
  } else {
    if (JSON.stringify(all[agentId]) === JSON.stringify(address)) return false;
    all[agentId] = address;
  }
  save();
  return true;
}

/** Synchro : la fiche `agentMail` d'un mail (`null` : effacé). Renvoie true s'il a changé ici. */
export function putAgentMail(id: string, parent: string | null, data: unknown): boolean {
  const all = load().mails;
  const mail = data === null ? null : agentMailOf(id, parent, data);
  if (data !== null && !mail) return false;
  if (!mail) {
    if (!(id in all)) return false;
    delete all[id];
  } else {
    if (JSON.stringify(all[id]) === JSON.stringify(mail)) return false;
    all[id] = mail;
  }
  save();
  return true;
}

/** Sa forme, pour la synchro (sync.ts, `wellFormed`). */
export function wellFormedMailAddress(data: unknown): boolean {
  return mailAddressOf("", data) !== null;
}

export function wellFormedAgentMail(parent: string | null, data: unknown): boolean {
  return agentMailOf("ml_", parent, data) !== null;
}

/** Un autre serveur : ses adresses et ses mails ne sont pas ceux d'ici. */
export function clearAgentMail(): void {
  const s = load();
  if (Object.keys(s.addresses).length === 0 && Object.keys(s.mails).length === 0) return;
  store = { addresses: {}, mails: {} };
  save();
}

// ---------------------------------------------------------------- Ce que l'interface lit

/** Les adresses de tous les agents ; vide sans « agent-mail ». */
export function listMailAddresses(): MailAddress[] {
  if (!agentMailAvailable()) return [];
  return Object.values(load().addresses).sort((a, b) => a.createdAt - b.createdAt);
}

export function addressOf(agentId: string): MailAddress | undefined {
  return agentMailAvailable() ? load().addresses[agentId] : undefined;
}

/** La boîte d'un agent, sans les mails qu'on vient de supprimer (qu'on peut encore annuler). */
export function listAgentMail(agentId: string): AgentMail[] {
  if (!agentMailAvailable()) return [];
  return inbox(Object.values(load().mails).filter((m) => m.agentId === agentId && !removals.has(m.id)));
}

// ---------------------------------------------------------------- Le service

async function call(path: string, method: string, body?: unknown): Promise<{ status: number; data: unknown }> {
  if (!agentMailAvailable()) throw new Error("Ton serveur ne donne pas encore d'adresse aux agents. Il faut mettre à jour son service Orion.");
  let res: Response;
  try {
    res = await fetchService(path, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("Ton serveur ne répond pas. Vérifie ta connexion à Internet.");
  }
  const data = res.status === 204 ? null : ((await res.json().catch(() => null)) as unknown);
  if (!res.ok) {
    const error = serviceErrorOf(res.status, data);
    throw Object.assign(new Error(error.message), { status: res.status, code: error.code, suggestion: error.suggestion });
  }
  return { status: res.status, data };
}

/** Le domaine, la fin des adresses et sa proposition, relus chez orionspace.ai par le serveur. */
export async function mailAccount(): Promise<AgentMailAccount> {
  return accountOf((await call("/agent-mail", "GET")).data);
}

/** Range tout de suite l'adresse que rend le service (la synchro la confirme ensuite, avec ses étiquettes). */
function keepAddress(agentId: string, raw: unknown): MailAddress {
  const before = load().addresses[agentId];
  const address = mailAddressOf(agentId, { tags: before?.tags ?? [], ...(raw as object) });
  if (!address) throw new Error("Ton serveur a répondu sans l'adresse. Réessaie dans un instant.");
  putMailAddress(agentId, address);
  return address;
}

/**
 * « Créer son adresse » : le prénom de l'agent et « Léa (pour Thanh Tran) ». `handle` : la fin des adresses, choisie la
 * première fois (`handle_needed`). Un refus prévu (`handle_needed`, `taken`, `too_many`, `invalid`) revient avec son
 * message, pour l'afficher sous le bouton.
 */
export async function createMailAddress(agent: Pick<Agent, "id" | "name">, handle?: string): Promise<MailAddressResult> {
  const body = { name: agent.name, display: displayName(agent.name, getPreferences().name), ...(handle ? { handle } : {}) };
  try {
    const { data } = await call(`/agents/${encodeURIComponent(agent.id)}/address`, "POST", body);
    return { ok: true, address: keepAddress(agent.id, data) };
  } catch (e) {
    const { code, suggestion, message } = e as Error & { code?: string; suggestion?: string };
    if (!code) throw e;
    return { ok: false, code, error: message, ...(suggestion ? { suggestion } : {}) };
  }
}

/** « Couper l'adresse » ou « Rouvrir ». */
export async function setMailAddressState(agentId: string, state: "open" | "closed"): Promise<MailAddress> {
  const { data } = await call(`/agents/${encodeURIComponent(agentId)}/address`, "PATCH", { state });
  return keepAddress(agentId, data);
}

/** Le mail en entier, lu à la demande, jamais gardé ici. Le serveur le marque lu ; la boîte le montre tout de suite. */
export async function readAgentMail(id: string): Promise<AgentMailRead> {
  const mail = mailReadOf((await call(`/agent-mail/${id}`, "GET")).data);
  markHere(id, { read: true });
  return mail;
}

function markHere(id: string, patch: { read?: boolean; pinned?: boolean }): void {
  const mail = load().mails[id];
  if (!mail) return;
  const next = { ...mail, ...patch };
  if (JSON.stringify(next) === JSON.stringify(mail)) return;
  load().mails[id] = next;
  save();
}

/** Lu ou non lu, épinglé ou non : ici tout de suite, puis sur le serveur (et de là sur les autres appareils). */
export async function markAgentMail(id: string, patch: { read?: boolean; pinned?: boolean }): Promise<void> {
  const before = load().mails[id];
  markHere(id, patch);
  try {
    await call(`/agent-mail/${id}`, "PATCH", patch);
  } catch (e) {
    if (before) {
      load().mails[id] = before;
      save();
    }
    throw e;
  }
}

/** « Supprimer » : le mail disparaît tout de suite ; il n'est effacé du serveur qu'après quelques secondes. */
export function removeAgentMail(id: string): void {
  removals.add(id, async () => {
    try {
      await call(`/agent-mail/${id}`, "DELETE");
    } catch (e) {
      // Déjà parti (effacé sur un autre appareil) : c'est ce qu'on voulait. Sinon, il revient dans la boîte.
      if ((e as { status?: number }).status !== 404) {
        console.error(`Courrier : ${id} n'a pas pu être supprimé (${(e as Error).message}).`);
        return;
      }
    }
    if (id in load().mails) {
      delete load().mails[id];
      save();
    }
  });
}

/** « Annuler » : le mail revient, s'il n'est pas déjà parti. */
export function undoRemoveAgentMail(id: string): boolean {
  return removals.cancel(id);
}

/** L'app se ferme (ou passe en arrière-plan sur iOS) : les suppressions en attente partent tout de suite. */
export function flushAgentMailRemovals(): Promise<void> {
  return removals.flush();
}

/** « Ranger » la pièce jointe n° `n` dans Documents ; le mail le sait ici tout de suite. */
export async function fileAttachment(id: string, n: number): Promise<{ documentId: string }> {
  const { data } = await call(`/agent-mail/${id}/file`, "POST", { n });
  const documentId = typeof (data as { documentId?: unknown } | null)?.documentId === "string" ? (data as { documentId: string }).documentId : "";
  if (!documentId) throw new Error("Ton serveur n'a pas pu ranger cette pièce jointe. Réessaie dans un instant.");
  const mail = load().mails[id];
  if (mail) {
    load().mails[id] = { ...mail, attachments: mail.attachments.map((a) => (a.n === n ? { ...a, documentId } : a)) };
    save();
  }
  return { documentId };
}

/** Bloquer un expéditeur de cette adresse (une adresse, ou `@domaine`) : ses mails n'arriveront plus. */
export async function blockSender(address: string, sender: string): Promise<void> {
  await call("/agent-mail/block", "POST", { address, sender });
  editBlocked(address, (list) => [...new Set([...list, sender])]);
}

export async function unblockSender(address: string, sender: string): Promise<void> {
  await call("/agent-mail/block", "DELETE", { address, sender });
  editBlocked(address, (list) => list.filter((s) => s !== sender));
}

function editBlocked(address: string, change: (list: string[]) => string[]): void {
  const entry = Object.values(load().addresses).find((a) => a.address === address);
  if (!entry) return;
  load().addresses[entry.agentId] = { ...entry, blocked: change(entry.blocked) };
  save();
}

/** Les mails reçus ce mois-ci ; null si orionspace.ai ne répond pas (la ligne ne s'affiche pas). */
export async function mailUsage(): Promise<AgentMailUsage | null> {
  try {
    return usageOf((await call("/agent-mail/usage", "GET")).data);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- La consigne (persona.ts)

/** Son adresse, et ce qu'il en fait : seulement avec « agent-mail » et une adresse ouverte. */
export function mailNotes(speaker: Agent | undefined): string[] {
  if (!speaker) return [];
  const address = addressOf(speaker.id);
  return address?.state === "open" ? mailNotesText(address.email) : [];
}
