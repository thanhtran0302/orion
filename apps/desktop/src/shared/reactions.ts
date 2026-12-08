/**
 * Les réactions sur les messages : un emoji posé sans rien écrire, dans les deux sens.
 *
 * - Toi, sur la réponse d'un agent (`REACTIONS`) : rien ne part sur le moment, l'agent ne travaille pas. Il l'apprend
 *   avec ton message suivant, en une ligne (`reactionNote`) : quelques mots, pas une réponse.
 * - Un agent, sur ton message : un « merci » ou un « parfait » qui n'appelle pas de réponse ne fait pas travailler
 *   l'agent. Pour écrire « de rien », il relirait toute sa consigne et la conversation : presque le prix d'une vraie
 *   réponse. Il y pose une réaction (`Reaction.auto`), et lira ce message avec le suivant (`autoReactionNote`), en
 *   sachant qu'il n'a pas à y revenir. Un remerciement se reconnaît ici (`thanksOnly`) ; un « ok » ou un « parfait »
 *   peut être un feu vert, Jev en juge (main/reactions.ts).
 * Une réaction par auteur et par message ; la tienne se change ou se retire d'un clic.
 */
import type { ChatMessage, Reaction } from "./types";

/** Celles qu'on pose sur une réponse, dans l'ordre du sélecteur. */
export const REACTIONS = ["👍", "❤️", "😂", "😮", "🙏", "👎"] as const;

/** Ce que l'agent pose sur un remerciement, et sur un simple « bien reçu ». */
export const THANKS_REACTION = "❤️";
export const ACK_REACTION = "👍";

export function isReaction(value: unknown): value is (typeof REACTIONS)[number] {
  return typeof value === "string" && (REACTIONS as readonly string[]).includes(value);
}

/** Ta réaction sur ce message, s'il y en a une. */
export function userReaction(message: ChatMessage): Reaction | undefined {
  return message.reactions?.find((r) => r.from === "user");
}

/** Les réactions avec la tienne remplacée (`emoji`), ou retirée (null). Sans réaction, `undefined`. */
export function withUserReaction(reactions: Reaction[] | undefined, emoji: string | null, at: number): Reaction[] | undefined {
  const others = (reactions ?? []).filter((r) => r.from !== "user");
  const next = emoji ? [...others, { emoji, from: "user" as const, at }] : others;
  return next.length ? next : undefined;
}

/** La réaction d'un agent qui n'a pas répondu à ce message (`auto`). */
export function autoReaction(message: ChatMessage): Reaction | undefined {
  return message.reactions?.find((r) => r.from === "agent" && r.auto);
}

// ---------------------------------------------------------------- Ce que l'agent en apprend

/** Au plus tant de réactions racontées à la fois : les plus récentes. */
const NOTE_MAX = 5;
const EXCERPT = 60;

/** Le début d'une réponse, en clair, pour qu'il sache laquelle (60 caractères). */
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

/**
 * Les réactions de l'utilisateur sur les réponses de cet agent (`speakerId`, absent : l'assistant d'une conversation
 * libre) que sa session ne connaît pas : posées après le début de sa dernière réponse. Une ligne, ou "".
 */
export function reactionNote(messages: ChatMessage[], speakerId: string | undefined): string {
  const mine = (m: ChatMessage) => m.role === "assistant" && m.agentId === speakerId;
  const last = messages.findLast((m) => mine(m) && !m.reminder && m.status !== "running");
  const since = last?.createdAt ?? 0;
  const items = messages
    .filter(mine)
    .flatMap((m) => (m.reactions ?? []).filter((r) => r.from === "user" && r.at > since).map((r) => ({ m, r })))
    .sort((a, b) => a.r.at - b.r.at)
    .slice(-NOTE_MAX);
  if (items.length === 0) return "";
  const parts = items.map(({ m, r }) => `${r.emoji} to “${excerpt(m.text) || "your reply"}”`);
  return `(Since your last reply, the user reacted without writing anything: ${parts.join("; ")}. No need to reply to it.)`;
}

/** Un message de l'utilisateur auquel un agent a réagi au lieu de répondre : ce qu'en lit l'agent qui le reçoit ensuite. */
export function autoReactionNote(message: ChatMessage, speakerId: string | undefined): string {
  const r = autoReaction(message);
  if (!r) return "";
  return `(It didn't call for a reply: ${r.agentId === speakerId ? "you reacted with" : "it got"} ${r.emoji}. Don't come back to it.)`;
}

// ---------------------------------------------------------------- Un message qui n'appelle pas de réponse

/** Les mots d'un remerciement. */
const THANKS = new Set(["merci", "mercii", "merciii", "mercis", "thanks", "thank", "thx", "bravo"]);
/**
 * Ce qui peut l'accompagner sans rien demander. Jamais « ok », « oui », « vas-y », « parfait », « top » : après une
 * proposition de l'agent, c'est peut-être un feu vert (Jev en juge).
 */
const POLITE = new Set(["beaucoup", "bien", "infiniment", "mille", "encore", "a", "toi", "vous", "you", "so", "much", "tres", "vraiment", "grand", "gros", "pour", "tout", "ca"]);
/** Un emoji de remerciement ou de plaisir, seul. Pas 👍, 👌 ni ✅ : ce sont aussi des « oui ». */
const GLAD = new Set(["🙏", "❤️", "❤", "🥰", "😍", "😊", "🤩", "👏", "🙌", "💯", "✨", "😘", "🫶", "😁", "😄", "🤗", "💙", "🧡"]);

const EMOJI = /\p{Extended_Pictographic}/u;
/** Ce qui compose un emoji sans en être un : teintes, liaisons, variantes. */
const JOINERS = /[\u{1F3FB}-\u{1F3FF}‍️]/gu;

/** Les emojis d'un texte qui n'est fait que d'emojis (et d'espaces), sinon null. */
export function emojisOnly(text: string): string[] | null {
  const chars = [...text.replace(/\s+/g, "")];
  if (chars.length === 0 || chars.length > 12) return null;
  const rest = text.replace(/\s+/g, "").replace(JOINERS, "");
  const singles = [...rest];
  return singles.every((c) => EMOJI.test(c)) ? singles : null;
}

/** Les mots d'un message, en minuscules et sans accents, sans ponctuation ni emoji. */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’']/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Un message qui ne fait que remercier (« merci », « merci beaucoup ! », « 🙏 ») : l'agent y réagit sans travailler. */
export function thanksOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 60 || /[?\d@/]/.test(trimmed)) return false;
  const emojis = emojisOnly(trimmed);
  if (emojis) return emojis.every((e) => GLAD.has(e) || GLAD.has(`${e}️`));
  const words = wordsOf(trimmed);
  return words.some((w) => THANKS.has(w)) && words.every((w) => THANKS.has(w) || POLITE.has(w)) && words.length <= 6;
}

/**
 * Un message assez court pour n'être peut-être qu'un « bien reçu » (« ok », « parfait », « super », 👍) : Jev juge
 * s'il appelle une réponse. Une question, une adresse, un lien ou une mention : toujours une réponse.
 */
export function maybeAck(text: string): boolean {
  const trimmed = text.trim();
  return Boolean(trimmed) && trimmed.length <= 60 && !trimmed.includes("\n") && !/[?@]|https?:|www\./i.test(trimmed);
}

/** La réaction de l'agent à un « bien reçu » : l'emoji envoyé seul s'il en est une, sinon 👍. */
export function ackReaction(text: string): string {
  const emojis = emojisOnly(text.trim());
  const first = emojis?.[0];
  if (first && emojis!.every((e) => e === first)) {
    const known = REACTIONS.find((r) => r === first || r === `${first}️` || r.replace("️", "") === first);
    if (known) return known;
  }
  return ACK_REACTION;
}

/**
 * La réponse attend-elle quelque chose de l'utilisateur ? Une carte de feu vert ou de question en attente, ou une
 * question à la fin du texte (« Tu veux que je l'envoie ? ») : alors un « merci » ou un « ok » y répond peut-être.
 */
export function asksSomething(reply: ChatMessage): boolean {
  if (reply.approvals?.some((a) => a.state !== "answered" && a.state !== "settled")) return true;
  if (reply.questions?.some((q) => q.state !== "answered" && q.state !== "closed")) return true;
  const lines = reply.text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.slice(-2).some((l) => l.includes("?"));
}
