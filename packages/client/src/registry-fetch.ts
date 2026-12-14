import type { FetchLike } from "./connection-contract.js";
import { requestWithDeadline } from "./request-deadline.js";

const defaultFetch: FetchLike = (url, init) => globalThis.fetch(url, init);
const transports = new WeakMap<FetchLike, FetchLike>();
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** Share only public, immutable pack files; discovery indexes still revalidate. */
export function registryFetch(fetchFn: FetchLike = defaultFetch): FetchLike {
  const existing = transports.get(fetchFn);
  if (existing !== undefined) return existing;
  const files = new Map<
    string,
    Promise<Response | { body: Blob; headers: Headers }>
  >();
  const transport: FetchLike = async (url, init) => {
    if (
      (init?.method ?? "GET") !== "GET" ||
      init?.credentials !== "omit" ||
      new Headers(init.headers).has("Authorization") ||
      !/\/packs\/[a-z0-9]+(?:-[a-z0-9]+)*\/[0-9][a-zA-Z0-9.!+_%\-]*\/schemas\.json$/.test(
        url,
      )
    ) {
      return fetchFn(url, init);
    }
    init.signal?.throwIfAborted();
    const key = url.replace(
      /\/([^/]+)\/schemas\.json$/,
      (_, version: string) =>
        `/${encodeURIComponent(decodeURIComponent(version))}/schemas.json`,
    );
    let pending = files.get(key);
    if (pending === undefined) {
      // A caller leaving must not abort a file another surface is awaiting.
      pending = requestWithDeadline(async (signal) => {
        const headers = new Headers(init.headers);
        headers.delete("If-None-Match");
        headers.delete("If-Modified-Since");
        const response = await fetchFn(url, {
          ...init,
          cache: "force-cache",
          headers,
          signal,
        });
        if (response.status !== 200) {
          files.delete(key);
          return response;
        }
        const reader = response.body?.getReader();
        if (reader === undefined)
          throw new Error("Schema catalog response has no body");
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let bytes = 0;
        let done = false;
        try {
          if (Number(response.headers.get("Content-Length")) > MAX_BODY_BYTES)
            throw new Error("Schema catalog response is too large");
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) {
              done = true;
              break;
            }
            bytes += chunk.value.byteLength;
            if (bytes > MAX_BODY_BYTES)
              throw new Error("Schema catalog response is too large");
            chunks.push(chunk.value);
          }
          return { body: new Blob(chunks), headers: response.headers };
        } finally {
          if (!done) await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      }).catch((error: unknown) => {
        files.delete(key);
        throw error;
      });
      files.set(key, pending);
    }
    const request = pending;
    const response = await requestWithDeadline(
      () => request,
      undefined,
      init.signal ?? undefined,
    );
    return response instanceof Response
      ? response.clone()
      : new Response(response.body, { headers: response.headers });
  };
  transports.set(fetchFn, transport);
  return transport;
}
