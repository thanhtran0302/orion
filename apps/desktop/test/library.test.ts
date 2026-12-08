/**
 * La bibliothèque d'un agent ou d'un groupe (`src/shared/library.ts`, ticket 48) : ce qu'on tire des messages, et la
 * bibliothèque qu'on en fait. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { itemsOf, libraryOf, pinIdOf, pinsToSend, type LibraryPin, type LibraryTools } from "../src/shared/library.ts";
import { isShareable, splitPaths } from "../src/shared/paths.ts";
import { parseView, stableHash, type View } from "../src/shared/views.ts";
import type { ChatMessage, Conversation, UserDocument } from "../src/shared/types.ts";
import { startFakeSync, type FakeSync } from "./fakes.ts";

const tools: LibraryTools = { splitPaths, isShareable, parseView, stableHash };
const fence = (language: string, body: unknown) => `\`\`\`${language}\n${typeof body === "string" ? body : JSON.stringify(body)}\n\`\`\``;

let n = 0;
const reply = (text: string, agentId: string | null = "lea", at = ++n * 1000, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `m${n}`, role: "assistant", ...(agentId ? { agentId } : {}), text, createdAt: at, status: "done", ...extra });
const user = (text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `u${++n}`, role: "user", text, createdAt: n * 1000, ...extra });
const conversation = (id: string, messages: ChatMessage[], extra: Partial<Conversation> = {}): Conversation => ({ id, kind: "direct", title: id, agentIds: ["lea"], sessionId: `s-${id}`, createdAt: 0, updatedAt: 0, messages, ...extra });
const doc = (id: string, name: string, source?: UserDocument["source"]): UserDocument => ({ id, name, mime: "application/pdf", size: 1, addedAt: 500, updatedAt: 500, path: `/srv/docs/${id}/${name}`, textChars: 0, ...(source ? { source } : {}) });

describe("la bibliothèque : ce qu'un message donne", () => {
  it("un fichier donné en carte, puis écrit dans une réponse suivante : un seul élément, compté deux fois, à la dernière réponse", () => {
    const first = reply(`Voilà ton attestation :\n${fence("orion-file", { path: "/srv/orion-travail/attestation-caf.pdf", name: "Attestation CAF octobre.pdf" })}`);
    const second = reply("Je l'ai remise ici : /srv/orion-travail/attestation-caf.pdf, si tu la cherches.");
    const items = libraryOf({ agentId: "lea" }, [conversation("Dossier CAF", [first, second])], [], [], tools);
    assert.equal(items.length, 1);
    const [file] = items;
    assert.equal(file.kind, "file");
    assert.equal(file.count, 2);
    assert.equal(file.messageId, second.id, "la dernière apparition");
    assert.equal(file.title, "Attestation CAF octobre.pdf", "le nom donné par l'agent l'emporte sur celui du chemin");
    assert.equal(file.path, "/srv/orion-travail/attestation-caf.pdf");
    assert.equal(file.conversationTitle, "Dossier CAF");
  });

  it("un chemin qui n'est pas un document est ignoré, un lien vers un fichier devient un fichier", () => {
    assert.deepEqual(itemsOf("c", reply("Le script est dans /srv/orion-travail/run.sh et le journal dans `/var/log/hermes.log`."), tools), []);
    const sheet = itemsOf("c", reply("Le tableur : [Frais de garde](/srv/orion-travail/frais-garde-2026.xlsx), et `/srv/orion-travail/recap.pdf`."), tools);
    assert.deepEqual(sheet.map((i) => [i.kind, i.title]).sort(), [
      ["file", "frais-garde-2026.xlsx"],
      ["file", "recap.pdf"],
    ]);
  });

  it("rien dans un bloc de code ordinaire, ni dans un passage de code, ni de lien qui ne soit pas http(s)", () => {
    const text = [
      "Lance ceci :",
      fence("bash", "curl https://exemple.fr/script.sh -o /srv/orion-travail/note.pdf"),
      "Et pas `https://exemple.fr/cache` non plus.",
      "[Clique](javascript:alert(1)) ou [là](data:text/html,coucou), [mail](mailto:a@b.fr).",
    ].join("\n");
    assert.deepEqual(itemsOf("c", reply(text), tools), []);
  });

  it("les liens : leur texte, une adresse nue par son site, sans la ponctuation qui la suit, une seule fois par message", () => {
    const text = "Le [Simulateur de la prime d'activité](https://www.caf.fr/simulateur#etape2) est là. Voir aussi https://www.impots.gouv.fr/accueil. Et encore (https://www.caf.fr/simulateur?utm_source=x).";
    const items = itemsOf("c", reply(text), tools);
    assert.deepEqual(
      items.map((i) => [i.kind, i.title, i.site]),
      [
        ["link", "Simulateur de la prime d'activité", "caf.fr"],
        ["link", "impots.gouv.fr", "impots.gouv.fr"],
      ],
    );
    assert.equal(items[1].url, "https://www.impots.gouv.fr/accueil");
  });

  it("les liens des fiches et les sources d'une recherche sont pris", () => {
    const cards = fence("orion-cards", { cards: [{ title: "Harmonie Mutuelle", url: "https://www.harmonie-mutuelle.fr/offre" }, { title: "Sans lien" }, { title: "Pas sûr", url: "http://exemple.fr" }] });
    const research = fence("orion-research", { key: "mutuelle", title: "Mutuelles", summary: "…", sources: [{ url: "https://www.ameli.fr/assure/remboursements", title: "Ameli : les remboursements" }] });
    const items = itemsOf("c", reply(`${cards}\n${research}`), tools);
    assert.deepEqual(
      items.map((i) => [i.kind, i.title, i.site]),
      [
        ["link", "Harmonie Mutuelle", "harmonie-mutuelle.fr"],
        ["link", "Ameli : les remboursements", "ameli.fr"],
      ],
    );
  });

  it("les blocs de fichiers et d'images, les images du texte, le profil de l'agent", () => {
    const files = fence("orion-files", { key: "papiers", title: "Papiers", files: [{ name: "RIB", document: "0123456789abcdef" }, { path: "/srv/orion-travail/formulaire.pdf", name: "Formulaire mutuelle.pdf" }, { name: "Notice", url: "https://www.caf.fr/notice.pdf" }] });
    const images = fence("orion-images", { key: "logos", title: "Logos", images: [{ src: "https://img.exemple.fr/logo.png", alt: "Logo de la CAF", page: "https://www.caf.fr" }, { src: "http://img.exemple.fr/pas-sur.png" }, { path: "/srv/orion-travail/plan.png" }] });
    const items = itemsOf("c", reply(`${files}\n${images}\n![Carte](https://img.exemple.fr/carte.jpg)`, "lea", ++n * 1000, { profile: "lea" }), tools);
    assert.deepEqual(
      items.map((i) => [i.kind, i.title]),
      [
        ["document", ""],
        ["file", "Formulaire mutuelle.pdf"],
        ["link", "Notice"],
        ["image", "Logo de la CAF"],
        ["image", "plan.png"],
        ["image", "Carte"],
      ],
    );
    assert.equal(items[3].site, "caf.fr");
    assert.ok(items.every((i) => i.profile === "lea" && i.by === "lea"));
  });

  it("une pièce jointe gardée dans les documents donne un document ; une réponse en cours ne donne rien", () => {
    const message = user("Mon RIB", { attachments: [{ id: "a1", name: "RIB.pdf", mime: "application/pdf", size: 10, documentId: "0123456789abcdef" }, { id: "a2", name: "photo.jpg", mime: "image/jpeg", size: 10 }] });
    assert.deepEqual(itemsOf("c", message, tools).map((i) => [i.kind, i.documentId, i.title, i.by]), [["document", "0123456789abcdef", "RIB.pdf", undefined]]);
    assert.deepEqual(itemsOf("c", reply("https://www.caf.fr", "lea", ++n * 1000, { status: "running" }), tools), []);
  });

  it("la même clé d'un appel à l'autre, et d'un message à l'autre", () => {
    const a = itemsOf("c1", reply("https://www.caf.fr/simulateur"), tools)[0];
    const b = itemsOf("c2", reply("Le [simulateur](http://caf.fr/simulateur/#haut)"), tools)[0];
    assert.equal(a.key, b.key);
    assert.equal(a.key, itemsOf("c1", reply("https://www.caf.fr/simulateur"), tools)[0].key);
    assert.equal(pinIdOf({ agentId: "lea" }, a.key, stableHash), pinIdOf({ agentId: "lea" }, a.key, stableHash));
    assert.notEqual(pinIdOf({ agentId: "lea" }, a.key, stableHash), pinIdOf({ groupId: "g1" }, a.key, stableHash));
  });
});

describe("la bibliothèque d'un agent, d'un groupe", () => {
  const docs = [doc("0123456789abcdef", "RIB.pdf"), doc("fedcba9876543210", "Avis d'imposition 2026.pdf", { conversationId: "impots", messageId: "u-avis" })];

  it("un agent : ses réponses partout (groupes compris), les documents de ses conversations directes, le plus récent d'abord", () => {
    const direct = conversation("mutuelle", [user("Voici mon RIB", { attachments: [{ id: "a", name: "RIB.pdf", mime: "application/pdf", size: 1, documentId: "0123456789abcdef" }] }), reply("Merci, c'est noté : https://www.ameli.fr")]);
    const impots = conversation("impots", [reply("Regarde https://www.impots.gouv.fr")]);
    const group = conversation("famille", [user("Un lien ?"), reply("https://www.caf.fr", "lea"), reply("https://www.leboncoin.fr", "marc"), reply("Encore https://www.ameli.fr", "lea")], { kind: "group", agentIds: ["lea", "marc"] });
    const items = libraryOf({ agentId: "lea" }, [direct, impots, group], [], docs, tools);
    assert.deepEqual(
      items.map((i) => [i.kind, i.title, i.count]),
      [
        ["link", "ameli.fr", 2],
        ["link", "caf.fr", 1],
        ["link", "impots.gouv.fr", 1],
        ["document", "RIB.pdf", 1],
        ["document", "Avis d'imposition 2026.pdf", 1],
      ],
    );
    assert.equal(items[0].conversationId, "famille", "sa dernière apparition");
    assert.ok(!items.some((i) => i.site === "leboncoin.fr"), "pas ce qu'a donné Marc");
  });

  it("un document supprimé n'y est plus", () => {
    const direct = conversation("mutuelle", [user("RIB", { attachments: [{ id: "a", name: "RIB.pdf", mime: "application/pdf", size: 1, documentId: "0123456789abcdef" }] })]);
    assert.equal(libraryOf({ agentId: "lea" }, [direct], [], [], tools).length, 0);
  });

  it("Orion a aussi les conversations libres, où l'assistant répond sans agent", () => {
    const free = conversation("libre", [reply("Voilà : https://www.service-public.fr", null)], { agentIds: [] });
    assert.deepEqual(libraryOf({ agentId: "orion" }, [free], [], [], tools).map((i) => [i.site, i.by]), [["service-public.fr", "orion"]]);
    assert.deepEqual(libraryOf({ agentId: "lea" }, [free], [], [], tools), []);
  });

  it("un groupe : toute sa conversation, chaque élément avec qui l'a donné ; tes documents sans auteur", () => {
    const group = conversation("famille", [user("Le RIB", { attachments: [{ id: "a", name: "RIB.pdf", mime: "application/pdf", size: 1, documentId: "0123456789abcdef" }] }), reply("https://www.caf.fr", "lea"), reply("https://www.leboncoin.fr", "marc")], { kind: "group", agentIds: ["lea", "marc"] });
    const other = conversation("ailleurs", [reply("https://www.ameli.fr", "lea")]);
    const items = libraryOf({ groupId: "famille" }, [group, other], [], docs, tools);
    assert.deepEqual(
      items.map((i) => [i.title, i.by]),
      [
        ["leboncoin.fr", "marc"],
        ["caf.fr", "lea"],
        ["RIB.pdf", undefined],
      ],
    );
  });

  it("les vues épinglées de ses conversations, pas les autres", () => {
    const direct = conversation("caf", [reply("La liste est prête.")]);
    const view = (id: string, pinned: boolean, agentId = "lea"): View & { id: string } => ({ id, type: "list", key: id, conversationId: "caf", messageId: "m", lastMessageId: "m-last", agentId, title: "Papiers pour la CAF", spec: {}, createdAt: 1, updatedAt: 99_000, ...(pinned ? { pinned: true } : {}) });
    const items = libraryOf({ agentId: "lea" }, [direct], [view("v_a", true), view("v_b", false), view("v_c", true, "marc")], [], tools);
    assert.deepEqual(items.map((i) => [i.kind, i.viewId, i.viewType, i.messageId]), [["view", "v_a", "list", "m-last"]]);
  });
});

describe("les épingles et le service (src/main/sync.ts)", () => {
  let sync: FakeSync;
  let key: string;
  before(async () => {
    sync = await startFakeSync(null);
    key = sync.addDevice("Mac de Camille", "mac").key;
  });
  after(() => sync.close());

  const pin: { kind: "libraryPin"; id: string; parent: string; data: LibraryPin; at: number } = {
    kind: "libraryPin",
    id: pinIdOf({ agentId: "lea" }, "abc", stableHash),
    parent: "lea",
    data: { owner: { agentId: "lea" }, key: "abc", kind: "file", title: "Attestation CAF.pdf", pinnedAt: 1000 },
    at: 1000,
  };
  const features = async () => ((await (await fetch(`${sync.url}/orion/v1/health`)).json()) as { features: string[] }).features;
  /** Un envoi comme celui de sync.ts : une conversation, et les épingles que le service peut prendre. */
  const push = async () => {
    const changes = [{ kind: "conversation", id: "c1", data: { kind: "direct", agentIds: ["lea"], sessionId: "s" }, at: 1000 }, ...pinsToSend([pin], await features())];
    return fetch(`${sync.url}/orion/v1/changes`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ device: "mac", changes }) });
  };

  it("sans `library`, aucune épingle ne part, et l'envoi passe (une sorte inconnue ferait refuser tout le lot)", async () => {
    assert.ok(!(await features()).includes("library"));
    assert.equal((await push()).status, 200);
    assert.deepEqual(sync.received.map((c) => c.kind), ["conversation"]);
    const refused = await fetch(`${sync.url}/orion/v1/changes`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ device: "mac", changes: [pin] }) });
    assert.equal(refused.status, 400);
  });

  it("avec `library`, les épingles partent avec le reste", async () => {
    sync.features.push("library");
    sync.received.length = 0;
    assert.equal((await push()).status, 200);
    assert.deepEqual(sync.received.map((c) => [c.kind, c.id, c.parent]), [["conversation", "c1", undefined], ["libraryPin", pin.id, "lea"]]);
  });
});
