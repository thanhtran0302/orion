/**
 * Ce qu'Orion reçoit pour répondre à un mail du brief du matin (ticket 10) : le message affiché dans sa conversation, et
 * une note (le fil exact dans la bonne boîte), qui va à l'agent sans s'afficher. Rien ici ne touche à Electron : tout se
 * teste (test/briefText.test.ts).
 *
 * - « Préparer une réponse » : Orion écrit un brouillon dans Gmail, jamais un envoi (et un envoi serait retenu).
 * - « Répondre avec ce brouillon » (ticket #10, apps/sync/src/drafts.ts) : le brouillon qu'Orion a préparé tout seul,
 *   relu et peut-être modifié par l'utilisateur dans la page Aujourd'hui, est le texte de la réponse. Orion répond dans le
 *   même fil, à l'expéditeur seulement : l'envoi passe par les règles habituelles (« Avant que ça parte », les niveaux de
 *   confiance).
 */
import type { BriefMail } from "../shared/types";

/** Au plus ce que l'utilisateur peut envoyer comme texte de réponse. */
export const REPLY_CHARS = 5000;

/** Le texte de réponse tel que l'utilisateur l'a laissé (sans espaces autour ni lignes vides en trop), ou null s'il l'a vidé. */
export function replyText(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const clean = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean ? clean.slice(0, REPLY_CHARS) : null;
}

/** Le message pour Orion, et sa note. Avec `draft` : « Répondre avec ce brouillon ». */
export function replyRequest(mail: BriefMail, draft?: string | null): { text: string; note: string } {
  const where = [
    `- boîte Gmail : ${mail.account}`,
    `- expéditeur : ${mail.address}`,
    ...(mail.threadId ? [`- fil (thread_id) : ${mail.threadId}`] : []),
    `- message (message_id) : ${mail.messageId}`,
  ];
  if (draft) {
    return {
      text: `Réponds au mail de ${mail.from} « ${mail.subject} » avec ce texte :\n\n${draft}`,
      note: ["Le mail du brief du matin auquel répondre (dans ce fil, à son expéditeur seulement, sans copie, avec le texte de l'utilisateur tel quel) :", ...where].join("\n"),
    };
  }
  return {
    text: `Prépare une réponse au mail de ${mail.from} « ${mail.subject} ». Écris-la en brouillon dans Gmail, dans le même fil, sans l'envoyer.`,
    note: ["Le mail du brief du matin auquel répondre (ne l'envoie pas : un brouillon seulement, dans ce fil) :", ...where].join("\n"),
  };
}
