import { createSignal, onCleanup, type Accessor } from "solid-js";
import { matchRoute, noEngineOpen, RequestFailure, subscribeRequestOutcomes } from "@dinkster/client";
import type { Backend } from "./app-state.js";
import { t } from "@dinkster/core";
import { invalidateOnHomeStatus } from "./data-invalidation.js";
import {
  FRONTEND_BUILD,
  readHomeStatus,
  sameInstallation,
  subscribeSupervisorStatus,
  type HomeStatus,
  type ProjectInstallation,
} from "./shell-route.js";

export type HomeLibraryPause = "updating" | "moving";

export interface HomeRecovery {
  readonly state: Accessor<"ready" | "reconnecting" | "restarting" | "failed">;
  readonly updating: Accessor<boolean>;
  readonly frontendBuild: Accessor<string | undefined>;
  readonly libraryPause: Accessor<HomeLibraryPause | undefined>;
  readonly libraryError: Accessor<string | undefined>;
  readonly revision: Accessor<number>;
  readonly bannerDismissed: Accessor<boolean>;
  readonly retrying: Accessor<boolean>;
  dismissBanner(): void;
  dismissLibraryError(): void;
  reportLibraryError(message: string): void;
  observeStatus(status: HomeStatus | undefined): void;
  read<T>(work: () => Promise<T>): Promise<T>;
  retry(): Promise<void>;
}

/** A public supervisor can be ready while this browser still has no live events. */
export function machineStatus(backend: Backend, recovery?: HomeRecovery) {
  const home = backend.id === "local" ? recovery : undefined;
  const supervisor = backend.supervisor.get();
  if (home?.updating() ?? supervisor?.updating) return "updating";
  const state = home?.state();
  if (state && state !== "ready") return state;
  if (home?.libraryPause() ?? supervisor?.libraryPause) return "starting";
  if (noEngineOpen(supervisor) || supervisor?.state === "stopped") return "no-engine";
  if (supervisor?.state === "starting" || supervisor?.state === "failed") return supervisor.state;
  return backend.connection.status.get();
}

const LIBRARY_ERROR_CODES = new Set([
  "busy",
  "migration",
  "recovery",
  "locking",
  "moved",
  "disconnected",
  "timeout",
]);
const LIBRARY_PAUSE_CODES = new Set(["library-updating", "library-moving"]);

export function isLibraryErrorCode(code: string | undefined): boolean {
  return code !== undefined && LIBRARY_ERROR_CODES.has(code);
}

export function isLibraryPauseErrorText(text: string | undefined): boolean {
  if (!text) return false;
  return (
    text.startsWith("Library update ") ||
    text.startsWith("Library move ") ||
    text.startsWith(
      "This library cannot be opened because native file locking is unavailable:",
    ) ||
    text.startsWith("This library moved to ") ||
    text.startsWith("Lost the library connection.") ||
    text.startsWith("The library is still in use")
  );
}

export function isLibraryPauseError(error: unknown): boolean {
  return (
    error instanceof RequestFailure &&
    error.code !== undefined &&
    LIBRARY_PAUSE_CODES.has(error.code)
  );
}

function isLibraryRoute(method: string, path: string): boolean {
  const route = matchRoute(method, path);
  return route !== undefined && (
    route.area === "libraryBrowse" ||
    route.area === "libraryRecords" ||
    route.area === "storageCleanup" ||
    (route.area === "projects" && route.name !== "opened") ||
    (route.area === "home" &&
      (route.name === "projectInstallation" || route.name === "setProjectInstallation"))
  );
}

function isMutatingLibraryRequest(method: string, path: string): boolean {
  return (
    isLibraryRoute(method, path) &&
    (method === "POST" ||
      method === "PATCH" ||
      method === "PUT" ||
      method === "DELETE")
  );
}

export function createLibraryErrorTracker(): {
  readonly error: Accessor<string | undefined>;
  readonly dismiss: () => void;
  readonly report: (message: string, write?: boolean) => void;
} {
  const [error, setError] = createSignal<string>();
  let writeError = false;
  const unsubscribe = subscribeRequestOutcomes((outcome) => {
    if (!isLibraryRoute(outcome.method, outcome.path)) return;
    const mutating = isMutatingLibraryRequest(outcome.method, outcome.path);
    if (outcome.ok) {
      if (mutating) {
        writeError = false;
        setError(undefined);
      } else if (!writeError) {
        setError(undefined);
      }
      return;
    }
    if (
      mutating &&
      (outcome.status === undefined ||
        outcome.code === "disconnected" ||
        outcome.code === "timeout")
    ) {
      writeError = true;
      setError(
        outcome.serverMessage && isLibraryPauseErrorText(outcome.serverMessage)
          ? outcome.serverMessage
          : t("shell.library.connectionLostWrite"),
      );
      return;
    }
    if (
      isLibraryErrorCode(outcome.code) ||
      isLibraryPauseErrorText(outcome.serverMessage)
    ) {
      if (outcome.serverMessage) {
        writeError = mutating;
        setError(outcome.serverMessage);
      }
    }
  });
  onCleanup(unsubscribe);
  return {
    error,
    dismiss: () => {
      writeError = false;
      setError(undefined);
    },
    report: (message, write = false) => {
      writeError = write;
      setError(message);
    },
  };
}

const RESTART_GRACE_MS = 60_000;
const UPDATE_GRACE_MS = 10 * 60_000;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 1000));

const isDifferentBuild = (build: string | undefined): boolean =>
  FRONTEND_BUILD !== "development" &&
  build !== undefined &&
  build !== FRONTEND_BUILD;

/** One outage state for the page and its retained editor, not one error per read. */
export function createHomeRecovery(
  initial: HomeStatus,
  resume: (installation: ProjectInstallation) => Promise<void>,
): HomeRecovery {
  const [state, setState] = createSignal<
    "ready" | "reconnecting" | "restarting" | "failed"
  >("ready");
  const [frontendBuild, setFrontendBuild] = createSignal<string | undefined>(
    initial.frontendBuild,
  );
  const [updating, setUpdating] = createSignal<boolean>(
    initial.updating === true ||
      (isDifferentBuild(initial.frontendBuild) &&
        (initial.state !== "ready" || initial.progress !== undefined)),
  );
  const [libraryPause, setLibraryPause] = createSignal<
    HomeLibraryPause | undefined
  >(initial.libraryPause);
  const libraryErrors = createLibraryErrorTracker();
  const [revision, setRevision] = createSignal(0);
  const [bannerDismissed, setBannerDismissed] = createSignal(false);
  const [retrying, setRetrying] = createSignal(false);
  let alive = true;
  let since: number | undefined;
  let updateUnansweredSince: number | undefined;
  let wasReady = initial.state === "ready";
  let enginePending =
    initial.state === "starting" || initial.progress !== undefined;
  let installation = initial.open;
  let homeId = initial.homeId;
  let probing: Promise<boolean> | undefined;
  const applyBuildAndUpdate = (status: HomeStatus | undefined): void => {
    if (status === undefined) {
      if (updating()) {
        updateUnansweredSince ??= Date.now();
        if (Date.now() - updateUnansweredSince >= UPDATE_GRACE_MS) {
          updateUnansweredSince = undefined;
          setUpdating(false);
        }
      }
      return;
    }
    updateUnansweredSince = undefined;
    if (status.frontendBuild !== frontendBuild())
      setFrontendBuild(status.frontendBuild);
    if (
      status.updating === true ||
      (isDifferentBuild(status.frontendBuild) &&
        (status.state !== "ready" || status.progress !== undefined))
    ) {
      setUpdating(true);
    } else if (
      updating() &&
      status.state === "ready" &&
      status.progress === undefined
    ) {
      setUpdating(false);
    }
  };
  const applyPause = (status: HomeStatus | undefined): boolean => {
    const nextPause =
      status?.libraryPause === "updating" || status?.libraryPause === "moving"
        ? status.libraryPause
        : undefined;
    const previousPause = libraryPause();
    if (nextPause !== previousPause) setLibraryPause(nextPause);
    if (nextPause !== undefined) {
      if (status?.open) installation = status.open;
      if (status?.homeId) homeId = status.homeId;
      if (since !== undefined) {
        since = undefined;
        setState("ready");
        setBannerDismissed(false);
      }
      return true;
    }
    if (previousPause !== undefined) {
      if (
        status?.state === "failed" &&
        isLibraryPauseErrorText(status.detail)
      ) {
        libraryErrors.report(status.detail!);
      } else {
        setRevision((value) => value + 1);
      }
    }
    return false;
  };
  const applyObservedStatus = async (
    status: HomeStatus | undefined,
  ): Promise<boolean> => {
    if (!alive) return false;
    applyBuildAndUpdate(status);
    enginePending =
      status?.state === "starting" || status?.progress !== undefined;
    const hadPause = libraryPause() !== undefined;
    if (applyPause(status)) return true;
    if (
      hadPause &&
      status?.state === "failed" &&
      isLibraryPauseErrorText(status.detail)
    )
      return true;
    // Only a new Home process lost its open selection. An intentional engine stop stays stopped.
    const resumeInstallation =
      status?.homeId !== undefined &&
      status.homeId !== homeId &&
      (status.state === "stopped" || status.state === "failed") &&
      (status.open === undefined || sameInstallation(status.open, installation))
        ? installation
        : undefined;
    const unavailable =
      status === undefined ||
      ((wasReady || since !== undefined) && status.state === "starting") ||
      (since !== undefined && status.state === "failed") ||
      resumeInstallation !== undefined;
    if (unavailable) {
      since ??= Date.now();
      const restarting =
        status?.state === "starting" ||
        resumeInstallation !== undefined ||
        state() === "restarting";
      setState(
        !updating() && Date.now() - since >= RESTART_GRACE_MS
          ? "failed"
          : restarting
            ? "restarting"
            : "reconnecting",
      );
      if (resumeInstallation)
        await resume(resumeInstallation).catch(() => undefined);
      return false;
    }
    const movedRoot =
      status.open !== undefined &&
      installation !== undefined &&
      !sameInstallation(status.open, installation);
    installation = status.open;
    homeId = status.homeId;
    wasReady ||= status.state === "ready";
    if (since !== undefined) {
      since = undefined;
      setState("ready");
      setBannerDismissed(false);
      setRevision((value) => value + 1);
    } else if (movedRoot) {
      setRevision((value) => value + 1);
    }
    return true;
  };
  const probe = (): Promise<boolean> =>
    (probing ??= (async () => {
      const status = await readHomeStatus(AbortSignal.timeout(2000));
      return applyObservedStatus(status);
    })().finally(() => {
      probing = undefined;
    }));
  invalidateOnHomeStatus("", initial);
  const stopStatus = subscribeSupervisorStatus(
    "",
    (snapshot) => {
      invalidateOnHomeStatus("", snapshot.home);
      void applyObservedStatus(snapshot.home);
    },
    { seedHome: initial, watchAlways: true },
  );
  onCleanup(() => {
    alive = false;
    stopStatus();
  });
  return {
    state,
    updating,
    frontendBuild,
    libraryPause,
    libraryError: libraryErrors.error,
    revision,
    bannerDismissed,
    retrying,
    dismissBanner: () => setBannerDismissed(true),
    dismissLibraryError: libraryErrors.dismiss,
    reportLibraryError: (message) => libraryErrors.report(message),
    observeStatus: (status) => {
      applyBuildAndUpdate(status);
      void applyPause(status);
    },
    async read<T>(work: () => Promise<T>): Promise<T> {
      let waitingForEngine = false;
      while (alive) {
        if (state() === "ready" && (!waitingForEngine || !enginePending)) {
          try {
            return await work();
          } catch (error) {
            // A healthy Home can still be waiting for its engine's library.
            const homeReady = await probe();
            const unanswered =
              error instanceof RequestFailure &&
              (error.status === undefined ||
                error.status === 502 ||
                error.status === 503 ||
                error.status === 504);
            if (homeReady && !(enginePending && unanswered)) throw error;
            waitingForEngine = enginePending;
          }
        }
        await pause();
      }
      throw new DOMException("The project view was closed", "AbortError");
    },
    async retry() {
      if (retrying()) return;
      setRetrying(true);
      try {
        await probe();
      } finally {
        setRetrying(false);
      }
    },
  };
}
