/**
 * Les promesses restées sans suite (les boucles ouvertes, version courte) : un agent qui écrit « je te relance lundi »
 * ou « je reviens vers toi dès qu'ils répondent » doit le noter d'un bloc ```orion-wait``` (waits.ts). Quand il l'oublie,
 * la promesse ne survit que dans la conversation. La nuit, après le carnet d'erreurs (ideas.ts), une tâche de l'agent
 * relit les réponses des deux derniers jours sans attente, et propose au plus 3 promesses à suivre.
 *
 * - Le brief du matin les montre (« Promesses à suivre ») avec « Le suivre » et « Non merci ». Rien n'est suivi sans
 *   l'accord de l'utilisateur : « Le suivre » en fait une attente, comme si l'agent avait écrit le bloc.
 * - L'app envoie de quoi relancer l'agent (sa consigne, sa session), comme pour un bloc : le service ne la connaît pas.
 * - Une réponse déjà proposée, suivie ou refusée ne revient plus (table `promises`) ; les propositions d'une nuit
 *   remplacent celles d'avant restées sans réponse.
 * - Seulement quand le brief est allumé : ailleurs, personne ne les verrait.
 */
import { randomUUID } from "node:crypto";
import { answerPromise, messagesOf, openWaits, promiseById, promisesOf, record, recordsOf, replacePromises, type PromiseRow } from "./db.ts";
import { HttpError } from "./errors.ts";
import { shortReply } from "./lessons.ts";
import { quietRun } from "./quiet.ts";
import { zoneOf } from "./routines.ts";
import { registerWait, senderOf, untilOf, type WaitRequest } from "./waits.ts";

const DAYS = 2;
const MAX_PROPOSED = 3;
const MAX_REPLIES = 80;
const MESSAGE_CHARS = 300;
const FIELD_CHARS = 200;
const RUN_WAIT_MS = 4 * 60_000;
/** Les réponses de l'utilisateur (suivie, refusée) gardées plus longtemps que ce que la nuit relit. */
const KEEP_MS = 10 * 86_400_000;

const INSTRUCTIONS =
  "You reread agents' replies to spot the promises they made without noting them. You don't use any tool and you never reply " +
  "to the user: you only return the requested JSON object, on one line, with no text around it.";

type Reply = { ref: string; conversationId: string; messageId: string; agentId?: string; agentName: string; asked: string; reply: string; at: number };

const oneLine = (v: unknown, max = FIELD_CHARS) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Les réponses d'agent des deux derniers jours qui pourraient porter une promesse : finies, sans bloc ```orion-wait```,
 * pas déjà proposées, et pas dans le fil d'une mission (ses messages « utilisateur » viennent d'un autre agent).
 */
export async function recentReplies(now: number, known: Set<string>): Promise<Reply[]> {
  const since = now - DAYS * 86_400_000;
  const agents = new Map((await recordsOf("agent")).map((a) => [a.id, String(a.data.name ?? "")]));
  const out: Omit<Reply, "ref">[] = [];
  for (const c of await recordsOf("conversation")) {
    if (c.at < since || c.data.mission) continue;
    const owner = c.data.kind === "group" ? undefined : ((c.data.agentIds as string[] | undefined) ?? [])[0];
    let asked = "";
    for (const { id, data: m } of await messagesOf(c.id)) {
      const text = typeof m.text === "string" ? m.text : "";
      if (m.role === "user") {
        asked = oneLine(text, MESSAGE_CHARS);
        continue;
      }
      const at = Number(m.createdAt ?? 0);
      if (m.role !== "assistant" || m.status !== "done" || at < since || known.has(id) || text.trim().length < 20 || text.includes("```orion-wait")) continue;
      const agentId = (m.agentId as string | undefined) ?? owner;
      out.push({ conversationId: c.id, messageId: id, ...(agentId ? { agentId } : {}), agentName: (agentId && agents.get(agentId)) || "Orion", asked, reply: shortReply(text), at });
    }
  }
  return out
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_REPLIES)
    .map((r, i) => ({ ...r, ref: `r${i + 1}` }));
}

const dayOf = (at: number, zone: string) => new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(at);
const isoDay = (at: number, zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export function promisesPrompt(replies: Reply[], open: string[], declined: string[], zone: string, now: number): string {
  return [
    `Today is ${dayOf(now, zone)} (${isoDay(now, zone)}). Here are recent replies from the user's agents. For each one: [marker] the agent and the day, what the user had just written, then the reply.`,
    "",
    ...replies.flatMap((r) => [`[${r.ref}] ${r.agentName}, ${dayOf(r.at, zone)}`, `User: ${r.asked || "(nothing)"}`, `Reply: ${r.reply}`, ""]),
    open.length ? `Already followed (don't suggest it): ${open.join("; ")}.` : "",
    declined.length ? `The user already declined to follow (don't suggest it anymore): ${declined.join("; ")}.` : "",
    "",
    "Find the replies where the agent promises to come back to something later, without it already being done: “I'll follow up on Monday”, “I'll get back to you as soon as they answer”, “I'll pick this up when you're back”, “let's talk about it again on Thursday”.",
    "Not a question to the user, not something done in the same reply, not a task that comes back every day or every week (that's a routine), not a simple polite phrase (“feel free to come back to me”).",
    `At most ${MAX_PROPOSED}, the most important ones for the user. None if there aren't any: that's the most frequent answer.`,
    "For each one:",
    "- \"repere\": the reply's marker;",
    "- \"quoi\": what has to be picked up, as the user would say it (“Basikon's answer after the interview”, “follow up with Mistral”);",
    "- \"de\": if the follow-up will come by email, the domain or address of the expected sender (basikon.com); otherwise \"\";",
    "- \"quand\": the date to pick it up, YYYY-MM-DD (or YYYY-MM-DDTHH:MM for a stated time), computed from the day of the reply; \"\" only if \"de\" is filled and no date was said;",
    "- \"ensuite\": what the agent will do at that point, a sentence in the second person addressed to the agent (“Follow up with Mistral by email and tell the user.”).",
    "Never a password, a code, a card or account number.",
    'Answer only, in English, with these exact keys: {"promesses": [{"repere": "r3", "quoi": "…", "de": "", "quand": "2026-11-10", "ensuite": "…"}]}',
  ]
    .filter((l, i, all) => l !== "" || all[i - 1] !== "")
    .join("\n");
}

/** Ce que la tâche a répondu, gardé seulement quand chaque promesse tient : une vraie réponse, une date ou un expéditeur valides. */
export function checkPromises(output: unknown, replies: Reply[], zone: string, now: number): PromiseRow[] {
  const text = typeof output === "string" ? output : JSON.stringify(output ?? "");
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    return [];
  }
  const list = Array.isArray((raw as { promesses?: unknown }).promesses) ? ((raw as { promesses: unknown[] }).promesses as Record<string, unknown>[]) : [];
  const byRef = new Map(replies.map((r) => [r.ref, r]));
  const used = new Set<string>();
  const out: PromiseRow[] = [];
  for (const p of list.slice(0, MAX_PROPOSED)) {
    const r = byRef.get(oneLine(p?.repere, 20).replace(/^\[|\]$/g, ""));
    const what = oneLine(p?.quoi);
    const then = oneLine(p?.ensuite, 600);
    const de = oneLine(p?.de);
    const from = de ? senderOf(de) : undefined;
    const until = oneLine(p?.quand, 20) || undefined;
    if (!r || !what || !then || used.has(r.messageId) || (de && !from) || (!from && !until)) continue;
    try {
      untilOf(until, zone, now);
    } catch {
      continue; // une date passée, mal écrite ou trop lointaine
    }
    used.add(r.messageId);
    out.push({
      id: randomUUID(),
      conversationId: r.conversationId,
      messageId: r.messageId,
      data: { ...(r.agentId ? { agentId: r.agentId } : {}), agentName: r.agentName, what, ...(from ? { from } : {}), ...(until ? { until } : {}), then },
      state: "proposed",
      createdAt: now,
    });
  }
  return out;
}

/** Une tâche de l'agent relit les réponses récentes. Ne garde rien : rend les promesses proposées, vérifiées. */
export async function dreamPromises(now = Date.now()): Promise<PromiseRow[]> {
  const all = await promisesOf();
  const replies = await recentReplies(now, new Set(all.map((p) => p.messageId)));
  if (!replies.length) return [];
  const zone = zoneOf((await record("profile", "me"))?.data) ?? "Europe/Paris";
  const open = (await openWaits()).map((w) => (w.request as WaitRequest).wait.what);
  const declined = all.filter((p) => p.state === "declined").map((p) => p.data.what);
  const output = await quietRun(promisesPrompt(replies, open, declined, zone, now), INSTRUCTIONS, "orion-promesses", RUN_WAIT_MS, { noTools: true });
  if (output === null) return [];
  return checkPromises(output, replies, zone, now);
}

/** Les propositions de cette nuit remplacent celles d'avant restées sans réponse. */
export function savePromises(rows: PromiseRow[], now = Date.now()): Promise<void> {
  return replacePromises(rows, KEEP_MS, now);
}

/** Dans 3 minutes, à l'heure de l'utilisateur : « 2026-11-05T10:03 ». */
function wallSoon(zone: string, now: number): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(now + 3 * 60_000)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Ce que l'app envoie avec « Le suivre » : de quoi relancer l'agent là où il a promis. */
export type FollowContext = Pick<WaitRequest, "kind" | "title" | "sessionId" | "agent" | "names">;

/** « Le suivre » : la promesse devient une attente, sur la réponse qui la portait. */
export async function followPromise(id: string, context: FollowContext, now = Date.now()): Promise<void> {
  const p = await promiseById(id);
  if (!p || p.state !== "proposed") throw new HttpError(404, "This promise is no longer proposed.", "not_found");
  const zone = zoneOf((await record("profile", "me"))?.data) ?? "Europe/Paris";
  // La date dite est passée depuis la nuit (« ce matin à 9 h ») : l'agent reprend tout de suite.
  let until = p.data.until;
  if (until) {
    try {
      untilOf(until, zone, now);
    } catch {
      until = wallSoon(zone, now);
    }
  }
  await registerWait(
    {
      ...context,
      id: `${p.messageId}:p-${p.id.slice(0, 8)}`,
      conversationId: p.conversationId,
      messageId: p.messageId,
      wait: { what: p.data.what, then: p.data.then, ...(p.data.from ? { from: p.data.from } : {}), ...(until ? { until } : {}) },
    },
    now,
  );
  await answerPromise(id, "followed");
}

/** « Non merci » : elle ne revient plus. */
export async function declinePromise(id: string): Promise<void> {
  if (!(await answerPromise(id, "declined"))) throw new HttpError(404, "This promise is no longer proposed.", "not_found");
}
