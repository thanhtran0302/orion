/**
 * Les projets du serveur et l'agent Dev (fonction « projects ») : le bloc ```orion-changes``` d'une réponse, sa copie et
 * sa phrase à l'oral (src/shared/copy.ts, speech.ts), le diff découpé en lignes numérotées et ce que le service renvoie
 * relu (src/shared/projects.ts), la consigne de l'agent Dev (src/main/projectText.ts), et sa création sans clé quand le
 * serveur tient déjà son profil (src/main/profileCheck.ts, contre le faux Orion Sync de fakes.ts). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, before, describe, it } from "node:test";
import { changesCopy, copyMarkdown, plainText } from "../src/shared/copy.ts";
import { spokenText } from "../src/shared/speech.ts";
import { checkEngine, profileNameError } from "../src/main/profileCheck.ts";
import { CODING, CODING_TALK, forCoder } from "../src/main/projectText.ts";
import { listProfiles } from "../src/main/account.ts";
import { startFakeSync, type FakeSync } from "./fakes.ts";

// Le code partagé importe ses voisins sans extension (Vite s'en charge) : ici, on ajoute « .ts ».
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
const { changesBlock, changesTitle, copyWords, deployed, deployOf, deployWords, devAgentInput, diffOf, DEV_PROFILE, filesWords, patchLines, processAllowed, processWords, projectsOf, stepReason, stepsOf } = await import("../src/shared/projects.ts");
const { accessButtons, journalLine } = await import("../src/shared/trust.ts");

const fence = (language: string, body: unknown) => `\`\`\`${language}\n${typeof body === "string" ? body : JSON.stringify(body)}\n\`\`\``;

describe("le bloc orion-changes", () => {
  it("donne l'identifiant du projet, en français ou en anglais", () => {
    assert.deepEqual(changesBlock('{"projet": "buy-house"}'), { project: "buy-house" });
    assert.deepEqual(changesBlock('{"project": "orion.space"}'), { project: "orion.space" });
  });

  it("encore en cours d'écriture : on attend ; illisible ou sans identifiant valable : rien", () => {
    assert.equal(changesBlock('{"projet": "buy-ho'), "pending");
    assert.equal(changesBlock('{"projet": ""}'), null);
    assert.equal(changesBlock('{"projet": "../etc"}'), null);
    assert.equal(changesBlock("buy-house"), null);
  });

  it("copié : les fichiers du projet, d'après l'état lu ; sans état, son identifiant", () => {
    const reply = `J'ai corrigé le calcul du prix.\n\n${fence("orion-changes", { projet: "buy-house" })}`;
    const files = [{ path: "src/price.ts" }, { path: "src/price.test.ts" }];
    const views = (language: string) => (language === "orion-changes" ? changesCopy("Buy House", files) : null);
    assert.equal(copyMarkdown(reply, views), "J'ai corrigé le calcul du prix.\n\nChanges in Buy House: src/price.ts, src/price.test.ts");
    assert.equal(copyMarkdown(reply), "J'ai corrigé le calcul du prix.\n\nChanges in the project buy-house");
    assert.equal(plainText(copyMarkdown(reply, views)), "J'ai corrigé le calcul du prix.\n\nChanges in Buy House: src/price.ts, src/price.test.ts");
  });

  it("copié quand tout est committé : rien ; beaucoup de fichiers : les huit premiers, puis combien d'autres", () => {
    assert.equal(changesCopy("Buy House", []), "");
    const many = Array.from({ length: 11 }, (_, i) => ({ path: `src/f${i}.ts` }));
    assert.match(changesCopy("Buy House", many), /Changes in Buy House: src\/f0\.ts, src\/f1\.ts, src\/f2\.ts, src\/f3\.ts, src\/f4\.ts, src\/f5\.ts, src\/f6\.ts, src\/f7\.ts, and 3 more/);
  });

  it("à l'oral : une phrase courte, sans identifiant", () => {
    assert.equal(spokenText(`C'est corrigé.\n\n${fence("orion-changes", { projet: "buy-house" })}`), "C'est corrigé. My changes are just below, for you to review.");
  });
});

describe("le diff", () => {
  const patch = [
    "diff --git a/src/price.ts b/src/price.ts",
    "index 3b18e51..a2c4f0d 100644",
    "--- a/src/price.ts",
    "+++ b/src/price.ts",
    "@@ -10,4 +10,5 @@ export function price(",
    "   const base = 100;",
    "-  return base;",
    "+  const tax = base * 0.2;",
    "+  return base + tax;",
    " }",
    "@@ -40,2 +41,2 @@",
    "--- un commentaire qui commençait par deux tirets",
    "+-- un commentaire corrigé",
    "\\ No newline at end of file",
    "",
  ].join("\n");

  it("chaque ligne a son numéro d'avant et d'après ; l'en-tête du fichier n'est pas repris", () => {
    const lines = patchLines(patch);
    assert.deepEqual(
      lines.map((l) => [l.kind, l.old, l.new]),
      [
        ["hunk", null, null],
        ["context", 10, 10],
        ["del", 11, null],
        ["add", null, 11],
        ["add", null, 12],
        ["context", 12, 13],
        ["hunk", null, null],
        ["del", 40, null],
        ["add", null, 41],
        ["note", null, null],
      ],
    );
    assert.equal(lines[1].text, "  const base = 100;");
    assert.equal(lines[7].text, "-- un commentaire qui commençait par deux tirets", "un retrait qui commence par « -- » reste un retrait");
    assert.equal(lines[0].text, "@@ -10,4 +10,5 @@ export function price(");
  });

  it("un fichier nouveau part de la ligne 1 ; un patch vide ne donne rien", () => {
    const lines = patchLines("--- /dev/null\n+++ b/a.md\n@@ -0,0 +1,2 @@\n+# Titre\n+Texte\n");
    assert.deepEqual(lines.slice(1).map((l) => [l.kind, l.new]), [["add", 1], ["add", 2]]);
    assert.deepEqual(patchLines(""), []);
  });

  it("ce que le service renvoie est relu : un fichier binaire, un diff tronqué, un fichier sans chemin écarté", () => {
    const diff = diffOf({ ok: true, files: [{ path: "logo.png", status: "M", added: 0, removed: 0, binary: true, patch: "" }, { status: "M" }, { path: "a.ts", status: "Z", added: 3, removed: 1, patch: "@@ -1 +1 @@" }], truncated: true });
    assert.equal(diff.truncated, true);
    assert.deepEqual(
      diff.files.map((f) => [f.path, f.status, f.binary]),
      [
        ["logo.png", "M", true],
        ["a.ts", "M", false],
      ],
    );
  });
});

describe("l'état des projets", () => {
  it("relit la réponse du service, avec des valeurs sûres pour ce qui manque", () => {
    const state = projectsOf({
      profile: "dev",
      projects: [
        {
          id: "buy-house",
          name: "Buy House",
          repo: "git@github.com:moi/buy-house.git",
          url: "https://buy-house.fr",
          devPort: 3101,
          prod: { processes: [{ project: "buy-house", name: "buy-house", status: "errored", restarts: 12, since: 0, cpu: 0, memory: 0 }, { status: "online" }], canDeploy: true },
          dev: { branch: "main", head: "a1b2c3d", ahead: 2, behind: 0, files: [{ path: "src/a.ts", status: "M", added: 40, removed: 5 }, { path: "b.ts", status: "?", added: 2, removed: 2 }] },
        },
        { id: "vieux", url: "javascript:alert(1)", prod: null, dev: null, deploy: { state: "failed", by: "Dev", startedAt: 5, error: "Le build a échoué." } },
        { name: "sans identifiant" },
      ],
      devProcesses: [{ project: "buy-house", name: "buy-house-dev", status: "launching", restarts: 0, since: 1, cpu: 1.5, memory: 80_000_000 }, { project: null, name: "essai", status: "bizarre" }],
      devError: "La copie de travail de vieux est introuvable.",
    });
    assert.equal(state.profile, "dev");
    assert.equal(state.projects.length, 2);
    const [house, old] = state.projects;
    assert.equal(house.prod?.processes.length, 1, "un processus sans nom est écarté");
    assert.equal(house.prod?.canDeploy, true);
    assert.equal(house.dev?.files.length, 2);
    assert.equal(house.deploy, undefined);
    assert.equal(old.name, "vieux", "sans nom : son identifiant");
    assert.equal(old.repo, undefined);
    assert.equal(old.url, undefined, "seulement une adresse web");
    assert.deepEqual(old.deploy, { state: "failed", by: "Dev", startedAt: 5, error: "Le build a échoué." });
    assert.equal(state.devError, "La copie de travail de vieux est introuvable.");
    assert.equal(state.prodError, undefined);
    assert.equal(state.devProcesses[1].status, "unknown");
    assert.equal(state.devProcesses[1].project, null);
    assert.equal(projectsOf(null).profile, DEV_PROFILE, "un service muet : le profil de son contrat");
  });

  it("seuls les processus du site et les copies de travail <id>-dev se pilotent", () => {
    const project = { id: "buy-house", prod: { processes: [{ project: "buy-house", name: "buy-house-web", status: "online" as const, restarts: 0, since: null, cpu: 0, memory: 0 }], canDeploy: true } };
    assert.equal(processAllowed(project, "buy-house-web"), true);
    assert.equal(processAllowed(project, "buy-house-dev"), true);
    assert.equal(processAllowed(project, "buy-house-dev-api"), true);
    assert.equal(processAllowed(project, "buy-house-storybook"), false);
    assert.equal(processAllowed(project, "atelier-dev"), false);
  });

  it("dit l'état en mots simples", () => {
    assert.equal(processWords({ status: "online", restarts: 3 }), "Live");
    assert.equal(processWords({ status: "stopped", restarts: 0 }), "Stopped");
    assert.equal(processWords({ status: "errored", restarts: 12 }), "Error · 12 restarts");
    assert.equal(processWords({ status: "errored", restarts: 1 }), "Error · 1 restart");
    assert.equal(copyWords({ ahead: 0, behind: 0 }), "up to date");
    assert.equal(copyWords({ ahead: 2, behind: 0 }), "2 unpushed commits");
    assert.equal(copyWords({ ahead: 1, behind: 3 }), "1 unpushed commit · 3 to pull");
    assert.equal(copyWords({ ahead: 0, behind: 1 }), "1 commit to pull");
    const files = [
      { path: "a.ts", status: "M" as const, added: 30, removed: 5 },
      { path: "b.ts", status: "A" as const, added: 10, removed: 0 },
      { path: "c.ts", status: "D" as const, added: 2, removed: 2 },
    ];
    assert.equal(filesWords(files), "3 files changed · +42 −7");
    assert.equal(filesWords([]), "No files changed");
    assert.equal(changesTitle("Buy House", files), "Changes · Buy House · 3 files · +42 −7");
  });

  it("une mise en ligne : lancée sans l'attendre, puis son état et ses étapes, en une phrase", () => {
    const steps = stepsOf({ steps: [{ command: "git pull", code: 0, output: "Already up to date." }, { command: "npm run build", code: 1, output: "Erreur" }, { command: "pm2 restart" }] });
    assert.deepEqual(
      steps.map((s) => s.code),
      [0, 1, 1],
      "une étape sans code compte comme un échec",
    );
    assert.equal(deployOf({ state: "bizarre" }), null);
    const running = deployOf({ state: "running", by: "agent", startedAt: 10 })!;
    assert.equal(deployWords("Buy House", running), "Deploying · started by the Dev agent");
    assert.equal(deployed(running), false);
    const done = { state: "done" as const, startedAt: 10, steps: steps.slice(0, 1) };
    assert.equal(deployed(done), true);
    assert.equal(deployWords("Buy House", done), "Buy House is live: all steps succeeded.");
    assert.equal(deployWords("Buy House", { state: "failed", startedAt: 10, steps }), "The deployment stopped at “npm run build”.");
    assert.equal(
      deployWords("Buy House", { state: "failed", by: "user", startedAt: 10, error: "L'étape « git pull --ff-only » a échoué : rien n'a été redémarré." }),
      "L'étape « git pull --ff-only » a échoué : rien n'a été redémarré · started by you.",
      "le serveur dit « user » : l'app dit « toi », et l'erreur, déjà une phrase, n'est pas répétée",
    );
  });

  it("pourquoi une étape a échoué, en mots, quand sa sortie le dit clairement", () => {
    const step = (output: string, code = 1) => ({ command: "git pull --ff-only", code, output });
    // La vraie sortie du 8 novembre : git cherchait gh là où il n'était plus.
    const github = "/home/ubuntu/bin/gh auth git-credential get: 1: /home/ubuntu/bin/gh: not found\nfatal: could not read Username for 'https://github.com': terminal prompts disabled\n";
    assert.equal(stepReason(step(github)), "The server couldn't connect to GitHub to fetch the code.", "GitHub passe avant la commande introuvable");
    assert.match(stepReason(step("error: Your local changes to the following files would be overwritten by merge:\n\tpackage.json\nPlease commit your changes or stash them before you merge."))!, /Files changed by hand on the server are blocking the code fetch: they need to be committed or set aside first\./);
    assert.match(stepReason(step("fatal: Not possible to fast-forward, aborting."))!, /The server has commits that GitHub doesn't: the code fetch can't move forward on its own\./);
    assert.equal(stepReason(step("npm error code ENOSPC")), "The server's disk is full.");
    assert.equal(stepReason(step("bash: line 1: pnpm: command not found")), "A command in this step doesn't exist on the server.");
    assert.equal(stepReason(step("Type error: Property 'x' does not exist")), null, "une erreur de build : sa sortie suffit");
    assert.equal(stepReason(step("Repository not found", 0)), null, "une étape réussie n'a pas de raison d'échec");
  });
});

describe("ce que l'agent Dev fait sur un site en ligne", () => {
  it("la carte d'accès propose seulement « Allow once » et « Decline »", () => {
    const card = { kind: "write" as const, agentName: "Dev", choices: ["once" as const, "deny" as const], actions: [{ tool: "projet_site", kind: "write" as const, label: "Redémarrer buy-house", fields: [] }] };
    assert.deepEqual(
      accessButtons(card).map((b) => b.label),
      ["Allow once", "Decline"],
    );
    const old = { ...card, choices: undefined as unknown as ("once" | "deny")[] };
    assert.equal(accessButtons(old).length, 4, "une fiche sans réponses proposées les garde toutes");
  });

  it("le journal : ce que tu as fait depuis la page tel quel, ce qu'a fait Dev à son nom", () => {
    assert.equal(journalLine({ area: "projects", summary: "Tu as redémarré buy-house (Buy House)" }), "Tu as redémarré buy-house (Buy House)");
    assert.equal(journalLine({ area: "projects", agentName: "Dev", summary: "a mis en ligne Buy House" }), "Dev a mis en ligne Buy House");
  });
});

describe("la consigne de l'agent Dev", () => {
  const SANDBOX = "Si tu as un terminal, c'est un bac à sable à part, sans réseau.";
  const PLAIN = "Parle comme à quelqu'un qui n'est pas informaticien.";
  const common = ["Réponds en français.", PLAIN, SANDBOX, "Quand une tâche est terminée, dis-le clairement."];

  it("sans le bac à sable sans réseau, et il peut nommer ses fichiers ; le reste ne change pas", () => {
    const mine = forCoder(common, SANDBOX, PLAIN);
    assert.deepEqual(mine, ["Réponds en français.", CODING_TALK, "Quand une tâche est terminée, dis-le clairement."]);
    assert.doesNotMatch(mine.join(" "), /bac à sable/);
    assert.deepEqual(common, ["Réponds en français.", PLAIN, SANDBOX, "Quand une tâche est terminée, dis-le clairement."], "les autres agents gardent leurs règles");
  });

  it("lire avant d'écrire, de petits changements, tests et build, deux ou trois phrases, le bloc, rien de poussé sans demande", () => {
    const text = CODING.join(" ");
    assert.match(text, /Read before writing/);
    assert.match(text, /small, targeted changes/);
    assert.match(text, /tests and build/);
    assert.match(text, /in two or three sentences/);
    assert.match(text, /“orion-changes” containing only \{"projet": "the project's id"\}/);
    assert.match(text, /don't push and don't put anything live unless they ask you to/);
    assert.doesNotMatch(text, /sandbox|—|–/, "ni bac à sable, ni tiret long");
  });
});

describe("créer l'agent Dev", () => {
  let sync: FakeSync;
  before(async () => {
    sync = await startFakeSync(null);
    // Le serveur tient déjà la clé du profil des projets : l'installation l'y a mise.
    sync.profiles.set("dev", { key: "cle-du-profil-dev", updatedAt: Date.now() });
  });
  after(() => sync.close());

  const device = () => sync.addDevice("Mac de Camille", "mac");
  /** Comme settings.ts : le profil est gardé par l'agent, ou le serveur en a la clé. */
  const hasKey = (key: string) => async (profile: string, kept: boolean) => kept || (await listProfiles({ url: sync.url, token: key })).includes(profile);

  it("sa fiche : « Dev », le profil des projets, et pas de clé", () => {
    const input = devAgentInput("dev", () => false);
    assert.equal(input.name, "Dev");
    assert.deepEqual(input.engine, { profile: "dev" });
    assert.ok(input.role.length <= 140 && input.instructions.length <= 4000);
    assert.equal(devAgentInput("dev", (name) => name === "Dev").name, "Dev 2", "un autre agent s'appelle déjà Dev");
  });

  it("le serveur a la clé du profil : rien à demander", async () => {
    const { key } = device();
    const input = devAgentInput("dev", () => false);
    assert.deepEqual(await checkEngine(input.engine, undefined, hasKey(key)), { engine: { profile: "dev" }, key: undefined });
  });

  it("un profil que le serveur ne connaît pas : sa clé est demandée", async () => {
    const { key } = device();
    await assert.rejects(checkEngine({ profile: "compta" }, undefined, hasKey(key)), /Enter the key for profile “compta”\./);
    assert.equal(profileNameError("default"), "“default” is the server's default agent: leave the profile name empty.");
  });
});
