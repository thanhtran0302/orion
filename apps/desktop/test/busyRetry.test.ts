/**
 * Moteurs saturés (ticket 21, src/shared/busy.ts et src/main/busyRetry.ts) : quand le message repart, sur quel
 * appareil, une seule fois par essai, ce qui arrête l'attente, et ce qui reste après un redémarrage de l'app. Le serveur
 * et « Réessayer » sont simulés. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { registerHooks } from "node:module";
import type { ChatMessage, Conversation } from "../src/shared/types.ts";
import type { BusyDeps } from "../src/main/busyRetry.ts";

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
const { BUSY_GIVE_UP_MS, busyLine, failedAgain, nextTry, tryLabel, waitingBusy } = await import("../src/shared/busy.ts");
const { cancelBusy, noteStarted, noticeBusy, startBusyRetries, stopBusyRetries } = await import("../src/main/busyRetry.ts");

const { OVERLOADED } = await import("./fakeHermes.ts");
const MIN = 60_000;

describe("quand le message repart", () => {
  it("2, 5, 10, 20, 30 min, puis toutes les 30 min", () => {
    let busy = failedAgain(undefined, "mac", 0);
    assert.deepEqual(busy, { since: 0, attempt: 1, next: 2 * MIN, device: "mac" });
    const waits = [2];
    for (let i = 0; i < 6; i++) {
      const at = busy.next!;
      busy = failedAgain(busy, "mac", at);
      waits.push((busy.next! - at) / MIN);
    }
    assert.deepEqual(waits, [2, 5, 10, 20, 30, 30, 30]);
    assert.equal(busy.attempt, 7);
    assert.equal(busy.since, 0, "le premier échec reste la référence");
  });

  it("au-delà de 6 h depuis le premier échec, plus d'essai : la fin", () => {
    assert.equal(nextTry(10, 0, 5 * 60 * MIN), 5.5 * 60 * MIN);
    assert.equal(nextTry(12, 0, BUSY_GIVE_UP_MS - 10 * MIN), null);
    assert.deepEqual(failedAgain({ since: 0, attempt: 12 }, "mac", BUSY_GIVE_UP_MS - 10 * MIN), { since: 0, attempt: 13, device: "mac", end: "gaveUp" });
  });

  it("la ligne sous la réponse : l'heure à la française, ou sans heure quand elle est passée", () => {
    const now = new Date(2026, 10, 7, 14, 0).getTime();
    assert.equal(tryLabel(new Date(2026, 10, 7, 14, 5).getTime(), now), "at 2:05 PM");
    assert.equal(tryLabel(new Date(2026, 10, 8, 0, 10).getTime(), now), "tomorrow at 12:10 AM");
    const waiting = { since: now, attempt: 1, next: now + 5 * MIN, device: "mac" };
    assert.equal(busyLine(waiting, now), "Your agent is overloaded. I'll resend your message automatically as soon as it can reply: next try at 2:05 PM.");
    assert.equal(busyLine(waiting, now + 6 * MIN), "Your agent is overloaded. I'll resend your message automatically as soon as it can reply.");
    assert.match(busyLine({ since: 0, attempt: 9, end: "gaveUp" }, now)!, /^Your agent stayed overloaded for hours: your message wasn't sent again\. Try again later\./);
    assert.equal(busyLine({ since: 0, attempt: 1, end: "cancelled" }, now), null);
    assert.equal(busyLine({ since: 0, attempt: 1 }, now), null, "pendant un essai");
    assert.equal(waitingBusy(waiting), true);
  });
});

// ---------------------------------------------------------------- Le relanceur, avec un serveur simulé

const dirs: string[] = [];
afterEach(() => {
  stopBusyRetries();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Setup = { dir?: string; device?: string; reachable?: boolean; led?: boolean };

/** Une conversation directe : le message de l'utilisateur, puis la réponse de l'agent, en cours. */
function setup(conversations: Conversation[], options: Setup = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "orion-busy-"));
  if (!options.dir) dirs.push(dir);
  const published: string[] = [];
  const retried: string[] = [];
  const net = { up: options.reachable ?? true };
  const deps: BusyDeps = {
    dir,
    conversation: (id) => conversations.find((c) => c.id === id),
    conversations: () => conversations,
    publish: (_c, m) => published.push(m.id),
    device: () => options.device ?? "mac",
    ledByService: () => options.led ?? false,
    reachable: async () => net.up,
    // « Réessayer » : la bulle repart de zéro, sous le même identifiant (runs.ts, `restartMessage`).
    retry: async (_c, reply) => {
      retried.push(reply.id);
      const { id, agentId } = reply;
      for (const key of Object.keys(reply)) delete reply[key as keyof ChatMessage];
      Object.assign(reply, { id, agentId, role: "assistant", text: "", createdAt: Date.now(), status: "running" });
    },
    delays: [60, 120],
  };
  startBusyRetries(deps);
  return { dir, published, retried, net };
}

function conversation(kind: "direct" | "group" = "direct"): { conversation: Conversation; reply: ChatMessage } {
  const now = Date.now();
  const user: ChatMessage = { id: `u-${now}-${Math.random()}`, role: "user", text: "Trie mes mails", createdAt: now - 10 };
  const reply: ChatMessage = { id: `r-${now}-${Math.random()}`, role: "assistant", agentId: "lea", text: "", createdAt: now, status: "running" };
  return { conversation: { id: `c-${now}-${Math.random()}`, kind, title: "Mails", agentIds: ["lea"], sessionId: "s", createdAt: now, updatedAt: now, messages: [user, reply] } as Conversation, reply };
}

/** Le run finit : saturé (ou une autre erreur, ou abouti), comme runs.ts puis `onRunEnded`. */
function end(c: Conversation, reply: ChatMessage, status: ChatMessage["status"], error?: string): void {
  reply.status = status;
  if (error) reply.error = error;
  noticeBusy(c, reply);
}

describe("le relanceur de cet appareil", () => {
  it("une réponse partie d'ici et saturée attend, puis repart seule, une fois, dans la même bulle ; aboutie, l'attente finit", async () => {
    const { conversation: c, reply } = conversation();
    const { retried, published } = setup([c]);
    noteStarted(c, reply);
    end(c, reply, "error", OVERLOADED);
    assert.equal(reply.busy?.attempt, 1);
    assert.equal(reply.busy?.device, "mac");
    assert.ok(waitingBusy(reply.busy));
    assert.ok(published.includes(reply.id), "les autres appareils voient la ligne");
    await sleep(150);
    assert.deepEqual(retried, [reply.id]);
    assert.equal(reply.status, "running");
    assert.deepEqual(reply.busy && { attempt: reply.busy.attempt, next: reply.busy.next, device: reply.busy.device }, { attempt: 1, next: undefined, device: "mac" }, "l'essai garde le compte");
    end(c, reply, "done");
    assert.equal(reply.busy, undefined);
    await sleep(150);
    assert.equal(retried.length, 1);
  });

  it("sature encore : un essai de plus, plus tard, avec le même premier échec", async () => {
    const { conversation: c, reply } = conversation();
    const { retried } = setup([c]);
    noteStarted(c, reply);
    end(c, reply, "error", OVERLOADED);
    const since = reply.busy!.since;
    await sleep(120);
    assert.equal(retried.length, 1);
    end(c, reply, "error", OVERLOADED);
    assert.equal(reply.busy?.attempt, 2);
    assert.equal(reply.busy?.since, since);
    assert.ok(reply.busy!.next! - Date.now() > 80, "la deuxième attente est plus longue");
    await sleep(220);
    assert.equal(retried.length, 2);
  });

  it("une autre erreur, ou une réponse menée ailleurs : rien ne repart", async () => {
    const one = conversation();
    const two = conversation();
    const { retried } = setup([one.conversation, two.conversation]);
    noteStarted(one.conversation, one.reply);
    end(one.conversation, one.reply, "error", "Le modèle ne répond pas.");
    assert.equal(one.reply.busy, undefined);
    // Pas partie d'ici (l'iPhone l'a menée) : c'est à lui de la relancer.
    end(two.conversation, two.reply, "error", OVERLOADED);
    assert.equal(two.reply.busy, undefined);
    await sleep(120);
    assert.deepEqual(retried, []);
  });

  it("seul l'appareil noté sur la réponse la relance", async () => {
    const { conversation: c, reply } = conversation();
    reply.status = "error";
    reply.error = OVERLOADED;
    reply.busy = { since: Date.now(), attempt: 1, next: Date.now() + 30, device: "iphone" };
    const { retried } = setup([c], { device: "mac" });
    noticeBusy();
    await sleep(120);
    assert.deepEqual(retried, []);
    assert.equal(reply.busy.end, undefined, "la ligne reste, l'iPhone s'en charge");
  });

  it("un groupe mené par le service : c'est lui qui relance", async () => {
    const { conversation: c, reply } = conversation("group");
    const { retried } = setup([c], { led: true });
    noteStarted(c, reply);
    end(c, reply, "error", OVERLOADED);
    assert.equal(reply.busy, undefined);
    await sleep(100);
    assert.deepEqual(retried, []);
  });

  it("un nouveau message de l'utilisateur passe avant : la réponse saturée ne repart pas", async () => {
    const { conversation: c, reply } = conversation();
    const { retried } = setup([c]);
    noteStarted(c, reply);
    end(c, reply, "error", OVERLOADED);
    c.messages.push({ id: "u2", role: "user", text: "Laisse tomber", createdAt: Date.now() });
    await sleep(150);
    assert.deepEqual(retried, []);
    assert.equal(reply.busy?.end, "cancelled");
  });

  it("« Annuler » : plus d'essai, la réponse redevient une erreur avec « Réessayer »", async () => {
    const { conversation: c, reply } = conversation();
    const { retried } = setup([c]);
    noteStarted(c, reply);
    end(c, reply, "error", OVERLOADED);
    cancelBusy(c.id, reply.id);
    assert.deepEqual(reply.busy && { end: reply.busy.end, next: reply.busy.next }, { end: "cancelled", next: undefined });
    assert.equal(busyLine(reply.busy, Date.now()), null);
    await sleep(150);
    assert.deepEqual(retried, []);
    // Une synchro plus tard ne la reprend pas.
    noticeBusy();
    assert.equal(reply.busy?.end, "cancelled");
  });

  it("Stop pendant l'essai : l'attente s'arrête", async () => {
    const { conversation: c, reply } = conversation();
    const { retried } = setup([c]);
    noteStarted(c, reply);
    end(c, reply, "error", OVERLOADED);
    await sleep(120);
    assert.equal(retried.length, 1);
    end(c, reply, "stopped");
    assert.equal(reply.busy, undefined);
  });

  it("sans réseau à l'heure dite : il attend, sans compter d'essai", async () => {
    const { conversation: c, reply } = conversation();
    const { retried } = setup([c], { reachable: false });
    noteStarted(c, reply);
    end(c, reply, "error", OVERLOADED);
    await sleep(150);
    assert.deepEqual(retried, []);
    assert.equal(reply.busy?.attempt, 1);
    assert.equal(reply.busy?.end, undefined);
  });

  it("après un redémarrage de l'app : une réponse dont le service a écrit la fin est reconnue, et l'attente reprend", async () => {
    const { conversation: c, reply } = conversation();
    const { dir } = setup([c]);
    noteStarted(c, reply);
    stopBusyRetries();
    // L'app était fermée : le service a écrit la fin (watch.ts), la synchro l'apporte.
    reply.status = "error";
    reply.error = OVERLOADED;
    const again = setup([c], { dir });
    noticeBusy();
    assert.equal(reply.busy?.attempt, 1);
    stopBusyRetries();
    // Une autre fois fermée pendant l'attente : au lancement suivant, l'essai part.
    const third = setup([c], { dir });
    await sleep(150);
    assert.deepEqual(third.retried, [reply.id]);
    assert.deepEqual(again.retried, []);
  });

  it("une première saturation vieille de plus de 6 h n'est pas reprise", () => {
    const { conversation: c, reply } = conversation();
    setup([c]);
    noteStarted(c, reply);
    reply.createdAt = Date.now() - BUSY_GIVE_UP_MS - MIN;
    end(c, reply, "error", OVERLOADED);
    assert.equal(reply.busy, undefined);
  });
});
