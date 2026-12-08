import { ArrowUpRight, CalendarPlus, Check, FileText, Package, Truck } from "lucide-react";
import { useState } from "react";
import { useAgentFile } from "./Files";
import { openLink, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, dayLabel, whenLabel } from "./Frame";
import type { Body } from "./types";

type Line = { label: string; price?: number; quantity?: number };

const STEPS: Record<string, { key: string; label: string }[]> = {
  order: [
    { key: "cart", label: "Panier" },
    { key: "pending", label: "Ton accord" },
    { key: "confirmed", label: "Validée" },
    { key: "shipped", label: "Expédiée" },
    { key: "delivered", label: "Livrée" },
  ],
  booking: [
    { key: "pending", label: "Ton accord" },
    { key: "confirmed", label: "Réservée" },
  ],
  cancellation: [
    { key: "pending", label: "À envoyer" },
    { key: "confirmed", label: "Demandée" },
    { key: "delivered", label: "Effective" },
  ],
};
const ENDED: Record<string, string> = { cancelled: "Annulée", refunded: "Remboursée" };

export const money = (n: number | undefined, currency = "EUR") => (n === undefined ? "" : new Intl.NumberFormat("fr-FR", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "EUR" }).format(n));

/**
 * Vue Commande et réservation (ticket 37) : ce qui est commandé, combien, et où ça en est. Payer n'est jamais un bouton
 * d'ici : le paiement passe par le coffre et le feu vert, avec le montant exact.
 */
export function OrderBody({ view, conversationId }: Body) {
  const s = view.spec;
  const kind = String(s.kind ?? "order");
  const state = String(s.state ?? "cart");
  const steps = STEPS[kind] ?? STEPS.order;
  const reached = steps.findIndex((x) => x.key === state);
  const lines = (s.lines as Line[] | undefined) ?? [];
  const currency = String(s.currency ?? "EUR");
  const tracking = s.tracking as { carrier?: string; url?: string; number?: string } | undefined;
  const download = useAgentFile();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3">
      {ENDED[state] ? (
        <p className="text-[13px] font-medium text-danger">{ENDED[state]}</p>
      ) : (
        <ol className="flex items-center gap-1 m-0 list-none p-0 [&>li]:m-0 [&>li]:p-0">
          {steps.map((x, i) => (
            <li key={x.key} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <span className={`flex size-5 items-center justify-center rounded-full text-[10px] ${i <= reached ? "bg-accent text-accent-fg" : "border border-border text-faint"}`}>{i < reached || (i === reached && i === steps.length - 1) ? <Check size={11} strokeWidth={3} /> : i + 1}</span>
              <span className={`truncate text-[11px] ${i === reached ? "font-semibold" : "text-muted"}`}>{x.label}</span>
            </li>
          ))}
        </ol>
      )}
      {Boolean(s.date || s.place || s.reference) && (
        <div className="flex flex-col gap-0.5 text-[13px]">
          {typeof s.date === "string" && <p className="font-medium">{whenLabel(s.date)}</p>}
          {typeof s.place === "string" && <p className="text-muted">{s.place}</p>}
          {typeof s.reference === "string" && <p className="text-muted">Référence : {s.reference}</p>}
        </div>
      )}
      {lines.length > 0 && (
        <table className="w-full text-[13px]">
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className="border-b border-border">
                <td className="py-1.5">
                  {l.label}
                  {l.quantity && l.quantity > 1 ? <span className="text-muted"> ×{l.quantity}</span> : null}
                </td>
                <td className="py-1.5 text-right tabular-nums">{money(l.price, currency)}</td>
              </tr>
            ))}
            {typeof s.shipping === "number" && (
              <tr className="border-b border-border">
                <td className="py-1.5 text-muted">Livraison</td>
                <td className="py-1.5 text-right tabular-nums">{s.shipping === 0 ? "offerte" : money(s.shipping, currency)}</td>
              </tr>
            )}
            {typeof s.total === "number" && (
              <tr>
                <td className="py-1.5 font-semibold">Total</td>
                <td className="py-1.5 text-right text-[15px] font-semibold tabular-nums">{money(s.total, currency)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {typeof s.expected === "string" && (
        <p className="flex items-center gap-1.5 text-[13px]">
          <Truck size={14} className="text-accent" /> {kind === "order" ? "Livraison prévue" : "Prévu"} {dayLabel(s.expected)}
          {tracking?.carrier ? ` · ${tracking.carrier}` : ""}
        </p>
      )}
      {Array.isArray(s.details) && s.details.length > 0 && (
        <div className="flex flex-col gap-0.5 text-[13px] text-muted">
          {(s.details as string[]).map((d, i) => (
            <p key={i}>• {d}</p>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {tracking?.url && (
          <Action icon={Package} primary onClick={() => openLink(tracking.url)}>
            Suivre le colis
          </Action>
        )}
        {typeof s.attachment === "string" && (
          <Action icon={FileText} onClick={() => void download(String(s.attachment)).catch((e: unknown) => setError(ipcError(e)))}>
            {kind === "booking" ? "Le billet" : "La facture"}
          </Action>
        )}
        {kind === "booking" && typeof s.date === "string" && (
          <Action icon={CalendarPlus} onClick={() => void say(conversationId, `Ajoute à mon agenda la réservation « ${view.title || String(s.merchant ?? "")} », ${whenLabel(String(s.date))}${s.place ? `, à ${String(s.place)}` : ""}.`)}>
            Ajouter à mon agenda
          </Action>
        )}
        {typeof s.url === "string" && (
          <Action icon={ArrowUpRight} onClick={() => openLink(String(s.url))}>
            Voir sur le site
          </Action>
        )}
      </div>
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}
