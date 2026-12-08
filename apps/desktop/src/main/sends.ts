/**
 * Les envois en ton nom (ticket 5 ; apps/sync/src/sends.ts) : un mail ou un message qu'un agent veut envoyer par les
 * applications connectées est retenu par le serveur jusqu'à ton feu vert. Ses fiches (`send`) arrivent par la synchro :
 * l'aperçu exact (compte, destinataires, sujet, texte, pièce jointe), et l'état. La décision repart au serveur, qui
 * fait l'envoi tel quel, une seule fois. Gardées sur l'appareil (sends.json), pour s'afficher tout de suite au lancement.
 *
 * Le feu vert intelligent (ticket 42) : un envoi que tu as demandé toi-même part sans la fenêtre (`leaving`, puis
 * `sent`), et un nouvel essai après un refus est refusé sans elle (`blocked`) ; ils ont une ligne sous la réponse qui
 * les a faits (`lineSends`), jamais la fenêtre ni la notification.
 */
import { app, Notification } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HeldSend } from "../shared/types";
import { fetchService, serviceHas } from "./sync";

const file = () => join(app.getPath("userData"), "sends.json");
let store: Record<string, HeldSend> | null = null;
const listeners = new Set<(list: HeldSend[]) => void>();
let attention: ((send: HeldSend) => void) | undefined;

function load(): Record<string, HeldSend> {
  if (!store) {
    try {
      store = JSON.parse(readFileSync(file(), "utf8")) as Record<string, HeldSend>;
    } catch {
      store = {};
    }
  }
  return store;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
  renameSync(tmp, file());
  const list = listSends();
  for (const listener of listeners) listener(list);
}

export function onSends(listener: (list: HeldSend[]) => void): void {
  listeners.add(listener);
}

/** Un nouvel envoi attend : la fenêtre se montre, ou une notification de macOS si elle n'est pas devant. */
export function onSendAttention(listener: (send: HeldSend) => void): void {
  attention = listener;
}

/** Ceux qui attendent une décision : l'agent attend (`pending`), ou plus tard (`late`). */
export function listSends(): HeldSend[] {
  // Les envois des applications (« sends »), ou les messages du Mac, retenus de la même façon (« device »).
  if (!serviceHas("sends") && !serviceHas("device")) return [];
  return Object.values(load())
    .filter((s) => s.state === "pending" || s.state === "late")
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Les envois partis ou refusés sans fenêtre (ticket 42), avec leur réponse : leur ligne dans la conversation. */
export function lineSends(): HeldSend[] {
  if (!serviceHas("sends") && !serviceHas("device")) return [];
  return Object.values(load())
    .filter((s) => s.messageId && (s.auto || s.state === "blocked"))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Une fiche venue du serveur (synchro). Renvoie true si elle a changé. */
export function putSend(send: HeldSend): boolean {
  const all = load();
  const before = all[send.id];
  if (JSON.stringify(before) === JSON.stringify(send)) return false;
  all[send.id] = send;
  // Les fiches finies ne servent plus : on n'en garde que 50.
  const done = Object.values(all).filter((s) => s.state !== "pending" && s.state !== "late").sort((a, b) => b.createdAt - a.createdAt);
  for (const old of done.slice(50)) delete all[old.id];
  save();
  if (!before && send.state === "pending") attention?.(send);
  return true;
}

export function dropSend(id: string): boolean {
  const all = load();
  if (!all[id]) return false;
  delete all[id];
  save();
  return true;
}

export function clearSends(): void {
  store = {};
  save();
}

/** « Envoyer » ou « Ne pas envoyer » : le serveur fait l'envoi tel quel, une seule fois, ou rien. */
export async function decideSend(id: string, decision: "send" | "cancel"): Promise<HeldSend> {
  const res = await fetchService(`/sends/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision }),
    signal: AbortSignal.timeout(120_000),
  });
  const data = (await res.json().catch(() => ({}))) as { send?: Omit<HeldSend, "id">; error?: { message?: string } };
  if (!res.ok || !data.send) throw new Error(data.error?.message ?? "Ta décision n'est pas arrivée au serveur. Réessaie.");
  const send = { ...data.send, id };
  putSend(send);
  return send;
}

/** La notification de macOS pour un envoi qui attend (iOS : celle du serveur). */
export function notifySend(send: HeldSend, show: () => void): void {
  if (!Notification.isSupported()) return;
  const first = send.previews[0];
  const what = first?.action === "message" ? "un message" : first?.action === "post" ? "une publication" : "un mail";
  const n = new Notification({
    title: `${send.agentName ?? "Ton agent"} veut envoyer ${what}`,
    body: [first?.to.length ? `À ${first.to.join(", ")}` : "", first?.subject ? `« ${first.subject} »` : ""].filter(Boolean).join(" : ") || "Vérifie-le avant qu'il parte.",
  });
  n.on("click", show);
  n.show();
}
