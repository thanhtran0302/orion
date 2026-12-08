/**
 * Les tâches planifiées reliées à une conversation (src/crons.ts) : leur résultat y revient, avec une notification.
 *
 *   node scripts/cron-link.ts list                                   les tâches reliées, et leur conversation
 *   node scripts/cron-link.ts add <tâche> <conversation> [agent]     relie une tâche créée avant Orion Sync 0.16.0
 *   node scripts/cron-link.ts remove <tâche>                         la détache : son résultat ne revient plus
 *
 * Options : `--profile <nom>` pour la tâche d'un profil dédié ; `--only-here` (add) : son résultat ne part plus nulle
 * part ailleurs (deliver local), même si elle devait aller sur toutes les messageries (all). Sans agent, celui de la
 * conversation directe. Comme à la création, une tâche qui devait revenir là où elle a été créée (origin) passe en
 * local. Les passages d'avant ne sont pas repris.
 *
 * Avec l'environnement du service (DATABASE_URL, HERMES_URL, HERMES_API_KEY), par exemple :
 *   sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env \
 *     -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/cron-link.ts add 75c87650f49b <conversation>
 * La conversation : celle dont le sessionId est la session Hermes qui a créé la tâche (README, « Les tâches planifiées »).
 */
import { keyFor } from "../src/auth.ts";
import { withoutOrigin } from "../src/crons.ts";
import { close, cronLinks, linkCron, migrate, record, unlinkCron } from "../src/db.ts";
import { Hermes, HERMES_URL } from "../src/hermes/api.ts";

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args.splice(at, 2)[1];
};
const flag = (name: string) => args.includes(name) && Boolean(args.splice(args.indexOf(name), 1));
const profile = option("--profile") ?? "";
const onlyHere = flag("--only-here");
const [action, jobId, conversationId, agentArg] = args;

try {
  await migrate();
  if (action === "list") {
    const links = await cronLinks();
    if (links.length === 0) console.log("Aucune tâche reliée.");
    for (const l of links) {
      const seen = l.lastRunAt ? `dernier passage ${new Date(l.lastRunAt).toLocaleString("fr-FR")}` : "pas encore passée";
      console.log(`${l.profile || "default"}/${l.jobId}\t« ${l.name} »\tconversation ${l.conversationId}\t${l.agentName ?? l.agentId ?? "assistant"}\t${seen}`);
    }
  } else if (action === "add" && jobId && conversationId) {
    const conversation = (await record("conversation", conversationId))?.data as Record<string, unknown> | null | undefined;
    if (!conversation) throw new Error(`Pas de conversation ${conversationId}.`);
    const ids = Array.isArray(conversation.agentIds) ? (conversation.agentIds as string[]) : [];
    const agentId = agentArg ?? (conversation.kind === "group" ? undefined : ids[0]);
    if (conversation.kind === "group" && !agentId) throw new Error("Dans un groupe, donne l'agent qui parlera (son identifiant).");
    const agent = agentId ? ((await record("agent", agentId))?.data as { name?: string } | null | undefined) : undefined;
    const client = new Hermes(HERMES_URL, await keyFor(profile || undefined), profile || undefined);
    const job = await client.job(jobId);
    if (!job) throw new Error(`Hermes ne connaît pas la tâche ${jobId}${profile ? ` (profil ${profile})` : ""}.`);
    const name = job.name || "Tâche planifiée";
    const linked = await linkCron({
      profile,
      jobId,
      conversationId,
      agentId: agentId ?? null,
      agentName: agent?.name ?? null,
      name,
      linkedAt: Date.now(),
      lastRunAt: job.last_run_at ?? null,
    });
    if (!linked) throw new Error(`La tâche ${jobId} est déjà reliée (list pour voir où).`);
    const deliver = onlyHere ? "local" : withoutOrigin(job.deliver);
    if (deliver !== undefined && deliver !== job.deliver) await client.updateJob(jobId, { deliver });
    console.log(`« ${name} » reliée à la conversation « ${String(conversation.title ?? conversationId)} »${agent?.name ? `, au nom de ${agent.name}` : ""}.`);
    console.log(`Ailleurs : ${deliver ?? (Array.isArray(job.deliver) ? job.deliver.join(",") : (job.deliver ?? "local"))}.`);
  } else if (action === "remove" && jobId) {
    await unlinkCron(profile, jobId);
    console.log(`Tâche ${jobId} détachée.`);
  } else {
    console.error("Usage : cron-link.ts list | add <tâche> <conversation> [agent] [--only-here] | remove <tâche>  [--profile <nom>]");
    process.exitCode = 2;
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await close();
}
