/**
 * Envoie une notification d'essai à chaque iPhone et iPad inscrit, et dit ce qu'Apple en a fait (README, « Les
 * notifications »). Sur le serveur, avec la configuration du service :
 *   sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/push-test.ts
 */
import { close } from "../src/db.ts";
import { pushTest } from "../src/push.ts";

try {
  const results = await pushTest();
  if (results.length === 0) console.log("Aucun appareil inscrit : ouvre Orion sur l'iPhone (iOS demande l'autorisation la première fois).");
  for (const r of results) console.log(`${r.device} : ${r.ok ? `envoyée (${r.environment})` : `non envoyée : ${r.reason}`}`);
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await close();
}
