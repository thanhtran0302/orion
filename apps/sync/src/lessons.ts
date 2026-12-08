/**
 * Le carnet d'erreurs : ce que chaque agent a appris de ses erreurs, une leçon par erreur (ce que j'ai fait, pourquoi
 * c'était faux, ce que je fais désormais). Une fiche `lesson` par leçon, écrite par le service seul et synchronisée vers
 * les appareils ; l'app met les leçons gardées d'un agent dans sa consigne (`lessonNotes`, apps/desktop).
 *
 * Rien n'entre dans le carnet sans l'accord de l'utilisateur :
 * - **Dans la conversation** : quand l'utilisateur corrige un agent, l'agent corrige puis propose une leçon (bloc
 *   ```orion-lesson```). L'app l'affiche en carte, « Retenir » l'écrit (`createLesson`).
 * - **La nuit** : le rêve de nuit (ideas.ts, `IDEAS=on`) relit les échanges des deux derniers jours et propose au plus
 *   3 leçons pour les corrections restées sans leçon (`state: "proposed"`). La page Aujourd'hui et la fiche de l'agent
 *   les montrent avec « Oui » et « Non merci ». Les propositions d'une nuit remplacent celles d'avant.
 * - Une leçon refusée ou oubliée ne revient plus (table `lessons_declined`).
 *
 * Une leçon qui concerne un savoir-faire (`skill`) est rangée avec lui : l'outil skill_read la donne avec la méthode,
 * à tous les agents qui s'en servent (skills.ts), plutôt que dans la consigne. Au plus 20 leçons gardées par agent.
 */
import { randomUUID } from "node:crypto";
import { declineLesson, declinedLessons, force, messagesOf, record, recordsOf, type Change } from "./db.ts";
import { HttpError } from "./errors.ts";
import { quietRun } from "./quiet.ts";

const SERVICE_DEVICE = "orion-sync";
/** La nuit relit les deux derniers jours : le rêve d'avant a pu manquer une nuit. */
const DAYS = 2;
const MAX_PROPOSED = 3;
export const MAX_KEPT = 20;
/** Ce que la tâche de nuit relit au plus : les échanges les plus récents. */
const MAX_EXCHANGES = 120;
const REPLY_CHARS = 600;
const MESSAGE_CHARS = 400;
const FIELD_CHARS = 240;
const RUN_WAIT_MS = 4 * 60_000;

const INSTRUCTIONS =
  "Tu relis des échanges entre un utilisateur et ses agents pour repérer où il les a corrigés. Tu n'utilises aucun outil et tu ne réponds jamais " +
  "à l'utilisateur : tu renvoies seulement l'objet JSON demandé, sur une ligne, sans texte autour.";

export type LessonData = {
  /** L'agent qui s'est trompé. */
  agentId: string;
  /** « J'ai donné le prix TTC au lieu du HT. » */
  mistake: string;
  /** « Tu factures en HT : le TTC faussait ton devis. » */
  why: string;
  /** « Pour un devis, je donne d'abord le HT. » */
  rule: string;
  /** Le savoir-faire qu'elle concerne (son nom dans la bibliothèque), ou rien. */
  skill: string | null;
  /** Proposée la nuit, en attente de « Oui » ; ou gardée dans le carnet. */
  state: "proposed" | "kept";
  source: "conversation" | "night";
  conversationId: string | null;
  createdAt: number;
};

export type Lesson = LessonData & { id: string };

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps;

/** Ce qu'il faut pour écrire les fiches (server.ts, scripts). */
export function useLessonsDeps(next: Deps): void {
  deps = next;
}

/** « Pour un devis, je donne d'abord le HT. » → « pour un devis je donne d abord le ht » : la même leçon, écrite autrement. */
export const keyOf = (rule: string) =>
  rule
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const oneLine = (v: unknown, max = FIELD_CHARS) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

async function write(changes: Change[]): Promise<void> {
  if (!changes.length) return;
  const rev = await deps.serialize(() => force(SERVICE_DEVICE, changes));
  deps.broadcast(rev);
}

const put = (l: Lesson, at = Date.now()): Change => {
  const { id, ...data } = l;
  return { kind: "lesson", id, data: data as unknown as Record<string, unknown>, at };
};

/** Toutes les leçons, proposées et gardées. */
export async function allLessons(): Promise<Lesson[]> {
  return (await recordsOf("lesson")).map((r) => ({ ...(r.data as unknown as LessonData), id: r.id }));
}

async function lessonOf(id: string): Promise<Lesson> {
  const data = (await record("lesson", id))?.data as LessonData | null | undefined;
  if (!data) throw new HttpError(404, "Cette leçon n'est plus dans le carnet.", "not_found");
  return { ...data, id };
}

function full(all: Lesson[], agentId: string): void {
  if (all.filter((l) => l.agentId === agentId && l.state === "kept").length >= MAX_KEPT) {
    throw new HttpError(409, `Son carnet est plein (${MAX_KEPT} leçons) : oublie d'abord une leçon, dans sa fiche, onglet Mémoire.`, "full");
  }
}

// ---------------------------------------------------------------- Ce que l'utilisateur décide

/**
 * « Retenir » sur la carte d'une leçon proposée dans la conversation : elle entre dans le carnet. Deux appareils qui
 * cliquent ensemble, ou une leçon déjà proposée la nuit, donnent la même leçon.
 */
export function createLesson(input: unknown): Promise<Lesson> {
  // L'une après l'autre : deux clics en même temps lisaient tous deux « pas encore de leçon », et en créaient deux.
  const run = creating.then(() => addLesson(input));
  creating = run.catch(() => {});
  return run;
}
let creating: Promise<unknown> = Promise.resolve();

async function addLesson(input: unknown): Promise<Lesson> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const agentId = oneLine(raw.agentId, 100);
  const mistake = oneLine(raw.mistake);
  const why = oneLine(raw.why);
  const rule = oneLine(raw.rule);
  if (!agentId) throw new HttpError(400, "Quel agent ?");
  if (!mistake || !rule) throw new HttpError(400, "Il manque l'erreur ou la leçon.");
  const skillName = oneLine(raw.skill, 200).replace(/^\[|\]$/g, "");
  const skill = skillName && (await record("skill", skillName))?.data ? skillName : null;
  const conversationId = oneLine(raw.conversationId, 100) || null;
  const all = await allLessons();
  const same = all.find((l) => l.agentId === agentId && keyOf(l.rule) === keyOf(rule));
  if (same?.state === "kept") return same;
  full(all, agentId);
  const lesson: Lesson = same
    ? { ...same, state: "kept" }
    : { id: randomUUID(), agentId, mistake, why, rule, skill, state: "kept", source: "conversation", conversationId, createdAt: Date.now() };
  await write([put(lesson)]);
  return lesson;
}

/** « Oui » sur une leçon proposée la nuit. */
export async function keepLesson(id: string): Promise<Lesson> {
  const lesson = await lessonOf(id);
  if (lesson.state === "kept") return lesson;
  full(await allLessons(), lesson.agentId);
  const kept: Lesson = { ...lesson, state: "kept" };
  await write([put(kept)]);
  return kept;
}

/** « Non merci » sur une leçon proposée, ou « Oublier » une leçon gardée : elle quitte le carnet et ne revient plus. */
export async function dropLesson(id: string): Promise<void> {
  const lesson = await lessonOf(id);
  await declineLesson(lesson.agentId, keyOf(lesson.rule), lesson.rule);
  await write([{ kind: "lesson", id, data: null, at: Date.now() }]);
}

/** Pour l'outil skill_read : les leçons gardées sur ce savoir-faire, à la suite de sa méthode. */
export async function skillLessons(skill: string): Promise<string> {
  const kept = (await allLessons()).filter((l) => l.state === "kept" && l.skill === skill).sort((a, b) => a.createdAt - b.createdAt);
  if (!kept.length) return "";
  return [
    "",
    "",
    "## Leçons apprises en s'en servant",
    "Des erreurs déjà faites avec ce savoir-faire, et ce qu'il faut faire à la place. Elles passent avant la méthode.",
    ...kept.map((l) => `- ${l.rule} (erreur : ${l.mistake}${l.why ? ` ${l.why}` : ""})`),
  ].join("\n");
}

// ---------------------------------------------------------------- La nuit

type Exchange = { ref: string; conversationId: string; agentId: string; agentName: string; reply: string; text: string; at: number };

/** Une réponse d'agent, courte : ses blocs remplacés par « [bloc] », le début et la fin si elle est longue. */
export function shortReply(text: string): string {
  const flat = text.replace(/```[\s\S]*?(```|$)/g, " [bloc] ").replace(/\s+/g, " ").trim();
  return flat.length <= REPLY_CHARS ? flat : `${flat.slice(0, 400)} … ${flat.slice(-180)}`;
}

/**
 * Les échanges des deux derniers jours : la réponse d'un agent, puis ce que l'utilisateur a écrit juste après. Sauf
 * quand l'agent a déjà proposé une leçon dans sa réponse suivante : l'utilisateur a déjà choisi.
 */
export async function recentExchanges(now: number): Promise<Exchange[]> {
  const since = now - DAYS * 86_400_000;
  const agents = new Map((await recordsOf("agent")).map((a) => [a.id, String(a.data.name ?? "")]));
  const out: Omit<Exchange, "ref">[] = [];
  for (const c of await recordsOf("conversation")) {
    // Le fil d'une mission : ses messages « utilisateur » viennent d'un autre agent, pas de l'utilisateur.
    if (c.at < since || c.data.mission) continue;
    const owner = c.data.kind === "group" ? undefined : ((c.data.agentIds as string[] | undefined) ?? [])[0];
    const messages = (await messagesOf(c.id)).map((m) => m.data);
    let last: Record<string, unknown> | undefined;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      const text = typeof m.text === "string" ? m.text : "";
      if (m.role === "assistant") {
        if (text.trim() && m.status !== "passed" && m.status !== "running") last = m;
        continue;
      }
      const at = Number(m.createdAt ?? 0);
      const before = last;
      last = undefined;
      if (m.role !== "user" || m.hold || at < since || text.trim().length < 3 || !before) continue;
      const agentId = (before.agentId as string | undefined) ?? owner;
      if (!agentId) continue;
      const next = messages.slice(i + 1).find((n) => n.role === "assistant");
      if (typeof next?.text === "string" && next.text.includes("```orion-lesson")) continue;
      out.push({ conversationId: c.id, agentId, agentName: agents.get(agentId) || "Agent", reply: shortReply(String(before.text)), text: oneLine(text, MESSAGE_CHARS), at });
    }
  }
  return out
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_EXCHANGES)
    .map((e, i) => ({ ...e, ref: `e${i + 1}` }));
}

export function lessonsPrompt(exchanges: Exchange[], kept: string[], declined: string[], tu: boolean): string {
  const you = tu ? "en le tutoyant (« Tu factures en HT : le TTC faussait ton devis. »)" : "en le vouvoyant (« Vous facturez en HT : le TTC faussait votre devis. »)";
  return [
    "Voici des échanges récents entre l'utilisateur et ses agents. Pour chacun : [repère] l'agent, ce qu'il venait de répondre, puis ce que l'utilisateur a écrit juste après.",
    "",
    ...exchanges.flatMap((e) => [`[${e.ref}] ${e.agentName}`, `Réponse : ${e.reply}`, `Utilisateur : ${e.text}`, ""]),
    kept.length ? `Leçons déjà dans les carnets (ne les propose pas de nouveau) : ${kept.join(" ; ")}.` : "",
    declined.length ? `Leçons refusées (ne les propose plus) : ${declined.join(" ; ")}.` : "",
    "",
    "Trouve les échanges où l'utilisateur corrige l'agent : un fait ou un chiffre faux, une demande mal comprise, une mauvaise façon de faire, un outil mal utilisé, une étape oubliée.",
    "Pas une simple suite de la conversation, pas un changement d'avis de l'utilisateur, pas une préférence de ton ou de goût (elle va dans la mémoire), pas une erreur qui ne peut pas se reproduire.",
    `Au plus ${MAX_PROPOSED} leçons, celles qui éviteront le plus de refaire l'erreur. Aucune si l'utilisateur n'a rien corrigé : c'est la réponse la plus fréquente.`,
    "Pour chaque leçon :",
    "- \"repere\" : le repère de l'échange ;",
    "- \"erreur\" : ce que l'agent a fait, une phrase à la première personne (« J'ai donné le prix TTC au lieu du HT. ») ;",
    `- "pourquoi" : pourquoi c'était faux, une phrase qui parle à l'utilisateur, ${you} ;`,
    "- \"lecon\" : ce que l'agent fera désormais, une règle courte et générale à la première personne (« Pour un devis, je donne d'abord le HT. »).",
    "Jamais de mot de passe, de code, de numéro de carte ou de compte.",
    'Réponds uniquement : {"lecons": [{"repere": "e3", "erreur": "…", "pourquoi": "…", "lecon": "…"}]}',
  ]
    .filter((l, i, all) => l !== "" || all[i - 1] !== "")
    .join("\n");
}

/** Ce que la tâche a répondu, gardé seulement quand chaque leçon tient : un vrai échange, rien en double. */
export function checkLessons(output: unknown, exchanges: Exchange[], taken: { agentId: string; key: string }[], now: number): Lesson[] {
  const text = typeof output === "string" ? output : JSON.stringify(output ?? "");
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    return [];
  }
  const list = Array.isArray((raw as { lecons?: unknown }).lecons) ? ((raw as { lecons: unknown[] }).lecons as Record<string, unknown>[]) : [];
  const byRef = new Map(exchanges.map((e) => [e.ref, e]));
  const seen = new Set(taken.map((t) => `${t.agentId}\n${t.key}`));
  const used = new Set<string>();
  const out: Lesson[] = [];
  for (const l of list.slice(0, MAX_PROPOSED)) {
    const ref = typeof l?.repere === "string" ? l.repere.trim().replace(/^\[|\]$/g, "") : "";
    const e = byRef.get(ref);
    const mistake = oneLine(l?.erreur);
    const why = oneLine(l?.pourquoi);
    const rule = oneLine(l?.lecon);
    if (!e || !mistake || !rule || used.has(ref) || seen.has(`${e.agentId}\n${keyOf(rule)}`)) continue;
    used.add(ref);
    seen.add(`${e.agentId}\n${keyOf(rule)}`);
    out.push({ id: randomUUID(), agentId: e.agentId, mistake, why, rule, skill: null, state: "proposed", source: "night", conversationId: e.conversationId, createdAt: now });
  }
  return out;
}

/** Une tâche de l'agent relit les échanges récents. Ne garde rien : rend les leçons proposées, vérifiées. */
export async function dreamLessons(now = Date.now()): Promise<Lesson[]> {
  const exchanges = await recentExchanges(now);
  if (!exchanges.length) return [];
  const me = (await record("profile", "me"))?.data as { address?: unknown } | undefined;
  const kept = (await allLessons()).filter((l) => l.state === "kept");
  const declined = await declinedLessons();
  const agentIds = new Set(exchanges.map((e) => e.agentId));
  const prompt = lessonsPrompt(
    exchanges,
    kept.filter((l) => agentIds.has(l.agentId)).map((l) => l.rule),
    declined.filter((d) => agentIds.has(d.agentId)).map((d) => d.rule),
    me?.address !== "vous",
  );
  const output = await quietRun(prompt, INSTRUCTIONS, "orion-carnet", RUN_WAIT_MS, { noTools: true });
  if (output === null) return [];
  return checkLessons(output, exchanges, [...kept.map((l) => ({ agentId: l.agentId, key: keyOf(l.rule) })), ...declined], now);
}

/** Les leçons proposées cette nuit remplacent celles d'avant restées sans réponse. */
export async function saveProposals(lessons: Lesson[]): Promise<void> {
  const now = Date.now();
  const old = (await allLessons()).filter((l) => l.state === "proposed");
  await write([...old.map((l): Change => ({ kind: "lesson", id: l.id, data: null, at: now })), ...lessons.map((l) => put(l, now))]);
}
