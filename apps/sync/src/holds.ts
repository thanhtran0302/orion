/**
 * « stop @Léa » dans un groupe (ticket 16) : seule Léa s'arrête, les autres continuent, et elle reste en pause jusqu'à
 * ce qu'on la mentionne de nouveau, qu'on dise « reprends @Léa » ou qu'on touche « Reprendre ». « stop » seul, ou
 * « arrête tout », fait comme le bouton Stop. Les pauses vivent dans le service (groups.ts) et dans la base (fiche
 * `groupState`) : un redémarrage les garde.
 *
 * Un message n'est une consigne que s'il n'a rien d'autre que ces mots (et des politesses) : « arrête la recherche
 * @Léa » vise la recherche, c'est un message pour le groupe. Les citations et le code ne comptent pas (« il m'a dit
 * "stop @Léa" »). Les @mentions sont celles que l'app a reconnues.
 */

/** `release` vide avec `releaseAll` : « reprenez », sans mention, fait revenir tous ceux qui sont en pause. */
export type Directive = { hold: string[]; release: string[]; stopAll: boolean; releaseAll: boolean };

const STOP = new Set(["stop", "stoppe", "stopper", "arrête", "arrete", "arrêtez", "arretez", "arrête-toi", "arrete-toi", "pause", "attends", "attendez", "tais-toi", "taisez-vous", "chut", "silence"]);
const RESUME = new Set(["reprends", "reprenez", "reprendre", "reviens", "revenez", "continue", "continuez"]);
/** Ce qui peut accompagner la consigne sans en changer le sens. */
const FILLER = new Set(["tout", "toi", "vous", "maintenant", "stp", "svp", "merci", "s'il", "te", "plaît", "plait", "please", "ok", "et", "aussi", "s'te", "à", "a", "de", "parler", "tu", "peux", "pouvez"]);

/** Les citations (« … », "…", “…”, lignes qui commencent par >) et le code sont retirés : ce n'est pas une consigne. */
function unquoted(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/^\s*>.*$/gm, " ")
    .replace(/«[^»]*»/g, " ")
    .replace(/“[^”]*”/g, " ")
    .replace(/"[^"\n]*"/g, " ");
}

/**
 * La consigne d'un message, ou null pour un message ordinaire. `addressed` : les membres mentionnés (ou celui auquel le
 * message répond).
 */
export function directive(text: string, addressed: string[]): Directive | null {
  const words = unquoted(text)
    .toLowerCase()
    .replace(/[’`]/g, "'")
    // Les @mentions (l'app les a déjà reconnues) et la ponctuation.
    .replace(/@[\p{L}\p{N}_.-]+/gu, " ")
    .replace(/[!?.,;:«»"()…]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 || words.length > 6) return null;
  const stops = words.filter((w) => STOP.has(w)).length;
  const resumes = words.filter((w) => RESUME.has(w)).length;
  if (stops + resumes === 0 || words.some((w) => !STOP.has(w) && !RESUME.has(w) && !FILLER.has(w))) return null;
  if (stops && resumes) return null;
  const none = { hold: [], release: [], stopAll: false, releaseAll: false };
  if (addressed.length === 0) return stops ? { ...none, stopAll: true } : { ...none, releaseAll: true };
  return stops ? { ...none, hold: [...addressed] } : { ...none, release: [...addressed] };
}

/** `name` mentionné tel quel dans le texte (« @Léa », ou son prénom seul), comme le reconnaît l'app (orchestrator.ts). */
export function namedIn(text: string, name: string): boolean {
  const lower = text.toLowerCase();
  return [name, name.split(" ")[0]].some((n) => {
    const word = `@${n.toLowerCase()}`;
    for (let i = lower.indexOf(word); i !== -1; i = lower.indexOf(word, i + 1)) {
      const after = lower[i + word.length];
      if (after === undefined || !/[\p{L}\p{N}_-]/u.test(after)) return true;
    }
    return false;
  });
}

// ---------------------------------------------------------------- L'état des pauses d'un groupe

/**
 * Les pauses d'un groupe, dans la fiche `groupState` (id : la conversation), écrite par le service seul. Une fiche à
 * part, et pas des champs de la conversation : un appareil qui renomme le groupe réécrit toute la conversation et
 * effacerait une pause posée une seconde avant.
 * - `holds` : qui est en pause, depuis quand ; `noted` : la ligne qui explique la pause a déjà été écrite une fois.
 * - `heldMessages` : les messages adressés à un membre pendant sa pause (une réponse à son message), qu'il reçoit à son
 *   retour, les 20 derniers au plus.
 */
export type GroupState = { holds: Record<string, { at: number; noted?: boolean }>; heldMessages: Record<string, string[]> };

export const MAX_HELD_MESSAGES = 20;
/** Le texte d'un message retenu, tel que le membre le reçoit à son retour. */
const HELD_TEXT = 1000;

/** La fiche telle que la base la garde, rendue sûre (une fiche abîmée ne met personne en pause). */
export function stateOf(data: unknown): GroupState {
  const d = (data && typeof data === "object" ? data : {}) as Partial<Record<keyof GroupState, unknown>>;
  const state: GroupState = { holds: {}, heldMessages: {} };
  if (d.holds && typeof d.holds === "object") {
    for (const [id, h] of Object.entries(d.holds as Record<string, unknown>)) {
      const hold = h as { at?: unknown; noted?: unknown } | null;
      if (hold && typeof hold.at === "number") state.holds[id] = { at: hold.at, ...(hold.noted === true ? { noted: true } : {}) };
    }
  }
  if (d.heldMessages && typeof d.heldMessages === "object") {
    for (const [id, list] of Object.entries(d.heldMessages as Record<string, unknown>)) {
      const ids = Array.isArray(list) ? list.filter((m): m is string => typeof m === "string") : [];
      if (ids.length) state.heldMessages[id] = ids.slice(-MAX_HELD_MESSAGES);
    }
  }
  return state;
}

/** Retient un message pour un membre en pause : une fois, et les 20 derniers au plus. */
export function rememberHeld(state: GroupState, agentId: string, messageId: string): void {
  const list = (state.heldMessages[agentId] ?? []).filter((id) => id !== messageId);
  list.push(messageId);
  state.heldMessages[agentId] = list.slice(-MAX_HELD_MESSAGES);
}

/** Ce que le membre reçoit à son retour, avant la suite de la conversation : les messages qui l'attendaient. */
export function heldIntro(texts: string[]): string {
  if (texts.length === 0) return "";
  const lines = texts.map((t) => {
    const text = t.trim().replace(/\s+/g, " ");
    return `- « ${text.length > HELD_TEXT ? `${text.slice(0, HELD_TEXT)}…` : text} »`;
  });
  return `(Tu étais en pause, arrêté par l'utilisateur. Pendant ta pause, ces messages t'étaient adressés :)\n${lines.join("\n")}`;
}
