import { loadDocument, sha256Hex, type WorkflowDocument } from "@dinkster/core";
import type { FetchLike } from "./connection-contract.js";
import { requestFailure } from "./request-failure.js";
import {
  decodeHistoryRun,
  DOCS_PAGE_CACHE_MAX,
  docsDescriptor,
  isLibraryRecord,
  templateDescriptor,
  type DocsDescriptor,
  type DocsPage,
  type HistoryPage,
  type HistoryRunRecord,
  type LibraryPage,
  type LibraryRecord,
  type TemplateDescriptor,
  type TemplatePage,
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
  const params = new URLSearchParams({ scope: req.scope });
  if (req.query !== undefined && req.query !== "") params.set("q", req.query);
  if (req.label !== undefined) params.set("label", req.label);
  if (req.mediaType !== undefined) params.set("mediaType", req.mediaType);
  if (req.project !== undefined) params.set("project", req.project);
  if (req.limit !== undefined) params.set("limit", String(req.limit));
  if (req.cursor !== undefined) params.set("cursor", req.cursor);
  const res = await ctx.fetchFn(`${ctx.baseUrl}/api/library?${params.toString()}`);
  if (!res.ok) throw await requestFailure(res);
  const payload = (await res.json()) as { records?: unknown; cursor?: unknown };
  const records = Array.isArray(payload.records)
    ? payload.records.filter(isLibraryRecord)
    : [];
  return {
    records,
    ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
  };
}

export async function listTemplatesApi(
  ctx: DinksterLibraryContext,
  req: {
    readonly q?: string;
    readonly tag?: string;
    readonly pack?: string;
    readonly limit?: number;
    readonly cursor?: string;
  } = {},
): Promise<TemplatePage> {
  const params = new URLSearchParams();
  if (req.q !== undefined && req.q !== "") params.set("q", req.q);
  if (req.tag !== undefined && req.tag !== "") params.set("tag", req.tag);
  if (req.pack !== undefined && req.pack !== "") params.set("pack", req.pack);
  if (req.limit !== undefined) params.set("limit", String(req.limit));
  if (req.cursor !== undefined) params.set("cursor", req.cursor);
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  const res = await ctx.fetchFn(`${ctx.baseUrl}/api/templates${suffix}`);
  if (!res.ok) throw await requestFailure(res);
  const payload = (await res.json()) as { templates?: unknown; cursor?: unknown };
  return {
    templates: Array.isArray(payload.templates)
      ? payload.templates
          .map(templateDescriptor)
          .filter((v): v is TemplateDescriptor => v !== undefined)
      : [],
    ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
  };
}

export async function fetchBlueprintBodyApi(
  ctx: DinksterLibraryContext,
  packId: string,
  blueprintId: string,
  expectedDigest?: string,
): Promise<WorkflowDocument | undefined> {
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/packs/${encodeURIComponent(packId)}/blueprints/${encodeURIComponent(blueprintId)}`,
  );
  if (!res.ok) return undefined;
  try {
    const text = await res.text();
    if (
      expectedDigest !== undefined &&
      `sha256:${sha256Hex(new TextEncoder().encode(text))}` !== expectedDigest
    )
      return undefined;
    return loadDocument(JSON.parse(text) as unknown).document;
  } catch {
    return undefined;
  }
}

export async function fetchPackMediaApi(
  ctx: DinksterLibraryContext,
  path: string,
  signal: AbortSignal,
): Promise<Blob> {
  const res = await ctx.fetchFn(`${ctx.baseUrl}${path}`, { signal });
  if (!res.ok) throw await requestFailure(res);
  return res.blob();
}

export async function fetchTemplateBodyApi(
  ctx: DinksterLibraryContext,
  packId: string,
  templateId: string,
): Promise<WorkflowDocument | undefined> {
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/packs/${encodeURIComponent(packId)}/templates/${encodeURIComponent(templateId)}`,
  );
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
  const params = new URLSearchParams();
  if (req.q !== undefined && req.q !== "") params.set("q", req.q);
  if (req.kind !== undefined) params.set("kind", req.kind);
  if (req.pack !== undefined && req.pack !== "") params.set("pack", req.pack);
  if (req.id !== undefined && req.id !== "") params.set("id", req.id);
  if (req.limit !== undefined) params.set("limit", String(req.limit));
  if (req.cursor !== undefined) params.set("cursor", req.cursor);
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  const res = await ctx.fetchFn(`${ctx.baseUrl}/api/docs${suffix}`);
  if (!res.ok) throw await requestFailure(res);
  const payload = (await res.json()) as { docs?: unknown; cursor?: unknown };
  return {
    docs: Array.isArray(payload.docs)
      ? payload.docs
          .map(docsDescriptor)
          .filter(
            (descriptor): descriptor is DocsDescriptor => descriptor !== undefined,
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
  const pending = ctx
    .fetchFn(
      `${ctx.baseUrl}/api/packs/${encodeURIComponent(packId)}/docs/pages/${encodeURIComponent(digest)}`,
    )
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
  const pending = ctx
    .fetchFn(
      `${ctx.baseUrl}/api/packs/${encodeURIComponent(packId)}/locales/${encodeURIComponent(digest)}`,
    )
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
): Promise<LibraryRecord | undefined> {
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/library/${encodeURIComponent(id)}?scope=${encodeURIComponent(scope)}`,
  );
  if (res.status === 404) return undefined;
  if (!res.ok) throw await requestFailure(res);
  const payload: unknown = await res.json();
  if (!isLibraryRecord(payload))
    throw new Error("GET /api/library: malformed response");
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
  const res = await ctx.fetchFn(`${ctx.baseUrl}/api/library`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...args,
      ...(ctx.project !== undefined ? { project: ctx.project } : {}),
    }),
  });
  if (!res.ok) throw await requestFailure(res, "error");
  const payload: unknown = await res.json();
  if (!isLibraryRecord(payload))
    throw new Error("POST /api/library: malformed response");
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
): Promise<{ ok: true; record: LibraryRecord } | { ok: false; conflict: boolean }> {
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/library/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  if (res.status === 409) return { ok: false, conflict: true };
  if (!res.ok) throw await requestFailure(res, "error");
  const payload: unknown = await res.json();
  if (!isLibraryRecord(payload))
    throw new Error("PATCH /api/library: malformed response");
  return { ok: true, record: payload };
}

export async function deleteLibraryRecordApi(
  ctx: DinksterLibraryContext,
  id: string,
  scope: string,
): Promise<boolean> {
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/library/${encodeURIComponent(id)}?scope=${encodeURIComponent(scope)}`,
    { method: "DELETE" },
  );
  if (res.status === 404) return false;
  if (!res.ok)
    throw new Error(`DELETE /api/library/${id} failed: ${res.status}`);
  return true;
}

export async function listHistoryApi(
  ctx: DinksterLibraryContext,
  req: {
    readonly scope: string;
    readonly clientId?: string;
    readonly sourceDocument?: string;
    readonly state?: string;
    readonly limit?: number;
    readonly cursor?: string;
  },
): Promise<HistoryPage> {
  const params = new URLSearchParams({ scope: req.scope });
  if (req.clientId !== undefined) params.set("clientId", req.clientId);
  if (req.sourceDocument !== undefined)
    params.set("sourceDocument", req.sourceDocument);
  if (req.state !== undefined) params.set("state", req.state);
  if (req.limit !== undefined) params.set("limit", String(req.limit));
  if (req.cursor !== undefined) params.set("cursor", req.cursor);
  const res = await ctx.fetchFn(`${ctx.baseUrl}/api/history?${params.toString()}`);
  if (!res.ok) throw await requestFailure(res);
  const payload = (await res.json()) as { records?: unknown; cursor?: unknown };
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
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/history/${encodeURIComponent(runId)}?scope=${encodeURIComponent(scope)}`,
  );
  if (res.status === 404 || res.status === 410) return undefined;
  if (!res.ok) throw await requestFailure(res);
  const payload: unknown = await res.json();
  const decoded = decodeHistoryRun(payload);
  if (decoded === undefined)
    throw new Error("GET /api/history: malformed response");
  return decoded;
}

export async function deleteHistoryRunApi(
  ctx: DinksterLibraryContext,
  runId: string,
  scope: string,
): Promise<boolean> {
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/history/${encodeURIComponent(runId)}?scope=${encodeURIComponent(scope)}`,
    { method: "DELETE" },
  );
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
  const params = new URLSearchParams({ scope: req.scope });
  if (req.clientId !== undefined) params.set("clientId", req.clientId);
  if (req.sourceDocument !== undefined)
    params.set("sourceDocument", req.sourceDocument);
  if (req.state !== undefined) params.set("state", req.state);
  if (req.before !== undefined) params.set("before", String(req.before));
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/history?${params.toString()}`,
    { method: "DELETE" },
  );
  if (!res.ok) throw await requestFailure(res);
  const payload = (await res.json()) as { deleted?: unknown };
  return typeof payload.deleted === "number" ? payload.deleted : 0;
}
