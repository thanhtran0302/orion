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
export const ofName = (name: string) => (/^[aeiouyàâäéèêëîïôöûüh]/i.test(name) ? `d'${name}` : `de ${name}`);

/** Au plus autant de caractères de leçons dans la consigne (20 leçons courtes y tiennent). */
const NOTES_CHARS = 6000;

export const LESSON_HOWTO =
  'Quand l\'utilisateur te corrige (un fait ou un chiffre faux, une demande mal comprise, une mauvaise façon de faire, une étape oubliée), ou qu\'un outil te montre que tu t\'étais trompé et que tu as dû t\'y reprendre : corrige d\'abord. Puis, si l\'erreur pourrait se reproduire, propose une leçon à la fin de ta réponse : un bloc de code de langage « orion-lesson » contenant uniquement {"erreur": "ce que tu as fait, une phrase à la première personne (J\'ai donné le prix TTC au lieu du HT.)", "pourquoi": "pourquoi c\'était faux, une phrase qui lui parle", "lecon": "ce que tu feras désormais, une règle courte et générale à la première personne (Pour un devis, je donne d\'abord le HT.)", "savoir_faire": "le nom entre crochets d\'un de tes savoir-faire si la leçon le concerne, sinon rien"}. Une leçon par erreur, au plus une par réponse. Pas pour une préférence de ton ou de goût (elle va dans ta mémoire), ni pour un détail qui ne reviendra pas. Jamais de mot de passe, de code ni de numéro. L\'app l\'affiche en carte : il choisit de la retenir. Ne dis pas qu\'elle est retenue.';

/**
 * Pour la consigne d'un agent : ses leçons gardées, les plus récentes d'abord, sauf celles d'un savoir-faire qu'il a
 * (`held` : elles arrivent avec sa méthode, par skill_read), puis comment en proposer une.
 */
export function lessonNotesFor(agentId: string, lessons: Lesson[], held: Set<string>): string[] {
  const own = lessons.filter((l) => l.agentId === agentId && l.state === "kept" && !(l.skill && held.has(l.skill))).sort((a, b) => b.createdAt - a.createdAt);
  const lines: string[] = [];
  let used = 0;
  for (const l of own) {
    const line = `- « ${l.rule} » (après : « ${l.mistake}${l.why ? ` ${l.why}` : ""} »)`;
    if (used + line.length > NOTES_CHARS) break;
    lines.push(line);
    used += line.length;
  }
  return [
    lines.length
      ? `Ton carnet d'erreurs : les règles que tu t'es données après t'être trompé avec l'utilisateur, qu'il a validées. Elles passent avant tes habitudes : applique-les sans les rappeler.\n${lines.join("\n")}`
      : "",
    LESSON_HOWTO,
  ];
}
