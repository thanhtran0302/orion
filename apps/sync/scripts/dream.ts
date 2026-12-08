/**
 * Le rêve de nuit (src/ideas.ts), tout de suite : une tâche de l'agent relit les demandes des 14 derniers jours et
 * affiche les idées de routines qu'elle en tire, vérifiées comme la nuit. Sans `--save`, rien n'est gardé.
 *
 *   node scripts/dream.ts [--lessons] [--save]
 *
 * `--save` les propose dans la page Routines, à la place de celles de la nuit (les appareils les reçoivent à leur
 * prochaine synchro). `--lessons` : la même chose pour le carnet d'erreurs (src/lessons.ts), qui relit les échanges des
 * deux derniers jours ; avec `--save`, les leçons sont proposées dans la page Aujourd'hui et la fiche des agents. Avec l'environnement du service, par exemple :
 *   sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env \
 *     -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/dream.ts
 */
import { close, migrate } from "../src/db.ts";
import { dream, saveIdeas, useIdeasDeps } from "../src/ideas.ts";
import { dreamLessons, saveProposals, useLessonsDeps } from "../src/lessons.ts";

const save = process.argv.includes("--save");
await migrate();
useIdeasDeps({ serialize: (task) => task(), broadcast: () => {} });
useLessonsDeps({ serialize: (task) => task(), broadcast: () => {} });
const started = Date.now();
if (process.argv.includes("--lessons")) {
  const lessons = await dreamLessons();
  console.log(`${lessons.length} leçon(s), en ${Math.round((Date.now() - started) / 1000)} s :`);
  for (const l of lessons) console.log(`\n- ${l.rule} (agent ${l.agentId}, conversation ${l.conversationId})\n  Après : ${l.mistake} ${l.why}`);
  if (save) {
    await saveProposals(lessons);
    console.log("\nProposées dans la page Aujourd'hui et la fiche des agents.");
  }
  await close();
  process.exit(0);
}
const ideas = await dream();
console.log(`${ideas.length} idée(s), en ${Math.round((Date.now() - started) / 1000)} s :`);
for (const i of ideas) {
  console.log(`\n- ${i.name} (${i.schedule.expr}, avec ${i.agentName ?? "le groupe"} ; vu dans ${i.seen.messages} messages, ${i.seen.days} jours)`);
  console.log(`  ${i.why}`);
  console.log(`  Consigne : ${i.prompt}`);
}
if (save) {
  await saveIdeas(ideas);
  console.log("\nProposées dans la page Routines.");
}
await close();
