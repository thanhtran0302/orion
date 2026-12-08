/**
 * L'édition des apps. `true` : les apps d'OrionSpace (Mac signé, TestFlight, app.orionspace.app), qui proposent la
 * connexion par e-mail et code (compte.orionspace.app). Le dépôt public la passe à `false` en publiant
 * (.github/workflows/public.yml) : sans compte, la page de connexion ne propose que « Ton propre serveur », l'adresse
 * et la clé de l'API Hermes. Garder la ligne telle quelle : le workflow la cherche mot pour mot.
 */
export const ORIONSPACE_ACCOUNTS = false;
