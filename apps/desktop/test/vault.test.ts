/**
 * Le coffre de ton serveur, côté app (ticket 6) : le bloc ```orion-secret``` lu par la carte, ce que l'app dit à l'agent
 * quand c'est rangé, l'adresse qui part au serveur (src/shared/vault.ts), la consigne de l'agent (src/main/vaultText.ts),
 * et les appels au service (src/main/vault.ts, contre le faux Orion Sync de fakes.ts). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, before, beforeEach, describe, it } from "node:test";
import { startFakeSync, type FakeSync } from "./fakes.ts";

// main/vault.ts parle au service par sync.ts : ici, directement au faux service, avec la clé d'un appareil et ses fonctions.
const link = { url: "", key: "", features: [] as string[] };
(globalThis as Record<string, unknown>).__vaultLink = link;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./sync" && context.parentURL?.endsWith("/src/main/vault.ts")) {
      const source = [
        "const link = globalThis.__vaultLink;",
        "export const serviceHas = (feature) => link.features.includes(feature);",
        "export const fetchService = (path, init = {}) => fetch(`${link.url}/orion/v1${path}`, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${link.key}` } });",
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
const { addressInput, addressOf, addressReady, addressSavedText, EMPTY_ADDRESS, loginSavedText, secretBlock, secureOrigin } = await import("../src/shared/vault.ts");
const { KEYS, vaultNotes } = await import("../src/main/vaultText.ts");
const { addAddress, addressesAvailable, listAddresses, removeAddress, replaceAddress } = await import("../src/main/vault.ts");
const { friendlyError } = await import("../src/shared/errors.ts");

describe("les erreurs du coffre", () => {
  it("passent telles quelles dans les formulaires : rien ne ressemble à une erreur technique ni à une conversation trop longue", () => {
    // Les mots du service (apps/sync/src/vault.ts) et de l'app, que ipcError fait passer par friendlyError.
    for (const message of [
      "Ce site n'est pas sécurisé (pas de cadenas dans ton navigateur) : Orion n'y range pas ton adresse.",
      "Ce site n'est pas sécurisé (pas de cadenas dans ton navigateur) : Orion n'y range pas de mot de passe.",
      "Une ligne de ton adresse a trop de caractères.",
      "Écris le numéro et la rue.",
      "Écris le code postal.",
      "Cette adresse de site n'est pas valide.",
      "Cette adresse n'est plus dans ton coffre.",
      "Ton serveur ne sait pas encore garder tes adresses.",
      "Remplis le site, la rue, le code postal, la ville et le pays.",
      "Ton coffre n'a pas pu faire ce changement. Réessaie, ou vérifie l'adresse du site.",
    ]) {
      assert.equal(friendlyError(message), message);
    }
  });
});

describe("le bloc orion-secret", () => {
  it("une connexion : l'origine exacte, le nom du site, l'identifiant s'il est donné", () => {
    assert.deepEqual(secretBlock('{"kind": "login", "origin": "https://cfspart.impots.gouv.fr/LoginMDP?op=c", "label": "Impôts", "username": "1234567890123"}'), {
      kind: "login",
      origin: "https://cfspart.impots.gouv.fr",
      label: "Impôts",
      username: "1234567890123",
    });
  });

  it("une adresse : le site où la remplir ; sans nom, le site sans www", () => {
    assert.deepEqual(secretBlock('{"kind": "address", "origin": "https://www.fnac.com/checkout"}'), { kind: "address", origin: "https://www.fnac.com", label: "fnac.com" });
  });

  it("un site en http, ou qui n'en est pas un : pas d'origine, la carte n'aura pas de formulaire", () => {
    assert.equal((secretBlock('{"kind": "address", "origin": "http://www.fnac.com"}') as { origin: string | null }).origin, null);
    assert.equal((secretBlock('{"kind": "login", "origin": "javascript:alert(1)"}') as { origin: string | null }).origin, null);
    assert.equal(secureOrigin("https://localhost"), null);
    assert.equal(secureOrigin("https://moi:secret@edf.fr"), null);
    assert.equal(secureOrigin(" https://particulier.edf.fr/fr/login "), "https://particulier.edf.fr");
  });

  it("une clé d'accès ou une carte : reconnues, pour dire que le coffre ne les garde pas", () => {
    assert.deepEqual(secretBlock('{"kind": "api_key", "name": "SEMRUSH_API_KEY", "service": "Semrush", "help": "Profil, puis API"}'), { kind: "key", service: "Semrush" });
    assert.deepEqual(secretBlock('{"kind": "token", "label": "GitHub"}'), { kind: "key", service: "GitHub" });
    assert.deepEqual(secretBlock('{"kind": "payment", "origin": "https://www.sncf-connect.com"}'), { kind: "payment", origin: "https://www.sncf-connect.com", label: "sncf-connect.com" });
    assert.deepEqual(secretBlock('{"kind": "wifi"}'), { kind: "other", label: "" });
  });

  it("encore en cours d'écriture : null ; autre chose qu'un objet : rien de reconnu", () => {
    assert.equal(secretBlock('{"kind": "addr'), null);
    assert.deepEqual(secretBlock("[1, 2]"), { kind: "other", label: "" });
  });
});

describe("ce que l'app dit à l'agent", () => {
  it("une connexion rangée : le site, jamais le mot de passe", () => {
    assert.equal(loginSavedText({ id: "vault_1", label: "Impôts", origin: "https://cfspart.impots.gouv.fr", username: "123", addedAt: 0 }), "Saved in your vault: the sign-in for Impôts (cfspart.impots.gouv.fr). You can continue.");
  });

  it("une adresse rangée : son nom et son site, jamais son contenu", () => {
    assert.equal(addressSavedText({ id: "vault_2", label: "Maison", origin: "https://www.fnac.com", addedAt: 0 }), "Saved in your vault: the address “Maison” for www.fnac.com. You can continue.");
  });
});

describe("l'adresse qui part au serveur", () => {
  const filled = { label: "  Maison ", line1: "12  rue des Lilas", line2: " ", postalCode: "69003", city: "Lyon", country: "France" };

  it("prête quand la rue, le code postal, la ville et le pays sont remplis ; le pays est déjà « France »", () => {
    assert.equal(EMPTY_ADDRESS.country, "");
    assert.equal(addressReady(EMPTY_ADDRESS), false);
    assert.equal(addressReady(filled), true);
    assert.equal(addressReady({ ...filled, city: " " }), false);
  });

  it("sans espaces en trop, et sans les champs facultatifs vides", () => {
    assert.deepEqual(addressOf(" fnac.com ", filled), { origin: "fnac.com", label: "Maison", line1: "12 rue des Lilas", postalCode: "69003", city: "Lyon", country: "France" });
    assert.deepEqual(addressOf("fnac.com", { ...filled, label: "", line2: "Bât. B" }), { origin: "fnac.com", line1: "12 rue des Lilas", line2: "Bât. B", postalCode: "69003", city: "Lyon", country: "France" });
  });

  it("reçue de l'interface : seulement les champs attendus, en texte", () => {
    const input = addressInput({ origin: "https://www.fnac.com", label: "Maison", line1: "12 rue des Lilas", postalCode: "69003", city: "Lyon", country: "France", phone: "0612345678", extra: { a: 1 } });
    assert.deepEqual(input, { origin: "https://www.fnac.com", label: "Maison", line1: "12 rue des Lilas", postalCode: "69003", city: "Lyon", country: "France" });
    assert.throws(() => addressInput({ origin: "fnac.com", line1: "12 rue des Lilas", city: "Lyon", country: "France" }), /Fill in the site, street, postal code, city and country\./);
    assert.throws(() => addressInput({ origin: "fnac.com", line1: 12, postalCode: "69003", city: "Lyon", country: "France" }), /A line of your address has too many characters\./);
    assert.throws(() => addressInput({ origin: "fnac.com", line1: "x".repeat(201), postalCode: "69003", city: "Lyon", country: "France" }), /A line of your address has too many characters\./);
    assert.throws(() => addressInput(null), /Fill in the site, street, postal code, city and country\./);
  });
});

describe("la consigne de l'agent", () => {
  const all = (notes: string[]) => notes.join("\n");

  it("sans coffre : rien", () => {
    assert.deepEqual(vaultNotes({ vault: false, addresses: false, serverBrowser: true }), []);
  });

  it("avec le navigateur du Mac : seulement les clés d'accès, jamais demandées", () => {
    assert.deepEqual(vaultNotes({ vault: true, addresses: true, serverBrowser: false }), [KEYS]);
  });

  it("un serveur d'avant les adresses : les connexions, sans adresse", () => {
    const notes = all(vaultNotes({ vault: true, addresses: false, serverBrowser: true }));
    assert.match(notes, /"kind": "login"/);
    assert.doesNotMatch(notes, /"kind": "address"/);
    assert.match(notes, /access key/);
  });

  it("avec les adresses : remplir celle du site avec fill, sinon la carte ; le nom et le téléphone ne sont pas dans le coffre", () => {
    const notes = all(vaultNotes({ vault: true, addresses: true, serverBrowser: true }));
    assert.match(notes, /"kind": "address", "origin": "the exact address of the page, in https:\/\/"/);
    assert.match(notes, /fill it in with the fill action, without asking them/);
    assert.match(notes, /neither the person's name nor their phone/);
  });

  it("une clé d'accès : ni dans la conversation, ni par une carte", () => {
    assert.match(KEYS, /never ask them for it in the conversation and don't write an “orion-secret” block for it/);
    for (const notes of [vaultNotes({ vault: true, addresses: true, serverBrowser: true }), vaultNotes({ vault: true, addresses: false, serverBrowser: false })]) {
      assert.doesNotMatch(all(notes), /api_key/);
    }
  });
});

describe("les adresses, contre le faux service", () => {
  let sync: FakeSync;
  const MAISON = { origin: "https://www.fnac.com", label: "Maison", line1: "12 rue des Lilas", postalCode: "69003", city: "Lyon", country: "France" };

  before(async () => {
    sync = await startFakeSync(null);
    sync.features.push("vault", "vault-addresses");
    link.url = sync.url;
    link.key = sync.addDevice("Mac de Camille", "mac").key;
  });
  after(() => sync.close());
  beforeEach(() => {
    link.features = ["vault", "vault-addresses"];
    sync.vaultAddresses.length = 0;
  });

  it("ranger, lister, modifier, retirer : jamais le contenu dans une réponse", async () => {
    assert.equal(addressesAvailable(), true);
    const added = await addAddress(MAISON);
    assert.deepEqual(Object.keys(added).sort(), ["addedAt", "id", "label", "origin"]);
    assert.equal(sync.vaultAddresses[0]!.fields.line1, "12 rue des Lilas");
    const listed = await listAddresses();
    assert.deepEqual(listed.map((a) => [a.label, a.origin]), [["Maison", "https://www.fnac.com"]]);
    assert.ok(!JSON.stringify(listed).includes("Lilas"));
    const changed = await replaceAddress(added.id, { ...MAISON, line1: "5 avenue Foch" });
    assert.notEqual(changed.id, added.id);
    assert.deepEqual(sync.vaultAddresses.map((a) => a.fields.line1), ["5 avenue Foch"]);
    await removeAddress(changed.id);
    assert.deepEqual(await listAddresses(), []);
    await assert.rejects(removeAddress(changed.id), /Cette adresse n'est plus dans ton coffre/);
  });

  it("un site en http : refusé avec le mot du service", async () => {
    await assert.rejects(addAddress({ ...MAISON, origin: "http://www.fnac.com" }), /Orion n'y range pas ton adresse/);
  });

  it("un serveur d'avant les adresses : rien à lister, rien envoyé", async () => {
    link.features = ["vault"];
    assert.equal(addressesAvailable(), false);
    assert.deepEqual(await listAddresses(), []);
    await assert.rejects(addAddress(MAISON), /Your server can't keep your addresses yet\./);
    assert.equal(sync.vaultAddresses.length, 0);
  });
});
