/**
 * Les clés du relais des notifications (src/relay.ts), sur le serveur qui a la clé APNs :
 *
 *   node scripts/relay-key.ts add <client>      crée la clé d'un serveur client et l'affiche, une seule fois
 *   node scripts/relay-key.ts list              les clients, leur dernier envoi et le nombre de notifications
 *   node scripts/relay-key.ts revoke <client>   retire sa clé : ses notifications cessent en une minute
 *
 * Avec l'environnement du service (DATABASE_URL), par exemple :
 *   sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env \
 *     -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/relay-key.ts add dupont
 */
import { createHash, randomBytes } from "node:crypto";
import { addRelayClient, close, dropRelayClient, migrate, relayClients } from "../src/db.ts";

const [action, name] = process.argv.slice(2);
const when = (ms: number | null) => (ms === null ? "jamais" : new Date(ms).toLocaleString("fr-FR"));

try {
  await migrate();
  if (action === "add" && name && /^[a-z0-9][a-z0-9._-]{0,62}$/i.test(name)) {
    const key = `orr_${randomBytes(32).toString("base64url")}`;
    await addRelayClient(name, createHash("sha256").update(key).digest("hex"));
    console.log(`Clé du relais pour « ${name} » (elle ne sera plus affichée) :\n${key}`);
  } else if (action === "list") {
    const clients = await relayClients();
    if (clients.length === 0) console.log("Aucun client.");
    for (const c of clients) console.log(`${c.name}\tcréé le ${when(c.createdAt)}\tdernier envoi : ${when(c.lastUsed)}\t${c.sent} notification(s)`);
  } else if (action === "revoke" && name) {
    console.log((await dropRelayClient(name)) ? `Clé de « ${name} » retirée.` : `Pas de client « ${name} ».`);
  } else {
    console.error("Usage : relay-key.ts add <client> | list | revoke <client>  (client : lettres, chiffres, . _ -)");
    process.exitCode = 2;
  }
} catch (e) {
  console.error((e as Error).message.includes("relay_clients_pkey") ? `Le client « ${name} » existe déjà.` : (e as Error).message);
  process.exitCode = 1;
} finally {
  await close();
}
