/**
 * Utilisation : la part de la limite de la semaine que les agents ont consommée, en pourcentage (shared/week.ts). Rien
 * de technique ne sort d'ici : ni modèle, ni prix, ni tokens, ni montant.
 *
 * Le coût de chaque réponse vient des tokens que le serveur renvoie à la fin de chaque run (`ChatMessage.usage`), au
 * prix du modèle du serveur (`serverModel.ts`), sinon d'un modèle connu (`shared/prices.ts`). La limite est une
 * préférence (`weeklyLimit`, 50 $ par semaine par défaut), la même sur tous les appareils. Les sous-tâches en
 * arrière-plan n'y comptent pas : le serveur ne dit pas ce qu'elles consomment.
 *
 * Sert aussi à l'étude de coûts de la Phase 0 (ARCHITECTURE.md § 15).
 */
import type { Usage, WeeklyUsage } from "../shared/types";
import { findLocalPrice, isPricedModel, localPrice, taskCost, type ModelPrice } from "../shared/prices";
import { weekly, type Spent } from "../shared/week";
import { getAgent } from "./agents";
import { allConversations } from "./conversations";
import type { HermesClient } from "./hermes";
import { getPreferences } from "./preferences";
import { cachedServerModel, readServerModel } from "./serverModel";

/** Le prix du modèle du serveur (dernière lecture), sinon d'un modèle choisi ou reconnu, sinon de GLM 5.3. */
function price(): ModelPrice {
  const server = cachedServerModel();
  if (server?.price) return server.price;
  const choice = getPreferences().costModel;
  if (isPricedModel(choice)) return localPrice(choice);
  return (server && findLocalPrice(server.model)) ?? localPrice("glm-5.3");
}

/** Relit le modèle du serveur (son prix peut changer), puis calcule. Hors ligne : la dernière lecture. */
export async function weeklyUsage(client: () => HermesClient): Promise<WeeklyUsage> {
  try {
    await readServerModel(client());
  } catch {
    /* injoignable : on garde la dernière lecture */
  }
  const rates = price();
  const spent: Spent[] = [];
  const add = (agentId: string | undefined, createdAt: number, usage: Usage) =>
    spent.push({
      ...(agentId ? { agentId } : {}),
      name: (agentId && getAgent(agentId)?.name) || "Orion",
      createdAt,
      cost: taskCost(rates, usage),
    });
  for (const conversation of allConversations()) {
    for (const message of conversation.messages) {
      if (message.role === "assistant" && message.usage) add(message.agentId, message.createdAt, message.usage);
    }
    // Les questions à côté (aside.ts) : elles ne laissent rien d'autre dans la conversation.
    for (const aside of conversation.asideUsage ?? []) add(aside.agentId, aside.at, aside.usage);
  }
  return weekly(spent, getPreferences().weeklyLimit);
}
