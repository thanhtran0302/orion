/**
 * Le suivi d'une réponse reprise (src/main/runs.ts, avec un faux Electron) : une réponse que la synchro a déjà close
 * (le service en a écrit la fin pendant la veille du Mac ou de l'iPhone) n'est pas remise en échec quand Hermes, au
 * réveil, ne connaît plus le run ; une réponse toujours en cours, elle, finit bien en échec. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it, mock } from "node:test";
import type { ChatMessage, Conversation } from "../src/shared/types.ts";
import type { HermesClient, HermesEvent, HermesRun } from "../src/main/hermes.ts";

// Le code importe ses voisins sans extension (Vite s'en charge) : ici, on ajoute « .ts ». Electron : juste son dossier.
const userData = mkdtempSync(join(tmpdir(), "orion-runs-"));
after(() => rmSync(userData, { recursive: true, force: true }));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") {
      const source = `export const app = { getPath: () => ${JSON.stringify(userData)} }; export const safeStorage = {};`;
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
const { resumeRun } = await import("../src/main/runs.ts");
const { FORGOTTEN } = await import("../src/main/follow.ts");

/** Hermes ne connaît plus le run (404 à chaque lecture), et son flux est coupé. `onPoll` : ce qui arrive à chaque lecture. */
function forgetful(onPoll: (poll: number) => void): HermesClient {
  let polls = 0;
  return {
    async *events(): AsyncGenerator<HermesEvent> {
      throw new Error("flux coupé");
    },
    async getRun(): Promise<HermesRun> {
      onPoll(++polls);
      throw Object.assign(new Error("Le serveur a répondu 404."), { status: 404 });
    },
  } as unknown as HermesClient;
}

const running = (): ChatMessage => ({ id: "r1", role: "assistant", agentId: "orion", text: "Je cherche…", createdAt: 1, status: "running", runId: "run-1", tools: [], approvals: [] });
const conversation = (reply: ChatMessage): Conversation => ({ id: "c1", kind: "direct", title: "Box", agentIds: ["orion"], sessionId: "orion-c1", createdAt: 0, updatedAt: 0, messages: [reply] });

/** Le suivi relit l'état toutes les 2,5 s : on fait passer le temps jusqu'à ce qu'il s'arrête. */
async function settle(task: Promise<void>): Promise<void> {
  let done = false;
  void task.finally(() => (done = true));
  for (let i = 0; i < 20 && !done; i++) {
    await new Promise((r) => setImmediate(r));
    mock.timers.tick(2500);
  }
  await task;
}

describe("une réponse reprise que Hermes ne connaît plus", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());

  it("finie entre-temps par le service (la synchro l'a close) : elle reste finie", async () => {
    const reply = running();
    const c = conversation(reply);
    // À la première lecture, la synchro applique la fin écrite par le service pendant la veille.
    const client = forgetful((poll) => poll === 1 && Object.assign(reply, { status: "done", text: "Voici les trois offres." }));
    await settle(resumeRun(() => client, c, reply, () => {}));
    assert.equal(reply.status, "done");
    assert.equal(reply.text, "Voici les trois offres.");
    assert.equal(reply.error, undefined);
  });

  it("toujours en cours : elle finit en échec, avec la phrase de Hermes qui a perdu le run", async () => {
    const reply = running();
    await settle(resumeRun(() => forgetful(() => {}), conversation(reply), reply, () => {}));
    assert.equal(reply.status, "error");
    assert.equal(reply.error, FORGOTTEN);
    // Ce qu'elle avait écrit avant reste lisible.
    assert.equal(reply.text, "Je cherche…");
  });
});
