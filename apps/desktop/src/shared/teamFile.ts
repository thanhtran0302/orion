/**
 * Le fichier d'une équipe (ticket 18) : « Recherche d'emploi.orion.md », un en-tête YAML (les agents, le groupe, les
 * routines, les applications), puis un corps Markdown lisible par n'importe qui (la description, et « ## Consignes
 * partagées »). Les clés reprennent les blocs ```orion-agent``` et ```orion-group``` : `name`, `role`, `instructions`,
 * `color`, `members`, `mode`.
 *
 * Le seul point de validation : l'import (main/teams.ts), l'export (le fichier est relu avant d'être écrit) et les
 * tests de la galerie passent tous par `parseTeamFile`. Un fichier n'est pas fiable : il est lu sans alias ni balises
 * (pas de bombe à alias), sa taille est bornée, chaque champ a sa limite (celles des fiches d'agent et des groupes), et
 * un champ inconnu est ignoré. Le format n'a aucun champ pour les conversations, la mémoire des agents, les documents,
 * les comptes connectés, le profil dédié et sa clé, les préférences ou les identifiants internes.
 */
import { Cron } from "croner";
import { parseDocument, stringify } from "yaml";
import { AGENT_COLORS, type AgentColor, type GroupMode, type RoutineSchedule } from "./types";
import type { Team } from "./teams";
import { excerptOf, findSensitive, redactText, SENSITIVE_LABEL, watchPoints, type Sensitive } from "./redact";

export const TEAM_FORMAT = "orion.equipe";
export const TEAM_VERSION = 1;
/** 128 Ko : une équipe de 8 agents aux missions pleines tient en moins de 50 Ko. */
export const TEAM_FILE_MAX_BYTES = 128 * 1024;
export const TEAM_FILE_EXTENSION = ".orion.md";

/** Un horaire de routine. Les jours vont de 1 (lundi) à 7 (dimanche) ; `cron` : minute, heure, jour, mois, jour de la semaine. */
export type TeamSchedule =
  | { kind: "daily"; time: string; weekdays?: number[] }
  | { kind: "weekly"; day: number; time: string }
  | { kind: "interval"; minutes: number }
  | { kind: "cron"; expr: string };

export type TeamFileAgent = { key: string; name: string; role: string; instructions: string; color: AgentColor };
/** `members` : des `key` d'agents du fichier, et `orion` pour l'agent maître de celui qui installe. */
export type TeamFileGroup = { name: string; members: string[]; mode: GroupMode; maxTurns: number };
export type TeamFileRoutine = { key: string; agent: string; name: string; schedule: TeamSchedule; prompt: string };
/** `name` : en secours, si le catalogue du serveur ne la connaît pas. */
export type TeamFileApp = { toolkit: string; name?: string; why: string; optional?: boolean };

export type TeamFile = {
  format: typeof TEAM_FORMAT;
  version: typeof TEAM_VERSION;
  id: string;
  release: string;
  name: string;
  tagline: string;
  category?: string;
  /** Le corps, sans son titre ni la section des consignes (Markdown). */
  description: string;
  /** « ## Consignes partagées » : tous les membres du groupe les reçoivent. */
  brief?: string;
  agents: TeamFileAgent[];
  group?: TeamFileGroup;
  routines: TeamFileRoutine[];
  apps: TeamFileApp[];
};

/** Un fichier refusé : le message s'affiche tel quel. */
export class TeamFileError extends Error {}

const NEWER = "Ce fichier vient d'une version plus récente d'Orion. Mets Orion à jour, puis réessaie.";
const BRIEF_HEADING = "Consignes partagées";

const fail = (message: string): never => {
  throw new TeamFileError(message);
};

/** « 4 000 ». */
const count = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** Sans caractères de contrôle ni d'inversion du sens du texte (de quoi cacher un passage à l'écran de revue). */
const scrub = (text: string) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‎‏‪-‮⁦-⁩]/g, "");

function text(value: unknown, max: number, what: string, options: { required?: boolean; multiline?: boolean } = {}): string {
  if (value === undefined || value === null) return options.required ? fail(`${what} manque.`) : "";
  if (typeof value !== "string" && typeof value !== "number") fail(`${what} n'est pas un texte.`);
  const raw = scrub(String(value).replace(/\r\n?/g, "\n"));
  const clean = options.multiline ? raw.trim() : raw.trim().replace(/\s+/g, " ");
  if (options.required && !clean) fail(`${what} est vide.`);
  if (clean.length > max) fail(`${what} dépasse ${count(max)} caractères.`);
  return clean;
}

const KEY = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const TEAM_ID = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

/** « Recherche d'emploi » → « recherche-d-emploi ». */
export function slugify(name: string, max = 32): string {
  return name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, max)
    .replace(/^-+|-+$/g, "");
}

const record = (value: unknown, what: string): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : fail(`${what} est mal écrit.`);

const list = (value: unknown, what: string): unknown[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value : fail(`${what} doit être une liste.`));

// ---------------------------------------------------------------- Lire

/** Lit et valide un fichier d'équipe. Refusé (TeamFileError, une phrase prête à afficher) s'il ne passe pas. */
export function parseTeamFile(source: string): TeamFile {
  if (new TextEncoder().encode(source).length > TEAM_FILE_MAX_BYTES) fail("Ce fichier est trop gros pour une équipe (128 Ko au plus).");
  const { front, body, offset } = split(source);
  const doc = parseDocument(front, { schema: "core", uniqueKeys: true, merge: false, strict: true });
  if (doc.errors.length) {
    const line = doc.errors[0].linePos?.[0]?.line;
    fail(`L'en-tête de ce fichier est mal écrit${line ? ` (ligne ${line + offset})` : ""}.`);
  }
  if (doc.warnings.length) fail("L'en-tête de ce fichier contient des balises qu'Orion ne lit pas.");
  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: 0 });
  } catch {
    fail("L'en-tête de ce fichier utilise des renvois (alias) : Orion ne les lit pas.");
  }
  const top = record(raw, "L'en-tête de ce fichier");
  if (top.format !== TEAM_FORMAT) fail("Ce fichier n'est pas une équipe d'Orion.");
  if (typeof top.version !== "number" || !Number.isInteger(top.version) || top.version < 1) fail("Ce fichier n'a pas de version lisible.");
  if ((top.version as number) > TEAM_VERSION) fail(NEWER);

  const name = text(top.name, 60, "Le nom de l'équipe", { required: true });
  const id = top.id === undefined ? slugify(name, 60) || "equipe" : text(top.id, 60, "L'identifiant de l'équipe");
  if (!TEAM_ID.test(id)) fail("L'identifiant de l'équipe ne doit avoir que des minuscules, des chiffres et des tirets.");
  const release = top.release === undefined ? "1.0.0" : text(top.release, 20, "La version de l'équipe");
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(release)) fail("La version de l'équipe s'écrit comme 1.0.0.");
  const category = text(top.category, 40, "La catégorie de l'équipe");

  const agents = parseAgents(top.agents);
  const keys = new Set(agents.map((a) => a.key));
  const group = top.group === undefined || top.group === null ? undefined : parseGroup(top.group, keys);
  const routines = parseRoutines(top.routines, keys);
  const apps = parseApps(top.apps);
  const { description, brief } = parseBody(body);

  return {
    format: TEAM_FORMAT,
    version: TEAM_VERSION,
    id,
    release,
    name,
    tagline: text(top.tagline, 200, "La phrase de l'équipe"),
    ...(category ? { category } : {}),
    description: text(description, 4000, "La description de l'équipe", { multiline: true }),
    ...(brief ? { brief: text(brief, 4000, "Les consignes partagées", { multiline: true }) } : {}),
    agents,
    ...(group ? { group } : {}),
    routines,
    apps,
  };
}

/** L'en-tête entre deux lignes « --- », puis le corps. `offset` : la ligne où commence l'en-tête, pour les erreurs. */
function split(source: string): { front: string; body: string; offset: number } {
  const text = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const match = /^(\s*\n)?---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/.exec(text);
  if (!match) return fail("Ce fichier n'est pas une équipe d'Orion : il lui manque son en-tête.");
  return { front: match[2] ?? "", body: text.slice(match[0].length), offset: 1 + (match[1] ? match[1].split("\n").length - 1 : 0) };
}

/** Le corps : sans son titre (« # Recherche d'emploi »), la description, puis « ## Consignes partagées ». */
function parseBody(body: string): { description: string; brief?: string } {
  const lines = body.split("\n");
  let start = 0;
  while (start < lines.length && !lines[start].trim()) start++;
  if (/^#\s/.test(lines[start] ?? "")) start++;
  const rest = lines.slice(start);
  const at = rest.findIndex((line) => /^##\s+consignes partag[ée]es\s*:?\s*$/i.test(line.trim()));
  if (at === -1) return { description: rest.join("\n").trim() };
  const after = rest.slice(at + 1);
  const end = after.findIndex((line) => /^#{1,2}\s/.test(line));
  const brief = (end === -1 ? after : after.slice(0, end)).join("\n").trim();
  const description = [...rest.slice(0, at), ...(end === -1 ? [] : after.slice(end))].join("\n").trim();
  return { description, ...(brief ? { brief } : {}) };
}

function parseAgents(value: unknown): TeamFileAgent[] {
  const items = list(value, "La liste des agents");
  if (items.length < 1 || items.length > 8) fail("Une équipe a de 1 à 8 agents.");
  const seen = new Set<string>();
  return items.map((item, i) => {
    const raw = record(item, `L'agent n° ${i + 1}`);
    const name = text(raw.name, 32, `Le prénom de l'agent n° ${i + 1}`, { required: true });
    const key = raw.key === undefined ? slugify(name) : text(raw.key, 32, `La clé de ${name}`);
    if (!KEY.test(key)) fail(`La clé de ${name} ne doit avoir que des minuscules, des chiffres et des tirets.`);
    if (key === "orion") fail("« orion » désigne ton agent principal : un agent du fichier ne peut pas s'appeler ainsi.");
    if (seen.has(key)) fail(`Deux agents ont la même clé « ${key} ».`);
    seen.add(key);
    const color = AGENT_COLORS.includes(raw.color as AgentColor) ? (raw.color as AgentColor) : "blue";
    return { key, name, role: text(raw.role, 140, `Le rôle de ${name}`), instructions: text(raw.instructions, 4000, `La mission de ${name}`, { multiline: true }), color };
  });
}

function parseGroup(value: unknown, keys: Set<string>): TeamFileGroup {
  const raw = record(value, "Le groupe");
  const name = text(raw.name, 40, "Le nom du groupe", { required: true });
  const members: string[] = [];
  for (const m of list(raw.members, "Les membres du groupe")) {
    const key = text(m, 32, "Un membre du groupe");
    if (key !== "orion" && !keys.has(key)) fail(`Le groupe cite « ${key} », qui n'est pas un agent de ce fichier.`);
    if (!members.includes(key)) members.push(key);
  }
  if (members.length < 2) fail("Un groupe réunit au moins deux agents.");
  const maxTurns = raw.maxTurns === undefined ? 6 : raw.maxTurns;
  if (typeof maxTurns !== "number" || !Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 12) fail("Le nombre de réponses du groupe va de 1 à 12.");
  return { name, members, mode: raw.mode === "mentions" ? "mentions" : "round", maxTurns: maxTurns as number };
}

function parseRoutines(value: unknown, keys: Set<string>): TeamFileRoutine[] {
  const items = list(value, "La liste des routines");
  if (items.length > 10) fail("Une équipe a 10 routines au plus.");
  const seen = new Set<string>();
  return items.map((item, i) => {
    const raw = record(item, `La routine n° ${i + 1}`);
    const name = text(raw.name, 80, `Le nom de la routine n° ${i + 1}`, { required: true });
    const key = raw.key === undefined ? slugify(name) || `routine-${i + 1}` : text(raw.key, 32, `La clé de la routine « ${name} »`);
    if (!KEY.test(key)) fail(`La clé de la routine « ${name} » ne doit avoir que des minuscules, des chiffres et des tirets.`);
    if (seen.has(key)) fail(`Deux routines ont la même clé « ${key} ».`);
    seen.add(key);
    const agent = text(raw.agent, 32, `L'agent de la routine « ${name} »`, { required: true });
    if (agent !== "orion" && !keys.has(agent)) fail(`La routine « ${name} » est confiée à « ${agent} », qui n'est pas un agent de ce fichier.`);
    const schedule = parseSchedule(raw.schedule) ?? fail(`L'horaire de la routine « ${name} » est illisible.`);
    return { key, agent, name, schedule, prompt: text(raw.prompt, 2000, `La consigne de la routine « ${name} »`, { required: true, multiline: true }) };
  });
}

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const day = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 7 ? value : null);

function parseSchedule(value: unknown): TeamSchedule | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const time = typeof raw.time === "string" && TIME.test(raw.time.trim()) ? raw.time.trim() : null;
  switch (raw.kind) {
    case "daily": {
      if (!time) return null;
      if (raw.weekdays === undefined) return { kind: "daily", time };
      if (!Array.isArray(raw.weekdays) || raw.weekdays.length === 0) return null;
      const days = raw.weekdays.map(day);
      if (days.some((d) => d === null)) return null;
      return { kind: "daily", time, weekdays: [...new Set(days as number[])].sort((a, b) => a - b) };
    }
    case "weekly": {
      const d = day(raw.day);
      return time && d ? { kind: "weekly", day: d, time } : null;
    }
    case "interval":
      return typeof raw.minutes === "number" && Number.isInteger(raw.minutes) && raw.minutes >= 30 && raw.minutes <= 1440 ? { kind: "interval", minutes: raw.minutes } : null;
    case "cron":
      return typeof raw.expr === "string" && cronValid(raw.expr.trim()) ? { kind: "cron", expr: raw.expr.trim().replace(/\s+/g, " ") } : null;
    default:
      return null;
  }
}

/** Cinq champs (minute, heure, jour, mois, jour de la semaine), que les routines savent lire. */
function cronValid(expr: string): boolean {
  const fields = expr.split(/\s+/);
  if (expr.length > 100 || fields.length !== 5 || fields.some((f) => !/^[\d*,/-]+$/.test(f))) return false;
  try {
    new Cron(expr, { paused: true }).stop();
    return true;
  } catch {
    return false;
  }
}

function parseApps(value: unknown): TeamFileApp[] {
  const items = list(value, "La liste des applications");
  if (items.length > 10) fail("Une équipe demande 10 applications au plus.");
  const apps: TeamFileApp[] = [];
  for (const [i, item] of items.entries()) {
    const raw = record(item, `L'application n° ${i + 1}`);
    const toolkit = text(raw.toolkit, 40, `L'application n° ${i + 1}`, { required: true });
    if (!/^[a-z0-9_]+$/.test(toolkit)) fail(`« ${toolkit} » n'est pas un nom d'application valide.`);
    if (apps.some((a) => a.toolkit === toolkit)) continue;
    const name = text(raw.name, 40, `Le nom de l'application « ${toolkit} »`);
    apps.push({ toolkit, ...(name ? { name } : {}), why: text(raw.why, 200, `La raison de l'application « ${toolkit} »`), ...(raw.optional === true ? { optional: true } : {}) });
  }
  return apps;
}

// ---------------------------------------------------------------- Écrire

/** Le fichier d'une équipe. À relire avec `parseTeamFile` avant de l'écrire : un fichier qu'on ne relit pas n'est pas écrit. */
export function serializeTeamFile(team: TeamFile): string {
  const front = {
    format: TEAM_FORMAT,
    version: TEAM_VERSION,
    id: team.id,
    release: team.release,
    name: team.name,
    ...(team.tagline ? { tagline: team.tagline } : {}),
    ...(team.category ? { category: team.category } : {}),
    agents: team.agents.map(({ key, name, role, color, instructions }) => ({ key, name, role, color, instructions })),
    ...(team.group ? { group: { name: team.group.name, members: team.group.members, mode: team.group.mode, maxTurns: team.group.maxTurns } } : {}),
    ...(team.routines.length ? { routines: team.routines.map(({ key, agent, name, schedule, prompt }) => ({ key, agent, name, schedule, prompt })) } : {}),
    ...(team.apps.length ? { apps: team.apps.map(({ toolkit, name, why, optional }) => ({ toolkit, ...(name ? { name } : {}), ...(why ? { why } : {}), ...(optional ? { optional } : {}) })) } : {}),
  };
  // Un titre dans les consignes (« ## Ton ») fermerait la section à la relecture, et la suite partirait dans la
  // description : il descend d'un niveau (« ### Ton »).
  const brief = team.brief?.replace(/^#{1,2}(\s)/gm, "###$1");
  const body = [`# ${team.name}`, team.description, brief ? `## ${BRIEF_HEADING}\n\n${brief}` : ""].filter(Boolean).join("\n\n");
  return `---\n${stringify(front, { lineWidth: 0 })}---\n\n${body}\n`;
}

/** Partager une équipe venue d'un fichier : la version suivante (« 1.0.0 » → « 1.0.1 »), le même identifiant. */
export function nextRelease(release: string): string {
  return /^\d+\.\d+\.\d+$/.test(release) ? release.replace(/(\d+)$/, (n) => String(Number(n) + 1)) : "1.0.0";
}

/** « Recherche d'emploi.orion.md » : sans les caractères qu'un système de fichiers refuse. */
export function teamFileName(name: string): string {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001F]/g, " ").replace(/\s+/g, " ").replace(/^\.+/, "").trim().slice(0, 60);
  return `${clean || "Équipe"}${TEAM_FILE_EXTENSION}`;
}

// ---------------------------------------------------------------- Les routines

/** L'horaire, comme les routines le lisent (cron : 0 = dimanche). */
export function routineSchedule(schedule: TeamSchedule): RoutineSchedule {
  if (schedule.kind === "cron") return { kind: "cron", expr: schedule.expr };
  if (schedule.kind === "interval") return { kind: "interval", minutes: schedule.minutes };
  const [hour, minute] = schedule.time.split(":").map(Number);
  const days = schedule.kind === "weekly" ? [schedule.day] : (schedule.weekdays ?? []);
  const dow = days.length ? [...new Set(days.map((d) => d % 7))].sort((a, b) => a - b).join(",") : "*";
  return { kind: "cron", expr: `${minute} ${hour} * * ${dow}` };
}

/** Une routine d'ici, pour un fichier : « une fois » ne se partage pas, un intervalle trop court non plus. */
export function teamSchedule(schedule: RoutineSchedule | null): TeamSchedule | null {
  if (!schedule || schedule.kind === "once") return null;
  if (schedule.kind === "interval") return schedule.minutes >= 30 && schedule.minutes <= 1440 ? { kind: "interval", minutes: schedule.minutes } : null;
  const expr = schedule.expr.trim().replace(/\s+/g, " ");
  return cronValid(expr) ? { kind: "cron", expr } : null;
}

// ---------------------------------------------------------------- La galerie

/** Une équipe de la galerie (shared/teams.ts), au format des fichiers. */
export function teamFileOf(team: Team): TeamFile {
  return {
    format: TEAM_FORMAT,
    version: TEAM_VERSION,
    id: team.id,
    release: "1.0.0",
    name: team.name,
    tagline: team.tagline,
    description: team.description,
    ...(team.brief ? { brief: team.brief } : {}),
    agents: team.agents.map(({ key, name, role, instructions, color }) => ({ key, name, role, instructions, color })),
    group: { ...team.group, members: [...team.group.members] },
    routines: team.routines.map(({ key, agent, name, cron, prompt }) => ({ key, agent, name, schedule: { kind: "cron", expr: cron }, prompt })),
    apps: team.apps.map(({ toolkit, name, why, optional }) => ({ toolkit, name, why, ...(optional ? { optional } : {}) })),
  };
}

// ---------------------------------------------------------------- Relire avant d'installer, relire avant de partager

/** Un passage à regarder dans un fichier reçu. `part` : `agent:<clé>`, `brief`, `routine:<clé>` ou `description`. */
export type TeamWarning = { part: string; text: string };

/** Les textes d'une équipe qui deviennent des consignes ou s'affichent : où ils sont, et comment on les nomme. */
function texts(team: TeamFile): { part: string; field: string; subject: string; label: string; text: string }[] {
  return [
    { part: "description", field: "description", subject: "Cette description", label: "Description", text: team.description },
    ...team.agents.flatMap((a) => [
      { part: `agent:${a.key}`, field: "role", subject: "Ce rôle", label: `Rôle de ${a.name}`, text: a.role },
      { part: `agent:${a.key}`, field: "instructions", subject: "Cette mission", label: `Mission de ${a.name}`, text: a.instructions },
    ]),
    ...(team.brief ? [{ part: "brief", field: "brief", subject: "Ces consignes", label: "Consignes partagées", text: team.brief }] : []),
    ...team.routines.map((r) => ({ part: `routine:${r.key}`, field: "prompt", subject: "Cette routine", label: `Routine « ${r.name} »`, text: r.prompt })),
  ];
}

/** Ce qu'il faut regarder dans un fichier qui ne vient pas d'Orion : une adresse, un lien, une tournure à risque. */
export function teamWarnings(team: TeamFile): TeamWarning[] {
  const warnings: TeamWarning[] = [];
  for (const { part, subject, text: content } of texts(team)) {
    const verb = subject === "Ces consignes" ? "contiennent" : "contient";
    for (const point of watchPoints(content)) {
      const what =
        point.kind === "email"
          ? `une adresse e-mail (${point.value}) : vérifie que c'est normal.`
          : point.kind === "phone"
            ? `un numéro de téléphone (${point.value}) : vérifie que c'est normal.`
            : point.kind === "link"
              ? `un lien (${point.value.length > 60 ? `${point.value.slice(0, 60)}…` : point.value}).`
              : `« ${point.value} » : vérifie ce qui partirait, et vers qui.`;
      warnings.push({ part, text: `${subject} ${verb} ${what}` });
    }
  }
  return warnings;
}

/**
 * Un passage à vérifier avant de partager : un secret (toujours retiré) ou une donnée personnelle (retirée sauf si on
 * la garde). `id` : de quoi dire « Garder » à l'export.
 */
export type TeamFinding = { id: string; label: string; kind: string; excerpt: string; secret: boolean };

/** Une application qu'on peut mettre dans le fichier : cochée d'avance si l'équipe d'origine la demandait. */
export type TeamExportApp = { toolkit: string; name: string; why: string; optional?: boolean; checked: boolean };

/** L'écran « Ce que contient le fichier » : l'équipe avant les retraits, ce qu'il faut vérifier, les applications à cocher. */
export type TeamExportPreview = { team: TeamFile; findings: TeamFinding[]; apps: TeamExportApp[] };

type Located = { id: string; label: string; item: Sensitive };

function locate(team: TeamFile): Located[] {
  return texts(team).flatMap(({ part, field, label, text: content }) =>
    findSensitive(content).map((item, i) => ({ id: `${part}:${field}:${i}`, label, item })),
  );
}

export function teamFindings(team: TeamFile): TeamFinding[] {
  return locate(team).map(({ id, label, item }) => ({ id, label, kind: SENSITIVE_LABEL[item.kind], excerpt: excerptOf(item), secret: item.secret }));
}

/** L'équipe telle qu'elle partira : chaque secret retiré, et chaque donnée personnelle sauf celles de `keep`. */
export function redactTeam(team: TeamFile, keep: string[]): TeamFile {
  const kept = new Set(keep);
  const clean = (part: string, field: string, content: string) => redactText(content, findSensitive(content), (_, i) => kept.has(`${part}:${field}:${i}`));
  return {
    ...team,
    description: clean("description", "description", team.description),
    ...(team.brief ? { brief: clean("brief", "brief", team.brief) } : {}),
    agents: team.agents.map((a) => ({ ...a, role: clean(`agent:${a.key}`, "role", a.role), instructions: clean(`agent:${a.key}`, "instructions", a.instructions) })),
    routines: team.routines.map((r) => ({ ...r, prompt: clean(`routine:${r.key}`, "prompt", r.prompt) })),
  };
}
