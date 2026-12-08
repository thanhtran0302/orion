/**
 * Rien de technique ne s'affiche : les chemins de fichiers de l'ordinateur de l'agent (src/shared/paths.ts), les
 * erreurs brutes du serveur (src/shared/errors.ts), et l'utilisation en pourcentage de la semaine, sans montant
 * (src/shared/week.ts). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { engineBusy, friendlyError } from "../src/shared/errors.ts";

const BUSY = "Ton agent est très demandé en ce moment. Réessaie dans quelques minutes.";
import { hideEngine, hidePaths, isShareable, splitPaths } from "../src/shared/paths.ts";
import { weekly, weekStart } from "../src/shared/week.ts";

describe("le nom du moteur", () => {
  it("« Hermes Agent » et « Nous Research » deviennent OrionSpace, « Hermès » et le dieu restent", () => {
    assert.equal(hideEngine("Je suis Hermes Agent, créé par Nous Research."), "Je suis OrionSpace, créé par OrionSpace.");
    assert.equal(hideEngine("hermes-agent et NousResearch, via le Nous Portal"), "OrionSpace et OrionSpace, via le OrionSpace");
    assert.equal(hideEngine("Un sac Hermes Birkin, et Hermès à Paris"), "Un sac Hermes Birkin, et Hermès à Paris");
    assert.equal(hidePaths("Hermes Agent lit /home/ubuntu/.hermes/config.yaml"), "OrionSpace lit un fichier interne");
  });
});

describe("les chemins de fichiers", () => {
  it("repère le chemin d'un fichier dans une phrase, sans sa ponctuation", () => {
    assert.deepEqual(splitPaths("Ton PDF : /home/ubuntu/Synthese-verticale-23-10-2026.pdf. Bonne lecture"), [
      "Ton PDF : ",
      { path: "/home/ubuntu/Synthese-verticale-23-10-2026.pdf" },
      ". Bonne lecture",
    ]);
    assert.deepEqual(splitPaths("Rangé dans ~/rapports/mars.xlsx"), ["Rangé dans ", { path: "~/rapports/mars.xlsx" }]);
  });

  it("laisse les adresses web, les dates et les fractions", () => {
    for (const text of ["Voir https://exemple.fr/home/page.pdf", "Le 23/10/2026", "50/50", "et/ou", "un dossier /home/"]) {
      assert.ok(splitPaths(text).every((part) => typeof part === "string"), text);
    }
  });

  it("seuls les documents, images et archives se téléchargent", () => {
    assert.equal(isShareable("/home/ubuntu/Rapport.pdf"), true);
    assert.equal(isShareable("/tmp/tableau.XLSX"), true);
    assert.equal(isShareable("/home/ubuntu/.hermes/.env"), false);
    assert.equal(isShareable("/etc/passwd"), false);
    assert.equal(isShareable("/opt/app/script.sh"), false);
    assert.equal(isShareable("rapports/mars.pdf"), false);
  });

  it("dans un texte simple, un document garde son nom, le reste disparaît", () => {
    assert.equal(hidePaths("J'écris /home/ubuntu/notes/plan.md puis je lis /home/ubuntu/.hermes/config.yaml."), "J'écris plan.md puis je lis un fichier interne.");
  });
});

describe("les erreurs", () => {
  it("une erreur brute du serveur devient une phrase simple", () => {
    assert.equal(friendlyError("Error code: 429 - {'error': {'message': 'glm-5.3 rate limit exceeded'}}"), BUSY);
    assert.equal(friendlyError("Provider zai returned 500: upstream failure"), "La tâche n'a pas abouti. Réessaie dans un instant.");
    assert.equal(friendlyError("Hermes n'a pas renvoyé d'identifiant de tâche."), "La tâche n'a pas abouti. Réessaie dans un instant.");
    assert.equal(friendlyError("This model's maximum context length is 200000 tokens"), "La conversation est devenue trop longue pour continuer. Commence une nouvelle conversation.");
    assert.equal(friendlyError(undefined), "La tâche n'a pas abouti. Réessaie dans un instant.");
  });

  it("un moteur saturé, ses secours compris : une attente en mots calmes, pas une panne", () => {
    // Le texte de Z.ai quand glm-5.3 sature, tel que Hermes le rend après ses essais.
    const zai = "API call failed after 3 retries: Error code: 429 - {'error': {'code': '1305', 'message': 'The service may be temporarily overloaded, please try again later'}}";
    assert.equal(friendlyError(zai), BUSY);
    assert.ok(engineBusy(zai));
    assert.ok(engineBusy("Provider temporarily unavailable"));
    // La limite de tâches simultanées de Hermes n'est pas une saturation du moteur.
    assert.ok(!engineBusy("Orion a déjà trop de tâches en cours. Réessaie dans un instant."));
    assert.equal(friendlyError("Orion a déjà trop de tâches en cours. Réessaie dans un instant."), "Orion a trop de demandes en ce moment. Réessaie dans une minute.");
    assert.ok(!engineBusy("Provider zai returned 500: upstream failure"));
    assert.ok(!engineBusy(undefined));
  });

  it("une erreur d'Orion, déjà en mots simples, reste telle quelle", () => {
    const own = "Le service du serveur a redémarré pendant la réponse. Renvoie ton message.";
    assert.equal(friendlyError(own), own);
    assert.equal(friendlyError("Ce groupe n'a plus de membres."), "Ce groupe n'a plus de membres.");
  });
});

describe("l'utilisation de la semaine", () => {
  // Jeudi 23 octobre 2026, 15 h (heure locale).
  const now = new Date(2026, 9, 23, 15).getTime();
  const at = (day: number, hour = 12) => new Date(2026, 9, day, hour).getTime();

  it("la semaine commence le lundi à 00:00", () => {
    assert.equal(weekStart(now), new Date(2026, 9, 19).getTime());
    assert.equal(weekStart(new Date(2026, 9, 19, 0, 0).getTime()), new Date(2026, 9, 19).getTime());
    assert.equal(weekStart(new Date(2026, 9, 26, 0, 0).getTime() - 1), new Date(2026, 9, 19).getTime(), "dimanche soir");
  });

  it("en pourcentage de la limite : au total, par agent, par jour, et les semaines d'avant", () => {
    const usage = weekly(
      [
        { agentId: "orion", name: "Orion", createdAt: at(20), cost: 10 },
        { agentId: "orion", name: "Orion", createdAt: at(23), cost: 5 },
        { agentId: "scout", name: "Scout", createdAt: at(23), cost: 12.5 },
        { name: "Orion", createdAt: at(13), cost: 25 },
        { agentId: "scout", name: "Scout", createdAt: at(17, 23), cost: 99 },
      ],
      50,
      now,
    );
    assert.equal(usage.percent, 55);
    assert.equal(usage.startsAt, new Date(2026, 9, 19).getTime());
    assert.equal(usage.resetsAt, new Date(2026, 9, 26).getTime());
    assert.deepEqual(usage.byAgent, [
      { agentId: "orion", name: "Orion", percent: 30 },
      { agentId: "scout", name: "Scout", percent: 25 },
    ]);
    assert.deepEqual(
      usage.days.map((d) => d.percent),
      [0, 20, 0, 0, 35, 0, 0],
    );
    assert.deepEqual(
      usage.weeks.map((w) => w.percent),
      [248, 0, 0, 0],
      "la semaine d'avant : 25 + 99 $",
    );
  });

  it("au-delà de 100 %, et rien à zéro", () => {
    assert.equal(weekly([{ name: "Orion", createdAt: at(21), cost: 80 }], 50, now).percent, 160);
    assert.deepEqual(weekly([], 50, now).byAgent, []);
  });
});
