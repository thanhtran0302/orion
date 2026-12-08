import { CalendarPlus, Check, ChevronLeft, ChevronRight, Clock, MapPin, TriangleAlert, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { clashOf, endMinutes, realOnly, weekRange, type AgendaWeek, type WeekEvent } from "@shared/agendaWeek";
import { stableHash } from "@shared/views";
import { usePhoneLayout } from "../../lib/platform";
import { putItem, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, dayLabel, parts, whenLabel } from "./Frame";
import type { Body } from "./types";

type Slot = { start: string; end?: string; title: string; where?: string; why?: string; people?: string[]; allDay?: boolean };
/** `mine` : un rendez-vous lu dans Google Agenda par le service, pas dans le bloc de l'agent. */
type Placed = Slot & { proposal: boolean; key: string; mine?: boolean };

const HOUR = 44;
const minutes = (iso: string) => {
  const p = parts(iso);
  return p ? p.date.getHours() * 60 + p.date.getMinutes() : 0;
};
const dayKey = (iso: string) => iso.slice(0, 10);
// Après minuit, la fin dépasse 24 h (endMinutes) : un rendez-vous de 22 h à 0 h garde sa hauteur et ses croisements.
const endOf = (s: Slot) => endMinutes(s.start, s.end) ?? minutes(s.start) + 60;
const slotLabel = (s: Pick<Slot, "start" | "end" | "allDay">) => {
  const a = parts(s.start)?.time?.replace(":", " h ").replace(/ h 00$/, " h");
  const b = s.end ? parts(s.end)?.time?.replace(":", " h ").replace(/ h 00$/, " h") : undefined;
  return s.allDay ? "toute la journée" : b ? `${a} – ${b}` : a ?? "";
};

/**
 * La vraie semaine de Google Agenda autour des créneaux proposés (fonction « agenda-week », ticket 30) : lue par le
 * service quand la vue propose des créneaux ; null tant qu'elle n'est pas là, ou si elle ne se lit pas.
 */
function useRealWeek(days: string[], wanted: boolean): { week: AgendaWeek | null; loading: boolean } {
  const range = wanted ? weekRange(days) : null;
  const [state, setState] = useState<{ week: AgendaWeek | null; loading: boolean }>({ week: null, loading: false });
  useEffect(() => {
    if (!range) return;
    let alive = true;
    void (async () => {
      if (!(await window.orion.agenda.available().catch(() => false))) return;
      if (alive) setState((s) => ({ ...s, loading: true }));
      const r = await window.orion.agenda.week(range.from, range.to).catch(() => null);
      if (alive) setState({ week: r?.ok ? r.value : null, loading: false });
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range?.from, range?.to]);
  return state;
}

/**
 * Vue Agenda (ticket 30) : la semaine (sur Mac) ou la journée (sur iPhone), les rendez-vous en blocs pleins et les
 * créneaux proposés par l'agent en pointillés. Avec un serveur qui lit Google Agenda, les rendez-vous déjà pris de ces
 * jours-là s'ajoutent aux siens, et un créneau qui tombe sur l'un d'eux le dit. « Réserver ce créneau » le demande à
 * l'agent : il crée le rendez-vous avec ses outils, et une invitation passe par le feu vert du ticket 5.
 */
export function AgendaBody({ view, items, live, large, conversationId }: Body) {
  const s = view.spec;
  const event = s.event as Slot | undefined;
  const phone = usePhoneLayout();
  const events = ((s.events as Slot[] | undefined) ?? []).map((e) => ({ ...e, proposal: false, key: stableHash(`e${e.start}${e.title}`) }));
  const proposals = ((s.proposals as Slot[] | undefined) ?? []).map((e) => ({ ...e, proposal: true, key: stableHash(`p${e.start}${e.title}`) }));
  const booked = new Map(items.map((x) => [String(x.data.slot ?? ""), x.data]));
  const [picked, setPicked] = useState<Placed | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Ce qui vient d'être demandé ici, sans attendre que la fiche revienne : un double clic (ou une vue pas encore
  // rangée, qui ne garde rien) redemandait l'ajout, et l'agent créait deux rendez-vous.
  const [askedHere, setAskedHere] = useState<Set<string>>(new Set());
  const isBooked = (key: string) => booked.has(key) || askedHere.has(key);
  const ask = (key: string, text: string) => {
    setAskedHere((s) => new Set(s).add(key));
    if (live) void putItem(view.id, `${view.id}_s${key}`, { slot: key, asked: Date.now() }).catch((e) => setError(ipcError(e)));
    void say(conversationId, text).catch((e) => {
      setAskedHere((s) => {
        const next = new Set(s);
        next.delete(key);
        return next;
      });
      setError(ipcError(e));
    });
  };

  const days = useMemo(() => {
    const all = [...events, ...proposals].map((e) => dayKey(e.start));
    const from = typeof s.from === "string" ? s.from.slice(0, 10) : all.sort()[0];
    const to = typeof s.to === "string" ? s.to.slice(0, 10) : all.sort().slice(-1)[0];
    if (!from) return [];
    const out: string[] = [];
    const d = parts(from)!.date;
    const end = parts(to ?? from)!.date;
    while (d <= end && out.length < 14) {
      out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
      d.setDate(d.getDate() + 1);
    }
    return out;
    // Les jours des créneaux, pas leur nombre : un agent qui réécrit la vue avec autant de créneaux une autre semaine
    // garderait sinon les colonnes de l'ancienne, et ses créneaux resteraient invisibles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.from, s.to, [...events, ...proposals].map((e) => dayKey(e.start)).sort().join(",")]);
  const { week, loading } = useRealWeek(days, proposals.length > 0 && !event);
  const real: Placed[] = realOnly(events, week?.events ?? []).map((e: WeekEvent) => ({
    start: e.start,
    end: e.end,
    title: e.title,
    where: e.where,
    people: e.people ? [e.people] : undefined,
    allDay: e.allDay,
    proposal: false,
    mine: true,
    key: stableHash(`r${e.start}${e.title}`),
  }));
  /** Le rendez-vous déjà pris sur lequel tombe ce créneau proposé. */
  const clash = (slot: Placed) => (slot.proposal ? clashOf(slot, week?.events ?? []) : undefined);
  const [first, setFirst] = useState(0);
  // Autres jours (la vue réécrite, « Annuler ») : on repart du premier.
  const range = days.join(",");
  useEffect(() => setFirst(0), [range]);
  const perPage = phone && !large ? 1 : Math.min(7, days.length);
  const shown = days.slice(first, first + perPage);

  const book = (slot: Placed) => {
    ask(
      slot.key,
      `Réserve ce créneau dans mon agenda : « ${slot.title || view.title} », ${whenLabel(slot.start)}${slot.end ? ` jusqu'à ${parts(slot.end)?.time}` : ""}${slot.where ? `, à ${slot.where}` : ""}${slot.people?.length ? `, avec ${slot.people.join(", ")}` : ""}.`,
    );
    setPicked(null);
  };

  if (event) {
    const asked = isBooked("event");
    return (
      <div className="flex flex-col gap-2">
        <EventLines slot={event} />
        <div className="flex flex-wrap gap-1.5">
          {asked ? (
            <span className="flex items-center gap-1 text-[13px] text-ok">
              <Check size={14} /> Ajout demandé à Orion
            </span>
          ) : (
            <Action
              icon={CalendarPlus}
              primary
              onClick={() => ask("event", `Ajoute à mon agenda : « ${event.title} », ${whenLabel(event.start)}${event.where ? `, à ${event.where}` : ""}.`)}
            >
              Ajouter à mon agenda
            </Action>
          )}
        </div>
        {error && <p className="text-[12px] text-danger">{error}</p>}
      </div>
    );
  }

  const placed = [...events, ...real, ...proposals];
  const timed = placed.filter((e) => !e.allDay && parts(e.start)?.time);
  const lo = Math.max(0, Math.min(8 * 60, ...timed.map((e) => minutes(e.start))) - 30);
  const hi = Math.min(24 * 60, Math.max(19 * 60, ...timed.map(endOf)) + 30);
  const startHour = Math.floor(lo / 60);
  const endHour = Math.ceil(hi / 60);
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);

  return (
    <div className="flex flex-col gap-2.5">
      {days.length > perPage && (
        <div className="flex items-center justify-between text-[13px]">
          <button type="button" disabled={first === 0} onClick={() => setFirst(Math.max(0, first - perPage))} aria-label="Jour précédent" className="rounded-full p-1 hover:bg-hover disabled:opacity-30">
            <ChevronLeft size={16} />
          </button>
          <span className="font-medium">{shown.length === 1 ? dayLabel(shown[0]) : `${dayLabel(shown[0])} → ${dayLabel(shown[shown.length - 1])}`}</span>
          <button type="button" disabled={first + perPage >= days.length} onClick={() => setFirst(first + perPage)} aria-label="Jour suivant" className="rounded-full p-1 hover:bg-hover disabled:opacity-30">
            <ChevronRight size={16} />
          </button>
        </div>
      )}
      <div className="flex overflow-x-auto">
        <div className="w-9 shrink-0 pt-7">
          {hours.map((h) => (
            <div key={h} style={{ height: HOUR }} className="pr-1 text-right text-[10px] text-faint">
              {h} h
            </div>
          ))}
        </div>
        {shown.map((d) => {
          const all = placed.filter((e) => dayKey(e.start) === d);
          const allDay = all.filter((e) => e.allDay || !parts(e.start)?.time);
          return (
            <div key={d} className="min-w-[86px] flex-1 border-l border-border">
              <p className="h-7 truncate px-1 text-center text-[12px] font-medium">{dayLabel(d)}</p>
              {allDay.map((e) => (
                <p key={e.key} className="mx-0.5 mb-0.5 truncate rounded bg-field px-1 text-[11px]">
                  {e.title}
                </p>
              ))}
              <div className="relative" style={{ height: hours.length * HOUR }}>
                {hours.map((h) => (
                  <div key={h} className="absolute inset-x-0 border-t border-border/60" style={{ top: (h - startHour) * HOUR }} />
                ))}
                {all
                  .filter((e) => !e.allDay && parts(e.start)?.time)
                  .map((e) => {
                    const top = ((minutes(e.start) - startHour * 60) / 60) * HOUR;
                    const height = Math.max(20, ((Math.min(endOf(e), (startHour + hours.length) * 60) - minutes(e.start)) / 60) * HOUR - 2);
                    const done = isBooked(e.key);
                    const taken = !done && !!clash(e);
                    // Un créneau proposé et un rendez-vous qui se croisent : côte à côte, le créneau à droite.
                    const crossed = all.some((o) => o.proposal !== e.proposal && !o.allDay && parts(o.start)?.time && minutes(o.start) < endOf(e) && endOf(o) > minutes(e.start));
                    const side = crossed ? (e.proposal ? { left: "50%", right: 2 } : { left: 2, right: "50%" }) : { left: 2, right: 2 };
                    return (
                      <button
                        key={e.key}
                        type="button"
                        onClick={() => setPicked(e)}
                        style={{ top, height, ...side }}
                        className={`absolute overflow-hidden rounded-md px-1 py-0.5 text-left text-[11px] leading-tight ${
                          e.proposal
                            ? `border-2 border-dashed ${done ? "border-ok bg-[color-mix(in_srgb,var(--ok)_12%,transparent)] text-accent" : taken ? "border-warm bg-warm-soft text-warm" : "border-accent bg-accent-soft text-accent"}`
                            : "bg-[color-mix(in_srgb,var(--text)_10%,transparent)]"
                        } ${picked?.key === e.key ? "ring-2 ring-accent" : ""}`}
                      >
                        <span className="block truncate font-medium">{e.proposal ? (done ? "✓ " : "") + (e.title || "Libre") : e.title}</span>
                        <span className="block truncate opacity-75">{slotLabel(e)}</span>
                      </button>
                    );
                  })}
              </div>
            </div>
          );
        })}
      </div>
      {proposals.length > 0 && !picked && <p className="text-[12px] text-muted">Proposé par l'agent : {proposals.map((p) => whenLabel(p.start)).join(" · ")}. Touche un créneau pour le réserver.</p>}
      {loading && <p className="text-[12px] text-faint">Lecture de ton agenda Google…</p>}
      {week && week.calendars > 0 && !loading && (
        <p className="text-[12px] text-faint">
          Avec les rendez-vous de ton agenda Google.
          {week.trouble.length > 0 && ` ${week.trouble.length > 1 ? "Les agendas" : "L'agenda"} ${week.trouble.map((t) => `« ${t} »`).join(", ")} ne se ${week.trouble.length > 1 ? "lisent" : "lit"} pas pour le moment.`}
        </p>
      )}
      {picked && (
        <div className="flex flex-col gap-2 rounded-xl border border-border bg-field p-3">
          <EventLines slot={picked} />
          {picked.mine && <p className="text-[12px] text-faint">Dans ton agenda Google.</p>}
          {picked.why && <p className="text-[13px] text-muted">{picked.why}</p>}
          {!isBooked(picked.key) && clash(picked) && (
            <p className="flex items-center gap-1.5 text-[13px] text-warm">
              <TriangleAlert size={13} className="shrink-0" /> Tu as déjà « {clash(picked)!.title} », {slotLabel(clash(picked)!)}.
            </p>
          )}
          <div className="flex flex-wrap gap-1.5">
            {picked.proposal &&
              (isBooked(picked.key) ? (
                <span className="flex items-center gap-1 text-[13px] text-ok">
                  <Check size={14} /> Réservation demandée à l'agent
                </span>
              ) : (
                <Action icon={CalendarPlus} primary disabled={!conversationId} onClick={() => book(picked)}>
                  Réserver ce créneau
                </Action>
              ))}
            <Action onClick={() => setPicked(null)}>Fermer</Action>
          </div>
        </div>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}

function EventLines({ slot }: { slot: Slot }) {
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      <p className="text-[15px] font-semibold">{slot.title}</p>
      <p className="flex items-center gap-1.5 text-muted">
        <Clock size={13} /> {dayLabel(slot.start)}, {slotLabel(slot)}
      </p>
      {slot.where && (
        <p className="flex items-center gap-1.5 text-muted">
          <MapPin size={13} /> {slot.where}
        </p>
      )}
      {slot.people && slot.people.length > 0 && (
        <p className="flex items-center gap-1.5 text-muted">
          <Users size={13} /> {slot.people.join(", ")}
        </p>
      )}
    </div>
  );
}
