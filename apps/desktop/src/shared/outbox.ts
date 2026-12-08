/**
 * La boîte d'envoi (main/outbox.ts, ticket #15) : ce qui se décide sans Electron, pour être testé.
 *
 * Un message de l'utilisateur qui ne peut pas partir faute de réseau (le run d'une conversation directe, le tour d'un
 * groupe mené par le service) attend sur l'appareil, sans bulle d'erreur, puis part seul au retour du réseau, dans
 * l'ordre d'écriture, une seule fois :
 * - conversation directe : le run repart avec la même clé d'idempotence (l'identifiant de la réponse), que Hermes
 *   reconnaît tant qu'il garde le run (au moins une heure après sa fin, apps/desktop/README.md) ;
 * - groupe mené par le service : la synchro dit d'abord si le service a déjà reçu le message (il l'écrit en acceptant
 *   le tour) ; s'il l'a, rien ne repart.
 */

/** `unsent` : la demande n'a jamais atteint le serveur ; `unknown` : elle a pu arriver (délai dépassé, coupure en route). */
export type SendFailure = "unsent" | "unknown";

/** Une connexion qui ne s'est pas faite (codes de Node, que le plugin d'iOS reprend) : rien n'est parti. */
const NOT_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "EHOSTDOWN", "EADDRNOTAVAIL"]);

/**
 * Une erreur d'envoi qui vient du réseau, pas du serveur : le message peut attendre. `null` : le serveur a répondu (une
 * clé refusée, une demande refusée, une panne), la réponse le dit comme avant.
 */
export function sendFailure(e: unknown): SendFailure | null {
  const error = e as { status?: unknown; name?: unknown; cause?: { code?: unknown; message?: unknown } } | null | undefined;
  if (typeof error?.status === "number") {
    // Ce qui est devant le serveur a répondu : 503, il redémarre ou n'est pas prêt ; 502 et 504, la demande a pu passer.
    if (error.status === 503) return "unsent";
    return error.status === 502 || error.status === 504 ? "unknown" : null;
  }
  if (error?.name === "TimeoutError") return "unknown";
  // fetch : `TypeError("fetch failed")`, avec la cause (Node, et src/fetch.ts sur iOS).
  if (!(e instanceof TypeError) || !error?.cause || typeof error.cause !== "object") return null;
  const code = typeof error.cause.code === "string" ? error.cause.code : "";
  // Un certificat refusé : un portail captif (Wi-Fi d'hôtel, de gare) qui se met en travers, avant le serveur.
  if (NOT_CONNECTED.has(code) || /CERT|SSL|TLS|UNABLE_TO_VERIFY/.test(code)) return "unsent";
  if (/pas de connexion internet|not connected to the internet|no internet connection/i.test(String(error.cause.message ?? ""))) return "unsent";
  return "unknown";
}

/** Un message attend au plus 12 h de partir seul : après, « Pas envoyé · Réessayer ». */
export const WAIT_MS = 12 * 60 * 60_000;
/** Une demande qui a pu arriver chez Hermes ne repart seule que pendant 30 min : il en garde la clé au moins une heure. */
export const UNSURE_WAIT_MS = 30 * 60_000;

/** Un message qui attend dans la boîte d'envoi. */
export type OutboxEntry = {
  /** Le message de l'utilisateur. */
  id: string;
  conversationId: string;
  /** Sa date : l'ordre d'écriture, dans lequel les messages partent. */
  createdAt: number;
  /** Le premier essai (ou le dernier « Réessayer »). */
  since: number;
  failure: SendFailure;
  /** Conversation directe : la réponse dont le run n'est pas parti. Son identifiant resservira de clé à Hermes. */
  replyId?: string;
  /** Les autres messages partis dans la même demande (écrits pendant qu'elle partait) : ils repartent avec elle. */
  together?: string[];
  /** Le tour d'un groupe mené par le service. */
  group?: true;
  /** `queue` (⌘ + Entrée) : attendre la fin de la réponse en cours. */
  queue?: true;
  /** Ne part plus seul (trop vieux) : « Pas envoyé · Réessayer ». */
  failed?: true;
};

/** Trop tard pour partir seul. Un groupe vérifie avant de renvoyer : 12 h, même si la demande a pu arriver. */
export function expired(entry: OutboxEntry, now: number): boolean {
  const wait = entry.failure === "unknown" && !entry.group ? UNSURE_WAIT_MS : WAIT_MS;
  return now - entry.since > wait;
}

/** Les messages qui partent avec un autre (`together`) : ils ne partent jamais seuls. */
function riders(entries: OutboxEntry[]): Set<string> {
  return new Set(entries.flatMap((e) => e.together ?? []));
}

/**
 * Le prochain message à envoyer de chaque conversation : le plus ancien qui part seul. Ceux qui ne partent plus seuls
 * (« Pas envoyé ») ne bloquent rien : ils le sont devenus tous ensemble (`expired` vaut pour toute la conversation), et
 * un message écrit après, l'utilisateur l'a écrit en les voyant.
 */
export function heads(entries: OutboxEntry[]): OutboxEntry[] {
  const riding = riders(entries);
  const first = new Map<string, OutboxEntry>();
  for (const entry of [...entries].sort((a, b) => a.createdAt - b.createdAt)) {
    if (!entry.failed && !riding.has(entry.id) && !first.has(entry.conversationId)) first.set(entry.conversationId, entry);
  }
  return [...first.values()];
}

/** Délai avant le prochain essai : 2 s, puis il double, jusqu'à 1 min. */
export function retryDelay(attempt: number): number {
  return Math.min(60_000, 2000 * 2 ** Math.min(attempt, 10));
}
