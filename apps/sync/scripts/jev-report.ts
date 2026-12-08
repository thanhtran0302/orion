/**
 * Le bilan des décisions confiées à Jev en production (table `jev_decisions`, jev.ts) : combien Jev en a prises,
 * combien sont revenues à la méthode habituelle (pas sûr, ou pas de réponse), ses temps, et en mode `shadow`, son
 * accord avec la méthode habituelle.
 *
 *   node scripts/jev-report.ts [triage | sends]
 *
 * `sends` (le feu vert intelligent, ticket 42) : ce que la vérification a décidé (parti sans fenêtre, fenêtre et sa
 * raison, refusé sans fenêtre), et à côté ta vraie décision : sur la fenêtre (`shadow`, ou une fenêtre en `on`), ou ton
 * « Annuler » pendant les 10 secondes (`on`).
 *
 * Avec l'environnement du service (DATABASE_URL), par exemple :
 *   sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env \
 *     -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/jev-report.ts
 */
import { close, jevDecisions } from "../src/db.ts";
import type { Decision } from "../src/jev.ts";

const decision = process.argv[2] ?? "triage";
const rows = await jevDecisions(decision);
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? `${(s[Math.min(s.length - 1, Math.floor(q * s.length))] / 1000).toFixed(2)} s` : "—";
};
if (decision === "sends") {
  await sendsReport();
  await close();
  process.exit(0);
}
const jevOf = (r: (typeof rows)[number]) => (r.jev as { decision: Decision | null; error: string | null }) ?? { decision: null, error: null };
const referenceOf = (r: (typeof rows)[number]) => (r.reference as { decision: Decision | null } | null)?.decision ?? null;

const byJev = rows.filter((r) => r.used === "jev").length;
const unsure = rows.filter((r) => r.used === "reference" && !jevOf(r).decision && !jevOf(r).error).length;
const failed = rows.filter((r) => jevOf(r).error).length;
const both = rows.filter((r) => jevOf(r).decision && referenceOf(r));
const same = both.filter((r) => {
  const a = jevOf(r).decision!.ids;
  const b = referenceOf(r)!.ids;
  return a.length === b.length && a.every((x) => b.includes(x));
}).length;

console.log(`Jev, ${decision} : ${rows.length} décisions notées${rows.length ? ` du ${new Date(rows[0].at).toLocaleDateString("fr-FR")} au ${new Date(rows.at(-1)!.at).toLocaleDateString("fr-FR")}` : ""}`);
console.log(`- prises par Jev : ${byJev}`);
console.log(`- revenues à la méthode habituelle : ${unsure} (Jev pas sûr), ${failed} (Jev sans réponse)`);
console.log(`- temps de Jev : p50 ${quantile(rows.flatMap((r) => (r.jevMs === null ? [] : [r.jevMs])), 0.5)}, p95 ${quantile(rows.flatMap((r) => (r.jevMs === null ? [] : [r.jevMs])), 0.95)}`);
console.log(`- temps de la méthode habituelle : p50 ${quantile(rows.flatMap((r) => (r.referenceMs === null ? [] : [r.referenceMs])), 0.5)}`);
if (both.length) console.log(`- mêmes participants que la méthode habituelle : ${same}/${both.length} (mode shadow)`);
await close();

/** Le feu vert intelligent : la vérification à côté de ta vraie décision. */
async function sendsReport(): Promise<void> {
  type Judged = { verdict?: string; reason?: string; offer?: boolean; ms?: number };
  const judged = (r: (typeof rows)[number]) => ((r.jev as { decision?: Judged } | null)?.decision ?? {}) as Judged;
  const error = (r: (typeof rows)[number]) => (r.jev as { error?: string | null } | null)?.error ?? null;
  const yours = (r: (typeof rows)[number]) => (r.reference as { decision?: string } | null)?.decision ?? null;
  // Partirait sans fenêtre : décidé (`send`), ou proposé à quelqu'un dont l'interrupteur est coupé (`offer`).
  const leaves = (r: (typeof rows)[number]) => judged(r).verdict === "send" || judged(r).offer === true;
  const auto = rows.filter((r) => r.used === "jev" && judged(r).verdict === "send");
  const shown = rows.filter((r) => r.used === "reference");
  const reasons = new Map<string, number>();
  for (const r of rows.filter((r) => judged(r).verdict === "card")) reasons.set(judged(r).reason ?? "(pas sûr)", (reasons.get(judged(r).reason ?? "(pas sûr)") ?? 0) + 1);
  console.log(`Jev, sends : ${rows.length} envois vérifiés${rows.length ? ` du ${new Date(rows[0].at).toLocaleDateString("fr-FR")} au ${new Date(rows.at(-1)!.at).toLocaleDateString("fr-FR")}` : ""}`);
  console.log(`- partis sans fenêtre : ${auto.length}, dont annulés pendant les 10 secondes : ${auto.filter((r) => yours(r) === "cancelled").length}`);
  console.log(`- refusés sans fenêtre (un nouvel essai après un refus) : ${rows.filter((r) => judged(r).verdict === "blocked").length}`);
  console.log(`- la fenêtre : ${shown.length} (${[...reasons].map(([k, n]) => `${k} ${n}`).join(", ") || "—"})`);
  console.log(`- Jev sans réponse : ${rows.filter((r) => error(r)).length}`);
  console.log(`- temps de la vérification : p50 ${quantile(rows.flatMap((r) => (typeof judged(r).ms === "number" ? [judged(r).ms!] : [])), 0.5)}, p95 ${quantile(rows.flatMap((r) => (typeof judged(r).ms === "number" ? [judged(r).ms!] : [])), 0.95)}`);
  const would = shown.filter(leaves);
  if (shown.length) {
    console.log(`- fenêtres où Jev aurait laissé partir : ${would.length}, que tu as envoyés : ${would.filter((r) => yours(r) === "sent").length}`);
    const wrong = would.filter((r) => yours(r) !== "sent");
    console.log(`- … refusés ou laissés sans réponse (doit rester à 0 avant d'allumer) : ${wrong.length}`);
    for (const r of wrong) console.log(`  · ${r.messageId} : ${yours(r) ?? "sans décision"}`);
  }
}
