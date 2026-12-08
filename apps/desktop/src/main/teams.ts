/**
 * Les équipes (ticket 18) : celles de la galerie (shared/teams.ts) et les fichiers `.orion.md` (shared/teamFile.ts).
 *
 * Importer : `previewTeam` lit l'équipe (la galerie, ou le texte d'un fichier choisi par l'utilisateur, jamais une
 * adresse web) pour l'écran de revue, qui passe toujours avant ; `installTeam` crée ses agents, son groupe avec Orion et
 * ses consignes partagées, et ses routines en pause (teamInstall.ts). Aucune application n'est connectée.
 *
 * Partager : `exportPreview` montre ce que contiendrait le fichier d'un groupe et ce qu'il faut vérifier ; `exportTeam`
 * retire les secrets (toujours) et les données personnelles (sauf celles gardées), relit le fichier, puis l'enregistre :
 * dans Téléchargements sur le Mac, dans la feuille de partage sur iOS (downloads.ts). Jamais dans le fichier : les
 * conversations, la mémoire des agents, les documents, les comptes connectés, les clés, les préférences.
 */
import { randomUUID } from "node:crypto";
import type { Agent, TeamExportChoices, TeamInstall, TeamPreview } from "../shared/types";
import { teamById } from "../shared/teams";
import { nextRelease, parseTeamFile, redactTeam, serializeTeamFile, slugify, teamFileName, teamFileOf, teamFindings, TeamFileError, teamSchedule, teamWarnings, TEAM_FORMAT, TEAM_VERSION, type TeamExportPreview, type TeamFile, type TeamFileRoutine } from "../shared/teamFile";
import { forgetAgentMemory } from "./agentMemory";
import { createAgent, findAgentByName, getAgent, removeAgent } from "./agents";
import { allConversations, createConversation, createGroup, forgetAgent, getConversation, removeConversation } from "./conversations";
import { saveDownload } from "./downloads";
import { createRoutine, listRoutines, pauseRoutine, removeRoutine, routinesAvailable } from "./routines";
import { syncNow } from "./sync";
import { installTeamFile, teamNames, type InstallDeps } from "./teamInstall";

/** Un aperçu attend l'installation 10 minutes au plus. */
const PREVIEW_MS = 10 * 60_000;
const previews = new Map<string, { team: TeamFile; imported: boolean; at: number }>();

const deps: InstallDeps = {
  agentTaken: (name) => Boolean(findAgentByName(name)),
  groupTaken: (name) => allConversations().some((c) => c.kind === "group" && c.title.toLowerCase() === name.trim().toLowerCase()),
  createAgent: (input, extra) => createAgent(input, extra),
  removeAgent: (id) => {
    removeAgent(id);
    forgetAgent(id);
    forgetAgentMemory(id);
  },
  createGroup: (input, extra) => createGroup(input, extra),
  createConversation: (agentId) => createConversation(agentId),
  removeConversation,
  routinesAvailable,
  beforeRoutines: syncNow,
  createRoutine,
  pauseRoutine,
  removeRoutine,
};

/**
 * L'équipe à relire : rien n'est créé. Un fichier refusé donne `error`, une phrase à montrer telle quelle (elle peut
 * citer une limite, « 140 caractères », que les erreurs du serveur n'affichent pas).
 */
export function previewTeam(source: unknown): TeamPreview | { error: string } {
  const now = Date.now();
  for (const [id, p] of previews) if (now - p.at > PREVIEW_MS) previews.delete(id);
  const { kind, id, text } = (source ?? {}) as { kind?: unknown; id?: unknown; text?: unknown };
  let team: TeamFile;
  if (kind === "gallery") {
    const builtin = typeof id === "string" ? teamById(id) : undefined;
    if (!builtin) throw new Error("Cette équipe n'existe plus.");
    team = teamFileOf(builtin);
  } else if (kind === "file" && typeof text === "string") {
    try {
      team = parseTeamFile(text);
    } catch (e) {
      if (e instanceof TeamFileError) return { error: e.message };
      throw e;
    }
  } else throw new Error("Choisis une équipe ou un fichier.");
  const imported = kind === "file";
  const previewId = randomUUID();
  previews.set(previewId, { team, imported, at: now });
  return { id: previewId, team, names: teamNames(team, deps), imported, warnings: imported ? teamWarnings(team) : [] };
}

export async function installTeam(previewId: string): Promise<TeamInstall> {
  const preview = previews.get(previewId);
  if (!preview || Date.now() - preview.at > PREVIEW_MS) throw new Error("Cet aperçu a expiré : rouvre l'équipe pour l'installer.");
  previews.delete(previewId);
  return installTeamFile(preview.team, preview.imported, deps);
}

// ---------------------------------------------------------------- Partager

/** Une clé libre pour chaque agent : celle de l'équipe d'où il vient, sinon tirée de son prénom. */
function keysOf(agents: Agent[], teamId: string | undefined): Map<string, string> {
  const keys = new Map<string, string>();
  const taken = new Set(["orion"]);
  for (const agent of agents) {
    const wanted = (agent.template && agent.template.id === teamId ? agent.template.key : slugify(agent.name)) || "agent";
    let key = wanted;
    for (let n = 2; taken.has(key); n++) key = `${wanted.slice(0, 29)}-${n}`;
    taken.add(key);
    keys.set(agent.id, key);
  }
  return keys;
}

/** L'équipe d'un groupe, avant les retraits : ses agents (sans Orion), le groupe, les routines de ses membres. */
function teamOfGroup(groupId: string): { team: TeamFile; suggested: TeamFile["apps"] } {
  const group = getConversation(groupId);
  if (!group || group.kind !== "group") throw new Error("Ce groupe n'existe plus.");
  const members = group.agentIds.map((id) => getAgent(id)).filter((a): a is Agent => Boolean(a));
  const agents = members.filter((a) => !a.master);
  if (agents.length === 0) throw new Error("Ce groupe n'a pas d'autre agent qu'Orion : il n'y a pas d'équipe à partager.");
  if (agents.length > 8) throw new Error("Une équipe partagée a 8 agents au plus : retire des membres du groupe d'abord.");
  const origin = group.template;
  const builtin = origin ? teamById(origin.id) : undefined;
  const keys = keysOf(agents, origin?.id);
  const key = (agent: Agent) => (agent.master ? "orion" : keys.get(agent.id)!);

  // Les routines de ses agents, ou celles du groupe : leur nom, leur horaire et leur consigne, rien d'autre.
  const routines: TeamFileRoutine[] = [];
  const routineKeys = new Set<string>();
  for (const r of listRoutines()) {
    const owner = members.find((m) => m.id === r.agentId);
    if (!owner || r.trigger || r.technical || !r.prompt?.trim() || routines.length >= 10) continue;
    if (owner.master && r.conversationId !== groupId) continue;
    const schedule = teamSchedule(r.schedule);
    if (!schedule) continue;
    const base = slugify(r.name) || "routine";
    let routineKey = base;
    for (let n = 2; routineKeys.has(routineKey); n++) routineKey = `${base.slice(0, 29)}-${n}`;
    routineKeys.add(routineKey);
    routines.push({ key: routineKey, agent: key(owner), name: r.name.slice(0, 80), schedule, prompt: r.prompt.trim().slice(0, 2000) });
  }

  // La description : celle de l'équipe de la galerie, sinon qui fait quoi.
  const roles = agents.filter((a) => a.role).map((a) => `- **${a.name}** : ${a.role}`);
  const description = builtin?.description ?? [`Écris dans le groupe « ${group.title} » : le bon agent te répond.`, roles.join("\n")].filter(Boolean).join("\n\n");
  const team: TeamFile = {
    format: TEAM_FORMAT,
    version: TEAM_VERSION,
    id: origin?.id ?? (slugify(group.title, 60) || "equipe"),
    release: origin ? nextRelease(origin.release) : "1.0.0",
    name: group.title,
    tagline: builtin?.tagline ?? "",
    description,
    ...(group.brief ? { brief: group.brief } : {}),
    agents: agents.map((a) => ({ key: key(a), name: a.name, role: a.role, instructions: a.instructions, color: a.color })),
    group: { name: group.title, members: members.map(key), mode: group.mode ?? "round", maxTurns: group.maxTurns ?? 6 },
    routines,
    apps: [],
  };
  return { team, suggested: builtin?.apps.map(({ toolkit, name, why, optional }) => ({ toolkit, name, why, ...(optional ? { optional } : {}) })) ?? [] };
}

export function exportPreview(groupId: string): TeamExportPreview {
  const { team, suggested } = teamOfGroup(groupId);
  return {
    team,
    findings: teamFindings(team),
    apps: suggested.map((app) => ({ toolkit: app.toolkit, name: app.name ?? app.toolkit, why: app.why, ...(app.optional ? { optional: true } : {}), checked: true })),
  };
}

export async function exportTeam(groupId: string, choices: TeamExportChoices): Promise<{ saved: string | null }> {
  const { team, suggested } = teamOfGroup(groupId);
  const chosen = [...new Set(choices.apps)].filter((toolkit) => /^[a-z0-9_]{1,40}$/.test(toolkit)).slice(0, 10);
  const apps = chosen.map((toolkit) => suggested.find((a) => a.toolkit === toolkit) ?? { toolkit, why: "" });
  const text = serializeTeamFile({ ...redactTeam(team, choices.keep), apps });
  // Un fichier qu'on ne relit pas n'est pas écrit.
  try {
    parseTeamFile(text);
  } catch (e) {
    throw new Error(`Le fichier n'a pas pu être préparé : ${(e as Error).message}`);
  }
  return { saved: await saveDownload(teamFileName(team.name), new TextEncoder().encode(text)) };
}
