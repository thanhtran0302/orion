/**
 * Ce qui manque à la webview d'iOS pour le code partagé avec le Mac (Chromium).
 *
 * `for await (… of stream)` sur un ReadableStream : pdfjs lit ainsi le texte de chaque page (getTextContent).
 */
type StreamIterator<T> = AsyncIterableIterator<T> & { return(value?: unknown): Promise<IteratorResult<T>> };

const proto = ReadableStream.prototype as unknown as Record<PropertyKey, unknown>;

if (!(Symbol.asyncIterator in proto)) {
  const values = function <T>(this: ReadableStream<T>, { preventCancel = false } = {}): StreamIterator<T> {
    const reader = this.getReader();
    return {
      async next() {
        const result = await reader.read();
        if (result.done) reader.releaseLock();
        return result as IteratorResult<T>;
      },
      async return(value?: unknown) {
        if (!preventCancel) await reader.cancel(value);
        reader.releaseLock();
        return { done: true, value: undefined };
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    };
  };
  proto.values = values;
  proto[Symbol.asyncIterator] = values;
}
