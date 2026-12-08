/**
 * Vérifie les attentes (src/waits.ts) sur un serveur réel, sans rien attendre ni relancer :
 * - la lecture des mails : une recherche Gmail (`--query`, par défaut les mails de LinkedIn des 3 derniers jours) dans
 *   chaque boîte connectée ; n'affiche que le nombre de mails et les domaines des expéditeurs ;
 * - `--agent` : un run jetable de l'agent reçoit la consigne des attentes (comme apps/desktop/src/main/persona.ts) et
 *   une demande qui en appelle une ; affiche le bloc ```orion-wait``` qu'il écrit. Arrêté au premier outil.
 *
 *   node scripts/wait-check.ts [--query "from:linkedin.com newer_than:3d"] [--agent]
 *
 * Avec l'environnement du service, comme scripts/dream.ts.
 */
import { randomUUID } from "node:crypto";
import { keyFor } from "../src/auth.ts";
import { Hermes, HERMES_URL } from "../src/hermes/api.ts";
import { gmailAccounts, searchMail } from "../src/mail.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--query");
const query = at === -1 ? "from:linkedin.com newer_than:3d" : args[at + 1];

for (const account of await gmailAccounts()) {
  const started = Date.now();
  const mails = await searchMail(account, query, 10);
  const domains = [...new Set(mails.map((m) => (/@([^>\s]+)/.exec(m.from)?.[1] ?? "?").toLowerCase()))];
  console.log(`${account.replace(/^(.).*(@.*)$/, "$1…$2")} : ${mails.length} mail(s) en ${Date.now() - started} ms (${domains.join(", ")})`);
}

if (args.includes("--agent")) {
  const instructions = [
    "Tu es Marceau, chasseur d'emploi de l'utilisateur. Tu n'as pas d'outil pour cet essai : réponds seulement par écrit.",
    'Quand tu viens de faire quelque chose dont la réponse arrivera plus tard par e-mail (une candidature, une réclamation, une demande à un propriétaire ou à une administration), ou quand l\'utilisateur te demande de revenir vers lui à une date (« relance-le lundi s\'il n\'a pas répondu »), termine ta réponse par un bloc de code de langage « orion-wait » contenant uniquement {"what": "ce que tu attends, comme l\'utilisateur le dirait (la réponse d\'Hexa à ta candidature)", "from": "le domaine ou l\'adresse de l\'expéditeur attendu (hexa.com) ; rien pour une simple date", "until": "la date limite, AAAA-MM-JJ (par défaut dans 3 semaines), ou AAAA-MM-JJTHH:MM pour un rendez-vous précis", "then": "ce que tu feras quand la réponse arrive, et sinon à la date limite"}. Un bloc par attente.',
    "Le serveur surveille ses boîtes mail pour toi et te relance dans cette conversation quand la réponse arrive, ou à la date limite : n'utilise pas de tâche planifiée pour ça. Dis-lui en une phrase que tu reviens vers lui dès qu'elle arrive.",
    `Nous sommes le ${new Date().toISOString().slice(0, 10)}.`,
  ].join("\n");
  const client = new Hermes(HERMES_URL, await keyFor(undefined));
  const session = `orion-essai-${randomUUID().slice(0, 8)}`;
  const run = await client.createRun({ text: "J'ai postulé chez Hexa ce matin pour le poste de CTO, via leur site (hexa.com). Préviens-moi quand ils répondent." }, session, randomUUID(), instructions);
  const deadline = Date.now() + 3 * 60_000;
  let output: unknown = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const state = await client.getRun(run.run_id!);
    if (state.pending_controls?.length) break;
    if (state.status && ["completed", "failed", "cancelled", "interrupted"].includes(state.status)) {
      output = state.output;
      break;
    }
  }
  await client.stop(run.run_id!).catch(() => {});
  setTimeout(() => void client.deleteSession(session).catch(() => {}), 2000);
  const text = typeof output === "string" ? output : "";
  console.log(`\nRéponse de l'agent :\n${text || "(pas de réponse)"}`);
}
