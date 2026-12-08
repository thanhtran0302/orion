/**
 * Moteurs saturés (ticket 21, les règles dans shared/busy.ts) : une réponse menée ici qui échoue parce que tous les
 * moteurs de l'agent sont saturés repart toute seule, plus tard, par le chemin de « Réessayer » (la même bulle, la même
 * session). Le même code sur le Mac et sur l'iPhone. Les groupes menés par le service, c'est lui (apps/sync/src/busy.ts).
 *
 * - À la fin d'une réponse (`noticeBusy` : après chaque run, après une reprise, à chaque synchro) : saturée, elle
 *   attend son prochain essai (`busy`, sur la réponse : tous les appareils voient la ligne) ; aboutie, arrêtée ou en
 *   échec pour une autre raison, l'attente s'arrête. Une réponse partie d'ici dont le service a écrit la fin (app
 *   fermée, iPhone en veille pendant la réponse) compte aussi : `busy-runs.json` garde les dernières parties d'ici.
 * - Seul l'appareil noté sur la réponse (`device`) la relance : le Mac et l'iPhone ne la renvoient jamais tous les deux.
 * - À l'heure dite, si elle est toujours la dernière réponse à relancer (`retryable`) et que le serveur répond, elle
 *   repart. Sans réseau, ou une autre réponse en cours, on revient une minute plus tard, sans compter d'essai.
 * - Un nouveau message de l'utilisateur dans la conversation, Stop pendant l'essai, « Réessayer maintenant » (la bulle
 *   repart de zéro, une nouvelle série si ça sature encore) ou « Annuler » arrêtent l'attente.
 *
 * Pourquoi pas la boîte d'envoi (outbox.ts) : elle renvoie des messages de l'utilisateur au retour du réseau, en
 * effaçant leur réponse ; ici la réponse reste, avec sa ligne, et repart à une heure donnée.
 *
 * Sans Electron (le dossier et le reste arrivent par `startBusyRetries`), pour être testé.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BusyRetry, ChatMessage, Conversation } from "../shared/types";
import { BUSY_GIVE_UP_MS, failedAgain, waitingBusy } from "../shared/busy";
import { engineBusy } from "../shared/errors";
import { retryable } from "../shared/retry";

export type BusyDeps = {
  /** userData. */
  dir: string;
  conversation: (id: string) => Conversation | undefined;
  conversations: () => Conversation[];
  publish: (conversation: Conversation, message: ChatMessage) => void;
  /** L'identifiant de cet appareil auprès du service (sync.ts). */
  device: () => string | null;
  /** Un groupe mené par le service : c'est lui qui relance. */
  ledByService: (conversation: Conversation) => boolean;
  /** Le serveur répond-il ? */
  reachable: () => Promise<boolean>;
  /** « Réessayer » : la réponse repart dans la même bulle (index.ts). Rend la main dès qu'elle est repartie. */
  retry: (conversation: Conversation, reply: ChatMessage) => Promise<void>;
  now?: () => number;
  /** Les attentes entre deux essais (les tests les raccourcissent). */
  delays?: number[];
};

/** Sans réseau, ou une autre réponse en cours à l'heure dite : on revient dans une minute. */
const LATER_MS = 60_000;
/** Les dernières réponses parties d'ici : de quoi reconnaître la sienne quand le service en a écrit la fin. */
const STARTED_MAX = 100;

let deps: BusyDeps | null = null;
let started: string[] = [];
/** Revenir plus tard, sans toucher à l'heure affichée : par réponse, en mémoire. */
const later = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | undefined;
let firing = false;

const now = () => (deps?.now ?? Date.now)();
const startedFile = () => join(deps!.dir, "busy-runs.json");

export function startBusyRetries(next: BusyDeps): void {
  deps = next;
  try {
    const list = JSON.parse(readFileSync(startedFile(), "utf8")) as unknown;
    started = Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
  } catch {
    started = []; // premier lancement
  }
  schedule();
}

/** Les essais s'arrêtent (les tests). */
export function stopBusyRetries(): void {
  clearTimeout(timer);
  deps = null;
  started = [];
  later.clear();
}

/** Un run vient de partir d'ici (`onRunStarted`) : s'il sature et que le service en écrit la fin, la relance sera d'ici. */
export function noteStarted(_conversation: Conversation, reply: ChatMessage): void {
  if (!deps || started.includes(reply.id)) return;
  started = [...started, reply.id].slice(-STARTED_MAX);
  try {
    const tmp = startedFile() + ".tmp";
    writeFileSync(tmp, JSON.stringify(started), { mode: 0o600 });
    renameSync(tmp, startedFile());
  } catch (e) {
    console.warn("Engines overloaded:", (e as Error).message);
  }
}

/**
 * La réponse est partie d'ici (à ce lancement ou à un précédent) : c'est cet appareil qui en fait la suite, quand le
 * service en a écrit la fin pendant que l'app était fermée (index.ts : son repère de lecture, les messages en file).
 */
export function startedHere(replyId: string): boolean {
  return started.includes(replyId);
}

/**
 * Une réponse vient de finir (ou a changé ailleurs) : attend-elle un nouvel essai ? Sans réponse : toutes les
 * conversations (au lancement, après une synchro).
 */
export function noticeBusy(conversation?: Conversation, reply?: ChatMessage): void {
  if (!deps) return;
  const t = now();
  if (conversation && reply) {
    if (review(conversation, reply, t)) deps.publish(conversation, reply);
  } else {
    for (const c of deps.conversations()) {
      const last = retryable(c.messages);
      for (const m of c.messages) {
        if (m.role === "assistant" && (m === last || (m.busy && !m.busy.end)) && review(c, m, t)) deps.publish(c, m);
      }
    }
  }
  schedule();
}

/** « Annuler » : le message ne repartira plus tout seul ; la réponse redevient une erreur avec « Réessayer ». */
export function cancelBusy(conversationId: string, messageId: string): void {
  const conversation = deps?.conversation(conversationId);
  const reply = conversation?.messages.find((m) => m.id === messageId);
  if (!conversation || !reply?.busy || reply.busy.end) return;
  reply.busy = stopped(reply.busy, "cancelled");
  deps!.publish(conversation, reply);
  schedule();
}

/** L'attente s'arrête, sans heure d'essai. */
function stopped(busy: BusyRetry, end: NonNullable<BusyRetry["end"]>): BusyRetry {
  const { next: _next, ...rest } = busy;
  return { ...rest, end };
}

/** Un message de l'utilisateur est venu après la réponse : il passe avant, la réponse ne repart plus. */
function overtaken(conversation: Conversation, reply: ChatMessage): boolean {
  return conversation.messages.slice(conversation.messages.indexOf(reply) + 1).some((m) => m.role === "user");
}

/** Ce que devient l'état d'attente d'une réponse. Renvoie true si elle a changé (à publier). */
function review(conversation: Conversation, reply: ChatMessage, t: number): boolean {
  const me = deps?.device();
  const busy = reply.busy;
  if (!me || reply.role !== "assistant" || busy?.end) return false;
  // L'essai a abouti, ou a été arrêté : l'attente est finie.
  if (reply.status === "done" || reply.status === "passed" || reply.status === "stopped") {
    if (!busy) return false;
    delete reply.busy;
    return true;
  }
  // En cours (un essai, peut-être d'ici), ou déjà en attente de son prochain essai (`fire` s'en charge).
  if (reply.status !== "error" || waitingBusy(busy)) return false;
  // Une réponse en échec qui n'attend pas : la nôtre, relancée d'ici (`busy`) ou partie d'ici ?
  const ours = busy ? busy.device === me : started.includes(reply.id);
  if (!ours || reply.onServer || deps!.ledByService(conversation)) return false;
  if (overtaken(conversation, reply)) {
    if (!busy) return false;
    reply.busy = stopped(busy, "cancelled");
    return true;
  }
  if (!engineBusy(reply.error)) {
    if (!busy) return false;
    delete reply.busy;
    return true;
  }
  // Une première saturation trop ancienne (l'appareil revient après des heures) : la ligne habituelle suffit.
  if (!busy && t - reply.createdAt > BUSY_GIVE_UP_MS) return false;
  reply.busy = failedAgain(busy, me, t, deps!.delays);
  return true;
}

/** Les réponses qui attendent leur prochain essai sur cet appareil, et l'heure où y revenir. */
function due(): { conversation: Conversation; reply: ChatMessage; at: number }[] {
  const me = deps?.device();
  if (!deps || !me) return [];
  const found: { conversation: Conversation; reply: ChatMessage; at: number }[] = [];
  for (const conversation of deps.conversations()) {
    for (const reply of conversation.messages) {
      if (reply.status !== "error" || !waitingBusy(reply.busy) || reply.busy.device !== me) continue;
      found.push({ conversation, reply, at: Math.max(reply.busy.next, later.get(reply.id) ?? 0) });
    }
  }
  return found;
}

function schedule(): void {
  clearTimeout(timer);
  if (!deps || firing) return;
  const first = Math.min(...due().map((d) => d.at));
  if (!Number.isFinite(first)) return;
  timer = setTimeout(() => void fire(), Math.max(0, first - now()));
  (timer as { unref?: () => void }).unref?.();
}

/** L'heure d'un essai : chaque réponse qui l'attend repart, si elle le peut encore. */
async function fire(): Promise<void> {
  if (!deps || firing) return;
  firing = true;
  try {
    for (const { conversation, reply, at } of due()) {
      const t = now();
      if (at > t) continue;
      const busy = reply.busy!;
      if (overtaken(conversation, reply) || deps.ledByService(conversation)) {
        reply.busy = stopped(busy, "cancelled");
        deps.publish(conversation, reply);
        continue;
      }
      if (t - busy.since > BUSY_GIVE_UP_MS) {
        reply.busy = stopped(busy, "gaveUp");
        deps.publish(conversation, reply);
        continue;
      }
      // Une autre réponse en cours dans la conversation, ou pas de réseau : on revient plus tard.
      if (retryable(conversation.messages) !== reply || !(await deps.reachable())) {
        later.set(reply.id, t + LATER_MS);
        continue;
      }
      later.delete(reply.id);
      // L'essai garde le compte (la bulle repart de zéro) : s'il sature encore, l'attente suivante est plus longue.
      const { next: _next, ...carry } = busy;
      try {
        await deps.retry(conversation, reply);
      } catch (e) {
        console.warn("Engines overloaded, trying again:", (e as Error).message);
        later.set(reply.id, t + LATER_MS);
        continue;
      }
      reply.busy = carry;
      deps.publish(conversation, reply);
    }
  } finally {
    firing = false;
    schedule();
  }
}
