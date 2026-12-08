/**
 * Le carnet d'erreurs de tes agents (apps/sync/src/lessons.ts) : une leçon par erreur, « ce que j'ai fait, pourquoi
 * c'était faux, ce que je fais désormais ». Rien n'y entre sans ton accord.
 *
 * - Les fiches arrivent par la synchro (sorte `lesson`) et sont gardées ici (userData/lessons.json). Seul le service
 *   les écrit : l'app lui demande de retenir, garder ou oublier, et range tout de suite la fiche qu'il renvoie.
 * - Quand tu corriges un agent, il propose une leçon (bloc ```orion-lesson```), que tu retiens d'un clic. La nuit, le
 *   rêve de nuit en propose pour les corrections restées sans leçon : la page Aujourd'hui et la fiche de l'agent
 *   (onglet Mémoire) les montrent, avec « Oui » et « Non merci ».
 * - Chaque tâche d'un agent emporte ses leçons gardées (`lessonNotes`, persona.ts). Celles d'un savoir-faire qu'il a
 *   arrivent avec sa méthode, par l'outil skill_read du serveur : la consigne reste courte.
 * - Sans le service (ou avec un service d'avant 0.38.0), rien ne change.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lessonNotesFor } from "../shared/lessons";
import type { Agent, Lesson, LessonDraft } from "../shared/types";
import { skillsOf } from "./skills";
import { fetchService, serviceHas } from "./sync";

const file = () => join(app.getPath("userData"), "lessons.json");
let store: Record<string, Lesson> | null = null;
const listeners = new Set<(list: Lesson[]) => void>();

function load(): Record<string, Lesson> {
  if (!store) {
    try {
      store = JSON.parse(readFileSync(file(), "utf8")) as Record<string, Lesson>;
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
  const list = listLessons();
  for (const listener of listeners) listener(list);
}

/** L'interface suit le carnet (`orion:lessons`). */
export function onLessons(listener: (list: Lesson[]) => void): void {
  listeners.add(listener);
}

/** Le serveur tient le carnet d'erreurs (Orion Sync 0.38.0). */
export function lessonsAvailable(): boolean {
  return serviceHas("lessons");
}

/** Toutes les leçons, proposées et gardées, les plus récentes d'abord. Vide si le serveur n'en tient pas. */
export function listLessons(): Lesson[] {
  if (!lessonsAvailable()) return [];
  return Object.values(load()).sort((a, b) => b.createdAt - a.createdAt);
}

/** Ce que la fiche du service contient et que l'app garde. */
function shape(data: Lesson): Lesson {
  const { id, agentId, mistake, why, rule, skill, state, source, conversationId, createdAt } = data;
  return { id, agentId, mistake, why: why ?? "", rule, skill: skill ?? null, state, source, conversationId: conversationId ?? null, createdAt };
}

/** Synchro : une fiche nouvelle ou modifiée. Renvoie true si elle a changé ici. */
export function putLesson(data: Lesson): boolean {
  const lesson = shape(data);
  const before = load()[lesson.id];
  if (before && JSON.stringify(before) === JSON.stringify(lesson)) return false;
  load()[lesson.id] = lesson;
  save();
  return true;
}

/** Synchro : une fiche supprimée. */
export function dropLesson(id: string): boolean {
  if (!(id in load())) return false;
  delete load()[id];
  save();
  return true;
}

/** Un autre serveur : son carnet n'est pas celui de l'ancien. */
export function clearLessons(): void {
  store = {};
  save();
}

// ---------------------------------------------------------------- Le service

async function call<T>(path: string, method: string, body?: unknown): Promise<T> {
  if (!lessonsAvailable()) throw new Error("Your server doesn't have a mistakes notebook yet. Its Orion service needs to be updated.");
  let res: Response;
  try {
    res = await fetchService(path, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("Your server isn't responding. Check your internet connection.");
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!res.ok || !data) throw new Error(data?.error?.message ?? "The mistakes notebook isn't responding right now. Try again in a moment.");
  return data;
}

/** « Retenir » sur la carte d'une leçon proposée dans la conversation. */
export async function createLesson(draft: LessonDraft): Promise<Lesson> {
  const { lesson } = await call<{ lesson: Lesson }>("/lessons", "POST", draft);
  putLesson(lesson);
  return shape(lesson);
}

/** « Oui » sur une leçon proposée la nuit. */
export async function keepLesson(id: string): Promise<Lesson> {
  const { lesson } = await call<{ lesson: Lesson }>(`/lessons/${encodeURIComponent(id)}/keep`, "POST", {});
  putLesson({ ...lesson, id });
  return shape({ ...lesson, id });
}

/** « Non merci » sur une leçon proposée, ou « Oublier » une leçon gardée : elle ne revient plus. */
export async function forgetLesson(id: string): Promise<void> {
  try {
    await call(`/lessons/${encodeURIComponent(id)}`, "DELETE");
  } catch (e) {
    // Déjà partie (un autre appareil, la nuit suivante) : c'est ce qu'on voulait.
    if (!/n'est plus dans le carnet|no longer in the notebook/.test((e as Error).message)) throw e;
  }
  dropLesson(id);
}

/** L'agent est supprimé : son carnet part avec lui, sur le serveur aussi. */
export function forgetLessonsOf(agentId: string): void {
  for (const l of Object.values(load())) if (l.agentId === agentId) void forgetLesson(l.id).catch(() => {});
}

// ---------------------------------------------------------------- La consigne des agents

/** Pour la consigne d'un agent (persona.ts) : ses leçons gardées, et comment en proposer une. Rien sans le carnet du serveur. */
export function lessonNotes(agent: Agent | undefined): string[] {
  if (!agent || !lessonsAvailable()) return [];
  return lessonNotesFor(agent.id, Object.values(load()), new Set(skillsOf(agent).map((s) => s.name)));
}
