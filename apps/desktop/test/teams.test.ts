/**
 * Les équipes prêtes à l'emploi (`src/shared/teams.ts`) : chacune tient dans les limites des fiches d'agent et des
 * groupes, ses routines ont un horaire qui se lit et un agent de l'équipe, et ses textes suivent la consigne des agents.
 * Chacune passe aussi par la validation des fichiers (`src/shared/teamFile.ts`). Et l'installation
 * (`src/main/teamInstall.ts`, avec de fausses fonctions) : prénoms déjà pris, échec au milieu, routines en pause.
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { scheduleText } from "../src/shared/schedule.ts";
import { AGENT_COLORS } from "../src/shared/types.ts";
import type { Agent, AgentInput, Conversation, GroupInput, Routine, RoutineInput } from "../src/shared/types.ts";
import { freeName, teamById, TEAMS } from "../src/shared/teams.ts";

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
const { parseTeamFile, serializeTeamFile, teamFileOf } = await import("../src/shared/teamFile.ts");
const { installTeamFile, teamNames } = await import("../src/main/teamInstall.ts");
type InstallDeps = import("../src/main/teamInstall.ts").InstallDeps;

/** Les applications du catalogue d'orionspace.ai que les équipes peuvent demander. */
const CATALOG = ["gmail", "googlecalendar", "googledrive", "notion", "slack"];

describe("les équipes prêtes à l'emploi", () => {
  it("cinq équipes, chacune avec son identifiant", () => {
    assert.equal(TEAMS.length, 5);
    assert.equal(new Set(TEAMS.map((t) => t.id)).size, TEAMS.length);
    assert.equal(teamById("recherche-emploi")?.name, "Recherche d'emploi");
  });

  for (const team of TEAMS) {
    describe(team.name, () => {
      const keys = team.agents.map((a) => a.key);

      it("ses agents tiennent dans une fiche (agents.ts)", () => {
        assert.ok(team.agents.length >= 1 && team.agents.length <= 8);
        assert.equal(new Set(keys).size, keys.length);
        for (const a of team.agents) {
          assert.match(a.key, /^[a-z0-9-]+$/);
          assert.notEqual(a.key, "orion");
          assert.ok(a.name.length <= 32 && a.role.length <= 140 && a.instructions.length <= 4000, a.name);
          assert.ok(AGENT_COLORS.includes(a.color), a.name);
        }
      });

      it("son groupe réunit Orion et ses agents (conversations.ts)", () => {
        assert.ok(team.group.name.length <= 40);
        assert.ok(team.group.members.includes("orion"));
        assert.ok(team.group.members.length >= 2);
        for (const m of team.group.members) assert.ok(m === "orion" || keys.includes(m), m);
        assert.ok(team.group.maxTurns >= 1 && team.group.maxTurns <= 12);
        assert.ok(team.brief.length <= 4000);
      });

      it("ses routines : un agent de l'équipe, un horaire qui se lit, une consigne qui dit qui la fait", () => {
        assert.ok(team.routines.length <= 10);
        for (const r of team.routines) {
          assert.ok(keys.includes(r.agent), r.name);
          assert.ok(r.name.length <= 80 && r.prompt.length <= 2000, r.name);
          assert.doesNotMatch(scheduleText({ kind: "cron", expr: r.cron }, "Europe/Paris"), /Selon le réglage/, r.name);
          const agent = team.agents.find((a) => a.key === r.agent)!;
          assert.ok(r.prompt.startsWith(`Tu es ${agent.name},`), `${r.name} : la consigne part seule, elle dit qui la fait`);
        }
      });

      it("ses applications sont au catalogue, avec une raison", () => {
        for (const app of team.apps) {
          assert.ok(CATALOG.includes(app.toolkit), app.toolkit);
          assert.ok(app.why.length > 0 && app.why.length <= 200);
        }
      });

      it("ses textes suivent la consigne des agents : ni tiret long, ni tiret moyen", () => {
        const texts = [team.tagline, team.description, team.brief, ...team.agents.flatMap((a) => [a.role, a.instructions]), ...team.routines.map((r) => r.prompt)];
        for (const text of texts) assert.doesNotMatch(text, /[—–]|--/, text.slice(0, 60));
      });
    });
  }

  it("un prénom déjà pris devient « Nina 2 », puis « Nina 3 », sans dépasser la limite", () => {
    const taken = new Set(["nina", "nina 2"]);
    assert.equal(freeName("Nina", (n) => taken.has(n.toLowerCase()), 32), "Nina 3");
    assert.equal(freeName("Paul", (n) => taken.has(n.toLowerCase()), 32), "Paul");
    const long = "x".repeat(32);
    assert.equal(freeName(long, (n) => n === long, 32), `${"x".repeat(30)} 2`);
  });
});

describe("les équipes de la galerie passent par la validation des fichiers", () => {
  for (const team of TEAMS) {
    it(`${team.name} : s'écrit en fichier et se relit à l'identique`, () => {
      const file = teamFileOf(team);
      assert.deepEqual(parseTeamFile(serializeTeamFile(file)), file);
    });
  }
});

/** De fausses fonctions d'installation, qui notent ce qui est créé et retiré. */
function fakeDeps(options: { taken?: string[]; groups?: string[]; routines?: boolean; failRoutine?: number } = {}) {
  const created = { agents: [] as Agent[], conversations: [] as Conversation[], routines: [] as (RoutineInput & { key: string; paused: boolean })[] };
  const removed = { agents: [] as string[], conversations: [] as string[], routines: [] as string[] };
  const inputs: { agents: AgentInput[]; groups: GroupInput[] } = { agents: [], groups: [] };
  let n = 0;
  const conversation = (id: string, kind: Conversation["kind"], extra: Partial<Conversation> = {}): Conversation => ({ id, kind, title: "", agentIds: [], sessionId: "", createdAt: 0, updatedAt: 0, messages: [], ...extra });
  const deps: InstallDeps = {
    agentTaken: (name) => (options.taken ?? []).some((t) => t.toLowerCase() === name.toLowerCase()),
    groupTaken: (name) => (options.groups ?? []).some((t) => t.toLowerCase() === name.toLowerCase()),
    createAgent: async (input, extra) => {
      inputs.agents.push(input);
      const agent: Agent = { id: `agent-${++n}`, ...input, ...extra, createdAt: 0, updatedAt: 0 };
      created.agents.push(agent);
      return agent;
    },
    removeAgent: (id) => void removed.agents.push(id),
    createGroup: (input, extra) => {
      inputs.groups.push(input);
      const group = conversation(`group-${++n}`, "group", { title: input.name, agentIds: input.agentIds, brief: input.brief, ...extra });
      created.conversations.push(group);
      return group;
    },
    createConversation: (agentId) => {
      const direct = conversation(`direct-${++n}`, "direct", { agentIds: [agentId] });
      created.conversations.push(direct);
      return direct;
    },
    removeConversation: (id) => void removed.conversations.push(id),
    routinesAvailable: () => options.routines !== false,
    beforeRoutines: async () => {},
    createRoutine: async (input) => {
      if (created.routines.length + 1 === options.failRoutine) throw new Error("Le serveur ne répond pas.");
      const key = `default:${++n}`;
      created.routines.push({ ...input, key, paused: false });
      return { key } as Routine;
    },
    pauseRoutine: async (key) => {
      created.routines.find((r) => r.key === key)!.paused = true;
    },
    removeRoutine: async (key) => void removed.routines.push(key),
  };
  return { deps, created, removed, inputs };
}

describe("installer une équipe", () => {
  const job = teamFileOf(teamById("recherche-emploi")!);

  it("un prénom ou un nom de groupe déjà pris : « Nina 2 », « Ma recherche d'emploi 2 »", () => {
    const { deps } = fakeDeps({ taken: ["Nina"], groups: ["Ma recherche d'emploi"] });
    assert.deepEqual(teamNames(job, deps), { agents: { nina: "Nina 2", paul: "Paul", lou: "Lou" }, group: "Ma recherche d'emploi 2" });
  });

  it("de la galerie : les agents sans profil dédié, le groupe avec Orion et ses consignes, les routines en pause, rien de connecté", async () => {
    const { deps, created, inputs } = fakeDeps({ taken: ["Nina"] });
    const result = await installTeamFile(job, false, deps);
    assert.deepEqual(result, { groupId: created.conversations[0].id, routines: 2, routinesLater: false });
    assert.deepEqual(inputs.agents.map((a) => a.name), ["Nina 2", "Paul", "Lou"]);
    for (const input of inputs.agents) assert.ok(!("engine" in input) && !("browser" in input) && !("skills" in input), input.name);
    // D'où vient chaque agent ; une équipe de la galerie garde le niveau par défaut.
    assert.deepEqual(created.agents[0].template, { id: "recherche-emploi", release: "1.0.0", key: "nina" });
    assert.equal(created.agents[0].trust, undefined);
    const group = created.conversations[0];
    assert.deepEqual(group.agentIds, ["orion", ...created.agents.map((a) => a.id)]);
    assert.deepEqual(group.template, { id: "recherche-emploi", release: "1.0.0" });
    assert.equal(group.brief, job.brief);
    assert.ok(created.routines.every((r) => r.paused && r.conversationId === group.id));
    assert.deepEqual(created.routines.map((r) => [r.name, r.agentId, r.schedule]), [
      ["Les offres du matin", created.agents[0].id, { kind: "cron", expr: "30 8 * * 1-5" }],
      ["Les relances du vendredi", created.agents[2].id, { kind: "cron", expr: "0 17 * * 5" }],
    ]);
  });

  it("d'un fichier : les agents partent sur « Me demander avant d'agir »", async () => {
    const { deps, created } = fakeDeps();
    await installTeamFile(job, true, deps);
    assert.ok(created.agents.every((a) => a.trust === "ask"));
  });

  it("un serveur sans routines : rien n'est créé, l'écran de fin le dit", async () => {
    const { deps, created } = fakeDeps({ routines: false });
    const result = await installTeamFile(job, false, deps);
    assert.equal(result.routines, 0);
    assert.equal(result.routinesLater, true);
    assert.equal(created.routines.length, 0);
  });

  it("une étape qui échoue au milieu : tout ce qui a été créé est retiré", async () => {
    const { deps, created, removed } = fakeDeps({ failRoutine: 2 });
    await assert.rejects(installTeamFile(job, false, deps), /^Error: L'équipe n'a pas pu être installée, rien n'a été gardé : Le serveur ne répond pas\.$/);
    assert.deepEqual(removed.routines, created.routines.map((r) => r.key));
    assert.deepEqual(removed.conversations, created.conversations.map((c) => c.id));
    assert.deepEqual(removed.agents, created.agents.map((a) => a.id));
  });

  it("un fichier sans groupe : les routines arrivent dans la conversation de leur agent", async () => {
    const solo = parseTeamFile(
      '---\nformat: orion.equipe\nversion: 1\nname: Veille\nagents:\n  - key: zoe\n    name: Zoé\nroutines:\n  - agent: zoe\n    name: Le point du matin\n    schedule: { kind: daily, time: "08:00" }\n    prompt: Fais le point.\n---\n',
    );
    const { deps, created } = fakeDeps();
    const result = await installTeamFile(solo, true, deps);
    assert.equal(result.groupId, null);
    assert.equal(created.conversations.length, 1);
    assert.deepEqual(created.conversations[0].agentIds, [created.agents[0].id]);
    assert.equal(created.routines[0].conversationId, created.conversations[0].id);
  });
});
