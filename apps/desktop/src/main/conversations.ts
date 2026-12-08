/** Conversations (directes ou de groupe), gardées en local (userData/conversations.json). */
import { app } from "electron";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MASTER_ID, type ChatMessage, type Conversation, type ConversationSummary, type GroupInput } from "../shared/types";
import type { TrustLevel } from "../shared/types";
import { getAgent } from "./agents";
import { changed, removed } from "./changes";
import { canThread, forkPoint, newThread, threadsOf } from "../shared/threads";
import { previewText } from "../shared/copy";
import { hidePaths } from "../shared/paths";

const file = () => join(app.getPath("userData"), "conversations.json");
const conversations = new Map<string, Conversation>();
let saveTimer: NodeJS.Timeout | undefined;

/**
 * Les conversations du disque. Un fichier illisible, ou une conversation abîmée, ne fait pas perdre le reste : chaque
 * conversation se lit à part, et le fichier tel qu'il était est gardé à côté (`conversations.json.illisible-<date>`)
 * avant que le prochain enregistrement ne le remplace. Avant, la lecture s'arrêtait à la première erreur en silence,
 * et l'enregistrement suivant réécrivait le fichier avec seulement ce qui avait été lu.
 */
export function loadConversations(): void {
  let text: string;
  try {
    text = readFileSync(file(), "utf8");
  } catch {
    return; // premier lancement
  }
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) return keepUnreadable(text, "illisible");
  let skipped = 0;
  for (const c of list as Partial<Conversation>[]) {
    try {
      if (!c || typeof c !== "object" || typeof c.id !== "string") throw new Error("sans identifiant");
      // Conversations d'avant les agents : ce sont des conversations directes avec Orion.
      const conversation = { kind: "direct", agentIds: [MASTER_ID], ...c } as Conversation;
      if (!Array.isArray(conversation.messages)) conversation.messages = [];
      for (const m of conversation.messages) if (m.role === "assistant") m.agentId ??= conversation.agentIds[0];
      conversations.set(conversation.id, conversation);
    } catch {
      skipped++;
    }
  }
  if (skipped) keepUnreadable(text, `${skipped} conversation(s) abîmée(s)`);
}

function keepUnreadable(text: string, why: string): void {
  const copy = `${file()}.illisible-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try {
    writeFileSync(copy, text, { mode: 0o600 });
    console.error(`Conversations : ${why}, le fichier d'origine est gardé dans ${copy}.`);
  } catch (e) {
    console.error(`Conversations : ${why}, et la copie du fichier a échoué :`, e);
  }
}

/** Écrit sur disque, regroupé sur 400 ms (les réponses arrivent mot par mot). */
export function scheduleSave(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveLater, 400);
}

/** L'enregistrement regroupé : une erreur (disque plein) ne fait pas tomber l'app, il réessaie dans 5 s. */
function saveLater(): void {
  try {
    flush();
  } catch (e) {
    console.error("Conversations : enregistrement impossible, nouvel essai dans 5 s :", e);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveLater, 5000);
  }
}

export function flush(): void {
  clearTimeout(saveTimer);
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify([...conversations.values()]), { mode: 0o600 });
  renameSync(tmp, file());
  changed();
}

export function getConversation(id: string): Conversation | undefined {
  return conversations.get(id);
}

export function allConversations(): Conversation[] {
  return [...conversations.values()];
}

/** Conversation avec un agent (Orion par défaut), ou libre, sans agent (`null`). */
export function createConversation(agentId: string | null = MASTER_ID): Conversation {
  if (agentId !== null && !getAgent(agentId)) throw new Error("Agent introuvable.");
  const now = Date.now();
  const conversation: Conversation = {
    id: randomUUID(),
    kind: "direct",
    title: "Nouvelle conversation",
    agentIds: agentId === null ? [] : [agentId],
    sessionId: `orion-${randomUUID()}`,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  conversations.set(conversation.id, conversation);
  scheduleSave();
  return conversation;
}

function cleanGroup(input: GroupInput): GroupInput {
  const name = input.name.trim().replace(/\s+/g, " ").slice(0, 40);
  if (!name) throw new Error("Donne un nom au groupe.");
  const agentIds = [...new Set(input.agentIds)].filter((id) => getAgent(id));
  if (agentIds.length < 2) throw new Error("Un groupe réunit au moins deux agents.");
  const maxTurns = Math.min(12, Math.max(1, Math.round(input.maxTurns || 6)));
  const brief = typeof input.brief === "string" ? input.brief.trim().slice(0, 4000) : "";
  return { name, agentIds, mode: input.mode === "mentions" ? "mentions" : "round", maxTurns, ...(brief ? { brief } : {}) };
}

/** `extra` : l'équipe d'où vient le groupe (teams.ts). */
export function createGroup(input: GroupInput, extra: Pick<Conversation, "template"> = {}): Conversation {
  const group = cleanGroup(input);
  const now = Date.now();
  const conversation: Conversation = {
    ...extra,
    id: randomUUID(),
    kind: "group",
    title: group.name,
    agentIds: group.agentIds,
    sessionId: `orion-g-${randomUUID()}`,
    sessions: {},
    cursors: {},
    mode: group.mode,
    maxTurns: group.maxTurns,
    ...(group.brief ? { brief: group.brief } : {}),
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  conversations.set(conversation.id, conversation);
  flush();
  return conversation;
}

export function updateGroup(id: string, input: GroupInput): Conversation {
  const conversation = conversations.get(id);
  if (!conversation || conversation.kind !== "group") throw new Error("Groupe introuvable.");
  const group = cleanGroup(input);
  Object.assign(conversation, { title: group.name, agentIds: group.agentIds, mode: group.mode, maxTurns: group.maxTurns, updatedAt: Date.now() });
  if (input.brief !== undefined) {
    if (group.brief) conversation.brief = group.brief;
    else delete conversation.brief;
  }
  flush();
  return conversation;
}

/**
 * Épingle un groupe ou une conversation libre en haut de la liste, ou le détache. Sa date de modification ne bouge
 * pas : détachée, la conversation reprend sa place parmi les récentes.
 */
export function pinConversation(id: string, pinned: boolean): void {
  const conversation = conversations.get(id);
  if (!conversation) throw new Error("Conversation introuvable.");
  if (pinned) conversation.pinnedAt ??= Date.now();
  else delete conversation.pinnedAt;
  flush();
}

/**
 * « Continuer dans un fil » (ticket #24, shared/threads.ts) : une conversation à côté, avec le même agent, qui part de
 * ce message (par défaut, du dernier). Rien ne change dans la conversation d'origine ni dans sa session.
 */
export function createThread(conversationId: string, messageId?: string): Conversation {
  const parent = conversations.get(conversationId);
  if (!parent) throw new Error("Conversation introuvable.");
  if (!canThread(parent, (id) => conversations.has(id))) throw new Error("Un fil s'ouvre depuis une conversation directe, pas depuis un groupe ni depuis un autre fil.");
  if (parent.agentIds.length > 0 && !getAgent(parent.agentIds[0])) throw new Error("Cet agent a été supprimé.");
  const thread = newThread(parent, threadsOf(conversations.values(), parent.id), forkPoint(parent.messages, messageId), { id: randomUUID(), session: `orion-${randomUUID()}` }, Date.now());
  conversations.set(thread.id, thread);
  flush();
  return thread;
}

/** Supprime une conversation, et ses fils avec elle (ticket #24). Renvoie les identifiants supprimés. */
export function removeConversation(id: string): string[] {
  const gone = [id, ...threadsOf(conversations.values(), id).map((t) => t.id)];
  for (const each of gone) conversations.delete(each);
  flush(); // une suppression doit tenir, même si l'app est fermée juste après
  for (const each of gone) removed("conversation", each);
  return gone;
}

/** Efface tout l'historique gardé sur ce Mac. Refusé pendant qu'un agent travaille. */
export function clearConversations(): void {
  if ([...conversations.values()].some((c) => c.messages.some((m) => m.status === "running"))) {
    throw new Error("Un agent est encore au travail : attends qu'il ait fini, ou arrête-le.");
  }
  const ids = [...conversations.keys()];
  conversations.clear();
  flush();
  for (const id of ids) removed("conversation", id);
}

/**
 * Un agent supprimé ici : il quitte ses groupes, et ses conversations directes sont effacées, sur tes autres appareils
 * aussi (la liste n'a plus de ligne pour les ouvrir).
 */
export function forgetAgent(agentId: string): void {
  const gone: string[] = [];
  for (const c of conversations.values()) {
    if (c.kind === "group") c.agentIds = c.agentIds.filter((id) => id !== agentId);
    else if (c.agentIds[0] === agentId) gone.push(c.id);
  }
  for (const id of gone) conversations.delete(id);
  flush();
  for (const id of gone) removed("conversation", id);
}

// ---------------------------------------------------------------- Synchro (sync.ts)

/** Une conversation modifiée sur un autre appareil (sans ses messages, qui arrivent un par un). */
export function putConversation(meta: Omit<Conversation, "messages">): void {
  const current = conversations.get(meta.id);
  if (current) replaceFields(current, { ...meta, messages: current.messages });
  else conversations.set(meta.id, { ...meta, messages: [] });
  scheduleSave();
}

/** Synchro : une conversation supprimée sur un autre appareil. */
export function dropConversation(id: string): boolean {
  if (!conversations.delete(id)) return false;
  scheduleSave();
  return true;
}

/**
 * Un message venu d'un autre appareil, à sa place (par date). Un message déjà là est mis à jour sur place : le suivi
 * d'une réponse en cours garde le même objet. Renvoie l'identifiant du message qui le précède, ou false si la
 * conversation n'est pas (encore) là.
 */
export function putMessage(conversationId: string, message: ChatMessage): { after: string | null } | false {
  const conversation = conversations.get(conversationId);
  if (!conversation) return false;
  const list = conversation.messages;
  const index = list.findIndex((m) => m.id === message.id);
  if (index >= 0) replaceFields(list[index], message);
  else {
    const next = list.findIndex((m) => m.createdAt > message.createdAt);
    list.splice(next === -1 ? list.length : next, 0, message);
  }
  scheduleSave();
  const at = list.findIndex((m) => m.id === message.id);
  return { after: at > 0 ? list[at - 1].id : null };
}

/** Remplace le contenu d'un objet sans le remplacer lui-même (les références gardées ailleurs restent bonnes). */
function replaceFields<T extends object>(target: T, source: T): void {
  for (const key of Object.keys(target)) if (!(key in source)) delete (target as Record<string, unknown>)[key];
  Object.assign(target, source);
}

export function summaries(): ConversationSummary[] {
  return [...conversations.values()]
    // Le fil d'une mission ne s'affiche pas dans la liste : on l'ouvre par la carte de la mission.
    .filter((c) => !c.mission)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((c) => {
      const last = c.messages.findLast((m) => m.status !== "passed");
      return {
        id: c.id,
        kind: c.kind,
        title: c.title,
        agentIds: c.agentIds,
        pinnedAt: c.pinnedAt,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        // En texte simple : sans les blocs (cartes, missions…), ni `**`, ni emplacement de fichier.
        preview: last ? previewText(hidePaths(last.text)) : "",
        running: c.messages.some((m) => m.status === "running"),
        // Un fil (ticket #24) : sous sa conversation d'origine dans la liste, tant qu'elle est là.
        ...(c.parent && conversations.has(c.parent.conversationId) ? { threadOf: c.parent.conversationId } : {}),
        // Le niveau de confiance (ticket 7) : changé sur un autre appareil, la conversation ouverte se recharge.
        ...(c.trust ? { trust: c.trust } : {}),
      };
    });
}

/**
 * Le niveau de confiance de cette conversation (ticket 7) ; null : « Comme dans sa fiche ». Sa date change : sans elle,
 * le serveur garderait la version d'un appareil qui y écrit en même temps (une réponse en cours).
 */
export function setConversationTrust(id: string, level: TrustLevel | null): Conversation {
  const conversation = conversations.get(id);
  if (!conversation) throw new Error("Conversation introuvable.");
  if (level) conversation.trust = level;
  else delete conversation.trust;
  conversation.updatedAt = Date.now();
  flush();
  return conversation;
}
