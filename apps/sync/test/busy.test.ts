/**
 * Tous les moteurs saturés dans un groupe mené par le service (`src/busy.ts`, ticket 21) : la réponse en échec dit
 * quand le tour repart, il repart tout seul dans la même bulle et la même session, de plus en plus espacé, jusqu'à
 * abandonner ; un nouveau message ou « Annuler » l'arrêtent, et un redémarrage du service ne le perd pas. Le faux
 * Hermes sature à la demande (`busy`). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { engineBusy, failedAgain } from "../src/busy.ts";
import { OVERLOADED } from "./fake-hermes.ts";
import { bench, group, KEY, messages, turn, userMessage, waitMessages, type Bench } from "./bench.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const answers = (list: any[]) => list.filter((m) => m.role === "assistant");
const runsIn = (b: Bench, c: ReturnType<typeof group>) => b.hermes.runs.filter((r) => r.session.startsWith(c.sessionId));

describe("ce qui compte comme une saturation", () => {
  it("le texte de Hermes quand toute sa chaîne est saturée, un 429, « overloaded »", () => {
    assert.equal(engineBusy(OVERLOADED), true);
    assert.equal(engineBusy("Rate limit reached for requests"), true);
    assert.equal(engineBusy("Error code: 529 - overloaded_error"), true);
  });

  it("pas la limite de tâches de Hermes, ni une autre panne", () => {
    assert.equal(engineBusy("Orion a déjà trop de tâches en cours (429)."), false);
    assert.equal(engineBusy("Le modèle ne répond pas."), false);
    assert.equal(engineBusy("insufficient balance"), false);
    assert.equal(engineBusy(undefined), false);
  });
});

describe("quand il repart", () => {
  const MIN = 60_000;
  it("2, 5, 10, 20, 30 min, puis toutes les 30 min, comme l'app", () => {
    let busy = failedAgain(undefined, 0);
    assert.deepEqual(busy, { since: 0, attempt: 1, next: 2 * MIN, device: "orion-sync" });
    const waits = [2];
    for (let i = 0; i < 6; i++) {
      const at = busy.next!;
      busy = failedAgain(busy, at);
      waits.push((busy.next! - at) / MIN);
    }
    assert.deepEqual(waits, [2, 5, 10, 20, 30, 30, 30]);
    assert.equal(busy.attempt, 7);
  });

  it("au-delà de 6 h depuis le premier échec, plus d'essai", () => {
    assert.equal(failedAgain({ since: 0, attempt: 9 }, 5.5 * 60 * MIN).end, undefined);
    const last = failedAgain({ since: 0, attempt: 12 }, 5.6 * 60 * MIN);
    assert.equal(last.end, "gaveUp");
    assert.equal(last.next, undefined);
  });
});

describe("un tour de groupe saturé", () => {
  let b: Bench;
  before(async () => (b = await bench({ HERMES_API_KEY: KEY, BUSY_DELAYS_MS: "1200", BUSY_TICK_MS: "150" })));
  after(() => b?.close());

  it("dit quand il repart, puis repart seul dans la même bulle et la même session", async () => {
    const c = group({ mode: "mentions" });
    b.hermes.busy = 1;
    const sent = Date.now();
    await turn(b, c, userMessage("@Marc un train pour Lyon ?"), ["marc"]);
    let list = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.status === "error"));
    const failed = answers(list)[0];
    assert.equal(engineBusy(failed.error), true);
    assert.equal(failed.busy.attempt, 1);
    assert.equal(failed.busy.device, "orion-sync");
    assert.ok(failed.busy.next >= sent + 1200 && failed.busy.next <= Date.now() + 1200, "le prochain essai, 1,2 s après l'échec");

    list = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.status === "done"));
    assert.equal(answers(list).length, 1, "une seule bulle");
    const done = answers(list)[0];
    assert.equal(done.id, failed.id);
    assert.equal(done.busy, undefined, "l'attente est finie");
    assert.match(done.text, /un train pour Lyon/);
    const runs = runsIn(b, c);
    assert.equal(runs.length, 2);
    assert.equal(new Set(runs.map((r) => r.session)).size, 1, "la même session, pas une seconde");
  });

  it("sature encore : un essai de plus, puis il aboutit", async () => {
    const c = group({ mode: "mentions" });
    b.hermes.busy = 2;
    await turn(b, c, userMessage("@Marc et pour Marseille ?"), ["marc"]);
    const second = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.busy?.attempt === 2), 10_000);
    assert.equal(answers(second)[0].status, "error");
    const list = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.status === "done"), 10_000);
    assert.equal(answers(list).length, 1);
    assert.equal(runsIn(b, c).length, 3);
  });

  it("un nouveau message arrête l'attente : la réponse saturée ne repart pas", async () => {
    const c = group({ mode: "mentions" });
    b.hermes.busy = 1;
    await turn(b, c, userMessage("@Marc premier"), ["marc"]);
    const list = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.busy?.next));
    const failed = answers(list)[0];
    await turn(b, c, userMessage("@Marc second"), ["marc"]);
    const after = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.status === "done"));
    assert.equal(after.find((m) => m.id === failed.id).busy.end, "cancelled");
    await sleep(1800);
    const now = await messages(b, c.id);
    assert.equal(now.find((m) => m.id === failed.id).status, "error", "pas de nouvel essai");
    assert.equal(answers(now).length, 2);
  });

  it("« Annuler » dans une app : la réponse garde son erreur, sans nouvel essai", async () => {
    const c = group({ mode: "mentions" });
    b.hermes.busy = 1;
    await turn(b, c, userMessage("@Marc un hôtel ?"), ["marc"]);
    const list = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.busy?.next));
    const { device: _device, ...failed } = answers(list)[0];
    const { next: _next, ...busy } = failed.busy;
    const { status } = await b.call("/changes", { device: "mac", changes: [{ kind: "message", id: failed.id, parent: c.id, data: { ...failed, busy: { ...busy, end: "cancelled" } }, at: Date.now() }] });
    assert.equal(status, 200);
    await sleep(2000);
    const now = answers(await messages(b, c.id));
    assert.equal(now.length, 1);
    assert.equal(now[0].status, "error");
    assert.equal(runsIn(b, c).length, 1, "pas de nouvel essai");
  });

  it("un redémarrage du service pendant l'attente, puis pendant l'essai : le tour repart quand même", async () => {
    const c = group({ mode: "mentions" });
    b.hermes.busy = 1;
    await turn(b, c, userMessage("@Marc patience, un musée ?"), ["marc"]);
    await waitMessages(b, c.id, (l) => answers(l).some((m) => m.busy?.next));
    await b.stop();
    await b.start({ HERMES_API_KEY: KEY, BUSY_DELAYS_MS: "1200", BUSY_TICK_MS: "150" });
    // L'essai part (4 s de travail, « patience ») : on coupe le service net pendant ce temps.
    await waitMessages(b, c.id, (l) => answers(l).some((m) => m.status === "running"), 10_000);
    await b.stop("SIGKILL");
    await b.start({ HERMES_API_KEY: KEY, BUSY_DELAYS_MS: "1200", BUSY_TICK_MS: "150" });
    const list = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.status === "done"), 20_000);
    assert.equal(answers(list).length, 1);
    assert.equal(answers(list)[0].busy, undefined);
    assert.match(answers(list)[0].text, /un musée/);
  });

  it("une autre erreur n'est pas une saturation : rien ne repart", async () => {
    const c = group({ mode: "mentions" });
    await turn(b, c, userMessage("@Marc supprime les fichiers"), ["marc"]);
    // Stop pendant la demande de feu vert : la réponse est arrêtée, sans attente.
    await waitMessages(b, c.id, (l) => answers(l).some((m) => m.approvals?.length));
    await b.call("/groups/stop", { conversationId: c.id });
    const list = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.status === "stopped"));
    assert.equal(answers(list)[0].busy, undefined);
  });
});

describe("saturé trop longtemps", () => {
  let b: Bench;
  before(async () => (b = await bench({ HERMES_API_KEY: KEY, BUSY_DELAYS_MS: "500", BUSY_GIVE_UP_MS: "1800", BUSY_TICK_MS: "100" })));
  after(() => b?.close());

  it("après quelques essais, la réponse le dit et ne repart plus", async () => {
    const c = group({ mode: "mentions" });
    b.hermes.busy = 20;
    await turn(b, c, userMessage("@Marc encore ?"), ["marc"]);
    const list = await waitMessages(b, c.id, (l) => answers(l).some((m) => m.busy?.end === "gaveUp"), 15_000);
    const reply = answers(list)[0];
    assert.equal(reply.status, "error");
    assert.ok(reply.busy.attempt >= 2, `${reply.busy.attempt} essais`);
    assert.equal(reply.busy.next, undefined);
    const tries = runsIn(b, c).length;
    await sleep(1200);
    assert.equal(runsIn(b, c).length, tries, "plus d'essai");
    b.hermes.busy = 0;
  });
});
