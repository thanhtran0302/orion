/**
 * Les erreurs, en mots simples. Celles du serveur arrivent souvent brutes (en anglais, avec un code, le nom du modèle,
 * du fournisseur ou du logiciel) : elles ne s'affichent jamais telles quelles. Celles d'Orion, déjà en français et
 * sans rien de technique, restent comme elles sont.
 */

/** Ce qui trahit une erreur technique : du code, une adresse, un nom de logiciel ou de fournisseur. */
const TECHNICAL =
  /hermes|glm|z\.?ai\b|openai|anthropic|claude|nous|openrouter|provider|model|\bapi\b|api_|http|token|json|traceback|exception|errno|econn|enotfound|ssl|tls|certifica|\/v1\/|\/api\/|\/home\/|\/opt\/|\/etc\/|\.env|[{}[\]<>]|\b[1-5]\d\d\b|\berror\b|failed|invalid|unknown/i;

/**
 * Le moteur de l'agent est saturé, ses moteurs de secours aussi (Hermes les a déjà essayés, et a attendu quelques
 * minutes) : une attente, pas une panne. Pas la limite de tâches simultanées de Hermes (« trop de tâches »).
 */
export function engineBusy(raw: string | undefined): boolean {
  const text = raw ?? "";
  return /\b429\b|rate.?limit|too many requests|overloaded|surcharg|temporarily unavailable/i.test(text) && !/trop de tâches/i.test(text);
}

/** L'erreur à montrer : la cause en une phrase simple, quand on la reconnaît ; sinon une phrase générale. */
export function friendlyError(raw: string | undefined, fallback = "La tâche n'a pas abouti. Réessaie dans un instant."): string {
  const text = (raw ?? "").trim();
  if (!text) return fallback;
  if (engineBusy(text)) return "Ton agent est très demandé en ce moment. Réessaie dans quelques minutes.";
  if (/trop de tâches|trop de demandes/i.test(text)) return "Orion a trop de demandes en ce moment. Réessaie dans une minute.";
  if (/context.?(length|window)|too long|maximum context|token limit|trop longue/i.test(text)) {
    return "La conversation est devenue trop longue pour continuer. Commence une nouvelle conversation.";
  }
  if (/time.?out|timed out|ne répond pas|deadline/i.test(text)) return "Orion ne répond pas pour le moment. Réessaie dans un instant.";
  if (/quota|credit|billing|insufficient|payment|balance|solde/i.test(text)) return "Orion est momentanément indisponible. Réessaie plus tard.";
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|jeton refusé|clé refusée|refusée par/i.test(text)) {
    return "Orion n'a plus accès à ton serveur. Réessaie dans un instant, ou reconnecte-toi.";
  }
  if (/fetch failed|network|réseau|injoignable|introuvable|connexion refusée|econnrefused|enotfound/i.test(text)) {
    return "Orion n'arrive pas à joindre ton serveur. Vérifie ta connexion à Internet.";
  }
  return TECHNICAL.test(text) ? fallback : text;
}
