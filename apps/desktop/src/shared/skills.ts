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
export const LEARN_TEXT = "Apprends à refaire ça, pour la prochaine fois.";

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
export const LEARN_NOTE = `Le bouton « Apprendre ceci » sous une de tes réponses t'envoie « ${LEARN_TEXT} », en réponse à elle : reprends ce que tu as fait pour cette réponse-là (les sites, les pages, l'ordre des étapes, ce qui a coincé et comment tu t'en es sorti), puis propose le savoir-faire en une phrase et le bloc « orion-skill ». Écris une méthode générale, qu'on peut suivre une autre fois pour une autre demande du même genre, pas le récit de cette conversation : ce qui ne vaut que pour cette fois (noms, dates, montants, numéros, adresses) n'y est pas, ou seulement comme exemple. Si un de tes savoir-faire couvre déjà cette démarche, dis-le en une phrase au lieu d'en proposer un autre.`;

/** Après « Mettre à jour » : « « Facture pro » est à jour. », « 3 savoir-faire sont à jour. », et ce qui n'a pas pu l'être. */
export function updatedNotice(updates: Pick<SkillUpdate, "name" | "title">[], updated: string[], left: string[]): string {
  const title = (name: string) => updates.find((u) => u.name === name)?.title ?? name;
  const done = updated.length === 0 ? "" : updated.length === 1 ? `« ${title(updated[0])} » est à jour.` : `${updated.length} savoir-faire sont à jour.`;
  const rest = left.length === 0 ? "" : left.length === 1 ? `« ${title(left[0])} » n'a pas pu être mis à jour.` : `${left.length} n'ont pas pu être mis à jour.`;
  return [done, rest].filter(Boolean).join(" ") || "Tes savoir-faire sont à jour.";
}
