/** Libellé d'un choix proposé par l'agent (outil clarify), sans la marque « (Recommended) » que Hermes ajoute au premier. */
export function choiceLabel(choice: string): string {
  return choice.replace(/\s*\(Recommended\)\s*$/i, "").trim();
}

/**
 * Question de l'agent sans la dernière ligne que Hermes ajoute pour les messageries, dans sa langue
 * (« Reply "skip" to skip this question. ») : la carte a ses boutons.
 */
export function questionText(text: string): string {
  return text.replace(/\n[^\n]*["“”«»„「']\s*skip\s*["“”«»„」'][^\n]*$/i, "").trim();
}

/** Le choix que l'agent conseille (le premier, marqué par Hermes). */
export function isRecommended(choice: string): boolean {
  return /\(Recommended\)\s*$/i.test(choice);
}

/** Retire « Prénom : » en tête d'une réponse de groupe (l'app affiche déjà le nom de l'agent). */
export function stripSpeakerName(text: string, name: string | undefined): string {
  if (!name) return text;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`^\\s*(\\*\\*)?${escaped}(\\*\\*)?\\s*[:：]\\s*`, "i"), "");
}

/** « Ce que Léa… », « Ce qu'Orion… » : « que » s'élide devant une voyelle ou un h muet. */
export const thatName = (name: string): string => (/^[aeiouyàâäéèêëîïôöûüh]/i.test(name) ? `qu'${name}` : `que ${name}`);
