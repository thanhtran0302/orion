/**
 * L'API de Hermes (`HERMES_URL`) : les runs, leurs événements, les sessions et les tâches planifiées (classe `Hermes`,
 * pour les tours de groupe, le suivi des réponses, les sous-tâches…), et ce que le service vérifie à côté : une clé,
 * la santé de Hermes, son navigateur confié à un contrôleur.
 *
 * Avec le tableau de bord (dashboard.ts), c'est le seul endroit d'Orion Sync qui sait où et comment parler à Hermes :
 * ses adresses, ses routes, ses méthodes. Le reste du service passe par les fonctions d'ici (ARCHITECTURE.md, règle 7).
 * Seul le relais des apps (proxy.ts) laisse passer les routes de Hermes telles quelles.
 *
 * Le client est le même que celui des apps (apps/desktop/src/main/hermes.ts), réduit à ce qui sert ici.
 * La clé est celle que garde le service, de Hermes ou du profil (`keyFor`, auth.ts). Chaque run part avec les règles de
 * la plateforme en tête de sa consigne (guard.ts).
 */
import { guarded } from "../guard.ts";

/** L'adresse de Hermes, sur la machine. */
export const HERMES_URL = (process.env.HERMES_URL ?? "http://127.0.0.1:8642").replace(/\/+$/, "");

export type HermesEvent = { event: string; [key: string]: unknown };
export type HermesRun = {
  run_id?: string;
  status?: string;
  output?: unknown;
  usage?: Record<string, number>;
  pending_controls?: Record<string, unknown>[];
  error?: unknown;
};
export type RunInput = { text: string; images?: string[] };
/** Un message d'une session (`timestamp` en secondes) : résultats d'outils compris, et les retours des sous-tâches. */
export type SessionMessage = { role: string; content?: unknown; tool_name?: string | null; timestamp?: number; display_kind?: string | null };
/**
 * Une tâche planifiée (`/api/jobs`), pour ce qui sert ici. Les dates sont en ISO. `deliver` : où Hermes envoie son
 * résultat (`origin` : là où elle a été créée, `local` : nulle part, ou une messagerie). `state` : `completed` pour une
 * tâche à un seul passage qui a eu lieu.
 */
export type CronJob = {
  id: string;
  name?: string;
  deliver?: string | string[] | null;
  enabled?: boolean;
  state?: string | null;
  created_at?: string | null;
  last_run_at?: string | null;
  last_status?: string | null;
  last_error?: string | null;
  next_run_at?: string | null;
};

/**
 * Une erreur de Hermes. Son message peut finir dans une conversation (une réponse de groupe ratée) : il ne dit que le
 * statut, jamais le nom du moteur ni sa réponse, gardée dans `detail` pour le journal du service.
 */
export class AgentError extends Error {
  readonly status: number;
  readonly detail: string;
  constructor(status: number, detail: string) {
    super(status === 429 ? "Ton agent a déjà trop de tâches en cours. Réessaie dans un instant." : `Ton agent n'a pas pu répondre (erreur ${status}). Réessaie dans un instant.`);
    this.status = status;
    this.detail = detail.slice(0, 200);
  }
}

export class Hermes {
  private readonly base: string;
  private readonly token: string;
  /** Le profil : ses runs reçoivent ses règles (celles de l'agent Dev pour le profil des projets, guard.ts). */
  private readonly profile?: string;
  /** Avec un profil, `token` est la clé de ce profil, pas la clé principale. */
  constructor(url: string, token: string, profile?: string) {
    this.base = profile ? `${url}/p/${encodeURIComponent(profile)}` : url;
    this.token = token;
    this.profile = profile;
  }

  private async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await fetch(this.base + path, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) throw new AgentError(res.status, text);
    return (text ? JSON.parse(text) : {}) as T;
  }

  createRun(input: RunInput, sessionId: string, idempotencyKey: string, instructions?: string): Promise<HermesRun> {
    const images = input.images ?? [];
    const content = images.length
      ? [{ role: "user", content: [{ type: "text", text: input.text }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] }]
      : input.text;
    const body = { input: content, session_id: sessionId, instructions: guarded(instructions, this.profile) };
    return this.request("POST", "/v1/runs", body, { "Idempotency-Key": idempotencyKey });
  }

  getRun(runId: string): Promise<HermesRun> {
    return this.request("GET", `/v1/runs/${runId}`);
  }

  async stop(runId: string): Promise<void> {
    await this.request("POST", `/v1/runs/${runId}/stop`, {}).catch(() => {});
  }

  /**
   * Répond à une approbation (`choice` : once, session, always, deny). Depuis Hermes 0.22, le corps doit être exactement
   * `request_id`, `execution_generation` et `choice` ; sans génération, l'ancien format.
   */
  async approve(runId: string, requestId: string | undefined, generation: number | undefined, choice: string): Promise<void> {
    const body =
      requestId && generation !== undefined
        ? { request_id: requestId, execution_generation: generation, choice }
        : { choice, ...(requestId ? { request_id: requestId } : {}) };
    await this.request("POST", `/v1/runs/${runId}/approval`, body);
  }

  /** Répond à une question de l'agent (outil clarify). Renvoie false si elle n'attendait plus de réponse. */
  async clarify(runId: string, requestId: string, generation: number, answer: string): Promise<boolean> {
    const res = await this.request<{ status?: string }>("POST", `/v1/runs/${runId}/clarify`, { request_id: requestId, execution_generation: generation, answer });
    return res.status !== "already_resolved";
  }

  /** Les `limit` derniers messages de la session, du plus ancien au plus récent. */
  async sessionMessages(sessionId: string, limit: number): Promise<SessionMessage[]> {
    const res = await this.request<{ data?: SessionMessage[] }>("GET", `/api/sessions/${encodeURIComponent(sessionId)}/messages?limit=${limit}&order=latest`);
    return res.data ?? [];
  }

  /** Les tâches planifiées, désactivées comprises (une tâche à un seul passage l'est une fois faite). */
  async jobs(): Promise<CronJob[]> {
    const res = await this.request<{ jobs?: CronJob[] }>("GET", "/api/jobs?include_disabled=true");
    return res.jobs ?? [];
  }

  /** Une tâche planifiée, ou undefined si elle n'existe pas (plus). */
  async job(id: string): Promise<CronJob | undefined> {
    try {
      const res = await this.request<{ job?: CronJob } & Partial<CronJob>>("GET", `/api/jobs/${encodeURIComponent(id)}`);
      return res.job ?? (res.id ? (res as CronJob) : undefined);
    } catch (e) {
      if (e instanceof AgentError && e.status === 404) return undefined;
      throw e;
    }
  }

  async updateJob(id: string, changes: Pick<CronJob, "deliver">): Promise<void> {
    await this.request("PATCH", `/api/jobs/${encodeURIComponent(id)}`, changes);
  }

  /** Le modèle qui a fait la dernière réponse de la session : un moteur de secours, si Hermes a basculé. */
  async servedModel(sessionId: string): Promise<string | undefined> {
    const res = await this.request<{ session?: { model?: unknown } }>("GET", `/api/sessions/${encodeURIComponent(sessionId)}`);
    return typeof res.session?.model === "string" ? res.session.model : undefined;
  }

  /** Le modèle de l'agent (de ce profil), tel que Hermes le règle. */
  async mainModel(): Promise<string | undefined> {
    const res = await this.request<{ model?: unknown }>("GET", "/api/model/options");
    return typeof res.model === "string" ? res.model.trim() || undefined : undefined;
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.request("DELETE", `/api/sessions/${encodeURIComponent(sessionId)}`).catch(() => {});
  }

  /** Événements d'un run (SSE). Hermes met le type dans `data.event`. */
  async *events(runId: string, signal: AbortSignal): AsyncGenerator<HermesEvent> {
    const res = await fetch(`${this.base}/v1/runs/${runId}/events`, { headers: { Authorization: `Bearer ${this.token}`, Accept: "text/event-stream" }, signal });
    if (!res.ok || !res.body) throw new AgentError(res.status, "");
    const decoder = new TextDecoder();
    let buffer = "";
    let data: string[] = [];
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let index: number;
      while ((index = buffer.search(/\r\n|\r|\n/)) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + (buffer.startsWith("\r\n", index) ? 2 : 1));
        if (line === "") {
          if (data.length) {
            try {
              const record = JSON.parse(data.join("\n")) as Record<string, unknown>;
              if (typeof record.event === "string") yield record as HermesEvent;
            } catch {
              /* ligne illisible : ignorée */
            }
          }
          data = [];
        } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  }
}

// ---------------------------------------------------------------- Une clé, la santé

/**
 * Ce que Hermes répond à cette clé (de Hermes, ou d'un profil dédié avec `profile`), sur une route légère qui la
 * vérifie (`GET /v1/toolsets`). Lève une erreur s'il ne répond pas.
 */
export async function keyCheck(key: string, profile?: string): Promise<{ ok: boolean; status: number }> {
  const base = profile ? `${HERMES_URL}/p/${encodeURIComponent(profile)}` : HERMES_URL;
  const res = await fetch(`${base}/v1/toolsets`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
  return { ok: res.ok, status: res.status };
}

/** Hermes répond-il (`GET /v1/health`, sans clé), et en quelle version. Lève une erreur s'il ne répond pas. */
export async function health(timeoutMs: number): Promise<{ ok: boolean; version: string | null }> {
  const res = await fetch(`${HERMES_URL}/v1/health`, { signal: AbortSignal.timeout(timeoutMs) });
  const body = (await res.json().catch(() => null)) as { version?: unknown } | null;
  return { ok: res.ok, version: typeof body?.version === "string" ? body.version : null };
}

// ---------------------------------------------------------------- Le navigateur confié à un contrôleur (browser.ts)

/** La version du protocole de contrôle du navigateur que parle Orion. */
const BROWSER_PROTOCOL = 1;
const BROWSER_WS_PROTOCOL = "hermes-browser-control-v1";
const BROWSER_TICKET_PREFIX = "hermes-browser-control-ticket.";

/**
 * Hermes confie-t-il son navigateur à un contrôleur, dans la version du protocole d'Orion
 * (`features.browser_extension_control` de `GET /v1/capabilities`) ? Lève une erreur s'il ne répond pas.
 */
export async function browserControlEnabled(key: string): Promise<boolean> {
  const res = await fetch(`${HERMES_URL}/v1/capabilities`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
  const data = (await res.json()) as { features?: { browser_extension_control?: { enabled?: unknown; protocol_version?: unknown } } };
  const control = data.features?.browser_extension_control;
  return res.ok && control?.enabled === true && control.protocol_version === BROWSER_PROTOCOL;
}

/**
 * Inscrit le service comme contrôleur du navigateur d'une session (`POST /v1/browser-control/register`), en un essai.
 * `status` 201 : `ticket` est le ticket de 30 s (null s'il manque) ; sinon `detail` dit pourquoi (pour le journal).
 * 403 : la session n'existe pas encore. Lève une erreur s'il ne répond pas.
 */
export async function registerBrowserController(key: string, session: string, capabilities: string[]): Promise<{ status: number; ticket: string | null; detail: string }> {
  const res = await fetch(`${HERMES_URL}/v1/browser-control/register`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ protocol_version: BROWSER_PROTOCOL, controller_id: "orion-mac", browser_profile_id: "default", session_id: session, capabilities }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status !== 201) return { status: res.status, ticket: null, detail: (await res.text()).slice(0, 200) };
  const { ticket } = (await res.json()) as { ticket?: unknown };
  return { status: 201, ticket: typeof ticket === "string" && ticket ? ticket : null, detail: "" };
}

/** Le WebSocket du contrôleur, ouvert avec le ticket, ou null (refusé, ou pas ouvert en 10 s). */
export function connectBrowserController(ticket: string): Promise<WebSocket | null> {
  const url = `${HERMES_URL.replace(/^http/, "ws")}/v1/browser-control/ws`;
  return new Promise((resolve) => {
    const ws = new WebSocket(url, [BROWSER_WS_PROTOCOL, `${BROWSER_TICKET_PREFIX}${ticket}`]);
    const timer = setTimeout(() => {
      ws.close();
      resolve(null);
    }, 10_000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}
