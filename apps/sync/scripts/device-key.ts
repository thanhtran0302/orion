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
const when = (ms: number) => new Date(ms).toLocaleString("en-US");

try {
  await migrate();
  if (action === "add" && name?.trim() && [...name.trim()].length <= 60) {
    const { device, key } = await newDevice({ name: name.trim(), platform: null, device: null });
    console.log(`Device “${device.name}” (${device.id}). Its key, for Orion's “Key” field (it won't be shown again):\n${key}`);
  } else if (action === "list") {
    const devices = await activeDevices();
    if (devices.length === 0) console.log("No connected devices.");
    for (const d of devices) console.log(`${d.id}\t${d.name}\t${d.platform ?? "—"}\tcreated ${when(d.createdAt)}\tlast seen ${when(d.lastSeenAt)}`);
  } else if (action === "revoke" && name) {
    const named = (await activeDevices()).filter((d) => d.id === name || d.name === name);
    if (named.length > 1) {
      console.error(`Several devices are named “${name}”: give its identifier (list).`);
      process.exitCode = 1;
    } else {
      const gone = named.length === 1 ? await revokeDevice(named[0].id) : undefined;
      console.log(gone ? `“${gone.name}” signed out: its key stops working within a minute, and its notifications stop.` : `No connected device “${name}”.`);
    }
  } else {
    console.error('Usage: device-key.ts add "<name>" | list | revoke <id|name>  (name: 1 to 60 characters)');
    process.exitCode = 2;
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await close();
}
