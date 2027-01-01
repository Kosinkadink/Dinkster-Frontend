import { loadDocument, sha256Hex, type WorkflowDocument } from "@dinkster/core";
import type { FetchLike } from "./connection-contract.js";
import { requestFailure } from "./request-failure.js";
import { ExecutionRoutes } from "./routes/execution.js";
import { routeLabel } from "./http-endpoint.js";
import { LibraryBrowseRoutes } from "./routes/library-browse.js";
import { LibraryRecordsRoutes } from "./routes/library-records.js";
import { CatalogRoutes } from "./routes/catalog.js";
import {
  decodeHistoryRun,
  DOCS_PAGE_CACHE_MAX,
  docsDescriptor,
  isLibraryRecord,
  type DocsDescriptor,
  type DocsPage,
  type HistoryPage,
  type HistoryRunRecord,
  type LibraryPage,
  type LibraryRecord,
} from "./dinkster-wire.js";

export interface DinksterLibraryContext {
  readonly baseUrl: string;
  readonly project: string | undefined;
  readonly fetchFn: FetchLike;
  readonly docsPages: Map<string, Promise<string | undefined>>;
  readonly packLocaleCatalogs: Map<string, Promise<unknown | undefined>>;
  readonly principalSignal: AbortSignal;
}

export async function listLibraryApi(
  ctx: DinksterLibraryContext,
  req: {
    readonly scope: string;
    readonly query?: string;
    readonly label?: string;
    readonly mediaType?: string;
    readonly project?: string;
    readonly limit?: number;
    readonly cursor?: string;
  },
): Promise<LibraryPage> {
  const res = await new LibraryBrowseRoutes(ctx).listRecords(req);
  const payload = (await res.json()) as { records?: unknown; cursor?: unknown };
  const records = Array.isArray(payload.records)
    ? payload.records.filter(isLibraryRecord)
    : [];
  return {
    records,
    ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
  };
}

export type BlueprintFailure = number | "digest" | "json" | "document" | "transport";

export async function fetchBlueprintBodyApi(
  ctx: DinksterLibraryContext,
  packId: string,
  blueprintId: string,
  expectedDigest?: string,
  onFailure?: (cause: BlueprintFailure) => void,
): Promise<WorkflowDocument | undefined> {
  const res = await new CatalogRoutes(ctx).blueprint(
    packId,
    blueprintId,
    expectedDigest,
  );
  if (!res.ok) {
    onFailure?.(res.status);
    return undefined;
  }
  const text = await res.text();
  if (
    expectedDigest !== undefined &&
    `sha256:${sha256Hex(new TextEncoder().encode(text))}` !== expectedDigest
  ) {
    onFailure?.("digest");
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    onFailure?.("json");
    return undefined;
  }
  const { document } = loadDocument(raw);
  if (!document) onFailure?.("document");
  return document;
}

export async function fetchTemplateBodyApi(
  ctx: DinksterLibraryContext,
  packId: string,
  templateId: string,
): Promise<WorkflowDocument | undefined> {
  const res = await new CatalogRoutes(ctx).template(packId, templateId);
  if (res.status === 404 || res.status === 410) return undefined;
  if (!res.ok) throw await requestFailure(res);
  let loaded;
  try {
    loaded = loadDocument((await res.json()) as unknown);
  } catch (error) {
    throw new Error(`GET template: malformed response`, { cause: error });
  }
  if (loaded.document === undefined) {
    const detail = loaded.diagnostics[0]?.message;
    throw new Error(
      `GET template: malformed response${detail !== undefined ? ` (${detail})` : ""}`,
    );
  }
  return loaded.document;
}

export async function listDocsApi(
  ctx: DinksterLibraryContext,
  req: {
    readonly q?: string;
    readonly kind?: "node" | "guide";
    readonly pack?: string;
    readonly id?: string;
    readonly limit?: number;
    readonly cursor?: string;
  } = {},
): Promise<DocsPage> {
  const res = await new CatalogRoutes(ctx).docs(req);
  if (!res.ok) throw await requestFailure(res);
  const payload = (await res.json()) as { docs?: unknown; cursor?: unknown };
  return {
    docs: Array.isArray(payload.docs)
      ? payload.docs
          .map(docsDescriptor)
          .filter(
            (descriptor): descriptor is DocsDescriptor =>
              descriptor !== undefined,
          )
      : [],
    ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
  };
}

export async function fetchDocsPageApi(
  ctx: DinksterLibraryContext,
  packId: string,
  digest: string,
): Promise<string | undefined> {
  const key = `${packId}\u0000${digest}`;
  const cached = ctx.docsPages.get(key);
  if (cached !== undefined) return cached;
  const principal = ctx.principalSignal;
  const pending = new CatalogRoutes(ctx)
    .docPage(packId, digest)
    .then(async (res) => {
      if (res.status === 404) return undefined;
      if (!res.ok) throw await requestFailure(res);
      const contentType = res.headers
        .get("Content-Type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
      if (contentType !== "text/markdown")
        throw new Error("GET docs page: expected text/markdown");
      const text = await res.text();
      principal.throwIfAborted();
      return text;
    })
    .catch((error: unknown) => {
      if (ctx.docsPages.get(key) === pending) ctx.docsPages.delete(key);
      throw error;
    });
  ctx.docsPages.set(key, pending);
  while (ctx.docsPages.size > DOCS_PAGE_CACHE_MAX) {
    const oldest = ctx.docsPages.keys().next().value;
    if (oldest === undefined) break;
    ctx.docsPages.delete(oldest);
  }
  return pending;
}

export async function fetchPackLocaleCatalogApi(
  ctx: DinksterLibraryContext,
  packId: string,
  digest: string,
): Promise<unknown | undefined> {
  const key = `${packId}\u0000${digest}`;
  const cached = ctx.packLocaleCatalogs.get(key);
  if (cached !== undefined) return cached;
  const principal = ctx.principalSignal;
  const pending = new CatalogRoutes(ctx)
    .locale(packId, digest)
    .then(async (res) => {
      if (res.status === 404) return undefined;
      if (!res.ok) throw await requestFailure(res);
      const contentType = res.headers
        .get("Content-Type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
      if (contentType !== "application/json") {
        throw new Error("GET pack locale catalog: expected application/json");
      }
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(
          await res.arrayBuffer(),
        );
        principal.throwIfAborted();
        return JSON.parse(text) as unknown;
      } catch (error) {
        throw new Error("GET pack locale catalog: malformed response", {
          cause: error,
        });
      }
    })
    .catch((error: unknown) => {
      if (ctx.packLocaleCatalogs.get(key) === pending)
        ctx.packLocaleCatalogs.delete(key);
      throw error;
    });
  ctx.packLocaleCatalogs.set(key, pending);
  while (ctx.packLocaleCatalogs.size > DOCS_PAGE_CACHE_MAX) {
    const oldest = ctx.packLocaleCatalogs.keys().next().value;
    if (oldest === undefined) break;
    ctx.packLocaleCatalogs.delete(oldest);
  }
  return pending;
}

export async function getLibraryRecordApi(
  ctx: DinksterLibraryContext,
  id: string,
  scope: string,
  signal?: AbortSignal,
): Promise<LibraryRecord | undefined> {
  const res = await new LibraryRecordsRoutes(ctx).get(id, scope, signal);
  if (res.status === 404) return undefined;
  if (!res.ok) throw await requestFailure(res);
  const payload: unknown = await res.json();
  if (!isLibraryRecord(payload))
    throw new Error(`${routeLabel("libraryRecords", "get")}: malformed response`);
  return payload;
}

export async function createLibraryRecordApi(
  ctx: DinksterLibraryContext,
  args: {
    readonly scope: string;
    readonly name: string;
    readonly digest: string;
    readonly mediaType: string;
    readonly labels?: readonly string[];
    readonly folder?: string;
    readonly project?: string;
  },
): Promise<LibraryRecord> {
  const res = await new LibraryRecordsRoutes(ctx).create({
    ...args,
    ...(ctx.project !== undefined ? { project: ctx.project } : {}),
  });
  const payload: unknown = await res.json();
  if (!isLibraryRecord(payload))
    throw new Error(`${routeLabel("libraryRecords", "create")}: malformed response`);
  return payload;
}

export interface LibraryRecordPatch {
  readonly scope: string;
  readonly revision: number;
  readonly name?: string;
  readonly digest?: string;
  readonly mediaType?: string;
  readonly labels?: readonly string[];
  readonly folder?: string;
}

export async function patchLibraryRecordApi(
  ctx: DinksterLibraryContext,
  id: string,
  patch: LibraryRecordPatch,
): Promise<
  { ok: true; record: LibraryRecord } | { ok: false; conflict: boolean }
> {
  const res = await new LibraryRecordsRoutes(ctx).update(id, patch);
  if (res.status === 409) return { ok: false, conflict: true };
  const payload: unknown = await res.json();
  if (!isLibraryRecord(payload))
    throw new Error(`${routeLabel("libraryRecords", "update")}: malformed response`);
  return { ok: true, record: payload };
}

export async function deleteLibraryRecordApi(
  ctx: DinksterLibraryContext,
  id: string,
  scope: string,
): Promise<boolean> {
  const res = await new LibraryRecordsRoutes(ctx).delete(id, scope);
  if (res.status === 404) return false;
  if (!res.ok)
    throw new Error(`${routeLabel("libraryRecords", "delete")} failed: ${res.status}`);
  return true;
}

export async function listHistoryApi(
  ctx: DinksterLibraryContext,
  req: {
    readonly scope: string;
    readonly clientId?: string;
    readonly project?: string;
    readonly workflowLineage?: string;
    readonly sourceDocument?: string;
    readonly state?: string;
    readonly limit?: number;
    readonly cursor?: string;
  },
): Promise<HistoryPage> {
  const res = await new ExecutionRoutes(ctx).history(req);
  const payload = (await res.json()) as {
    records?: unknown; cursor?: unknown; project?: unknown; workflowLineage?: unknown;
  };
  // Older engines may ignore unknown filters, including on empty pages.
  if ((req.project !== undefined || req.workflowLineage !== undefined) &&
    (req.project === undefined || req.workflowLineage === undefined ||
      payload.project !== req.project || payload.workflowLineage !== req.workflowLineage)) {
    throw new Error(`${routeLabel("execution", "history")}: workflow history scope was not confirmed`);
  }
  const records = Array.isArray(payload.records)
    ? payload.records.flatMap((row) => {
        const decoded = decodeHistoryRun(row);
        return decoded === undefined ? [] : [decoded];
      })
    : [];
  return {
    records,
    ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
  };
}

export async function getHistoryRunApi(
  ctx: DinksterLibraryContext,
  runId: string,
  scope: string,
): Promise<HistoryRunRecord | undefined> {
  const res = await new ExecutionRoutes(ctx).historyRecord(runId, scope);
  if (res.status === 404 || res.status === 410) return undefined;
  const payload: unknown = await res.json();
  const decoded = decodeHistoryRun(payload);
  if (decoded === undefined)
    throw new Error(`${routeLabel("execution", "historyRecord")}: malformed response`);
  return decoded;
}

export async function deleteHistoryRunApi(
  ctx: DinksterLibraryContext,
  runId: string,
  scope: string,
): Promise<boolean> {
  const res = await new ExecutionRoutes(ctx).deleteHistoryRecord(runId, scope);
  if (res.status === 204) return true;
  if (res.status === 404) return false;
  throw await requestFailure(res);
}

export async function clearHistoryApi(
  ctx: DinksterLibraryContext,
  req: {
    readonly scope: string;
    readonly clientId?: string;
    readonly sourceDocument?: string;
    readonly state?: string;
    readonly before?: number;
  },
): Promise<number> {
  const res = await new ExecutionRoutes(ctx).clearHistory(req);
  const payload = (await res.json()) as { deleted?: unknown };
  return typeof payload.deleted === "number" ? payload.deleted : 0;
}
