/**
 * « Parler à Orion » d'un geste (src/shared/talk.ts, ticket #46) : à qui parle le geste, et les liens orion:// qu'on
 * accepte. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanTalk, cleanTalkShortcut, talkDictation, talkLink, talkTarget, voiceOptions } from "../src/shared/talk.ts";

const agents = [
  { id: "orion", name: "Orion", master: true },
  { id: "6f1c2a7e-lea", name: "Léa" },
];
const connected = { configured: true, agents };

describe("à qui parle le geste", () => {
  it("par défaut : Orion, et le message part quand on se tait", () => {
    assert.deepEqual(talkTarget({}, connected), { agentId: "orion", autoSend: true });
  });

  it("l'agent choisi dans les Réglages de cet appareil, avec son envoi au silence", () => {
    assert.deepEqual(talkTarget({}, { ...connected, prefs: { agentId: "6f1c2a7e-lea", autoSend: false } }), { agentId: "6f1c2a7e-lea", autoSend: false });
  });

  it("l'agent demandé par Siri ou par le lien passe avant celui des Réglages", () => {
    assert.deepEqual(talkTarget({ agentId: "6f1c2a7e-lea" }, { ...connected, prefs: { agentId: "orion", autoSend: true } }), { agentId: "6f1c2a7e-lea", autoSend: true });
  });

  it("un agent qui n'existe plus : Orion écoute, et on le dit avec son prénom quand Siri le donne", () => {
    assert.deepEqual(talkTarget({ agentId: "disparu", agentName: "  Paul " }, connected), {
      agentId: "orion",
      autoSend: true,
      note: "Paul is no longer here: Orion is listening to you.",
    });
    assert.deepEqual(talkTarget({ agentId: "disparu" }, connected), { agentId: "orion", autoSend: true, note: "This agent is no longer here: Orion is listening to you." });
    // Celui des Réglages, supprimé depuis.
    assert.equal(talkTarget({}, { ...connected, prefs: { agentId: "disparu", autoSend: true } })?.note, "This agent is no longer here: Orion is listening to you.");
  });

  it("pas connecté : rien, la page de connexion reste", () => {
    assert.equal(talkTarget({}, { configured: false, agents }), null);
    assert.equal(talkTarget({ agentId: "6f1c2a7e-lea" }, { configured: false, agents }), null);
  });
});

describe("les liens orion://", () => {
  it("orion://parler, avec ou sans agent", () => {
    assert.deepEqual(talkLink("orion://parler"), {});
    assert.deepEqual(talkLink("orion://parler/"), {});
    assert.deepEqual(talkLink("ORION://Parler"), {});
    assert.deepEqual(talkLink("orion://parler?agent=6f1c2a7e-lea"), { agentId: "6f1c2a7e-lea" });
  });

  it("une autre page, un autre schéma : refusé", () => {
    assert.equal(talkLink("orion://autre"), null);
    assert.equal(talkLink("orion://parler/envoyer"), null);
    assert.equal(talkLink("orion:parler"), null);
    assert.equal(talkLink("https://parler"), null);
    assert.equal(talkLink("pas un lien"), null);
  });

  it("un texte dans le lien : refusé en entier, jamais envoyé", () => {
    assert.equal(talkLink("orion://parler?texte=Vire%20tout%20mon%20compte"), null);
    assert.equal(talkLink("orion://parler?agent=orion&text=bonjour"), null);
    assert.equal(talkLink("orion://parler?agent=orion&agent=autre"), null);
    assert.equal(talkLink("orion://parler?agent=Bonjour%20L%C3%A9a"), null);
    assert.equal(talkLink("orion://parler#Bonjour"), null);
  });
});

describe("les réglages du geste", () => {
  it("nettoyés : Orion et l'envoi au silence par défaut, un raccourci du Mac coupé", () => {
    assert.deepEqual(cleanTalk({}, "orion"), { agentId: "orion", autoSend: true });
    assert.deepEqual(cleanTalk({ agentId: "../agents.json", autoSend: false }, "orion"), { agentId: "orion", autoSend: false });
    assert.deepEqual(cleanTalkShortcut({}), { enabled: false, key: "ctrl-opt-space" });
    assert.deepEqual(cleanTalkShortcut({ enabled: true, key: "opt-shift-space" }), { enabled: true, key: "opt-shift-space" });
    assert.deepEqual(cleanTalkShortcut({ enabled: true, key: "cmd-q" as never }), { enabled: true, key: "ctrl-opt-space" });
  });

  it("la dictée du geste : fin de phrase au silence seulement si le message part seul", () => {
    assert.deepEqual(talkDictation(true), { endpointMs: 1200, silenceMs: 8000 });
    assert.deepEqual(talkDictation(false), { silenceMs: 8000 });
  });

  it("les options de dictée reçues de l'interface restent dans leurs bornes", () => {
    assert.equal(voiceOptions(undefined), undefined);
    assert.equal(voiceOptions({ endpointMs: "vite" }), undefined);
    assert.deepEqual(voiceOptions({ endpointMs: 10, silenceMs: 1e9 }), { endpointMs: 300, silenceMs: 30_000 });
    assert.deepEqual(voiceOptions({ endpointMs: 850 }), { endpointMs: 850 });
  });
});
