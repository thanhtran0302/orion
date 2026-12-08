/**
 * Le cerveau d'Orion (apps/sync/src/brain.ts, ticket #25), côté app : ce que la page Cerveau et le brief en lisent, sans
 * rien demander au serveur. Rien ici ne touche au réseau : tout se teste (test/brain.test.ts).
 */
import type { BrainEntry, BrainPage, BrainType } from "./types";

export const BRAIN_TYPES: BrainType[] = ["person", "company", "project", "note"];

export const TYPE_LABELS: Record<BrainType, { one: string; tab: string }> = {
  person: { one: "Personne", tab: "Personnes" },
  company: { one: "Entreprise", tab: "Entreprises" },
  project: { one: "Projet", tab: "Projets" },
  note: { one: "Note", tab: "Notes" },
};

/** Sans accents ni majuscules, comme le service (« Élodie » trouve « elodie »). */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

/** La page contient-elle tous les mots cherchés (titre, autres noms, résumé, lignes non barrées) ? */
export function matches(page: BrainPage, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = fold([page.title, ...page.aliases, page.summary, ...page.entries.filter((e) => !e.struckAt).map((e) => e.text)].join(" "));
  return words.every((w) => text.includes(w));
}

/** Ce qui est en attente : les promesses ni tenues ni barrées, les plus proches d'abord (sans échéance à la fin). */
export function pendingOf(page: BrainPage): BrainEntry[] {
  return page.entries.filter((e) => (e.kind === "promise" || e.kind === "owed") && !e.done && !e.struckAt).sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
}

/** Ce qu'une réponse a noté dans le cerveau, page par page (la ligne « Cerveau · Claire Martin : 2 notes » sous elle). */
export type BrainNotesGroup = { pageId: string; title: string; entries: BrainEntry[] };

/**
 * Les lignes notées par une réponse (`by.messageId`), rangées par page, dans l'ordre où elles ont été notées. Une ligne
 * que l'agent a corrigée ensuite (`replacedBy`) ne compte pas : c'est la nouvelle qui compte.
 */
export function brainNotesOf(pages: BrainPage[], messageId: string): BrainNotesGroup[] {
  const groups: (BrainNotesGroup & { at: number })[] = [];
  for (const page of pages) {
    const entries = page.entries.filter((e) => e.by.messageId === messageId && !e.replacedBy).sort((a, b) => a.createdAt - b.createdAt);
    if (entries.length) groups.push({ pageId: page.id, title: page.title, entries, at: entries[0].createdAt });
  }
  return groups.sort((a, b) => a.at - b.at).map(({ at: _at, ...g }) => g);
}

/** « Oublier » ce qu'une réponse a noté : les lignes encore visibles. « Rétablir » : celles que tu as barrées. */
export const brainNotesLive = (g: BrainNotesGroup): BrainEntry[] => g.entries.filter((e) => !e.struckAt);
export const brainNotesUndone = (g: BrainNotesGroup): BrainEntry[] => g.entries.filter((e) => e.struckAt && e.struckBy === "user");

/** « 7 nov. », d'après une date AAAA-MM-JJ (sans décalage de fuseau). */
export function shortDate(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}

/** Le lien vers le fil d'un mail lu la nuit (apps/sync/src/brainMail.ts) : seulement vers Gmail. */
export function mailLink(ref: string | undefined): string | undefined {
  return ref && /^https:\/\/mail\.google\.com\//.test(ref) ? ref : undefined;
}

/** La ligne du brief du matin (« Cerveau : 3 pages mises à jour cette nuit ») et les pages à ouvrir avec « Voir ». */
export type BrainNightLine = { text: string; names: string; ids: string[] };

/**
 * Ce que la nuit a fait dans le cerveau (`brief.brain`) : les pages qui existent encore, avec leur nom d'aujourd'hui
 * (`pages` vide : la liste pas encore lue, on garde les noms du brief). null : plus rien à montrer.
 */
export function brainNightLine(night: { pages: { id: string; title: string }[] } | undefined, pages: BrainPage[]): BrainNightLine | null {
  if (!night) return null;
  const live = pages.length ? night.pages.flatMap((p) => pages.filter((x) => x.id === p.id).map((x) => ({ id: x.id, title: x.title }))) : night.pages;
  if (!live.length) return null;
  const n = live.length;
  const more = n - 3;
  return {
    text: `Cerveau : ${n === 1 ? "1 page mise à jour" : `${n} pages mises à jour`} cette nuit`,
    names: `${live
      .slice(0, 3)
      .map((p) => p.title)
      .join(", ")}${more > 0 ? ` et ${more} autre${more > 1 ? "s" : ""}` : ""}`,
    ids: live.map((p) => p.id),
  };
}
