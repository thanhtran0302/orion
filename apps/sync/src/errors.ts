/**
 * Les réponses d'erreur du service : `{ error: { code, message } }` (docs/comptes.md, « Le contrat »). `message` est en
 * français, prêt à afficher ; l'app ne décide que sur le statut et `code`.
 */

/** Le code d'une erreur qui n'en a pas de précis, d'après son statut. */
const CODES: Record<number, string> = {
  400: "invalid_request",
  401: "invalid_key",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  409: "conflict",
  413: "too_large",
  429: "rate_limited",
  502: "bad_gateway",
  503: "unavailable",
  504: "timeout",
  507: "storage_full",
};

export function codeOf(status: number): string {
  return CODES[status] ?? "internal_error";
}

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  /** En-têtes de la réponse (`Retry-After`…). */
  readonly headers: Record<string, string>;
  constructor(status: number, message: string, code = codeOf(status), headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}
