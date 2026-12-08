/**
 * Modèle du serveur, pour estimer les coûts. Hermes l'indique dans `GET /api/model/options` : `model` (glm-5.3) et
 * `provider` (zai), à la racine. `/v1/models` et `/v1/capabilities` ne disent que « hermes-agent ».
 *
 * Le prix vient d'abord de Hermes : le fournisseur `nous` publie une table `pricing`, les prix du Nous Portal, sous
 * ses propres noms (`z-ai/glm-5.3` pour `glm-5.3` chez zai). Sinon, de la table d'Orion (`shared/prices.ts`).
 * Quand le serveur appelle un autre fournisseur en direct, le prix réel peut donc différer : la page le dit.
 *
 * C'est le modèle de l'agent par défaut ; un profil dédié peut en utiliser un autre. La dernière lecture est gardée
 * (userData/server-model.json) : la page Consommation marche hors ligne.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerModel } from "../shared/types";
import { findLocalPrice, sameModelId, type ModelPrice, type Rates } from "../shared/prices";
import type { HermesClient, HermesPrice, ModelOptions } from "./hermes";

const file = () => join(app.getPath("userData"), "server-model.json");
let cached: ServerModel | null | undefined;

/** Dernière lecture réussie, même ancienne. */
export function cachedServerModel(): ServerModel | null {
  if (cached === undefined) {
    try {
      cached = JSON.parse(readFileSync(file(), "utf8")) as ServerModel;
    } catch {
      cached = null; // jamais lu
    }
  }
  return cached;
}

/** Lit le modèle sur le serveur et garde la lecture. */
export async function readServerModel(client: HermesClient): Promise<ServerModel> {
  const model = parse(await client.modelOptions(), Date.now(), cachedServerModel());
  if (!model) throw new Error("The server doesn't say which model it uses.");
  cached = model;
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(model, null, 2), { mode: 0o600 });
  renameSync(tmp, file());
  return model;
}

function parse(options: ModelOptions, readAt: number, previous: ServerModel | null): ServerModel | null {
  const model = options.model?.trim();
  if (!model) return null;
  const slug = options.provider?.trim() ?? "";
  const providers = options.providers ?? [];
  const current = providers.find((p) => p.slug === slug) ?? providers.find((p) => p.is_current);
  // Derrière un agrégateur, le modèle porte le nom de son éditeur : z-ai/glm-5.3.
  const local = findLocalPrice(lastPart(model));

  let price: ModelPrice | undefined;
  const published = hermesPrice(providers, model, slug);
  if (published) {
    price = { ...published.rates, model, name: local?.name ?? prettyName(model), source: published.source, checkedAt: localDate(readAt) };
  } else if (previous?.price && previous.model === model && previous.provider === slug && previous.price.source !== local?.source) {
    // Hermes renvoie parfois la liste sans `pricing` (vu au premier appel après son démarrage) : on garde ses derniers prix.
    price = previous.price;
  } else if (local) {
    price = { ...local, model };
  }

  return {
    model,
    name: local?.name ?? prettyName(model),
    provider: slug,
    providerName: (current?.name ?? slug).split(" / ")[0].trim(),
    price,
    readAt,
  };
}

/** Le fournisseur courant d'abord, puis ceux qui publient des prix (le Nous Portal). */
function hermesPrice(providers: NonNullable<ModelOptions["providers"]>, model: string, slug: string): { rates: Rates; source: string } | undefined {
  const ordered = [...providers].sort((a, b) => Number(b.slug === slug) - Number(a.slug === slug));
  for (const p of ordered) {
    if (!p.pricing) continue;
    const key = pricingKey(Object.keys(p.pricing), model, slug);
    const rates = key ? toRates(p.pricing[key]) : undefined;
    if (rates) return { rates, source: p.name ?? p.slug };
  }
  return undefined;
}

/**
 * Entrée de la table pour ce modèle : le même nom, ou le même modèle chez son éditeur (glm-5.3 chez zai → z-ai/glm-5.3),
 * sans les variantes (`:US`, `:free`). Plusieurs éditeurs possibles et aucun ne ressemble au fournisseur : rien.
 */
function pricingKey(keys: string[], model: string, provider: string): string | undefined {
  if (keys.includes(model)) return model;
  const same = keys.filter((k) => !k.includes(":") && sameModelId(lastPart(k), lastPart(model)));
  const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return same.find((k) => k.includes("/") && compact(k.split("/")[0]) === compact(provider)) ?? (same.length === 1 ? same[0] : undefined);
}

function toRates(price: HermesPrice | undefined): Rates | undefined {
  if (!price) return undefined;
  if (price.free) return { input: 0, cacheRead: 0, output: 0 };
  const input = dollars(price.input);
  const output = dollars(price.output);
  if (input === undefined || output === undefined) return undefined;
  return { input, output, cacheRead: dollars(price.cache) ?? input }; // pas de prix du cache : au prix normal
}

/** "$0.91" → 0.91, "free" → 0. */
function dollars(value: unknown): number | undefined {
  if (typeof value === "string") {
    if (/^\s*free\s*$/i.test(value)) return 0;
    value = Number(value.replace(/[$,\s]/g, "") || NaN);
  }
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

const lastPart = (id: string) => id.split("/").pop() ?? id;

/** glm-5.3 → GLM 5.3, deepseek-v4-pro → Deepseek V4 Pro (sigle : pas de voyelle). */
function prettyName(model: string): string {
  return lastPart(model)
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => (/^[b-df-hj-np-tv-z]{2,4}$/i.test(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ");
}

/** AAAA-MM-JJ, à l'heure du Mac. */
function localDate(time: number): string {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
