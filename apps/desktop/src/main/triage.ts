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
  "Tu répartis la parole dans un groupe d'agents. Tu ne réponds jamais toi-même à l'utilisateur et tu n'utilises aucun outil : " +
  "tu renvoies seulement l'objet JSON demandé, sur une ligne, sans texte autour.";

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
  const name = (id?: string) => members.find((m) => m.id === id)?.name ?? "un agent";
  const lines = recent
    .filter((m) => m.text && m.status !== "passed")
    .slice(-CONTEXT)
    .map((m) => `${m.role === "user" ? "Utilisateur" : name(m.agentId)} : ${m.text.replace(/\s+/g, " ").slice(0, 300)}`);
  return [
    "Membres du groupe (id : nom, rôle) :",
    ...members.map((m) => `- ${m.id} : ${m.name}, ${m.master ? "agent maître, coordonne et sait tout faire" : m.role || "sans rôle précis"}`),
    "",
    lines.length ? `Fin de la conversation :\n${lines.join("\n")}\n` : "",
    `Nouveau message de l'utilisateur : « ${text.slice(0, 1500)} »`,
    "",
    "Qui doit répondre ? Choisis le minimum utile :",
    "- une question simple, une salutation, un remerciement, une précision : UN seul membre, le plus concerné par son rôle (ou celui qui vient de parler, si c'est une suite) ;",
    "- une question qui touche plusieurs rôles : seulement ceux qui ont quelque chose de propre à apporter, le plus concerné d'abord ;",
    "- tout le monde seulement si l'utilisateur demande l'avis de chacun, ou si chaque rôle a vraiment un point de vue distinct ;",
    "- l'agent maître seulement s'il faut coordonner, trancher, ou si aucun rôle ne correspond.",
    'Réponds uniquement : {"speakers": ["id", ...], "why": "une phrase courte"}',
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
