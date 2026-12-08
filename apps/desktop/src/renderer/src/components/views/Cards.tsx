import { ArrowUpRight, BellRing, Columns3, Star, StickyNote, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { stableHash, type CardSpec } from "@shared/views";
import { openLink, putItem, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, Badge, hostOf } from "./Frame";
import type { Body } from "./types";

type State = { kept?: boolean; dropped?: boolean; note?: string };

export const cardItemId = (viewId: string, cardId: string) => `${viewId}_c${stableHash(cardId)}`;

/**
 * Vue Fiches (ticket 40) : les fiches ```orion-cards``` avec une `key` deviennent vivantes. On retient, on écarte, on
 * note, on compare les retenues côte à côte, et l'on demande à être prévenu si un prix baisse.
 */
export function CardsBody({ view, items, live, large, conversationId }: Body) {
  const cards = (view.spec.cards as CardSpec[] | undefined) ?? [];
  const state = new Map(items.map((x) => [String(x.data.card ?? ""), x.data as State]));
  const [hideDropped, setHideDropped] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [noting, setNoting] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  // La fiche dont la note est tapée et pas encore gardée. Elle l'est au blur ; sur iPhone, toucher « Retenir » ou fermer
  // la vue en grand ne fait pas quitter le champ, et la note se perdait. Elle part avec le geste suivant sur la même
  // fiche, en ouvrant la note d'une autre, ou en partant.
  const typing = useRef<string | null>(null);
  // Ce qu'on vient d'écrire, en attendant que la fiche revienne (comme la vue Mail) : la note gardée au blur puis
  // « Retenir » dans le même clic, la seconde écriture partait de l'état d'avant et effaçait la note.
  const written = useRef(new Map<string, { state: State; at: number }>());
  const prevOf = (cardId: string, saved: Map<string, State>): State => {
    const mine = written.current.get(cardId);
    return { ...(saved.get(cardId) ?? {}), ...(mine && Date.now() - mine.at < 10_000 ? mine.state : {}) };
  };
  const latest = useRef({ note, state });
  latest.current = { note, state };
  const put = (cardId: string, patch: State) => {
    const typed = typing.current === cardId ? { note: note.trim() || undefined } : {};
    if (typing.current === cardId) {
      typing.current = null;
      setNoting(null);
    }
    const next = { ...prevOf(cardId, state), ...typed, ...patch };
    written.current.set(cardId, { state: next, at: Date.now() });
    void putItem(view.id, cardItemId(view.id, cardId), { card: cardId, ...next }).catch((e) => setError(ipcError(e)));
  };
  useEffect(
    () => () => {
      const cardId = typing.current;
      if (!cardId) return;
      const { note: text, state: saved } = latest.current;
      void putItem(view.id, cardItemId(view.id, cardId), { card: cardId, ...prevOf(cardId, saved), note: text.trim() || undefined }).catch(() => {});
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view.id],
  );
  // Le geste « Prévenir si un prix baisse » est demandé une fois pour ces fiches retenues : un double clic écrivait deux
  // fois à l'agent, qui en faisait deux routines.
  const [watched, setWatched] = useState<string | null>(null);
  const kept = cards.filter((c) => state.get(c.id)?.kept);
  const keptKey = kept.map((c) => c.id).join(",");
  const watch = () => {
    setWatched(keptKey);
    void say(conversationId, `Préviens-moi si le prix de ${kept.map((c) => `« ${c.title} »`).join(", ")} baisse : regarde chaque matin.`).catch((e) => {
      setWatched(null);
      setError(ipcError(e));
    });
  };
  const dropped = cards.filter((c) => state.get(c.id)?.dropped);
  const visible = cards.filter((c) => !(hideDropped && state.get(c.id)?.dropped));

  return (
    <div className="flex flex-col gap-2.5">
      {comparing && kept.length > 1 ? (
        <Compare cards={kept} />
      ) : (
        <div className={`grid gap-2.5 ${large ? "sm:grid-cols-2" : ""}`}>
          {visible.map((card) => {
            const s = state.get(card.id) ?? {};
            return (
              <div key={card.id} className={`flex gap-3 rounded-2xl border p-3 transition-opacity ${s.kept ? "border-accent bg-accent-soft/40" : "border-border"} ${s.dropped ? "opacity-50" : ""}`}>
                {card.image && <Picture src={card.image} alt={card.title} onClick={() => openLink(card.url ?? card.image)} />}
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] leading-snug font-semibold">{card.title}</p>
                      {card.subtitle && <p className="mt-0.5 text-[12px] text-muted">{card.subtitle}</p>}
                    </div>
                    {card.price && <p className="shrink-0 text-[15px] font-semibold whitespace-nowrap">{card.price}</p>}
                  </div>
                  {card.badges.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {card.badges.map((b, i) => (
                        <Badge key={i} text={b.text} tone={b.tone} />
                      ))}
                    </div>
                  )}
                  {card.details.length > 0 && (
                    <div className="mt-2 flex flex-col gap-0.5 text-[13px] text-muted">
                      {card.details.map((d, i) => (
                        <p key={i}>• {d}</p>
                      ))}
                    </div>
                  )}
                  {card.note && <p className="mt-2 rounded-xl bg-field px-3 py-2 text-[13px]">{card.note}</p>}
                  {s.note && noting !== card.id && <p className="mt-2 rounded-xl bg-warm-soft px-3 py-1.5 text-[13px]">📝 {s.note}</p>}
                  {noting === card.id && (
                    <input
                      autoFocus
                      value={note}
                      onChange={(e) => {
                        setNote(e.target.value);
                        typing.current = card.id;
                      }}
                      onBlur={() => (put(card.id, { note: note.trim() || undefined }), setNoting(null))}
                      onKeyDown={(e) => e.key === "Enter" && (put(card.id, { note: note.trim() || undefined }), setNoting(null))}
                      placeholder="Une note (visite samedi 10 h…)"
                      className="mt-2 rounded-xl border border-border bg-field px-3 py-1.5 text-[13px] outline-none focus:border-accent"
                    />
                  )}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {live && (
                      <>
                        <button type="button" onClick={() => put(card.id, { kept: !s.kept, dropped: false })} aria-pressed={!!s.kept} className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-medium ${s.kept ? "border-accent bg-accent text-accent-fg" : "border-border hover:bg-hover"}`}>
                          <Star size={12} fill={s.kept ? "currentColor" : "none"} /> {s.kept ? "Retenu" : "Retenir"}
                        </button>
                        <button type="button" onClick={() => put(card.id, { dropped: !s.dropped, kept: false })} aria-pressed={!!s.dropped} className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-[12px] hover:bg-hover">
                          <X size={12} /> {s.dropped ? "Remettre" : "Écarter"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (typing.current && typing.current !== card.id) put(typing.current, {});
                            setNoting(card.id);
                            setNote(s.note ?? "");
                          }}
                          aria-label="Ajouter une note"
                          className="rounded-full border border-border p-1.5 hover:bg-hover"
                        >
                          <StickyNote size={12} />
                        </button>
                      </>
                    )}
                    {card.url && (
                      <button type="button" onClick={() => openLink(card.url)} className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-[12px] font-medium hover:bg-hover">
                        Voir sur {hostOf(card.url)} <ArrowUpRight size={12} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {live && (
        <div className="flex flex-wrap items-center gap-2">
          {kept.length > 1 && (
            <Action icon={Columns3} onClick={() => setComparing(!comparing)}>
              {comparing ? "Revenir aux fiches" : `Comparer les ${kept.length} retenus`}
            </Action>
          )}
          {kept.length > 0 && (
            <Action icon={BellRing} disabled={watched === keptKey} onClick={watch}>
              {watched === keptKey ? "Surveillance des prix demandée" : "Prévenir si un prix baisse"}
            </Action>
          )}
          {dropped.length > 0 && (
            <button type="button" onClick={() => setHideDropped(!hideDropped)} className="text-[12px] text-muted hover:text-text">
              {hideDropped ? `Montrer les écartées (${dropped.length})` : "Masquer les écartées"}
            </button>
          )}
        </div>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}

function Picture({ src, alt, onClick }: { src: string; alt: string; onClick: () => void }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      onClick={onClick}
      className="size-24 shrink-0 cursor-pointer rounded-xl border border-border bg-field object-cover hover:opacity-90"
    />
  );
}

/** Les fiches retenues côte à côte : prix, détails et badges, ligne par ligne. */
function Compare({ cards }: { cards: CardSpec[] }) {
  const rows = Math.max(...cards.map((c) => c.details.length));
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr>
            <th className="w-24" />
            {cards.map((c) => (
              <th key={c.id} className="border-b border-border px-2 py-1.5 text-left align-bottom font-semibold">
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="py-1.5 pr-2 text-muted">Prix</td>
            {cards.map((c) => (
              <td key={c.id} className="border-b border-border px-2 py-1.5 font-semibold">
                {c.price ?? "—"}
              </td>
            ))}
          </tr>
          {c0(cards) && (
            <tr>
              <td className="py-1.5 pr-2 text-muted">Où</td>
              {cards.map((c) => (
                <td key={c.id} className="border-b border-border px-2 py-1.5">
                  {c.subtitle ?? "—"}
                </td>
              ))}
            </tr>
          )}
          {Array.from({ length: rows }, (_, i) => (
            <tr key={i}>
              <td className="py-1.5 pr-2 text-muted">{i === 0 ? "Détails" : ""}</td>
              {cards.map((c) => (
                <td key={c.id} className="border-b border-border px-2 py-1.5">
                  {c.details[i] ?? ""}
                </td>
              ))}
            </tr>
          ))}
          <tr>
            <td className="py-1.5 pr-2 text-muted">Atouts</td>
            {cards.map((c) => (
              <td key={c.id} className="px-2 py-1.5">
                <span className="flex flex-wrap gap-1">
                  {c.badges.map((b, i) => (
                    <Badge key={i} text={b.text} tone={b.tone} />
                  ))}
                </span>
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
const c0 = (cards: CardSpec[]) => cards.some((c) => c.subtitle);
