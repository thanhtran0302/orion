/** Les routines sur événement d'un agent (bloc ```orion-trigger```, ticket 49) : ce que l'app lit dans sa réponse. */
import type { RoutineMessageCondition, RoutineTriggerInput } from "./types";

/** Un bloc : le nom de la routine, ce qui la lance, et ce que l'agent fait à chaque fois (lu seul, sans la conversation). */
export type TriggerBlock = { name: string; do: string; when: RoutineTriggerInput };

const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const words = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).filter((w): w is string => typeof w === "string" && w.trim() !== "").map((w) => w.trim());

/** Un numéro ou une adresse, pas un nom de contact à chercher. */
export function isHandle(value: string): boolean {
  return value.includes("@") || value.replace(/\D/g, "").length >= 6;
}

/** Ce qui lance la routine, d'après `when` : {"mail": {…}}, {"message": {"from": "Karim"}} ou {"hook": {…}}. */
function whenOf(raw: unknown): RoutineTriggerInput | null {
  const w = (raw ?? {}) as Record<string, Record<string, unknown> | undefined>;
  if (w.mail && typeof w.mail === "object") {
    const m = w.mail;
    const mail = { ...(str(m.from) ? { from: str(m.from) } : {}), subject: words(m.subject), words: words(m.words), ...(str(m.account) ? { account: str(m.account) } : {}), ...(str(m.about) ? { about: str(m.about) } : {}) };
    return mail.from || mail.subject.length || mail.words.length ? { kind: "mail", mail } : null;
  }
  if (w.message && typeof w.message === "object") {
    const from = str(w.message.from, 100);
    const message = { ...(from ? { from: { name: from, handles: isHandle(from) ? [from] : [] } } : {}), words: words(w.message.words) };
    return message.from || message.words.length ? { kind: "message", message } : null;
  }
  if (w.hook && typeof w.hook === "object") return { kind: "hook", hook: { ...(str(w.hook.label, 60) ? { label: str(w.hook.label, 60) } : {}) } };
  return null;
}

/** Les blocs ```orion-trigger``` d'une réponse, dans l'ordre ; un bloc mal formé est ignoré. */
export function triggerBlocks(text: string): TriggerBlock[] {
  const found: TriggerBlock[] = [];
  for (const match of text.matchAll(/```orion-trigger\s*\n([\s\S]*?)```/g)) {
    try {
      const raw = JSON.parse(match[1]) as Record<string, unknown>;
      const name = str(raw.name, 80);
      const what = str(raw.do, 4000);
      const when = whenOf(raw.when);
      if (name && what && when) found.push({ name, do: what, when });
    } catch {
      /* un bloc mal formé : ignoré */
    }
  }
  return found;
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Un message du Mac correspond-il à une routine « Quand un message arrive » ? L'expéditeur parmi les siens (`keyOf` :
 * `handleKey` de macMessages.ts, un numéro quelle que soit son écriture), et tous les mots, sans accents ni majuscules.
 * Un contact sans numéro ni adresse (à choisir dans la fiche) ne prend rien.
 */
export function messageMatches(c: RoutineMessageCondition | undefined, message: { sender: string; text: string }, keyOf: (handle: string) => string): boolean {
  if (!c) return false;
  if (c.from) {
    const wanted = new Set(c.from.handles.map(keyOf));
    if (wanted.size === 0 || !message.sender || !wanted.has(keyOf(message.sender))) return false;
  }
  const body = fold(message.text);
  return c.words.every((w) => body.includes(fold(w)));
}
