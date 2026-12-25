import { asConnectionId, type DinksterNodesPayload } from "@dinkster/core";
import {
  buildDinksterRegistry,
  DinksterConnection,
  fetchProvisionalNodesPayload,
  type LibraryProject,
  type ModelSettingsState,
  type MountDescriptor,
  type MountLocations,
  type MountSettings,
  type SchemaRegistry,
} from "@dinkster/client";
import { inspectStoreEntries, versionedPageRead } from "@dinkster/ui";
import type { Backend } from "./app-state-persistence.js";
import { LIBRARY_SCOPE } from "./app-state-workspace-events.js";
import {
  dataRead,
  dataStoreOwner,
  ensureStoreInvalidation,
  parseStoreDomain,
  storeKey,
  type StoreTarget,
} from "./data-invalidation.js";

type Reads = Pick<DinksterConnection["api"]["storageCleanup"], "status"> &
  Pick<DinksterConnection["api"]["models"], "providerCredentials" | "licenses">;

export interface ProvisionalNodesEntry {
  readonly payload: DinksterNodesPayload;
  readonly registry: SchemaRegistry;
}

/** A control asks about its owning backend, never another principal's configured switches. */
export function backendAuthority(backend: Pick<Backend, 'connection'>, capability: string) {
  return readAuthority(backend, capability, caps => caps.includes(capability));
}

export function libraryAuthority(backend: Pick<Backend, 'connection'>) {
  return readAuthority(backend, 'library', caps => caps);
}

function readAuthority<T>(backend: Pick<Backend, 'connection'>, key: string, select: (caps: readonly string[]) => T) {
  const connection = backend.connection;
  const principal = connection.principalGeneration.get();
  return dataRead(connection, "authority", [principal, key], async () => {
    const raw = await connection.api.identity.authority();
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new Error("Malformed effective authority");
    const authority = raw as Record<string, unknown>;
    const grants = authority["grants"];
    if (typeof authority["principalId"] !== "string" || !authority["principalId"] ||
      typeof authority["local"] !== "boolean" || typeof grants !== "object" || grants === null || Array.isArray(grants) ||
      !Object.values(grants).every((caps) => Array.isArray(caps) && caps.every((cap) => typeof cap === "string")) ||
      !(authority["sessionId"] === null || typeof authority["sessionId"] === "string"))
      throw new Error("Malformed effective authority");
    const scoped = grants as Record<string, readonly string[]>;
    if (principal !== connection.principalGeneration.get() || authority["sessionId"] !== null) return select([]);
    return select(authority["local"] ? Object.values(scoped).flat() : scoped[LIBRARY_SCOPE] ?? []);
  }, { retainOnFailure: false });
}

/** A connection owns its project; principal changes and writes discard its prior authority. */
export function engineRead<K extends keyof Reads>(
  connection: Pick<Reads, K> &
    Partial<Pick<DinksterConnection, "principalGeneration">>,
  method: K,
  owner: Partial<Pick<DinksterConnection, "principalGeneration">> = connection,
) {
  const domains = {
    status: "library-storage",
    providerCredentials: "model-provider",
    licenses: "model-licenses",
  } as const;
  return dataRead<Awaited<ReturnType<Reads[K]>>>(
    owner,
    domains[method],
    [owner.principalGeneration?.get() ?? 0],
    () =>
      connection[method]() as Promise<
        Awaited<ReturnType<Reads[K]>>
      >,
    { shared: true, live: false },
  );
}

/** Runtime settings stay scoped to the connection's current principal. */
export function runtimeSettingsRead(
  connection: { readonly api: { readonly runtimeSettings: Pick<DinksterConnection["api"]["runtimeSettings"], "settings"> } } &
    Partial<Pick<DinksterConnection, "principalGeneration">>,
) {
  return dataRead(connection, "runtime-settings",
    [connection.principalGeneration?.get() ?? 0],
    () => connection.api.runtimeSettings.settings(),
    { shared: true, live: false });
}

/** Versioned `/api/nodes` read keyed per backend origin and project. */
export function engineSchemasRead(
  connection: Pick<DinksterConnection, "fetchSchemas"> &
    Partial<
      Pick<
        DinksterConnection,
        "baseUrl" | "project" | "schemasEtag" | "usesSharedTransport"
      >
    >,
) {
  const owner = dataStoreOwner(connection);
  const key = storeKey("nodes", connection.project ?? null);
  return versionedPageRead<SchemaRegistry>(owner, key, async (context) => {
    const options =
      context.etag !== undefined || context.previousValue !== undefined
        ? {
            ...(context.etag !== undefined
              ? { ifNoneMatch: context.etag }
              : {}),
            ...(context.previousValue !== undefined
              ? { cached: context.previousValue }
              : {}),
          }
        : undefined;
    const registry =
      options === undefined
        ? await connection.fetchSchemas()
        : await connection.fetchSchemas(options);
    return {
      kind: "fresh",
      value: registry,
      etag: connection.schemasEtag ?? context.etag,
      version: registry.epoch,
    };
  });
}

/** Versioned `/api/nodes/provisional` read keyed per backend origin and installation. */
export function engineProvisionalNodesRead(
  target:
    | (StoreTarget & {
        fetchProvisionalSchemas?: () => Promise<
          DinksterNodesPayload | undefined
        >;
      })
    | string,
  installationKey: string,
  project?: string | undefined,
  options?: { readonly swallowErrors?: boolean },
) {
  const owner = dataStoreOwner(target);
  const key = storeKey("provisional-nodes", installationKey);
  const baseUrl = typeof target === "string" ? target : (target.baseUrl ?? "");
  return versionedPageRead<ProvisionalNodesEntry | null>(
    owner,
    key,
    async (context) => {
      if (
        typeof target !== "string" &&
        target.usesSharedTransport === false &&
        typeof target.fetchProvisionalSchemas === "function"
      ) {
        const payload = await target.fetchProvisionalSchemas();
        if (payload === undefined) return { kind: "fresh", value: null };
        const registry = buildDinksterRegistry(
          asConnectionId("provisional-nodes"),
          payload,
        );
        return {
          kind: "fresh",
          value: { payload, registry },
          version: registry.epoch,
        };
      }
      const outcome = await fetchProvisionalNodesPayload(baseUrl, {
        project,
        ifNoneMatch: context.etag,
        swallowErrors: options?.swallowErrors,
      });
      if (outcome.kind === "absent") {
        return { kind: "fresh", value: null };
      }
      if (
        outcome.kind === "not-modified" &&
        context.previousValue !== undefined
      ) {
        return {
          kind: "not-modified",
          etag: outcome.etag ?? context.etag,
        };
      }
      if (outcome.kind === "not-modified") {
        return { kind: "fresh", value: null };
      }
      const etag = outcome.etag;
      if (
        etag !== undefined &&
        context.etag === etag &&
        context.previousValue !== undefined
      ) {
        return { kind: "not-modified", etag };
      }
      if (etag !== undefined) {
        for (const [otherKey, snapshot] of inspectStoreEntries(owner)) {
          if (
            parseStoreDomain(otherKey) === "provisional-nodes" &&
            snapshot.etag === etag &&
            snapshot.value !== null &&
            snapshot.value !== undefined
          ) {
            const shared = snapshot.value as ProvisionalNodesEntry;
            return {
              kind: "fresh",
              value: shared,
              etag,
              version: shared.registry.epoch,
            };
          }
        }
      }
      const payload = outcome.payload;
      const registry = buildDinksterRegistry(
        asConnectionId("provisional-nodes"),
        payload,
      );
      return {
        kind: "fresh",
        value: { payload, registry },
        etag,
        version: registry.epoch,
      };
    },
  );
}

/** Screens share discovery; filtering and ordering belong to their own views. */
export function engineProjectsRead(
  connection: Pick<DinksterConnection, "listProjects" | "principalGeneration"> &
    Partial<
      Pick<
        DinksterConnection,
        "baseUrl" | "usesSharedTransport"
      >
    >,
) {
  const owner = dataStoreOwner(connection);
  const principal = connection.principalGeneration.get();
  const key =
    connection.usesSharedTransport === true
      ? storeKey("projects")
      : storeKey("projects", principal);
  return versionedPageRead<readonly LibraryProject[]>(
    owner,
    key,
    async () => {
      const projects: LibraryProject[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        if (connection.principalGeneration.get() !== principal) {
          throw new Error("Project authority changed");
        }
        const page = await connection.listProjects(cursor);
        if (connection.principalGeneration.get() !== principal) {
          throw new Error("Project authority changed");
        }
        projects.push(...page.items);
        cursor = page.cursor ?? undefined;
        if (cursor !== undefined && cursors.has(cursor)) {
          throw new Error("Project list did not advance");
        }
        if (cursor !== undefined) cursors.add(cursor);
      } while (cursor !== undefined);
      return {
        kind: "fresh",
        value: projects,
      };
    },
  );
}

/** Versioned `/api/projects/{id}` read keyed per backend origin and project id. */
export function engineProjectRead(
  connection: Pick<DinksterConnection, "getProject"> &
    Partial<
      Pick<
        DinksterConnection,
        | "baseUrl"
        | "principalGeneration"
        | "usesSharedTransport"
      >
    >,
  projectId: string,
) {
  const owner = dataStoreOwner(connection);
  const key =
    connection.usesSharedTransport === true
      ? storeKey("project", projectId)
      : storeKey(
          "project",
          projectId,
          connection.principalGeneration?.get() ?? 0,
        );
  return versionedPageRead<LibraryProject>(owner, key, async () => {
    const project = await connection.getProject(projectId);
    return {
      kind: "fresh",
      value: project,
      version: project.revision,
    };
  });
}

/** Versioned `/api/mounts` read keyed per backend origin and project. */
export function engineMountSettingsRead(
  connection: Pick<DinksterConnection, "fetchMountSettings"> &
    Partial<
      Pick<
        DinksterConnection,
        | "baseUrl"
        | "project"
        | "mountSettingsEtag"
        | "onMountsChanged"
        | "principalGeneration"
        | "usesSharedTransport"
      >
    >,
) {
  ensureStoreInvalidation(connection);
  const owner = dataStoreOwner(connection);
  const key =
    connection.usesSharedTransport === true
      ? storeKey("mounts", connection.project ?? null)
      : storeKey(
          "mounts",
          connection.project ?? null,
          connection.principalGeneration?.get() ?? 0,
        );
  return versionedPageRead<MountSettings>(owner, key, async (context) => {
    const settings =
      context.etag !== undefined && context.previousValue !== undefined
        ? await connection.fetchMountSettings({
            ifNoneMatch: context.etag,
            cached: context.previousValue,
          })
        : await connection.fetchMountSettings();
    return {
      kind: "fresh",
      value: settings,
      etag: connection.mountSettingsEtag ?? context.etag,
      version: settings.revision,
    };
  });
}

/** Versioned `/api/mounts/locations` read keyed per backend origin and project. */
export function engineMountLocationsRead(
  connection: Pick<DinksterConnection, "fetchMountLocations"> &
    Partial<
      Pick<
        DinksterConnection,
        | "baseUrl"
        | "project"
        | "mountLocationsEtag"
        | "onMountsChanged"
        | "principalGeneration"
        | "usesSharedTransport"
      >
    >,
) {
  ensureStoreInvalidation(connection);
  const owner = dataStoreOwner(connection);
  const key =
    connection.usesSharedTransport === true
      ? storeKey("mount-locations", connection.project ?? null)
      : storeKey(
          "mount-locations",
          connection.project ?? null,
          connection.principalGeneration?.get() ?? 0,
        );
  return versionedPageRead<MountLocations>(owner, key, async (context) => {
    const locations =
      context.etag !== undefined && context.previousValue !== undefined
        ? await connection.fetchMountLocations({
            ifNoneMatch: context.etag,
            cached: context.previousValue,
          })
        : await connection.fetchMountLocations();
    return {
      kind: "fresh",
      value: locations,
      etag: connection.mountLocationsEtag ?? context.etag,
    };
  });
}

/** Versioned mount-descriptor list sharing `engineMountSettingsRead` unless a test stubs `listMounts`. */
export function engineMountsListRead(
  connection: Pick<DinksterConnection, "listMounts"> &
    Partial<
      Pick<
        DinksterConnection,
        | "baseUrl"
        | "project"
        | "fetchMountSettings"
        | "mountSettingsEtag"
        | "onMountsChanged"
        | "principalGeneration"
        | "usesSharedTransport"
      >
    >,
) {
  ensureStoreInvalidation(connection);
  const hasCustomListMounts =
    typeof connection.fetchMountSettings !== "function" ||
    connection.listMounts !== DinksterConnection.prototype.listMounts;
  if (!hasCustomListMounts) {
    const settingsRead = engineMountSettingsRead(
      connection as Pick<DinksterConnection, "fetchMountSettings"> &
        typeof connection,
    );
    return Object.assign(
      async (): Promise<readonly MountDescriptor[]> => {
        return (await settingsRead()).mounts;
      },
      { retained: settingsRead.retained },
    );
  }
  const owner = dataStoreOwner(connection);
  const key =
    connection.usesSharedTransport === true
      ? storeKey("mounts", "list", connection.project ?? null)
      : storeKey(
          "mounts",
          "list",
          connection.project ?? null,
          connection.principalGeneration?.get() ?? 0,
        );
  return versionedPageRead<readonly MountDescriptor[]>(owner, key, async () => {
    const mounts = await connection.listMounts();
    return { kind: "fresh", value: mounts };
  });
}

/** Versioned `/api/models/settings` read keyed per backend origin and project. */
export function engineModelSettingsRead(
  connection: Pick<DinksterConnection, "fetchModelSettings"> &
    Partial<
      Pick<
        DinksterConnection,
        | "baseUrl"
        | "project"
        | "modelSettingsEtag"
        | "onMountsChanged"
        | "principalGeneration"
        | "usesSharedTransport"
      >
    >,
) {
  ensureStoreInvalidation(connection);
  const owner = dataStoreOwner(connection);
  const key =
    connection.usesSharedTransport === true
      ? storeKey("model-settings", connection.project ?? null)
      : storeKey(
          "model-settings",
          connection.project ?? null,
          connection.principalGeneration?.get() ?? 0,
        );
  return versionedPageRead<ModelSettingsState>(owner, key, async (context) => {
    const settings =
      context.etag !== undefined && context.previousValue !== undefined
        ? await connection.fetchModelSettings({
            ifNoneMatch: context.etag,
            cached: context.previousValue,
          })
        : await connection.fetchModelSettings();
    return {
      kind: "fresh",
      value: settings,
      etag: connection.modelSettingsEtag ?? context.etag,
      version: settings.revision,
    };
  });
}
