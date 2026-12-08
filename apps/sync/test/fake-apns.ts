/**
 * Un faux APNs pour les tests : HTTP/2 sans TLS, un serveur par environnement (production, sandbox). Il garde chaque
 * notification reçue, et répond selon le jeton : `reply` décide (200 par défaut).
 */
import { createServer, type Http2Server, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";

export type Pushed = { environment: string; token: string; headers: IncomingHttpHeaders; payload: any };
export type FakeApns = {
  urls: { production: string; sandbox: string };
  pushed: Pushed[];
  /** Ce que répond Apple à ce jeton, dans cet environnement. */
  reply: (environment: string, token: string) => { status: number; reason?: string };
  close: () => Promise<void>;
};

export async function startFakeApns(): Promise<FakeApns> {
  const fake: FakeApns = { urls: { production: "", sandbox: "" }, pushed: [], reply: () => ({ status: 200 }), close: async () => {} };
  const servers: Http2Server[] = [];
  for (const environment of ["production", "sandbox"] as const) {
    const server = createServer();
    server.on("stream", (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
      let body = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => (body += chunk));
      stream.on("end", () => {
        const token = String(headers[":path"]).replace("/3/device/", "");
        const answer = fake.reply(environment, token);
        if (answer.status === 200) fake.pushed.push({ environment, token, headers, payload: JSON.parse(body) });
        stream.respond({ ":status": answer.status, "content-type": "application/json" });
        stream.end(answer.reason ? JSON.stringify({ reason: answer.reason }) : "");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    fake.urls[environment] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    servers.push(server);
  }
  fake.close = async () => {
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  };
  return fake;
}
