import { Building2, Cake, Mail, MapPin, MessageSquare, Navigation, Phone, Sparkles } from "lucide-react";
import { useState } from "react";
import { openContact, openLink, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, dayLabel, parts } from "./Frame";
import { directions } from "./Places";
import type { Body } from "./types";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

/** Le prochain anniversaire, en jours. */
function nextBirthday(iso: string | undefined): { date: Date; days: number } | null {
  const p = parts(iso);
  if (!p) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let next = new Date(today.getFullYear(), p.date.getMonth(), p.date.getDate());
  if (next < today) next = new Date(today.getFullYear() + 1, p.date.getMonth(), p.date.getDate());
  return { date: next, days: Math.round((next.getTime() - today.getTime()) / 86_400_000) };
}

/**
 * Vue Personne (ticket 38) : une fiche contact, avec les bons gestes. Appeler et écrire un SMS ouvrent l'app de
 * l'appareil ; « Écrire un mail » et « Écrire avec Orion » demandent à l'agent un brouillon (vue Brouillon).
 */
export function PersonBody({ view, conversationId }: Body) {
  const s = view.spec;
  const name = String(s.name || view.title || "");
  const phones = (s.phones as string[] | undefined) ?? [];
  const emails = (s.emails as string[] | undefined) ?? [];
  const notes = (s.notes as string[] | undefined) ?? [];
  const birthday = nextBirthday(typeof s.birthday === "string" ? s.birthday : undefined);
  const [error, setError] = useState<string | null>(null);
  const ask = (text: string) => void say(conversationId, text).catch((e) => setError(ipcError(e)));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[16px] font-semibold text-accent">{initials(name)}</span>
        <div className="min-w-0">
          <p className="text-[16px] font-semibold">{name}</p>
          {Boolean(s.relation || s.company) && (
            <p className="flex items-center gap-1 text-[13px] text-muted">
              {typeof s.company === "string" && <Building2 size={12} />}
              {[s.relation, s.company].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-1 text-[14px]">
        {phones.map((p) => (
          <p key={p} className="flex items-center gap-2">
            <Phone size={14} className="text-faint" /> {p}
          </p>
        ))}
        {emails.map((e) => (
          <p key={e} className="flex items-center gap-2">
            <Mail size={14} className="text-faint" /> {e}
          </p>
        ))}
        {typeof s.address === "string" && (
          <button type="button" onClick={() => directions({ name, address: String(s.address) })} className="flex items-center gap-2 text-left hover:text-accent">
            <MapPin size={14} className="text-faint" /> {s.address}
            <Navigation size={12} className="text-accent" />
          </button>
        )}
        {birthday && (
          <p className="flex items-center gap-2">
            <Cake size={14} className="text-faint" /> Anniversaire {birthday.days === 0 ? "aujourd'hui 🎉" : `${dayLabel(`${birthday.date.getFullYear()}-${String(birthday.date.getMonth() + 1).padStart(2, "0")}-${String(birthday.date.getDate()).padStart(2, "0")}`)} (dans ${birthday.days} j)`}
          </p>
        )}
      </div>
      {notes.length > 0 && (
        <div className="rounded-xl bg-field px-3 py-2">
          <p className="mb-0.5 section-label">À retenir</p>
          {notes.map((n, i) => (
            <p key={i} className="text-[13px]">
              {n}
            </p>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {phones[0] && (
          <Action icon={Phone} primary onClick={() => openContact("tel", phones[0])}>
            Appeler
          </Action>
        )}
        {phones[0] && (
          <Action icon={MessageSquare} onClick={() => openContact("sms", phones[0])}>
            SMS
          </Action>
        )}
        {emails[0] && (
          <Action icon={Mail} onClick={() => ask(`Prépare un mail pour ${name} (${emails[0]}) et montre-le-moi en brouillon.`)}>
            Écrire un mail
          </Action>
        )}
        <Action icon={Sparkles} onClick={() => ask(`Qu'est-ce que je me suis dit avec ${name} dernièrement ? Retrouve nos derniers échanges.`)}>
          Nos derniers échanges
        </Action>
        {birthday && birthday.days > 0 && (
          <Action icon={Cake} onClick={() => ask(`Rappelle-moi l'anniversaire de ${name} la veille, chaque année.`)}>
            Me le rappeler
          </Action>
        )}
        {typeof s.url === "string" && (
          <Action onClick={() => openLink(String(s.url))}>Sa page</Action>
        )}
      </div>
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}
