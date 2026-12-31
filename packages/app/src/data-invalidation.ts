/**
 * The one place that says which kinds of data the app holds and which engine
 * and Home events make each kind old. Every held read is made here
 * (`dataRead`, or the versioned reads in `engine-reads.ts`), and every save
 * reports what it changed with `dataChanged`. Keys live in `@dinkster/ui`'s
 * `page-load.ts` store, isolated per backend origin.
 */
import {
  classifyLibraryChange,
  type DinksterConnection,
} from "@dinkster/client";
import { createSignal, defaultResourceStore, type ReadonlySignal, type Signal } from "@dinkster/core";
import { previewTrace } from "./preview-trace.js";
import {
  invalidatePageReads,
  invalidateStoreKeys,
  retainedPageRead,
  sharedPageRead,
  subscribeStoreKey,
  versionedPageRead,
  type PageRead,
  type PageReadKey,
  type StoreEntrySnapshot,
} from "@dinkster/ui";
import {
  canonicalStatusOrigin,
  subscribeSupervisorStatus,
} from "./shell-route.js";

/** What can make a held answer old. */
export type DataEvent =
  /** A new engine lifetime answered on this connection. */
  | "reconnect"
  /** Home restarted under the same origin. */
  | "home-restart"
  /** An engine reached ready. */
  | "engine-ready"
  /** Folders, grants, or model locations changed. */
  | "mounts"
  /** A folder scan moved forward. */
  | "mounts-progress"
  /** Library records changed in a way that can revoke what was readable. */
  | "library-authority"
  /** Projects were created, renamed, or removed. */
  | "library-projects"
  /** Library records and their displayed details changed. */
  | "library-view"
  /** Files were added; nothing readable was taken away. */
  | "library-additions"
  /** The upload policy changed. */
  | "upload-policy";

interface DomainRule {
  readonly on: readonly DataEvent[];
  /** Narrows which held answers an event makes old. */
  readonly only?: (event: DataEvent, entry: StoreEntrySnapshot) => boolean;
}

function isFileFactMissing(entry: StoreEntrySnapshot): boolean {
  const value = entry.value as { readonly status?: unknown } | undefined;
  return value === undefined || value.status !== "available";
}

function needsDiscovery(entry: StoreEntrySnapshot, present = "available"): boolean {
  const rows = entry.value as readonly { readonly status: string }[] | undefined;
  return rows?.some((row) => row.status !== present) !== false;
}

/**
 * Every kind of held data and the events that make it old. A new kind of
 * read adds a row here; a read that fits an existing row reuses it.
 */
const DATA_DOMAINS = {
  // These identities already carry the source attempt, choice authority,
  // or desktop bridge lifetime. Engine events do not retire them.
  "git-refs": { on: [] },
  "run-log": { on: ["reconnect", "library-authority"] },
  "remote-choices": { on: [] },
  "home-setup": { on: ["home-restart"] },
  "workflow-search": { on: ["reconnect", "library-authority", "library-view", "library-additions"] },
  "collab-sessions": { on: ["reconnect"] },
  "model-presence": {
    on: ["reconnect", "mounts", "mounts-progress", "library-authority", "library-additions"],
    only: (event, entry) => event !== "mounts-progress" || needsDiscovery(entry, "local"),
  },
  "asset-presence": {
    on: ["reconnect", "mounts", "mounts-progress", "library-authority", "library-additions"],
    only: (event, entry) =>
      (event !== "mounts-progress" && event !== "library-additions") ||
      needsDiscovery(entry),
  },
  "asset-locations": { on: ["reconnect", "mounts", "library-authority", "library-additions"] },
  "asset-reveal": { on: [] },
  "model-inventory": { on: ["reconnect", "home-restart", "mounts", "library-authority", "library-additions"] },
  templates: { on: ["reconnect", "library-view", "library-additions"] },
  "project-records": { on: ["reconnect", "home-restart", "library-authority", "library-view", "library-additions"] },
  installations: { on: ["home-restart", "engine-ready"] },
  "installation-usage": { on: ["home-restart", "library-projects"] },
  "installation-history": { on: ["home-restart"] },
  "installation-facts": { on: ["home-restart", "engine-ready"] },
  // Update plans carry the installed generation; engine readiness alone does not change it.
  "installation-update": { on: ["home-restart"] },
  "installation-space": { on: ["home-restart"] },
  "installation-sandbox": { on: ["home-restart"] },
  "installation-sandbox-running": { on: ["home-restart", "engine-ready"] },
  "installation-sandbox-packs": { on: ["home-restart", "engine-ready"] },
  "installation-addresses": { on: ["home-restart"] },
  nodes: { on: ["reconnect", "engine-ready", "upload-policy"] },
  "node-estimate": { on: ["reconnect", "home-restart", "engine-ready"] },
  "provisional-nodes": { on: ["reconnect", "home-restart", "engine-ready"] },
  "project-definitions": { on: ["reconnect", "home-restart", "engine-ready"] },
  projects: {
    on: ["reconnect", "home-restart", "library-authority", "library-projects"],
  },
  project: {
    on: ["reconnect", "home-restart", "library-authority", "library-projects"],
  },
  "project-detail": {
    on: ["reconnect", "home-restart", "engine-ready", "library-authority", "library-view", "library-additions"],
  },
  "project-availability": {
    on: ["reconnect", "home-restart", "engine-ready", "mounts", "mounts-progress", "library-authority", "library-additions"],
    only: (event, entry) => event !== "mounts-progress" || needsDiscovery(entry),
  },
  // Added files change what each folder holds, not who may read it.
  mounts: {
    on: [
      "reconnect",
      "home-restart",
      "mounts",
      "mounts-progress",
      "library-authority",
      "library-additions",
    ],
  },
  "mount-locations": {
    on: ["reconnect", "home-restart", "mounts", "library-authority"],
  },
  "model-settings": {
    on: ["reconnect", "home-restart", "mounts", "library-authority"],
  },
  // FileFacts drops an immutable answer when its specific grant expires.
  "file-facts": {
    on: ["library-authority", "library-additions", "mounts", "mounts-progress"],
    only: (_, entry) => isFileFactMissing(entry),
  },
  /** Which folders can supply one kind of asset. */
  "asset-sources": {
    on: ["reconnect", "home-restart", "mounts", "library-authority", "library-additions"],
  },
  /** The folders the Assets panel browses. */
  "asset-folders": {
    on: ["reconnect", "mounts", "library-authority", "library-additions"],
  },
  /** The files and folders inside one folder a picker or panel lists. */
  "mount-entries": {
    on: ["reconnect", "mounts", "library-authority", "library-additions"],
  },
  /** The selectable assets of one kind. */
  "asset-selections": {
    on: ["reconnect", "mounts", "library-authority", "library-additions"],
  },
  "runtime-settings": { on: ["reconnect", "home-restart", "engine-ready"] },
  "library-storage": {
    on: [
      "reconnect",
      "home-restart",
      "mounts",
      "library-authority",
      "library-additions",
    ],
  },
  "model-provider": { on: ["reconnect", "home-restart"] },
  authority: { on: ["reconnect", "home-restart", "library-authority"] },
  principals: { on: ["reconnect", "home-restart"] },
  delegations: { on: ["reconnect", "home-restart"] },
  "model-licenses": { on: ["reconnect", "home-restart"] },
  "machine-trust": { on: ["reconnect", "home-restart"] },
  "pack-settings": { on: ["reconnect", "home-restart", "engine-ready"] },
  "folder-capabilities": { on: ["reconnect", "home-restart"] },
  "folder-places": { on: ["reconnect", "home-restart"] },
  "secret-names": { on: ["reconnect", "home-restart"] },
  "folder-removals": {
    on: ["reconnect", "home-restart", "mounts", "library-authority"],
  },
  "model-location-children": {
    on: ["reconnect", "home-restart", "mounts", "library-authority"],
  },
} as const satisfies Record<string, DomainRule>;

export type StoreDomain = keyof typeof DATA_DOMAINS;

const EVENT_OPTIONS: Partial<
  Record<
    DataEvent,
    { readonly clearVersion?: boolean; readonly keepInFlight?: boolean }
  >
> = {
  // A new server lifetime clears epoch versions while keeping ETags for conditional 304s.
  reconnect: { clearVersion: true },
  "home-restart": { clearVersion: true },
  // Progress and additions refresh displays without retiring pending reads.
  "mounts-progress": { keepInFlight: true },
  "library-additions": { keepInFlight: true },
};

function domainRule(key: string): DomainRule | undefined {
  const domain = parseStoreDomain(key);
  return domain === undefined
    ? undefined
    : (DATA_DOMAINS as Record<string, DomainRule>)[domain];
}

const domainRevisions = new WeakMap<object, Map<StoreDomain, Signal<number>>>();
const mountProgressReads = new WeakMap<object, {
  last: number;
  discovery: boolean;
  readonly ticks: Signal<number>;
  timer?: ReturnType<typeof setTimeout> | undefined;
}>();

function mountProgress(owner: object) {
  let state = mountProgressReads.get(owner);
  if (state === undefined) {
    state = { last: -Infinity, discovery: false, ticks: createSignal(0) };
    mountProgressReads.set(owner, state);
  }
  return state;
}

/** Mounted editors need real changes immediately; only missing previews need scan ticks. */
export function watchMountChanges(
  connection: DinksterConnection,
  changed: () => void,
  retryMissing?: () => void,
): () => void {
  const stop = connection.onMountsChanged((progressOnly) => {
    if (!progressOnly) changed();
  });
  if (!retryMissing) return stop;
  ensureStoreInvalidation(connection);
  const stopProgress = mountProgress(dataStoreOwner(connection)).ticks.subscribe(retryMissing);
  return () => { stop(); stopProgress(); };
}

/** A fallback poll alone only refreshes counters. A scan event also retries misses. */
function refreshMountProgress(owner: object, discovery: boolean): void {
  const state = mountProgress(owner);
  state.discovery ||= discovery;
  if (state.timer !== undefined) return;
  const refresh = (): void => {
    state.timer = undefined;
    state.last = Date.now();
    if (state.discovery) {
      state.discovery = false;
      invalidateEventDomains(owner, "mounts-progress");
      state.ticks.update((tick) => tick + 1);
      return;
    }
    bumpDomains(owner, (domain) => domain === "mounts");
    invalidateStoreKeys(owner, (key) => parseStoreDomain(key) === "mounts", EVENT_OPTIONS["mounts-progress"]);
  };
  const delay = state.last + 1000 - Date.now();
  if (delay <= 0) refresh();
  else state.timer = setTimeout(refresh, delay);
}

function resetMountProgress(owner: object): void {
  const state = mountProgress(owner);
  clearTimeout(state.timer);
  state.timer = undefined;
  state.discovery = false;
  state.last = Date.now();
}

function domainRevision(owner: object, domain: StoreDomain): Signal<number> {
  let revisions = domainRevisions.get(owner);
  if (!revisions) domainRevisions.set(owner, (revisions = new Map()));
  let revision = revisions.get(domain);
  if (!revision) revisions.set(domain, (revision = createSignal(0)));
  return revision;
}

function bumpDomains(
  owner: object,
  reached: (domain: StoreDomain) => boolean,
): void {
  for (const [domain, revision] of domainRevisions.get(owner) ?? []) {
    if (reached(domain)) revision.update((value) => value + 1);
  }
}

/**
 * Changes whenever one kind of data becomes old for this target, or its
 * principal changes. For a list that pages its own reads and only needs to
 * know when to ask again.
 */
export function dataRevision(
  target: StoreTarget & {
    readonly principalGeneration?: ReadonlySignal<number>;
  },
  domain: StoreDomain,
): ReadonlySignal<number> {
  const revision = domainRevision(dataStoreOwner(target), domain);
  const principal = target.principalGeneration;
  if (principal === undefined) return revision;
  return {
    get: () => revision.get() + principal.get(),
    subscribe: (listener) => {
      const notify = (): void => listener(revision.get() + principal.get());
      const stopRevision = revision.subscribe(notify);
      const stopPrincipal = principal.subscribe(notify);
      return () => {
        stopRevision();
        stopPrincipal();
      };
    },
  };
}

/** Make old every held answer the table says this event reaches. */
function applyDataEvent(target: StoreTarget | string, event: DataEvent): void {
  const owner = dataStoreOwner(target);
  if (event === "mounts-progress") return refreshMountProgress(owner, true);
  if ((DATA_DOMAINS.mounts.on as readonly DataEvent[]).includes(event)) resetMountProgress(owner);
  invalidateEventDomains(owner, event);
}

function invalidateEventDomains(owner: object, event: DataEvent): void {
  previewTrace("invalidate", event);
  bumpDomains(owner, (domain) => (DATA_DOMAINS[domain].on as readonly DataEvent[]).includes(event));
  invalidateStoreKeys(
    owner,
    (key, entry) => {
      const rule = domainRule(key);
      return (
        rule !== undefined &&
        rule.on.includes(event) &&
        (rule.only?.(event, entry) ?? true)
      );
    },
    { ...EVENT_OPTIONS[event], retainOnFailure: true },
  );
}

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
  "fetchAssetMetadata",
  "checkAssetAvailability",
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

function parseStoreKey(key: string): [StoreDomain, ...unknown[]] | undefined {
  if (!key.startsWith('["')) return undefined;
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && typeof parsed[0] === "string"
      ? (parsed as [StoreDomain, ...unknown[]])
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseStoreDomain(key: string): StoreDomain | undefined {
  return parseStoreKey(key)?.[0];
}

interface DataChangeOptions {
  readonly clearVersion?: boolean;
  readonly notify?: boolean;
  readonly dropValues?: boolean;
  /** Omit to retire the whole kind; otherwise retire only this answer. */
  readonly params?: readonly unknown[];
}

export function invalidateStoreDomains(
  target: StoreTarget | string,
  domains: ReadonlySet<StoreDomain> | readonly StoreDomain[],
  options?: DataChangeOptions,
): void {
  const domainSet = domains instanceof Set ? domains : new Set(domains);
  if (options?.notify !== false) {
    bumpDomains(dataStoreOwner(target), (domain) => domainSet.has(domain));
  }
  invalidateStoreKeys(
    dataStoreOwner(target),
    (key) => {
      const parsed = parseStoreKey(key);
      if (!parsed) return false;
      const [domain, project, principal] = parsed;
      // An explicit output refresh also checks for lost files without a mount event.
      if (domain === "project-availability" && domainSet.has("project-detail")) {
        const params = options?.params;
        if (!params || (params[0] === project && params[1] === principal && params[2] === "outputs")) return true;
      }
      return domainSet.has(domain) &&
        (options?.params === undefined || key === storeKey(domain, ...options.params));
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

/** `library_changed`: change kinds carry no record identities, only what sort of change happened. */
export function invalidateOnLibraryChanged(
  target: StoreTarget | string,
  kinds: readonly string[] | undefined,
): void {
  const classification = classifyLibraryChange(kinds);
  if (classification === "authority") {
    applyDataEvent(target, "library-authority");
    return;
  }
  if (kinds === undefined || kinds.length === 0 || kinds.includes("project")) {
    applyDataEvent(target, "library-projects");
  }
  if (classification === "additions") {
    applyDataEvent(target, "library-additions");
  }
  if (classification === "view") {
    applyDataEvent(target, "library-view");
  }
}

/** `mounts_changed`: scan progress refreshes displays; a real change also retires mount and model answers. */
export function invalidateOnMountsChanged(
  target: StoreTarget | string,
  progressOnly = false,
): void {
  applyDataEvent(target, progressOnly ? "mounts-progress" : "mounts");
}

export function invalidateMountsStore(
  target: StoreTarget | string,
  options?: { readonly notify?: boolean; readonly progressOnly?: boolean },
): void {
  if (options?.progressOnly) {
    refreshMountProgress(dataStoreOwner(target), false);
    return;
  }
  resetMountProgress(dataStoreOwner(target));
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
  if (event === "reconnect") applyDataEvent(target, "reconnect");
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
      applyDataEvent(origin, "home-restart");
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
      applyDataEvent(origin, "engine-ready");
    }
  }
}

export function invalidateProjectsStore(
  target: StoreTarget | string,
  projectId?: string,
): void {
  const scoped: StoreDomain[] = ["project", "project-detail", "project-availability"];
  if (projectId === undefined) {
    invalidateStoreDomains(target, ["projects", ...scoped]);
    return;
  }
  invalidateStoreKeys(dataStoreOwner(target), (key) => {
    const parsed = parseStoreKey(key);
    if (!parsed) return false;
    const [domain, id] = parsed;
    return domain === "projects" || (scoped.includes(domain) && id === projectId);
  });
}

export function invalidateOnUploadPolicyChanged(
  target: StoreTarget | string,
): void {
  applyDataEvent(target, "upload-policy");
}

/**
 * A held read of one declared kind of data. `params` tell apart the answers
 * of that kind (project, principal, filter). A page load that shows it reads
 * again when the table says an event made it old, or when a save reports the
 * kind with `dataChanged`.
 */
export function dataRead<T>(
  target: StoreTarget | string,
  domain: StoreDomain,
  params: readonly unknown[],
  read: () => Promise<T>,
  options?: {
    /** Concurrent readers share one request; `complete` says whether an answer may be kept. */
    readonly shared?: true | ((value: T) => boolean);
    readonly cacheable?: (value: T) => boolean;
    /** Keep versioned authority and discard completions retired while in flight. */
    readonly versioned?: true;
    /** False when a failed refresh must not supply an answer on the next open. */
    readonly retainOnFailure?: false;
    /** False when the caller reloads itself with `watchData` because more than the read must rerun. */
    readonly live?: boolean;
  },
): PageRead<T> & { readonly retained: PageReadKey } {
  const owner = dataStoreOwner(target);
  const key = storeKey(domain, ...params);
  const held =
    options?.versioned === true
      ? versionedPageRead<T>(owner, key, async () => ({ kind: "fresh", value: await read() }), options.cacheable ?? (() => true))
      : options?.shared !== undefined
      ? sharedPageRead(
          owner,
          key,
          read,
          options.shared === true ? undefined : options.shared,
        )
      : options?.cacheable === undefined
        ? retainedPageRead(owner, key, read)
        : retainedPageRead(owner, key, read, options.cacheable);
  if (options?.retainOnFailure === false) {
    Object.assign(held, { retainOnFailure: false as const });
  }
  return options?.live === false
    ? held
    : Object.assign(held, { live: true as const });
}

/** Keep one local output set per project and principal, including across page switches. */
export function projectAvailabilityRead<T>(
  target: StoreTarget,
  project: string,
  principal: string,
  digests: readonly string[],
  pending: boolean,
  read: () => Promise<T>,
) {
  const request = dataRead(target, "project-availability", [project, principal, "local", digests], read, {
    versioned: true, retainOnFailure: false,
  });
  const { owner, key } = request.retained;
  const existing = defaultResourceStore.getEntry(owner, key);
  // A retained output list can paint a valid answer but cannot retire a newer set.
  if (pending) return existing?.valid ? request : undefined;
  if (!existing) {
    invalidateStoreKeys(owner, (other) => {
      const parsed = parseStoreKey(other);
      return parsed?.[0] === "project-availability" && parsed[1] === project &&
        parsed[2] === principal && parsed[3] === "local";
    }, { dropValues: true, notify: false });
  }
  return digests.length ? request : undefined;
}

/** A save or other local write made these kinds of data old. */
export function dataChanged(
  target: StoreTarget | string,
  ...domains: readonly StoreDomain[]
): void;
/** A custom loader can retire answers without scheduling a second reload. */
export function dataChanged(
  target: StoreTarget | string,
  domains: readonly StoreDomain[],
  options: DataChangeOptions,
): void;
export function dataChanged(
  target: StoreTarget | string,
  ...changes:
    | readonly StoreDomain[]
    | [readonly StoreDomain[], DataChangeOptions]
): void {
  if (typeof changes[0] === "object") {
    invalidateStoreDomains(
      target,
      changes[0],
      changes[1] as DataChangeOptions,
    );
  } else {
    invalidateStoreDomains(target, changes as readonly StoreDomain[]);
  }
}

/** Run `listener` whenever the answer a read holds becomes old. */
export function watchData(
  read: { readonly retained: PageReadKey },
  listener: () => void,
): () => void {
  return subscribeStoreKey(read.retained.owner, read.retained.key, listener);
}

/** Principal change: evicts held answers and ETags so data never crosses principal boundaries. */
export function evictOnPrincipalChanged(connection: DinksterConnection): void {
  previewTrace("invalidate", "principal");
  resetMountProgress(dataStoreOwner(connection));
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
    previewTrace("invalidate", "mount-settings");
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
