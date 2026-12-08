/**
 * Les réactions sur les messages, telles que les membres d'un groupe mené ici les apprennent. Mêmes règles que l'app
 * (apps/desktop/src/shared/reactions.ts) :
 * - la réaction de l'utilisateur sur la réponse d'un membre ne le fait pas travailler : il l'apprend avec le message
 *   suivant, en une ligne (`reactionNote`) ;
 * - un message qui n'appelait pas de réponse (« merci ») porte la réaction d'un agent (`auto`) : celui qui le lit
 *   ensuite n'y revient pas (`autoReactionNote`). Quand le choix de qui répond conclut que personne n'a à répondre,
 *   l'agent maître y réagit (groups.ts).
 */

export type Reaction = { emoji: string; from: "user" | "agent"; agentId?: string; at: number; auto?: true };

type Reacted = { role: "user" | "assistant"; agentId?: string; text: string; createdAt: number; status?: string; reminder?: unknown; reactions?: Reaction[] };

const NOTE_MAX = 5;
const EXCERPT = 60;
/** Celles que l'app sait poser ; un « bien reçu » en emoji seul garde le sien, sinon 👍. */
const REACTIONS = ["👍", "❤️", "😂", "😮", "🙏", "👎"];

function excerpt(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\|)\s?/gm, "")
    .replace(/[*_`|~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > EXCERPT ? `${plain.slice(0, EXCERPT).trimEnd()}…` : plain;
}

/** Les réactions de l'utilisateur sur les réponses de ce membre, posées après le début de sa dernière réponse. */
export function reactionNote(history: Reacted[], memberId: string): string {
  const mine = (m: Reacted) => m.role === "assistant" && m.agentId === memberId;
  const last = history.findLast((m) => mine(m) && !m.reminder && m.status !== "running");
  const since = last?.createdAt ?? 0;
  const items = history
    .filter(mine)
    .flatMap((m) => (m.reactions ?? []).filter((r) => r.from === "user" && r.at > since).map((r) => ({ m, r })))
    .sort((a, b) => a.r.at - b.r.at)
    .slice(-NOTE_MAX);
  if (items.length === 0) return "";
  const parts = items.map(({ m, r }) => `${r.emoji} to “${excerpt(m.text) || "your reply"}”`);
  return `(Since your last reply, the user reacted without writing anything: ${parts.join("; ")}. No need to answer it.)`;
}

/** Un message auquel un agent a réagi au lieu de répondre : ce qu'en lit le membre qui le reçoit ensuite. */
export function autoReactionNote(message: Reacted, memberId: string): string {
  if (message.role !== "user") return "";
  const r = message.reactions?.find((x) => x.from === "agent" && x.auto);
  if (!r) return "";
  return `(It didn't call for an answer: ${r.agentId === memberId ? "you reacted to it with" : "it got"} ${r.emoji}. Don't come back to it.)`;
}

/** La réaction d'un agent à un message qui n'appelle pas de réponse : l'emoji envoyé seul s'il en est une, sinon 👍. */
export function ackReaction(text: string): string {
  const bare = text.replace(/\s+/g, "").replace(/[\u{1F3FB}-\u{1F3FF}‍️]/gu, "");
  const known = REACTIONS.find((r) => r.replace("️", "") === bare);
  return known ?? "👍";
}

/** L'agent réagit à ce message au lieu d'y répondre. */
export function withAgentReaction<T extends { reactions?: Reaction[] }>(message: T, emoji: string, agentId: string, at = Date.now()): T {
  const others = (message.reactions ?? []).filter((r) => r.from !== "agent" || r.agentId !== agentId);
  message.reactions = [...others, { emoji, from: "agent", agentId, at, auto: true }];
  return message;
}
