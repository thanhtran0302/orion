/**
 * Client de l'API de Hermes Agent (sur le VPS).
 *
 * Toutes les requêtes partent du processus principal : le jeton ne passe jamais par l'interface.
 */
import { readSse } from "./sse";

export type HermesEvent = { event: string; [key: string]: unknown };

export type HermesRun = {
  run_id?: string;
  status?: string;
  output?: unknown;
  usage?: Record<string, number>;
  pending_controls?: Record<string, unknown>[];
  /** Message transmis pendant le run (`steer`) mais pas appliqué : à relancer comme message suivant. */
  pending_steer?: unknown;
  error?: unknown;
};

/** Prix publié par Hermes, en dollars par million de tokens : "$0.91", "free", ou absent. */
export type HermesPrice = { input?: string | number | null; output?: string | number | null; cache?: string | number | null; free?: boolean };

/** `GET /api/model/options` : le modèle et le fournisseur courants, et ce que propose chaque fournisseur. */
export type ModelOptions = {
  model?: string;
  provider?: string;
  providers?: { slug: string; name?: string; is_current?: boolean; models?: string[]; pricing?: Record<string, HermesPrice> }[];
};

/** Ce que l'agent reçoit : du texte, et éventuellement des images (data URL). */
export type RunInput = { text: string; images?: string[] };

/** Un message d'un historique fourni par l'app (`conversation_history`) : il remplace celui de la session pour ce run. */
export type HistoryMessage = { role: "user" | "assistant"; content: string };

/** Un message d'une session, tel que l'API des sessions le renvoie (résultats d'outils compris ; `timestamp` en secondes). */
export type SessionMessage = { role: string; content?: unknown; tool_name?: string | null; timestamp?: number };

export class HermesError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class HermesClient {
  readonly url: string;
  /** Profil Hermes dédié, servi par le même serveur sous /p/<profil>/. */
  readonly profile?: string;
  private readonly base: string;
  private readonly token: string;

  /** `token` : la clé de cet appareil, qui sert aussi pour un profil (le serveur a la clé du profil). */
  constructor(url: string, token: string, profile?: string) {
    this.url = url.replace(/\/+$/, "");
    this.profile = profile;
    this.base = profile ? `${this.url}/p/${encodeURIComponent(profile)}` : this.url;
    this.token = token;
  }

  private async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, timeoutMs = 30_000): Promise<T> {
    const res = await fetch(this.base + path, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new HermesError(res.status, describeError(res.status, text, this.profile));
    return (text ? JSON.parse(text) : {}) as T;
  }

  health(): Promise<{ status?: string; version?: string }> {
    return this.request("GET", "/v1/health");
  }

  /** Modèle et fournisseur courants (fonction `model_options` de `/v1/capabilities`). Réponse en moins d'une seconde. */
  modelOptions(): Promise<ModelOptions> {
    return this.request("GET", "/api/model/options", undefined, {}, 10_000);
  }

  async toolsets(): Promise<string[]> {
    const res = await this.request<{ data?: { name: string; enabled?: boolean }[] }>("GET", "/v1/toolsets");
    return (res.data ?? []).filter((t) => t.enabled !== false).map((t) => t.name);
  }

  /**
   * Lance un run. Avec des images, `input` devient un seul message à parts multiples
   * (texte puis `image_url`) : Hermes ne garde les images que dans le dernier message.
   * `history` : l'historique que l'agent voit pour ce run, à la place de celui de la session.
   */
  createRun(input: RunInput, sessionId: string, idempotencyKey: string, instructions?: string, history?: HistoryMessage[]): Promise<HermesRun> {
    const images = input.images ?? [];
    const content = images.length
      ? [{ role: "user", content: [{ type: "text", text: input.text }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] }]
      : input.text;
    const body = {
      input: content,
      session_id: sessionId,
      ...(instructions ? { instructions } : {}),
      ...(history?.length ? { conversation_history: history } : {}),
    };
    return this.request("POST", "/v1/runs", body, { "Idempotency-Key": idempotencyKey });
  }

  /**
   * Transmet un message à un run en cours, sans l'interrompre. Hermes l'applique après le prochain appel d'outil ;
   * sinon il revient dans `pending_steer` à la fin du run. Renvoie false si le run ne l'accepte plus.
   */
  async steer(runId: string, text: string): Promise<boolean> {
    try {
      const res = await this.request<{ accepted?: boolean }>("POST", `/v1/runs/${runId}/steer`, { input: text });
      return res.accepted !== false;
    } catch (e) {
      if (e instanceof HermesError && [400, 404, 409].includes(e.status)) return false;
      throw e;
    }
  }

  /** Les messages de la session ; avec `limit`, seulement les derniers (du plus ancien au plus récent). */
  async sessionMessages(sessionId: string, limit?: number): Promise<SessionMessage[]> {
    const query = limit ? `?limit=${limit}&order=latest` : "";
    const res = await this.request<{ data?: SessionMessage[] }>("GET", `/api/sessions/${encodeURIComponent(sessionId)}/messages${query}`);
    return res.data ?? [];
  }

  /** La session : `model` est celui qui a fait sa dernière réponse (un moteur de secours, si Hermes a basculé). */
  async session(sessionId: string): Promise<{ model?: string }> {
    const res = await this.request<{ session?: { model?: unknown } }>("GET", `/api/sessions/${encodeURIComponent(sessionId)}`);
    return typeof res.session?.model === "string" ? { model: res.session.model } : {};
  }

  deleteSession(sessionId: string): Promise<unknown> {
    return this.request("DELETE", `/api/sessions/${encodeURIComponent(sessionId)}`);
  }

  getRun(runId: string): Promise<HermesRun> {
    return this.request("GET", `/v1/runs/${runId}`);
  }

  stop(runId: string): Promise<unknown> {
    return this.request("POST", `/v1/runs/${runId}/stop`, {});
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

  /**
   * Répond à une question de l'agent (outil clarify). `answer` lui parvient tel quel : le libellé d'un choix, un texte
   * libre, ou un tableau JSON de libellés pour plusieurs choix. Renvoie false si la question n'attendait plus de réponse.
   */
  async clarify(runId: string, requestId: string, generation: number, answer: string): Promise<boolean> {
    const res = await this.request<{ status?: string }>("POST", `/v1/runs/${runId}/clarify`, { request_id: requestId, execution_generation: generation, answer });
    return res.status !== "already_resolved";
  }

  /** Événements d'un run. Hermes met le type dans `data.event`, pas dans le champ SSE. */
  async *events(runId: string, signal: AbortSignal): AsyncGenerator<HermesEvent> {
    const res = await fetch(`${this.base}/v1/runs/${runId}/events`, {
      headers: { Authorization: `Bearer ${this.token}`, Accept: "text/event-stream" },
      signal,
    });
    if (!res.ok || !res.body) throw new HermesError(res.status, describeError(res.status, await res.text(), this.profile));
    for await (const sse of readSse(res.body)) {
      let data: unknown;
      try {
        data = JSON.parse(sse.data);
      } catch {
        continue;
      }
      if (typeof data !== "object" || data === null) continue;
      const record = data as Record<string, unknown>;
      const name = typeof record.event === "string" ? record.event : sse.event;
      yield { ...record, event: name };
    }
  }
}

/** Les refus d'Orion Sync, devant Hermes (docs/comptes.md) : leur message, en français, s'affiche tel quel. */
const SERVICE_REFUSALS = new Set(["missing_key", "invalid_key", "device_revoked", "hermes_key_refused", "hermes_unavailable"]);

function serviceRefusal(body: string): string | undefined {
  try {
    const error = (JSON.parse(body) as { error?: { code?: unknown; message?: unknown } }).error;
    return typeof error?.code === "string" && SERVICE_REFUSALS.has(error.code) && typeof error.message === "string" ? error.message : undefined;
  } catch {
    return undefined;
  }
}

function describeError(status: number, body: string, profile?: string): string {
  const refused = serviceRefusal(body);
  if (refused) return refused;
  if (profile && (status === 401 || status === 403)) return `Key for profile “${profile}” refused by the server.`;
  if (status === 401 || status === 403) return "Key refused by the server.";
  if (profile && status === 404 && /profile/i.test(body)) return `Profile “${profile}” unknown to the server, or without an access key.`;
  if (status === 429) return "Orion already has too many tasks running. Try again in a moment.";
  try {
    const json = JSON.parse(body) as { error?: { message?: string } | string; detail?: string };
    const message = typeof json.error === "string" ? json.error : (json.error?.message ?? json.detail);
    if (message) return `The server responded ${status}: ${message}`;
  } catch {
    /* corps non JSON */
  }
  return `The server responded ${status}.`;
}

/** Message lisible pour une erreur réseau ou TLS. */
export function networkErrorMessage(e: unknown): string {
  if (e instanceof HermesError) return e.message;
  const cause = (e as { cause?: { code?: string; message?: string } })?.cause;
  const code = cause?.code ?? "";
  if (code === "ENOTFOUND") return "Address not found. Check the server address.";
  if (code === "ECONNREFUSED") return "Connection refused by the server.";
  if (code.startsWith("UND_ERR_CONNECT_TIMEOUT") || (e as Error)?.name === "TimeoutError") return "The server isn't responding.";
  if (code.includes("CERT") || code.includes("SSL")) return `TLS certificate refused (${code}).`;
  return cause?.message ?? (e as Error)?.message ?? String(e);
}
