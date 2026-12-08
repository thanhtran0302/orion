/**
 * Jev contre la tâche habituelle, pour le triage des groupes (ticket 26), sur de vrais messages : chaque message de
 * l'utilisateur est rejoué comme s'il arrivait dans un groupe de tous ses agents, avec la fin de sa conversation. La
 * tâche habituelle (le run de Hermes de groups.ts) sert de référence ; Jev reçoit exactement ce qu'il recevrait en
 * production (jev.ts).
 *
 *   node scripts/jev-eval.ts [--cases 40] [--out /tmp/jev-eval.json] [--reference /tmp/jev-eval.json]
 *
 * `--reference` reprend les décisions de la tâche habituelle d'une mesure précédente (mêmes messages) : seul Jev
 * retravaille, pour comparer une nouvelle version des questions sans refaire tourner Hermes 40 fois.
 *
 * Affiche le tableau (accord sur « répondre ou non », sur le mieux placé, sur l'ensemble des participants ; part où Jev
 * n'est pas sûr ; latence p50 et p95 ; tokens d'entrée) et écrit chaque cas dans --out (message coupé à 200
 * caractères, les deux décisions, les temps), pour relire les désaccords à la main. Puis « le bon agent » (JEV_ROUTE) :
 * avec les mêmes réponses de Jev, aurait-il proposé un autre agent que celui de la conversation, et la tâche
 * habituelle aussi ?
 *
 * Avec l'environnement du service (DATABASE_URL, HERMES_URL, HERMES_API_KEY, ACCOUNT_ISSUER, ACCOUNT_SERVER_KEY), par
 * exemple :
 *   sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env \
 *     -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/jev-eval.ts --cases 40 --out /tmp/jev-eval.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { close, messagesOf, recordsOf } from "../src/db.ts";
import { triage, triageLines, type Member, type Message } from "../src/groups.ts";
import { jevRoute, jevTriage, type Decision } from "../src/jev.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};
const CASES = Number(option("--cases", "40"));
const OUT = option("--out", "/tmp/jev-eval.json");
const REFERENCE = option("--reference", "");
const CAP = 4;
const PARALLEL = 3;
/** Le prix de Jev 1.14, en dollars par million de tokens d'entrée (https://docs.typesafe.ai/models). */
const JEV_PRICE = 0.042;

/** `current` : l'agent de la conversation directe, ou dans un groupe celui qui vient de parler. */
type Case = { conversationId: string; kind: string; message: Message; recent: Message[]; current: string };
type Result = {
  conversation: string;
  current?: string;
  /** Le bon agent : ce que Jev proposerait dans une conversation directe avec `current`. */
  hint?: string | null;
  hintAnswers?: unknown;
  kind: string;
  text: string;
  reference: Decision | null;
  referenceMs: number;
  referenceTokens: number;
  jev: Decision | null;
  jevMs: number | null;
  jevTokens: number | null;
  jevError?: string;
  answers?: unknown;
};

const agents = (await recordsOf("agent")).filter((a) => typeof a.data.name === "string");
const members: Member[] = agents.map((a) => ({
  id: a.id,
  name: a.data.name as string,
  role: typeof a.data.role === "string" ? a.data.role : "",
  ...(a.data.master ? { master: true } : {}),
  instructions: "",
}));
if (members.length < 2) throw new Error("Il faut au moins deux agents pour un groupe.");

// Les messages des groupes d'abord, puis ceux des conversations directes, les plus récents, trois au plus par conversation.
const conversations = (await recordsOf("conversation")).sort((a, b) => (a.data.kind === "group" ? -1 : 0) - (b.data.kind === "group" ? -1 : 0) || b.at - a.at);
const cases: Case[] = [];
for (const c of conversations) {
  if (cases.length >= CASES) break;
  const history = (await messagesOf(c.id)).map((m) => ({ id: m.id, ...m.data }) as unknown as Message);
  const mine = history.filter((m) => m.role === "user" && typeof m.text === "string" && m.text.trim().length >= 2);
  const picked = c.data.kind === "group" ? mine : mine.slice(-3);
  for (const message of picked) {
    if (cases.length >= CASES) break;
    const recent = history.filter((m) => m.createdAt < message.createdAt);
    const master = members.find((m) => m.master)?.id ?? members[0].id;
    const current =
      c.data.kind === "group"
        ? (recent.filter((m) => m.role !== "user" && m.agentId).at(-1)?.agentId ?? master)
        : (((c.data.agentIds as string[] | undefined) ?? [])[0] ?? master);
    cases.push({ conversationId: c.id, kind: String(c.data.kind ?? "direct"), message, recent, current });
  }
}

async function run(c: Case): Promise<Result> {
  const usage: { input?: number } = {};
  const lines = triageLines(members, c.recent);
  const startedJev = Date.now();
  const jev = jevTriage(members, lines, c.message.text, CAP).then(
    (r) => ({ decision: r.decision, ms: r.asked.ms, tokens: r.asked.inputTokens, answers: r.asked.answers, error: undefined as string | undefined }),
    (e: unknown) => ({ decision: null, ms: Date.now() - startedJev, tokens: null, answers: undefined, error: e instanceof Error ? e.message : String(e) }),
  );
  const conversation = c.conversationId.slice(0, 8);
  const text = c.message.text.replace(/\s+/g, " ").slice(0, 200);
  const before = reused.get(`${conversation}:${text}`);
  const hint = jevRoute(members, lines, c.message.text, c.current).then(
    (r) => ({ agentId: r.agentId, answers: r.asked.answers }),
    () => undefined,
  );
  const started = Date.now();
  const reference = before ? before.reference : await triage(undefined, members, c.recent, c.message.text, usage);
  const referenceMs = before ? before.referenceMs : Date.now() - started;
  const j = await jev;
  return {
    conversation,
    current: c.current,
    ...(await hint.then((h) => (h ? { hint: h.agentId, hintAnswers: h.answers } : {}))),
    kind: c.kind,
    text,
    reference: reference && { ids: reference.ids, ...(reference.lead ? { lead: reference.lead } : {}), ...(reference.why ? { why: reference.why } : {}) },
    referenceMs,
    referenceTokens: before ? before.referenceTokens : (usage.input ?? 0),
    jev: j.decision,
    jevMs: j.error ? null : j.ms,
    jevTokens: j.tokens,
    ...(j.error ? { jevError: j.error } : {}),
    answers: j.answers,
  };
}

type Reused = Pick<Result, "reference" | "referenceMs" | "referenceTokens">;
const reused = new Map<string, Reused>(
  REFERENCE ? (JSON.parse(readFileSync(REFERENCE, "utf8")) as { results: Result[] }).results.map((r) => [`${r.conversation}:${r.text}`, r]) : [],
);

const results: Result[] = [];
for (let i = 0; i < cases.length; i += PARALLEL) {
  results.push(...(await Promise.all(cases.slice(i, i + PARALLEL).map(run))));
  process.stderr.write(`${results.length}/${cases.length}\n`);
}
writeFileSync(OUT, JSON.stringify({ members: members.map(({ id, name, role, master }) => ({ id, name, role, master })), results }, null, 2), { mode: 0o600 });

// ---------------------------------------------------------------- Le tableau

const name = (id: string) => members.find((m) => m.id === id)?.name ?? id;
const leadOf = (d: Decision) => d.lead ?? d.ids[0];
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)} %` : "—");
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN;
};

const compared = results.filter((r) => r.reference && r.jev);
const unsure = results.filter((r) => !r.jev && !r.jevError).length;
const failed = results.filter((r) => r.jevError).length;
const noReference = results.filter((r) => !r.reference).length;
const refMs = results.map((r) => r.referenceMs);
const jevMs = results.filter((r) => r.jevMs !== null).map((r) => r.jevMs!);
const refTokens = results.reduce((s, r) => s + r.referenceTokens, 0);
const jevTokens = results.reduce((s, r) => s + (r.jevTokens ?? 0), 0);

console.log(`Triage des groupes : ${results.length} messages réels, ${members.length} agents (${members.map((m) => m.name).join(", ")})\n`);
console.log("| | Tâche habituelle (Hermes) | Jev |");
console.log("|---|---|---|");
console.log(`| Latence p50 | ${(quantile(refMs, 0.5) / 1000).toFixed(1)} s | ${(quantile(jevMs, 0.5) / 1000).toFixed(2)} s |`);
console.log(`| Latence p95 | ${(quantile(refMs, 0.95) / 1000).toFixed(1)} s | ${(quantile(jevMs, 0.95) / 1000).toFixed(2)} s |`);
console.log(`| Tokens d'entrée par décision | ${Math.round(refTokens / Math.max(1, results.length))} | ${Math.round(jevTokens / Math.max(1, results.length))} |`);
console.log(`| Coût de Jev pour ces ${results.length} décisions | | ${((jevTokens / 1e6) * JEV_PRICE).toFixed(4)} $ |`);
console.log(`| Pas de décision | ${noReference} (Orion seul) | ${unsure} pas sûr, ${failed} sans réponse (repli) |`);
console.log("");
// Un groupe en mode « mentions » : Orion y répondait à tout, ses suites ne disent pas qui aurait parlé en mode libre.
for (const [title, subset] of [
  ["tous", compared],
  ["conversations directes", compared.filter((r) => r.kind !== "group")],
  ["groupes", compared.filter((r) => r.kind === "group")],
] as const) {
  const replied = subset.filter((r) => r.reference!.ids.length > 0 && r.jev!.ids.length > 0);
  const agree = {
    reply: subset.filter((r) => (r.reference!.ids.length > 0) === (r.jev!.ids.length > 0)).length,
    lead: replied.filter((r) => leadOf(r.reference!) === leadOf(r.jev!)).length,
    set: subset.filter((r) => same(r.reference!.ids, r.jev!.ids)).length,
  };
  console.log(`Accord, ${title} (${subset.length} cas où les deux ont décidé) :`);
  console.log(`- répondre ou non : ${pct(agree.reply, subset.length)} (${agree.reply}/${subset.length})`);
  console.log(`- le mieux placé : ${pct(agree.lead, replied.length)} (${agree.lead}/${replied.length})`);
  console.log(`- exactement les mêmes participants : ${pct(agree.set, subset.length)} (${agree.set}/${subset.length})`);
}
console.log("\nDésaccords, à relire :");
for (const r of compared.filter((r) => !same(r.reference!.ids, r.jev!.ids))) {
  const show = (d: Decision) => (d.ids.length ? d.ids.map(name).join(" + ") : "personne");
  console.log(`- ${r.kind === "group" ? "[groupe] " : ""}« ${r.text.slice(0, 120)} »\n    Hermes : ${show(r.reference!)}${r.reference!.why ? ` (${r.reference!.why})` : ""}\n    Jev    : ${show(r.jev!)}`);
}
// ---------------------------------------------------------------- Le bon agent

const masterOf = (id: string) => Boolean(members.find((m) => m.id === id)?.master);
const hinted = results.filter((r) => r.reference && r.reference.ids.length > 0 && r.hint !== undefined && r.current);
let agreeNone = 0;
let agreeSame = 0;
const wrong: string[] = [];
for (const r of hinted) {
  const lead = leadOf(r.reference!);
  const reference = lead !== r.current && !masterOf(lead) ? lead : null;
  const jevHint = r.hint ?? null;
  if (!reference && !jevHint) agreeNone++;
  else if (reference === jevHint) agreeSame++;
  else wrong.push(`- « ${r.text.slice(0, 100)} » (avec ${name(r.current!)}) : tâche habituelle ${reference ? name(reference) : "rien"}, Jev ${jevHint ? name(jevHint) : "rien"}`);
}
console.log(`\nLe bon agent (${hinted.length} messages) : d'accord ${agreeNone + agreeSame} fois (${agreeSame} propositions identiques, ${agreeNone} fois rien à proposer), en désaccord ${wrong.length} fois`);
for (const w of wrong) console.log(w);
await close();
