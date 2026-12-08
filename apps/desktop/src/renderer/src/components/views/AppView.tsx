import { ArrowUpRight, Reply } from "lucide-react";
import { useState } from "react";
import { openLink, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Badge, dayLabel, whenLabel } from "./Frame";
import type { Body } from "./types";

type Item = { title: string; subtitle?: string; state?: string; date?: string; url?: string; meta?: string[] };
const STATE_TONE = (s: string) => (/done|closed|merged|termin|fait|résolu|complete/i.test(s) ? "good" : /progress|cours|review|open|ouvert/i.test(s) ? "info" : /block|bloqu|urgent|late|retard/i.test(s) ? "bad" : undefined);
const pad = (n: number) => String(n).padStart(2, "0");
/** Une date de l'application (ISO, souvent en UTC) à l'heure de l'appareil. */
const when = (d?: string) => {
  // Une date seule (un événement sur la journée, une échéance) : ce jour-là, sans heure. `Date.parse` la lit à minuit à
  // Greenwich : elle s'affichait « 1 h » chez nous, et la veille à l'ouest.
  if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) return dayLabel(d);
  const t = d ? Date.parse(d) : NaN;
  if (!Number.isFinite(t)) return "";
  const x = new Date(t);
  return whenLabel(`${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`);
};

/**
 * Vue d'une application connectée (ticket 34) : le résultat que le service a rangé au passage (apps/sync/src/appviews.ts),
 * à sa façon selon l'application. Des messages comme des messages, des tickets comme des tickets, le reste en liste.
 */
export function AppBody({ view, large, conversationId }: Body) {
  const s = view.spec;
  const form = String(s.form ?? "generic");
  const app = String(s.app ?? "");
  const items = (s.items as Item[] | undefined) ?? [];
  const [error, setError] = useState<string | null>(null);
  const shown = large ? items : items.slice(0, 12);
  return (
    <div className="flex flex-col">
      {shown.map((it, i) => (
        <div key={i} className="group/app flex items-start gap-2.5 border-b border-border py-2 last:border-0">
          {form === "messages" ? (
            <div className="min-w-0 flex-1">
              <p className="flex items-baseline gap-2 text-[13px]">
                <span className="font-semibold">{it.subtitle ?? "Quelqu'un"}</span>
                <span className="text-[11px] text-faint">{when(it.date)}</span>
              </p>
              <p className="text-[14px] leading-snug whitespace-pre-line">{it.title}</p>
              {it.meta && <p className="mt-0.5 text-[12px] text-accent">{it.meta.join(" · ")}</p>}
            </div>
          ) : (
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-1.5 text-[14px]">
                {form === "tickets" && it.meta?.[0] && <span className="text-[12px] font-medium text-faint tabular-nums">{it.meta[0]}</span>}
                <span className="font-medium">{it.title}</span>
                {it.state && <Badge text={it.state} tone={STATE_TONE(it.state)} />}
              </p>
              {(it.subtitle || it.date) && <p className="text-[12px] text-muted">{[it.subtitle, when(it.date)].filter(Boolean).join(" · ")}</p>}
            </div>
          )}
          <span className="flex shrink-0 gap-1 opacity-60 group-hover/app:opacity-100 ios:opacity-100">
            {form === "messages" && (
              <button type="button" title="Répondre avec Orion" aria-label="Répondre avec Orion" onClick={() => void say(conversationId, `Prépare une réponse sur ${app} à ce message de ${it.subtitle ?? "quelqu'un"} : « ${it.title.slice(0, 300)} ». Montre-la-moi avant de l'envoyer.`).catch((e) => setError(ipcError(e)))} className="rounded-md p-1 text-muted hover:bg-hover">
                <Reply size={13} />
              </button>
            )}
            {it.url && (
              <button type="button" title={`Ouvrir dans ${app}`} aria-label={`Ouvrir dans ${app}`} onClick={() => openLink(it.url)} className="rounded-md p-1 text-muted hover:bg-hover">
                <ArrowUpRight size={13} />
              </button>
            )}
          </span>
        </div>
      ))}
      {!large && items.length > shown.length && <p className="pt-1.5 text-[12px] text-muted">Et {items.length - shown.length} autres : ouvre la vue en grand.</p>}
      {error && <p className="pt-1 text-[12px] text-danger">{error}</p>}
    </div>
  );
}
