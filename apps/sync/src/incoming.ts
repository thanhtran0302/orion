/**
 * Ce qui arrive par compte.orionspace.app (ticket 49, et le contrat des événements de #12) : le serveur n'ouvre aucune
 * route publique de plus. Les appels de l'adresse web d'une routine (`https://compte.orionspace.app/h/<jeton>`) sont
 * reçus là-bas, rangés 7 jours dans une file par serveur, et lus ici par une longue attente :
 *
 *   GET {ACCOUNT_ISSUER}/api/connect/events?after=<seq>&wait=25&limit=50   (clé de serveur, en-tête X-Orion-Poller)
 *
 * orionspace.ai acquitte tout ce qui est ≤ `after`, puis rend les suivants dans l'ordre, en attendant au plus `wait`
 * secondes. Un seul lecteur à la fois par serveur (409 pour un autre : on attend 30 s). Le curseur (table
 * `incoming_cursor`) n'avance qu'**après** que chaque événement est rangé dans `trigger_events` (triggers.ts) : un
 * redémarrage n'en perd aucun, et un serveur arrêté une heure retrouve ses appels.
 *
 * La même file porte le courrier des agents (ticket 50, courrier.ts) : un événement `mail` par mail reçu à l'adresse
 * d'un agent, rangé (téléchargé, déchiffré, gardé dans `agent_mail`) avant que le curseur avance. Un événement d'une
 * autre sorte, ou d'une sorte que personne n'écoute ici, fait avancer le curseur sans rien faire.
 *
 * La longue attente ne tourne que tant que quelqu'un en a besoin (`wanted`) : une routine qui écoute une adresse web,
 * ou une adresse d'agent ouverte. Les adresses des routines se créent, se changent et se retirent là-bas
 * (`/api/connect/hooks`) ; l'adresse entière n'est donnée qu'une fois, à la création.
 */
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { appsAvailable } from "./apps.ts";
import { incomingCursor, saveIncomingCursor } from "./db.ts";
import { HttpError } from "./errors.ts";

const ISSUER = (process.env.ACCOUNT_ISSUER ?? "").replace(/\/+$/, "");
const SERVER_KEY = process.env.ACCOUNT_SERVER_KEY ?? "";
const WAIT_S = Math.min(25, Math.max(0, Number(process.env.INCOMING_WAIT_S ?? 25)));
const IDLE_MS = Number(process.env.INCOMING_IDLE_MS ?? 30_000);
const RETRY_MS = Number(process.env.INCOMING_RETRY_MS ?? 10_000);
const TIMEOUT_MS = 15_000;
/** Ce processus, pour le bail de la longue attente : un autre service (une ancienne version qui s'arrête) attend son tour. */
const POLLER = `${hostname().slice(0, 40)}-${process.pid}-${randomBytes(4).toString("hex")}`;

/** Un appel reçu par orionspace.ai : `body`, le JSON (ou le texte, ou le formulaire) tel qu'il est arrivé. */
export type HookEvent = { seq: number; hookId: string; receivedAt: number; body: unknown };
/** Un mail reçu à l'adresse d'un agent (ticket 50) : `body`, ce qu'orionspace.ai en dit (jamais le mail lui-même). */
export type MailEvent = { seq: number; receivedAt: number; body: unknown };

/** Qui lit la file : les routines (`hooks`), le courrier des agents (`mail`). */
type Deps = {
  /** Range ces appels ; le curseur n'avance qu'une fois la promesse tenue. */
  hooks?: (events: HookEvent[]) => Promise<void>;
  /** Range ces mails ; le curseur n'avance qu'une fois la promesse tenue. */
  mail?: (events: MailEvent[]) => Promise<void>;
  /** En a-t-il besoin en ce moment ? Personne : pas de longue attente. */
  wanted: () => Promise<boolean>;
};

const readers: Deps[] = [];
let ready = false;
let started = false;

/** orionspace.ai sait garder les appels (sa file répond) : la fiche peut proposer « Quand un service l'appelle ». */
export function incomingReady(): boolean {
  return ready;
}

const headers = (extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${SERVER_KEY}`, ...extra });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

/** Une page de la file : ce qui suit `after`, en attendant au plus `wait` secondes. `last` : son dernier numéro, toutes sortes comprises. */
async function page(after: number, wait: number): Promise<{ status: number; hooks: HookEvent[]; mail: MailEvent[]; last: number }> {
  const res = await fetch(`${ISSUER}/api/connect/events?after=${after}&wait=${wait}&limit=50`, {
    headers: headers({ "X-Orion-Poller": POLLER }),
    signal: AbortSignal.timeout(wait * 1000 + TIMEOUT_MS),
  });
  if (!res.ok) return { status: res.status, hooks: [], mail: [], last: after };
  const data = (await res.json()) as { events?: Record<string, unknown>[] };
  const all = data.events ?? [];
  const hooks = all.flatMap((e): HookEvent[] =>
    e.kind === "hook" && typeof e.seq === "number" && typeof e.hookId === "string" ? [{ seq: e.seq, hookId: e.hookId, receivedAt: Number(e.receivedAt) || Date.now(), body: e.body ?? null }] : [],
  );
  const mail = all.flatMap((e): MailEvent[] => (e.kind === "mail" && typeof e.seq === "number" ? [{ seq: e.seq, receivedAt: Number(e.receivedAt) || Date.now(), body: e.body ?? null }] : []));
  return { status: 200, hooks, mail, last: Math.max(after, ...all.map((e) => Number(e.seq) || 0)) };
}

/**
 * Un lecteur de plus pour la file (les routines, le courrier des agents). Une seule longue attente pour tous, qui tourne
 * tant que l'un d'eux en a besoin. Il suffit d'orionspace.ai et de la clé de ce serveur (ACCOUNT_ISSUER,
 * ACCOUNT_SERVER_KEY : `appsAvailable`), sans autre condition.
 */
export function startIncoming(deps: Deps): void {
  if (!appsAvailable()) return;
  readers.push(deps);
  if (started) return;
  started = true;
  void (async () => {
    for (;;) {
      try {
        if (!ready) {
          // orionspace.ai a-t-il la file ? (Un Worker d'avant le ticket 49 répond 404.)
          // 409 : la file existe, mais l'ancien service (qui s'arrête) tient encore le bail, 90 s au plus. La boucle
          // attend son tour (30 s) au lieu de se taire 10 min après chaque redémarrage.
          const { status } = await page(await incomingCursor(), 0);
          ready = status === 200 || status === 409;
          if (!ready) {
            await sleep(10 * 60_000);
            continue;
          }
        }
        if (!(await anyWanted())) {
          await sleep(IDLE_MS);
          continue;
        }
        const after = await incomingCursor();
        const asked = Date.now();
        const { status, hooks, mail, last } = await page(after, WAIT_S);
        if (status === 409) {
          await sleep(30_000);
          continue;
        }
        if (status !== 200) {
          console.error(`File de compte.orionspace.app : elle répond ${status}.`);
          await sleep(RETRY_MS);
          continue;
        }
        if (last <= after) {
          // Une file qui répond tout de suite sans rien (elle ne fait pas attendre) : on ne la relance pas en boucle.
          if (Date.now() - asked < 1000) await sleep(Math.min(IDLE_MS, 5000));
          continue;
        }
        // Chacun range les siens ; ce que personne n'écoute ici (une autre sorte) fait seulement avancer le curseur.
        for (const r of readers) {
          if (hooks.length && r.hooks) await r.hooks(hooks);
          if (mail.length && r.mail) await r.mail(mail);
        }
        await saveIncomingCursor(last);
      } catch (e) {
        console.error("File de compte.orionspace.app :", (e as Error).message);
        await sleep(RETRY_MS);
      }
    }
  })();
}

/** L'un des lecteurs en a-t-il besoin ? L'erreur de l'un n'arrête pas les autres. */
async function anyWanted(): Promise<boolean> {
  for (const r of readers) {
    if (await r.wanted().catch(() => false)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- Les adresses

const UNAVAILABLE = "L'adresse de la routine n'a pas pu être préparée : réessaie dans un instant.";

async function hooksCall(method: string, path: string, body?: unknown): Promise<{ id: string; url: string } | null> {
  let res: Response;
  try {
    res = await fetch(`${ISSUER}/api/connect/hooks${path}`, {
      method,
      headers: headers(body === undefined ? {} : { "Content-Type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    console.error("Adresse d'une routine :", (e as Error).message);
    throw new HttpError(503, UNAVAILABLE);
  }
  if (method === "DELETE" && (res.ok || res.status === 404 || res.status === 410)) return null;
  if (!res.ok) {
    console.error(`Adresse d'une routine : compte.orionspace.app répond ${res.status}.`);
    throw new HttpError(503, UNAVAILABLE);
  }
  const data = (await res.json()) as { id?: unknown; url?: unknown };
  if (typeof data.id !== "string" || typeof data.url !== "string") throw new HttpError(503, UNAVAILABLE);
  return { id: data.id, url: data.url };
}

/** Une nouvelle adresse : `url` entière, donnée cette fois seulement. */
export async function createHook(label?: string): Promise<{ id: string; url: string }> {
  return (await hooksCall("POST", "", label ? { label } : {}))!;
}

/** Une nouvelle adresse à la place de l'ancienne, qui ne marche plus (410). */
export async function rotateHook(id: string): Promise<{ id: string; url: string }> {
  return (await hooksCall("POST", `/${encodeURIComponent(id)}/rotate`, {}))!;
}

export async function deleteHook(id: string): Promise<void> {
  await hooksCall("DELETE", `/${encodeURIComponent(id)}`);
}
