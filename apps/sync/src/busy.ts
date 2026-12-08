/**
 * Quand tous les moteurs de l'agent sont saturés (ticket 21), dans un groupe mené par le service : Hermes a déjà essayé
 * ses moteurs de secours et attendu quelques minutes, et la réponse échoue sur « 429 » ou « overloaded ». Le tour n'est
 * pas perdu : il repart tout seul, plus tard, comme « Réessayer » (`retry` : la même bulle, le même message, sans
 * doubler la session). Mêmes règles que l'app (apps/desktop/src/shared/busy.ts) : 2, 5, 10, 20, 30 min, puis toutes
 * les 30 min, pendant 6 h au plus. Une conversation directe, c'est l'appareil qui a mené la réponse qui la relance.
 *
 * - L'état est sur la réponse (`busy`, `device: "orion-sync"`) : les apps montrent « Je renvoie ton message tout
 *   seul… », « Réessayer maintenant » (leur « Réessayer » habituel) et « Annuler », qu'elles écrivent sur la réponse
 *   (`end: "cancelled"`) par la synchro.
 * - Le tour à refaire (les membres et leurs consignes, jamais leurs clés) est gardé dans `busy_turns` : il survit à un
 *   redémarrage du service. Un essai coupé par un redémarrage repart, sans compter comme un échec.
 * - Un nouveau message de l'utilisateur dans le groupe arrête l'attente ; Stop pendant l'essai aussi ; « Réessayer
 *   maintenant » commence une nouvelle série si ça sature encore.
 */
import { busyTurn, busyTurns, dropBusyTurn, markBusyTurn, putBusyTurn, record, type BusyTurnRow } from "./db.ts";
import type { Message, TurnRequest } from "./groups.ts";

type Busy = NonNullable<Message["busy"]>;

const DEVICE = "orion-sync";
const DEFAULT_DELAYS_MS = [2, 5, 10, 20, 30].map((minutes) => minutes * 60_000);
/** Les attentes entre deux essais (BUSY_DELAYS_MS, en ms séparées par des virgules : les tests les raccourcissent). */
const DELAYS_MS = (() => {
  const custom = (process.env.BUSY_DELAYS_MS ?? "").split(",").map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return custom.length ? custom : DEFAULT_DELAYS_MS;
})();
const GIVE_UP_MS = Number(process.env.BUSY_GIVE_UP_MS ?? 6 * 3600_000);
const TICK_MS = Number(process.env.BUSY_TICK_MS ?? 30_000);

/**
 * Le moteur de l'agent est saturé, ses moteurs de secours aussi : une attente, pas une panne (comme `engineBusy`,
 * apps/desktop/src/shared/errors.ts). Pas la limite de tâches simultanées de Hermes.
 */
export function engineBusy(raw: string | undefined): boolean {
  const text = raw ?? "";
  return /\b429\b|rate.?limit|too many requests|overloaded|surcharg|temporarily unavailable/i.test(text) && !/trop de tâches|too many tasks/i.test(text);
}

/** Un échec de plus : le prochain essai, ou la fin (trop longtemps). `before` : l'état avant cet essai (absent : le premier). */
export function failedAgain(before: Pick<Busy, "since" | "attempt"> | undefined, now: number): Busy {
  const attempt = (before?.attempt ?? 0) + 1;
  const since = before?.since ?? now;
  const next = now + (DELAYS_MS[attempt - 1] ?? DELAYS_MS[DELAYS_MS.length - 1]);
  return next - since > GIVE_UP_MS ? { since, attempt, device: DEVICE, end: "gaveUp" } : { since, attempt, next, device: DEVICE };
}

type Deps = {
  /** Refait le tour dans la même bulle (groups.ts, `startTurn` avec `retry`) ; false : elle ne peut plus être remplacée. */
  retry: (token: string | undefined, request: TurnRequest) => Promise<boolean>;
  /** Récrit une réponse (groups.ts). */
  save: (conversationId: string, message: Message) => Promise<void>;
};

let deps: Deps | null = null;
/** La clé d'une app d'avant les comptes, en mémoire seulement (jamais écrite), pour refaire son tour. */
const tokens = new Map<string, string>();
/** Les essais partis d'ici depuis le démarrage : un essai `running` absent d'ici a été coupé par un redémarrage. */
const firing = new Set<string>();
let ticking = false;

export function startBusy(next: Deps): void {
  deps = next;
  // Une base injoignable un instant (Postgres qui redémarre) ne doit pas arrêter le service : l'erreur est notée.
  const timer = setInterval(() => void tick().catch((e: unknown) => console.error("Busy turns:", e)), TICK_MS);
  timer.unref();
}

/**
 * La fin d'un tour de groupe (groups.ts) : saturé, `reply.busy` dit quand il repartira, et le tour est gardé ; sinon,
 * l'attente est finie. `later` : d'autres messages attendent leur tour, ils passent avant (pas de nouvel essai).
 */
export async function afterTurn(turn: TurnRequest & { token?: string }, reply: Message, later: boolean): Promise<void> {
  const row = await busyTurn(reply.id);
  // Un essai parti d'ici continue la série ; « Réessayer maintenant » (l'app) en commence une nouvelle.
  const auto = row?.running && firing.has(reply.id) ? row : undefined;
  firing.delete(reply.id);
  if (reply.status === "error" && engineBusy(reply.error) && !later) reply.busy = failedAgain(auto, Date.now());
  if (!reply.busy || reply.busy.end) {
    if (row) await dropBusyTurn(reply.id);
    tokens.delete(reply.id);
    return;
  }
  const { token, retry: _retry, ...request } = turn;
  const kept = { ...request, members: request.members.map(({ key: _key, ...m }) => m) };
  await putBusyTurn({ replyId: reply.id, conversationId: turn.conversation.id, request: kept, since: reply.busy.since, attempt: reply.busy.attempt, nextAt: reply.busy.next!, running: false });
  if (token) tokens.set(reply.id, token);
}

/** Un nouveau message de l'utilisateur dans le groupe : les tours saturés qui attendaient ne repartiront pas. */
export async function cancelBusyIn(conversationId: string): Promise<void> {
  if (!deps) return;
  for (const row of await busyTurns(conversationId)) {
    // Un essai en cours va au bout ; le nouveau message passe après lui.
    if (row.running) continue;
    await forget(row, "cancelled");
  }
}

/** Plus d'essai pour ce tour : la ligne de la réponse le dit (`end`). */
async function forget(row: BusyTurnRow, end: NonNullable<Busy["end"]>): Promise<void> {
  await dropBusyTurn(row.replyId);
  tokens.delete(row.replyId);
  const reply = await stored(row.replyId);
  if (!reply?.busy || reply.busy.end) return;
  const { next: _next, ...rest } = reply.busy;
  reply.busy = { ...rest, end };
  await deps!.save(row.conversationId, reply);
}

async function stored(replyId: string): Promise<Message | null> {
  const data = (await record("message", replyId))?.data as Message | null | undefined;
  return data ? { ...data, id: replyId } : null;
}

/** Toutes les 30 s : les tours dont l'heure est venue repartent. */
async function tick(): Promise<void> {
  if (!deps || ticking) return;
  ticking = true;
  try {
    for (const row of await busyTurns()) await check(row).catch((e: unknown) => console.error(`Busy turn ${row.replyId}:`, e));
  } finally {
    ticking = false;
  }
}

async function check(row: BusyTurnRow): Promise<void> {
  const reply = await stored(row.replyId);
  // La conversation ou la réponse a été supprimée.
  if (!reply) {
    firing.delete(row.replyId);
    return void (await dropBusyTurn(row.replyId));
  }
  // Un essai en cours (d'ici, ou « Réessayer maintenant » d'une app) : sa fin dira la suite (`afterTurn`).
  if (reply.status === "running") return;
  const now = Date.now();
  if (row.running) {
    // Parti d'ici et fini sans réponse (arrêté, personne à répondre) : l'attente est finie.
    if (firing.delete(row.replyId)) return void (await dropBusyTurn(row.replyId));
    // Coupé par un redémarrage du service : il repart, sans compter comme un échec.
    const busy = failedAgain({ since: row.since, attempt: row.attempt - 1 }, now);
    reply.busy = busy;
    await deps!.save(row.conversationId, reply);
    if (busy.end) return void (await dropBusyTurn(row.replyId));
    return void (await markBusyTurn(row.replyId, false, busy.next));
  }
  if (row.nextAt > now) return;
  // Annulé dans une app, relancé à la main, ou fini autrement : plus rien à refaire.
  if (reply.status !== "error" || !reply.busy || reply.busy.end) {
    tokens.delete(row.replyId);
    return void (await dropBusyTurn(row.replyId));
  }
  if (now - row.since > GIVE_UP_MS) return forget(row, "gaveUp");
  const request = row.request as TurnRequest;
  // Le message tel qu'il est maintenant (le service y a écrit qui répond) ; supprimé, plus rien à refaire.
  const user = await stored(request.user.id);
  if (!user) return forget(row, "cancelled");
  await markBusyTurn(row.replyId, true);
  firing.add(row.replyId);
  if (await deps!.retry(tokens.get(row.replyId), { ...request, user, retry: row.replyId })) return;
  firing.delete(row.replyId);
  await dropBusyTurn(row.replyId);
}
