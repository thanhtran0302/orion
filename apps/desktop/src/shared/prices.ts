/**
 * Prix des modèles, en dollars par million de tokens.
 *
 * Le modèle du serveur se lit dans Hermes (`GET /api/model/options`, voir `main/serverModel.ts`), qui publie aussi
 * les prix du Nous Portal : ce sont eux qui servent en premier. Cette table ne sert que de repli, et pour choisir
 * un modèle à la main dans la page Consommation. Les tarifs Anthropic viennent de phase-0/03-llm-gateway/prices.json :
 * à revérifier sur la page de prix d'Anthropic avant d'en tirer une grille.
 */

/** Dollars par million de tokens : lus hors cache, lus en cache, écrits. */
export type Rates = { input: number; cacheRead: number; output: number };

/** Prix d'un modèle, et qui le publie. */
export type ModelPrice = Rates & {
  /** Identifiant du modèle chez son fournisseur : glm-5.3, claude-sonnet-5-5. */
  model: string;
  /** Nom lisible : GLM 5.3. */
  name: string;
  /** Qui publie ce prix : Z.AI, Anthropic, Nous Portal. */
  source: string;
  /** Date du relevé (AAAA-MM-JJ). */
  checkedAt: string;
};

export const MODEL_PRICES = {
  // docs.z.ai/guides/overview/pricing
  "glm-5.3": { name: "GLM 5.3", source: "Z.AI", checkedAt: "2026-10-20", input: 1.4, output: 4.4, cacheRead: 0.26 },
  "claude-sonnet-5-5": { name: "Claude Sonnet 5.5", source: "Anthropic", checkedAt: "2026-10-06", input: 2, output: 10, cacheRead: 0.2 },
  "claude-opus-5-5": { name: "Claude Opus 5.5", source: "Anthropic", checkedAt: "2026-10-06", input: 4, output: 20, cacheRead: 0.2 },
  "claude-haiku-5-5": { name: "Claude Haiku 5.5", source: "Anthropic", checkedAt: "2026-10-06", input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-fable-5-1": { name: "Claude Fable 5.1", source: "Anthropic", checkedAt: "2026-10-06", input: 10, output: 50, cacheRead: 0.25 },
} satisfies Record<string, Omit<ModelPrice, "model">>;

export type PricedModel = keyof typeof MODEL_PRICES;

/** Modèle des estimations : celui que le serveur indique (`server`), ou un modèle de la table choisi à la main. */
export type CostModel = "server" | PricedModel;

export function isPricedModel(value: unknown): value is PricedModel {
  return typeof value === "string" && Object.hasOwn(MODEL_PRICES, value);
}

export function isCostModel(value: unknown): value is CostModel {
  return value === "server" || isPricedModel(value);
}

export function localPrice(model: PricedModel): ModelPrice {
  return { model, ...MODEL_PRICES[model] };
}

/** Même identifiant, à la ponctuation près : glm-5.3, GLM_5.3 ; claude-sonnet-5.5, claude-sonnet-5-5. */
export function sameModelId(a: string, b: string): boolean {
  const norm = (id: string) => id.toLowerCase().replace(/[._\s]/g, "-");
  return norm(a) === norm(b);
}

/** Prix de la table pour un identifiant de fournisseur (glm-5.3), s'il y est. */
export function findLocalPrice(model: string): ModelPrice | undefined {
  const key = Object.keys(MODEL_PRICES).find((k) => sameModelId(k, model));
  return key ? localPrice(key as PricedModel) : undefined;
}

/**
 * Coût d'une tâche, en dollars. Hermes suit la convention d'OpenAI : `input` compte tous les tokens lus,
 * lectures de cache comprises. Les écritures de cache ne sont pas remontées : l'estimation est donc un plancher.
 */
export function taskCost(price: Rates, usage: { input?: number; output?: number; cacheRead?: number }): number {
  const input = usage.input ?? 0;
  const cacheRead = Math.min(usage.cacheRead ?? 0, input);
  return ((input - cacheRead) * price.input + cacheRead * price.cacheRead + (usage.output ?? 0) * price.output) / 1_000_000;
}
