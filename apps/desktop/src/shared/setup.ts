/**
 * « Configure-moi » (ticket 18) : un agent tout neuf, qui n'a qu'un prénom, propose dans sa conversation de se configurer.
 * Un appui écrit sa phrase d'accueil, à l'avance, sans faire travailler le serveur (`Conversation.setup`, synchronisé).
 * Ensuite, tant que dure la configuration, sa consigne lui dit de poser au plus 4 questions, de dire ce qu'il propose,
 * puis d'écrire sa fiche en carte (```orion-agent-update```), que l'utilisateur applique d'un appui (persona.ts).
 *
 * Elle s'arrête quand sa fiche est remplie (la carte appliquée), quand l'utilisateur écrit « annule », ou après
 * 6 messages de l'utilisateur. Ce fichier n'importe rien à l'exécution : les tests le lisent tel quel.
 */
import type { Agent, ChatMessage, Conversation } from "./types";

/** Au-delà, l'agent reprend sa consigne ordinaire. */
export const SETUP_MAX_MESSAGES = 6;

/** Un agent vierge : ni rôle ni mission. Orion ne l'est jamais. */
export function blankAgent(agent: Pick<Agent, "master" | "role" | "instructions"> | undefined): boolean {
  return Boolean(agent && !agent.master && !agent.role.trim() && !agent.instructions.trim());
}

/** La carte « Configure-moi » : la conversation directe d'un agent vierge, encore sans aucun message. */
export function offersSetup(conversation: Pick<Conversation, "kind" | "agentIds" | "messages" | "setup"> | null | undefined, agent: Agent | undefined): boolean {
  return Boolean(conversation && conversation.kind === "direct" && !conversation.setup && conversation.messages.length === 0 && agent && conversation.agentIds[0] === agent.id && blankAgent(agent));
}

/** Les messages de l'utilisateur depuis l'appui sur « Configure-moi ». */
const since = (messages: ChatMessage[], at: number) => messages.filter((m) => m.role === "user" && m.createdAt >= at);

/** La configuration dure-t-elle encore, pour la réponse à son dernier message ? */
export function setupActive(conversation: Pick<Conversation, "kind" | "setup" | "messages">, agent: Pick<Agent, "master" | "role" | "instructions"> | undefined): boolean {
  if (conversation.kind !== "direct" || !conversation.setup || !blankAgent(agent)) return false;
  const asked = since(conversation.messages, conversation.setup.at);
  if (asked.some((m) => /^\s*(annule|cancel)\b/i.test(m.text))) return false;
  return asked.length <= SETUP_MAX_MESSAGES;
}

/** La phrase de la carte, avant l'appui. */
export function setupOffer(name: string): string {
  return `I'm ${name}. Tell me what you expect from me: I'll set myself up in a few questions.`;
}

/** La réponse à l'appui, écrite à l'avance. */
export function setupGreeting(address: "tu" | "vous"): string {
  return address === "vous"
    ? "Great! Tell me in a few words what you'd like me to do. For example: “sort my emails every morning” or “watch ticket prices to Lisbon”."
    : "Great! Tell me in a few words what you want me to do. For example: “sort my emails every morning” or “watch ticket prices to Lisbon”.";
}

/** Le bloc ```orion-agent-update``` : la fiche que l'agent propose (`name` : l'agent visé, quand c'est Orion qui l'écrit). */
export type AgentUpdateBlock = { name?: string; role: string; instructions: string };

/** Le bloc, s'il est complet ; null : encore en cours d'écriture, ou illisible. */
export function parseAgentUpdate(json: string): AgentUpdateBlock | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const field = (key: string, max: number) => {
    const value = (raw as Record<string, unknown>)[key];
    return typeof value === "string" ? value.trim().slice(0, max) : "";
  };
  const block = { role: field("role", 140), instructions: field("instructions", 4000) };
  if (!block.role && !block.instructions) return null;
  const name = field("name", 32);
  return name ? { name, ...block } : block;
}
