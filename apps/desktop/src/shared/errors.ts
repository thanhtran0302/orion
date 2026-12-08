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
  return /\b429\b|rate.?limit|too many requests|overloaded|surcharg|temporarily unavailable/i.test(text) && !/trop de tâches|too many tasks/i.test(text);
}

/** L'erreur à montrer : la cause en une phrase simple, quand on la reconnaît ; sinon une phrase générale. */
export function friendlyError(raw: string | undefined, fallback = "The task didn't go through. Try again in a moment."): string {
  const text = (raw ?? "").trim();
  if (!text) return fallback;
  if (engineBusy(text)) return "Your agent is in high demand right now. Try again in a few minutes.";
  if (/trop de tâches|trop de demandes|too many tasks|too many requests at once/i.test(text)) return "Orion has too many requests right now. Try again in a minute.";
  if (/context.?(length|window)|too long|maximum context|token limit|trop longue/i.test(text)) {
    return "The conversation has become too long to continue. Start a new conversation.";
  }
  if (/time.?out|timed out|ne répond pas|not responding|deadline/i.test(text)) return "Orion isn't responding right now. Try again in a moment.";
  if (/quota|credit|billing|insufficient|payment|balance|solde/i.test(text)) return "Orion is temporarily unavailable. Try again later.";
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|jeton refusé|clé refusée|refusée par|key refused|refused by/i.test(text)) {
    return "Orion no longer has access to your server. Try again in a moment, or sign in again.";
  }
  if (/fetch failed|network|réseau|injoignable|introuvable|connexion refusée|unreachable|not found|connection refused|econnrefused|enotfound/i.test(text)) {
    return "Orion can't reach your server. Check your Internet connection.";
  }
  return TECHNICAL.test(text) ? fallback : text;
}
