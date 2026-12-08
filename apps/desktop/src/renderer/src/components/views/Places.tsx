import { ArrowUpRight, Bed, Bus, Car, CalendarPlus, Landmark, MapPin, Navigation, Plane, Plus, Ship, Star, Train, Utensils, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { openLink, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, Badge, dayLabel } from "./Frame";
import type { Body } from "./types";

type Place = { name: string; lat?: number; lng?: number; address?: string; note?: string; url?: string; kind?: string; badges?: { text: string; tone?: string }[] };
type Step = { title: string; time?: string; kind?: string; place?: string; note?: string; url?: string; lat?: number; lng?: number; duration?: string };
type Day = { date?: string; label?: string; steps: Step[] };

const KINDS: Record<string, LucideIcon> = { vol: Plane, avion: Plane, flight: Plane, plane: Plane, train: Train, bus: Bus, voiture: Car, car: Car, bateau: Ship, boat: Ship, hotel: Bed, hôtel: Bed, repas: Utensils, meal: Utensils, restaurant: Utensils, visite: Landmark, visit: Landmark, "rendez-vous": CalendarPlus, appointment: CalendarPlus, lieu: MapPin, place: MapPin };
const kindIcon = (k?: string) => (k && KINDS[k.toLowerCase()]) || MapPin;

/** Ouvre l'itinéraire dans Plans (Mac, iPhone) : par les coordonnées, à défaut par le nom et l'adresse. */
export function directions(p: { name?: string; title?: string; lat?: number; lng?: number; address?: string; place?: string }): void {
  const q = p.lat !== undefined && p.lng !== undefined ? `daddr=${p.lat},${p.lng}` : `daddr=${encodeURIComponent([p.name ?? p.title, p.address ?? p.place].filter(Boolean).join(", "))}`;
  openLink(`https://maps.apple.com/?${q}`);
}

/**
 * Une carte schématique, dessinée ici : les repères à leur place les uns par rapport aux autres, sans fond de carte (pas
 * de service de cartes tiers, ni clé ni coût). La rose des vents et l'échelle donnent les distances.
 */
function Sketch({ points, center, selected, onSelect, height }: { points: { lat: number; lng: number; label: string }[]; center?: { lat: number; lng: number; label: string }; selected: number | null; onSelect: (i: number) => void; height: number }) {
  const all = [...points, ...(center ? [center] : [])];
  if (all.length === 0) return null;
  const lat0 = all.reduce((s, p) => s + p.lat, 0) / all.length;
  const k = Math.cos((lat0 * Math.PI) / 180);
  const xs = all.map((p) => p.lng * k);
  const ys = all.map((p) => p.lat);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(maxX - minX, maxY - minY, 0.002);
  const W = 480;
  const H = height;
  const pad = 28;
  const scale = Math.min((W - 2 * pad) / span, (H - 2 * pad) / span);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const at = (p: { lat: number; lng: number }) => ({ x: W / 2 + (p.lng * k - cx) * scale, y: H / 2 - (p.lat - cy) * scale });
  // L'échelle : un segment rond (100 m, 500 m, 1 km…) qui tient dans un quart de la largeur.
  const metersPerUnit = 111_320;
  const ticks = [50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000];
  const meters = ticks.find((m) => (m / metersPerUnit) * scale > W / 8) ?? 100_000;
  const bar = (meters / metersPerUnit) * scale;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-xl border border-border bg-[color-mix(in_srgb,var(--ok)_6%,var(--field))]" role="img" aria-label={`Map: ${points.map((p) => p.label).join(", ")}`}>
      {Array.from({ length: 6 }, (_, i) => (
        <line key={`v${i}`} x1={(W / 6) * i} x2={(W / 6) * i} y1={0} y2={H} stroke="var(--border)" strokeWidth={0.5} />
      ))}
      {Array.from({ length: 4 }, (_, i) => (
        <line key={`h${i}`} x1={0} x2={W} y1={(H / 4) * i} y2={(H / 4) * i} stroke="var(--border)" strokeWidth={0.5} />
      ))}
      {center &&
        points.map((p, i) => {
          const a = at(center);
          const b = at(p);
          return <line key={`l${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--accent)" strokeOpacity={selected === i ? 0.7 : 0.18} strokeDasharray="4 4" />;
        })}
      {center && (
        <g transform={`translate(${at(center).x} ${at(center).y})`}>
          <circle r={11} fill="var(--warm)" />
          <path d="M0 -6l1.8 3.7 4 .6-2.9 2.8.7 4L0 3.2-3.6 5.1l.7-4-2.9-2.8 4-.6Z" fill="#fff" />
        </g>
      )}
      {points.map((p, i) => {
        const q = at(p);
        return (
          <g key={i} transform={`translate(${q.x} ${q.y})`} onClick={() => onSelect(i)} className="cursor-pointer">
            <circle r={selected === i ? 13 : 11} fill={selected === i ? "var(--accent)" : "var(--surface)"} stroke="var(--accent)" strokeWidth={2} />
            <text y={4} textAnchor="middle" fontSize={11} fontWeight={700} fill={selected === i ? "#fff" : "var(--accent)"}>
              {i + 1}
            </text>
          </g>
        );
      })}
      <g transform={`translate(${W - pad} ${H - 12})`}>
        <line x1={-bar} x2={0} y1={0} y2={0} stroke="var(--muted)" strokeWidth={2} />
        <text x={-bar / 2} y={-5} textAnchor="middle" fontSize={10} fill="var(--muted)">
          {meters >= 1000 ? `${meters / 1000} km` : `${meters} m`}
        </text>
      </g>
      <text x={14} y={20} fontSize={11} fontWeight={700} fill="var(--faint)">
        N ↑
      </text>
    </svg>
  );
}

/** Vue Lieux (ticket 36) : une carte schématique et la liste, avec « Itinéraire » et « Ajouter au programme ». */
export function PlacesBody({ view, large, conversationId }: Body) {
  const center = view.spec.center as Place | undefined;
  const places = (view.spec.places as Place[] | undefined) ?? [];
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const located = places.map((p, i) => ({ p, i })).filter(({ p }) => p.lat !== undefined && p.lng !== undefined);
  const pointIndex = (i: number) => located.findIndex((x) => x.i === i);
  return (
    <div className="flex flex-col gap-2.5">
      {located.length > 0 && (
        <Sketch
          points={located.map(({ p }) => ({ lat: p.lat!, lng: p.lng!, label: p.name }))}
          center={center?.lat !== undefined && center.lng !== undefined ? { lat: center.lat, lng: center.lng, label: center.name } : undefined}
          selected={selected === null ? null : pointIndex(selected)}
          onSelect={(k) => setSelected(located[k].i)}
          height={large ? 300 : 200}
        />
      )}
      <ol className="flex flex-col m-0 list-none p-0 [&>li]:m-0 [&>li]:p-0">
        {places.map((p, i) => (
          <li key={i} className={`flex flex-col gap-1 rounded-xl px-2 py-2 ${selected === i ? "bg-accent-soft/50" : ""}`}>
            <button type="button" onClick={() => setSelected(selected === i ? null : i)} className="flex items-start gap-2.5 text-left">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border-2 border-accent text-[11px] font-bold text-accent">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-medium">{p.name}</span>
                {(p.note || p.address) && <span className="block text-[12px] text-muted">{[p.note, p.address].filter(Boolean).join(" · ")}</span>}
              </span>
              {p.badges && p.badges.length > 0 && (
                <span className="flex shrink-0 gap-1">
                  {p.badges.slice(0, 2).map((b, k) => (
                    <Badge key={k} text={b.text} tone={b.tone} />
                  ))}
                </span>
              )}
            </button>
            {selected === i && (
              <div className="flex flex-wrap gap-1.5 pl-7">
                <Action icon={Navigation} onClick={() => directions(p)}>
                  Directions
                </Action>
                {p.url && (
                  <Action icon={ArrowUpRight} onClick={() => openLink(p.url)}>
                    Show the page
                  </Action>
                )}
                <Action icon={Plus} onClick={() => void say(conversationId, `Add “${p.name}” to the itinerary.`).catch((e) => setError(ipcError(e)))}>
                  Add to the itinerary
                </Action>
              </div>
            )}
          </li>
        ))}
      </ol>
      {center && (
        <p className="flex items-center gap-1.5 text-[12px] text-muted">
          <Star size={12} className="text-warm" /> {center.name}
        </p>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/** Vue Programme (ticket 36) : une frise par jour, et la carte du jour quand les étapes ont des coordonnées. */
export function TripBody({ view, large, conversationId }: Body) {
  const days = (view.spec.days as Day[] | undefined) ?? [];
  const [day, setDay] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const d = days[Math.min(day, days.length - 1)];
  if (!d) return null;
  const located = d.steps.filter((s) => s.lat !== undefined && s.lng !== undefined);
  return (
    <div className="flex flex-col gap-2.5">
      {days.length > 1 && (
        <div role="tablist" className="flex gap-1 overflow-x-auto">
          {days.map((x, i) => (
            <button key={i} role="tab" aria-selected={i === day} type="button" onClick={() => setDay(i)} className={`shrink-0 rounded-full px-3 py-1 text-[12px] ${i === day ? "bg-accent font-medium text-accent-fg" : "bg-field text-muted"}`}>
              {x.label ?? (x.date ? dayLabel(x.date) : `Day ${i + 1}`)}
            </button>
          ))}
        </div>
      )}
      <div className={`flex gap-3 ${large ? "flex-row" : "flex-col"}`}>
        <ol className="relative m-0 flex min-w-0 flex-1 list-none flex-col gap-2.5 border-l border-border py-0 pr-0 pl-5 [&>li]:m-0 [&>li]:p-0">
          {d.steps.map((s, i) => {
            const Icon = kindIcon(s.kind);
            return (
              <li key={i} className="relative">
                <span className="absolute top-0 -left-[31px] flex size-5 items-center justify-center rounded-full bg-accent text-accent-fg">
                  <Icon size={11} />
                </span>
                <p className="text-[14px]">
                  {s.time && <span className="mr-1.5 font-semibold tabular-nums">{s.time}</span>}
                  <span className="font-medium">{s.title}</span>
                </p>
                {(s.place || s.duration || s.note) && <p className="text-[12px] text-muted">{[s.place, s.duration, s.note].filter(Boolean).join(" · ")}</p>}
                <div className="mt-1 flex gap-2 text-[12px]">
                  {(s.lat !== undefined || s.place) && (
                    <button type="button" onClick={() => directions(s)} className="inline-flex items-center gap-1 text-accent">
                      <Navigation size={11} /> Directions
                    </button>
                  )}
                  {s.url && (
                    <button type="button" onClick={() => openLink(s.url)} className="inline-flex items-center gap-1 text-accent">
                      <ArrowUpRight size={11} /> The page
                    </button>
                  )}
                  {large && days.length > 1 && (
                    <button type="button" onClick={() => void say(conversationId, `In the itinerary “${view.title}”, move “${s.title}” ${day < days.length - 1 ? "to the next day" : "to the day before"}, and recalculate the routes.`).catch((e) => setError(ipcError(e)))} className="text-muted hover:text-text">
                      {day < days.length - 1 ? "To the next day" : "To the day before"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        {located.length > 1 && (
          <div className={large ? "w-1/2 shrink-0" : ""}>
            <Sketch points={located.map((s) => ({ lat: s.lat!, lng: s.lng!, label: s.title }))} selected={null} onSelect={() => {}} height={large ? 320 : 180} />
          </div>
        )}
      </div>
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}
