/**
 * Le chien de garde du flux de la synchro (sync.ts) : un flux à moitié ouvert (changement de réseau, Mac qui sort de
 * veille, iPhone qui revient) ne dit rien, il se tait. Chaque trame lue, commentaires « : keepalive » compris, est un
 * signe du service ; au-delà de 40 s sans signe, le flux est tenu pour mort et on se reconnecte. À part, sans Electron,
 * pour être testé.
 */

/** Le service envoie « : keepalive » toutes les 15 s, depuis sa première version (apps/sync/src/server.ts) : 40 s, c'est deux de perdus. */
export const SILENCE_MS = 40_000;
/** Le chien de garde regarde toutes les 5 s. */
export const TICK_MS = 5000;
/** Une réponse du service se fait attendre plus longtemps : la connexion ne se fera pas, on réessaie. */
export const OPEN_MS = 10_000;

/** Délai avant de se reconnecter : 0,5 s, puis il double à chaque échec, jusqu'à 10 s. Remis à zéro au premier signe. */
export class Backoff {
  private attempt = 0;
  private readonly min: number;
  private readonly max: number;

  constructor(min = 500, max = 10_000) {
    this.min = min;
    this.max = max;
  }

  next(): number {
    const delay = Math.min(this.max, this.min * 2 ** this.attempt);
    this.attempt = Math.min(this.attempt + 1, 30);
    return delay;
  }

  reset(): void {
    this.attempt = 0;
  }
}

/**
 * Ce que le chien de garde voit à chaque passage : `ok` ; `silent`, le flux se tait depuis trop longtemps ; `woke`, il
 * n'a pas pu passer depuis un moment (l'ordinateur dormait, iOS avait suspendu l'app) : ce n'est pas le service qui
 * s'est tu, mais la connexion est sans doute morte en route, on se reconnecte sans attendre.
 */
export type Look = "ok" | "silent" | "woke";

export class Silence {
  /** Le dernier signe du service (0 : aucun encore). */
  heard = 0;
  /** Le début de l'attente : le démarrage de l'app, ou le réveil. */
  private since: number;
  /** L'ouverture de la connexion en cours : elle a droit à toute la durée avant d'être tenue pour muette. */
  private armed: number;
  private looked: number;
  private readonly now: () => number;
  private readonly limit: number;
  private readonly tick: number;

  constructor(now: () => number = Date.now, limit = SILENCE_MS, tick = TICK_MS) {
    this.now = now;
    this.limit = limit;
    this.tick = tick;
    this.since = this.armed = this.looked = now();
  }

  /** Une trame, ou un commentaire, du service. */
  beat(): void {
    this.heard = this.now();
  }

  /** Une nouvelle connexion part. */
  arm(): void {
    this.armed = this.now();
  }

  /** Depuis quand le service n'a rien dit (depuis le début de l'attente, s'il n'a encore rien dit). */
  quiet(): number {
    return this.now() - Math.max(this.heard, this.since);
  }

  /** Muet depuis plus de 40 s : la connexion au service est perdue (la bande « Connexion perdue »). */
  lost(): boolean {
    return this.quiet() > this.limit;
  }

  look(): Look {
    const now = this.now();
    const gap = now - this.looked;
    this.looked = now;
    if (gap > this.tick * 3) {
      this.since = this.armed = now;
      return "woke";
    }
    return now - Math.max(this.heard, this.since, this.armed) > this.limit ? "silent" : "ok";
  }
}
