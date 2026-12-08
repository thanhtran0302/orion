/**
 * `fetch` vers le serveur Hermes, par le plugin natif (URLSession).
 *
 * Sur le Mac, le processus principal appelle Hermes avec le fetch de Node : pas de CORS, et le flux SSE des runs arrive
 * au fil de l'eau. La webview, elle, exigerait des en-têtes CORS du serveur. Le plugin fait donc la requête et renvoie
 * l'en-tête, puis chaque morceau du corps (base64) : on en refait une `Response` dont le corps est un flux.
 * Les adresses de l'app elle-même (capacitor://localhost) gardent le fetch de la webview.
 */
import { Buffer } from "buffer";
import { OrionNative, type FetchData, type FetchEnd, type FetchHead } from "./native";

/** Les événements du plugin arrivent dans l'ordre : l'en-tête, les morceaux du corps, puis la fin. */
type Pending = {
  resolve: (res: Response) => void;
  reject: (e: unknown) => void;
  /** Le corps, une fois l'en-tête reçu (absent pour une réponse sans corps). */
  controller?: ReadableStreamDefaultController<Uint8Array>;
  headed?: boolean;
};

const pending = new Map<string, Pending>();

/** Une erreur comme celles du fetch de Node : `cause.code` (ENOTFOUND…) et `cause.message`. */
function networkError(end: FetchEnd): TypeError {
  return new TypeError("fetch failed", { cause: { code: end.code ?? "", message: end.error ?? "Erreur réseau." } });
}

function decode(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function onHead(e: FetchHead): void {
  const p = pending.get(e.id);
  if (!p) return;
  p.headed = true;
  const empty = e.status === 204 || e.status === 205 || e.status === 304;
  const body = empty
    ? null
    : new ReadableStream<Uint8Array>({
        start: (controller) => void (p.controller = controller),
        cancel() {
          pending.delete(e.id);
          void OrionNative.cancel({ id: e.id }).catch(() => {});
        },
      });
  p.resolve(new Response(body, { status: e.status, headers: e.headers }));
}

function onData(e: FetchData): void {
  pending.get(e.id)?.controller?.enqueue(decode(e.data));
}

function close(id: string, end: FetchEnd): void {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (!p.headed) p.reject(networkError(end));
  else if (p.controller && end.error) p.controller.error(networkError(end));
  else p.controller?.close();
}

let listening: Promise<unknown> | null = null;

function listen(): Promise<unknown> {
  listening ??= Promise.all([
    OrionNative.addListener("fetchHead", onHead),
    OrionNative.addListener("fetchData", onData),
    OrionNative.addListener("fetchEnd", (e) => close(e.id, e)),
  ]);
  return listening;
}

/** Le corps pour le plugin : du texte tel quel, des octets (un morceau de document) en base64. */
async function bodyFor(body: BodyInit | null | undefined): Promise<{ body?: string; bodyBase64?: string }> {
  if (body === undefined || body === null) return {};
  if (typeof body === "string") return { body };
  if (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return { bodyBase64: Buffer.from(await new Response(body).arrayBuffer()).toString("base64") };
  }
  return { body: await new Response(body).text() };
}

export async function nativeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  await listen();
  const signal = init.signal;
  if (signal?.aborted) throw signal.reason;
  const id = crypto.randomUUID();
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const body = await bodyFor(init.body);

  return new Promise<Response>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    signal?.addEventListener(
      "abort",
      () => {
        const p = pending.get(id);
        if (!p) return;
        pending.delete(id);
        void OrionNative.cancel({ id }).catch(() => {});
        if (p.controller) p.controller.error(signal.reason);
        else p.reject(signal.reason);
      },
      { once: true },
    );
    OrionNative.fetch({ id, url, method: (init.method ?? "GET").toUpperCase(), headers, ...body }).catch((e: Error) => {
      if (!pending.delete(id)) return;
      reject(new TypeError("fetch failed", { cause: { code: "", message: e.message } }));
    });
  });
}

/** Le fetch global : vers Hermes par le plugin, le reste par la webview. */
export function installFetch(): void {
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (/^https?:\/\//i.test(url) && !url.startsWith(location.origin)) {
      if (input instanceof Request) return nativeFetch(url, { method: input.method, headers: input.headers, body: input.body, signal: input.signal, ...init });
      return nativeFetch(url, init);
    }
    return original(input, init);
  };
}
