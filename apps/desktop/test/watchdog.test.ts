/**
 * Le chien de garde du flux de la synchro (src/main/watchdog.ts) et la lecture du flux (src/main/sse.ts) : un flux qui
 * se tait plus de 40 s est tenu pour mort, les commentaires « : keepalive » comptent comme un signe, et la reconnexion
 * attend de plus en plus longtemps (0,5 s à 10 s). Sans attendre pour de vrai : l'horloge est simulée. Lancer avec
 * `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readSse } from "../src/main/sse.ts";
import { Backoff, Silence, SILENCE_MS, TICK_MS } from "../src/main/watchdog.ts";

/** Une horloge qu'on avance à la main. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

/** Le chien de garde passe toutes les 5 s pendant `ms`, et rend ce qu'il a vu à chaque passage. */
function run(silence: Silence, time: ReturnType<typeof clock>, ms: number): string[] {
  const looks: string[] = [];
  for (let passed = 0; passed < ms; passed += TICK_MS) {
    time.advance(TICK_MS);
    looks.push(silence.look());
  }
  return looks;
}

describe("le chien de garde de la synchro", () => {
  it("un flux qui parle (une trame ou « : keepalive » toutes les 15 s) n'est jamais tenu pour mort", () => {
    const time = clock();
    const silence = new Silence(time.now);
    for (let i = 0; i < 20; i++) {
      assert.ok(run(silence, time, 15_000).every((look) => look === "ok"));
      silence.beat();
    }
    assert.equal(silence.lost(), false);
  });

  it("plus de 40 s sans rien : le flux est mort, la connexion est perdue", () => {
    const time = clock();
    const silence = new Silence(time.now);
    silence.beat();
    const looks = run(silence, time, 45_000);
    assert.deepEqual(looks.slice(0, 8), Array(8).fill("ok"), "rien avant 40 s");
    assert.equal(looks.at(-1), "silent");
    assert.equal(silence.lost(), true);
    // Un signe, et tout repart.
    silence.beat();
    assert.equal(silence.lost(), false);
    assert.equal(silence.look(), "ok");
  });

  it("une nouvelle connexion a droit à ses 40 s, mais la connexion reste perdue tant que rien n'arrive", () => {
    const time = clock();
    const silence = new Silence(time.now);
    silence.beat();
    run(silence, time, 45_000);
    silence.arm(); // reconnexion tout de suite
    assert.equal(silence.look() === "silent", false, "pas tenue pour morte dès son ouverture");
    assert.equal(silence.lost(), true, "la bande « Connexion perdue » reste");
    assert.equal(run(silence, time, 45_000).at(-1), "silent", "toujours rien : on recommence");
  });

  it("au réveil (veille, app suspendue), on se reconnecte sans afficher de connexion perdue", () => {
    const time = clock();
    const silence = new Silence(time.now);
    silence.beat();
    time.advance(10 * 60_000); // le Mac a dormi dix minutes : le chien de garde n'est pas passé
    assert.equal(silence.look(), "woke");
    assert.equal(silence.lost(), false);
    assert.equal(silence.quiet(), 0);
    // Puis rien ne vient : 40 s plus tard, la connexion est perdue.
    assert.equal(run(silence, time, SILENCE_MS + TICK_MS).at(-1), "silent");
  });

  it("avant le moindre signe, l'attente part du lancement", () => {
    const time = clock();
    const silence = new Silence(time.now);
    assert.equal(silence.heard, 0);
    run(silence, time, 35_000);
    assert.equal(silence.lost(), false);
    run(silence, time, 10_000);
    assert.equal(silence.lost(), true);
  });
});

describe("le délai avant de se reconnecter", () => {
  it("0,5 s, puis il double jusqu'à 10 s, et repart de 0,5 s au premier signe", () => {
    const backoff = new Backoff();
    assert.deepEqual(
      Array.from({ length: 8 }, () => backoff.next()),
      [500, 1000, 2000, 4000, 8000, 10_000, 10_000, 10_000],
    );
    backoff.reset();
    assert.equal(backoff.next(), 500);
  });
});

describe("la lecture du flux", () => {
  const stream = (text: string) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });

  it("les commentaires ne font pas de trame, mais sont signalés", async () => {
    const comments: string[] = [];
    const events = [];
    for await (const event of readSse(stream(': keepalive\n\ndata: {"rev":3}\n\n: keepalive\n\n'), (c) => comments.push(c))) events.push(event);
    assert.deepEqual(events, [{ event: "message", data: '{"rev":3}' }]);
    assert.deepEqual(comments, ["keepalive", "keepalive"]);
  });

  it("sans `onComment`, rien ne change", async () => {
    const events = [];
    for await (const event of readSse(stream(": keepalive\n\nevent: ping\ndata: x\n\n"))) events.push(event);
    assert.deepEqual(events, [{ event: "ping", data: "x" }]);
  });
});
