/**
 * Le rêve de nuit (ticket 11, version courte) : chaque nuit, une tâche de l'agent relit ce que l'utilisateur a demandé
 * à ses agents ces 14 derniers jours et repère ce qu'il demande régulièrement. Au plus 3 idées de routines, que la page
 * Routines lui propose (« Tu me demandes chaque lundi le point sur tes factures : je le fais tout seul ? ») : une fiche
 * `routineIdea` par idée, écrite par le service seul et synchronisée vers les appareils.
 *
 * - **Des preuves** : chaque idée cite les messages où la demande revenait. Le service les vérifie (au moins deux, sur
 *   deux jours différents) : une idée sans preuve n'est pas gardée.
 * - **Rien en double** : pas d'idée qui reprend une routine existante ou une idée déjà refusée (table `ideas_declined`).
 * - **Oui** (`POST /orion/v1/ideas/:id/accept`) crée la routine (routines.ts), dans la conversation où la demande
 *   revenait le plus récemment, avec son agent. **Non merci** (`/decline`) l'écarte pour de bon.
 * - Les idées d'une nuit remplacent celles de la nuit d'avant.
 * - La même nuit, le carnet d'erreurs (lessons.ts) relit les corrections des deux derniers jours, puis, si le brief du
 *   matin est allumé, les promesses des agents restées sans attente (promises.ts), ce qui revient dans les
 *   conversations, retenu dans la mémoire d'Orion (facts.ts, « Appris cette nuit »), et enfin, si l'utilisateur l'a
 *   allumé, les mails du jour, qui remplissent le cerveau (brainMail.ts).
 * - L'interrupteur : `IDEAS=on`. Coupé par défaut : la tâche de nuit coûte au modèle du client. La nuit, à l'heure de
 *   l'utilisateur : `IDEAS_NIGHT` (« 3-5 », de 3 h à 5 h, par défaut).
 */
import { randomUUID } from "node:crypto";
import { declineIdea, declinedIdeas, force, messagesOf, noteDream, lastDream, record, recordsOf, routineRecords, type Change } from "./db.ts";
import { dreamLessons, saveProposals } from "./lessons.ts";
import { dreamPromises, savePromises } from "./promises.ts";
import { dreamFacts, factsAvailable } from "./facts.ts";
import { brainMailWanted, dreamBrainMail } from "./brainMail.ts";
import { briefAvailable, prefsOf, rebuildIfOn } from "./brief.ts";
import { waitsAvailable } from "./waits.ts";
import { quietRun } from "./quiet.ts";
import { createRoutine, routinesAvailable, scheduleText, zoneOf } from "./routines.ts";
import { HttpError } from "./errors.ts";

const SERVICE_DEVICE = "orion-sync";
const DAYS = 14;
const MAX_IDEAS = 3;
/** Ce que la tâche relit au plus : les demandes les plus récentes. */
const MAX_MESSAGES = 250;
const MESSAGE_CHARS = 300;
/** La nuit, à l'heure de l'utilisateur : entre 3 h et 5 h, une fois. */
const [NIGHT_FROM, NIGHT_TO] = (/^(\d{1,2})-(\d{1,2})$/.exec(process.env.IDEAS_NIGHT ?? "") ?? ["", "3", "5"]).slice(1).map(Number);
const CHECK_MS = Number(process.env.IDEAS_CHECK_MS ?? 15 * 60_000);
const RUN_WAIT_MS = 4 * 60_000;

const INSTRUCTIONS =
  "You reread a user's requests to their agents to spot what comes back. You don't use any tool and you never reply " +
  "to the user: you only return the requested JSON object, on one line, with no text around it.";

export type Idea = {
  name: string;
  prompt: string;
  schedule: { kind: "cron"; expr: string };
  conversationId: string;
  agentId: string | null;
  agentName: string | null;
  /** « Tu me demandes chaque lundi le point sur tes factures. » */
  why: string;
  /** Dans combien de messages, sur combien de jours, la demande revenait. */
  seen: { messages: number; days: number };
  createdAt: number;
};

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps;

export function ideasAvailable(): boolean {
  return routinesAvailable() && (process.env.IDEAS ?? "off").trim().toLowerCase() === "on";
}

/** Ce qu'il faut pour écrire les fiches, sans lancer le rêve de la nuit (scripts/dream.ts). */
export function useIdeasDeps(next: Deps): void {
  deps = next;
}

export function startIdeas(next: Deps): void {
  deps = next;
  if (!ideasAvailable()) return;
  const tick = () => {
    void dreamIfNight()
      .catch((e: unknown) => console.error("Ideas:", e))
      .finally(() => setTimeout(tick, CHECK_MS).unref());
  };
  setTimeout(tick, Math.min(CHECK_MS, 60_000)).unref();
}

/** Les promesses se cherchent quand le brief est allumé, et que le service sait attendre. */
function promisesWanted(profile: unknown): boolean {
  return briefAvailable() && waitsAvailable() && prefsOf(profile).enabled;
}

/**
 * Ce qui revient dans les conversations (facts.ts, « Appris cette nuit ») : quand le brief, qui le montre, est allumé,
 * sauf si l'utilisateur a coupé « Apprendre de mes conversations, la nuit » (fiche « me », `dream: false`).
 */
export function factsWanted(profile: unknown): boolean {
  return factsAvailable() && briefAvailable() && prefsOf(profile).enabled && (profile as { dream?: unknown } | null | undefined)?.dream !== false;
}

/** La nuit à l'heure de l'utilisateur, et pas encore rêvé aujourd'hui. */
async function dreamIfNight(): Promise<void> {
  const profile = (await record("profile", "me"))?.data;
  const zone = zoneOf(profile) ?? undefined;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(Date.now()).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour);
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  if (hour < NIGHT_FROM || hour >= NIGHT_TO || (await lastDream()) === day) return;
  const ideas = await dream();
  await saveIdeas(ideas);
  // Le carnet d'erreurs (lessons.ts) : les corrections que les agents n'ont pas transformées en leçon. Son échec ne
  // refait pas le rêve des idées.
  const lessons = await dreamLessons().catch((e: unknown) => (console.error("Mistakes notebook:", e), null));
  if (lessons) await saveProposals(lessons);
  // Les promesses restées sans attente (promises.ts), seulement quand le brief, qui les montre, est allumé.
  const promises = promisesWanted(profile)
    ? await dreamPromises().catch((e: unknown) => (console.error("Promises:", e), null))
    : null;
  if (promises) await savePromises(promises);
  // Les faits appris et corrigés (facts.ts), écrits dans la mémoire d'Orion ; le brief du matin les montre tout de suite.
  const facts = factsWanted(profile) ? await dreamFacts().catch((e: unknown) => (console.error("Learned overnight:", e), null)) : null;
  // Le cerveau rempli avec les mails du jour (brainMail.ts, ticket #25), quand l'utilisateur l'a allumé.
  const brain = brainMailWanted(profile) ? await dreamBrainMail().catch((e: unknown) => (console.error("Brain, overnight:", e), null)) : null;
  if (facts?.length || brain?.pages.length) await rebuildIfOn().catch(() => {});
  await noteDream(day, ideas.length);
  console.log(
    `Ideas: ${ideas.length} tonight${lessons ? `, lessons: ${lessons.length}` : ""}${promises ? `, promises: ${promises.length}` : ""}${facts ? `, learned: ${facts.length}` : ""}${brain ? `, brain: ${brain.pages.length} pages` : ""}.`,
  );
}

// ---------------------------------------------------------------- Le rêve

type Line = { ref: string; id: string; conversationId: string; at: number; agentId: string | null; agentName: string | null; text: string };

/** Les demandes de l'utilisateur des 14 derniers jours, les plus récentes, avec un repère court chacune. */
async function recentRequests(now: number): Promise<Line[]> {
  const since = now - DAYS * 86_400_000;
  const agents = new Map((await recordsOf("agent")).map((a) => [a.id, String(a.data.name ?? "")]));
  const lines: Omit<Line, "ref">[] = [];
  for (const c of await recordsOf("conversation")) {
    if (c.at < since) continue;
    const agentIds = (c.data.agentIds as string[] | undefined) ?? [];
    const agentId = c.data.kind === "group" ? null : (agentIds[0] ?? null);
    for (const m of await messagesOf(c.id)) {
      const at = Number(m.data.createdAt ?? 0);
      const text = typeof m.data.text === "string" ? m.data.text.replace(/\s+/g, " ").trim() : "";
      if (m.data.role !== "user" || at < since || text.length < 3) continue;
      lines.push({ id: m.id, conversationId: c.id, at, agentId, agentName: agentId ? (agents.get(agentId) ?? null) : null, text: text.slice(0, MESSAGE_CHARS) });
    }
  }
  return lines
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_MESSAGES)
    .map((l, i) => ({ ...l, ref: `m${i + 1}` }));
}

const dayOf = (at: number, zone: string | undefined) => new Intl.DateTimeFormat("en-US", { timeZone: zone, dateStyle: "short" }).format(at);
const stamp = (at: number, zone: string | undefined) =>
  new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(at);
const normalized = (name: string) => name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function dreamPrompt(lines: Line[], routines: string[], declined: string[], zone: string, tu: boolean): string {
  const you = "addressing them as “you” (“You ask me every Monday morning for an update on your invoices.”)";
  return [
    `Here's what the user asked their agents over the last ${DAYS} days, one message per line: [marker] day, date and time (time zone ${zone}) · agent: text.`,
    "",
    ...lines.map((l) => `[${l.ref}] ${stamp(l.at, zone)} · ${l.agentName ?? "group"}: ${l.text}`),
    "",
    routines.length ? `Their current routines (don't suggest them again): ${routines.join("; ")}.` : "They don't have any routine yet.",
    declined.length ? `Ideas they declined (don't suggest them anymore): ${declined.join("; ")}.` : "",
    "",
    "Find the requests they make regularly that an agent could do on its own, at a set time: the same kind of request, on at least two different days (a Monday update, a summary of their emails every morning, watching a price, preparing something every week…).",
    "Not a one-off conversation, not a series of messages on the same day, not something that needs their presence or approval each time.",
    `At most ${MAX_IDEAS} ideas, the clearest ones. None if nothing really comes back: that's the most frequent answer.`,
    "For each idea:",
    "- \"nom\": 2 to 5 words (“Invoices update”);",
    "- \"consigne\": what the agent should do, complete, readable on its own without the conversation; it addresses the agent and talks about the user in the third person (“their emails”, “their criteria”);",
    `- "horaire": a 5-field cron expression, in their time (time zone ${zone}), based on when they usually ask for it;`,
    "- \"reperes\": the markers of the messages where they asked for it, at least two, on at least two different days;",
    `- "raison": a sentence, ${you}. It's the agent talking to them about their own affairs: “your calendar”, “your emails”, never “my calendar”.`,
    'Answer only, in English, with these exact keys: {"idees": [{"nom": "…", "consigne": "…", "horaire": "0 8 * * 1", "reperes": ["m3", "m17"], "raison": "…"}]}',
  ]
    .filter((l, i, all) => l !== "" || all[i - 1] !== "")
    .join("\n");
}

/** Ce que la tâche a répondu, gardé seulement quand chaque idée tient (preuves, horaire, rien en double). */
export function checkIdeas(output: unknown, lines: Line[], routines: { name: string; expr?: string; conversationId?: string }[], declined: string[], zone: string | undefined, now: number): Idea[] {
  const text = typeof output === "string" ? output : JSON.stringify(output ?? "");
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    return [];
  }
  const list = Array.isArray((raw as { idees?: unknown }).idees) ? ((raw as { idees: unknown[] }).idees as Record<string, unknown>[]) : [];
  const byRef = new Map(lines.map((l) => [l.ref, l]));
  const taken = new Set([...routines.map((r) => normalized(r.name)), ...declined.map(normalized)]);
  const ideas: Idea[] = [];
  for (const i of list.slice(0, MAX_IDEAS)) {
    const name = typeof i.nom === "string" ? i.nom.trim().slice(0, 80) : "";
    const prompt = typeof i.consigne === "string" ? i.consigne.trim().slice(0, 4000) : "";
    const why = typeof i.raison === "string" ? i.raison.trim().slice(0, 300) : "";
    const refs = (Array.isArray(i.reperes) ? i.reperes : []).filter((r): r is string => typeof r === "string" && byRef.has(r));
    const seen = [...new Set(refs)].map((r) => byRef.get(r)!).sort((a, b) => a.at - b.at);
    const days = new Set(seen.map((l) => dayOf(l.at, zone))).size;
    if (!name || !prompt || !why || seen.length < 2 || days < 2 || taken.has(normalized(name))) continue;
    let expr: string;
    try {
      expr = scheduleText({ kind: "cron", expr: String(i.horaire ?? "") });
    } catch {
      continue;
    }
    const where = seen.at(-1)!;
    if (routines.some((r) => r.expr === expr && r.conversationId === where.conversationId)) continue;
    taken.add(normalized(name));
    ideas.push({ name, prompt, schedule: { kind: "cron", expr }, conversationId: where.conversationId, agentId: where.agentId, agentName: where.agentName, why, seen: { messages: seen.length, days }, createdAt: now });
  }
  return ideas;
}

/** Une tâche de l'agent relit les demandes récentes. Ne garde rien : rend les idées vérifiées. */
export async function dream(now = Date.now()): Promise<Idea[]> {
  const me = (await record("profile", "me"))?.data as { address?: unknown } | undefined;
  const zone = zoneOf(me) ?? "Europe/Paris";
  const lines = await recentRequests(now);
  if (lines.length < 4) return [];
  const routines = (await routineRecords()).map((r) => ({
    name: String(r.data.name ?? ""),
    expr: (r.data.schedule as { expr?: string } | null)?.expr,
    conversationId: r.data.conversationId as string | undefined,
  }));
  const declined = await declinedIdeas();
  const prompt = dreamPrompt(lines, routines.map((r) => r.name).filter(Boolean), declined, zone, me?.address !== "vous");
  const output = await runOnce(prompt);
  return output === null ? [] : checkIdeas(output, lines, routines, declined, zone, now);
}

const runOnce = (text: string) => quietRun(text, INSTRUCTIONS, "orion-reve", RUN_WAIT_MS, { noTools: true });

// ---------------------------------------------------------------- Les fiches et les réponses de l'utilisateur

/** Les idées de cette nuit remplacent celles d'avant. */
export async function saveIdeas(ideas: Idea[]): Promise<void> {
  const now = Date.now();
  const old = await recordsOf("routineIdea");
  const changes: Change[] = [
    ...old.map((r): Change => ({ kind: "routineIdea", id: r.id, data: null, at: now })),
    ...ideas.map((data): Change => ({ kind: "routineIdea", id: randomUUID(), data: data as unknown as Record<string, unknown>, at: now })),
  ];
  if (!changes.length) return;
  const rev = await deps.serialize(() => force(SERVICE_DEVICE, changes));
  deps.broadcast(rev);
}

async function ideaOf(id: string): Promise<Idea> {
  const data = (await record("routineIdea", id))?.data as Idea | null | undefined;
  if (!data) throw new HttpError(404, "This idea is no longer suggested.");
  return data;
}

async function drop(id: string): Promise<void> {
  const rev = await deps.serialize(() => force(SERVICE_DEVICE, [{ kind: "routineIdea", id, data: null, at: Date.now() }]));
  deps.broadcast(rev);
}

/** « Oui » : la routine est créée, l'idée disparaît. Deux « Oui » en même temps (deux appareils) n'en créent qu'une. */
export function acceptIdea(id: string): Promise<unknown> {
  const running = accepting.get(id);
  if (running) return running;
  const run = (async () => {
    const idea = await ideaOf(id);
    const routine = await createRoutine({ name: idea.name, prompt: idea.prompt, schedule: idea.schedule, conversationId: idea.conversationId, agentId: idea.agentId });
    await drop(id);
    return routine;
  })().finally(() => accepting.delete(id));
  accepting.set(id, run);
  return run;
}
const accepting = new Map<string, Promise<unknown>>();

/** « Non merci » : l'idée disparaît et ne revient plus. */
export async function rejectIdea(id: string): Promise<void> {
  const idea = await ideaOf(id);
  await declineIdea(idea.name);
  await drop(id);
}
