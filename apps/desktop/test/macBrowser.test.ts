/**
 * Le pilote du navigateur du Mac (src/main/macBrowser.ts) : ses gardes (adresses, champs secrets) et l'instantané tiré
 * de l'arbre d'accessibilité. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { linkOnSite, privateAddress, refusedUrl, renderSnapshot, secretField } from "../src/main/macBrowser.ts";

describe("les adresses que l'agent ne peut pas ouvrir", () => {
  it("reconnaît les adresses de la machine et de la maison", () => {
    for (const ip of ["127.0.0.1", "10.0.0.4", "172.16.3.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:192.168.1.1"]) {
      assert.ok(privateAddress(ip), ip);
    }
    for (const ip of ["93.184.215.14", "172.32.0.1", "8.8.8.8", "2606:4700::6810:84e5"]) assert.ok(!privateAddress(ip), ip);
  });

  it("refuse ce qui n'est pas http ou https, et le réseau de la maison, même derrière un nom", async () => {
    const dns = async (host: string) => (host === "box.example" ? ["192.168.1.254"] : ["93.184.215.14"]);
    for (const url of ["file:///etc/hosts", "chrome://settings", "dia://settings", "javascript:alert(1)", "data:text/html,x", "http://localhost:3000", "http://imprimante.local", "http://192.168.1.1", "http://[::1]/", "http://box.example/admin", "pas une adresse"]) {
      assert.ok(await refusedUrl(url, dns), url);
    }
    for (const url of ["https://www.leboncoin.fr/messages", "http://example.com"]) assert.equal(await refusedUrl(url, dns), null, url);
  });
});

describe("un lien de connexion reçu par mail (ticket #41)", () => {
  it("le Mac ne l'ouvre qu'en https, sans identifiants, sur le domaine du site", () => {
    assert.ok(linkOnSite("https://www.lumen-demo.fr/auth/magic?token=abc", "lumen-demo.fr"));
    assert.ok(linkOnSite("https://lumen-demo.fr/login", "lumen-demo.fr"));
    assert.ok(!linkOnSite("http://www.lumen-demo.fr/auth/magic?token=abc", "lumen-demo.fr"));
    assert.ok(!linkOnSite("https://lumen-demo.fr.evil.com/login", "lumen-demo.fr"));
    assert.ok(!linkOnSite("https://notlumen-demo.fr/login", "lumen-demo.fr"));
    assert.ok(!linkOnSite("https://user:pass@lumen-demo.fr/login", "lumen-demo.fr"));
    assert.ok(!linkOnSite("pas une adresse", "lumen-demo.fr"));
  });
});

describe("les champs où l'utilisateur tape lui-même", () => {
  it("mots de passe, codes reçus, cartes", () => {
    assert.ok(secretField({ type: "password" }));
    assert.ok(secretField({ type: "PASSWORD" }));
    assert.ok(secretField({ type: "text", autocomplete: "one-time-code" }));
    assert.ok(secretField({ autocomplete: "section-pay cc-number" }));
    assert.ok(secretField({ autocomplete: "current-password" }));
    assert.ok(!secretField({ type: "email", autocomplete: "email" }));
    assert.ok(!secretField({ type: "search" }));
  });
});

describe("l'instantané", () => {
  const nodes = [
    { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Messages" }, childIds: ["2", "3", "4", "6", "8"] },
    { nodeId: "2", role: { value: "heading" }, name: { value: "Mes messages" }, properties: [{ name: "level", value: { value: 1 } }], childIds: ["9"], parentId: "1" },
    { nodeId: "3", role: { value: "link" }, name: { value: 'Le "vélo" de Paul' }, backendDOMNodeId: 31, childIds: ["10"], parentId: "1" },
    { nodeId: "4", role: { value: "generic" }, childIds: ["5"], parentId: "1" },
    { nodeId: "5", role: { value: "textbox" }, name: { value: "Répondre" }, value: { value: "Bonjour" }, backendDOMNodeId: 52, parentId: "4" },
    { nodeId: "6", role: { value: "button" }, name: { value: "Envoyer" }, backendDOMNodeId: 61, properties: [{ name: "disabled", value: { value: true } }], parentId: "1" },
    { nodeId: "8", role: { value: "StaticText" }, name: { value: "Dernière connexion   hier" }, parentId: "1" },
    { nodeId: "9", role: { value: "StaticText" }, name: { value: "Mes messages" }, parentId: "2" },
    { nodeId: "10", role: { value: "StaticText" }, name: { value: 'Le "vélo" de Paul' }, parentId: "3" },
  ];

  it("compact : les éléments utiles et les titres, avec leurs références", () => {
    const { text, refs } = renderSnapshot(nodes, false);
    assert.equal(text, ['- heading "Mes messages" [level=1]', `- link "Le 'vélo' de Paul" [ref=e1]`, '- textbox "Répondre" [ref=e2] [value="Bonjour"]', '- button "Envoyer" [ref=e3] [disabled]'].join("\n"));
    assert.deepEqual([...refs], [["e1", 31], ["e2", 52], ["e3", 61]]);
  });

  it("en entier : le texte aussi, sans répéter celui d'un lien", () => {
    const { text } = renderSnapshot(nodes, true);
    assert.match(text, /- text "Dernière connexion hier"/);
    assert.equal(text.match(/vélo/g)?.length, 1);
  });

  it("un champ où le Mac a tapé un code de connexion : sa valeur n'est jamais montrée à l'agent", () => {
    const { text } = renderSnapshot(nodes, false, new Set([52]));
    assert.match(text, /- textbox "Répondre" \[ref=e2\] \[value="••••••"\]/);
    assert.doesNotMatch(text, /Bonjour/);
  });

  it("une page vide", () => {
    assert.equal(renderSnapshot([{ nodeId: "1", role: { value: "RootWebArea" } }], false).text, "(empty page)");
  });
});
