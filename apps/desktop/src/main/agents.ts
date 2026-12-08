/** Agents, gardés en local (userData/agents.json). Orion, l'agent maître, existe toujours. */
import { app } from "electron";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_COLORS, MASTER_ID, type Agent, type AgentInput } from "../shared/types";
import type { TrustLevel } from "../shared/types";
import { cleanVoice } from "../shared/speech";
import { hasProfileKey, pruneProfileKeys, saveProfileKey } from "./settings";
import { changed, removed } from "./changes";
import { checkEngine, serverProfile } from "./profileCheck";

const file = () => join(app.getPath("userData"), "agents.json");
const agents = new Map<string, Agent>();

function master(): Agent {
  const now = Date.now();
  return {
    id: MASTER_ID,
    name: "Orion",
    role: "Ton assistant principal : il peut tout faire, et créer des agents et des groupes pour toi.",
    instructions: "",
    color: "violet",
    master: true,
    createdAt: now,
    updatedAt: now,
  };
}

export function loadAgents(): void {
  let text: string | null = null;
  try {
    text = readFileSync(file(), "utf8");
  } catch {
    /* premier lancement */
  }
  if (text !== null) {
    let list: unknown;
    try {
      list = JSON.parse(text);
    } catch {
      list = null;
    }
    const good = Array.isArray(list) ? (list as Agent[]).filter((a) => a && typeof a === "object" && typeof a.id === "string") : [];
    for (const agent of good) agents.set(agent.id, agent);
    // Illisible, ou un agent abîmé : le fichier d'origine est gardé à côté avant que l'enregistrement ne le remplace.
    if (!Array.isArray(list) || good.length !== list.length) {
      const copy = `${file()}.illisible-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      try {
        writeFileSync(copy, text, { mode: 0o600 });
        console.error(`Agents : fichier abîmé, l'original est gardé dans ${copy}.`);
      } catch (e) {
        console.error("Agents : fichier abîmé, et sa copie a échoué :", e);
      }
    }
  }
  if (!agents.has(MASTER_ID)) {
    agents.set(MASTER_ID, master());
    save();
  }
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify([...agents.values()], null, 2), { mode: 0o600 });
  renameSync(tmp, file());
  changed();
}

/** Orion d'abord, puis les autres agents par ordre de création. */
export function listAgents(): Agent[] {
  return [...agents.values()].sort((a, b) => Number(Boolean(b.master)) - Number(Boolean(a.master)) || a.createdAt - b.createdAt);
}

export function getAgent(id: string): Agent | undefined {
  return agents.get(id);
}

export function findAgentByName(name: string): Agent | undefined {
  const wanted = name.trim().toLowerCase();
  return listAgents().find((a) => a.name.toLowerCase() === wanted);
}

type Fields = Pick<Agent, "name" | "role" | "instructions" | "color" | "engine" | "browser" | "skills" | "voice">;

/** Le navigateur choisi dans la fiche, ou celui d'avant. */
const browserOf = (input: AgentInput, current?: Agent): Pick<Agent, "browser"> => {
  const browser = input.browser === "mac" || input.browser === "server" ? input.browser : current?.browser;
  return browser ? { browser } : {};
};

/** Sa voix (ticket 23) choisie dans la fiche, ou celle d'avant (une fiche d'une app d'avant la voix n'en dit rien). */
const voiceOf = (input: AgentInput, current?: Agent): Pick<Agent, "voice"> => {
  const voice = input.voice === undefined ? current?.voice : cleanVoice(input.voice);
  return voice ? { voice } : {};
};

/** Les savoir-faire choisis dans la fiche (des noms, sans doublon), ou ceux d'avant. */
const skillsOf = (input: AgentInput, current?: Agent): Pick<Agent, "skills"> => {
  if (!Array.isArray(input.skills)) return current?.skills?.length ? { skills: current.skills } : {};
  const skills = [...new Set(input.skills.filter((n): n is string => typeof n === "string" && n.length > 0 && n.length <= 200))].slice(0, 200);
  return skills.length ? { skills } : {};
};

/**
 * Valide la fiche. La nouvelle clé du profil n'est confiée au serveur qu'une fois tout vérifié (il la refuse si Hermes
 * ne la connaît pas).
 */
async function clean(input: AgentInput, current?: Agent): Promise<Fields> {
  const name = input.name.trim().replace(/\s+/g, " ").slice(0, 32);
  if (!name) throw new Error("Donne un nom à l'agent.");
  const taken = findAgentByName(name);
  if (taken && taken.id !== current?.id) throw new Error(`Un agent s'appelle déjà « ${taken.name} ».`);
  const { engine, key } = await checkEngine(input.engine, current?.engine?.profile, hasProfileKey);
  if (engine && key) await saveProfileKey(engine.profile, key);
  return {
    name,
    role: input.role.trim().slice(0, 140),
    instructions: input.instructions.trim().slice(0, 4000),
    color: AGENT_COLORS.includes(input.color) ? input.color : "blue",
    engine,
    ...browserOf(input, current),
    ...skillsOf(input, current),
    ...voiceOf(input, current),
  };
}

/**
 * Oublie les clés des profils qu'aucun agent n'utilise plus. `left` : le profil qu'un agent vient de quitter ici. Jamais
 * celle du profil des projets (l'agent Dev, projects.ts) : le serveur la tient lui-même, et l'agent se recrée sans elle.
 */
function forgetUnusedKeys(left?: string): void {
  const kept = serverProfile();
  pruneProfileKeys(new Set([...listAgents().flatMap((a) => (a.engine ? [a.engine.profile] : [])), ...(kept ? [kept] : [])]), left);
}

/** `extra` : d'où vient l'agent et son niveau de départ, pour une équipe installée (teams.ts) ; jamais de la fiche. */
export async function createAgent(input: AgentInput, extra: Pick<Agent, "template" | "trust"> = {}): Promise<Agent> {
  const now = Date.now();
  const agent: Agent = { id: randomUUID(), ...(await clean(input)), ...extra, createdAt: now, updatedAt: now };
  agents.set(agent.id, agent);
  save();
  return agent;
}

export async function updateAgent(id: string, input: AgentInput): Promise<Agent> {
  const current = agents.get(id);
  if (!current) throw new Error("Agent introuvable.");
  // Orion, l'agent maître : seuls ses instructions, son navigateur, ses savoir-faire et sa voix se modifient (son nom, son rôle et son moteur restent fixes).
  // Ses savoir-faire et sa voix viennent de la fiche (ou restent ceux d'avant) : une liste vidée n'en laisse aucun.
  const rest: Agent = { ...current };
  delete rest.skills;
  delete rest.voice;
  const agent: Agent = current.master
    ? { ...rest, instructions: input.instructions.trim().slice(0, 4000), ...browserOf(input, current), ...skillsOf(input, current), ...voiceOf(input, current), updatedAt: Date.now() }
    : { ...rest, ...(await clean(input, current)), updatedAt: Date.now() };
  agents.set(id, agent);
  save();
  forgetUnusedKeys(current.engine?.profile);
  return agent;
}

/** Un savoir-faire de la bibliothèque (skills.ts) : exactement ces agents l'ont. */
export function setSkillHolders(name: string, agentIds: string[]): void {
  const holders = new Set(agentIds);
  let touched = false;
  for (const agent of agents.values()) {
    const has = agent.skills?.includes(name) ?? false;
    if (has === holders.has(agent.id)) continue;
    const skills = has ? agent.skills!.filter((n) => n !== name) : [...(agent.skills ?? []), name];
    const next: Agent = { ...agent, updatedAt: Date.now() };
    if (skills.length) next.skills = skills;
    else delete next.skills;
    agents.set(agent.id, next);
    touched = true;
  }
  if (touched) save();
}

/** Un savoir-faire supprimé de la bibliothèque : aucun agent ne l'a plus. */
export function forgetSkill(name: string): void {
  setSkillHolders(name, []);
}

/** Ce que l'agent peut faire sans te demander (ticket 7), Orion compris : synchronisé avec sa fiche. */
export function setAgentTrust(id: string, level: TrustLevel): Agent {
  const current = agents.get(id);
  if (!current) throw new Error("Agent introuvable.");
  const agent: Agent = { ...current, trust: level, updatedAt: Date.now() };
  agents.set(id, agent);
  save();
  return agent;
}

/** Épingle un agent en haut de la liste (`pinnedAt` donne l'ordre des épinglés), ou le détache. Orion l'est toujours. */
export function pinAgent(id: string, pinned: boolean): Agent {
  const current = agents.get(id);
  if (!current) throw new Error("Agent introuvable.");
  if (current.master) return current;
  const agent: Agent = { ...current, updatedAt: Date.now() };
  if (pinned) agent.pinnedAt ??= Date.now();
  else delete agent.pinnedAt;
  agents.set(id, agent);
  save();
  return agent;
}

export function removeAgent(id: string): void {
  const agent = agents.get(id);
  if (agent?.master) throw new Error("Orion, l'agent maître, ne se supprime pas.");
  agents.delete(id);
  save();
  forgetUnusedKeys(agent?.engine?.profile);
  removed("agent", id);
}

/**
 * Synchro : un agent modifié sur un autre appareil, tel quel. S'il a un profil dédié, le serveur a déjà sa clé.
 */
export function putAgent(agent: Agent): void {
  agents.set(agent.id, agent);
  save();
}

/** Synchro : un agent supprimé sur un autre appareil (qui oublie lui-même la clé de son profil sur le serveur). */
export function dropAgent(id: string): boolean {
  if (agents.get(id)?.master || !agents.delete(id)) return false;
  save();
  forgetUnusedKeys();
  return true;
}
