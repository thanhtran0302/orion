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
    `- Gmail inbox: ${mail.account}`,
    `- sender: ${mail.address}`,
    ...(mail.threadId ? [`- thread (thread_id): ${mail.threadId}`] : []),
    `- message (message_id): ${mail.messageId}`,
  ];
  if (draft) {
    return {
      text: `Reply to the email from ${mail.from} “${mail.subject}” with this text:\n\n${draft}`,
      note: ["The morning brief email to reply to (in this thread, to its sender only, no cc, with the user's text as is):", ...where].join("\n"),
    };
  }
  return {
    text: `Prepare a reply to the email from ${mail.from} “${mail.subject}”. Write it as a draft in Gmail, in the same thread, without sending it.`,
    note: ["The morning brief email to reply to (don't send it: a draft only, in this thread):", ...where].join("\n"),
  };
}
