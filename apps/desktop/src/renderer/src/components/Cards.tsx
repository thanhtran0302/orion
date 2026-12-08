import { ArrowUpRight, Loader2 } from "lucide-react";
import { useState } from "react";

type Tone = "good" | "warn" | "bad" | "info";
type Badge = string | { text?: string; tone?: Tone };
type Card = {
  title?: string;
  subtitle?: string;
  image?: string;
  url?: string;
  price?: string;
  badges?: Badge[];
  details?: string[];
  note?: string;
};

const TONES: Record<Tone | "neutral", string> = {
  good: "bg-[color-mix(in_srgb,var(--ok)_14%,transparent)] text-ok",
  warn: "bg-warm-soft text-warm",
  bad: "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-danger",
  info: "bg-accent-soft text-accent",
  neutral: "bg-field text-muted",
};

const https = (url: unknown): url is string => typeof url === "string" && /^https:\/\//i.test(url);

function hostOf(url: unknown): string | undefined {
  if (!https(url)) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, "") || undefined;
  } catch {
    return undefined;
  }
}

/** Ouvre un lien dans le navigateur (l'app n'affiche jamais de page web elle-même). */
const open = (url: string) => window.open(url, "_blank", "noopener");

function parse(json: string): { title?: string; cards: Card[] } | null {
  try {
    const data = JSON.parse(json) as unknown;
    const cards = Array.isArray(data) ? data : (data as { cards?: unknown })?.cards;
    if (!Array.isArray(cards)) return null;
    return { title: Array.isArray(data) ? undefined : (data as { title?: string }).title, cards: cards.filter((c) => c && typeof c === "object") as Card[] };
  } catch {
    return null; // encore en cours d'écriture
  }
}

/**
 * Bloc ```orion-cards``` écrit par un agent : des fiches claires pour des éléments concrets (annonces, produits,
 * logements, lieux, offres), avec photo, prix, badges, détails et lien vers la source.
 */
export function Cards({ json }: { json: string }) {
  const data = parse(json);
  if (!data) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted">
        <Loader2 size={14} className="animate-spin" /> Préparation des fiches…
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2.5">
      {data.title && <p className="section-label">{data.title}</p>}
      {data.cards.map((card, i) => (
        <CardView key={i} card={card} />
      ))}
    </div>
  );
}

function CardView({ card }: { card: Card }) {
  const [broken, setBroken] = useState(false);
  // Une adresse illisible (« https:// », un espace dans le nom) : pas de lien, plutôt qu'une fiche qui casse l'affichage.
  const host = hostOf(card.url);
  const url = host ? (card.url as string) : undefined;
  const image = https(card.image) && !broken ? card.image : undefined;
  const badges = (Array.isArray(card.badges) ? card.badges : [])
    .map((b) => (typeof b === "string" ? { text: b } : b))
    .filter((b) => b && typeof b.text === "string" && b.text);

  return (
    <div className="flex gap-3.5 rounded-2xl border border-border bg-surface p-3">
      {image && (
        <img
          src={image}
          alt={card.title ?? ""}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          onClick={() => open(url ?? image)}
          className="size-24 shrink-0 cursor-pointer rounded-xl border border-border bg-field object-cover transition-opacity hover:opacity-90"
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {card.title && <p className="text-[14px] leading-snug font-semibold">{card.title}</p>}
            {card.subtitle && <p className="mt-0.5 text-[12px] text-muted">{card.subtitle}</p>}
          </div>
          {card.price && <p className="shrink-0 text-[15px] font-semibold whitespace-nowrap">{card.price}</p>}
        </div>

        {badges.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {badges.map((b, i) => (
              <span key={i} className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium ${TONES[b.tone ?? "neutral"] ?? TONES.neutral}`}>
                {b.text}
              </span>
            ))}
          </div>
        )}

        {Array.isArray(card.details) && card.details.length > 0 && (
          <div className="mt-2 flex flex-col gap-0.5 text-[13px] leading-relaxed text-muted">
            {card.details.map((d, i) => (
              <p key={i} className="flex gap-1.5">
                <span className="text-faint">•</span>
                <span className="min-w-0">{d}</span>
              </p>
            ))}
          </div>
        )}

        {card.note && <p className="mt-2 rounded-xl bg-field px-3 py-2 text-[13px] leading-relaxed">{card.note}</p>}

        {url && (
          <button
            onClick={() => open(url)}
            className="mt-2.5 inline-flex items-center gap-1 self-start rounded-full border border-border px-3 py-1 text-[12px] font-medium hover:bg-hover"
          >
            Voir sur {host} <ArrowUpRight size={13} />
          </button>
        )}
      </div>
    </div>
  );
}
