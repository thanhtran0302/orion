/**
 * Les clés d'appareil (src/auth.ts), en SSH : la porte de secours quand orionspace.ai ne répond pas, ou avant les comptes.
 *
 *   node scripts/device-key.ts add "<nom>"        crée la clé d'un appareil et l'affiche, une seule fois
 *   node scripts/device-key.ts list               les appareils connectés, leur dernière visite
 *   node scripts/device-key.ts revoke <id|nom>    déconnecte un appareil : sa clé ne passe plus au bout d'une minute
 *
 * La clé se colle dans le champ « Clé » d'Orion, à la place de celle de Hermes. Avec l'environnement du service
 * (DATABASE_URL), par exemple :
 *   sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env \
 *     -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/device-key.ts add "iPhone de Camille"
 */
import { newDevice } from "../src/auth.ts";
import { activeDevices, close, migrate, revokeDevice } from "../src/db.ts";

const [action, name] = process.argv.slice(2);
const when = (ms: number) => new Date(ms).toLocaleString("fr-FR");

try {
  await migrate();
  if (action === "add" && name?.trim() && [...name.trim()].length <= 60) {
    const { device, key } = await newDevice({ name: name.trim(), platform: null, device: null });
    console.log(`Appareil « ${device.name} » (${device.id}). Sa clé, pour le champ « Clé » d'Orion (elle ne sera plus affichée) :\n${key}`);
  } else if (action === "list") {
    const devices = await activeDevices();
    if (devices.length === 0) console.log("Aucun appareil connecté.");
    for (const d of devices) console.log(`${d.id}\t${d.name}\t${d.platform ?? "—"}\tcréé le ${when(d.createdAt)}\tvu le ${when(d.lastSeenAt)}`);
  } else if (action === "revoke" && name) {
    const named = (await activeDevices()).filter((d) => d.id === name || d.name === name);
    if (named.length > 1) {
      console.error(`Plusieurs appareils s'appellent « ${name} » : donne son identifiant (list).`);
      process.exitCode = 1;
    } else {
      const gone = named.length === 1 ? await revokeDevice(named[0].id) : undefined;
      console.log(gone ? `« ${gone.name} » déconnecté : sa clé ne passe plus d'ici une minute, et ses notifications s'arrêtent.` : `Pas d'appareil connecté « ${name} ».`);
    }
  } else {
    console.error('Usage : device-key.ts add "<nom>" | list | revoke <id|nom>  (nom : 1 à 60 caractères)');
    process.exitCode = 2;
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await close();
}
