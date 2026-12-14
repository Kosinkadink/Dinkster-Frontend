import type { FetchLike } from "./connection-contract.js";
import {
  decodeModelDownloadJob,
  decodeModelDownloadJobs,
  decodeModelDownloadPlan,
  decodeModelPresence,
  ModelDownloadBusyError,
  type ModelDownloadJob,
  type ModelDownloadPlan,
  type ModelDownloadRequirement,
  type ModelPresence,
  type ModelRequirement,
} from "./model-downloads.js";
import {
  decodeModelLicenseDecision,
  decodeModelLicenseSettings,
  type ModelLicenseDecision,
  type ModelLicenseSettings,
} from "./model-licenses.js";
import {
  decodeModelProviderPoll,
  decodeModelProviderSignIn,
  decodeModelProviderStatus,
  type ModelProviderPoll,
  type ModelProviderSignIn,
  type ModelProviderStatus,
} from "./model-provider.js";
import { requestWithDeadline } from "./request-deadline.js";
import { RequestFailure, requestFailure } from "./request-failure.js";
import {
  decodeModelFolderInspection,
  decodeModelLocationChildren,
  decodeModelSettingsState,
  record,
  type ModelFolderInspection,
  type ModelLocationChildren,
  type ModelSettings,
  type ModelSettingsState,
} from "./dinkster-wire.js";

export interface DinksterModelsContext {
  readonly baseUrl: string;
  readonly project: string | undefined;
  readonly fetchFn: FetchLike;
  invalidateMountSettings(): void;
}

export async function checkModelPresenceApi(
  ctx: DinksterModelsContext,
  models: readonly ModelRequirement[],
  signal?: AbortSignal,
): Promise<readonly ModelPresence[]> {
  const rows: ModelPresence[] = [];
  for (let offset = 0; offset < models.length; offset += 256) {
    const batch = models.slice(offset, offset + 256);
    const response = await ctx.fetchFn(`${ctx.baseUrl}/api/models/presence`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        models: batch,
        project: ctx.project ?? "default",
        scope: "local",
      }),
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) throw await requestFailure(response);
    rows.push(...decodeModelPresence(await response.json(), batch));
  }
  return rows;
}

async function modelDownloadRequest(
  ctx: DinksterModelsContext,
  path: string,
  method: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  return requestWithDeadline(
    async (deadline) => {
      const res = await ctx.fetchFn(
        `${ctx.baseUrl}/api/models/downloads${path ? `/${path}` : ""}?scope=local`,
        {
          method,
          signal: deadline,
          cache: "no-store",
          ...(body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
        },
      );
      if (res.status === 404 && method === "GET" && path) return undefined;
      if (!res.ok) {
        const raw: unknown = await res
          .clone()
          .json()
          .catch(() => undefined);
        if (
          path === "plan" &&
          res.status === 409 &&
          record(raw) &&
          (raw["error"] === "credential-required" ||
            raw["error"] === "provider-grant-required" ||
            raw["error"] === "civitai-access-required" ||
            raw["error"] === "model-hidden")
        )
          return {
            ...raw,
            status: raw["error"],
            ...(typeof body?.["source"] === "string"
              ? { source: body["source"] }
              : {}),
          };
        if (
          path === "start" &&
          res.status === 409 &&
          record(raw) &&
          raw["error"] === "model-download-busy"
        )
          throw new ModelDownloadBusyError();
        throw await requestFailure(res);
      }
      return res.json() as Promise<unknown>;
    },
    "Model download request timed out. Reconnect to inspect the existing job before retrying.",
    signal,
  );
}

export async function planModelDownloadApi(
  ctx: DinksterModelsContext,
  requirement: ModelDownloadRequirement,
  signal?: AbortSignal,
  source?: string,
  location?: string,
): Promise<ModelDownloadPlan> {
  return decodeModelDownloadPlan(
    await modelDownloadRequest(
      ctx,
      "plan",
      "POST",
      {
        name: requirement.name,
        kind: requirement.kind,
        project: ctx.project ?? "default",
        scope: "local",
        ...(requirement.asset === undefined ? {} : { asset: requirement.asset }),
        ...(source === undefined ? {} : { source }),
        ...(location === undefined ? {} : { location }),
      },
      signal,
    ),
  );
}

export async function startModelDownloadApi(
  ctx: DinksterModelsContext,
  planId: string,
  signal?: AbortSignal,
): Promise<ModelDownloadJob> {
  return decodeModelDownloadJob(
    await modelDownloadRequest(ctx, "start", "POST", { planId, consent: true }, signal),
  );
}

export async function fetchModelDownloadsApi(
  ctx: DinksterModelsContext,
  signal?: AbortSignal,
): Promise<{
  readonly instance: string;
  readonly jobs: readonly ModelDownloadJob[];
}> {
  return decodeModelDownloadJobs(
    await modelDownloadRequest(ctx, "", "GET", undefined, signal),
  );
}

export async function fetchModelDownloadApi(
  ctx: DinksterModelsContext,
  jobId: string,
  signal?: AbortSignal,
): Promise<ModelDownloadJob | undefined> {
  const raw = await modelDownloadRequest(
    ctx,
    encodeURIComponent(jobId),
    "GET",
    undefined,
    signal,
  );
  return raw === undefined ? undefined : decodeModelDownloadJob(raw);
}

export async function cancelModelDownloadApi(
  ctx: DinksterModelsContext,
  jobId: string,
  signal?: AbortSignal,
): Promise<ModelDownloadJob> {
  return decodeModelDownloadJob(
    await modelDownloadRequest(
      ctx,
      encodeURIComponent(jobId),
      "DELETE",
      undefined,
      signal,
    ),
  );
}

async function modelProviderRequest(
  ctx: DinksterModelsContext,
  path: string,
  method: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  return requestWithDeadline(
    async (deadline) => {
      const res = await ctx.fetchFn(
        `${ctx.baseUrl}/api/models/providers/huggingface${path}?scope=local`,
        {
          method,
          signal: deadline,
          cache: "no-store",
          redirect: "error",
          ...(body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
        },
      );
      if (!res.ok) throw await requestFailure(res, false);
      return res.json() as Promise<unknown>;
    },
    "Hugging Face request timed out. Check sign-in status before retrying.",
    signal,
  );
}

export async function fetchModelProviderApi(
  ctx: DinksterModelsContext,
  signal?: AbortSignal,
): Promise<ModelProviderStatus> {
  return decodeModelProviderStatus(
    await modelProviderRequest(ctx, "", "GET", undefined, signal),
  );
}

export async function saveModelProviderTokenApi(
  ctx: DinksterModelsContext,
  token: string,
  signal?: AbortSignal,
): Promise<ModelProviderStatus> {
  return decodeModelProviderStatus(
    await modelProviderRequest(ctx, "", "PUT", { token }, signal),
  );
}

export async function forgetModelProviderApi(
  ctx: DinksterModelsContext,
  signal?: AbortSignal,
): Promise<ModelProviderStatus> {
  return decodeModelProviderStatus(
    await modelProviderRequest(ctx, "", "DELETE", undefined, signal),
  );
}

export async function startModelProviderSignInApi(
  ctx: DinksterModelsContext,
  method: "pkce" | "device",
  signal?: AbortSignal,
): Promise<ModelProviderSignIn> {
  return decodeModelProviderSignIn(
    await modelProviderRequest(ctx, "/sign-in", "POST", { method }, signal),
  );
}

export async function pollModelProviderSignInApi(
  ctx: DinksterModelsContext,
  flowId: string,
  signal?: AbortSignal,
): Promise<ModelProviderPoll> {
  return decodeModelProviderPoll(
    await modelProviderRequest(
      ctx,
      `/sign-in/${encodeURIComponent(flowId)}`,
      "POST",
      undefined,
      signal,
    ),
  );
}

export async function cancelModelProviderSignInApi(
  ctx: DinksterModelsContext,
  flowId: string,
): Promise<ModelProviderPoll> {
  return decodeModelProviderPoll(
    await modelProviderRequest(
      ctx,
      `/sign-in/${encodeURIComponent(flowId)}`,
      "DELETE",
    ),
  );
}

async function modelLicenseRequest(
  ctx: DinksterModelsContext,
  path: string,
  method: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  return requestWithDeadline(async (signal) => {
    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/api/models/licenses${path}?scope=local`,
      {
        method,
        signal,
        cache: "no-store",
        ...(body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      },
    );
    if (!res.ok) throw await requestFailure(res, "error");
    return res.json() as Promise<unknown>;
  });
}

export async function fetchModelLicenseSettingsApi(
  ctx: DinksterModelsContext,
): Promise<ModelLicenseSettings> {
  return decodeModelLicenseSettings(await modelLicenseRequest(ctx, "", "GET"));
}

export async function updateModelLicenseSettingsApi(
  ctx: DinksterModelsContext,
  settings: ModelLicenseSettings,
): Promise<ModelLicenseSettings> {
  return decodeModelLicenseSettings(
    await modelLicenseRequest(ctx, "", "PUT", {
      rules: settings.rules,
      revision: settings.revision,
    }),
  );
}

export async function reviewModelLicensesApi(
  ctx: DinksterModelsContext,
  models: readonly ModelRequirement[],
): Promise<readonly ModelLicenseDecision[]> {
  const raw = await modelLicenseRequest(ctx, "/review", "POST", {
    models,
    project: ctx.project ?? "default",
    scope: "local",
  });
  if (!record(raw) || !Array.isArray(raw["models"]))
    throw new Error("Malformed model license review");
  return raw["models"].map(decodeModelLicenseDecision);
}

export async function fetchModelLocationChildrenApi(
  ctx: DinksterModelsContext,
  location: string,
  revision: string,
  signal?: AbortSignal,
): Promise<ModelLocationChildren> {
  return requestWithDeadline(
    async (deadline) => {
      const query = new URLSearchParams({
        project: ctx.project ?? "default",
        revision,
      });
      const res = await ctx.fetchFn(
        `${ctx.baseUrl}/api/models/locations/${encodeURIComponent(location)}/children?${query}`,
        {
          signal: deadline,
          cache: "no-store",
          redirect: "error",
        },
      );
      if (!res.ok) throw await requestFailure(res);
      return decodeModelLocationChildren(await res.json(), location, revision);
    },
    "Model folder discovery timed out. Refresh before trying again.",
    signal,
  );
}

export async function inspectModelFolderApi(
  ctx: DinksterModelsContext,
  path: string,
  signal?: AbortSignal,
): Promise<ModelFolderInspection> {
  return requestWithDeadline(
    async (deadline) => {
      const res = await ctx.fetchFn(`${ctx.baseUrl}/api/models/inspect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path }),
        signal: deadline,
        cache: "no-store",
        redirect: "error",
      });
      if (!res.ok) throw await requestFailure(res);
      return decodeModelFolderInspection(await res.json());
    },
    "Reading the folder timed out.",
    signal,
  );
}

export async function updateModelSettingsApi(
  ctx: DinksterModelsContext,
  settings: ModelSettings,
  revision: string,
): Promise<ModelSettingsState> {
  const query = new URLSearchParams({ project: ctx.project ?? "default" });
  const res = await ctx.fetchFn(`${ctx.baseUrl}/api/models/settings?${query}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ settings, revision }),
  });
  if (res.status === 409)
    throw new RequestFailure("PUT", "/api/models/settings", 409);
  if (!res.ok) throw await requestFailure(res, "error");
  ctx.invalidateMountSettings();
  return decodeModelSettingsState(await res.json());
}

export async function setModelLocationEnabledApi(
  ctx: DinksterModelsContext,
  location: string,
  enabled: boolean,
): Promise<ModelSettingsState> {
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/models/locations/${encodeURIComponent(location)}/projects/${encodeURIComponent(ctx.project ?? "default")}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled }),
    },
  );
  if (!res.ok) throw await requestFailure(res);
  ctx.invalidateMountSettings();
  return decodeModelSettingsState(await res.json());
}

export async function modelVisibilityRequestApi(
  ctx: DinksterModelsContext,
  method: "PUT" | "DELETE",
  body: Record<string, unknown>,
): Promise<ModelSettingsState> {
  return requestWithDeadline(async (signal) => {
    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/api/models/hidden/${encodeURIComponent(ctx.project ?? "default")}`,
      {
        method,
        signal,
        cache: "no-store",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    ctx.invalidateMountSettings();
    return decodeModelSettingsState(await res.json());
  });
}
