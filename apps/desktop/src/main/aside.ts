/**
 * La question à côté (ticket #24) : une question sur la conversation, ou un passage d'une réponse à expliquer,
 * raccourcir ou réécrire sur un autre ton. Ni la question ni la réponse n'entrent dans la conversation, ni dans la
 * session de l'agent : il ne les relira pas (et ne les paiera pas) aux messages suivants.
 *
 * Chaque question tourne dans une session jetable, supprimée ensuite, qui reçoit la fin de la conversation telle qu'on
 * la voit (`conversation_history` de `/v1/runs`). La session de la conversation n'est jamais touchée : la copie de
 * session de Hermes (`/api/sessions/{id}/fork`) termine la session d'origine, comme `/branch`, et le nettoyage
 * automatique de Hermes supprime les sessions terminées anciennes.
 *
 * L'agent répond sans rien faire : au premier outil, feu vert ou question de sa part, le run s'arrête, et l'app propose
 * de poser la question dans la conversation. Le fil du panneau reste en mémoire, sur cet appareil, jusqu'à sa fermeture.
 */
import { randomUUID } from "node:crypto";
import type { Agent, AsideInput, AsideUpdate, Conversation } from "../shared/types";
import { networkErrorMessage, type HermesClient, type HermesEvent } from "./hermes";
import { speakerInstructions } from "./orchestrator";
import { followRun } from "./follow";
import { usage, type Connect } from "./runs";
import { scheduleSave } from "./conversations";
import { acts, asideMessage, speakerOf, type Exchange } from "./asideText";
import { asideActs } from "./jev";

/** Ce que coûtent les questions à côté reste 5 semaines (l'utilisation ne regarde que la semaine en cours). */
const USAGE_KEPT_MS = 35 * 24 * 3600_000;

const ASIDE_RULES =
  "This is a side question: the user asks it outside the conversation, which won't know about it. Answer in a few sentences, " +
  "based on what has been said so far, without any tool, without starting, sending or changing anything, and without any orion-… code block. " +
  "If the question asks you to act, just say, in one sentence, that it needs to be asked in the conversation.";

const REWRITE_RULES =
  "You are rewriting a text for the user. Reply only with the new text, with no sentence around it, no quotes and no tools. " +
  "Keep the language, the meaning, the names, the numbers and the links.";

/** Le fil d'un panneau : les échanges finis (pour les questions suivantes), et la réponse en cours. */
type Thread = {
  exchanges: Exchange[];
  current?: { id: string; client: HermesClient; runId?: string; abort: AbortController };
};

const threads = new Map<string, Thread>();

/**
 * Pose une question à côté. Rend la main tout de suite : la réponse arrive par `send`, au fil de l'écriture. Une
 * réponse encore en cours dans ce panneau s'arrête d'abord.
 */
export async function askAside(
  connect: Connect,
  conversation: Conversation,
  agents: Agent[],
  input: AsideInput,
  send: (update: AsideUpdate) => void,
): Promise<{ id: string }> {
  const thread = threads.get(conversation.id) ?? { exchanges: [] };
  threads.set(conversation.id, thread);
  stopCurrent(thread);
  const id = randomUUID();
  const speaker = speakerOf(conversation, agents, input.agentId);
  const client = connect(speaker?.engine?.profile);
  const current = { id, client, abort: new AbortController() };
  thread.current = current;
  void answer(conversation, agents, thread, current, speaker, input, send);
  return { id };
}

/** Arrête la réponse en cours (le texte déjà écrit reste dans le panneau). */
export function stopAside(conversationId: string): void {
  const thread = threads.get(conversationId);
  if (thread) stopCurrent(thread);
}

/** Le panneau se ferme : la réponse en cours s'arrête, et le fil est oublié. */
export function closeAside(conversationId: string): void {
  stopAside(conversationId);
  threads.delete(conversationId);
}

function stopCurrent(thread: Thread): void {
  const current = thread.current;
  if (!current) return;
  thread.current = undefined;
  current.abort.abort();
  if (current.runId) void current.client.stop(current.runId).catch(() => {});
}

async function answer(
  conversation: Conversation,
  agents: Agent[],
  thread: Thread,
  current: NonNullable<Thread["current"]>,
  speaker: Agent | undefined,
  input: AsideInput,
  send: (update: AsideUpdate) => void,
): Promise<void> {
  const { id, client, abort } = current;
  const update: AsideUpdate = { id, conversationId: conversation.id, status: "running", text: "" };
  const emit = (patch: Partial<AsideUpdate>) => send(Object.assign(update, patch));
  const session = `orion-q-${randomUUID().slice(0, 8)}`;
  let started = false;
  try {
    const { question, text, history, rewrite } = asideMessage(conversation, agents, thread.exchanges, speaker, input);
    // Jev voit tout de suite qu'elle demande d'agir : pas de réponse lancée pour être arrêtée au premier outil (jev.ts).
    if (!rewrite && !input.selection && (await asideActs(conversation, agents, question))) {
      if (!abort.signal.aborted) emit({ status: "needs_action" });
      return;
    }
    if (abort.signal.aborted) return;
    started = true;
    const instructions = rewrite ? REWRITE_RULES : `${speakerInstructions(conversation, speaker?.id, agents, false)} ${ASIDE_RULES}`;
    const run = await client.createRun({ text }, session, randomUUID(), instructions, history);
    const runId = run.run_id;
    if (!runId) throw new Error("The server didn't start the question.");
    current.runId = runId;
    // Arrêtée pendant le lancement : le run vient seulement d'avoir son identifiant.
    if (abort.signal.aborted) return void client.stop(runId).catch(() => {});
    /** L'agent veut agir : on l'arrête, la question doit passer par la conversation. */
    const needsAction = () => {
      void client.stop(runId).catch(() => {});
      emit({ status: "needs_action" });
    };
    await followRun(
      client,
      runId,
      abort.signal,
      (event: HermesEvent) => {
        switch (event.event) {
          case "message.delta":
            if (typeof event.delta === "string") emit({ text: update.text + event.delta });
            return false;
          case "run.completed":
            if (typeof event.output === "string" && event.output) update.text = event.output;
            emit({ status: "done" });
            thread.exchanges.push({ question, answer: update.text });
            remember(conversation, speaker, event.usage);
            return true;
          case "run.failed":
            emit({ status: "error", error: typeof event.error === "string" ? event.error : "" });
            return true;
          case "run.cancelled":
          case "run.interrupted":
            emit({ status: "stopped" });
            return true;
          default:
            if (!acts(event.event)) return false;
            needsAction();
            return true;
        }
      },
      (run) => {
        if (!run.pending_controls?.length || abort.signal.aborted) return;
        needsAction();
        abort.abort();
      },
    );
    if (abort.signal.aborted && update.status === "running") emit({ status: "stopped" });
  } catch (e) {
    if (!abort.signal.aborted) emit({ status: "error", error: networkErrorMessage(e) });
  } finally {
    // Arrêtée avant d'avoir commencé (pendant que Jev regarde la question, ou au lancement) : le panneau doit le savoir,
    // sinon la question reste « en cours » et le bouton Arrêter ne fait plus rien.
    if (update.status === "running") emit({ status: "stopped" });
    if (thread.current === current) thread.current = undefined;
    // Un peu plus tard : un run qu'on vient d'arrêter ne se supprime pas tout de suite.
    if (started) setTimeout(() => void client.deleteSession(session).catch(() => {}), 3000);
  }
}

/** Ce qu'a coûté la réponse compte dans l'utilisation de la semaine (usage.ts), sans rien garder de la question. */
function remember(conversation: Conversation, speaker: Agent | undefined, raw: unknown): void {
  const spent = usage(raw);
  if (!spent) return;
  const now = Date.now();
  conversation.asideUsage = [
    ...(conversation.asideUsage ?? []).filter((u) => now - u.at < USAGE_KEPT_MS),
    { at: now, ...(speaker ? { agentId: speaker.id } : {}), usage: spent },
  ];
  scheduleSave();
}
