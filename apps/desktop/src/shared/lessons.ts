/** Le carnet d'erreurs des agents (apps/sync/src/lessons.ts) : ce que l'app et l'interface en tirent, sans Electron. */
import type { Lesson } from "./types";

/** « Pour un devis, je donne d'abord le HT. » → la même leçon, écrite autrement (comme le service). */
export const lessonKey = (rule: string) =>
  rule
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** « d'Orion », « de Léa ». */
export const ofName = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/** Au plus autant de caractères de leçons dans la consigne (20 leçons courtes y tiennent). */
const NOTES_CHARS = 6000;

export const LESSON_HOWTO =
  'When the user corrects you (a wrong fact or number, a misunderstood request, a wrong way of doing something, a forgotten step), or a tool shows you that you were wrong and had to try again: fix it first. Then, if the mistake could happen again, suggest a lesson at the end of your reply: a code block in the “orion-lesson” language containing only {"erreur": "what you did, one sentence in the first person (I gave the price including tax instead of before tax.)", "pourquoi": "why it was wrong, one sentence that makes sense to them", "lecon": "what you will do from now on, a short, general rule in the first person (For a quote, I give the pre-tax price first.)", "savoir_faire": "the name in brackets of one of your skills if the lesson is about it, otherwise nothing"}. Keep these keys as they are and write the values in the user\'s language. One lesson per mistake, at most one per reply. Not for a preference in tone or taste (that goes in your memory), nor for a detail that won\'t come up again. Never a password, a code or a number. The app shows it as a card: they choose whether to keep it. Don\'t say it has been kept.';

/**
 * Pour la consigne d'un agent : ses leçons gardées, les plus récentes d'abord, sauf celles d'un savoir-faire qu'il a
 * (`held` : elles arrivent avec sa méthode, par skill_read), puis comment en proposer une.
 */
export function lessonNotesFor(agentId: string, lessons: Lesson[], held: Set<string>): string[] {
  const own = lessons.filter((l) => l.agentId === agentId && l.state === "kept" && !(l.skill && held.has(l.skill))).sort((a, b) => b.createdAt - a.createdAt);
  const lines: string[] = [];
  let used = 0;
  for (const l of own) {
    const line = `- “${l.rule}” (after: “${l.mistake}${l.why ? ` ${l.why}` : ""}”)`;
    if (used + line.length > NOTES_CHARS) break;
    lines.push(line);
    used += line.length;
  }
  return [
    lines.length
      ? `Your mistakes notebook: the rules you set yourself after getting something wrong with the user, which they approved. They come before your habits: apply them without mentioning them.\n${lines.join("\n")}`
      : "",
    LESSON_HOWTO,
  ];
}
