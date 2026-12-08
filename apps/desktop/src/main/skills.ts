/**
 * Les savoir-faire de tes agents (les « skills » de Hermes ; apps/sync/src/skills.ts) : une bibliothèque sur ton serveur,
 * où tu cherches, installes, écris et supprimes des méthodes, puis les donnes aux agents de ton choix.
 *
 * - Les fiches arrivent par la synchro (sorte `skill`) et sont gardées ici (userData/skills.json), pour la page
 *   Savoir-faire et la consigne des agents. Seul le service les écrit : l'app lui demande d'installer, d'écrire, de
 *   modifier ou de supprimer, et range tout de suite la fiche qu'il renvoie (la synchro la confirme ensuite).
 * - Qui a quoi est sur la fiche de chaque agent (`Agent.skills`, agents.ts), qui part par la synchro comme le reste.
 * - Chaque tâche d'un agent emporte la liste de ses savoir-faire (`skillNotes`, persona.ts) ; il lit la méthode complète
 *   avec l'outil `skill_read` du serveur. Il peut aussi en proposer un nouveau (bloc ```orion-skill```), que tu crées
 *   d'un clic.
 * - Sans le service (ou avec un service d'avant 0.37.0), rien ne change.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, HubSkill, Skill, SkillDraft, SkillPreview, SkillUpdate } from "../shared/types";
import { LEARN_NOTE } from "../shared/skills";
import { forgetSkill, setSkillHolders } from "./agents";
import { fetchService, serviceHas } from "./sync";

/** Au plus autant de savoir-faire dans la consigne d'un agent. */
const LISTED = 40;

const file = () => join(app.getPath("userData"), "skills.json");
let store: Record<string, Skill> | null = null;
const listeners = new Set<(list: Skill[]) => void>();

function load(): Record<string, Skill> {
  if (!store) {
    try {
      store = JSON.parse(readFileSync(file(), "utf8")) as Record<string, Skill>;
    } catch {
      store = {}; // premier lancement
    }
  }
  return store;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
  renameSync(tmp, file());
  const list = listSkills();
  for (const listener of listeners) listener(list);
}

/** L'interface suit la bibliothèque (`orion:skills`). */
export function onSkills(listener: (list: Skill[]) => void): void {
  listeners.add(listener);
}

/** Le serveur tient une bibliothèque de savoir-faire (Orion Sync 0.37.0). */
export function skillsAvailable(): boolean {
  return serviceHas("skills");
}

/** La bibliothèque, par titre. Vide si le serveur n'en a pas. */
export function listSkills(): Skill[] {
  if (!skillsAvailable()) return [];
  return Object.values(load()).sort((a, b) => a.title.localeCompare(b.title, "en"));
}

/** Ce que la fiche du service contient et que l'app garde. */
function shape(data: Skill & Record<string, unknown>): Skill {
  const { name, title, summary, origin, category, addedAt } = data;
  return { name, title, summary, origin, category: category ?? null, addedAt: addedAt ?? 0, ...(data.update === true ? { update: true as const } : {}) };
}

/** Synchro : une fiche nouvelle ou modifiée. Renvoie true si elle a changé ici. */
export function putSkill(data: Skill): boolean {
  const skill = shape(data as Skill & Record<string, unknown>);
  const before = load()[skill.name];
  if (before && JSON.stringify(before) === JSON.stringify(skill)) return false;
  load()[skill.name] = skill;
  save();
  return true;
}

/** Synchro : une fiche supprimée. */
export function dropSkill(name: string): boolean {
  if (!(name in load())) return false;
  delete load()[name];
  save();
  return true;
}

/** Un autre serveur : ses savoir-faire ne sont pas ceux de l'ancien. */
export function clearSkills(): void {
  store = {};
  save();
}

// ---------------------------------------------------------------- Le service

async function call<T>(path: string, method = "GET", body?: unknown, timeoutMs = 60_000): Promise<T> {
  if (!skillsAvailable()) throw new Error("Your server doesn't have a skills library yet. Its Orion service needs to be updated.");
  let res: Response;
  try {
    res = await fetchService(path, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error("Your server isn't responding. Check your internet connection.");
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!res.ok || !data) throw new Error(data?.error?.message ?? "The skills library isn't responding right now. Try again in a moment.");
  return data;
}

export async function refreshSkills(): Promise<void> {
  if (skillsAvailable()) await call("/skills/refresh", "POST");
}

export async function hubSkills(query: string): Promise<HubSkill[]> {
  return (await call<{ skills: HubSkill[] }>(`/skills/hub?q=${encodeURIComponent(query.trim())}`)).skills;
}

export async function previewSkill(id: string): Promise<SkillPreview> {
  return call<SkillPreview>(`/skills/hub/preview?id=${encodeURIComponent(id)}`, "GET", undefined, 90_000);
}

/** Installe un savoir-faire d'un catalogue (il peut mettre une minute), puis le donne à ces agents. */
export async function installSkill(id: string, agentIds: string[]): Promise<Skill> {
  const { skill } = await call<{ skill: Skill }>("/skills/install", "POST", { id }, 240_000);
  putSkill(skill);
  setSkillHolders(skill.name, agentIds);
  return shape(skill as Skill & Record<string, unknown>);
}

export async function createSkill(draft: SkillDraft, agentIds: string[]): Promise<Skill> {
  const { skill } = await call<{ skill: Skill }>("/skills", "POST", draft);
  putSkill(skill);
  setSkillHolders(skill.name, agentIds);
  return shape(skill as Skill & Record<string, unknown>);
}

export async function skillMethod(name: string): Promise<string> {
  return (await call<{ method: string }>(`/skills/${encodeURIComponent(name)}`)).method;
}

export async function updateSkill(name: string, changes: Partial<SkillDraft>): Promise<Skill> {
  const { skill } = await call<{ skill: Skill }>(`/skills/${encodeURIComponent(name)}`, "PATCH", changes);
  putSkill(skill);
  return shape(skill as Skill & Record<string, unknown>);
}

/** Le retire de la bibliothèque, puis de tous les agents. */
export async function removeSkill(name: string): Promise<void> {
  await call(`/skills/${encodeURIComponent(name)}`, "DELETE");
  dropSkill(name);
  forgetSkill(name);
}

// ---------------------------------------------------------------- Les mises à jour des catalogues (Orion Sync, « skills-update »)

function updatesAvailable(): void {
  if (!serviceHas("skills-update")) throw new Error("Your server can't update skills yet. Its Orion service needs to be updated.");
}

/** Les mises à jour, avec la vérification de chaque nouvelle version : un catalogue par savoir-faire, deux minutes au plus. */
export async function skillUpdates(): Promise<SkillUpdate[]> {
  updatesAvailable();
  return (await call<{ updates: SkillUpdate[] }>("/skills/hub/updates", "GET", undefined, 120_000)).updates;
}

/**
 * Les installe toutes : le serveur les vérifie d'abord, puis Hermes les installe d'un coup (5 minutes au plus). Les
 * fiches suivent par la synchro.
 */
export async function applySkillUpdates(accept: boolean): Promise<{ updated: string[]; left: string[] }> {
  updatesAvailable();
  return call<{ updated: string[]; left: string[] }>("/skills/hub/update", "POST", { accept }, 420_000);
}

// ---------------------------------------------------------------- La consigne des agents

/** Les savoir-faire d'un agent qui sont encore dans la bibliothèque, par titre. */
export function skillsOf(agent: Agent): Skill[] {
  const library = load();
  return (agent.skills ?? []).flatMap((name) => (library[name] ? [library[name]] : [])).sort((a, b) => a.title.localeCompare(b.title, "en"));
}

/**
 * Pour la consigne d'un agent : ses savoir-faire (le nom entre crochets, que l'outil skill_read attend), et comment en
 * proposer un nouveau. Rien sans la bibliothèque du serveur.
 */
export function skillNotes(agent: Agent | undefined): string[] {
  if (!skillsAvailable()) return [];
  const own = agent ? skillsOf(agent) : [];
  const lines = own.slice(0, LISTED).map((s) => `- [${s.name}] ${s.title}: ${s.summary}`);
  return [
    lines.length
      ? `Your skills: proven methods, to follow when a task matches them. Before such a task, read the method with the skill_read tool and the name in brackets (if it isn't in your list, search for “skill_read” with tool_search), then follow it. Don't mention it to the user: do the task.\n${lines.join("\n")}`
      : "",
    'When the user asks you to remember how to do something for next time (“learn to do this again”, “create a skill for…”), suggest a skill: a code block in the language “orion-skill” containing only {"title": "a short title in the user\'s language, 2 to 5 words (Book a DMV appointment)", "summary": "what it\'s for, in one short sentence of 60 characters at most", "method": "the method in Markdown: when to use it, the numbered steps (sites, pages, buttons, opening hours), the pitfalls, and how to check it\'s done", "agents": ["the first names of the agents who get it; you by default"]}. Never a password, a code or personal data in the method. The app shows it as a card: they create it in one click. Don\'t say it\'s already created.',
    // « Apprendre ceci » sous une réponse (shared/skills.ts).
    LEARN_NOTE,
  ];
}
