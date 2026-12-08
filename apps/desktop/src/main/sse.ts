/** Lecture d'un flux SSE (Server-Sent Events). */

export type SseEvent = { event: string; data: string };

/**
 * Les trames du flux, une à une. `onComment` : chaque commentaire (« : keepalive »), qui ne donne pas de trame mais dit
 * que le serveur est toujours là (le chien de garde de la synchro, sync.ts).
 */
export async function* readSse(body: ReadableStream<Uint8Array>, onComment?: (text: string) => void): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  let event = "";
  let data: string[] = [];

  const flushLine = function* (line: string): Generator<SseEvent> {
    if (line === "") {
      if (data.length > 0 || event) yield { event: event || "message", data: data.join("\n") };
      event = "";
      data = [];
      return;
    }
    if (line.startsWith(":")) {
      onComment?.(line.slice(1).trim()); // commentaire, ex. « : keepalive »
      return;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.search(/\r\n|\r|\n/)) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + (buffer.startsWith("\r\n", index) ? 2 : 1));
        yield* flushLine(line);
      }
      if (done) {
        if (buffer) yield* flushLine(buffer);
        yield* flushLine("");
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
