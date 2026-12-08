/**
 * Un petit serveur MCP pour Hermes (HTTP « streamable », sans flux) : `initialize`, `ping`, `tools/list` et
 * `tools/call`, une réponse par requête. Seul Hermes l'appelle, avec la clé ORION_MCP_TOKEN (comme /mcp/mac et /mcp/apps).
 * Les serveurs orion-documents (documents.ts), orion-skills (skills.ts) et orion-projets (projectsApi.ts) passent par ici.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tokenMatches } from "./mac.ts";

export type McpTool = { name: string; title: string; description: string; inputSchema: Record<string, unknown> };
export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export type McpServer = {
  name: string;
  title: string;
  tools: McpTool[];
  /** L'appel d'un outil de `tools` (le nom est déjà vérifié). `closed` : Hermes ne l'attend plus (une carte n'a plus lieu d'être). */
  call: (name: string, args: Record<string, unknown>, closed: AbortSignal) => Promise<ToolResult>;
};

type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type RpcReply = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

/** Le résultat d'un outil : du texte, éventuellement une erreur que l'agent lit. */
export const toolText = (value: string, isError = false): ToolResult => ({ content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) });

async function answer(server: McpServer, r: RpcRequest, closed: AbortSignal): Promise<RpcReply | null> {
  if (!r || typeof r !== "object" || typeof r.method !== "string") return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Requête invalide." } };
  const id = r.id ?? null;
  if (r.id === undefined) return null; // notification (initialized, cancelled…)
  const ok = (result: unknown): RpcReply => ({ jsonrpc: "2.0", id, result });
  switch (r.method) {
    case "initialize":
      return ok({
        protocolVersion: typeof r.params?.protocolVersion === "string" ? r.params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: server.name, title: server.title, version: "1.0.0" },
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: server.tools });
    case "tools/call": {
      const name = r.params?.name;
      if (!server.tools.some((t) => t.name === name)) return { jsonrpc: "2.0", id, error: { code: -32602, message: `Outil inconnu : ${String(name)}` } };
      const args = r.params?.arguments;
      return ok(await server.call(name as string, args && typeof args === "object" ? (args as Record<string, unknown>) : {}, closed));
    }
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Méthode inconnue : ${r.method}` } };
  }
}

/** `POST /mcp/<nom>` : refusé sans la clé de Hermes, ou quand la fonction n'est pas là (`available`). */
export async function serveMcp(server: McpServer, available: boolean, req: IncomingMessage, res: ServerResponse, read: () => Promise<unknown>): Promise<void> {
  if (!available || !tokenMatches(req.headers.authorization)) {
    res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  if (req.method === "DELETE") return void res.writeHead(200).end();
  if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST, DELETE" }).end();
  const input = await read();
  const batch = Array.isArray(input) ? (input as RpcRequest[]) : [input as RpcRequest];
  // Hermes s'en va (réponse abandonnée, gateway arrêté) : ce qui attend l'utilisateur n'a plus lieu d'être.
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const replies = (await Promise.all(batch.map((r) => answer(server, r, gone.signal)))).filter((r): r is RpcReply => r !== null);
  if (res.destroyed) return;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (batch.some((r) => r?.method === "initialize")) headers["Mcp-Session-Id"] = randomUUID();
  if (replies.length === 0) return void res.writeHead(202, headers).end();
  res.writeHead(200, headers).end(JSON.stringify(Array.isArray(input) ? replies : replies[0]));
}
