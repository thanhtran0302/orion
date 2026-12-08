/**
 * L'écran des agents : l'ordinateur de Hermes (son « Bot Screen »), que les apps regardent et dont tu peux prendre la main.
 *
 * Hermes sert l'écran par `hermes serve` (deploy/hermes-serve.service), joignable seulement depuis le serveur. Le service
 * lui parle en JSON-RPC (`/api/ws`) avec son jeton (HERMES_SERVE_TOKEN), et les apps n'en reçoivent que :
 * - un ticket à usage unique, valable 30 s, pour ouvrir le flux d'écran que nginx publie sous `/orion/screen/rfb` ;
 * - prendre et rendre la main. Tant que tu l'as, Hermes refuse à l'agent ses outils d'écran et de navigateur, et seul
 *   ton spectateur peut taper ou cliquer.
 * Un spectateur (`viewer`) est créé par Hermes pour une connexion : si le service se reconnecte, l'app en redemande un.
 */
import { createHash } from "node:crypto";
import {
  dashboardAvailable,
  displayStatus,
  forceReleaseDisplay,
  observeDisplay,
  releaseDisplay,
  RpcError,
  startDisplay,
  takeDisplay,
  type DisplayStatus,
} from "./hermes/dashboard.ts";

/** Le chemin public du flux d'écran (deploy/nginx-orion.conf). */
const STREAM_PATH = "/orion/screen/rfb";

export class ScreenError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Qui a la main : l'agent, toi (le spectateur qui demande), ou un autre spectateur (un autre appareil). */
export type ScreenState = { running: boolean; control: "agent" | "you" | "other"; blocker: string | null };

/**
 * Le serveur sait servir l'écran : HERMES_SERVE_URL et HERMES_SERVE_TOKEN configurés, sauf HERMES_SCREEN=false. Chez un
 * client, le tableau de bord de Hermes sert aux tâches planifiées et aux fichiers, mais l'écran n'y est pas installé
 * (ni ses paquets, ni le flux publié) : l'installation y met HERMES_SCREEN=false.
 */
export function screenAvailable(): boolean {
  return dashboardAvailable() && (process.env.HERMES_SCREEN ?? "").toLowerCase() !== "false";
}

export async function screenState(viewer?: string): Promise<ScreenState> {
  return view(await call(() => displayStatus()), viewer);
}

/** Allume l'écran s'il le faut, et donne de quoi le regarder : un ticket et le spectateur à présenter ensuite. */
export async function watchScreen(viewer?: string): Promise<{ ticket: string; path: string; viewer: string; state: ScreenState }> {
  const status = await call(() => displayStatus());
  if (!status.running) {
    try {
      await call(() => startDisplay());
    } catch (e) {
      throw new ScreenError(503, `L'écran n'a pas pu s'allumer : ${(e as Error).message}`);
    }
  }
  const watched = await call(() => observeDisplay(viewer));
  return { ticket: watched.ticket, path: STREAM_PATH, viewer: watched.viewer_id, state: view(watched, watched.viewer_id) };
}

export async function takeScreen(viewer: string): Promise<ScreenState> {
  await call(() => takeDisplay(viewer));
  return screenState(viewer);
}

/**
 * Rendre la main. Un spectateur d'avant une reconnexion du service n'est plus reconnu par Hermes : c'est bien toi qui
 * rends la main, on la rend quand même (`force`).
 */
export async function releaseScreen(viewer: string): Promise<ScreenState> {
  try {
    await call(() => releaseDisplay(viewer));
  } catch (e) {
    if (!(e instanceof ScreenError) || e.status !== 409) throw e;
    await call(() => forceReleaseDisplay());
  }
  return screenState(viewer);
}

/** Hermes ne dit pas qui a la main, seulement une empreinte du spectateur : on la compare au tien. */
function view(status: DisplayStatus, viewer?: string): ScreenState {
  const lease = status.lease ?? {};
  const human = lease.holder === "human";
  const mine = human && viewer !== undefined && lease.viewer_hash === createHash("sha256").update(viewer).digest("hex").slice(0, 12);
  return { running: Boolean(status.running), control: !human ? "agent" : mine ? "you" : "other", blocker: status.blocker ?? null };
}

// ---------------------------------------------------------------- L'écran de hermes serve (hermes/dashboard.ts)

/** Une demande à l'écran, avec des erreurs prêtes à afficher. */
async function call<T>(task: () => Promise<T>): Promise<T> {
  if (!screenAvailable()) throw new ScreenError(404, "L'écran des agents n'est pas installé sur ce serveur.");
  try {
    return await task();
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    if (e.kind === "unreachable") throw new ScreenError(503, "L'écran de ton agent ne répond pas pour le moment.");
    if (e.kind === "closed") throw new ScreenError(503, "La connexion à l'écran s'est coupée. Réessaie.");
    if (e.kind === "timeout") throw new ScreenError(504, "L'écran ne répond pas.");
    // `viewer_mismatch` : un spectateur que Hermes ne reconnaît pas (le service s'est reconnecté depuis).
    throw new ScreenError(e.reason === "viewer_mismatch" ? 409 : 502, e.message || "Erreur de l'écran.");
  }
}
