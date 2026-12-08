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
  "Tu relis des réponses d'agents pour repérer les promesses qu'ils ont faites sans les noter. Tu n'utilises aucun outil et tu ne réponds jamais " +
  "à l'utilisateur : tu renvoies seulement l'objet JSON demandé, sur une ligne, sans texte autour.";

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

const dayOf = (at: number, zone: string) => new Intl.DateTimeFormat("fr-FR", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(at);
const isoDay = (at: number, zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export function promisesPrompt(replies: Reply[], open: string[], declined: string[], zone: string, now: number): string {
  return [
    `Nous sommes le ${dayOf(now, zone)} (${isoDay(now, zone)}). Voici des réponses récentes des agents de l'utilisateur. Pour chacune : [repère] l'agent et le jour, ce que l'utilisateur venait d'écrire, puis la réponse.`,
    "",
    ...replies.flatMap((r) => [`[${r.ref}] ${r.agentName}, ${dayOf(r.at, zone)}`, `Utilisateur : ${r.asked || "(rien)"}`, `Réponse : ${r.reply}`, ""]),
    open.length ? `Déjà suivi (ne le propose pas) : ${open.join(" ; ")}.` : "",
    declined.length ? `L'utilisateur a déjà refusé de suivre (ne le propose plus) : ${declined.join(" ; ")}.` : "",
    "",
    "Trouve les réponses où l'agent promet de revenir plus tard sur quelque chose, sans que ce soit déjà fait : « je te relance lundi », « je reviens vers toi dès qu'ils répondent », « je reprends ça à ton retour », « on en reparle jeudi ».",
    "Pas une question à l'utilisateur, pas une chose faite dans la même réponse, pas une tâche qui revient chaque jour ou chaque semaine (c'est une routine), pas une simple formule de politesse (« n'hésite pas à revenir vers moi »).",
    `Au plus ${MAX_PROPOSED}, les plus importantes pour l'utilisateur. Aucune s'il n'y en a pas : c'est la réponse la plus fréquente.`,
    "Pour chacune :",
    "- \"repere\" : le repère de la réponse ;",
    "- \"quoi\" : ce qui doit être repris, comme l'utilisateur le dirait (« la réponse de Basikon après l'entretien », « relancer Mistral ») ;",
    "- \"de\" : si la suite viendra par un mail, le domaine ou l'adresse de l'expéditeur attendu (basikon.com) ; sinon \"\" ;",
    "- \"quand\" : la date à laquelle reprendre, AAAA-MM-JJ (ou AAAA-MM-JJTHH:MM pour une heure dite), calculée d'après le jour de la réponse ; \"\" seulement si \"de\" est rempli et qu'aucune date n'a été dite ;",
    "- \"ensuite\" : ce que l'agent fera à ce moment-là, une phrase à la deuxième personne qui s'adresse à l'agent (« Relance Mistral par mail et dis-le à l'utilisateur. »).",
    "Jamais de mot de passe, de code, de numéro de carte ou de compte.",
    'Réponds uniquement : {"promesses": [{"repere": "r3", "quoi": "…", "de": "", "quand": "2026-11-10", "ensuite": "…"}]}',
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
  if (!p || p.state !== "proposed") throw new HttpError(404, "Cette promesse n'est plus proposée.", "not_found");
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
  if (!(await answerPromise(id, "declined"))) throw new HttpError(404, "Cette promesse n'est plus proposée.", "not_found");
}
