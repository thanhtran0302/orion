/**
 * Les moteurs de secours (ticket 21) : quand le moteur de l'agent sature, Hermes fait la réponse avec le suivant de
 * `fallback_providers` (réglé par l'installation), puis revient au sien à la réponse suivante. Rien ne le dit dans les
 * événements du run : la session note le modèle qui a fait sa dernière réponse (`GET /api/sessions/{id}`), à comparer à
 * celui de l'agent (`GET /api/model/options`, par profil). La réponse porte alors `relayed`, que l'app écrit sous la
 * bulle, sans nommer de modèle.
 */
import type { ChatMessage, Conversation } from "../shared/types";
import { sameModelId } from "../shared/prices";
import { scheduleSave } from "./conversations";
import type { HermesClient } from "./hermes";
import type { Publish } from "./runs";

/** Le modèle de chaque profil ("" : l'agent par défaut), relu toutes les heures : il change rarement. */
const mains = new Map<string, { model: string; at: number }>();
const MAIN_TTL_MS = 60 * 60_000;

/** Après une réponse finie (`onRunEnded`) : un moteur de secours l'a-t-il faite ? */
export async function noteRelay(client: HermesClient, conversation: Conversation, reply: ChatMessage, sessionId: string, _since: number, publish: Publish): Promise<void> {
  if (reply.status !== "done" || reply.relayed) return;
  try {
    const [served, main] = await Promise.all([client.session(sessionId).then((s) => s.model), mainModel(client)]);
    if (!served || !main || sameModelId(served, main)) return;
    reply.relayed = true;
    publish(conversation, reply);
    scheduleSave();
  } catch {
    // Pas de quoi le savoir cette fois : la réponse reste telle quelle.
  }
}

async function mainModel(client: HermesClient): Promise<string | undefined> {
  const key = client.profile ?? "";
  const known = mains.get(key);
  if (known && Date.now() - known.at < MAIN_TTL_MS) return known.model;
  const model = (await client.modelOptions()).model?.trim();
  if (model) mains.set(key, { model, at: Date.now() });
  return model;
}
