/**
 * Single invalidation map from engine and Home events to shared store keys in
 * `@dinkster/ui`'s `page-load.ts` store, isolated per backend origin.
 */
import {
  classifyLibraryChange,
  type DinksterConnection,
} from "@dinkster/client";
import {
  invalidatePageReads,
  invalidateStoreKeys,
  subscribeStoreKey,
  type PageReadKey,
  type StoreEntrySnapshot,
} from "@dinkster/ui";
import {
  canonicalStatusOrigin,
  subscribeSupervisorStatus,
} from "./shell-route.js";

export type StoreDomain =
  | "nodes"
  | "provisional-nodes"
  | "projects"
  | "project"
  | "mounts"
  | "mount-locations"
  | "model-settings"
  | "file-facts";

export type StoreTarget = object & {
  readonly baseUrl?: string | undefined;
  readonly usesSharedTransport?: boolean | undefined;
};

interface OriginScope {
  readonly owners: Map<string, object>;
  readonly homeIds: Map<string, string>;
  readonly engineStates: Map<string, string>;
  readonly connectionCounts: Map<string, number>;
}

const defaultScope: OriginScope = {
  owners: new Map(),
  homeIds: new Map(),
  engineStates: new Map(),
  connectionCounts: new Map(),
};
const scopesByFetch = new WeakMap<Function, OriginScope>();

function currentScope(): OriginScope {
  const fn =
    typeof globalThis.fetch === "function" ? globalThis.fetch : undefined;
  if (fn === undefined) return defaultScope;
  let scope = scopesByFetch.get(fn);
  if (scope === undefined) {
    scope = {
      owners: new Map(),
      homeIds: new Map(),
      engineStates: new Map(),
      connectionCounts: new Map(),
    };
    scopesByFetch.set(fn, scope);
  }
  return scope;
}

const SPIED_CONNECTION_METHODS = [
  "fetchSchemas",
  "fetchProvisionalNodes",
  "listProjects",
  "getProject",
  "fetchMountSettings",
  "fetchMountLocations",
  "listMounts",
  "fetchModelSettings",
] as const;

export function dataStoreOwner(target: StoreTarget | string = ""): object {
  if (typeof target !== "string") {
    if (
      target.usesSharedTransport !== true ||
      SPIED_CONNECTION_METHODS.some((method) =>
        Object.prototype.hasOwnProperty.call(target, method),
      )
    ) {
      return target;
    }
  }
  const baseUrl = typeof target === "string" ? target : (target.baseUrl ?? "");
  const origin = canonicalStatusOrigin(baseUrl);
  const scope = currentScope();
  let owner = scope.owners.get(origin);
  if (owner === undefined) {
    owner = Object.freeze({ origin });
    scope.owners.set(origin, owner);
  }
  return owner;
}

export function storeKey(
  domain: StoreDomain,
  ...params: readonly unknown[]
): string {
  return JSON.stringify([domain, ...params]);
}

export function parseStoreDomain(key: string): StoreDomain | undefined {
  if (!key.startsWith('["')) return undefined;
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && typeof parsed[0] === "string"
      ? (parsed[0] as StoreDomain)
      : undefined;
  } catch {
    return undefined;
  }
}

const RECONNECT_DOMAINS: ReadonlySet<StoreDomain> = new Set([
  "nodes",
  "provisional-nodes",
  "projects",
  "project",
  "mounts",
  "mount-locations",
  "model-settings",
  "file-facts",
]);

const HOME_RESTART_DOMAINS: ReadonlySet<StoreDomain> = new Set([
  "provisional-nodes",
  "projects",
  "project",
  "mounts",
  "mount-locations",
  "model-settings",
  "file-facts",
]);

const MOUNT_CHANGE_DOMAINS: ReadonlySet<StoreDomain> = new Set([
  "mounts",
  "mount-locations",
  "model-settings",
  "file-facts",
]);

const LIBRARY_AUTHORITY_DOMAINS: ReadonlySet<StoreDomain> = new Set([
  "projects",
  "project",
  "mounts",
  "mount-locations",
  "model-settings",
  "file-facts",
]);

function isFileFactMissing(entry: StoreEntrySnapshot): boolean {
  const value = entry.value as { readonly status?: unknown } | undefined;
  return value === undefined || value.status !== "available";
}

export function invalidateStoreDomains(
  target: StoreTarget | string,
  domains: ReadonlySet<StoreDomain> | readonly StoreDomain[],
  options?: { readonly clearVersion?: boolean; readonly notify?: boolean },
): void {
  const domainSet = domains instanceof Set ? domains : new Set(domains);
  invalidateStoreKeys(
    dataStoreOwner(target),
    (key) => {
      const domain = parseStoreDomain(key);
      return domain !== undefined && domainSet.has(domain);
    },
    options,
  );
}

/** `schema_changed`: invalidates node tables older than `epoch`. */
export function invalidateOnSchemaChanged(
  target: StoreTarget | string,
  epoch: number,
): void {
  invalidateStoreKeys(dataStoreOwner(target), (key, entry) => {
    if (parseStoreDomain(key) !== "nodes") return false;
    return typeof entry.version !== "number" || entry.version < epoch;
  });
}

/** `composition_complete`: invalidates node and provisional tables older than `epoch`. */
export function invalidateOnCompositionComplete(
  target: StoreTarget | string,
  epoch: number,
): void {
  invalidateStoreKeys(dataStoreOwner(target), (key, entry) => {
    const domain = parseStoreDomain(key);
    if (domain !== "nodes" && domain !== "provisional-nodes") return false;
    return typeof entry.version !== "number" || entry.version < epoch;
  });
}

/** `library_changed`: maps library change kinds to project, mount, model-setting, and file-fact keys. */
export function invalidateOnLibraryChanged(
  target: StoreTarget | string,
  kinds: readonly string[] | undefined,
): void {
  const classification = classifyLibraryChange(kinds);
  if (classification === "authority") {
    invalidateStoreDomains(target, LIBRARY_AUTHORITY_DOMAINS);
    return;
  }
  const hasProjects =
    kinds === undefined || kinds.length === 0 || kinds.includes("project");
  if (hasProjects || classification === "additions") {
    invalidateStoreKeys(dataStoreOwner(target), (key, entry) => {
      const domain = parseStoreDomain(key);
      if (hasProjects && (domain === "projects" || domain === "project"))
        return true;
      if (classification === "additions" && domain === "file-facts")
        return isFileFactMissing(entry);
      return false;
    });
  }
}

/** `mounts_changed`: folder scan progress coalesces mount-progress and missing file-fact checks; mount changes invalidate mount and model stores. */
export function invalidateOnMountsChanged(
  target: StoreTarget | string,
  progressOnly = false,
): void {
  if (progressOnly) {
    const owner = dataStoreOwner(target);
    invalidateStoreKeys(owner, (key) => parseStoreDomain(key) === "mounts", {
      keepInFlight: true,
    });
    invalidateStoreKeys(owner, (key, entry) => {
      return parseStoreDomain(key) === "file-facts" && isFileFactMissing(entry);
    });
    return;
  }
  invalidateStoreDomains(target, MOUNT_CHANGE_DOMAINS);
}

export function invalidateMountsStore(
  target: StoreTarget | string,
  options?: { readonly notify?: boolean },
): void {
  invalidateStoreDomains(target, ["mounts", "mount-locations"], options);
}

export function invalidateModelSettingsStore(
  target: StoreTarget | string,
  options?: { readonly notify?: boolean },
): void {
  invalidateStoreDomains(target, ["model-settings"], options);
}

/** Connect and reconnect: a new server lifetime clears epoch versions while keeping ETags for conditional 304s. */
export function invalidateOnConnectionLifecycle(
  target: StoreTarget | string,
  event: "connect" | "reconnect" | "disconnect",
): void {
  if (event === "connect") {
    invalidateStoreDomains(target, ["nodes"], {
      clearVersion: true,
      notify: false,
    });
    return;
  }
  if (event === "reconnect") {
    invalidateStoreDomains(target, RECONNECT_DOMAINS, { clearVersion: true });
  }
}

/** Supervisor status observation: invalidates on a new Home `homeId` or an engine reaching `ready`. */
export function invalidateOnHomeStatus(
  baseUrl: string,
  status:
    | {
        readonly homeId?: string | undefined;
        readonly state?: string | undefined;
      }
    | undefined,
): void {
  if (status === undefined) return;
  const origin = canonicalStatusOrigin(baseUrl);
  const scope = currentScope();
  if (typeof status.homeId === "string" && status.homeId !== "") {
    const previousHomeId = scope.homeIds.get(origin);
    scope.homeIds.set(origin, status.homeId);
    if (previousHomeId !== undefined && previousHomeId !== status.homeId) {
      invalidateStoreDomains(origin, HOME_RESTART_DOMAINS, {
        clearVersion: true,
      });
    }
  }
  if (typeof status.state === "string") {
    const previousState = scope.engineStates.get(origin);
    scope.engineStates.set(origin, status.state);
    if (
      status.state === "ready" &&
      previousState !== undefined &&
      previousState !== "ready"
    ) {
      invalidateStoreDomains(origin, ["nodes", "provisional-nodes"]);
    }
  }
}

export function invalidateProjectsStore(
  target: StoreTarget | string,
  projectId?: string,
): void {
  if (projectId === undefined) {
    invalidateStoreDomains(target, ["projects", "project"]);
    return;
  }
  const exactKey = storeKey("project", projectId);
  invalidateStoreKeys(dataStoreOwner(target), (key) => {
    const domain = parseStoreDomain(key);
    return domain === "projects" || key === exactKey;
  });
}

export function invalidateOnUploadPolicyChanged(
  target: StoreTarget | string,
): void {
  invalidateStoreDomains(target, ["nodes"]);
}

/** Principal change: evicts held answers and ETags so data never crosses principal boundaries. */
export function evictOnPrincipalChanged(connection: DinksterConnection): void {
  invalidateStoreKeys(dataStoreOwner(connection), undefined, {
    dropValues: true,
  });
  invalidatePageReads(connection, false);
}

const attachedConnections = new WeakMap<
  DinksterConnection,
  { count: number; stop: () => void; mountMethod: unknown }
>();

const ensuredTargets = new WeakMap<
  object,
  {
    mountMethod?: unknown;
    stopMounts?: () => void;
    mountWriteMethod?: unknown;
    stopMountWrites?: () => void;
    principalSignal?: unknown;
    fetchMountMethod?: unknown;
    fetchMountLocationsMethod?: unknown;
    fetchModelMethod?: unknown;
    watchers?: number;
  }
>();

type InvalidationTarget = StoreTarget & {
  readonly fetchMountSettings?: unknown;
  readonly fetchMountLocations?: unknown;
  readonly fetchModelSettings?: unknown;
  readonly onMountsChanged?:
    | ((listener: (progressOnly?: boolean) => void) => () => void)
    | undefined;
  readonly onMountWriteInvalidated?:
    | ((listener: () => void) => () => void)
    | undefined;
  readonly principalGeneration?:
    | {
        readonly get: () => number;
        readonly subscribe: (
          listener: (generation: number) => void,
        ) => () => void;
      }
    | undefined;
};

function syncTargetState(target: InvalidationTarget) {
  let state = ensuredTargets.get(target);
  if (state === undefined) {
    state = {
      fetchMountMethod: target.fetchMountSettings,
      fetchMountLocationsMethod: target.fetchMountLocations,
      fetchModelMethod: target.fetchModelSettings,
    };
    ensuredTargets.set(target, state);
    return state;
  }
  if (
    target.fetchMountSettings !== undefined &&
    state.fetchMountMethod !== undefined &&
    state.fetchMountMethod !== target.fetchMountSettings
  ) {
    state.fetchMountMethod = target.fetchMountSettings;
    invalidateStoreDomains(target, ["mounts"], { notify: false });
  } else if (state.fetchMountMethod === undefined) {
    state.fetchMountMethod = target.fetchMountSettings;
  }
  if (
    target.fetchMountLocations !== undefined &&
    state.fetchMountLocationsMethod !== undefined &&
    state.fetchMountLocationsMethod !== target.fetchMountLocations
  ) {
    state.fetchMountLocationsMethod = target.fetchMountLocations;
    invalidateStoreDomains(target, ["mount-locations"], { notify: false });
  } else if (state.fetchMountLocationsMethod === undefined) {
    state.fetchMountLocationsMethod = target.fetchMountLocations;
  }
  if (
    target.fetchModelSettings !== undefined &&
    state.fetchModelMethod !== undefined &&
    state.fetchModelMethod !== target.fetchModelSettings
  ) {
    state.fetchModelMethod = target.fetchModelSettings;
    invalidateStoreDomains(target, ["model-settings"], { notify: false });
  } else if (state.fetchModelMethod === undefined) {
    state.fetchModelMethod = target.fetchModelSettings;
  }
  return state;
}

/**
 * Ensure any connection or standalone test double has its `onMountsChanged` and
 * `principalGeneration` signals wired into the shared invalidation map once.
 */
export function ensureStoreInvalidation(
  target: InvalidationTarget,
  forceRemount = false,
): void {
  const state = syncTargetState(target);
  const attached = attachedConnections.get(target as DinksterConnection);
  if (
    attached !== undefined &&
    attached.mountMethod === target.onMountsChanged
  ) {
    return;
  }
  if (
    typeof target.onMountsChanged === "function" &&
    (forceRemount || state.mountMethod !== target.onMountsChanged)
  ) {
    state.stopMounts?.();
    state.mountMethod = target.onMountsChanged;
    state.stopMounts = target.onMountsChanged((progressOnly) => {
      invalidateOnMountsChanged(target, progressOnly === true);
    });
  }
  if (
    typeof target.onMountWriteInvalidated === "function" &&
    attached === undefined &&
    state.mountWriteMethod !== target.onMountWriteInvalidated
  ) {
    state.stopMountWrites?.();
    state.mountWriteMethod = target.onMountWriteInvalidated;
    state.stopMountWrites = target.onMountWriteInvalidated(() => {
      invalidateStoreDomains(
        target,
        ["mounts", "mount-locations", "model-settings"],
        { notify: false },
      );
    });
  }
  if (
    target.principalGeneration !== undefined &&
    attached === undefined &&
    state.principalSignal !== target.principalGeneration
  ) {
    state.principalSignal = target.principalGeneration;
    let initial = target.principalGeneration.get();
    target.principalGeneration.subscribe((generation) => {
      if (generation === initial) return;
      initial = generation;
      invalidateStoreKeys(dataStoreOwner(target), undefined, {
        dropValues: true,
      });
      invalidatePageReads(target, false);
    });
  }
}

/** Retain invalidation wiring for a mounted view and subscribe to one store key. */
export function retainStoreInvalidation(
  target: InvalidationTarget,
): () => void {
  const state = syncTargetState(target);
  const firstWatcher = (state.watchers ?? 0) === 0;
  state.watchers = (state.watchers ?? 0) + 1;
  ensureStoreInvalidation(target, firstWatcher);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = ensuredTargets.get(target);
    if (current !== undefined && (current.watchers ?? 0) > 0) {
      current.watchers = (current.watchers ?? 1) - 1;
    }
  };
}

export function watchStoreTargetKey(
  target: InvalidationTarget,
  key: PageReadKey,
  listener: () => void,
): () => void {
  const release = retainStoreInvalidation(target);
  const unsubscribe = subscribeStoreKey(key.owner, key.key, listener);
  return () => {
    unsubscribe();
    release();
  };
}

/** Wire one `DinksterConnection`'s events into the shared invalidation map. */
export function attachConnectionInvalidation(
  connection: DinksterConnection,
): () => void {
  const existing = attachedConnections.get(connection);
  if (existing !== undefined) {
    existing.count += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      existing.count -= 1;
      if (existing.count <= 0) {
        attachedConnections.delete(connection);
        existing.stop();
      }
    };
  }

  const stopLibrary = connection.onLibraryChanged((kinds) => {
    invalidateOnLibraryChanged(connection, kinds);
    invalidatePageReads(connection, true);
  });
  const stopMounts = connection.onMountsChanged((progressOnly) => {
    invalidateOnMountsChanged(connection, progressOnly === true);
  });
  const stopMountWrites = connection.onMountWriteInvalidated(() => {
    invalidateStoreDomains(
      connection,
      ["mounts", "mount-locations", "model-settings"],
      { notify: false },
    );
  });
  let initialPrincipal = connection.principalGeneration.get();
  const stopPrincipal = connection.principalGeneration.subscribe(
    (generation) => {
      if (generation === initialPrincipal) return;
      initialPrincipal = generation;
      evictOnPrincipalChanged(connection);
    },
  );
  let initialUploadPolicy = connection.uploadPolicyGeneration.get();
  const stopUploadPolicy = connection.uploadPolicyGeneration.subscribe(
    (generation) => {
      if (generation === initialUploadPolicy) return;
      initialUploadPolicy = generation;
      invalidateOnUploadPolicyChanged(connection);
    },
  );
  const stopSupervisor = connection.usesSharedTransport
    ? subscribeSupervisorStatus(
        connection.baseUrl,
        (snapshot) => {
          invalidateOnHomeStatus(
            connection.baseUrl,
            snapshot.home ??
              (snapshot.probe.kind === "status"
                ? snapshot.probe.status
                : undefined),
          );
        },
        { passive: true },
      )
    : () => {};

  const scope = connection.usesSharedTransport ? currentScope() : undefined;
  const origin = connection.usesSharedTransport
    ? canonicalStatusOrigin(connection.baseUrl)
    : "";
  if (scope !== undefined) {
    scope.connectionCounts.set(
      origin,
      (scope.connectionCounts.get(origin) ?? 0) + 1,
    );
  }

  const record = {
    count: 1,
    mountMethod: connection.onMountsChanged as unknown,
    stop: () => {
      stopLibrary();
      stopMounts();
      stopMountWrites();
      stopPrincipal();
      stopUploadPolicy();
      stopSupervisor();
      invalidateStoreKeys(connection, undefined, {
        dropValues: true,
        notify: false,
      });
      if (scope !== undefined) {
        const nextCount = (scope.connectionCounts.get(origin) ?? 1) - 1;
        if (nextCount <= 0) {
          scope.connectionCounts.delete(origin);
          for (const candidateScope of new Set([scope, currentScope()])) {
            const owner = candidateScope.owners.get(origin);
            if (owner !== undefined) {
              invalidateStoreKeys(owner, undefined, {
                dropValues: true,
                notify: false,
              });
            }
          }
        } else {
          scope.connectionCounts.set(origin, nextCount);
        }
      }
    },
  };
  attachedConnections.set(connection, record);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    record.count -= 1;
    if (record.count <= 0) {
      attachedConnections.delete(connection);
      record.stop();
    }
  };
}
