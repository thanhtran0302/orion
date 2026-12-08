/**
 * Les savoir-faire, ce qui se teste sans l'app (ticket #22).
 *
 * « Apprendre ceci » sous une réponse d'agent : l'utilisateur lui demande d'écrire, pour la prochaine fois, la méthode
 * qu'il vient de suivre. Le toucher envoie un message visible, en réponse à cette bulle ; l'agent répond par un bloc
 * ```orion-skill``` (sa consigne le lui dit, `LEARN_NOTE`), la carte « Créer le savoir-faire » que l'utilisateur
 * accepte. Rien n'est créé sans son clic : l'agent n'écrit pas ses savoir-faire lui-même.
 */
import type { ChatMessage, SkillUpdate } from "./types";

/** Le message envoyé en son nom. */
export const LEARN_TEXT = "Learn to do this again, for next time.";

/** Une démarche vaut une méthode à partir de 3 étapes faites. */
export const LEARN_MIN_STEPS = 3;

/**
 * Une réponse d'agent aboutie, faite d'au moins 3 étapes menées à bien (une page ouverte, un formulaire rempli…), qui ne
 * propose pas déjà un savoir-faire : l'action « Apprendre ceci » s'y montre.
 */
export function canLearn(m: ChatMessage): boolean {
  if (m.role !== "assistant" || m.status !== "done" || !m.text.trim() || /```orion-skill\b/.test(m.text)) return false;
  return (m.tools ?? []).filter((t) => t.status === "done").length >= LEARN_MIN_STEPS;
}

/**
 * Pour la consigne des agents (main/skills.ts, `skillNotes`) : ce que veut dire ce message. Règles d'écriture inspirées
 * de celles d'OpenMausBot (`AUTHORING_STANDARDS`, Apache-2.0), réécrites ici.
 */
export const LEARN_NOTE = `The “Learn this” button under one of your replies sends you “${LEARN_TEXT}”, as a reply to it: go over what you did for that reply (the sites, the pages, the order of the steps, what got stuck and how you got past it), then suggest the skill in one sentence and the “orion-skill” block. Write a general method that can be followed another time for another request of the same kind, not the story of this conversation: what only applies this time (names, dates, amounts, numbers, addresses) isn't in it, or only as an example. If one of your skills already covers this process, say so in one sentence instead of suggesting another one.`;

/** Après « Mettre à jour » : « « Facture pro » est à jour. », « 3 savoir-faire sont à jour. », et ce qui n'a pas pu l'être. */
export function updatedNotice(updates: Pick<SkillUpdate, "name" | "title">[], updated: string[], left: string[]): string {
  const title = (name: string) => updates.find((u) => u.name === name)?.title ?? name;
  const done = updated.length === 0 ? "" : updated.length === 1 ? `“${title(updated[0])}” is up to date.` : `${updated.length} skills are up to date.`;
  const rest = left.length === 0 ? "" : left.length === 1 ? `“${title(left[0])}” couldn't be updated.` : `${left.length} couldn't be updated.`;
  return [done, rest].filter(Boolean).join(" ") || "Your skills are up to date.";
}
