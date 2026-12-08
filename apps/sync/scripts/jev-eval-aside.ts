/**
 * Jev pour la question à côté (ticket 26) : demande-t-elle d'agir ? Sur de vrais messages de conversations directes,
 * posés comme des questions à côté ; la référence est ce qu'a fait la vraie réponse de l'agent : elle a utilisé un
 * outil qui agit (terminal, navigateur, web, applications, routines…), ou non. Lire sa mémoire, chercher un outil ou une
 * ancienne session ne comptent pas.
 *
 *   node scripts/jev-eval-aside.ts [--cases 80] [--out /tmp/jev-eval-aside.json]
 *
 * Affiche, pour plusieurs seuils, combien de questions Jev aurait renvoyées tout de suite vers la conversation, et
 * combien à tort (la vraie réponse n'avait rien fait) : l'erreur qui coûte, puisque l'utilisateur doit alors reposer sa
 * question. Et les cas renvoyés à tort au seuil retenu (ACTS_FROM), pour les relire.
 *
 * Avec l'environnement du service (DATABASE_URL, ACCOUNT_ISSUER, ACCOUNT_SERVER_KEY), comme scripts/jev-eval.ts.
 */
import { writeFileSync } from "node:fs";
import { close, messagesOf, recordsOf } from "../src/db.ts";
import { triageLines, type Member, type Message } from "../src/groups.ts";
import { ACTS_FROM, jevAside } from "../src/jev.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};
const CASES = Number(option("--cases", "80"));
const OUT = option("--out", "/tmp/jev-eval-aside.json");
const PARALLEL = 4;
/** Des outils qui ne font rien hors de l'agent : une question à côté peut s'en passer. */
const PASSIVE = new Set(["memory", "skill_view", "session_search", "tool_search", "tool_describe", "vision_analyze", "clarify"]);

const agents = await recordsOf("agent");
const members: Member[] = agents
  .filter((a) => typeof a.data.name === "string")
  .map((a) => ({ id: a.id, name: a.data.name as string, role: typeof a.data.role === "string" ? a.data.role : "", instructions: "" }));

type Case = { text: string; recent: Message[]; acted: boolean; tools: string[] };
const cases: Case[] = [];
const conversations = (await recordsOf("conversation")).filter((c) => c.data.kind !== "group").sort((a, b) => b.at - a.at);
for (const c of conversations) {
  const history = (await messagesOf(c.id)).map((m) => ({ id: m.id, ...m.data }) as unknown as Message & { tools?: { tool: string }[]; reminder?: unknown });
  history.forEach((m, i) => {
    const reply = history[i + 1];
    if (m.role !== "user" || typeof m.text !== "string" || m.text.trim().length < 3) return;
    if (!reply || reply.role !== "assistant" || reply.status !== "done" || reply.reminder) return;
    const tools = (reply.tools ?? []).map((t) => t.tool).filter((t) => !PASSIVE.has(t));
    cases.push({ text: m.text, recent: history.slice(0, i), acted: tools.length > 0, tools: [...new Set(tools)].slice(0, 4) });
  });
}
cases.sort(() => 0.5 - Math.random());
const picked = cases.slice(0, CASES);

type Result = { text: string; acted: boolean; tools: string[]; p: number | null; ms: number | null; error?: string };
const results: Result[] = [];
for (let i = 0; i < picked.length; i += PARALLEL) {
  results.push(
    ...(await Promise.all(
      picked.slice(i, i + PARALLEL).map(async (c): Promise<Result> => {
        const base = { text: c.text.replace(/\s+/g, " ").slice(0, 200), acted: c.acted, tools: c.tools };
        try {
          const r = await jevAside(triageLines(members, c.recent), c.text);
          const p = r.asked.answers.acts?.type === "noul" ? r.asked.answers.acts.noul : null;
          return { ...base, p, ms: r.asked.ms };
        } catch (e) {
          return { ...base, p: null, ms: null, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    )),
  );
  process.stderr.write(`${results.length}/${picked.length}\n`);
}
writeFileSync(OUT, JSON.stringify(results, null, 2), { mode: 0o600 });

const scored = results.filter((r) => r.p !== null);
const acted = scored.filter((r) => r.acted).length;
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN;
};
const ms = scored.map((r) => r.ms!);
console.log(`Question à côté : ${scored.length} vrais messages (${acted} dont la réponse a agi, ${scored.length - acted} non) ; Jev en ${(quantile(ms, 0.5) / 1000).toFixed(2)} s (p50), ${(quantile(ms, 0.95) / 1000).toFixed(2)} s (p95)${results.length > scored.length ? ` ; ${results.length - scored.length} sans réponse` : ""}\n`);
console.log("| Seuil | Renvoyées tout de suite | dont à tort | Questions qui agissaient, vues |");
console.log("|---|---|---|---|");
for (const t of [0.5, 0.7, 0.8, ACTS_FROM, 0.9, 0.95].filter((t, i, all) => all.indexOf(t) === i).sort()) {
  const sent = scored.filter((r) => r.p! >= t);
  const wrong = sent.filter((r) => !r.acted).length;
  console.log(`| ${t}${t === ACTS_FROM ? " (retenu)" : ""} | ${sent.length} | ${wrong} | ${sent.length - wrong}/${acted} |`);
}
console.log(`\nRenvoyées à tort au seuil ${ACTS_FROM}, à relire :`);
for (const r of scored.filter((r) => r.p! >= ACTS_FROM && !r.acted)) console.log(`- « ${r.text.slice(0, 120)} » (${r.p!.toFixed(2)})`);
console.log(`\nQui agissaient et que Jev laisse passer (la question part comme avant), les plus nets :`);
for (const r of scored.filter((r) => r.acted && r.p! < ACTS_FROM).sort((a, b) => a.p! - b.p!).slice(0, 8)) console.log(`- « ${r.text.slice(0, 100)} » (${r.p!.toFixed(2)} ; ${r.tools.join(", ")})`);
await close();
