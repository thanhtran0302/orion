/**
 * Qui répond dans un groupe ? Message sans @mention, en mode libre : avant que quelqu'un parle, le groupe décide
 * qui est le plus légitime pour répondre. Un seul pour une question simple, quelques-uns quand elle touche plusieurs
 * rôles, tout le monde seulement quand chacun a un avis à lui. Une courte tâche invisible, confiée à l'agent par défaut :
 * il lit le message, les rôles des membres et la fin de la conversation, et renvoie les membres choisis.
 */
import { randomUUID } from "node:crypto";
import type { Agent, ChatMessage } from "../shared/types";
import type { HermesClient } from "./hermes";

const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
/** Au-delà, on n'attend plus la décision : Orion répond seul. */
const WAIT_MS = 30_000;
/** Messages récents montrés pour juger (une question de suivi s'adresse souvent à celui qui vient de parler). */
const CONTEXT = 6;

const INSTRUCTIONS =
  "You assign the floor in a group of agents. You never reply to the user yourself and you use no tools: " +
  "you only return the requested JSON object, on one line, with no text around it.";

export type Triage = { ids: string[]; why?: string };

/** Les membres qui doivent répondre, du plus légitime au moins légitime. null : pas de décision (erreur ou délai). */
export async function chooseSpeakers(client: HermesClient, members: Agent[], recent: ChatMessage[], text: string): Promise<Triage | null> {
  const session = `orion-tri-${randomUUID().slice(0, 8)}`;
  try {
    const run = await client.createRun({ text: prompt(members, recent, text) }, session, randomUUID(), INSTRUCTIONS);
    if (!run.run_id) return null;
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      await new Promise((r) => setTimeout(r, 700));
      const state = await client.getRun(run.run_id);
      if (state.status && TERMINAL.has(state.status)) return state.status === "completed" ? parse(state.output, members) : null;
      if (state.pending_controls?.length || Date.now() > deadline) {
        await client.stop(run.run_id).catch(() => {});
        return null;
      }
    }
  } catch {
    return null;
  } finally {
    setTimeout(() => void client.deleteSession(session).catch(() => {}), 3000);
  }
}

function prompt(members: Agent[], recent: ChatMessage[], text: string): string {
  const name = (id?: string) => members.find((m) => m.id === id)?.name ?? "an agent";
  const lines = recent
    .filter((m) => m.text && m.status !== "passed")
    .slice(-CONTEXT)
    .map((m) => `${m.role === "user" ? "User" : name(m.agentId)}: ${m.text.replace(/\s+/g, " ").slice(0, 300)}`);
  return [
    "Group members (id: name, role):",
    ...members.map((m) => `- ${m.id}: ${m.name}, ${m.master ? "master agent, coordinates and can do anything" : m.role || "no specific role"}`),
    "",
    lines.length ? `End of the conversation:\n${lines.join("\n")}\n` : "",
    `New message from the user: “${text.slice(0, 1500)}”`,
    "",
    "Who should reply? Choose the useful minimum:",
    "- a simple question, a greeting, a thank-you, a clarification: ONE member only, the most concerned by their role (or the one who just spoke, if it's a follow-up);",
    "- a question that touches several roles: only those who have something of their own to bring, the most concerned first;",
    "- everyone only if the user asks for each one's opinion, or if each role truly has a distinct point of view;",
    "- the master agent only if coordinating or deciding is needed, or if no role matches.",
    'Reply only: {"speakers": ["id", ...], "why": "a short sentence"}',
  ].join("\n");
}

function parse(output: unknown, members: Agent[]): Triage | null {
  const text = typeof output === "string" ? output : JSON.stringify(output ?? "");
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return null;
  try {
    const data = JSON.parse(match[0]) as { speakers?: unknown; why?: unknown };
    const known = new Set(members.map((m) => m.id));
    const ids = Array.isArray(data.speakers) ? [...new Set(data.speakers.filter((id): id is string => typeof id === "string" && known.has(id)))] : [];
    return ids.length ? { ids, why: typeof data.why === "string" ? data.why.slice(0, 200) : undefined } : null;
  } catch {
    return null;
  }
}
