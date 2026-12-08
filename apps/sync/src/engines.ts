/**
 * Les moteurs de secours (ticket 21) : quand le moteur de l'agent sature, Hermes fait la réponse avec le suivant de
 * `fallback_providers` (réglé par l'installation), puis revient au sien à la suivante. Rien ne le dit dans les
 * événements du run : la session note le modèle qui a fait sa dernière réponse, à comparer à celui de l'agent. Les
 * réponses de groupe le notent (`relayed`) ; l'app l'écrit sous la bulle, sans nommer de modèle. Les réponses
 * directes, c'est l'app qui le regarde (apps/desktop/src/main/engines.ts).
 */
import type { Hermes } from "./hermes/api.ts";

/** Le modèle de chaque profil ("" : l'agent par défaut), relu toutes les heures : il change rarement. */
const mains = new Map<string, { model: string; at: number }>();
const MAIN_TTL_MS = 60 * 60_000;

/** La dernière réponse de cette session vient-elle d'un moteur de secours ? Faux quand on ne peut pas le savoir. */
export async function relayed(client: Hermes, sessionId: string, profile = ""): Promise<boolean> {
  try {
    const [served, main] = await Promise.all([client.servedModel(sessionId), mainModel(client, profile)]);
    return Boolean(served && main && differ(served, main));
  } catch {
    return false;
  }
}

async function mainModel(client: Hermes, profile: string): Promise<string | undefined> {
  const known = mains.get(profile);
  if (known && Date.now() - known.at < MAIN_TTL_MS) return known.model;
  const model = await client.mainModel();
  if (model) mains.set(profile, { model, at: Date.now() });
  return model;
}

/** Deux modèles différents ; deux écritures du même (glm-5.3, GLM_5.3) ne comptent pas comme un relais. */
function differ(served: string, main: string): boolean {
  const norm = (id: string) => id.toLowerCase().replace(/[._\s]/g, "-");
  return norm(served) !== norm(main);
}
