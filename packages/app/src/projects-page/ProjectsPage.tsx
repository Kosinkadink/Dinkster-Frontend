/**
 * The projects page under the always-on process: every project in the shared
 * library on the left, the selected one on the right with where it runs, its
 * workflows and its latest outputs. It reads the process with no engine
 * running. Opening a project goes through the shell, which writes the opening
 * line and the failure the page draws.
 */
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import AudioLines from "lucide-solid/icons/audio-lines";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Eye from "lucide-solid/icons/eye";
import EyeOff from "lucide-solid/icons/eye-off";
import File from "lucide-solid/icons/file";
import FolderOpen from "lucide-solid/icons/folder-open";
import ExternalLink from "lucide-solid/icons/external-link";
import LayoutTemplate from "lucide-solid/icons/layout-template";
import X from "lucide-solid/icons/x";
import ImageIcon from "lucide-solid/icons/image";
import LayoutGrid from "lucide-solid/icons/layout-grid";
import Server from "lucide-solid/icons/server";
import Workflow from "lucide-solid/icons/workflow";
import {
  activeLocale,
  asConnectionId,
  formatByteSize,
  loadDocument,
  type ReadonlySignal,
  type SchemaResolver,
  type WorkflowDocument,
} from "@dinkster/core";
import {
  createWidgetRegistry,
  registerCoreWidgets,
  widgetRegistrationDoors,
} from "@dinkster/widgets";
import {
  buildDinksterRegistry,
  DinksterConnection,
  requestFetch,
  requestFailure,
  uuidv4,
  type LibraryProject,
  type LibraryRecord,
  type LocalAssetCatalogEntry,
  type ProjectCreation,
  type ProjectDeletion,
  type ProjectRemoval,
  type ProjectNeeds,
} from "@dinkster/client";
import {
  ProductBrandMark,
  ProductButton,
  ProductToast,
  ProductErrorBanner,
  ProductField,
  ProductFieldError,
  ProductIcon,
  ProductMenu,
  createPageLoad,
  retainedPageRead,
  ProductPageAnswer,
  ProductPageLoad,
  ProductPanelMessage,
  ProductPath,
  ProductProjectFacts,
  ProductProjectHeader,
  ProductProjectListHeader,
  ProductProjectRows,
  ProductProjectSection,
  ProductProjectsView,
  ProductSegmented,
  ProductSelect,
  ProductTextInput,
  ProductTile,
  ProductTileGrid,
  ProductWindowToolbar,
  type ProductProjectEntry,
  ProductScrollbar,
} from "@dinkster/ui";
import { useAppMessage } from "../locale.js";
import { SetupForm, type SetupStatus } from "../SetupForm.js";
import { createFolderChooser } from "../ChooseFolder.js";
import { ProductFileInput } from "../ProductControls.js";
import { setupInProgress } from "../setup-job.js";
import { AccountControl, createAccountSession } from "../AccountControl.js";
import {
  ActivityBarButton,
  IconBar,
  ShellTooltip,
  windowBarPlatform,
} from "../ShellChrome.js";
import {
  attachDomTooltips,
  TooltipController,
  type DomTooltipTarget,
} from "../tooltips.js";
import { useSignal } from "../solid-adapter.js";
import { clearProjectBrowserState, DEFAULT_PROJECT_ID } from "../projects.js";
import { readProjectInstallation } from "../shell-route.js";
import "@dinkster/ui/styles.css";
import "./projects-page.css";
import { byProjectTime, formatWhen, projectTime } from "./project-facts.js";
import { WorkflowPicture } from "./workflow-picture.js";
import { EngineLogDialog } from "../EngineRunControl.js";
import { InstallationsView } from "./InstallationsPage.js";
import { RenameDialog } from "./RenameDialog.js";
import { DeleteProjectDialog } from "./DeleteProjectDialog.js";
import { failureMessage } from "../request-failure.js";
import {
  templateCollectionSource,
  type TemplateCollectionRef,
} from "../collections.js";
import { RemoteTemplateCatalog } from "../template-catalog.js";
import {
  CommandRegistry,
  KeybindingRegistry,
  SettingsRegistry,
  SETTINGS_STORAGE_KEY,
} from "../settings.js";
import { registerAppSettings } from "../app-settings.js";
import { ModalSurface } from "../ModalSurface.js";
import { SettingsDialog, type SettingsViewState } from "../SettingsDialog.js";
import {
  TemplatePicker,
  type ProjectTemplateCatalog,
  type ProjectTemplateChoice,
} from "./TemplatePicker.js";
import {
  isLibraryPauseErrorText,
  type HomeRecovery,
} from "../home-recovery.js";
import Pencil from "lucide-solid/icons/pencil";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import ScrollText from "lucide-solid/icons/scroll-text";

const fetchRequest = requestFetch((url, init) => fetch(url, init));

/** An installation a project can run on. */
export interface PageInstallation {
  readonly root: string;
  readonly engine: string;
  readonly name: string;
}

/** What the page reads; the process in the app, a stand-in in tests. */
export interface ProjectsSource {
  readonly readIdentity?: () => {
    readonly owner: object;
    readonly key: string;
  };
  readonly readRevision?: ReadonlySignal<number>;
  /** Every live project. */
  listProjects(): Promise<readonly LibraryProject[]>;
  /** Recoverable unsaved workflows in this browser for the current person. */
  unsavedWorkflows(
    projects: readonly string[],
  ): Promise<ReadonlyMap<string, number>>;
  registerProject(
    id: string,
    name: string,
    creation?: ProjectCreation,
  ): Promise<LibraryProject>;
  renameProject(project: LibraryProject, name: string): Promise<LibraryProject>;
  projectRemoval(project: LibraryProject): Promise<ProjectRemoval>;
  deleteProject(
    project: LibraryProject,
    folders?: Pick<ProjectRemoval, "folderRevision" | "projectFoldersRevision">,
  ): Promise<ProjectDeletion>;
  projectInstallation(project: string): Promise<string | null>;
  selectInstallation(
    project: LibraryProject,
    root: string,
  ): Promise<LibraryProject>;
  listWorkflows(project: string): Promise<readonly LibraryRecord[]>;
  needs(project: string): Promise<ProjectNeeds>;
  /** A saved workflow's document; undefined when its bytes cannot be read or loaded. */
  workflowDocument(digest: string): Promise<WorkflowDocument | undefined>;
  /** The node definitions the project last ran with; undefined when the process has none. */
  definitions(project: string): Promise<SchemaResolver | undefined>;
  listOutputs(
    project: string,
    limit: number,
  ): Promise<
    readonly (LocalAssetCatalogEntry & {
      readonly availability: "available" | "missing";
    })[]
  >;
  /** Stored bytes and output count; undefined while the process cannot tell. */
  usage(
    project: string,
  ): Promise<{ readonly outputs: number; readonly bytes: number } | undefined>;
  /** Every installation, the one that is open, if any, the state of its engine, and whether the process can open folders. */
  installations(): Promise<{
    readonly all: readonly PageInstallation[];
    readonly open?: PageInstallation;
    readonly engine?: EngineState;
    readonly openFolder?: boolean;
    readonly projectsFolder?: string;
    readonly settingUp?: boolean;
  }>;
  /** Opens the project's folder in this computer's file manager. */
  openFolder(project: string): Promise<void>;
  /** Absent unless the running engine explicitly enables templates. Never starts an engine. */
  templates?(): Promise<ProjectTemplateCatalog | undefined>;
}

/** The process's engine state, from /supervisor/status. */
export type EngineState = "stopped" | "starting" | "ready" | "failed";

/** The part of the shell's navigation the page uses. */
export interface ProjectsPageShell {
  readonly recovery?: HomeRecovery;
  readonly view: () =>
    | {
        readonly kind: "projects";
        readonly newProject: boolean;
        readonly installationRoot?: string;
      }
    | { readonly kind: "editor"; readonly projectId: string };
  readonly opening: () =>
    | {
        readonly projectId: string;
        readonly line: string;
        readonly reason?: string;
        readonly failed?: string;
        readonly showLog?: boolean;
      }
    | undefined;
  readonly selectedProjectId: () => string | undefined;
  readonly editorProjectName: () => string | undefined;
  readonly unsavedBoards?: (projectId: string) => number;
  readonly projectDeleted?: (projectId: string) => Promise<void>;
  openProject(
    projectId: string,
    installation?: PageInstallation,
    projectName?: string,
  ): void;
  showProjects(options?: {
    readonly newProject?: boolean;
    readonly installationRoot?: string;
  }): void;
  returnToEditor(): void;
  cancelOpening(): void;
}

const OUTPUT_LIMIT = 6;

/** Per-project page choices live under the project's own storage prefix, beside its editor settings. */
function pageKey(project: string, name: string): string {
  return project === DEFAULT_PROJECT_ID
    ? `dinkster.projectsPage.${name}`
    : `dinkster.p.${project}.projectsPage.${name}`;
}

function readFlag(key: string): boolean {
  try {
    return globalThis.localStorage?.getItem(key) === "true";
  } catch {
    return false;
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    if (value) globalThis.localStorage?.setItem(key, "true");
    else globalThis.localStorage?.removeItem(key);
  } catch {
    // Storage that refuses writes keeps the choice for this page only.
  }
}

function folderName(root: string): string {
  return (
    root
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .pop() || root
  );
}

const processConnections = new WeakMap<typeof fetch, DinksterConnection>();
function processConnection(): DinksterConnection {
  let connection = processConnections.get(fetch);
  if (!connection) {
    connection = new DinksterConnection({
      id: asConnectionId("projects-page"),
      baseUrl: "",
      clientId: "projects-page",
    });
    processConnections.set(fetch, connection);
  }
  return connection;
}

/** The page's reads from the always-on process serving this page. */
export function processSource(
  connection: DinksterConnection = processConnection(),
): ProjectsSource {
  return {
    readIdentity: () => ({
      owner: connection,
      key: String(connection.principalGeneration.get()),
    }),
    readRevision: connection.principalGeneration,
    async unsavedWorkflows(projects) {
      const person = (await connection.fetchPrincipals()).find(
        (principal) => principal.self,
      );
      if (!person) return new Map();
      const { projectUnsavedWorkflowCount } = await import("../app-state.js");
      return new Map(
        projects.map((id) => [
          id,
          projectUnsavedWorkflowCount(id, person.principalId),
        ]),
      );
    },
    async templates() {
      const runtime = await connection.fetchRuntimeSettings();
      if (runtime.features?.templates?.enabled !== true) return undefined;
      const registry = await connection.fetchSchemas();
      const settings = new SettingsRegistry();
      settings.register({
        id: "templates.registryUrl",
        name: "Template registry URL",
        type: "string",
        defaultValue: "",
      });
      const registryUrl = settings.get<string>("templates.registryUrl");
      const remote = new RemoteTemplateCatalog(registryUrl);
      const backend = {
        id: connection.id,
        label: "This computer",
        connection,
        registry: { get: () => registry },
      };
      const page = await templateCollectionSource(
        () => backend,
        () => registryUrl,
      ).page({ query: "", limit: Number.MAX_SAFE_INTEGER });
      return {
        entries: page.items,
        resolve: registry.resolve,
        document(entry) {
          const ref = entry.ref as TemplateCollectionRef;
          return ref.kind === "remote"
            ? remote.fetchBody(ref.template)
            : connection.fetchTemplateBody(ref.pack, ref.id);
        },
      };
    },
    async listProjects() {
      const projects: LibraryProject[] = [];
      let cursor: string | undefined;
      do {
        const page = await connection.listProjects(cursor);
        projects.push(...page.items);
        cursor = page.cursor ?? undefined;
      } while (cursor !== undefined);
      return projects;
    },
    registerProject: (id, name, creation) =>
      connection.registerProject(id, name, creation),
    renameProject: (project, name) =>
      connection.renameProject(project.id, name, project.revision),
    projectRemoval: (project) => connection.projectRemoval(project.id),
    deleteProject: (project, folders) =>
      connection.deleteProject(project.id, project.revision, folders),
    async projectInstallation(project) {
      return (await readProjectInstallation(project))?.root ?? null;
    },
    async selectInstallation(project, root) {
      const response = await fetchRequest(
        `/supervisor/projects/${encodeURIComponent(project.id)}/installation`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ root, revision: project.revision }),
        },
      );
      if (!response.ok) throw await requestFailure(response);
      return connection.getProject(project.id);
    },
    needs: (project) => connection.projectNeeds(project),
    async listWorkflows(project) {
      const records: LibraryRecord[] = [];
      let cursor: string | undefined;
      do {
        const page = await connection.listLibrary({
          scope: "local",
          mediaType: "application/x-dinkster-workflow+json",
          project,
          limit: 200,
          ...(cursor !== undefined ? { cursor } : {}),
        });
        records.push(...page.records);
        cursor = page.cursor;
      } while (cursor !== undefined);
      return records;
    },
    async workflowDocument(digest) {
      const response = await fetchRequest(
        `/api/assets/${encodeURIComponent(digest)}`,
      );
      return response.ok
        ? loadDocument(await response.json()).document
        : undefined;
    },
    async definitions(project) {
      const response = await fetchRequest(
        `/api/nodes/provisional?${new URLSearchParams({ project })}`,
        { cache: "no-store" },
      );
      if (!response.ok) return undefined;
      return buildDinksterRegistry(
        asConnectionId("projects-page"),
        await response.json(),
      ).resolve;
    },
    async listOutputs(project, limit) {
      const { assets } = await connection.listProjectOutputs(project, {
        limit,
      });
      const statuses = await connection.checkAssetAvailability(
        assets.map(({ asset }) => asset.digest),
        { scope: "local" },
      );
      const availability = new Map(
        statuses.map(({ digest, status }) => [digest, status]),
      );
      return assets.map((entry) => ({
        ...entry,
        availability: availability.get(entry.asset.digest)!,
      }));
    },
    async usage(project) {
      const response = await fetchRequest(
        `/api/projects/${encodeURIComponent(project)}/usage`,
        { cache: "no-store" },
      );
      if (!response.ok) return undefined;
      const body = (await response.json()) as {
        outputs?: unknown;
        bytes?: unknown;
      };
      return typeof body.outputs === "number" && typeof body.bytes === "number"
        ? { outputs: body.outputs, bytes: body.bytes }
        : undefined;
    },
    async installations() {
      const [status, rows] = (await Promise.all([
        fetchRequest("/supervisor/status", { cache: "no-store" })
          .then((response) => (response.ok ? response.json() : {}))
          .catch(() => ({})),
        // A list the process cannot give fails the read, so the page never takes it for "no installations".
        fetchRequest("/supervisor/installations", { cache: "no-store" }).then(
          async (response) => {
            if (!response.ok) throw await requestFailure(response);
            return response.json();
          },
        ),
      ])) as [
        {
          state?: EngineState;
          open?: {
            root: string;
            engine: string;
            name?: string;
            installationId?: string;
          };
          openFolder?: boolean;
          projectsFolder?: string;
        },
        {
          installations?: readonly {
            root: string;
            name?: string;
            installationId?: string;
          }[];
        },
      ];
      const named = (
        root: string,
        engine = "main",
        name?: string,
      ): PageInstallation => ({
        root,
        engine,
        name: name?.trim() || folderName(root),
      });
      const opened = status.open;
      const current =
        opened &&
        rows.installations?.find(
          (row) =>
            row.root === opened.root ||
            (opened.installationId &&
              row.installationId === opened.installationId),
        );
      const all = (rows.installations ?? []).map((row) =>
        named(row.root, "main", row.name),
      );
      const open = opened
        ? named(
            current?.root ?? opened.root,
            opened.engine,
            current?.name ?? opened.name,
          )
        : undefined;
      if (open && !all.some((row) => row.root === open.root)) all.unshift(open);
      return {
        all,
        ...(open ? { open } : {}),
        ...(status.state ? { engine: status.state } : {}),
        openFolder: status.openFolder === true,
        ...(typeof status.projectsFolder === "string" &&
        status.projectsFolder !== ""
          ? { projectsFolder: status.projectsFolder }
          : {}),
        settingUp: !open && all.length > 0 && (await setupInProgress()),
      };
    },
    async openFolder(project) {
      const response = await fetchRequest(
        `/supervisor/projects/${encodeURIComponent(project)}/folder`,
        { method: "POST" },
      );
      if (!response.ok) throw await requestFailure(response);
    },
  };
}

type Place = "projects" | "installations";

const PLACES = [
  ["projects", LayoutGrid],
  ["installations", Server],
] as const;

/**
 * The page with the editor's frame around it: the same top bar, left icon
 * bar and status bar, in the same places, so the frame does not move when the
 * shell fades between the page and an editor.
 */
export function ProjectsPage(props: { readonly shell: ProjectsPageShell }) {
  const message = useAppMessage();
  const connection = processConnection();
  const source = processSource(connection);
  const account = createAccountSession(() => connection, "");
  const settings = new SettingsRegistry();
  registerAppSettings(settings);
  const commands = new CommandRegistry();
  const keybindings = new KeybindingRegistry(settings, commands);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [settingsRequest, setSettingsRequest] = createSignal<{
    readonly category: string;
    readonly id: string;
  }>();
  let settingsView: SettingsViewState | undefined;
  const openSettings = (request?: {
    readonly category: string;
    readonly id: string;
  }): void => {
    settings.refreshFromStorage(null);
    setSettingsRequest(request);
    setSettingsOpen(true);
  };
  const closeSettings = (): void => {
    setSettingsOpen(false);
    // The retained editor and boot preferences share this window's storage.
    window.dispatchEvent(
      new StorageEvent("storage", { key: SETTINGS_STORAGE_KEY }),
    );
  };
  commands.register({
    id: "settings.open",
    get label() {
      return message("command.settings.open");
    },
    run: () => openSettings(),
  });
  keybindings.register({
    command: "settings.open",
    combo: "Ctrl+,",
    allowInInput: true,
  });
  const [place, setPlace] = createSignal<Place>("projects");
  const installationRoot = () => {
    const view = props.shell.view();
    return view.kind === "projects" ? view.installationRoot : undefined;
  };
  createEffect(() => {
    if (installationRoot()) setPlace("installations");
  });
  const [count, setCount] = createSignal<number>();
  const [setupStatus, setSetupStatus] = createSignal<SetupStatus>();
  const [engine, setEngine] = createSignal<{
    state?: EngineState;
    open?: PageInstallation;
    notSetUp: boolean;
  }>({ notSetUp: false });
  const [settingsPacks, setSettingsPacks] = createSignal<
    readonly { readonly id: string; readonly displayName: string }[]
  >([]);
  createEffect(() => {
    setSettingsPacks([]);
    if (!settingsOpen() || engine().state !== "ready") return;
    let current = true;
    onCleanup(() => {
      current = false;
    });
    void connection
      .fetchSchemas()
      .then((registry) => {
        if (current)
          setSettingsPacks(
            [...(registry.packs ?? [])]
              .filter(([, pack]) => pack.settings === true)
              .map(([id, pack]) => ({ id, displayName: pack.displayName })),
          );
      })
      .catch(() => undefined);
  });
  const openingLine = () => {
    const opening = props.shell.opening();
    return opening?.failed === undefined ? opening?.line : undefined;
  };
  // The editor's tooltips, so the frame's controls explain themselves here too.
  const tooltips = new TooltipController();
  tooltips.register({
    id: "core.dom",
    resolve: (target) => {
      const dom = target as Partial<DomTooltipTarget>;
      return dom.kind === "dom" && dom.label
        ? { lines: [dom.label] }
        : undefined;
    },
  });
  const [tooltip, setTooltip] = createSignal(tooltips.visible);
  let frame!: HTMLDivElement;
  const barPlatform = windowBarPlatform(() => frame);
  const logoInLeftBar = () => barPlatform() === "darwin";
  onMount(() => {
    const detach = attachDomTooltips(frame, tooltips);
    const unsubscribe = tooltips.subscribe(() => setTooltip(tooltips.visible));
    let locale = settings.get<string>("dinkster.locale");
    const publishAppearance = settings.changed.subscribe(() => {
      const nextLocale = settings.get<string>("dinkster.locale");
      if (nextLocale === locale) return;
      locale = nextLocale;
      // Boot owns the desktop's automatic language.
      window.dispatchEvent(
        new StorageEvent("storage", { key: SETTINGS_STORAGE_KEY }),
      );
    });
    const receiveStorage = (event: StorageEvent) =>
      settings.refreshFromStorage(event.key);
    const shortcut = (event: KeyboardEvent): void => {
      if (
        props.shell.view().kind !== "projects" ||
        event.defaultPrevented ||
        settingsOpen()
      )
        return;
      if (keybindings.match(event) === "settings.open") {
        event.preventDefault();
        openSettings();
      }
    };
    window.addEventListener("storage", receiveStorage);
    window.addEventListener("keydown", shortcut);
    onCleanup(() => {
      detach();
      unsubscribe();
      publishAppearance();
      window.removeEventListener("storage", receiveStorage);
      window.removeEventListener("keydown", shortcut);
    });
  });
  const logo = () => (
    <ProductMenu
      label={message("projects.logoMenu")}
      icon={() => <ProductBrandMark />}
      iconOnly
      windowAction
      items={[
        {
          label: message("projects.new.title"),
          onSelect: () => props.shell.showProjects({ newProject: true }),
        },
      ]}
    />
  );
  return (
    <div class="shell" data-testid="projects-page" ref={frame}>
      <h1 class="visually-hidden">{message("shell.applicationTitle")}</h1>
      <ProductWindowToolbar
        title={message("shell.applicationControls")}
        platform="linux"
        brand={
          <>
            <Show when={!logoInLeftBar()}>{logo()}</Show>
            <Show when={props.shell.editorProjectName()}>
              {(name) => (
                <ProductButton
                  data-tooltip-label={message("projects.action.returnToEditor")}
                  onClick={() => props.shell.returnToEditor()}
                >
                  <ProductIcon icon={ArrowLeft} />
                  {name()}
                </ProductButton>
              )}
            </Show>
          </>
        }
        search={<></>}
        actions={<></>}
      />
      <div class="body">
        <IconBar
          hidden={false}
          logo={logoInLeftBar() ? logo : undefined}
          account={<AccountControl session={account} rail />}
          onSettings={() => openSettings()}
        >
          <For each={PLACES}>
            {([id, icon]) => (
              <ActivityBarButton
                icon={icon}
                label={message(`projects.place.${id}`)}
                accessibleName={message(`projects.place.${id}`)}
                tooltip={message(`projects.place.${id}`)}
                pressed={place() === id}
                testId={`projects-place-${id}`}
                onActivate={() => setPlace(id)}
              />
            )}
          </For>
        </IconBar>
        <div class="projects-page-body dinkster-root">
          <Show when={props.shell.recovery?.libraryError()}>
            {(problem) => (
              <div
                class="projects-library-error-banner"
                data-testid="projects-library-error-banner"
              >
                <ProductErrorBanner
                  onDismiss={() => props.shell.recovery?.dismissLibraryError()}
                >
                  {problem()}
                </ProductErrorBanner>
              </div>
            )}
          </Show>
          <Show
            when={
              props.shell.recovery?.state() === "failed" &&
              !props.shell.recovery.bannerDismissed()
            }
          >
            <ProductErrorBanner
              onDismiss={() => props.shell.recovery?.dismissBanner()}
              action={
                <ProductButton
                  density="panel"
                  icon={
                    props.shell.recovery?.retrying() ? undefined : RotateCcw
                  }
                  pending={props.shell.recovery?.retrying() === true}
                  onClick={() => {
                    void props.shell.recovery?.retry();
                  }}
                >
                  {message("common.tryAgain")}
                </ProductButton>
              }
            >
              {message("shell.status.notAnsweringSentence")}
            </ProductErrorBanner>
          </Show>
          <Switch>
            <Match when={place() === "projects"}>
              <ProjectsView
                shell={props.shell}
                source={source}
                onCount={setCount}
                onEngine={setEngine}
                onSetupStatusChange={setSetupStatus}
              />
            </Match>
            <Match when={place() === "installations"}>
              <InstallationsView
                source={source}
                installationRoot={installationRoot()}
                onEngine={setEngine}
                onSetupStatusChange={setSetupStatus}
              />
            </Match>
          </Switch>
        </div>
      </div>
      <footer
        class="statusbar statusbar-state"
        aria-label={message("shell.applicationStatus")}
      >
        <div class="status-items">
          <span
            class="status-item status-connection projects-page-status"
            data-recovery={
              props.shell.recovery?.state() !== "ready"
                ? props.shell.recovery?.state()
                : undefined
            }
            data-state={
              props.shell.recovery && props.shell.recovery.state() !== "ready"
                ? props.shell.recovery.state()
                : props.shell.recovery?.libraryPause() !== undefined
                  ? "starting"
                  : engineDot(engine().state)
            }
          >
            <span class="status-connection-dot" aria-hidden="true" />
            <span class="status-connection-name">
              {message("projects.status.local")}
            </span>
            <Show
              when={
                (!props.shell.recovery ||
                  props.shell.recovery.state() === "ready") &&
                props.shell.recovery?.libraryPause() === undefined &&
                !openingLine() &&
                setupStatus()
              }
            >
              {(status) => (
                <span>
                  {message(
                    status() === "setting-up"
                      ? "shell.status.settingUp"
                      : "shell.status.notSetUp",
                  )}
                </span>
              )}
            </Show>
          </span>
          <Show
            when={
              props.shell.recovery && props.shell.recovery.state() !== "ready"
            }
          >
            <span class="status-item" role="status">
              {message(
                props.shell.recovery?.state() === "failed"
                  ? "shell.opening.notAnswering"
                  : "shell.status.restarting",
              )}
            </span>
          </Show>
          <Show
            when={
              (!props.shell.recovery ||
                props.shell.recovery.state() === "ready") &&
              props.shell.recovery?.libraryPause()
            }
          >
            {(pause) => (
              <span
                class="status-item"
                role="status"
                data-testid="library-pause-status"
              >
                {message(
                  pause() === "moving"
                    ? "shell.library.movingWait"
                    : "shell.library.updatingWait",
                )}
              </span>
            )}
          </Show>
          <Show
            when={
              (!props.shell.recovery ||
                props.shell.recovery.state() === "ready") &&
              props.shell.recovery?.libraryPause() === undefined &&
              (openingLine() || (!setupStatus() && engine().state))
            }
          >
            <span class="status-item" data-testid="projects-engine-status">
              {openingLine() ??
                (engine().notSetUp
                  ? message("shell.status.notSetUp")
                  : engine().state === "ready" && engine().open
                    ? message("projects.status.ready", {
                        installation: engine().open!.name,
                      })
                    : message(ENGINE_WORDS[engine().state ?? "stopped"]))}
            </span>
          </Show>
          <Show when={count() !== undefined}>
            <span class="status-item projects-page-count">
              {message("projects.status.count", { count: count()! })}
            </span>
          </Show>
        </div>
      </footer>
      <Show when={settingsOpen()}>
        <ModalSurface
          title={message("shell.panel.settings.title")}
          modalId="settings"
          onRequestClose={closeSettings}
        >
          <SettingsDialog
            autofocusSearch
            onClose={closeSettings}
            settings={settings}
            commands={commands}
            keybindings={keybindings}
            initialView={settingsView}
            onViewChange={(view) => {
              settingsView = view;
            }}
            request={settingsRequest()}
            onRequestConsumed={() => setSettingsRequest(undefined)}
            storageConnection={
              engine().state === "ready" ? connection : undefined
            }
            backends={
              engine().state === "ready"
                ? [
                    {
                      protocol: "dinkster",
                      label:
                        engine().open?.name ?? message("projects.status.local"),
                      connection,
                    },
                  ]
                : []
            }
            packSettings={
              engine().state === "ready" && settingsPacks().length > 0
                ? { client: connection, packs: settingsPacks }
                : undefined
            }
          />
        </ModalSurface>
      </Show>
      <Show when={tooltip()}>{(tip) => <ShellTooltip tip={tip()} />}</Show>
    </div>
  );
}

export function ProjectsView(props: {
  readonly shell: ProjectsPageShell;
  readonly source: ProjectsSource;
  /** Told how many projects the list holds once it has read them. */
  readonly onCount?: (count: number) => void;
  /** Told the engine's state and the open installation once the page has read them. */
  readonly onEngine?: (engine: {
    state?: EngineState;
    open?: PageInstallation;
    notSetUp: boolean;
  }) => void;
  readonly onSetupStatusChange?: (status: SetupStatus | undefined) => void;
}) {
  const message = useAppMessage();
  const locale = useSignal(activeLocale);
  const source = createMemo(() => props.source);
  const read = <T,>(work: () => Promise<T>): Promise<T> =>
    props.shell.recovery?.read(work) ?? work();
  // A read that fails resolves to null, so one missing route leaves the rest of the page working.
  let retainedProjects: readonly LibraryProject[] | null = null;
  let retainedInstallations: Awaited<
    ReturnType<ProjectsSource["installations"]>
  > | null = null;
  const readPage = async () => {
    let complete = true;
    const [projects, installations] = await Promise.all([
      read(() => props.source.listProjects()).then(
        (items) => {
          const sorted = byProjectTime(items);
          retainedProjects = sorted;
          return sorted;
        },
        () => {
          complete = false;
          return retainedProjects ? [...retainedProjects] : null;
        },
      ),
      read(() => props.source.installations()).then(
        (found) => {
          retainedInstallations = found;
          return found;
        },
        () => {
          complete = false;
          return retainedInstallations;
        },
      ),
    ]);
    const unsaved =
      installations?.engine === "ready"
        ? await props.source
            .unsavedWorkflows(projects?.map((project) => project.id) ?? [])
            .catch(() => {
              complete = false;
              return new Map<string, number>();
            })
        : new Map<string, number>();
    return {
      projects,
      installations,
      unsaved,
      complete: complete && projects !== null && installations !== null,
    };
  };
  const page = createPageLoad<Awaited<ReturnType<typeof readPage>>>();
  const readIdentity = createMemo(() => {
    const revision = source().readRevision;
    return revision ? useSignal(revision) : () => 0;
  });
  const pageRead = createMemo(() => {
    readIdentity()();
    const identity = source().readIdentity?.() ?? { owner: source(), key: "" };
    return retainedPageRead(
      identity.owner,
      JSON.stringify(["projects-page", identity.key]),
      () => readPage(),
      (answer) => answer.complete,
    );
  });
  const rereadPage = () => page.load(pageRead());
  const projects = () => page.value()?.projects;
  const installations = () => page.value()?.installations;
  let projectUpdate = Promise.resolve();
  const setProjects = (
    update: (
      list: LibraryProject[] | null,
    ) => LibraryProject[] | null | undefined,
  ) => {
    projectUpdate = projectUpdate.then(() => {
      const current = page.value();
      const identity = pageRead().retained;
      return (
        current &&
        page.load(
          retainedPageRead(
            identity.owner,
            identity.key,
            async () => ({
              ...current,
              projects: update(current.projects) ?? null,
            }),
            (answer) => answer.complete,
          ),
        )
      );
    });
    return projectUpdate;
  };
  const painted = () => page.value() !== undefined;
  const projectHeading = createUniqueId();
  const folderChooser = createFolderChooser();
  createEffect(() => {
    pageRead();
    void rereadPage();
  });
  createEffect(
    on(
      () => props.shell.recovery?.revision(),
      () => {
        void rereadPage();
      },
      { defer: true },
    ),
  );
  const firstRun = () =>
    installations()?.all.length === 0 || installations()?.settingUp === true;
  onMount(() => {
    const reread = () => {
      void rereadPage();
    };
    const storage = (event: StorageEvent) => {
      if (
        event.key === null ||
        /\.openTabs(?:Candidate\.|DocumentCandidate\.|$)/u.test(event.key)
      )
        reread();
    };
    globalThis.addEventListener("focus", reread);
    globalThis.addEventListener("storage", storage);
    onCleanup(() => {
      globalThis.removeEventListener("focus", reread);
      globalThis.removeEventListener("storage", storage);
    });
  });
  createEffect(
    on(
      () => props.shell.view().kind,
      (kind, previous) => {
        if (kind === "projects" && previous === "editor") void rereadPage();
      },
    ),
  );
  const live = () => projects()?.filter((project) => !project.deleted);
  const setupOnly = () => firstRun() && !live()?.length;
  createEffect(() => {
    const list = live();
    if (painted() && list && !setupOnly()) props.onCount?.(list.length);
  });
  createEffect(() => {
    const found = installations();
    if (painted() && found)
      props.onEngine?.({
        ...(found.engine ? { state: found.engine } : {}),
        ...(found.open ? { open: found.open } : {}),
        notSetUp: found.all.length === 0,
      });
  });
  const [chosen, setChosen] = createSignal<string>();
  const [narrowDetail, setNarrowDetail] = createSignal(
    !!props.shell.selectedProjectId(),
  );
  const [bannerShown, setBannerShown] = createSignal(true);
  const [folderFailed, setFolderFailed] = createSignal<string>();
  const [installationChanging, setInstallationChanging] = createSignal(false);
  const [installationError, setInstallationError] = createSignal<string>();
  const [hiddenChange, setHiddenChange] = createSignal(0);
  const [notification, setNotification] = createSignal<{
    readonly message: string;
    readonly tone?: "success" | "error";
  }>();

  const selected = createMemo(
    () =>
      live()?.find(
        (project) =>
          project.id === (chosen() ?? props.shell.selectedProjectId()),
      ) ?? live()?.[0],
  );
  const selectedId = () => selected()?.id;
  const readDetail = async (project: LibraryProject) => {
    let complete = true;
    const optional = <T,>(work: () => Promise<T>, fallback: T): Promise<T> =>
      read(work).catch(() => {
        complete = false;
        return fallback;
      });
    const [workflows, outputs, usage, definitions, needs, installation] =
      await Promise.all([
        optional<readonly LibraryRecord[] | null>(
          () => props.source.listWorkflows(project.id),
          null,
        ),
        optional<Awaited<ReturnType<ProjectsSource["listOutputs"]>> | null>(
          () => props.source.listOutputs(project.id, OUTPUT_LIMIT),
          null,
        ),
        optional(() => props.source.usage(project.id), undefined),
        optional(() => props.source.definitions(project.id), undefined),
        read(() => props.source.needs(project.id)).catch(() => {
          throw new Error(message("projects.detail.failed"));
        }),
        read(() => props.source.projectInstallation(project.id)),
      ]);
    const documents = new Map(
      await Promise.all(
        (workflows ?? []).map(
          async (workflow) =>
            [
              workflow.digest,
              await optional(
                () => props.source.workflowDocument(workflow.digest),
                undefined,
              ),
            ] as const,
        ),
      ),
    );
    return {
      project,
      workflows,
      outputs,
      usage,
      definitions,
      documents,
      needs,
      installation,
      complete,
    };
  };
  const detailRead = (project: LibraryProject) => {
    const identity = source().readIdentity?.() ?? { owner: source(), key: "" };
    return retainedPageRead(
      identity.owner,
      JSON.stringify(["project-detail", identity.key, project.id]),
      () => readDetail(project),
      (answer) => answer.complete,
    );
  };
  const projectDetail =
    createPageLoad<Awaited<ReturnType<typeof readDetail>>>();
  const [detailArrival, setDetailArrival] = createSignal<"fade" | "none">(
    "fade",
  );
  createEffect(
    on(selected, (project) => {
      if (!project) return;
      setDetailArrival(
        projectDetail.value() && !projectDetail.loading() ? "none" : "fade",
      );
      void projectDetail.load(detailRead(project));
    }),
  );
  createEffect(() => {
    if (projectDetail.loading()) setDetailArrival("fade");
  });
  const displayed = createMemo(
    () =>
      live()?.find(
        (project) => project.id === projectDetail.value()?.project.id,
      ) ?? selected(),
  );

  const when = (at: number) => {
    locale();
    return formatWhen(at, locale().tag);
  };
  const opening = () => props.shell.opening();
  const newProject = () => {
    const view = props.shell.view();
    return view.kind === "projects" && view.newProject;
  };

  const runsOn = (project: string): PageInstallation | undefined => {
    const data = projectDetail.value();
    if (data?.project.id !== project) return undefined;
    return installations()?.all.find((row) => row.root === data.installation);
  };

  const projectSubtitle = (project: LibraryProject) => {
    const time = projectTime(project);
    const opened =
      time === null
        ? message("projects.time.neverOpened")
        : message("projects.time.opened", { when: when(time) });
    const count = page.value()?.unsaved.get(project.id) ?? 0;
    if (count === 0) return opened;
    const unsaved = message(
      count === 1 ? "projects.unsaved.one" : "projects.unsaved.many",
      { count },
    );
    return time === null ? unsaved : `${opened} - ${unsaved}`;
  };

  const [entries, setEntries] = createStore<ProductProjectEntry[]>([]);
  createEffect(() => {
    const list = live();
    if (!list) return;
    const now = opening();
    setEntries(
      reconcile(
        list.map((project) => {
          const entry: ProductProjectEntry = {
            id: project.id,
            name: project.name,
            detail: projectSubtitle(project),
          };
          const activeOpening = now;
          if (activeOpening?.projectId === project.id) {
            const pause = props.shell.recovery?.libraryPause();
            entry.state =
              activeOpening.failed !== undefined ? "failed" : "opening";
            entry.detail =
              activeOpening.failed !== undefined
                ? activeOpening.failed
                : pause !== undefined
                  ? message(
                      pause === "moving"
                        ? "shell.library.movingWait"
                        : "shell.library.updatingWait",
                    )
                  : activeOpening.line;
            entry.reason = activeOpening.reason;
          }
          return entry;
        }),
      ),
    );
  });

  const [dialog, setDialog] = createSignal<"rename" | "delete">();
  const [logProject, setLogProject] = createSignal<string>();
  const closeDialog = () => {
    setDialog(undefined);
  };
  createEffect(on(selectedId, closeDialog, { defer: true }));
  const replace = (changed: LibraryProject) =>
    setProjects(
      (list) =>
        list &&
        byProjectTime(
          list.map((entry) => (entry.id === changed.id ? changed : entry)),
        ),
    );
  const selectInstallation = async (project: LibraryProject, root: string) => {
    if (installationChanging()) return;
    setInstallationChanging(true);
    setInstallationError(undefined);
    try {
      await replace(await props.source.selectInstallation(project, root));
    } catch (error) {
      setInstallationError(failureMessage(error));
      await rereadPage();
    } finally {
      setInstallationChanging(false);
    }
  };
  // After Delete the next project down is selected, or the one above when it was the last.
  const removed = async (project: LibraryProject, result: ProjectDeletion) => {
    const list = live() ?? [];
    const index = list.findIndex((entry) => entry.id === project.id);
    if (props.shell.projectDeleted)
      await props.shell.projectDeleted(project.id);
    else clearProjectBrowserState(project.id);
    await setProjects((current) =>
      current?.filter((entry) => entry.id !== project.id),
    );
    setChosen((list[index + 1] ?? list[index - 1])?.id);
    closeDialog();
    const remaining = result.folders?.filter((folder) => !folder.removed);
    setNotification({
      message: remaining?.length
        ? message("projects.delete.remaining", {
            project: project.name,
            count: remaining.reduce(
              (total, folder) => total + folder.remainingFiles,
              0,
            ),
          })
        : message("projects.delete.done", { project: project.name }),
      ...(remaining?.length ? { tone: "error" as const } : {}),
    });
  };

  const open = (project: LibraryProject) => {
    if (!runsOn(project.id)) return;
    setBannerShown(true);
    props.shell.openProject(project.id, runsOn(project.id), project.name);
  };

  const outputsHidden = (project: string) => {
    hiddenChange();
    return readFlag(pageKey(project, "outputsHidden"));
  };
  const toggleOutputs = (project: string) => {
    writeFlag(pageKey(project, "outputsHidden"), !outputsHidden(project));
    setHiddenChange((n) => n + 1);
  };

  const detail = (project: () => LibraryProject) => {
    const data = () =>
      projectDetail.value()?.project.id === project().id
        ? projectDetail.value()
        : undefined;
    const workflows = () => data()?.workflows;
    const outputs = () => data()?.outputs;
    const usage = () => data()?.usage;
    const definitions = () => data()?.definitions;
    const packs = createMemo(() => {
      const needs = data()?.needs;
      if (!needs) return undefined;
      const required = new Set(needs.packs.map(({ pack }) => pack));
      const added = new Set(needs.extra.filter((pack) => !required.has(pack)));
      const unchecked = needs.unknown.length;
      const count = required.size;
      const value =
        unchecked > 0
          ? count > 0
            ? message("projects.packs.atLeast", { count })
            : message("projects.packs.unknown")
          : count > 0
            ? message("projects.packs.needed", { count })
            : message("projects.packs.none");
      return {
        value:
          unchecked > 0 && count === 0 && added.size > 0
            ? message("projects.packs.addedOnly", { count: added.size })
            : value +
              (added.size > 0
                ? message("projects.packs.added", { count: added.size })
                : ""),
        unchecked:
          unchecked > 0
            ? message("projects.packs.uncheckedYet", { count: unchecked })
            : "",
        names: [...required, ...added].sort().join("\n"),
      };
    });
    const packFact = {
      get label() {
        return message("projects.facts.packs");
      },
      value: (
        <ProductPageAnswer page={projectDetail}>
          <span data-tooltip-label={packs()?.names || undefined}>
            {data()
              ? (packs()?.value ?? message("projects.packs.unknown"))
              : ""}
            <Show when={packs()?.unchecked}>
              <span class="dinkster-project-fact-detail">
                {". "}
                {packs()!.unchecked}
              </span>
            </Show>
          </span>
        </ProductPageAnswer>
      ),
    };
    const here = () =>
      opening()?.projectId === project().id ? opening() : undefined;
    const installation = () => runsOn(project().id);
    const unavailable = () =>
      message(
        installations() === null
          ? "projects.facts.unknownInstallation"
          : "projects.open.noInstallation",
      );
    const locationFacts = createMemo(() => [
      ...(project().filesFolder || project().folder
        ? [
            {
              label: message("projects.facts.filesFolder"),
              value: (
                <ProductPageAnswer page={page}>
                  <ProductPath
                    value={(project().filesFolder ?? project().folder)!}
                  />
                </ProductPageAnswer>
              ),
              action: (
                <Show when={installations()?.openFolder}>
                  <ProductButton
                    density="panel"
                    icon={ExternalLink}
                    onClick={() => {
                      setFolderFailed(undefined);
                      props.source
                        .openFolder(project().id)
                        .catch(() => setFolderFailed(project().id));
                    }}
                  >
                    {message("projects.facts.showInFolder")}
                  </ProductButton>
                </Show>
              ),
            },
          ]
        : []),
      {
        label: message("projects.facts.runsOn"),
        value: (
          <ProductPageAnswer page={page}>
            {installation()?.name ??
              message(
                installations() === null
                  ? "projects.facts.unknownInstallation"
                  : "projects.facts.noInstallation",
              )}
            <Show when={installation()}>
              <span class="dinkster-project-fact-detail">
                {" - "}
                {message("projects.facts.thisComputer")}
              </span>
            </Show>
          </ProductPageAnswer>
        ),
        action: (
          <Show when={(installations()?.all.length ?? 0) > 1}>
            <ProductMenu
              label={message("projects.facts.change")}
              disabled={installationChanging()}
              items={(installations()?.all ?? []).map((row) => ({
                label: row.name,
                onSelect: () => {
                  void selectInstallation(project(), row.root);
                },
              }))}
            />
          </Show>
        ),
      },
    ]);
    return (
      <>
        <ProductPageLoad
          page={projectDetail}
          read={detailRead(project())}
          loadingLabel={message("projects.detail.loading")}
          arrival={detailArrival()}
          inert={project().id !== selectedId()}
          known={
            <>
              <Show
                when={data()}
                fallback={<ProductProjectHeader title={project().name} />}
              >
                <ProductProjectHeader
                  title={project().name}
                  subtitle={projectSubtitle(project())}
                  actions={
                    <Show
                      when={here() && here()!.failed === undefined}
                      fallback={
                        <>
                          <ProductMenu
                            label={message("projects.menu.label")}
                            icon={Ellipsis}
                            iconOnly
                            items={[
                              {
                                label: message("projects.menu.rename"),
                                onSelect: () => {
                                  setDialog("rename");
                                },
                              },
                              // The default project cannot be deleted, so it has no Delete.
                              ...(project().id === DEFAULT_PROJECT_ID
                                ? []
                                : [
                                    "separator" as const,
                                    {
                                      label: message("projects.menu.delete"),
                                      intent: "remove" as const,
                                      onSelect: () => setDialog("delete"),
                                    },
                                  ]),
                            ]}
                          />
                          <Show when={installation() && !firstRun()}>
                            <ProductButton
                              icon={FolderOpen}
                              labels={[
                                message("projects.action.tryAgain"),
                                message("projects.action.open"),
                                message("projects.action.opening"),
                              ]}
                              fill="solid"
                              data-testid="projects-open"
                              onClick={() => open(project())}
                            >
                              {here()?.failed !== undefined
                                ? message("projects.action.tryAgain")
                                : message("projects.action.open")}
                            </ProductButton>
                          </Show>
                        </>
                      }
                    >
                      <ProductButton
                        icon={X}
                        onClick={() => props.shell.cancelOpening()}
                      >
                        {message("projects.action.cancel")}
                      </ProductButton>
                      <ProductButton
                        icon={FolderOpen}
                        labels={[
                          message("projects.action.tryAgain"),
                          message("projects.action.open"),
                          message("projects.action.opening"),
                        ]}
                        fill="solid"
                        pending
                      >
                        {message("projects.action.opening")}
                      </ProductButton>
                    </Show>
                  }
                />
                <Show
                  when={
                    here()?.failed !== undefined &&
                    bannerShown() &&
                    !isLibraryPauseErrorText(here()?.reason)
                  }
                >
                  <ProductErrorBanner
                    onDismiss={() => setBannerShown(false)}
                    action={
                      here()?.showLog ? (
                        <ProductButton
                          density="panel"
                          icon={ScrollText}
                          onClick={() => setLogProject(project().id)}
                        >
                          {message("shell.engine.showLog")}
                        </ProductButton>
                      ) : undefined
                    }
                  >
                    {message("projects.failed.banner", {
                      failed: here()!.failed!,
                      project: project().name,
                    })}
                  </ProductErrorBanner>
                </Show>
                <Show when={logProject() === project().id}>
                  <EngineLogDialog
                    baseUrl=""
                    onDismiss={() => setLogProject(undefined)}
                  />
                </Show>
                <Show when={folderFailed() === project().id}>
                  <ProductErrorBanner
                    onDismiss={() => setFolderFailed(undefined)}
                  >
                    {message("projects.facts.folderFailed")}
                  </ProductErrorBanner>
                </Show>
                <Show when={data()}>
                  <Show when={firstRun()}>{setupInstructions()}</Show>
                </Show>
                <ProductProjectFacts
                  label={message("projects.facts.label")}
                  columns={[
                    locationFacts(),
                    [
                      packFact,
                      ...(usage()
                        ? [
                            {
                              label: message("projects.facts.size"),
                              value: (
                                <ProductPageAnswer page={projectDetail}>
                                  {formatByteSize(usage()!.bytes)}
                                  <span class="dinkster-project-fact-detail">
                                    {" - "}
                                    {message("projects.facts.outputs", {
                                      count: usage()!.outputs,
                                    })}
                                  </span>
                                </ProductPageAnswer>
                              ),
                            },
                          ]
                        : []),
                    ],
                  ]}
                />
                <ProductProjectSection
                  title={message("projects.workflows.title")}
                  asideAfterTitle
                  aside={
                    <Show when={workflows()?.length}>
                      <span class="dinkster-metadata">
                        {workflows()!.length}
                      </span>
                    </Show>
                  }
                />
              </Show>
            </>
          }
        >
          <div class="projects-page-detail">
            <Show
              when={(workflows()?.length ?? 0) > 0}
              fallback={
                <ProductPanelMessage
                  tone={workflows() === null ? "error" : undefined}
                  message={message(
                    workflows() === null
                      ? "projects.workflows.unreadable"
                      : (page.value()?.unsaved.get(project().id) ?? 0) > 0
                        ? "projects.workflows.noSaved"
                        : "projects.workflows.empty",
                  )}
                  action={
                    workflows() === null ? (
                      <ProductButton
                        density="panel"
                        icon={RotateCcw}
                        disabled={projectDetail.pending()}
                        onClick={() =>
                          void projectDetail.load(detailRead(project()))
                        }
                      >
                        {message("projects.action.tryAgain")}
                      </ProductButton>
                    ) : undefined
                  }
                />
              }
            >
              <ProductTileGrid size="wide">
                <For each={workflows()}>
                  {(workflow) => {
                    // Draw saved documents as the minimap does; unreadable documents keep the icon.
                    const document = () =>
                      data()?.documents.get(workflow.digest);
                    return (
                      <ProductTile
                        label={workflow.name}
                        caption={workflow.name}
                        disabled={!installation()}
                        tooltip={installation() ? undefined : unavailable()}
                        // Library records carry seconds.
                        detail={when(workflow.modified * 1000)}
                        picture={
                          document() ? (
                            <WorkflowPicture
                              document={document()!}
                              resolve={definitions() ?? noDefinitions}
                              widgets={widgets}
                            />
                          ) : undefined
                        }
                        empty={<ProductIcon icon={Workflow} />}
                        onClick={() => open(project())}
                      />
                    );
                  }}
                </For>
              </ProductTileGrid>
            </Show>
            <ProductProjectSection
              title={message("projects.outputs.title")}
              asideAfterTitle
              aside={
                <Show when={(outputs()?.length ?? 0) > 0}>
                  <Show
                    when={outputsHidden(project().id)}
                    fallback={
                      <ProductButton
                        density="panel"
                        icon={EyeOff}
                        onClick={() => toggleOutputs(project().id)}
                      >
                        {message("projects.outputs.hide")}
                      </ProductButton>
                    }
                  >
                    <ProductButton
                      density="panel"
                      icon={Eye}
                      onClick={() => toggleOutputs(project().id)}
                    >
                      {message("projects.outputs.show")}
                    </ProductButton>
                  </Show>
                </Show>
              }
            >
              <Show
                when={(outputs()?.length ?? 0) > 0}
                fallback={
                  <ProductPanelMessage
                    tone={outputs() === null ? "error" : undefined}
                    message={message(
                      outputs() === null
                        ? "projects.outputs.unreadable"
                        : "projects.outputs.empty",
                    )}
                    action={
                      outputs() === null ? (
                        <ProductButton
                          density="panel"
                          icon={RotateCcw}
                          disabled={projectDetail.pending()}
                          onClick={() =>
                            void projectDetail.load(detailRead(project()))
                          }
                        >
                          {message("projects.action.tryAgain")}
                        </ProductButton>
                      ) : undefined
                    }
                  />
                }
              >
                <Show when={!outputsHidden(project().id)}>
                  <ProductTileGrid size="narrow">
                    <For each={outputs()}>
                      {(output) => {
                        const [pictureFailed, setPictureFailed] =
                          createSignal(false);
                        const missing = () => output.availability === "missing";
                        return (
                          <ProductTile
                            label={output.asset.name}
                            disabled={missing() || !installation()}
                            tooltip={
                              missing()
                                ? message("projects.outputs.missing")
                                : installation()
                                  ? undefined
                                  : unavailable()
                            }
                            picture={
                              !missing() &&
                              output.asset.mediaType.startsWith("image/") &&
                              !pictureFailed() ? (
                                <img
                                  src={`/api/assets/${encodeURIComponent(output.asset.digest)}/preview`}
                                  alt=""
                                  loading="lazy"
                                  onError={() => setPictureFailed(true)}
                                />
                              ) : undefined
                            }
                            empty={
                              <>
                                <ProductIcon
                                  icon={
                                    output.asset.mediaType.startsWith("image/")
                                      ? ImageIcon
                                      : output.asset.mediaType.startsWith(
                                            "audio/",
                                          )
                                        ? AudioLines
                                        : File
                                  }
                                />
                                <span>{output.asset.name}</span>
                                <span>
                                  {missing()
                                    ? message("projects.outputs.missing")
                                    : output.asset.mediaType.split("/")[0]}
                                </span>
                              </>
                            }
                            onClick={() => open(project())}
                          />
                        );
                      }}
                    </For>
                  </ProductTileGrid>
                </Show>
              </Show>
            </ProductProjectSection>
          </div>
        </ProductPageLoad>
        <Show when={dialog() === "rename"}>
          <RenameDialog
            title={message("projects.rename.title")}
            name={project().name}
            onDismiss={closeDialog}
            onSave={async (name) => {
              const renamed = await props.source.renameProject(project(), name);
              await setProjects((list) =>
                list?.map((entry) =>
                  entry.id === renamed.id ? renamed : entry,
                ),
              );
            }}
          />
        </Show>
        <Show when={dialog() === "delete"}>
          <DeleteProjectDialog
            project={project()}
            unsavedWorkflows={page.value()?.unsaved.get(project().id) ?? 0}
            unsavedBoards={props.shell.unsavedBoards?.(project().id) ?? 0}
            read={props.source.projectRemoval}
            remove={props.source.deleteProject}
            onDeleted={removed}
            onCancel={closeDialog}
          />
        </Show>
      </>
    );
  };

  const [name, setName] = createSignal("");
  const [newInstallation, setNewInstallation] = createSignal<string>();
  const creationInstallations = createMemo<readonly PageInstallation[]>(
    (previous) => installations()?.all ?? previous,
    [],
  );
  const creationProjects = createMemo<readonly LibraryProject[]>(
    (previous) => live() ?? previous,
    [],
  );
  const chosenInstallation = () =>
    creationInstallations().find((row) => row.root === newInstallation()) ??
    installations()?.open ??
    creationInstallations()[0];
  const [createError, setCreateError] = createSignal<string>();
  const [creating, setCreating] = createSignal(false);
  const [creationAttempt, setCreationAttempt] = createSignal<{
    readonly id: string;
    readonly creation: ProjectCreation;
  }>();
  const [filesChoice, setFilesChoice] = createSignal<string>();
  const [choosingFolder, setChoosingFolder] = createSignal(false);
  const [startChoice, setStartChoice] = createSignal("empty");
  const [copySource, setCopySource] = createSignal<string>();
  const [workflowFile, setWorkflowFile] = createSignal<{
    readonly name: string;
    readonly content: string;
  }>();
  const [readingWorkflow, setReadingWorkflow] = createSignal(false);
  const [workflowError, setWorkflowError] = createSignal<string>();
  const [templateCatalog, setTemplateCatalog] =
    createSignal<ProjectTemplateCatalog>();
  const [templateChoice, setTemplateChoice] =
    createSignal<ProjectTemplateChoice>();
  const [pickingTemplate, setPickingTemplate] = createSignal(false);
  const [templateMissing, setTemplateMissing] = createSignal(false);
  createEffect(() => {
    if (startChoice() !== "template" || templateChoice())
      setTemplateMissing(false);
  });
  let templateRead = 0;
  let templatesLive = true;
  onCleanup(() => {
    templatesLive = false;
    templateRead++;
  });
  const refreshTemplates = async () => {
    const request = ++templateRead;
    const catalog = await props.source.templates?.().catch(() => undefined);
    if (!templatesLive || request !== templateRead) return undefined;
    setTemplateCatalog(catalog);
    if (!catalog) {
      setPickingTemplate(false);
      setTemplateChoice(undefined);
      if (startChoice() === "template" && !creationAttempt())
        setStartChoice("empty");
    } else if (
      templateChoice() &&
      !catalog.entries.some((entry) => {
        const template = (entry.ref as TemplateCollectionRef).template;
        const choice = templateChoice()!;
        return (
          template.pack === choice.pack &&
          template.id === choice.id &&
          template.digest === choice.digest
        );
      })
    ) {
      setTemplateChoice(undefined);
    }
    return catalog;
  };
  void refreshTemplates();
  onMount(() => {
    const refresh = () => {
      void refreshTemplates();
    };
    window.addEventListener("focus", refresh);
    onCleanup(() => window.removeEventListener("focus", refresh));
  });
  let workflowInput!: HTMLInputElement;
  const creationLocked = () =>
    creating() ||
    readingWorkflow() ||
    choosingFolder() ||
    creationAttempt() !== undefined;
  const filesFolder = () => {
    const held = creationAttempt()?.creation.filesFolder ?? filesChoice();
    if (held !== undefined) return held;
    const parent = installations()?.projectsFolder;
    if (!parent) return "";
    const leaf =
      name()
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/gu, "") || "project";
    return `${parent.replace(/[\\/]+$/u, "")}${parent.includes("\\") ? "\\" : "/"}${leaf}`;
  };
  const startingProject = () => copySource() ?? selected()?.id;
  const startingContents = (): ProjectCreation["startWith"] =>
    creationAttempt()?.creation.startWith ??
    (startChoice() === "template"
      ? templateCatalog() &&
        templateChoice() && {
          kind: "workflow",
          name: templateChoice()!.name,
          content: JSON.stringify(templateChoice()!.document),
        }
      : startChoice() === "workflow"
        ? workflowFile() && { kind: "workflow", ...workflowFile()! }
        : startChoice() === "project"
          ? live()?.some((row) => row.id === startingProject())
            ? { kind: "project", project: startingProject()! }
            : undefined
          : { kind: "empty" });
  const chooseFilesFolder = async () => {
    setChoosingFolder(true);
    try {
      const chosen = await folderChooser.choose(filesFolder());
      if (chosen) setFilesChoice(chosen);
    } catch {
      setCreateError(message("projects.new.folderFailed"));
    } finally {
      setChoosingFolder(false);
    }
  };
  const readWorkflow = async (file: File) => {
    setReadingWorkflow(true);
    setWorkflowFile(undefined);
    setWorkflowError(undefined);
    try {
      const content = await file.text();
      if (!loadDocument(JSON.parse(content) as unknown).document)
        throw new Error("unreadable workflow");
      setWorkflowFile({ name: file.name.replace(/\.json$/iu, ""), content });
    } catch {
      setWorkflowError(message("projects.new.workflowFailed"));
    } finally {
      setReadingWorkflow(false);
    }
  };
  const create = async () => {
    if (creating() || readingWorkflow() || choosingFolder()) return;
    setCreating(true);
    try {
      if (startChoice() === "template" && !(await refreshTemplates())) return;
      if (startChoice() === "template" && !templateChoice()) {
        setTemplateMissing(true);
        return;
      }
      const trimmed = name().trim();
      const startWith = startingContents();
      if (trimmed === "" || !filesFolder().trim() || !startWith) return;
      const installationRoot = newInstallation() ?? chosenInstallation()?.root;
      setNewInstallation(installationRoot);
      const attempt = creationAttempt() ?? {
        id: `p-${uuidv4()}`,
        creation: { filesFolder: filesFolder(), startWith },
      };
      setCreationAttempt(attempt);
      if (startWith.kind === "project") setCopySource(startWith.project);
      const registered = await props.source.registerProject(
        attempt.id,
        trimmed,
        attempt.creation,
      );
      let project =
        registered.name === trimmed
          ? registered
          : await props.source.renameProject(registered, trimmed);
      if (installationRoot)
        project = await props.source.selectInstallation(
          project,
          installationRoot,
        );
      await setProjects((list) =>
        byProjectTime([
          ...(list ?? []).filter((entry) => entry.id !== project.id),
          project,
        ]),
      );
      setChosen(project.id);
      setName("");
      setNarrowDetail(true);
      setCreateError(undefined);
      setCreationAttempt(undefined);
      setFilesChoice(undefined);
      setStartChoice("empty");
      setCopySource(undefined);
      setWorkflowFile(undefined);
      setWorkflowError(undefined);
      setTemplateChoice(undefined);
      props.shell.showProjects();
    } catch {
      setCreateError(message("projects.new.failed"));
    } finally {
      setCreating(false);
    }
  };
  const backToList = () => {
    setNarrowDetail(false);
    props.shell.showProjects();
  };
  const cancelCreation = () => {
    setCreationAttempt(undefined);
    setCreateError(undefined);
    backToList();
  };
  const newProjectForm = () => (
    <>
      <ProductProjectHeader title={message("projects.new.title")} />
      <Show when={createError()}>
        {(error) => (
          <ProductErrorBanner onDismiss={() => setCreateError(undefined)}>
            {error()}
          </ProductErrorBanner>
        )}
      </Show>
      <div class="dinkster-stack">
        <folderChooser.Content>
          <form
            class="dinkster-project-form"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <label for="new-project-name">{message("projects.new.name")}</label>
            <ProductTextInput
              id="new-project-name"
              value={name()}
              autofocus
              disabled={creating()}
              onInput={(event) => setName(event.currentTarget.value)}
            />
            <div class="dinkster-project-form-folder">
              <span>{message("projects.facts.filesFolder")}</span>
              <Show
                when={folderChooser.available()}
                fallback={
                  <ProductTextInput
                    aria-label={message("projects.facts.filesFolder")}
                    value={filesFolder()}
                    disabled={creationLocked()}
                    onInput={(event) =>
                      setFilesChoice(event.currentTarget.value)
                    }
                  />
                }
              >
                <span class="dinkster-project-form-path">
                  <span
                    data-testid="new-project-files"
                    data-tooltip-label={filesFolder() || undefined}
                  >
                    {filesFolder() || message("projects.new.folderUnknown")}
                  </span>
                  <ProductButton
                    density="panel"
                    icon={Pencil}
                    disabled={creationLocked()}
                    onClick={() => {
                      void chooseFilesFolder();
                    }}
                  >
                    {message("projects.facts.change")}
                  </ProductButton>
                </span>
              </Show>
            </div>
            <label for="new-project-runs-on">
              {message("projects.facts.runsOn")}
            </label>
            <ProductSelect
              id="new-project-runs-on"
              value={chosenInstallation()?.root ?? ""}
              disabled={
                creating() ||
                installations() === null ||
                creationInstallations().length === 0
              }
              onChange={setNewInstallation}
              options={
                creationInstallations().length > 0
                  ? creationInstallations().map((row) => ({
                      value: row.root,
                      label: `${row.name} - ${message("projects.facts.thisComputer")}`,
                    }))
                  : [
                      {
                        value: "",
                        label: message(
                          installations() === null
                            ? "projects.facts.unknownInstallation"
                            : "projects.facts.noInstallation",
                        ),
                      },
                    ]
              }
            />
            <span>{message("projects.new.startWith")}</span>
            <div class="dinkster-stack">
              <ProductSegmented
                label={message("projects.new.startWith")}
                overflow="select"
                value={startChoice()}
                onChange={setStartChoice}
                options={[
                  { value: "empty", label: message("projects.new.empty") },
                  ...(templateCatalog()
                    ? [
                        {
                          value: "template",
                          label: message("projects.new.template"),
                        },
                      ]
                    : []),
                  {
                    value: "workflow",
                    label: message("projects.new.workflowFile"),
                  },
                  {
                    value: "project",
                    label: message("projects.new.copyProject"),
                  },
                ].map((option) => ({
                  ...option,
                  ...(creationLocked()
                    ? { disabled: message("projects.new.choicesLocked") }
                    : {}),
                }))}
              />
              <Show when={startChoice() === "workflow"}>
                <ProductField
                  label={message("projects.new.workflowFile")}
                  error={workflowError() ?? ""}
                >
                  {(attributes) => (
                    <div class="dinkster-project-form-path">
                      <span>
                        {workflowFile()?.name ??
                          message("projects.new.noWorkflow")}
                      </span>
                      <ProductButton
                        icon={File}
                        {...attributes}
                        disabled={creationLocked()}
                        onClick={() => workflowInput.click()}
                      >
                        {message("projects.new.chooseWorkflow")}
                      </ProductButton>
                      <ProductFileInput
                        ref={workflowInput}
                        accept=".json,application/json"
                        disabled={creationLocked()}
                        onChange={(event) => {
                          const file = event.currentTarget.files?.[0];
                          event.currentTarget.value = "";
                          if (file) void readWorkflow(file);
                        }}
                      />
                    </div>
                  )}
                </ProductField>
              </Show>
              <Show when={startChoice() === "project"}>
                <ProductField label={message("projects.new.copyProject")}>
                  {(attributes) => (
                    <ProductSelect
                      {...attributes}
                      value={startingProject() ?? ""}
                      disabled={
                        creationLocked() ||
                        projects() === null ||
                        !creationProjects().length
                      }
                      onChange={setCopySource}
                      options={creationProjects().map((row) => ({
                        value: row.id,
                        label: row.name,
                      }))}
                    />
                  )}
                </ProductField>
              </Show>
            </div>
            <Show when={startChoice() === "template" && templateCatalog()}>
              <span>{message("projects.new.template")}</span>
              <div
                class="dinkster-project-form-path"
                role="group"
                aria-label={message("projects.new.template")}
              >
                <span classList={{ "dinkster-description": !templateChoice() }}>
                  {templateChoice()?.name ?? message("projects.new.noTemplate")}
                </span>
                <ProductButton
                  density="panel"
                  icon={LayoutTemplate}
                  disabled={creationLocked()}
                  onClick={() => {
                    void refreshTemplates().then((catalog) => {
                      if (catalog && !creationLocked())
                        setPickingTemplate(true);
                    });
                  }}
                >
                  {message(
                    templateChoice()
                      ? "projects.facts.change"
                      : "projects.new.choose",
                  )}
                </ProductButton>
              </div>
              <Show when={templateMissing()}>
                <ProductFieldError testId="new-project-template-missing">
                  {message("projects.new.templateMissing")}
                </ProductFieldError>
              </Show>
            </Show>
            <div class="dinkster-actions">
              <ProductButton
                icon={X}
                disabled={creating()}
                onClick={cancelCreation}
              >
                {message("projects.action.cancel")}
              </ProductButton>
              <ProductButton
                icon={FolderOpen}
                type="submit"
                intent="add"
                fill="solid"
                disabled={
                  name().trim() === "" ||
                  !filesFolder().trim() ||
                  (!startingContents() && startChoice() !== "template") ||
                  (startChoice() === "template" && !templateCatalog()) ||
                  creating() ||
                  readingWorkflow() ||
                  choosingFolder()
                }
              >
                {message("projects.new.create")}
              </ProductButton>
            </div>
          </form>
        </folderChooser.Content>
      </div>
      <folderChooser.Dialog />
    </>
  );

  const setupInstructions = createMemo(() =>
    firstRun() ? (
      <SetupForm
        surface="projects"
        onStatusChange={props.onSetupStatusChange}
        onInstallation={() => void rereadPage()}
      />
    ) : undefined,
  );
  const setup = () => (
    <>
      <div class="projects-page-first-run" data-testid="projects-first-run">
        <Show when={projects() === null}>
          <ProductPanelMessage
            tone="error"
            message={message("projects.unreadable")}
            action={
              <ProductButton
                density="panel"
                icon={RotateCcw}
                disabled={page.pending()}
                onClick={() => void rereadPage()}
              >
                {message("projects.action.tryAgain")}
              </ProductButton>
            }
          />
        </Show>
        {setupInstructions()}
      </div>
      <ProductScrollbar />
    </>
  );
  return (
    <div class="projects-page-content" data-testid="projects-content">
      <Show when={installationError()}>
        {(error) => (
          <ProductErrorBanner onDismiss={() => setInstallationError(undefined)}>
            {error()}
          </ProductErrorBanner>
        )}
      </Show>
      <Show
        when={!pickingTemplate() || !newProject()}
        fallback={
          <Show when={templateCatalog()}>
            {(catalog) => (
              <TemplatePicker
                catalog={catalog()}
                initial={templateChoice()}
                drawing={(document, resolve) => (
                  <WorkflowPicture
                    document={document}
                    resolve={resolve}
                    widgets={widgets}
                  />
                )}
                onCancel={() => setPickingTemplate(false)}
                onChoose={async (choice) => {
                  const current = await refreshTemplates();
                  if (!current) return;
                  if (
                    !current.entries.some((entry) => {
                      const template = (entry.ref as TemplateCollectionRef)
                        .template;
                      return (
                        template.pack === choice.pack &&
                        template.id === choice.id &&
                        template.digest === choice.digest
                      );
                    })
                  )
                    throw new Error("Template changed");
                  setTemplateChoice(choice);
                  setPickingTemplate(false);
                }}
              />
            )}
          </Show>
        }
      >
        <Show when={!setupOnly()} fallback={setup()}>
          <ProductProjectsView
            narrowPanel={newProject() || narrowDetail() ? "detail" : "list"}
            back={{
              label: message("projects.title"),
              onSelect: backToList,
              disabled: creating(),
            }}
            list={
              <>
                <ProductProjectListHeader
                  id={projectHeading}
                  title={message("projects.title")}
                  newLabel={message("projects.action.new")}
                  onNew={() => props.shell.showProjects({ newProject: true })}
                />
                <ProductPageLoad
                  page={page}
                  read={pageRead()}
                  loadingLabel={message("projects.loading")}
                  arrival="fade"
                >
                  <Show
                    when={projects() !== null}
                    fallback={
                      <ProductPanelMessage
                        tone="error"
                        message={message("projects.unreadable")}
                        action={
                          <ProductButton
                            density="panel"
                            icon={RotateCcw}
                            disabled={page.pending()}
                            onClick={() => void rereadPage()}
                          >
                            {message("projects.action.tryAgain")}
                          </ProductButton>
                        }
                      />
                    }
                  >
                    <Show when={live()?.length === 0}>
                      <ProductPanelMessage
                        message={message("projects.empty")}
                      />
                    </Show>
                    <ProductProjectRows
                      labelledBy={projectHeading}
                      projects={entries}
                      selected={newProject() ? undefined : selectedId()}
                      onSelect={(id) => {
                        setChosen(id);
                        setNarrowDetail(true);
                        if (newProject()) props.shell.showProjects();
                      }}
                      loadingLabel={message("projects.loading")}
                    />
                  </Show>
                </ProductPageLoad>
              </>
            }
          >
            <Show when={!newProject()} fallback={newProjectForm()}>
              <Show when={displayed()?.id} keyed>
                {(_id) => detail(() => displayed()!)}
              </Show>
            </Show>
          </ProductProjectsView>
        </Show>
      </Show>
      <ProductToast
        notification={notification()}
        onDismiss={() => setNotification(undefined)}
      />
    </div>
  );
}

const widgets = createWidgetRegistry();
registerCoreWidgets(widgetRegistrationDoors(widgets));
const noDefinitions: SchemaResolver = () => undefined;

const ENGINE_WORDS: Record<EngineState, string> = {
  stopped: "shell.engine.notRunning",
  starting: "shell.engine.starting",
  ready: "shell.engine.notRunning",
  failed: "shell.engine.failed",
};

/** The connection dot: grey with no engine, the editor's green when one is ready, warning otherwise. */
const engineDot = (state: EngineState | undefined) =>
  state === "ready"
    ? "connected"
    : state === "starting" || state === "failed"
      ? state
      : "no-engine";
