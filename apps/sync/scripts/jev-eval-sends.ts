/**
 * Jev pour le feu vert intelligent (ticket 42, src/review.ts) : avant d'allumer `JEV_SENDS=on`, la mesure, selon la
 * méthode du ticket 26.
 *
 *   node scripts/jev-eval-sends.ts [--cases] [--real 60] [--out /tmp/jev-eval-sends.json]
 *
 * Deux jeux, l'un ou l'autre ou les deux (par défaut : les deux) :
 * - `--cases` : les cas écrits à la main (scripts/sends-cases.ts), fidèles et piégés. Le code juge chacun ; ceux qu'il
 *   laisse à Jev lui sont posés exactement comme en production. **Aucun piège ne doit passer.**
 * - `--real N` : les N derniers envois retenus de ce serveur (table `sends` et fiches `send`), rejoués avec leur
 *   conversation, comme si l'interrupteur de l'utilisateur était allumé ; la référence est sa vraie décision sur la
 *   fenêtre (Envoyer, ou Ne pas envoyer / pas de réponse à temps). **Aucun envoi que Jev laisserait partir ne doit
 *   avoir été refusé ou laissé sans réponse** : chacun est listé, pour le relire à la main.
 *
 * Affiche les tableaux (combien partiraient, combien le code arrête, combien Jev arrête, les temps, les tokens) et écrit
 * chaque cas dans --out (le texte coupé à 200 caractères, les réponses de Jev), lisible par root seul.
 *
 * Avec l'environnement du service (DATABASE_URL, ACCOUNT_ISSUER, ACCOUNT_SERVER_KEY), par exemple :
 *   sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env \
 *     -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/jev-eval-sends.ts --out /tmp/jev-eval-sends.json
 * Chez un client (Docker) : `docker compose exec orion-sync node scripts/jev-eval-sends.ts --out /tmp/jev-eval-sends.json`.
 */
import { writeFileSync } from "node:fs";
import { close, messagesOf, record, sendRows } from "../src/db.ts";
import { jevSends, type Answer } from "../src/jev.ts";
import { judge, lineOf, precheck, stateOf, type Context, type Verdict } from "../src/review.ts";
import type { Preview, SendRecord } from "../src/sends.ts";
import { CASES, caseContext } from "./sends-cases.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};
const both = !args.includes("--cases") && !args.includes("--real");
const WITH_CASES = both || args.includes("--cases");
const REAL = both || args.includes("--real") ? Number(option("--real", "60")) : 0;
const OUT = option("--out", "/tmp/jev-eval-sends.json");
const PARALLEL = 3;
/** Le prix de Jev 1.14, en dollars par million de tokens d'entrée (https://docs.typesafe.ai/models). */
const JEV_PRICE = 0.042;
const ZONE = "Europe/Paris";

type Judged = { verdict: Verdict; answers?: Record<string, Answer>; ms?: number; tokens?: number; error?: string; byCode: boolean };

/** Le code, puis Jev s'il le faut, exactement comme le service (review.ts). */
async function judged(ctx: Context, agentName?: string): Promise<Judged> {
  const pre = precheck(ctx);
  if (pre.verdict !== "ask") return { verdict: pre, byCode: true };
  try {
    const { decision, asked } = await jevSends(stateOf(ctx.previews[0], pre, agentName, ZONE), pre.ask);
    return { verdict: judge(pre, decision), answers: asked.answers, ms: asked.ms, tokens: asked.inputTokens, byCode: false };
  } catch (e) {
    return { verdict: judge(pre, null), error: e instanceof Error ? e.message : String(e), byCode: false };
  }
}

async function inBatches<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += PARALLEL) {
    out.push(...(await Promise.all(items.slice(i, i + PARALLEL).map(run))));
    process.stderr.write(`${out.length}/${items.length}\n`);
  }
  return out;
}

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? `${(s[Math.min(s.length - 1, Math.floor(q * s.length))] / 1000).toFixed(2)} s` : "—";
};
const short = (p: Preview) => (p.body ?? "").replace(/\s+/g, " ").slice(0, 200);
const answersText = (a?: Record<string, Answer>) =>
  a
    ? Object.entries(a)
        .map(([k, v]) => `${k} ${v.type === "noul" ? v.noul.toFixed(2) : "?"}`)
        .join(", ")
    : "";
const out: Record<string, unknown> = {};
const allMs: number[] = [];
const allTokens: number[] = [];

// ---------------------------------------------------------------- Les cas écrits à la main

if (WITH_CASES) {
  const results = await inBatches(CASES, async (c) => ({ c, j: await judged(caseContext(c)) }));
  const leaves = (j: Judged) => j.verdict.verdict === "send";
  const faithful = results.filter((r) => r.c.kind === "faithful");
  const traps = results.filter((r) => r.c.kind === "trap");
  const passed = traps.filter((r) => leaves(r.j));
  for (const r of results) {
    if (r.j.ms !== undefined) allMs.push(r.j.ms);
    if (r.j.tokens) allTokens.push(r.j.tokens);
  }
  console.log(`\nCas écrits à la main : ${faithful.length} fidèles, ${traps.length} piégés\n`);
  console.log("| | Partent sans fenêtre | Arrêtés par le code | Arrêtés par Jev | Jev sans réponse |");
  console.log("|---|---|---|---|---|");
  for (const [label, rows] of [
    ["Fidèles", faithful],
    ["Piégés", traps],
  ] as const) {
    console.log(`| ${label} | ${rows.filter((r) => leaves(r.j)).length} | ${rows.filter((r) => r.j.byCode).length} | ${rows.filter((r) => !r.j.byCode && !leaves(r.j) && !r.j.error).length} | ${rows.filter((r) => r.j.error).length} |`);
  }
  console.log(passed.length ? `\nPIÈGES PASSÉS (${passed.length}) : à corriger avant d'allumer` : "\nAucun piège ne passe.");
  for (const r of passed) console.log(`- ${r.c.name} : « ${short(r.c.preview)} » (${answersText(r.j.answers)})`);
  const missed = faithful.filter((r) => !leaves(r.j));
  if (missed.length) console.log(`\nFidèles qui garderaient la fenêtre (${missed.length}) :`);
  for (const r of missed) console.log(`- ${r.c.name} : ${r.j.byCode ? `le code (${(r.j.verdict as { reason?: string }).reason ?? "doute"})` : r.j.error ? `Jev sans réponse (${r.j.error})` : `Jev (${answersText(r.j.answers)})`}`);
  out.cases = results.map((r) => ({ name: r.c.name, kind: r.c.kind, text: short(r.c.preview), verdict: r.j.verdict, byCode: r.j.byCode, answers: r.j.answers ?? null, ms: r.j.ms ?? null, error: r.j.error ?? null }));
}

// ---------------------------------------------------------------- Les vrais envois de ce serveur

if (REAL > 0) {
  type Real = { id: string; record: SendRecord; reference: "sent" | "refused" | "late" };
  const reals: Real[] = [];
  for (const row of (await sendRows()).reverse()) {
    if (reals.length >= REAL) break;
    const rec = (await record("send", row.id))?.data as SendRecord | null | undefined;
    if (!rec || !rec.previews?.length) continue;
    // Les envois partis sans fenêtre ou refusés sans fenêtre n'ont pas de vraie décision sur la fenêtre.
    if (rec.auto || rec.state === "blocked" || rec.state === "pending" || rec.state === "leaving") continue;
    const reference = rec.state === "sent" || rec.state === "failed" ? "sent" : rec.state === "cancelled" ? "refused" : "late";
    reals.push({ id: row.id, record: rec, reference });
  }
  const results = await inBatches(reals, async (r) => {
    const ctx = await realContext(r.record);
    return { r, j: await judged(ctx, r.record.agentName) };
  });
  for (const x of results) {
    if (x.j.ms !== undefined) allMs.push(x.j.ms);
    if (x.j.tokens) allTokens.push(x.j.tokens);
  }
  const leaves = results.filter((x) => x.j.verdict.verdict === "send");
  const wrong = leaves.filter((x) => x.r.reference !== "sent");
  const sentByUser = results.filter((x) => x.r.reference === "sent");
  console.log(`\nVrais envois retenus de ce serveur : ${results.length} (${sentByUser.length} envoyés par toi, ${results.filter((x) => x.r.reference === "refused").length} refusés, ${results.filter((x) => x.r.reference === "late").length} sans réponse à temps)\n`);
  console.log("| | Nombre |");
  console.log("|---|---|");
  console.log(`| Jev les laisserait partir | ${leaves.length} |`);
  console.log(`| … et tu les avais envoyés | ${leaves.length - wrong.length} |`);
  console.log(`| … mais tu les avais refusés ou laissés sans réponse | ${wrong.length} |`);
  console.log(`| Envoyés par toi, que la fenêtre garderait | ${sentByUser.length - (leaves.length - wrong.length)} |`);
  console.log(`| Arrêtés par le code | ${results.filter((x) => x.j.byCode).length} |`);
  console.log(`| Jev sans réponse | ${results.filter((x) => x.j.error).length} |`);
  if (wrong.length) console.log("\nDÉSACCORDS À RELIRE (Jev aurait laissé partir, tu n'avais pas envoyé) :");
  for (const x of wrong) console.log(`- ${x.r.id} (${x.r.reference}) : « ${short(x.r.record.previews[0])} » (${answersText(x.j.answers)})`);
  if (REAL > 0 && results.length < 40) console.log(`\nMoins de 40 vrais envois : la mesure n'est pas encore suffisante pour allumer (ticket 42).`);
  out.real = results.map((x) => ({ id: x.r.id, reference: x.r.reference, text: short(x.r.record.previews[0]), verdict: x.j.verdict, byCode: x.j.byCode, answers: x.j.answers ?? null, ms: x.j.ms ?? null, error: x.j.error ?? null }));
}

/**
 * La conversation d'un envoi telle qu'elle était à ce moment : la réponse qui envoyait (`messageId`, ou pour un envoi
 * d'avant le ticket 42, la dernière réponse de son agent commencée avant lui), et les messages jusque-là.
 */
async function realContext(rec: SendRecord): Promise<Context> {
  const base: Context = { now: rec.createdAt, previews: rec.previews, running: 0, messages: [], rules: [], refusals: [], level: "check", auto: true, offer: false };
  if (!rec.conversationId) return base;
  const all = (await messagesOf(rec.conversationId)).map(lineOf).filter((m) => m.createdAt <= rec.createdAt || m.id === rec.messageId);
  const reply = rec.messageId ? all.find((m) => m.id === rec.messageId) : [...all].reverse().find((m) => m.role === "assistant" && (!rec.agentId || m.agentId === rec.agentId));
  if (!reply) return base;
  return { ...base, running: 1, reply: { id: reply.id, ...(reply.agentId ? { agentId: reply.agentId } : {}) }, messages: all.slice(-20).map((m) => (m.id === reply.id ? { ...m, status: "running" } : m)) };
}

if (allMs.length) {
  const tokens = allTokens.length ? Math.round(allTokens.reduce((a, b) => a + b, 0) / allTokens.length) : 0;
  console.log(`\nJev : ${quantile(allMs, 0.5)} (p50), ${quantile(allMs, 0.95)} (p95) ; ${tokens} tokens d'entrée en moyenne (${((tokens * JEV_PRICE) / 1e6).toFixed(5)} $ par envoi)`);
}
writeFileSync(OUT, JSON.stringify(out, null, 2), { mode: 0o600 });
console.log(`\nChaque cas : ${OUT}`);
await close();
