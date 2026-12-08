/**
 * L'agent Dev, de bout en bout (src/main/agents.ts, avec un faux Electron et le faux Orion Sync de fakes.ts) : il se
 * crée sur le profil des projets sans qu'on donne de clé, puisque le serveur la tient déjà ; et le supprimer ne fait pas
 * oublier cette clé au serveur, contrairement à celle d'un profil ordinaire. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { startFakeSync, type FakeSync } from "./fakes.ts";

// Le code importe ses voisins sans extension (Vite s'en charge) : ici, on ajoute « .ts ». Electron : son dossier, et un
// Trousseau qui ne chiffre rien.
const userData = mkdtempSync(join(tmpdir(), "orion-dev-agent-"));
after(() => rmSync(userData, { recursive: true, force: true }));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") {
      const source = [
        `export const app = { getPath: () => ${JSON.stringify(userData)}, isPackaged: true, getAppPath: () => ${JSON.stringify(userData)} };`,
        "export const safeStorage = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => Buffer.from(b).toString() };",
      ].join("\n");
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
const { createAgent, loadAgents, removeAgent } = await import("../src/main/agents.ts");
const { keepServerProfile } = await import("../src/main/profileCheck.ts");
const { devAgentInput } = await import("../src/shared/projects.ts");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let sync: FakeSync;
before(async () => {
  sync = await startFakeSync(null);
  sync.features.push("projects");
  // L'installation du serveur a déjà confié la clé du profil des projets au service.
  sync.profiles.set("dev", { key: "cle-du-profil-dev", updatedAt: Date.now() });
  sync.hermesProfiles.set("compta", "cle-compta");
  // Cet appareil est connecté à ce serveur (settings.ts lit l'adresse et la clé ici).
  const { id, key } = sync.addDevice("Mac de Camille", "mac");
  writeFileSync(join(userData, "settings.json"), JSON.stringify({ mode: "account", url: sync.url, tokenEncrypted: Buffer.from(key).toString("base64"), device: id }));
  loadAgents();
  // Ce que fait projects.ts quand le service annonce les projets.
  keepServerProfile("dev");
});
after(() => sync.close());

describe("l'agent Dev", () => {
  let devId = "";

  it("se crée sur le profil des projets sans clé : le serveur l'a déjà", async () => {
    const dev = await createAgent(devAgentInput("dev", () => false));
    devId = dev.id;
    assert.equal(dev.name, "Dev");
    assert.deepEqual(dev.engine, { profile: "dev" });
    assert.ok(!sync.calls.some((c) => c.startsWith("PUT")), "aucune clé envoyée");
  });

  it("supprimé, sa clé reste sur le serveur ; celle d'un profil ordinaire est oubliée", async () => {
    const compta = await createAgent({ name: "Compta", role: "", instructions: "", color: "blue", engine: { profile: "compta", key: "cle-compta" } });
    assert.ok(sync.profiles.has("compta"));
    removeAgent(devId);
    removeAgent(compta.id);
    await sleep(200);
    assert.ok(sync.profiles.has("dev"), "le profil des projets garde sa clé");
    assert.ok(!sync.profiles.has("compta"), "un profil que plus personne n'utilise est oublié");
  });

  it("un serveur sans la clé du profil : elle est demandée", async () => {
    sync.profiles.delete("dev");
    await assert.rejects(createAgent(devAgentInput("dev", () => false)), /Enter the key for profile “dev”\./);
  });
});
