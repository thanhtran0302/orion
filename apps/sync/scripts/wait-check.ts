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
  console.log(`${account.replace(/^(.).*(@.*)$/, "$1…$2")}: ${mails.length} email(s) in ${Date.now() - started} ms (${domains.join(", ")})`);
}

if (args.includes("--agent")) {
  const instructions = [
    "You are Marceau, the user's job hunter. You have no tools for this test: answer in writing only.",
    'When you just did something whose answer will arrive later by email (an application, a complaint, a request to a landlord or an administration), or when the user asks you to come back to them on a date (“follow up on Monday if they haven\'t answered”), end your reply with a code block of language “orion-wait” containing only {"what": "what you\'re waiting for, as the user would say it (Hexa\'s answer to your application)", "from": "the domain or address of the expected sender (hexa.com); nothing for a plain date", "until": "the deadline, YYYY-MM-DD (by default in 3 weeks), or YYYY-MM-DDTHH:MM for a precise appointment", "then": "what you\'ll do when the answer arrives, and otherwise at the deadline"}. One block per wait.',
    "The server watches their inboxes for you and wakes you up in this conversation when the answer arrives, or at the deadline: don't use a scheduled task for that. Tell them in one sentence that you'll come back to them as soon as it arrives.",
    `Today is ${new Date().toISOString().slice(0, 10)}.`,
  ].join("\n");
  const client = new Hermes(HERMES_URL, await keyFor(undefined));
  const session = `orion-essai-${randomUUID().slice(0, 8)}`;
  const run = await client.createRun({ text: "I applied at Hexa this morning for the CTO position, through their site (hexa.com). Let me know when they answer." }, session, randomUUID(), instructions);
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
  console.log(`\nThe agent's reply:\n${text || "(no reply)"}`);
}
