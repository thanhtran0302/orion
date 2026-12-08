/**
 * Les pauses des groupes (« stop @Léa », ticket 16 ; apps/sync/src/holds.ts et groups.ts) : ce que l'app en lit et en
 * écrit. Le service tient une fiche `groupState` par groupe, qu'il écrit seul ; l'app en tire le bandeau « Léa est en
 * pause · Reprendre » et les lignes sous les messages.
 */
import type { ChatMessage } from "./types";

/** La fiche `groupState` : qui est en pause (depuis quand), et les messages gardés pour son retour. */
export type GroupState = { holds: Record<string, { at: number; noted?: boolean }>; heldMessages: Record<string, string[]> };

export function isGroupState(data: unknown): data is GroupState {
  const d = data as Partial<GroupState> | null;
  return Boolean(d && typeof d === "object" && d.holds && typeof d.holds === "object" && !Array.isArray(d.holds));
}

/** Les membres du groupe en pause, du plus ancien au plus récent. Ceux qui ne sont plus membres ne comptent pas. */
export function pausedMembers(state: GroupState | null | undefined, agentIds: string[]): string[] {
  if (!state) return [];
  return Object.entries(state.holds)
    .filter(([id, hold]) => agentIds.includes(id) && typeof hold?.at === "number")
    .sort((a, b) => a[1].at - b[1].at)
    .map(([id]) => id);
}

/** « Léa », « Léa et Marc », « Léa, Marc et Paul ». */
export function namesList(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
}

/** La ligne sous un message qui a agi sur les pauses (`hold`), ou null s'il n'y a rien à dire. */
export function holdNote(hold: NonNullable<ChatMessage["hold"]>, names: string[]): string | null {
  if (hold.action === "stopped") return "The group has stopped.";
  if (names.length === 0) return null;
  const list = namesList(names);
  const many = names.length > 1;
  switch (hold.action) {
    case "released":
      return `${list} ${many ? "are back" : "is back"}.`;
    // Sans « arrêtée » ni « la » : un agent peut être Léa comme Marc.
    case "kept":
      if (hold.first && !many) return `${list} is paused, at your request: this message is waiting for them. Mention @${list} or say “resume” to bring them back.`;
      return `Kept for ${list}, paused, until ${many ? "they're" : "they're"} back.`;
    default:
      return many ? `${list} are paused until your next @mention, or “resume”.` : `${list} is paused until your next @mention, or “resume @${list}”.`;
  }
}
