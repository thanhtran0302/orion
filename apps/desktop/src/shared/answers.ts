/**
 * Les réponses données par le service (enregistrement `answer`, apps/sync/src/actions.ts) : un feu vert ou une question
 * réglés depuis le bouton d'une notification, sur l'écran verrouillé d'un iPhone. L'appareil qui a la réponse en local
 * (celui qui la mène, ou un autre qui la montre) règle sa carte : « Feu vert donné depuis l'iPhone ».
 * Une réponse menée par le service (`onServer`, les groupes) n'en a pas besoin : le service l'écrit lui-même.
 */
import type { ApprovalChoice, ChatMessage, ServiceAnswer } from "./types";

const CHOICES: readonly string[] = ["once", "session", "always", "deny"] satisfies ApprovalChoice[];

/** Les données d'un enregistrement `answer` ont la forme attendue. */
export function isServiceAnswer(data: unknown): data is ServiceAnswer {
  const d = data as Record<string, unknown> | null;
  return (
    !!d &&
    typeof d === "object" &&
    typeof d.messageId === "string" &&
    typeof d.requestId === "string" &&
    typeof d.choice === "string" &&
    (d.generation === undefined || typeof d.generation === "number")
  );
}

/** Règle la demande de `message` que nomme `answer`, si elle attend encore ici. Renvoie true si le message a changé. */
export function applyAnswer(message: ChatMessage, answer: ServiceAnswer): boolean {
  if (message.id !== answer.messageId || message.onServer) return false;
  const from = { ...(answer.via ? { via: answer.via } : {}), ...(answer.deviceName ? { deviceName: answer.deviceName } : {}) };
  const sameGeneration = (generation?: number) => answer.generation === undefined || generation === undefined || generation === answer.generation;
  const approval = message.approvals?.find((a) => a.requestId === answer.requestId && sameGeneration(a.generation));
  if (approval) {
    if (approval.state === "answered" || !CHOICES.includes(answer.choice)) return false;
    // Réglée par le service lui-même (ticket 7) : le niveau de l'agent ou une autorisation.
    const by = answer.by === "trust" || answer.by === "grant" ? { by: answer.by, ...(answer.rule ? { rule: answer.rule } : {}), ...(answer.label ? { label: answer.label } : {}) } : {};
    Object.assign(approval, { state: "answered", answer: answer.choice as ApprovalChoice }, from, by);
    delete approval.error;
    return true;
  }
  const question = message.questions?.find((q) => q.requestId === answer.requestId && sameGeneration(q.generation));
  if (!question || question.state === "answered") return false;
  // Le libellé sans la marque « (Recommended) » de Hermes, comme `choiceLabel` (text.ts), tenu ici sans import.
  Object.assign(question, { state: "answered", answer: answer.choice.replace(/\s*\(Recommended\)\s*$/i, "").trim() }, from);
  delete question.error;
  return true;
}

/** Ce que dit la carte d'une demande réglée depuis l'écran verrouillé : « depuis l'iPhone », « depuis l'iPad ». */
export function answeredFrom(item: { via?: "lockscreen"; deviceName?: string }): string {
  if (item.via !== "lockscreen") return "";
  return /ipad/i.test(item.deviceName ?? "") ? " depuis l'iPad" : " depuis l'iPhone";
}
