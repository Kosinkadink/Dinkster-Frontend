/**
 * The one app under the always-on process: the projects page and one
 * project's editor in the same document.
 *
 * Opening a project mounts its editor under the page and fades the page out;
 * "All projects" fades the page back in over the editor, which keeps running.
 * Both views draw the same frame (logo, icon bar, account, Settings) in the
 * same place, so the frame does not visibly change during a fade. Switching
 * from one editor to another covers the screen with the frame colour while
 * the editor is replaced.
 *
 * A project whose installation needs its own frontend shows the page's
 * opening state while its engine starts, then the screen fades to the frame
 * colour and the browser loads that frontend at Home's shared address when
 * its build matches, otherwise at the installation frontend address. The
 * document starts on the same colour (index.html) and fades its first frame in.
 */
import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  type Accessor,
  type JSX,
} from "solid-js";
import {
  probeNoCorsOrigin,
  recordProjectOpened,
  selectSupervisorEngine,
  supervisorApi,
  RequestFailure,
  requestFailure,
  routeFailure,
} from "@dinkster/client";
import { failureReason } from "./request-failure.js";
import { sharedShellSession, type ShellSession } from "./shell-session.js";
import { activeProjectId, clearProjectBrowserState } from "./projects.js";
import { ProductToast } from "@dinkster/ui";
import {
  FRONTEND_BUILD,
  frontendOrigin,
  openPath,
  readHomeStatus,
  readInstallationFrontends,
  readProjectInstallation,
  sameInstallation,
  subscribeSupervisorStatus,
  urlForView,
  viewFromUrl,
  type HomeStatus,
  type InstallationFrontend,
  type ProjectInstallation,
  type ShellView,
} from "./shell-route.js";
import { useAppMessage } from "./locale.js";
import { ProjectsPage } from "./projects-page/ProjectsPage.js";
import {
  createHomeRecovery,
  type HomeLibraryPause,
  type HomeRecovery,
} from "./home-recovery.js";
import { engineProjectRead } from "./engine-reads.js";
import { invalidateProjectsStore } from "./data-invalidation.js";

export const SHELL_FADE_MS = 260;
const ENGINE_POLL_MS = 250;
const ENGINE_WATCH_MS = 60_000;
const INSTALLATION_VERSION_POLL_MS = 2_000;
const INSTALLATION_VERSION_WAIT_MS = 120_000;

export interface ShellInstallation extends ProjectInstallation {
  /** Shown in the opening line; the root's folder name when absent. */
  readonly name?: string;
}

/** The page's opening state, as the shell drives it. */
export interface ProjectOpening {
  readonly projectId: string;
  readonly line: string;
  /** The line's tooltip: why it opens elsewhere, or a localized failure reason. */
  readonly reason?: string;
  /** The failed row's text, such as "Nightly did not start". */
  readonly failed?: string;
  /** Home already presented this failure, even if the user has since dismissed it. */
  readonly reportedByLibrary?: boolean;
  /** Confirmed installation facts require an editor update before another check. */
  readonly requiresEditorUpdate?: boolean;
  readonly showLog?: boolean;
}

export interface ShellNavigation {
  readonly session?: ShellSession;
  readonly recovery?: HomeRecovery;
  readonly runTarget?: {
    readonly expectedEnvironmentId: Accessor<string | undefined>;
    readonly editorChange?: Accessor<{
      readonly reason: string;
      readonly reopen?: () => void;
    } | undefined>;
    clear(): void;
  };
  readonly view: Accessor<ShellView>;
  readonly opening: Accessor<ProjectOpening | undefined>;
  /** The project the page shows selected: the open or opening one. */
  readonly selectedProjectId: Accessor<string | undefined>;
  readonly editorProjectName: Accessor<string | undefined>;
  setEditorProjectName(name: string | undefined): void;
  projectDeleted(projectId: string, notify?: boolean): Promise<void>;
  /** Reuse the current editor; otherwise read its saved installation from Home when absent. */
  openProject(
    projectId: string,
    installation?: ShellInstallation,
    projectName?: string,
    workflowId?: string,
  ): void;
  showProjects(options?: {
    readonly newProject?: boolean;
    readonly installationRoot?: string;
    readonly place?: "updates" | "installations";
  }): void;
  returnToEditor(): void;
  cancelOpening(): void;
  registerNavigationGuard?(guard: (crossOrigin: boolean) => Promise<void>): () => void;
}

export type ProjectsPageComponent = (props: {
  readonly shell: ShellNavigation;
}) => JSX.Element;

/** The projects page this build shows under the always-on process; without one, every address opens the editor. */
export const projectsPage: ProjectsPageComponent | undefined = ProjectsPage;

/** Mounts one project's editor into ``host``; resolves once it has drawn, with its disposer. */
export type MountEditor = (
  projectId: string,
  host: HTMLElement,
  shell: ShellNavigation,
  initialProjectName?: string,
  onFrame?: (dispose: () => void) => void,
  home?: HomeStatus,
) => Promise<() => void>;

const reducedMotion = (): boolean =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
const nameOf = (installation: ShellInstallation): string =>
  installation.name ??
  installation.root.split(/[\\/]/).filter(Boolean).pop() ??
  installation.root;
export function Shell(props: {
  readonly home: HomeStatus;
  readonly session?: ShellSession;
  readonly page: ProjectsPageComponent;
  readonly mountEditor: MountEditor;
  readonly initialProject?: {
    readonly projectId: string;
    readonly installation: ProjectInstallation | undefined;
  };
  readonly initialFrontends?: ReadonlyMap<string, InstallationFrontend>;
  readonly onContentReady?: () => void;
  /** Leaves this page for another address; a stand-in in tests. */
  readonly navigate?: (url: string) => void;
}): JSX.Element {
  const message = useAppMessage();
  const session = props.session ?? sharedShellSession();
  const recordOpened = (projectId: string): void => {
    void recordProjectOpened(projectId).then((recorded) => {
      if (recorded) invalidateProjectsStore(session.connection, projectId);
    });
  };
  const sharedFrontend = frontendOrigin(props.home.sharedFrontend);
  const sharedDevelopment =
    FRONTEND_BUILD === "development" &&
    (props.home.frontendKind === "dev" || import.meta.env.DEV) &&
    sharedFrontend === undefined &&
    frontendOrigin(props.home.installationFrontend)?.origin !== location.origin;
  let loadedInstallation =
    frontendOrigin(props.home.installationFrontend)?.origin === location.origin
      ? props.home.open
      : undefined;
  let alive = true;
  let registrationDenied = false;
  onCleanup(() => {
    alive = false;
  });
  const registerEngine = async (
    installation: ProjectInstallation,
    wanted = () => true,
  ): Promise<HomeStatus & { message?: string; error?: string }> => {
    if (!registrationDenied) {
      try {
        return await selectSupervisorEngine<
          HomeStatus & { message?: string; error?: string }
        >(installation);
      } catch (error) {
        if (
          !(error instanceof RequestFailure) ||
          (error.status !== 403 && error.status !== 404)
        )
          throw error;
        registrationDenied = true;
      }
    }
    // Home controls engine selection locally; a LAN tab can only watch it become ready.
    const deadline = Date.now() + ENGINE_WATCH_MS;
    while (alive && wanted() && Date.now() < deadline) {
      const status = await readHomeStatus(AbortSignal.timeout(2000));
      if (
        status?.state === "ready" &&
        sameInstallation(status.open, installation)
      )
        return status;
      await wait(ENGINE_POLL_MS);
    }
    if (alive && wanted())
      throw routeFailure("supervisor", "status");
    throw new DOMException("The project view was closed", "AbortError");
  };
  const recovery = createHomeRecovery(props.home, async (installation) => {
    const current = view();
    const projectId =
      editorProject() ??
      (current.kind === "editor" ? current.projectId : undefined);
    const resolved =
      projectId !== undefined
        ? await readProjectInstallation(projectId)
        : installation;
    if (!sameInstallation(resolved, installation) || resolved === undefined) return;
    openInstallation = resolved;
    if (editorInstallation !== undefined) editorInstallation = resolved;
    await registerEngine({
      root: resolved.root,
      engine: resolved.engine,
      ...(resolved.name === undefined ? {} : { name: resolved.name }),
    });
  });
  const [view, setView] = createSignal<ShellView>(
    viewFromUrl(new URL(location.href)),
  );
  const [pageShown, setPageShown] = createSignal(view().kind === "projects");
  const [pageOpaque, setPageOpaque] = createSignal(view().kind === "projects");
  const [covered, setCovered] = createSignal(false);
  const [opening, setOpening] = createSignal<ProjectOpening>();
  const [editorProject, setEditorProject] = createSignal<string>();
  const [editorProjectName, setEditorProjectName] = createSignal<string>();
  let editorProjectUid: string | undefined;
  let runTargetRevision = 0;
  const [expectedEnvironmentId, setExpectedEnvironmentId] = createSignal<string>();
  const [unresolvedProject, setUnresolvedProject] = createSignal<string>();
  const [editorChange, setEditorChange] = createSignal<{
    readonly reason: string;
    readonly reopen?: () => void;
  }>();
  const [readySelection, setReadySelection] = createSignal<Pick<HomeStatus, "open" | "selectionEpoch"> | undefined>(undefined, {
    // Reopening the same installation can select a different editor.
    equals: (a, b) => a === b || (a !== undefined && b !== undefined &&
      a.selectionEpoch === b.selectionEpoch && sameInstallation(a.open, b.open)),
  });
  const captureRunTarget = async (
    installation: ShellInstallation | undefined,
    current: () => boolean = () => true,
  ): Promise<boolean> => {
    const selectionAttempt = attempt;
    const revision = ++runTargetRevision;
    setExpectedEnvironmentId(undefined);
    if (!installation) return false;
    try {
      const facts = await supervisorApi("").installations.facts<{ environmentId?: string | null }>(installation.root);
      if (alive && selectionAttempt === attempt && revision === runTargetRevision && current() &&
        typeof facts.environmentId === "string" && facts.environmentId !== "") {
        setExpectedEnvironmentId(facts.environmentId);
        return true;
      }
    } catch {
      // Unreadable identity blocks running, never portable editing or saving.
    }
    return false;
  };
  const [notification, setNotification] = createSignal<{
    readonly message: string;
    readonly tone: "info";
  }>();
  let editorHost!: HTMLDivElement;
  let heldHost!: HTMLDivElement;
  let coverElement!: HTMLDivElement;
  let disposeEditor: (() => void) | undefined;
  let navigationGuard: ((crossOrigin: boolean) => Promise<void>) | undefined;
  let openInstallation: ProjectInstallation | undefined = props.home.open;
  let home: HomeStatus | undefined =
    view().kind === "editor" ? props.home : undefined;
  let editorInstallation: ProjectInstallation | undefined;
  let initialProject = props.initialProject;
  let facts =
    props.initialFrontends === undefined
      ? undefined
      : Promise.resolve(props.initialFrontends);
  let attempt = 0;
  let pageFade = 0;
  let mounting: Promise<void> = Promise.resolve();

  const readFacts = (): Promise<ReadonlyMap<string, InstallationFrontend>> =>
    (facts ??= recovery.read(readInstallationFrontends).catch(() => new Map()));

  const push = (next: ShellView): void => {
    setView(next);
    const url = urlForView(new URL(location.href), next);
    if (url.href !== location.href) history.pushState(null, "", url);
  };

  const fadePage = async (shown: boolean): Promise<void> => {
    const fade = ++pageFade;
    if (shown) {
      setPageShown(true);
      props.onContentReady?.();
      await new Promise(requestAnimationFrame);
    }
    if (fade !== pageFade) return;
    setPageOpaque(shown);
    await wait(reducedMotion() ? 0 : 200);
    if (fade === pageFade && !shown) setPageShown(false);
  };

  const cover = async (on: boolean): Promise<void> => {
    const duration = coverElement.style.clipPath ? 200 : SHELL_FADE_MS;
    coverElement.style.setProperty("--app-shell-cover-fade", `${duration}ms`);
    setCovered(on);
    await wait(reducedMotion() ? 0 : duration);
    if (!on && !covered()) coverElement.style.clipPath = "";
  };

  /** On a switch the cover leaves the editor's top bar and icon bar out, so they stay on screen. */
  const shapeCoverAroundBars = (): void => {
    const origin = editorHost.getBoundingClientRect();
    const top = editorHost
      .querySelector(".dinkster-window-toolbar-host")
      ?.getBoundingClientRect();
    const icons = editorHost
      .querySelector("nav.left-sidebar:not([hidden])")
      ?.getBoundingClientRect();
    const below = top ? top.bottom - origin.top : 0;
    const right = icons ? icons.right - origin.left : 0;
    const bottom = icons ? icons.bottom - origin.top : below;
    coverElement.style.clipPath = `polygon(0 ${bottom}px, ${right}px ${bottom}px, ${right}px ${below}px, 100% ${below}px, 100% 100%, 0 100%)`;
  };

  /**
   * A still copy of the old editor over the swap; with the centre covered only its bars show.
   * One project scope per window rules out keeping the old editor running beside the new one.
   */
  const holdOldEditor = (): (() => void) => {
    const copy = editorHost.cloneNode(true) as HTMLElement;
    for (const node of copy.querySelectorAll("[id]"))
      node.removeAttribute("id");
    copy.removeAttribute("data-testid");
    copy.setAttribute("inert", "");
    copy.setAttribute("aria-hidden", "true");
    heldHost.replaceChildren(copy);
    return () => copy.remove();
  };

  /** Hides the new editor's arriving parts at once, before anything over it fades. */
  const hideForArrival = (scope: "all" | "centre"): void => {
    if (reducedMotion()) return;
    editorHost.dataset["stageScope"] = scope;
    editorHost.dataset["stage"] = "hidden";
  };

  /** Brings the hidden parts in, in the mock's order, the canvas ``start`` ms from now. */
  const arrive = async (start: number, run: number): Promise<void> => {
    if (editorHost.dataset["stage"] !== "hidden") return;
    editorHost.style.setProperty("--app-shell-stage-start", `${start}ms`);
    // Commit the hidden state so the parts transition from it.
    editorHost.getBoundingClientRect();
    editorHost.dataset["stage"] = "arrive";
    // The status bar is last: 160 ms after the canvas from the page, 200 ms on a switch.
    await wait(
      start + (editorHost.dataset["stageScope"] === "all" ? 160 : 200) + 240,
    );
    if (run !== attempt) return;
    delete editorHost.dataset["stage"];
    delete editorHost.dataset["stageScope"];
  };

  /** Lifts the cover at once; the arriving parts take over the fade. */
  const uncoverAtOnce = (): void => {
    coverElement.style.transition = "none";
    setCovered(false);
    coverElement.getBoundingClientRect();
    coverElement.style.transition = "";
    coverElement.style.clipPath = "";
  };

  const mount = async (
    projectId: string,
    run: number,
    initialProjectName?: string,
  ): Promise<void> => {
    // A project scope cannot overlap the editor still being built for an older open.
    await mounting.catch(() => undefined);
    if (run !== attempt) return;
    mounting = (async () => {
      await navigationGuard?.(false);
      if (run !== attempt) return;
      disposeEditor?.();
      disposeEditor = undefined;
      setEditorProject(undefined);
      setEditorProjectName(undefined);
      try {
        const openingHome = home;
        home = undefined;
        const dispose = await props.mountEditor(
          projectId,
          editorHost,
          navigation,
          initialProjectName,
          (dispose) => {
            if (run !== attempt) dispose();
            else disposeEditor = dispose;
          },
          openingHome,
        );
        if (run !== attempt) dispose();
        else {
          disposeEditor = dispose;
          setEditorProject(projectId);
        }
      } catch (error) {
        editorHost.replaceChildren();
        throw error;
      }
    })();
    await mounting;
  };

  const openingProblem = (error: unknown) => ({
    reason: failureReason(error) ?? message("request.failure"),
    reportedByLibrary:
      error instanceof RequestFailure &&
      error.serverMessage !== undefined &&
      error.serverMessage === recovery.libraryError(),
  });

  const failedOpening = (
    opening: ProjectOpening,
    installation: ShellInstallation,
    error: unknown,
  ): ProjectOpening => {
    const unanswered =
      error instanceof RequestFailure && error.status === undefined;
    return {
      ...opening,
      ...openingProblem(error),
      showLog: !unanswered,
      failed: unanswered
        ? message("shell.opening.notAnswering")
        : message("shell.opening.didNotStart", {
            installation: nameOf(installation),
          }),
    };
  };

  const waitLibraryPause = async (
    run: number,
  ): Promise<HomeLibraryPause | undefined> => {
    let waited: HomeLibraryPause | undefined = recovery.libraryPause();
    while (run === attempt) {
      const status = await recovery.read(async () => {
        const answer = await readHomeStatus();
        if (answer === undefined)
          throw routeFailure("supervisor", "status");
        return answer;
      });
      recovery.observeStatus(status);
      if (
        status.libraryPause === "updating" ||
        status.libraryPause === "moving"
      ) {
        waited = status.libraryPause;
        await wait(ENGINE_POLL_MS);
        continue;
      }
      if (status.state === "failed" && waited !== undefined) {
        throw routeFailure("supervisor", "status", 503, status.detail);
      }
      home = status;
      if (
        !sameInstallation(loadedInstallation, status.open) ||
        status.selectionEpoch !== props.home.selectionEpoch
      ) loadedInstallation = undefined;
      return waited;
    }
    return waited;
  };

  const openInstallationEngine = async (
    installation: ProjectInstallation,
    run: number,
  ): Promise<void> => {
    if (sameInstallation(openInstallation, installation)) {
      // Home keeps its selection after Stop; only a live engine can be reused.
      const status = await recovery.read(readHomeStatus);
      if (run !== attempt) return;
      recovery.observeStatus(status);
      if (
        (status?.state === "ready" || status?.state === "starting") &&
        sameInstallation(status.open, installation)
      ) return;
    }
    loadedInstallation = undefined;
    const answer = await recovery.read(async () =>
      run === attempt
        ? registerEngine(installation, () => run === attempt)
        : undefined,
    );
    if (run !== attempt || answer === undefined) return;
    recovery.observeStatus(answer);
    if (answer.error !== undefined)
      throw routeFailure(
        "home",
        "openEngine",
        200,
        answer.message ?? answer.error,
      );
    openInstallation = installation;
    home = answer;
  };

  /** The page-load path: wait for the engine and the address, then leave on the frame colour. */
  const openElsewhere = async (
    projectId: string,
    installation: ShellInstallation,
    reason: "older" | "development" | "build",
    run: number,
    workflowId?: string,
    build?: string,
  ): Promise<void> => {
    const name = nameOf(installation);
    const base = {
      projectId,
      line: message("shell.opening.ownEditor", { installation: name }),
      reason: message(
        reason === "older"
          ? "shell.opening.reason.older"
          : reason === "development"
            ? "shell.opening.reason.development"
            : "shell.opening.reason.build",
      ),
    };
    setOpening(base);
    push({ kind: "projects", newProject: false });
    if (!pageShown() || !pageOpaque()) await fadePage(true);
    try {
      await navigationGuard?.(true);
      if (run !== attempt) return;
      await openInstallationEngine(installation, run);
      let destination: URL | undefined;
      while (run === attempt) {
        const status = await recovery.read(async () => {
          const answer = await readHomeStatus();
          if (answer === undefined)
            throw routeFailure("supervisor", "status");
          return answer;
        });
        if (status?.state === "failed")
          throw routeFailure("supervisor", "status", 200, status.detail);
        // Prefer the same code at Home's origin, where its existing drafts live.
        // The loaded document and the shared listener may be different builds.
        const matchingHome =
          build !== undefined && build !== "" && build !== "development" &&
          build === status.sharedFrontendBuild
            ? frontendOrigin(status.sharedFrontend)
            : undefined;
        destination = matchingHome ?? frontendOrigin(status.installationFrontend);
        if (status.state === "ready" && sameInstallation(status.open, installation)) {
          if (destination === undefined)
            throw routeFailure("supervisor", "status");
          const answered = await probeNoCorsOrigin(destination.href);
          if (answered) break;
        }
        await wait(ENGINE_POLL_MS);
      }
      if (run !== attempt || destination === undefined) return;
      await cover(true);
      if (run !== attempt) return void cover(false);
      await navigationGuard?.(true);
      if (run !== attempt) return void cover(false);
      const target = urlForView(new URL(location.href), {
        kind: "editor",
        projectId,
        ...(workflowId ? { workflowId } : {}),
      }, destination);
      recordOpened(projectId);
      (props.navigate ?? ((url) => location.assign(url)))(target.href);
    } catch (error) {
      if (run === attempt) {
        void cover(false);
        setOpening(failedOpening(base, installation, error));
      }
    }
  };

  const openHere = async (
    projectId: string,
    installation: ShellInstallation | undefined,
    run: number,
    projectName?: string,
    workflowId?: string,
  ): Promise<void> => {
    const replacing =
      editorProject() !== undefined && editorProject() !== projectId;
    const initialInstallation = installation;
    const starting =
      initialInstallation !== undefined &&
      !sameInstallation(openInstallation, initialInstallation);
    const line = starting
      ? message("shell.opening.starting", {
          installation: nameOf(initialInstallation),
        })
      : message("shell.opening.here");
    setOpening({ projectId, line });
    setEditorChange(undefined);
    setUnresolvedProject(installation === undefined ? projectId : undefined);
    let initialProjectName = projectName;
    let projectUid: string | undefined;
    try {
      if (replacing || starting) await navigationGuard?.(false);
      if (run !== attempt) return;
      const waitedBefore = await waitLibraryPause(run);
      if (run !== attempt) return;
      if (waitedBefore === "moving") {
        facts = undefined;
        const moved = await recovery.read(() =>
          readProjectInstallation(projectId),
        );
        if (run !== attempt) return;
        if (moved !== undefined) installation = moved;
      }
      if (installation === undefined || (starting && initialProjectName === undefined)) {
        // Home serves the library now; during engine startup it may refuse project reads.
        const project = await recovery.read(() =>
          engineProjectRead(session.connection, projectId)(),
        );
        initialProjectName ??= project.name;
        projectUid = project.uid;
        if (run !== attempt) return;
      }
      await captureRunTarget(installation);
      if (run !== attempt) return;
      if (installation !== undefined)
        await openInstallationEngine(installation, run);
      const waitedAfter = await waitLibraryPause(run);
      if (run !== attempt) return;
      if (waitedAfter === "moving") {
        facts = undefined;
        const moved = await recovery.read(() =>
          readProjectInstallation(projectId),
        );
        if (run !== attempt) return;
        if (moved !== undefined && !sameInstallation(openInstallation, moved)) {
          installation = moved;
          await openInstallationEngine(moved, run);
          await waitLibraryPause(run);
        }
      }
    } catch (error) {
      if (run === attempt)
        setOpening(installation !== undefined
          ? failedOpening({ projectId, line }, installation, error)
          : { projectId, line, ...openingProblem(error), failed: message("shell.opening.editorFailed") });
      return;
    }
    if (run !== attempt) return;
    // From one editor straight to another, the frame colour covers the swap below the bars.
    const fromEditor = !pageShown();
    const switching = fromEditor && replacing;
    let release: (() => void) | undefined;
    if (switching) {
      shapeCoverAroundBars();
      await cover(true);
      if (run !== attempt) return;
      release = holdOldEditor();
    }
    try {
      await recovery.read(() => mount(projectId, run, initialProjectName));
      if (run === attempt) {
        editorInstallation = openInstallation;
        editorProjectUid = projectUid;
      }
    } catch (error) {
      if (run !== attempt) return;
      console.warn("Project editor could not open", error);
      push({ kind: "projects", newProject: false });
      setOpening({
        projectId,
        line,
        ...openingProblem(error),
        failed: message("shell.opening.editorFailed"),
      });
      if (!pageShown() || !pageOpaque()) await fadePage(true);
      await cover(false);
      return;
    } finally {
      release?.();
    }
    if (run !== attempt) return;
    props.onContentReady?.();
    push({ kind: "editor", projectId, ...(workflowId ? { workflowId } : {}) });
    recordOpened(projectId);
    setOpening(undefined);
    if (switching) {
      hideForArrival("centre");
      uncoverAtOnce();
      await arrive(0, run);
    } else if (fromEditor) {
      await cover(false);
    } else {
      // The page's panels fade out while the editor's parts come in behind them, the canvas first.
      hideForArrival("all");
      await Promise.all([fadePage(false), arrive(100, run)]);
    }
  };

  const open = async (
    projectId: string,
    installation?: ShellInstallation,
    projectName?: string,
    workflowId?: string,
  ): Promise<void> => {
    const run = ++attempt;
    if (run !== 1) {
      home = undefined;
      facts = undefined;
    }
    setOpening({ projectId, line: message("shell.opening.here") });
    const initial = initialProject;
    initialProject = undefined;
    try {
      const waited = await waitLibraryPause(run);
      if (run !== attempt) return;
      if (waited !== undefined) facts = undefined;
      if (installation === undefined || waited === "moving") {
        installation =
          initial?.projectId === projectId && waited === undefined
            ? initial.installation
            : await recovery.read(() => readProjectInstallation(projectId));
      }
    } catch (error) {
      if (run !== attempt) return;
      push({ kind: "projects", newProject: false });
      const base = { projectId, line: message("shell.opening.here") };
      setOpening(installation !== undefined
        ? failedOpening(base, installation, error)
        : { ...base, ...openingProblem(error), failed: message("shell.opening.editorFailed") });
      if (!pageShown() || !pageOpaque()) await fadePage(true);
      return;
    }
    // Home serves portable work even when this machine has no chosen engine.
    if (installation === undefined)
      return openHere(projectId, undefined, run, projectName, workflowId);
    let frontend = (await readFacts()).get(installation.root);
    if (
      frontend?.wire === null &&
      !frontend.available
    ) {
      const deadline = Date.now() + INSTALLATION_VERSION_WAIT_MS;
      while (
        alive &&
        run === attempt &&
        frontend?.wire === null &&
        !frontend.available &&
        Date.now() < deadline
      ) {
        await wait(INSTALLATION_VERSION_POLL_MS);
        if (!alive || run !== attempt) return;
        facts = undefined;
        frontend = (await readFacts()).get(installation.root);
      }
    }
    // Only arrival may use an unidentified own frontend. A later explicit open
    // reloads it because an override can change without a comparable build ID.
    const path = openPath(
      frontend,
      run === 1 && sameInstallation(loadedInstallation, installation),
      sharedDevelopment,
    );
    if (run !== attempt) return;
    if (path.kind === "own")
      return openElsewhere(
        projectId,
        installation,
        path.reason,
        run,
        workflowId,
        frontend?.build,
      );
    if (path.kind === "unavailable") {
      push({ kind: "projects", newProject: false });
      if (!pageShown() || !pageOpaque()) await fadePage(true);
      setOpening({
        projectId,
        line: message("shell.opening.here"),
        failed: message("shell.opening.unavailable"),
        requiresEditorUpdate: true,
      });
      return;
    }
    if (
      projectId === editorProject() &&
      openInstallation !== undefined &&
      sameInstallation(editorInstallation, openInstallation) &&
      sameInstallation(editorInstallation, installation)
    ) {
      try {
        await openInstallationEngine(installation, run);
      } catch (error) {
        if (run === attempt)
          setOpening(failedOpening({ projectId, line: message("shell.opening.here") }, installation, error));
        return;
      }
      await captureRunTarget(installation);
      if (run !== attempt) return;
      setOpening(undefined);
      push({ kind: "editor", projectId, ...(workflowId ? { workflowId } : {}) });
      delete editorHost.dataset["stage"];
      delete editorHost.dataset["stageScope"];
      void fadePage(false);
      if (covered()) void cover(false);
      return;
    }
    return openHere(projectId, installation, run, projectName, workflowId);
  };

  const showProjects = (next: Extract<ShellView, { kind: "projects" }>, pop = false): void => {
    const run = ++attempt;
    setOpening(undefined);
    if (sharedFrontend !== undefined && sharedFrontend.origin !== location.origin) {
      void Promise.resolve().then(() => navigationGuard?.(true)).then(() => cover(true)).then(() => navigationGuard?.(true)).then(() => {
        if (run === attempt)
          (props.navigate ?? ((url) => location.assign(url)))(urlForView(new URL(location.href), next, sharedFrontend).href);
      }).catch(error => {
        if (run === attempt) {
          void cover(false);
          setOpening({ projectId: editorProject() ?? activeProjectId(),
            line: message("shell.opening.here"), ...openingProblem(error), failed: message("shell.opening.editorFailed") });
        }
      });
      return;
    }
    if (pop) setView(next);
    else push(next);
    if (!pageShown() || !pageOpaque()) void fadePage(true);
    if (covered()) void cover(false);
  };

  const navigation: ShellNavigation = {
    registerNavigationGuard: guard => {
      navigationGuard = guard;
      return () => { if (navigationGuard === guard) navigationGuard = undefined; };
    },
    session,
    recovery,
    view,
    opening,
    selectedProjectId: () =>
      opening()?.projectId ??
      editorProject() ??
      (view().kind === "editor" ? activeProjectId() : undefined),
    editorProjectName: () =>
      editorProject() === undefined ? undefined : editorProjectName(),
    setEditorProjectName,
    projectDeleted: async (projectId, notify = false) => {
      const current = view();
      if (
        editorProject() === projectId ||
        opening()?.projectId === projectId ||
        (current.kind === "editor" && current.projectId === projectId)
      ) {
        navigation.showProjects();
        disposeEditor?.();
        disposeEditor = undefined;
        setEditorProject(undefined);
        setEditorProjectName(undefined);
        await mounting.catch(() => undefined);
      }
      await clearProjectBrowserState(projectId);
      if (notify)
        setNotification({
          message: message("projects.delete.elsewhere"),
          tone: "info",
        });
    },
    runTarget: { expectedEnvironmentId, editorChange, clear: () => {
      runTargetRevision += 1;
      setEditorChange(undefined);
      setUnresolvedProject(undefined);
      setExpectedEnvironmentId(undefined);
    } },
    openProject: (projectId, installation, projectName, workflowId) =>
      void open(projectId, installation, projectName, workflowId),
    returnToEditor: () => {
      const projectId = editorProject();
      if (projectId !== undefined) void open(projectId);
    },
    showProjects: (options) => {
      showProjects({
        kind: "projects",
        newProject: options?.newProject === true,
        ...(options?.place ? { place: options.place } : {}),
        ...(options?.installationRoot
          ? { installationRoot: options.installationRoot }
          : {}),
      });
    },
    cancelOpening: () => {
      attempt += 1;
      setOpening(undefined);
      void cover(false);
    },
  };

  const follow = (): void => {
    const next = viewFromUrl(new URL(location.href));
    if (next.kind === "editor") {
      const current = view();
      if (
        current.kind === "editor" &&
        current.projectId === next.projectId &&
        current.workflowId === next.workflowId &&
        !pageShown()
      )
        void resumeEditor();
      else void open(next.projectId, undefined, undefined, next.workflowId);
    } else {
      showProjects(next, true);
    }
  };

  const resumeEditor = async (): Promise<void> => {
    const current = view();
    if (
      current.kind !== "editor" ||
      pageShown() ||
      opening() ||
      document.visibilityState === "hidden"
    )
      return;
    const run = attempt;
    try {
      const installation = await readProjectInstallation(current.projectId, editorProjectUid);
      if (run !== attempt || view() !== current) return;
      // Another client can remember a different run target. Keep this editor's
      // drafts mounted; only an explicit open or run may start that target.
      if (sameInstallation(openInstallation, installation))
        editorInstallation = installation;
    } catch {
      // An unreachable Home is not a changed project. Keep its mounted editor and drafts.
    }
  };

  createEffect(
    on(
      recovery.revision,
      () => {
        void resumeEditor();
      },
      { defer: true },
    ),
  );

  // Setup may finish after a portable editor has mounted. Capture its target
  // without replacing that editor or losing its unsaved work.
  const stopRunTargetStatus = subscribeSupervisorStatus("", (snapshot) => {
    setReadySelection(snapshot.home?.state === "ready" ? snapshot.home : undefined);
  }, { passive: true });
  onCleanup(stopRunTargetStatus);
  createEffect(() => {
    const projectId = unresolvedProject();
    const selection = readySelection();
    const ready = selection?.open;
    setEditorChange(undefined);
    if (!projectId || projectId !== editorProject() || !editorProjectUid || !ready || opening() || expectedEnvironmentId()) return;
    const run = attempt;
    let active = true;
    onCleanup(() => { active = false; });
    const current = () => active && alive && run === attempt && unresolvedProject() === projectId &&
      expectedEnvironmentId() === undefined && readySelection() === selection;
    void readProjectInstallation(projectId, editorProjectUid).then(async (installation) => {
      if (!current() || !sameInstallation(installation, ready)) return;
      const frontend = (await recovery.read(readInstallationFrontends)).get(ready.root);
      if (!current()) return;
      const path = openPath(frontend, false, sharedDevelopment);
      if (path.kind !== "here") {
        setEditorChange({
          reason: path.kind === "unavailable"
            ? message("shell.opening.unavailable")
            : message("shell.run.editorChange"),
          ...(path.kind === "own" ? { reopen: () => {
            if (!current()) return;
            facts = undefined;
            const shown = view();
            const workflowId = shown.kind === "editor" ? shown.workflowId : undefined;
            void open(projectId, undefined, editorProjectName(), workflowId);
          } } : {}),
        });
        return;
      }
      if (await captureRunTarget(installation, current)) {
        openInstallation = installation;
        editorInstallation = installation;
        setUnresolvedProject(undefined);
      }
    }).catch(() => undefined);
  });

  onMount(() => {
    window.addEventListener("popstate", follow);
    // The page restored from the back-forward cache after leaving on the frame colour.
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      void cover(false);
      follow();
    };
    window.addEventListener("pageshow", restored);
    onCleanup(() => {
      attempt += 1;
      pageFade += 1;
      window.removeEventListener("popstate", follow);
      window.removeEventListener("pageshow", restored);
      disposeEditor?.();
    });
    const initial = view();
    if (initial.kind === "editor") void open(initial.projectId, undefined, undefined, initial.workflowId);
    else if (sharedFrontend !== undefined && sharedFrontend.origin !== location.origin)
      showProjects(initial, true);
    else props.onContentReady?.();
  });

  return (
    <div class="app-shell" data-testid="app-shell" data-view={view().kind}>
      <div
        class="app-shell-layer"
        ref={editorHost}
        data-testid="app-shell-editor"
      />
      <div class="app-shell-held" ref={heldHost} data-testid="app-shell-held" />
      <Show when={pageShown()}>
        <div
          class="app-shell-layer app-shell-page"
          classList={{ "app-shell-faded": !pageOpaque() }}
          data-testid="app-shell-page"
        >
          {props.page({ shell: navigation })}
        </div>
      </Show>
      <div
        class="app-shell-cover"
        ref={coverElement}
        classList={{ "app-shell-covered": covered() }}
        data-testid="app-shell-cover"
      />
      <ProductToast
        notification={notification()}
        onDismiss={() => setNotification(undefined)}
      />
    </div>
  );
}
