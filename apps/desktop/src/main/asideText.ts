/**
 * Ce que reçoit l'agent pour une question à côté (aside.ts) : qui répond, la fin de la conversation telle qu'on la
 * voit (à la place de sa session), et le message. Sans Electron ni réseau : les tests l'importent tel quel.
 */
import type { Agent, AsideInput, AsideTone, ChatMessage, Conversation } from "../shared/types";
import type { HistoryMessage } from "./hermes";

/** La fin de la conversation que l'agent reçoit : 30 messages et 30 000 caractères au plus, 6 000 par message. */
const HISTORY_MESSAGES = 30;
const HISTORY_CHARS = 30_000;
const MESSAGE_CHARS = 6_000;

const TONES: Record<AsideTone, string> = { simple: "plus simple", polite: "plus poli", direct: "plus direct", warm: "plus chaleureux" };

/** Un échange fini du panneau : il revient dans l'historique des questions suivantes. */
export type Exchange = { question: string; answer: string };

/**
 * Le message d'une question à côté. `question` : ce que le fil du panneau retient pour les questions suivantes.
 * `rewrite` : « Raccourcir » et « Ton », qui n'ont besoin que du passage (ni historique, ni consigne de l'agent).
 */
export function asideMessage(
  conversation: Conversation,
  agents: Agent[],
  exchanges: Exchange[],
  speaker: Agent | undefined,
  input: AsideInput,
): { question: string; text: string; history: HistoryMessage[]; rewrite: boolean } {
  const selection = input.selection;
  if (selection && selection.action !== "explain") {
    const tone = TONES[selection.tone ?? "simple"];
    const how = selection.action === "shorten" ? "Raccourcis ce texte en gardant le sens et le ton." : `Réécris ce texte sur un ton ${tone}.`;
    const question = selection.action === "shorten" ? `Raccourcis ce passage : « ${selection.text} »` : `Réécris ce passage sur un ton ${tone} : « ${selection.text} »`;
    return { question, text: `${how}\n\n${selection.text}`, history: [], rewrite: true };
  }
  const question = selection ? `Explique-moi ce passage : « ${selection.text} »` : (input.question ?? "").trim();
  let text = selection
    ? `Explique-moi plus simplement ce passage de la conversation :\n\n${quote(selection.text)}`
    : `(Question à côté de l'utilisateur, hors de la conversation : il ne la verra pas dans le fil.)\n\n${question}`;
  const earlier = exchanges.flatMap((e): HistoryMessage[] => [
    { role: "user", content: `(Question à côté) ${e.question}` },
    { role: "assistant", content: e.answer },
  ]);
  const history = merge([...historyOf(conversation, agents, speaker), ...earlier]);
  // L'historique commence par l'utilisateur et finit par l'agent : la question le suit.
  if (history[0]?.role === "assistant") history.unshift({ role: "user", content: "(Les messages plus anciens ne sont pas repris.)" });
  if (history.at(-1)?.role === "user") text = `${history.pop()!.content}\n\n${text}`;
  return { question, text, history, rewrite: false };
}

/**
 * Qui répond : le titulaire d'une conversation directe (ou l'assistant d'une conversation libre). Dans un groupe, le
 * membre choisi, sinon l'auteur de la dernière réponse aboutie, sinon l'agent maître.
 */
export function speakerOf(conversation: Conversation, agents: Agent[], wanted?: string | null): Agent | undefined {
  const find = (id?: string | null) => (id ? agents.find((a) => a.id === id) : undefined);
  if (conversation.kind !== "group") return find(conversation.agentIds[0]);
  const members = conversation.agentIds.map(find).filter((a): a is Agent => Boolean(a));
  const last = conversation.messages.findLast((m) => m.role === "assistant" && m.status === "done" && !m.reminder);
  return members.find((m) => m.id === wanted) ?? members.find((m) => m.id === last?.agentId) ?? members.find((m) => m.master) ?? members[0];
}

/**
 * La fin de la conversation telle qu'on la voit, du point de vue de celui qui répond : ses réponses sont les siennes
 * (`assistant`), tout le reste lui parvient précédé de son auteur dès que d'autres agents parlent.
 */
export function historyOf(conversation: Conversation, agents: Agent[], speaker: Agent | undefined): HistoryMessage[] {
  const shown = conversation.messages.filter((m) => m.status !== "passed" && (m.text.trim() || m.attachments?.length)).slice(-HISTORY_MESSAGES);
  const others = conversation.kind === "group" || shown.some((m) => m.role === "assistant" && m.agentId !== speaker?.id);
  const picked: HistoryMessage[] = [];
  let budget = HISTORY_CHARS;
  for (const m of shown.toReversed()) {
    const mine = m.role === "assistant" && m.agentId === speaker?.id;
    const body = contentOf(m);
    const content = mine || !others ? body : `${authorOf(m, agents)} : ${body}`;
    if (content.length > budget) break;
    budget -= content.length;
    picked.push({ role: mine ? "assistant" : "user", content });
  }
  return merge(picked.reverse());
}

/** Un outil, un sous-agent, un feu vert ou une question de l'agent : une question à côté ne fait rien de tout ça. */
export function acts(event: string): boolean {
  if (event === "tool.started" || event === "subagent.start" || event === "clarify.request") return true;
  return event.includes("approval") && !event.endsWith(".responded") && !event.endsWith(".settled");
}

export function contentOf(m: ChatMessage): string {
  let text = m.text.length > MESSAGE_CHARS ? `${m.text.slice(0, MESSAGE_CHARS)}…` : m.text;
  if (m.replyTo) text = `(En réponse à :)\n${quote(m.replyTo.excerpt)}\n\n${text}`;
  if (m.attachments?.length) text += ` [pièces jointes : ${m.attachments.map((a) => a.name).join(", ")}]`;
  if (m.status === "running") text += "\n(réponse en cours d'écriture)";
  return text;
}

export function authorOf(m: ChatMessage, agents: Agent[]): string {
  if (m.role === "user") return "L'utilisateur";
  return agents.find((a) => a.id === m.agentId)?.name ?? (m.agentId ? "Un agent" : "L'assistant");
}

/** Deux messages du même côté à la suite n'en font qu'un : les modèles attendent une alternance. */
function merge(messages: HistoryMessage[]): HistoryMessage[] {
  const out: HistoryMessage[] = [];
  for (const m of messages) {
    const last = out.at(-1);
    if (last?.role === m.role) last.content += `\n\n${m.content}`;
    else out.push({ ...m });
  }
  return out;
}

function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}
