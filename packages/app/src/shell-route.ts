/**
 * Where the one app stands under the always-on process: the projects page or
 * one project's editor, and how a project opens.
 *
 * Build identity belongs to the JavaScript loaded in this document, not to
 * the server's current files: an update can replace them underneath this page.
 * Matching builds can share a document; other builds use the installation's
 * frontend address. Schema compatibility alone cannot identify a build.
 */
import { supportsSchemaWire } from "@dinkster/core";
import {
  classifySupervisorBody,
  classifySupervisorError,
  classifySupervisorResponse,
  fetchSupervisorInstallations,
  fetchSupervisorProjectInstallation,
  fetchSupervisorStatusResponse,
  probeOriginHead,
  requestFailure,
  supervisorApi,
  type SupervisorProbe,
  type SupervisorProgress,
  type SupervisorStatus,
} from "@dinkster/client";
import { createSignal, type Accessor } from "solid-js";
import { PROJECT_URL_PARAM, RECOVERY_SLOT_PARAM, RECOVERY_SOURCE_PARAM, validProjectId, workflowRecoverySource } from "./projects.js";

declare const __DINKSTER_BUILD__: string | undefined;

export const FRONTEND_BUILD: string =
  typeof __DINKSTER_BUILD__ === "string" && __DINKSTER_BUILD__ !== ""
    ? __DINKSTER_BUILD__
    : "development";

const [buildAssetMissingSignal, setBuildAssetMissing] = createSignal(false);
let buildAssetListenersInstalled = false;

export const buildAssetMissing: Accessor<boolean> = buildAssetMissingSignal;

export function checkBuildAsset404(candidateUrl?: string): void {
  if (
    buildAssetMissingSignal() ||
    typeof fetch !== "function" ||
    typeof location === "undefined"
  )
    return;
  const target = candidateUrl ?? import.meta.url;
  let parsed: URL;
  try {
    parsed = new URL(target, location.origin);
  } catch {
    return;
  }
  if (
    parsed.origin !== location.origin ||
    !parsed.pathname.startsWith("/assets/")
  )
    return;
  void probeOriginHead(parsed.href)
    .then((response) => {
      if (response.status === 404) setBuildAssetMissing(true);
    })
    .catch(() => undefined);
}

export function installBuildAssetFailureListeners(): void {
  if (buildAssetListenersInstalled || typeof window === "undefined") return;
  buildAssetListenersInstalled = true;
  window.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (target instanceof HTMLScriptElement && target.src)
        checkBuildAsset404(target.src);
    },
    true,
  );
  window.addEventListener("vite:preloadError", () => {
    checkBuildAsset404();
  });
}
export type ShellView =
  | {
      readonly kind: "projects";
      readonly newProject: boolean;
      readonly installationRoot?: string;
      readonly place?: "updates" | "installations";
    }
  | {
      readonly kind: "editor";
      readonly projectId: string;
      readonly workflowId?: string;
    };

export interface InstallationFrontend {
  /** The schema wire version the installation's engine speaks; null when unknown. */
  readonly wire: number | null;
  /** How it chose a frontend of its own (folder, dev, git, version), or null. */
  readonly selected: string | null;
  /** Whether it has a frontend the installation frontend address can serve. */
  readonly available: boolean;
  /** Immutable identity from the installation's served build.json, when known. */
  readonly build?: string;
}

export interface ProjectInstallation {
  readonly root: string;
  readonly engine: string;
  readonly installationId?: string;
  readonly name?: string;
}

/** The always-on process's status fields the shell reads. */
export interface HomeStatus {
  readonly role: "home";
  readonly homeId?: string;
  readonly state: string;
  readonly detail?: string;
  readonly progress?: SupervisorProgress | undefined;
  readonly libraryPause?: "updating" | "moving";
  readonly installationFrontend?: string;
  /** Home's bound shared listener, supplied only on installation listeners. */
  readonly sharedFrontend?: string;
  /** Build currently served by Home's shared listener, when known. */
  readonly sharedFrontendBuild?: string;
  readonly frontendKind?: "installed" | "folder" | "dev";
  readonly selectionEpoch?: number;
  readonly openFolder?: boolean;
  readonly projectsFolder?: string;
  readonly frontendBuild?: string;
  readonly updating?: boolean;
  readonly open?: ProjectInstallation;
}

export function sameInstallation(
  a: ProjectInstallation | undefined,
  b: ProjectInstallation | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  if (a.installationId !== undefined && b.installationId !== undefined) {
    return a.installationId === b.installationId;
  }
  return a.root === b.root && a.engine === b.engine;
}

export interface SupervisorStatusSnapshot {
  readonly home: HomeStatus | undefined;
  readonly probe: SupervisorProbe;
  readonly raw: Readonly<Record<string, unknown>> | undefined;
}

export type OpenPath =
  | { readonly kind: "here" }
  | { readonly kind: "own"; readonly reason: "older" | "development" | "build" }
  | { readonly kind: "unavailable" };

const NEW_PROJECT_PARAM = "newProject";
const INSTALLATION_PARAM = "installation";
const OPEN_SOCKET_POLL_MS = 5_000;
const CLOSED_SOCKET_POLL_MS = 1_000;

export function canonicalStatusOrigin(baseUrl = ""): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed === "") return "";
  if (
    typeof globalThis.location?.origin === "string" &&
    trimmed === globalThis.location.origin
  )
    return "";
  return trimmed;
}

interface StatusSubscriber {
  readonly listener: (snapshot: SupervisorStatusSnapshot) => void;
  readonly watchAlways: boolean;
  readonly passive: boolean;
}

interface StatusPoller {
  readonly origin: string;
  readonly subscribers: Set<StatusSubscriber>;
  readonly openSockets: Set<object>;
  latest: SupervisorStatusSnapshot | undefined;
  inFlight: Promise<SupervisorStatusSnapshot> | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  timerMs: number | undefined;
  focusInstalled: boolean;
  readonly onFocus: () => void;
}

const defaultPollers = new Map<string, StatusPoller>();
const pollersByFetch = new WeakMap<Function, Map<string, StatusPoller>>();
const trackedPollerMaps = new Set<Map<string, StatusPoller>>([defaultPollers]);

function currentPollers(): Map<string, StatusPoller> {
  const fn =
    typeof globalThis.fetch === "function" ? globalThis.fetch : undefined;
  if (fn === undefined) return defaultPollers;
  let map = pollersByFetch.get(fn);
  if (map === undefined) {
    map = new Map();
    pollersByFetch.set(fn, map);
    trackedPollerMaps.add(map);
  }
  return map;
}

export function resetSupervisorStatusPollersForTests(): void {
  for (const map of trackedPollerMaps) {
    for (const poller of map.values()) {
      if (poller.timer !== undefined) {
        clearTimeout(poller.timer);
        poller.timer = undefined;
        poller.timerMs = undefined;
      }
      if (poller.focusInstalled) {
        globalThis.window?.removeEventListener("focus", poller.onFocus);
        poller.focusInstalled = false;
      }
      poller.subscribers.clear();
      poller.openSockets.clear();
    }
    map.clear();
  }
  trackedPollerMaps.clear();
  trackedPollerMaps.add(defaultPollers);
}

function hasActiveSubscriber(poller: StatusPoller): boolean {
  for (const sub of poller.subscribers) {
    if (!sub.passive) return true;
  }
  return false;
}

function pollIntervalMs(poller: StatusPoller): number {
  const probe = poller.latest?.probe;
  const statusReady =
    probe === undefined ||
    probe.kind === "absent" ||
    (probe.kind === "status" &&
      probe.status.state === "ready" &&
      probe.status.progress === undefined &&
      probe.status.libraryPause === undefined);
  return poller.openSockets.size > 0 && statusReady
    ? OPEN_SOCKET_POLL_MS
    : CLOSED_SOCKET_POLL_MS;
}

function shouldKeepPolling(poller: StatusPoller): boolean {
  if (!hasActiveSubscriber(poller)) return false;
  for (const sub of poller.subscribers) {
    if (!sub.passive && sub.watchAlways) return true;
  }
  return poller.latest?.probe.kind !== "absent";
}

function schedulePoller(poller: StatusPoller, forceReschedule = false): void {
  if (!shouldKeepPolling(poller)) {
    if (poller.timer !== undefined) {
      clearTimeout(poller.timer);
      poller.timer = undefined;
      poller.timerMs = undefined;
    }
    return;
  }
  const ms = pollIntervalMs(poller);
  if (poller.timer !== undefined && (!forceReschedule || poller.timerMs === ms))
    return;
  if (poller.timer !== undefined) clearTimeout(poller.timer);
  const pollers = currentPollers();
  poller.timerMs = ms;
  poller.timer = setTimeout(() => {
    poller.timer = undefined;
    poller.timerMs = undefined;
    if (
      pollers !== currentPollers() ||
      pollers.get(poller.origin) !== poller ||
      !shouldKeepPolling(poller)
    )
      return;
    void requestSupervisorSnapshot(poller.origin, undefined, true).finally(
      () => {
        if (currentPollers().get(poller.origin) === poller)
          schedulePoller(poller);
      },
    );
  }, ms);
  if (typeof poller.timer === "object") poller.timer.unref?.();
}

function getOrCreatePoller(origin: string): StatusPoller {
  const pollers = currentPollers();
  const existing = pollers.get(origin);
  if (existing !== undefined) return existing;
  const created: StatusPoller = {
    origin,
    subscribers: new Set(),
    openSockets: new Set(),
    latest: undefined,
    inFlight: undefined,
    timer: undefined,
    timerMs: undefined,
    focusInstalled: false,
    onFocus: () => {
      if (
        currentPollers().get(origin) !== created ||
        !hasActiveSubscriber(created)
      )
        return;
      void requestSupervisorSnapshot(origin, undefined, true);
    },
  };
  pollers.set(origin, created);
  return created;
}

function cleanupPollerIfUnused(poller: StatusPoller): void {
  if (!hasActiveSubscriber(poller)) {
    if (poller.timer !== undefined) {
      clearTimeout(poller.timer);
      poller.timer = undefined;
      poller.timerMs = undefined;
    }
    if (poller.focusInstalled) {
      globalThis.window?.removeEventListener("focus", poller.onFocus);
      poller.focusInstalled = false;
    }
  }
  if (poller.subscribers.size > 0) return;
  const pollers = currentPollers();
  if (poller.openSockets.size === 0 && pollers.get(poller.origin) === poller) {
    pollers.delete(poller.origin);
  }
}

async function fetchSupervisorSnapshot(
  origin: string,
  signal?: AbortSignal,
): Promise<SupervisorStatusSnapshot> {
  let response: Response;
  try {
    response = await fetchSupervisorStatusResponse(origin, {
      ...(origin === ""
        ? { headers: { "X-Dinkster-Build": FRONTEND_BUILD } }
        : {}),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    return {
      home: undefined,
      probe: classifySupervisorError(error),
      raw: undefined,
    };
  }
  if (!response.ok) {
    const probe = await classifySupervisorResponse(response);
    return { home: undefined, probe, raw: undefined };
  }
  try {
    const raw: unknown = await response.json();
    const record =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as Readonly<Record<string, unknown>>)
        : undefined;
    const home =
      record?.["role"] === "home"
        ? (record as unknown as HomeStatus)
        : undefined;
    const probe = classifySupervisorBody(raw);
    return { home, probe, raw: record };
  } catch (error) {
    if (error instanceof Error && error.name !== "SyntaxError")
      return {
        home: undefined,
        probe: classifySupervisorError(error),
        raw: undefined,
      };
    return { home: undefined, probe: { kind: "absent" }, raw: undefined };
  }
}

function recordSnapshot(
  pollers: Map<string, StatusPoller>,
  origin: string,
  snapshot: SupervisorStatusSnapshot,
  notify: boolean,
): void {
  const poller = pollers.get(origin);
  if (poller === undefined) return;
  poller.latest = snapshot;
  if (notify) {
    for (const sub of [...poller.subscribers]) {
      sub.listener(snapshot);
    }
  } else {
    for (const sub of [...poller.subscribers]) {
      if (sub.passive) sub.listener(snapshot);
    }
  }
  schedulePoller(poller, true);
}

export async function requestSupervisorSnapshot(
  baseUrl = "",
  signal?: AbortSignal,
  notify = false,
): Promise<SupervisorStatusSnapshot> {
  const origin = canonicalStatusOrigin(baseUrl);
  const pollers = currentPollers();
  const poller = pollers.get(origin);
  if (!signal && poller?.inFlight !== undefined) {
    if (notify) {
      return poller.inFlight.then((snapshot) => {
        recordSnapshot(pollers, origin, snapshot, true);
        return snapshot;
      });
    }
    return poller.inFlight;
  }
  const task = fetchSupervisorSnapshot(origin, signal).then((snapshot) => {
    if (!signal?.aborted && pollers.get(origin) === poller)
      recordSnapshot(pollers, origin, snapshot, notify);
    return snapshot;
  });
  if (!signal && poller !== undefined) {
    const tracked = task.finally(() => {
      if (poller.inFlight === tracked) poller.inFlight = undefined;
    });
    poller.inFlight = tracked;
    return tracked;
  }
  return task;
}

export function setSupervisorSocketOpen(
  baseUrl: string,
  token: object,
  open: boolean,
): void {
  const origin = canonicalStatusOrigin(baseUrl);
  const existing = currentPollers().get(origin);
  if (!open && existing === undefined) return;
  const poller = existing ?? getOrCreatePoller(origin);
  const hadOpen = poller.openSockets.size > 0;
  if (open) poller.openSockets.add(token);
  else poller.openSockets.delete(token);
  const hasOpen = poller.openSockets.size > 0;
  if (hadOpen !== hasOpen) {
    schedulePoller(poller, true);
  }
  cleanupPollerIfUnused(poller);
}

export function subscribeSupervisorStatus(
  baseUrl: string,
  listener: (snapshot: SupervisorStatusSnapshot) => void,
  options?: {
    readonly seedHome?: HomeStatus;
    readonly watchAlways?: boolean;
    readonly passive?: boolean;
  },
): () => void {
  const origin = canonicalStatusOrigin(baseUrl);
  const poller = getOrCreatePoller(origin);
  if (options?.seedHome !== undefined && poller.latest === undefined) {
    const seededStatus = {
      protocol: 1,
      ...options.seedHome,
    } as unknown as SupervisorStatus;
    poller.latest = {
      home: options.seedHome,
      probe: { kind: "status", status: seededStatus },
      raw: options.seedHome as unknown as Readonly<Record<string, unknown>>,
    };
  }
  const passive = options?.passive === true;
  const subscriber: StatusSubscriber = {
    listener,
    watchAlways: options?.watchAlways === true,
    passive,
  };
  poller.subscribers.add(subscriber);
  if (passive) {
    return () => {
      poller.subscribers.delete(subscriber);
      cleanupPollerIfUnused(poller);
    };
  }
  if (
    origin === "" &&
    !poller.focusInstalled &&
    globalThis.window !== undefined
  ) {
    // Only the shared status reader listens to window focus, checking status at most once per focus.
    globalThis.window.addEventListener("focus", poller.onFocus);
    poller.focusInstalled = true;
  }
  if (poller.latest !== undefined) {
    const current = poller.latest;
    if (!options?.seedHome) {
      queueMicrotask(() => {
        if (poller.subscribers.has(subscriber)) listener(current);
      });
    }
    schedulePoller(poller, true);
  } else {
    void requestSupervisorSnapshot(origin, undefined, true).finally(() => {
      if (currentPollers().get(origin) === poller) schedulePoller(poller);
    });
  }
  return () => {
    poller.subscribers.delete(subscriber);
    cleanupPollerIfUnused(poller);
  };
}

export async function readSupervisorStatusRecord(
  baseUrl = "",
): Promise<Readonly<Record<string, unknown>>> {
  const origin = canonicalStatusOrigin(baseUrl);
  const poller = currentPollers().get(origin);
  if (
    poller !== undefined &&
    hasActiveSubscriber(poller) &&
    poller.latest?.raw !== undefined
  ) {
    return poller.latest.raw;
  }
  const snapshot = await requestSupervisorSnapshot(origin);
  return snapshot.raw ?? {};
}

export function viewFromUrl(url: URL): ShellView {
  const project = url.searchParams.get(PROJECT_URL_PARAM);
  const workflowId = url.searchParams.get("dinksterWorkflow");
  if (project !== null && validProjectId(project))
    return {
      kind: "editor",
      projectId: project,
      ...(workflowId ? { workflowId } : {}),
    };
  const installationRoot = url.searchParams.get(INSTALLATION_PARAM);
  return {
    kind: "projects",
    newProject: url.searchParams.has(NEW_PROJECT_PARAM),
    ...(installationRoot ? { installationRoot } : {}),
    ...(url.searchParams.has("updates")
      ? { place: "updates" as const }
      : url.searchParams.has("installations")
        ? { place: "installations" as const }
        : {}),
  };
}

/** Keep local parameters in-document; carry only window identity to another origin. */
export function urlForView(
  current: URL,
  view: ShellView,
  destination?: URL,
): URL {
  const url = new URL(destination?.href ?? current.href);
  if (destination !== undefined) {
    for (const key of ["dinksterWindow", "dinksterWindowKind", RECOVERY_SLOT_PARAM, RECOVERY_SOURCE_PARAM]) {
      const value = current.searchParams.get(key);
      if (value !== null) url.searchParams.set(key, value);
    }
    const source = workflowRecoverySource();
    if (source !== undefined) url.searchParams.set(RECOVERY_SOURCE_PARAM, source);
  }
  url.searchParams.delete(PROJECT_URL_PARAM);
  url.searchParams.delete("dinksterWorkflow");
  url.searchParams.delete(NEW_PROJECT_PARAM);
  url.searchParams.delete(INSTALLATION_PARAM);
  url.searchParams.delete("updates");
  url.searchParams.delete("installations");
  if (view.kind === "editor") {
    url.searchParams.set(PROJECT_URL_PARAM, view.projectId);
    if (view.workflowId)
      url.searchParams.set("dinksterWorkflow", view.workflowId);
  } else {
    if (view.place) url.searchParams.set(view.place, "");
    if (view.installationRoot)
      url.searchParams.set(INSTALLATION_PARAM, view.installationRoot);
    else if (view.newProject) url.searchParams.set(NEW_PROJECT_PARAM, "");
  }
  return url;
}

/** How a project on an installation with these facts opens from this build. */
export function openPath(
  facts: InstallationFrontend | undefined,
  loadedInstallation = false,
  sharedDevelopment = false,
): OpenPath {
  // Unknown identity cannot establish equality with the shared document.
  if (facts === undefined)
    return loadedInstallation || sharedDevelopment
      ? { kind: "here" }
      : { kind: "own", reason: "build" };
  const knownBuild =
    typeof facts.build === "string" &&
    facts.build !== "" &&
    facts.build !== "development";
  if (
    supportsSchemaWire(facts.wire) &&
    ((sharedDevelopment && facts.selected === null) ||
      (knownBuild
        ? FRONTEND_BUILD !== "development" && facts.build === FRONTEND_BUILD
        : loadedInstallation))
  )
    return { kind: "here" };
  if (!facts.available) return { kind: "unavailable" };
  return {
    kind: "own",
    reason:
      facts.selected !== null
        ? "development"
        : supportsSchemaWire(facts.wire)
          ? "build"
          : "older",
  };
}

export function browserLocalHost(hostname: string): boolean {
  const host = hostname.replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127\.\d+\.\d+\.\d+$/.test(host) ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host === "[::]" ||
    /^\[::ffff:7f[0-9a-f]{2}:/.test(host)
  );
}

/** Navigation authority comes from Home status, never from a return URL parameter. */
export function frontendOrigin(value: string | undefined): URL | undefined {
  if (value === undefined) return undefined;
  try {
    const url = new URL(value);
    // A remote Home's loopback address points at the browser's machine.
    // Do not probe it or substitute the remote hostname for a different listener.
    if (
      browserLocalHost(url.hostname) &&
      !browserLocalHost(globalThis.location?.hostname ?? "")
    )
      return undefined;
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
    )
      return url;
  } catch {
    // A malformed status address cannot become a navigation destination.
  }
  return undefined;
}

/** The status of the always-on process serving this page, or undefined when none does. */
export async function readHomeStatus(
  signal?: AbortSignal,
  baseUrl = "",
): Promise<HomeStatus | undefined> {
  const snapshot = await requestSupervisorSnapshot(baseUrl, signal);
  return snapshot.home;
}

export async function readInstallationFrontends(): Promise<
  ReadonlyMap<string, InstallationFrontend>
> {
  const { data } = await fetchSupervisorInstallations<{
    installations: readonly { root: string; frontend: InstallationFrontend }[];
  }>();
  return new Map(
    (data?.installations ?? []).map((row) => [row.root, row.frontend]),
  );
}

export interface LocalInstallationFacts {
  environmentId?: string;
  current?: number | null;
  host?: { kind: string };
}

export function canAutoSelect(facts: LocalInstallationFacts | undefined): boolean {
  return !!facts?.environmentId && facts.current != null &&
    (facts.host?.kind === "local" || facts.host?.kind === "wsl");
}

export async function readProjectInstallation(
  project: string,
  expectedProjectUid?: string,
): Promise<ProjectInstallation | undefined> {
  const { root, installationId, preferredEnvironmentId, project: selectedProject } = await fetchSupervisorProjectInstallation(project);
  if (expectedProjectUid !== undefined && selectedProject?.uid !== expectedProjectUid)
    return undefined;
  if (root === null) {
    // A missing remembered installation is not permission to run somewhere else.
    if (preferredEnvironmentId !== null) return undefined;
    const { data } = await fetchSupervisorInstallations<{
      installations: readonly { root: string; installationId?: string; name?: string }[];
    }>();
    if (data?.installations.length !== 1) return undefined;
    const row = data.installations[0]!;
    try {
      const facts = await supervisorApi("").installations.facts<LocalInstallationFacts>(row.root);
      if (!canAutoSelect(facts)) return undefined;
      // This is a session choice, never a write to the project's remembered preference.
      return { ...row, engine: "main" };
    } catch {
      return undefined;
    }
  }
  if (typeof root !== "string" || !root)
    throw new Error("Malformed project installation");
  return {
    root,
    engine: "main",
    ...(typeof installationId === "string" && installationId !== ""
      ? { installationId }
      : {}),
  };
}
