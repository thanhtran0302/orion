import { showEngine } from "@shared/paths";

/**
 * Le créateur d'Orion (fonction `creator` d'Orion Sync) voit le vrai nom du moteur dans les réponses (`hideEngine`).
 * Retenu sur cet appareil pour que les messages s'affichent juste dès l'ouverture, avant la première réponse du serveur,
 * puis relu à chaque synchro.
 */
const KEY = "orion.creator";

function remember(creator: boolean): void {
  showEngine(creator);
  try {
    localStorage.setItem(KEY, creator ? "1" : "0");
  } catch {
    /* stockage indisponible : on le saura de nouveau à la prochaine synchro */
  }
}

export function startCreator(): void {
  try {
    showEngine(localStorage.getItem(KEY) === "1");
  } catch {
    /* stockage indisponible */
  }
  const read = () => {
    window.orion
      .creator()
      .then(remember)
      .catch(() => {});
  };
  read();
  window.orion.onSync(read);
}
