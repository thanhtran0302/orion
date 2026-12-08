/**
 * La vue Mail sans passer par l'agent (ticket 29) : lire un fil, archiver, marquer comme lu et annuler, par le service
 * du serveur (fonction « mail-direct », apps/sync/src/mailDirect.ts), avec la clé de cet appareil. Rien n'est gardé sur
 * l'appareil, sauf le dernier fil lu, quelques minutes, pour le rouvrir sans relire Gmail.
 *
 * Chaque appel rend un `MailResult` plutôt qu'une erreur : la vue sait ainsi quand retomber sur le message à l'agent
 * (`fallback` : pas de boîte Gmail, un mail d'Outlook, un service sans la fonction…).
 */
import { fallsBack, mailActionOf, mailThreadOf, type MailAction, type MailActionKind, type MailRef, type MailResult, type MailThread } from "../shared/mailDirect";
import { fetchService, serviceHas } from "./sync";

const KEEP_MS = 3 * 60_000;
const threads = new Map<string, { thread: MailThread; at: number }>();
const keyOf = (ref: MailRef) => `${ref.account ?? ""}\n${ref.thread ?? ""}\n${ref.message ?? ""}`;

/** Le serveur lit et range les mails lui-même (Orion Sync 0.47.0). */
export function mailDirectAvailable(): boolean {
  return serviceHas("mail-direct");
}

async function call(path: string, init: RequestInit, timeoutMs = 60_000): Promise<MailResult<unknown>> {
  if (!mailDirectAvailable()) return { ok: false, error: "Ton serveur doit être mis à jour pour ça.", fallback: true };
  let res: Response;
  try {
    res = await fetchService(path, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return { ok: false, error: "Ton serveur ne répond pas. Vérifie ta connexion à Internet.", fallback: false };
  }
  const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (res.ok && data) return { ok: true, value: data };
  const code = data?.error?.code;
  return { ok: false, error: data?.error?.message ?? "Gmail ne répond pas pour le moment. Réessaie dans un instant.", fallback: fallsBack(res.status, code) };
}

/** Le fil entier de ce mail, lu dans Gmail (ou gardé depuis moins de 3 minutes). */
export async function readMailThread(ref: MailRef, fresh = false): Promise<MailResult<MailThread>> {
  const kept = threads.get(keyOf(ref));
  if (kept && !fresh && Date.now() - kept.at < KEEP_MS) return { ok: true, value: kept.thread };
  const query = new URLSearchParams(Object.entries(ref).filter(([, v]) => typeof v === "string" && v) as [string, string][]);
  const reply = await call(`/mail/thread?${query}`, { method: "GET" });
  if (!reply.ok) return reply;
  const thread = mailThreadOf(reply.value);
  if (!thread.messages.length) return { ok: false, error: "Ce mail n'est plus dans ta boîte Gmail.", fallback: true };
  for (const [k, v] of threads) if (Date.now() - v.at > KEEP_MS) threads.delete(k);
  threads.set(keyOf(ref), { thread, at: Date.now() });
  return { ok: true, value: thread };
}

/** Le fil gardé ne dit plus vrai après un geste (non lu, boîte de réception). */
function forget(ref: MailRef): void {
  for (const k of threads.keys()) {
    const [, thread, message] = k.split("\n");
    if ((ref.thread && thread === ref.thread) || (ref.message && message === ref.message)) threads.delete(k);
  }
}

/** Archiver ou marquer comme lu, tout de suite, dans Gmail. `context` : pour la ligne du journal. */
export async function mailAction(kind: MailActionKind, ref: MailRef, context: { from?: string; subject?: string; conversationId?: string }): Promise<MailResult<MailAction>> {
  const reply = await call("/mail/actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, ...ref, ...context }) });
  if (!reply.ok) return reply;
  const action = mailActionOf(reply.value);
  if (!action) return { ok: false, error: "Gmail ne répond pas pour le moment. Réessaie dans un instant.", fallback: false };
  forget(ref);
  return { ok: true, value: action };
}

/** « Annuler » : le mail revient dans la boîte de réception, ou redevient non lu. */
export async function undoMailAction(id: string, ref?: MailRef): Promise<MailResult<true>> {
  const reply = await call(`/mail/actions/${encodeURIComponent(id)}/undo`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  if (!reply.ok) return { ...reply, fallback: false };
  if (ref) forget(ref);
  return { ok: true, value: true };
}
