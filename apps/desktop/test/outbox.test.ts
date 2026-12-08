/**
 * La boîte d'envoi (ticket #15, src/shared/outbox.ts et src/main/outbox.ts) : quelle erreur fait attendre un message,
 * combien de temps il part seul, dans quel ordre, une seule fois, et ce qui reste après un redémarrage de l'app. Le
 * réseau et les envois sont simulés. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { registerHooks } from "node:module";
import type { ChatMessage, Conversation } from "../src/shared/types.ts";
import type { OutboxEntry } from "../src/shared/outbox.ts";
import type { Leaving, Outcome, OutboxDeps } from "../src/main/outbox.ts";

// Le code importe ses voisins sans extension (Vite s'en charge) : ici, on ajoute « .ts ».
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
const { expired, heads, retryDelay, sendFailure, UNSURE_WAIT_MS, WAIT_MS } = await import("../src/shared/outbox.ts");
const { cancelSend, flushOutbox, hold, resendHeld, savedUploads, startOutbox, stopOutbox, waitingIn } = await import("../src/main/outbox.ts");

describe("une erreur d'envoi qui vient du réseau", () => {
  it("rien n'est parti : pas de réseau, serveur injoignable, serveur pas prêt", () => {
    const fetchFailed = (code: string, message = "") => new TypeError("fetch failed", { cause: { code, message } });
    for (const code of ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"]) assert.equal(sendFailure(fetchFailed(code)), "unsent", code);
    // iOS (src/fetch.ts) : le plugin natif dit « Pas de connexion Internet. » sans code.
    assert.equal(sendFailure(fetchFailed("", "Pas de connexion Internet.")), "unsent");
    // Un portail captif (Wi-Fi de gare) qui se met en travers.
    assert.equal(sendFailure(fetchFailed("ERR_TLS_CERT_ALTNAME_INVALID")), "unsent");
    // Orion Sync devant Hermes qui redémarre : 503 hermes_unavailable.
    assert.equal(sendFailure(Object.assign(new Error("Ton agent ne répond pas pour le moment."), { status: 503 })), "unsent");
  });

  it("la demande a pu arriver : délai dépassé, connexion coupée en route, passerelle", () => {
    assert.equal(sendFailure(new TypeError("fetch failed", { cause: { code: "ECONNRESET" } })), "unknown");
    assert.equal(sendFailure(new TypeError("terminated", { cause: { code: "UND_ERR_SOCKET" } })), "unknown");
    assert.equal(sendFailure(new TypeError("fetch failed", { cause: { code: "", message: "La connexion au serveur a été coupée." } })), "unknown");
    assert.equal(sendFailure(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })), "unknown");
    assert.equal(sendFailure(Object.assign(new Error("Le serveur a répondu 504."), { status: 504 })), "unknown");
  });

  it("le serveur a répondu, ou ce n'est pas le réseau : la réponse le dit, comme avant", () => {
    assert.equal(sendFailure(Object.assign(new Error("Clé refusée par le serveur."), { status: 401 })), null);
    assert.equal(sendFailure(Object.assign(new Error("Orion a déjà trop de tâches en cours."), { status: 429 })), null);
    assert.equal(sendFailure(Object.assign(new Error("Le serveur a répondu 500."), { status: 500 })), null);
    assert.equal(sendFailure(new TypeError("Cannot read properties of undefined")), null);
    assert.equal(sendFailure(new Error("Connecte-toi d'abord à ton compte Orion.")), null);
    assert.equal(sendFailure(undefined), null);
  });

  it("un vrai serveur fermé : le fetch de Node dit ECONNREFUSED", async () => {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    await new Promise((r) => server.close(r));
    const error = await fetch(`http://127.0.0.1:${port}/`).catch((e: unknown) => e);
    assert.equal(sendFailure(error), "unsent");
  });
});

const entry = (patch: Partial<OutboxEntry>): OutboxEntry => ({ id: "m", conversationId: "c", createdAt: 0, since: 0, failure: "unsent", ...patch });

describe("combien de temps, dans quel ordre", () => {
  it("12 h pour partir seul ; 30 min si la demande a pu arriver chez Hermes ; 12 h pour un groupe, qui vérifie d'abord", () => {
    assert.equal(expired(entry({ since: 0 }), WAIT_MS - 1), false);
    assert.equal(expired(entry({ since: 0 }), WAIT_MS + 1), true);
    assert.equal(expired(entry({ failure: "unknown" }), UNSURE_WAIT_MS + 1), true);
    assert.equal(expired(entry({ failure: "unknown", group: true }), UNSURE_WAIT_MS + 1), false);
  });

  it("le plus ancien de chaque conversation d'abord ; un message « Pas envoyé » ne bloque pas ceux écrits après", () => {
    const list = [entry({ id: "b2", conversationId: "b", createdAt: 5 }), entry({ id: "a2", conversationId: "a", createdAt: 3 }), entry({ id: "a1", conversationId: "a", createdAt: 1 }), entry({ id: "b1", conversationId: "b", createdAt: 2, failed: true })];
    assert.deepEqual(
      heads(list).map((e) => e.id),
      ["a1", "b2"],
    );
  });

  it("un message parti avec un autre ne part jamais seul", () => {
    const list = [entry({ id: "m1", createdAt: 1, together: ["m2"] }), entry({ id: "m2", createdAt: 2 }), entry({ id: "m3", createdAt: 3 })];
    assert.deepEqual(
      heads(list).map((e) => e.id),
      ["m1"],
    );
    assert.deepEqual(
      heads(list.slice(1)).map((e) => e.id),
      ["m2"],
      "sans celui avec qui il partait (annulé), il part seul",
    );
  });

  it("essais : 2 s, puis le double, jusqu'à 1 min", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(retryDelay), [2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
  });
});

// ---------------------------------------------------------------- La boîte d'envoi elle-même

const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
afterEach(() => stopOutbox());

let n = 0;
const user = (text: string): ChatMessage => ({ id: `u${++n}-${Math.random().toString(36).slice(2, 8)}`, role: "user", text, createdAt: ++n });

/** Une conversation, un faux réseau, et ce que la boîte d'envoi fait voir et envoie. */
function setup(options: { dir?: string; conversations?: Conversation[]; now?: () => number } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "orion-outbox-"));
  if (!options.dir) dirs.push(dir);
  const conversations = options.conversations ?? [{ id: "c1", kind: "direct", title: "Léa", agentIds: ["lea"], sessionId: "s", createdAt: 0, updatedAt: 0, messages: [] } as Conversation];
  const world = {
    dir,
    conversations,
    online: false,
    /** Ce que le serveur a reçu, dans l'ordre. */
    sent: [] as string[][],
    removed: [] as string[],
    published: [] as string[],
    /** Ce que rend le prochain envoi. */
    next: "sent" as Outcome,
    /** Juste avant l'envoi : la synchro peut dire que le service a déjà reçu le message. */
    beforeSend: (_conversation: Conversation) => {},
  };
  const deps: OutboxDeps = {
    dir,
    conversation: (id) => conversations.find((c) => c.id === id),
    conversations: () => conversations,
    publish: (_c, m) => void world.published.push(`${m.id}:${m.outbox ?? "-"}`),
    remove: (c, m) => {
      c.messages.splice(c.messages.indexOf(m), 1);
      world.removed.push(m.id);
    },
    reachable: async (c) => {
      if (world.online) world.beforeSend(c);
      return world.online;
    },
    send: async (_c: Conversation, leaving: Leaving[]) => {
      world.sent.push(leaving.map((l) => l.message.text));
      for (const { message } of leaving) delete message.outbox;
      return world.next;
    },
    ...(options.now ? { now: options.now } : {}),
  };
  startOutbox(deps);
  return world;
}

const payload = { images: [], documents: ["[Texte du PDF]"] };

describe("la boîte d'envoi", () => {
  it("sans réseau, le message attend, sa réponse s'efface ; au retour du réseau, il part une fois", async () => {
    const world = setup();
    const [conversation] = world.conversations;
    const m = user("Réserve une table pour samedi");
    const reply: ChatMessage = { id: "r1", role: "assistant", text: "", createdAt: m.createdAt + 1, status: "running" };
    conversation.messages.push(m, reply);
    hold(conversation, m, { failure: "unsent", reply, payload });
    assert.equal(m.outbox, "waiting");
    assert.deepEqual(world.removed, ["r1"]);
    assert.equal(waitingIn(conversation.id), true);

    await flushOutbox();
    assert.deepEqual(world.sent, [], "toujours pas de réseau : rien ne part");
    assert.equal(m.outbox, "waiting");

    world.online = true;
    await flushOutbox();
    await flushOutbox();
    assert.deepEqual(world.sent, [["Réserve une table pour samedi"]], "parti une fois");
    assert.equal(waitingIn(conversation.id), false);
  });

  it("plusieurs messages partent dans l'ordre d'écriture ; un renvoi raté arrête la file", async () => {
    const world = setup();
    const [conversation] = world.conversations;
    const first = user("un");
    const second = user("deux");
    conversation.messages.push(first, second);
    hold(conversation, second, { failure: "unsent", payload });
    hold(conversation, first, { failure: "unsent", payload });
    world.online = true;
    world.next = "held";
    await flushOutbox();
    assert.deepEqual(world.sent, [["un"]], "le second n'est pas passé devant");
    world.next = "sent";
    first.outbox = "waiting"; // remis en attente par le renvoi raté
    await flushOutbox();
    assert.deepEqual(world.sent, [["un"], ["un"], ["deux"]]);
  });

  it("les messages d'une même demande repartent ensemble", async () => {
    const world = setup();
    const [conversation] = world.conversations;
    const [a, b] = [user("Cherche un resto"), user("plutôt italien")];
    conversation.messages.push(a, b);
    hold(conversation, a, { failure: "unknown", together: [b], payload });
    hold(conversation, b, { failure: "unknown", payload });
    world.online = true;
    await flushOutbox();
    assert.deepEqual(world.sent, [["Cherche un resto", "plutôt italien"]]);
  });

  it("un groupe : si la synchro dit que le service a déjà reçu le message, rien ne repart", async () => {
    const world = setup();
    const [conversation] = world.conversations;
    const m = user("@Léa @Paul on fait quoi samedi ?");
    conversation.messages.push(m);
    hold(conversation, m, { failure: "unknown", group: true, payload });
    // Le service avait accepté le tour (la réponse s'était perdue) : la synchro rapporte sa version du message.
    world.beforeSend = (c) => delete c.messages.find((x) => x.id === m.id)!.outbox;
    world.online = true;
    await flushOutbox();
    assert.deepEqual(world.sent, []);
    assert.equal(waitingIn(conversation.id), false);
  });

  it("Annuler : le message disparaît et ne part pas", async () => {
    const world = setup();
    const [conversation] = world.conversations;
    const m = user("Envoie la facture à Paul");
    conversation.messages.push(m);
    hold(conversation, m, { failure: "unsent", payload });
    cancelSend(conversation.id, m.id);
    assert.deepEqual(world.removed, [m.id]);
    world.online = true;
    await flushOutbox();
    assert.deepEqual(world.sent, []);
  });

  it("ce qui attend survit à un redémarrage de l'app, pièces jointes comprises ; puis tout s'efface", async () => {
    const world = setup();
    const [conversation] = world.conversations;
    const m: ChatMessage = { ...user("Voici le devis"), attachments: [{ id: "a1", name: "devis.pdf", mime: "application/pdf", size: 4 }] };
    conversation.messages.push(m);
    const bytes = new Uint8Array([37, 80, 68, 70]);
    hold(conversation, m, {
      failure: "unsent",
      payload,
      texts: { a1: "Devis : 1 200 €" },
      uploads: [{ attachment: m.attachments![0], upload: { name: "devis.pdf", mime: "application/pdf", size: 4, data: bytes }, read: async () => bytes }],
    });
    await new Promise((r) => setTimeout(r, 20));
    const file = join(world.dir, `outbox-${m.id}.json`);
    assert.ok(existsSync(file), "gardé dans userData, sous son identifiant");
    assert.ok(existsSync(join(world.dir, "outbox.json")));

    // L'app redémarre : la conversation (relue de conversations.json) a toujours le message en attente.
    stopOutbox();
    let leaving: Leaving[] = [];
    const again = setup({ dir: world.dir, conversations: world.conversations });
    again.online = true;
    const send = async (_c: Conversation, l: Leaving[]) => ((leaving = l), "sent" as const);
    stopOutbox();
    startOutbox({ ...depsOf(again), send });
    await flushOutbox();
    assert.equal(leaving.length, 1);
    assert.deepEqual(leaving[0].held?.payload, payload);
    assert.equal(leaving[0].held?.texts?.a1, "Devis : 1 200 €");
    const { uploads, attachments } = savedUploads(m, leaving[0].held);
    assert.deepEqual([...(uploads[0].data ?? [])], [...bytes]);
    assert.equal(attachments[0].id, "a1");
    assert.equal(existsSync(file), false, "effacé une fois parti");
    assert.deepEqual(JSON.parse(readFileSync(join(world.dir, "outbox.json"), "utf8")), []);
  });

  it("trop vieux : « Pas envoyé », plus rien ne part seul ; « Réessayer » le remet en route", async () => {
    let t = 1_000_000;
    const world = setup({ now: () => t });
    const [conversation] = world.conversations;
    const [a, b] = [user("un"), user("deux")];
    conversation.messages.push(a, b);
    hold(conversation, a, { failure: "unsent", payload });
    hold(conversation, b, { failure: "unsent", payload });
    t += WAIT_MS + 1;
    world.online = true;
    await flushOutbox();
    assert.deepEqual(world.sent, []);
    assert.equal(a.outbox, "failed");
    assert.equal(b.outbox, "failed", "le suivant attend aussi : rien ne passe devant");
    assert.equal(waitingIn(conversation.id), false, "un nouveau message part normalement");
    resendHeld(conversation.id);
    await flushOutbox();
    assert.deepEqual(world.sent, [["un"], ["deux"]]);
  });

  it("un message marqué en attente sans rien dans la liste (fichier perdu) : « Pas envoyé », à renvoyer à la main", async () => {
    const m: ChatMessage = { ...user("perdu"), outbox: "waiting" };
    const conversations = [{ id: "c9", kind: "direct", title: "x", agentIds: [], sessionId: "s", createdAt: 0, updatedAt: 0, messages: [m] } as Conversation];
    const world = setup({ conversations });
    assert.equal(m.outbox, "failed");
    world.online = true;
    await flushOutbox();
    assert.deepEqual(world.sent, [], "il ne part pas seul");
    resendHeld("c9");
    await flushOutbox();
    assert.deepEqual(world.sent, [["perdu"]], "« Réessayer » : il part, sans ce qui n'a pas été gardé");
  });
});

/** Les dépendances d'un monde simulé (pour redémarrer avec un autre `send`). */
function depsOf(world: ReturnType<typeof setup>): OutboxDeps {
  return {
    dir: world.dir,
    conversation: (id) => world.conversations.find((c) => c.id === id),
    conversations: () => world.conversations,
    publish: () => {},
    remove: () => {},
    reachable: async () => world.online,
    send: async () => "sent",
  };
}
