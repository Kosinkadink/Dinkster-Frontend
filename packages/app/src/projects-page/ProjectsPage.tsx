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
import { ProductRetryButton } from "@dinkster/ui";
import { assetView, useAsset, type AssetView } from "../asset-view.js";
import { assetThumbnail } from "../run-asset-images.js";
import { ViewerImage } from "../ExecutedImageViewer.js";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import AudioLines from "lucide-solid/icons/audio-lines";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Eye from "lucide-solid/icons/eye";
import EyeOff from "lucide-solid/icons/eye-off";
import File from "lucide-solid/icons/file";
import Film from "lucide-solid/icons/film";
import FolderOpen from "lucide-solid/icons/folder-open";
import ExternalLink from "lucide-solid/icons/external-link";
import LayoutTemplate from "lucide-solid/icons/layout-template";
import X from "lucide-solid/icons/x";
import ImageIcon from "lucide-solid/icons/image";
import LayoutGrid from "lucide-solid/icons/layout-grid";
import Server from "lucide-solid/icons/server";
import CircleArrowUp from "lucide-solid/icons/circle-arrow-up";
import Workflow from "lucide-solid/icons/workflow";
import RotateCw from "lucide-solid/icons/rotate-cw";
import {
  activeLocale,
  asConnectionId,
  formatByteSize,
  loadDocument,
  t,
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
  DinksterConnection,
  RequestFailure,
  routeFailure,
  fetchSupervisorInstallations,
  fetchSupervisorProjectInstallation,
  openSupervisorProjectFolder,
  putSupervisorProjectInstallation,
  requestFailure,
  supervisorApi,
  uuidv4,
  type AssetAvailability,
  type LibraryProject,
  type LibraryRecord,
  type LocalAssetCatalogEntry,
  type ProjectCreation,
  type ProjectDeletion,
  type ProjectRemoval,
  type ProjectNeeds,
  type ProjectInstallationChoice,
} from "@dinkster/client";
import {
  ProductBrandMark,
  createActionFailure,
  ProductButton,
  ProductDialog,
  ProductToast,
  ProductErrorBanner,
  ProductInlineProblem,
  PageLoadError,
  type PageRead,
  type PageReadKey,
  ProductField,
  ProductFieldError,
  ProductIcon,
  ProductMenu,
  createPageLoad,
  ProductPageLoad,
  ProductWaitClock,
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
import { ProductEmptyState } from "../ProductSurfaces.js";
import { setupInProgress } from "../setup-job.js";
import {
  AccountControl,
  createAccountSession,
  MachineSignInDialog,
} from "../AccountControl.js";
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
import {
  canAutoSelect,
  type LocalInstallationFacts,
  readProjectInstallation,
  readSupervisorStatusRecord,
  urlForView,
} from "../shell-route.js";
import { desktopBridge } from "../desktop-bridge.js";
import { browserMediaKind } from "../media-metadata.js";
import { ProjectAccountLink } from "../ProjectAccountLink.js";
import {
  dataRead,
  dataChanged,
  invalidateProjectsStore,
  projectAvailabilityRead,
  watchData,
} from "../data-invalidation.js";
import {
  engineProjectRead,
  engineProjectsRead,
  engineProvisionalNodesRead,
  engineSchemasRead,
  type ProvisionalNodesEntry,
} from "../engine-reads.js";
import "@dinkster/ui/styles.css";
import { byProjectTime, formatWhen, projectTime } from "./project-facts.js";
import { WorkflowPicture } from "./workflow-picture.js";
import { EngineLogDialog } from "../EngineRunControl.js";
import { InstallationUpdates, InstallationsView } from "./InstallationsPage.js";
import { UpdatesView } from "../UpdatesView.js";
import { UpdatesNavigation } from "../UpdatesNavigation.js";
import { RenameDialog } from "./RenameDialog.js";
import { DeleteProjectDialog } from "./DeleteProjectDialog.js";
import { failureMessage, pageLoadFailure } from "../request-failure.js";
import {
  templateCollectionSource,
  type TemplateCollectionRef,
} from "../collections.js";
import { RemoteTemplateCatalog } from "../template-catalog.js";
import {
  CommandRegistry,
  KeybindingRegistry,
  type SettingsRegistry,
} from "../settings.js";
import { sharedShellSession, type ShellSession } from "../shell-session.js";
import { ConnectedProjects } from "./ConnectedProjects.js";
import {
  readProjectPageFlag,
  writeProjectPageFlag,
} from "../scoped-browser-storage.js";
import { ProductModalSurface as ModalSurface } from "@dinkster/ui";
import { SettingsDialog, type SettingsViewState } from "../SettingsDialog.js";
import {
  TemplatePicker,
  type ProjectTemplateCatalog,
  type ProjectTemplateChoice,
} from "./TemplatePicker.js";
import type { HomeRecovery } from "../home-recovery.js";
import type { ProjectOpening } from "../Shell.js";
import Pencil from "lucide-solid/icons/pencil";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import ScrollText from "lucide-solid/icons/scroll-text";

/** An installation a project can run on. */
export interface PageInstallation {
  readonly root: string;
  readonly engine: string;
  readonly name: string;
}

/** What the page reads; the process in the app, a stand-in in tests. */
export interface ProjectsSource {
  readonly asset?: (digest: string) => AssetView | undefined;
  readonly readIdentity?: () => {
    readonly owner: object;
    readonly key: string;
  };
  readonly readRevision?: ReadonlySignal<number>;
  /** Every live project. */
  listProjects(): Promise<readonly LibraryProject[]>;
  readonly projectsRead?: () => PageRead<readonly LibraryProject[]> & {
    readonly retained: PageReadKey;
    readonly versioned: true;
  };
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
  projectInstallation(
    project: string,
  ): Promise<
    Pick<ProjectInstallationChoice, "root" | "preferredEnvironmentId">
  >;
  selectInstallation(
    project: LibraryProject,
    root: string,
  ): Promise<LibraryProject>;
  listWorkflows(project: string): Promise<readonly LibraryRecord[]>;
  needs(project: string): Promise<ProjectNeeds>;
  /** A saved workflow's document; undefined when its bytes cannot be read or loaded. */
  workflowDocument(digest: string): Promise<WorkflowDocument | undefined>;
  /** The node definitions the project last ran with; undefined when the process has none. */
  definitions(
    project: string,
    installationKey?: string,
  ): Promise<SchemaResolver | undefined>;
  readonly provisionalNodesRead?: (
    project: string,
    installationKey: string,
  ) => PageRead<ProvisionalNodesEntry | null> & {
    readonly retained: PageReadKey;
    readonly versioned: true;
  };
  listOutputs(
    project: string,
    limit: number,
  ): Promise<readonly LocalAssetCatalogEntry[]>;
  outputAvailability(
    digests: readonly string[],
  ): Promise<readonly AssetAvailability[]>;
  /** Stored bytes and output count; undefined while the process cannot tell. */
  usage(
    project: string,
  ): Promise<{ readonly outputs: number; readonly bytes: number } | undefined>;
  /** Every installation, the one that is open, if any, the state of its engine, and whether the process can open folders. */
  installations(): Promise<{
    readonly all: readonly PageInstallation[];
    readonly soleRegistered?: PageInstallation;
    readonly open?: PageInstallation;
    readonly installationIds?: ReadonlyMap<string, string>;
    readonly homeId?: string;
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
  readonly session?: ShellSession;
  readonly recovery?: HomeRecovery;
  readonly view: () =>
    | {
        readonly kind: "projects";
        readonly newProject: boolean;
        readonly installationRoot?: string;
        readonly place?: "updates" | "installations";
      }
    | { readonly kind: "editor"; readonly projectId: string };
  readonly opening: () => ProjectOpening | undefined;
  readonly selectedProjectId: () => string | undefined;
  readonly editorProjectName: () => string | undefined;
  readonly projectDeleted?: (projectId: string) => Promise<void>;
  openProject(
    projectId: string,
    installation?: PageInstallation,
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
}

const OUTPUT_LIMIT = 6;

function folderName(root: string): string {
  return (
    root
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .pop() || root
  );
}

/** The page's reads from the always-on process serving this page. */
export function processSource(
  connection: DinksterConnection = sharedShellSession().connection,
  settings: SettingsRegistry = sharedShellSession().settings,
): ProjectsSource {
  return {
    asset: (digest) => useAsset(connection, digest),
    readIdentity: () => ({
      owner: connection,
      key: String(connection.principalGeneration.get()),
    }),
    readRevision: connection.principalGeneration,
    async unsavedWorkflows(projects) {
      const person = (await connection.api.identity.principals()).find(
        (principal) => principal.self,
      );
      if (!person) return new Map();
      const { projectUnsavedWorkflowCount } = await import("../app-state.js");
      return new Map(
        await Promise.all(
          projects.map(async (id) => [
            id,
            await projectUnsavedWorkflowCount(id, person.principalId, (await engineProjectRead(connection, id)()).uid),
          ] as const),
        ),
      );
    },
    async templates() {
      const runtime = await connection.api.runtimeSettings.settings();
      if (runtime.features?.templates?.enabled !== true) return undefined;
      const registry =
        (await engineProvisionalNodesRead(connection, "__open__")())
          ?.registry ?? (await engineSchemasRead(connection)());
      const hasTemplateUrlSetting = settings
        .list()
        .some((setting) => setting.id === "templates.registryUrl");
      const unregisterTemplateUrl = hasTemplateUrlSetting
        ? undefined
        : settings.register({
            id: "templates.registryUrl",
            name: t("settings.templates.registryUrl.name"),
            type: "string",
            defaultValue: "",
          });
      const registryUrl = settings.get<string>("templates.registryUrl");
      unregisterTemplateUrl?.();
      const remote = new RemoteTemplateCatalog(registryUrl);
      const backend = {
        id: connection.id,
        label: t("resources.thisComputer"),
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
    listProjects: () => engineProjectsRead(connection)(),
    projectsRead: () => engineProjectsRead(connection),
    registerProject: (id, name, creation) =>
      connection.registerProject(id, name, creation).finally(() => {
        invalidateProjectsStore(connection, id);
      }),
    renameProject: (project, name) =>
      connection
        .renameProject(project.id, name, project.revision)
        .finally(() => {
          invalidateProjectsStore(connection, project.id);
        }),
    projectRemoval: (project) => connection.projectRemoval(project.id),
    deleteProject: (project, folders) =>
      connection
        .deleteProject(project.id, project.revision, folders)
        .finally(() => {
          invalidateProjectsStore(connection, project.id);
        }),
    async projectInstallation(project) {
      return fetchSupervisorProjectInstallation(project);
    },
    async selectInstallation(project, root) {
      const choice = await putSupervisorProjectInstallation(project.id, {
        root,
        revision: project.revision,
      });
      invalidateProjectsStore(connection, project.id);
      dataChanged(connection, "installations");
      return choice.project;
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
      const bytes = await assetView(connection, digest)?.bytes();
      const text = bytes === undefined ? undefined : new TextDecoder().decode(bytes);
      if (text === undefined) {
        throw routeFailure("assets", "bytes", 404);
      }
      return loadDocument(JSON.parse(text)).document;
    },
    provisionalNodesRead(project, installationKey) {
      return engineProvisionalNodesRead(connection, installationKey, project);
    },
    async definitions(project, installationKey) {
      const key =
        installationKey ??
        (await readProjectInstallation(project).catch(() => undefined))?.root ??
        "__default__";
      return (await engineProvisionalNodesRead(connection, key, project)())
        ?.registry.resolve;
    },
    async listOutputs(project, limit) {
      const { assets } = await connection.listProjectOutputs(project, {
        limit,
      });
      return assets;
    },
    outputAvailability: (digests) =>
      connection.checkAssetAvailability(digests, { scope: "local" }),
    async usage(project) {
      return connection.fetchProjectUsage(project);
    },
    async installations() {
      const [status, rows] = (await Promise.all([
        readSupervisorStatusRecord().catch(() => ({})),
        // A list the process cannot give fails the read, so the page never takes it for "no installations".
        fetchSupervisorInstallations().then((r) => r.data ?? {}, (error) => {
          throw pageLoadFailure(error, t("projects.facts.installationsReadFailed"));
        }),
      ])) as [
        {
          homeId?: string;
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
      const soleRegistered = all.length === 1 ? all[0] : undefined;
      if (open && !all.some((row) => row.root === open.root)) all.unshift(open);
      const installationIds = new Map<string, string>();
      for (const row of rows.installations ?? []) {
        if (
          typeof row.installationId === "string" &&
          row.installationId !== ""
        ) {
          installationIds.set(row.root, row.installationId);
        }
      }
      if (
        open &&
        typeof opened?.installationId === "string" &&
        opened.installationId !== "" &&
        !installationIds.has(open.root)
      ) {
        installationIds.set(open.root, opened.installationId);
      }
      return {
        all,
        ...(soleRegistered ? { soleRegistered } : {}),
        ...(open ? { open } : {}),
        ...(installationIds.size > 0 ? { installationIds } : {}),
        ...(typeof status.homeId === "string" && status.homeId !== ""
          ? { homeId: status.homeId }
          : {}),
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
      await openSupervisorProjectFolder(project);
    },
  };
}

type Place = "projects" | "installations" | "updates";

const PLACES = [
  ["projects", LayoutGrid],
  ["installations", Server],
  ["updates", CircleArrowUp],
] as const;

/**
 * The page with the editor's frame around it: the same top bar, left icon
 * bar and status bar, in the same places, so the frame does not move when the
 * shell fades between the page and an editor.
 */
export function ProjectsPage(props: { readonly shell: ProjectsPageShell }) {
  const message = useAppMessage();
  const session = props.shell.session ?? sharedShellSession();
  const connection = session.connection;
  const settings = session.settings;
  const source = processSource(connection, settings);
  const account = createAccountSession(() => connection, "");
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
  const openUpdates = () => {
    closeSettings();
    const root = installationRoot();
    props.shell.showProjects({ place: "updates", ...(root ? { installationRoot: root } : {}) });
    setPlace("updates");
  };
  const installationRoot = () => {
    const view = props.shell.view();
    return view.kind === "projects" ? view.installationRoot : undefined;
  };
  createEffect(() => {
    const view = props.shell.view();
    if (view.kind === "projects" && view.place) setPlace(view.place);
    else if (installationRoot()) setPlace("installations");
    else setPlace("projects");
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
    void engineSchemasRead(connection)()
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
    window.addEventListener("keydown", shortcut);
    onCleanup(() => {
      detach();
      unsubscribe();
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
        actions={<UpdatesNavigation onOpen={openUpdates} current={place() === "updates"} />}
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
                onActivate={() => {
                  if (id === "updates") return openUpdates();
                  props.shell.showProjects(id === "projects" ? undefined : { place: id });
                  setPlace(id);
                }}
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
                <ProductRetryButton
                  pending={props.shell.recovery?.retrying() === true}
                  onClick={() => props.shell.recovery?.retry()}
                />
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
                accountConnection={
                  account.status()?.available ? connection : undefined
                }
                onSignIn={() => account.signIn()}
                onOpenWindow={(projectId) => {
                  const desktop = desktopBridge();
                  if (desktop)
                    void desktop
                      .openProjectWindow(projectId)
                      .catch((error: unknown) =>
                        console.error("project window failed", error),
                      );
                  else
                    window.open(
                      urlForView(new URL(window.location.href), {
                        kind: "editor",
                        projectId,
                      }).toString(),
                      "_blank",
                    );
                }}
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
            <Match when={place() === "updates"}>
              <UpdatesView installations={(revision, onInventory) => (
                <InstallationUpdates source={source} refreshRevision={revision()} onInventory={onInventory} installationRoot={installationRoot()} />
              )} />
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
              !props.shell.recovery?.updating() &&
              props.shell.recovery?.state() !== "ready"
                ? props.shell.recovery?.state()
                : undefined
            }
            data-state={
              props.shell.recovery?.updating()
                ? "updating"
                : props.shell.recovery &&
                    props.shell.recovery.state() !== "ready"
                  ? props.shell.recovery.state()
                  : props.shell.recovery?.libraryPause() !== undefined
                    ? "starting"
                    : engineDot(engine().state)
            }
          >
            <span class="status-connection-dot" aria-hidden="true" />
            <span class="status-connection-name">
              {props.shell.recovery?.updating()
                ? message("projects.status.localUpdating")
                : message("projects.status.local")}
            </span>
            <Show
              when={
                !props.shell.recovery?.updating() &&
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
              !props.shell.recovery?.updating() &&
              props.shell.recovery &&
              props.shell.recovery.state() !== "ready"
            }
          >
            <span class="status-item" role="status">
              {message(
                props.shell.recovery?.state() === "failed"
                  ? "shell.opening.notAnswering"
                  : props.shell.recovery?.state() === "restarting"
                    ? "shell.status.restarting"
                    : "shell.status.connection.reconnecting",
              )}
            </span>
          </Show>
          <Show
            when={
              !props.shell.recovery?.updating() &&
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
              !props.shell.recovery?.updating() &&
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
            onOpenUpdates={openUpdates}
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
              engine().state === "ready"
                ? { client: connection, packs: settingsPacks, label: engine().open?.name ?? message("projects.status.local") }
                : undefined
            }
          />
        </ModalSurface>
      </Show>
      <Show when={tooltip()}>{(tip) => <ShellTooltip tip={tip()} />}</Show>
      <MachineSignInDialog session={account} />
    </div>
  );
}

export function ProjectsView(props: {
  readonly shell: ProjectsPageShell;
  readonly source: ProjectsSource;
  readonly accountConnection?:
    | Parameters<typeof ProjectAccountLink>[0]["connection"]
    | undefined;
  readonly onSignIn?: (() => void) | undefined;
  readonly onOpenWindow?: ((projectId: string) => void) | undefined;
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
  const readPage = async () => {
    const projects = byProjectTime(
      await read(() => props.source.listProjects()).catch(() => {
        throw new Error(message("projects.unreadable"));
      }),
    );
    return { projects: projects as LibraryProject[] | null, complete: true };
  };
  const page = createPageLoad<Awaited<ReturnType<typeof readPage>>>();
  const installationPage =
    createPageLoad<Awaited<ReturnType<ProjectsSource["installations"]>>>();
  const unsavedPage = createPageLoad<ReadonlyMap<string, number>>();
  const readIdentity = createMemo(() => {
    const revision = source().readRevision;
    return revision ? useSignal(revision) : () => 0;
  });
  const readProjects = (loader: typeof readPage) => {
    const identity = source().readIdentity?.() ?? { owner: source(), key: "" };
    return dataRead(
      identity.owner,
      "projects",
      ["page", identity.key],
      loader,
      { cacheable: (answer) => answer.complete, live: false },
    );
  };
  const pageRead = createMemo(() => {
    readIdentity()();
    return readProjects(readPage);
  });
  const installationRead = createMemo(() => {
    readIdentity()();
    const identity = source().readIdentity?.() ?? { owner: source(), key: "" };
    return dataRead(
      identity.owner,
      "installations",
      ["projects", identity.key],
      () => read(() => source().installations()),
      { live: false },
    );
  });
  const rereadPage = async () => {
    await Promise.all([
      page.load(pageRead()),
      installationPage.load(installationRead()),
    ]);
    await unsavedPage.load(unsavedRead(), { loading: false });
  };
  const projects = () =>
    page.value()?.projects ?? (page.error() ? null : undefined);
  const installations = () =>
    installationPage.value() ?? (installationPage.error() ? null : undefined);
  const unsavedRead = createMemo(() => {
    readIdentity()();
    const identity = source().readIdentity?.() ?? { owner: source(), key: "" };
    const ids = projects()?.map(({ id }) => id) ?? [];
    return dataRead(
      identity.owner,
      "project-records",
      ["unsaved", identity.key, ids],
      async () => {
        try {
          return await source().unsavedWorkflows(ids);
        } catch (error) {
          throw pageLoadFailure(error, message("projects.unsaved.failed"));
        }
      },
      { live: false },
    );
  });
  createEffect(() => {
    void unsavedPage.load(unsavedRead());
  });
  let projectUpdate = Promise.resolve();
  const setProjects = (
    update: (
      list: LibraryProject[] | null,
    ) => LibraryProject[] | null | undefined,
  ) => {
    projectUpdate = projectUpdate.then(() => {
      const current = page.value();
      return (
        current &&
        page.load(
          readProjects(async () => ({
            ...current,
            projects: update(current.projects) ?? null,
          })),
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
    installationRead();
    void rereadPage();
  });
  createEffect(() => {
    const sharedProjects = source().projectsRead?.();
    if (sharedProjects === undefined) return;
    onCleanup(
      watchData(sharedProjects, () => {
        void page.load(pageRead(), { loading: false });
      }),
    );
  });
  createEffect(
    on(
      () => props.shell.recovery?.revision(),
      () => {
        invalidateProjectsStore(source().readIdentity?.().owner ?? source());
        void rereadPage();
      },
      { defer: true },
    ),
  );
  const firstRun = () =>
    installations()?.all.length === 0 || installations()?.settingUp === true;
  onMount(() => {
    const storage = (event: StorageEvent) => {
      if (
        event.key === null ||
        /\.openTabs(?:Candidate\.|DocumentCandidate\.|$)/u.test(event.key)
      ) {
        void unsavedPage.load(unsavedRead(), { loading: false });
      }
    };
    globalThis.addEventListener("storage", storage);
    onCleanup(() => {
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
  const setupOnly = () => firstRun() && projects() === null && !newProject();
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
  const folderFailure = createActionFailure();
  const [installationChanging, setInstallationChanging] = createSignal(false);
  const [installationError, setInstallationError] = createSignal<string>();
  const [hiddenByProject, setHiddenByProject] = createSignal(new Map<string, boolean>());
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
  const selectedId = createMemo(() => selected()?.id);

  const when = (at: number) => {
    locale();
    return formatWhen(at, locale().tag);
  };
  const opening = () => props.shell.opening();
  const [retryOpening, setRetryOpening] =
    createSignal<ReturnType<typeof opening>>();
  createEffect(() => {
    const current = opening();
    if (
      !current ||
      current.failed !== undefined ||
      current.projectId !== retryOpening()?.projectId
    )
      setRetryOpening(undefined);
  });
  const newProject = () => {
    const view = props.shell.view();
    return view.kind === "projects" && view.newProject;
  };

  const projectFailure = (
    project: LibraryProject,
    failure: NonNullable<ReturnType<ProjectsPageShell["opening"]>>,
  ) =>
    message(
      failure.requiresEditorUpdate
        ? "projects.failed.updateInstallation"
        : "projects.failed.banner",
      { project: project.name },
    );

  const projectSubtitle = (project: LibraryProject) => {
    const time = projectTime(project);
    const opened =
      time === null
        ? message("projects.time.neverOpened")
        : message("projects.time.opened", { when: when(time) });
    const counts = unsavedPage.value();
    if (!counts)
      return unsavedPage.error()
        ? opened
        : message(time === null ? "projects.time.neverOpenedReading" : "projects.time.openedReading", { when: time === null ? "" : when(time) });
    const count = counts.get(project.id) ?? 0;
    if (count === 0) return opened;
    const unsaved = message(
      count === 1 ? "projects.unsaved.one" : "projects.unsaved.many",
      { count },
    );
    return time === null ? unsaved : message("projects.time.openedUnsaved", { when: when(time), count });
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
          const activeOpening = retryOpening() ?? now;
          if (activeOpening?.projectId === project.id) {
            const pause = props.shell.recovery?.libraryPause();
            entry.state =
              activeOpening.failed !== undefined ? "failed" : "opening";
            entry.detail =
              activeOpening.failed !== undefined
                ? projectFailure(project, activeOpening)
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

  const [dialog, setDialog] = createSignal<
    "rename" | "delete" | "setup" | "account"
  >();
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
    else await clearProjectBrowserState(project.id);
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

  const outputsHidden = (project: string) =>
    hiddenByProject().get(project) ?? readProjectPageFlag(project, "outputsHidden");
  const toggleOutputs = (project: string) => {
    const hidden = !outputsHidden(project);
    setHiddenByProject((current) => new Map(current).set(project, hidden));
    writeProjectPageFlag(project, "outputsHidden", hidden);
  };

  const detail = (project: () => LibraryProject) => {
    const id = project().id;
    const authority = createMemo(() => {
      readIdentity()();
      const current = source();
      return current.readIdentity?.() ?? { owner: current, key: "" };
    });
    const [documentPages, setDocumentPages] = createSignal<
      (ReturnType<typeof createPageLoad<WorkflowDocument | undefined>> & {
        refresh: () => Promise<void>;
      })[]
    >([]);
    const detailPage = <T,>(
      kind: string,
      work: (current: ProjectsSource, id: string) => Promise<T>,
      failed: string,
      domain: "project" | "project-detail" = "project-detail",
    ) => {
      const page = createPageLoad<T>();
      const request = createMemo(() => {
        const current = source();
        const identity = authority();
        return dataRead(
          identity.owner,
          domain,
          [id, identity.key, kind],
          async () => {
            try {
              return await read(() => work(current, id));
            } catch (error) {
              throw pageLoadFailure(error, message(failed));
            }
          },
          { shared: true, retainOnFailure: false },
        );
      });
      const refresh = (explicit = true) => {
        if (explicit && kind === "outputs") {
          const identity = authority();
          dataChanged(identity.owner, [domain], {
            params: [id, identity.key, kind],
            notify: false,
          });
        }
        return page.load(request(), { loading: false });
      };
      createEffect(
        on([request, () => props.shell.recovery?.revision()], (_, previous) => {
          void refresh(previous !== undefined);
        }),
      );
      const value = () => {
        const error = page.error();
        return error instanceof PageLoadError && !error.retryable
          ? undefined
          : page.value();
      };
      return { ...page, value, refresh };
    };
    const workflowPage = detailPage(
      "workflows",
      (current, id) => current.listWorkflows(id),
      "projects.workflows.unreadable",
    );
    const outputPage = detailPage(
      "outputs",
      (current, id) => current.listOutputs(id, OUTPUT_LIMIT),
      "projects.outputs.unreadable",
    );
    const availability = createPageLoad<readonly AssetAvailability[]>();
    const availabilityRead = createMemo(() => {
      const outputs = outputPage.value();
      if (!outputs || outputsHidden(id)) return async () => [];
      const digests = [
        ...new Set(outputs.map(({ asset }) => asset.digest)),
      ].sort();
      const current = source();
      const identity = authority();
      const request = projectAvailabilityRead(
        identity.owner,
        id,
        identity.key,
        digests,
        outputPage.pending(),
        async () => {
          try {
            return await read(() => current.outputAvailability(digests));
          } catch (error) {
            throw pageLoadFailure(
              error,
              message("projects.outputs.availabilityFailed"),
            );
          }
        },
      );
      return request ?? (async () => []);
    });
    const availabilityPage = {
      ...availability,
      refresh: () =>
        availability.load(availabilityRead(), {
          loading: false,
          retainValue: false,
        }),
    };
    createEffect(on(availabilityRead, () => void availabilityPage.refresh()));
    const outputAvailability = createMemo(
      () =>
        new Map(
          availabilityPage
            .value()
            ?.map(({ digest, status }) => [digest, status]),
        ),
    );
    const usagePage = detailPage(
      "usage",
      async (current, id) => ({ usage: await current.usage(id) }),
      "projects.facts.usageFailed",
    );
    const needsPage = detailPage(
      "needs",
      (current, id) => current.needs(id),
      "projects.facts.packsFailed",
    );
    const bindingPage = detailPage(
      "installation",
      (current, id) => current.projectInstallation(id),
      "projects.facts.installationsReadFailed",
      "project",
    );
    const installationDefinitionsKey = createMemo<string | undefined>(() => {
      const found = installations();
      if (found === undefined) return undefined;
      const preference = bindingPage.value();
      if (preference === undefined && !bindingPage.error()) return undefined;
      const root = preference?.root;
      if (typeof root === "string" && root !== "") {
        return found?.installationIds?.get(root) ?? root;
      }
      const openRoot = found?.open?.root;
      return openRoot
        ? (found?.installationIds?.get(openRoot) ?? openRoot)
        : "__default__";
    });
    const provisionalPage = createPageLoad<ProvisionalNodesEntry | null>();
    const customDefinitionsPage = createPageLoad<SchemaResolver | undefined>();
    const definitionsRequest = createMemo(() => {
      readIdentity()();
      const current = source();
      const id = project().id;
      const key = installationDefinitionsKey();
      if (key === undefined) return undefined;
      if (current.provisionalNodesRead !== undefined) {
        const baseRead = current.provisionalNodesRead(id, key);
        return {
          kind: "provisional" as const,
          read: Object.assign(
            async () => {
              try {
                return await read(() => baseRead());
              } catch (error) {
                throw pageLoadFailure(
                  error,
                  message("projects.workflows.unreadable"),
                );
              }
            },
            { retained: baseRead.retained, versioned: true as const },
          ),
        };
      }
      const identity = current.readIdentity?.() ?? { owner: current, key: "" };
      const params = [identity.key, key];
      return {
        kind: "custom" as const,
        owner: identity.owner,
        params,
        read: dataRead<SchemaResolver | undefined>(
          identity.owner,
          "project-definitions",
          params,
          async () => {
            try {
              return await read(() => current.definitions(id));
            } catch (error) {
              throw pageLoadFailure(
                error,
                message("projects.workflows.unreadable"),
              );
            }
          },
          { versioned: true, live: false },
        ),
      };
    });
    const loadDefinitions = (force = false) => {
      const next = definitionsRequest();
      if (next === undefined) return Promise.resolve();
      if (next.kind === "provisional") {
        return provisionalPage.load(next.read, { loading: false });
      }
      if (force) {
        dataChanged(next.owner, ["project-definitions"], {
          params: next.params,
          notify: false,
        });
      }
      return customDefinitionsPage.load(next.read, { loading: false });
    };
    const refreshDefinitions = () => loadDefinitions(true);
    createEffect(
      on(definitionsRequest, (next) => {
        if (next !== undefined) void loadDefinitions(false);
      }),
    );
    const definitionsPage = {
      value: (): SchemaResolver | undefined =>
        source().provisionalNodesRead !== undefined
          ? provisionalPage.value()?.registry.resolve
          : customDefinitionsPage.value(),
      error: () =>
        source().provisionalNodesRead !== undefined
          ? provisionalPage.error()
          : customDefinitionsPage.error(),
      pending: () =>
        source().provisionalNodesRead !== undefined
          ? provisionalPage.pending()
          : customDefinitionsPage.pending(),
      refresh: refreshDefinitions,
    };
    createEffect(
      on(
        () => props.shell.recovery?.revision(),
        () => {
          void refreshDefinitions();
        },
        { defer: true },
      ),
    );
    const workflows = () => workflowPage.value();
    const outputs = () => outputPage.value();
    const usage = () => usagePage.value()?.usage;
    const definitions = () => definitionsPage.value();
    const problem = (
      page: {
        error: () => Error | undefined;
        pending: () => boolean;
        refresh: () => Promise<void>;
      },
      reserve = false,
    ) => (
      <Show
        when={page.error()}
        fallback={
          reserve ? <ProductInlineProblem message={undefined} /> : undefined
        }
      >
        {(error) => (
          <ProductInlineProblem
            message={error().message}
            onRetry={
              error() instanceof PageLoadError &&
              !(error() as PageLoadError).retryable
                ? undefined
                : () => page.refresh()
            }
            retryPending={page.pending()}
          />
        )}
      </Show>
    );
    const packs = createMemo(() => {
      const needs = needsPage.value();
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
            : added.size > 0
              ? message(
                  unchecked > 0
                    ? "projects.packs.atLeastAdded"
                    : count > 0
                      ? "projects.packs.neededAdded"
                      : "projects.packs.noneAdded",
                  { count, added: added.size },
                )
              : value,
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
        <>
          <Show when={packs() || !needsPage.error()}>
            <span data-tooltip-label={packs()?.names || undefined}>
              {packs()?.value ?? message("projects.facts.reading")}
              <Show when={!packs()}><ProductWaitClock /></Show>
              <Show when={packs()?.unchecked}>
                <span class="dinkster-project-fact-detail">
                  {". "}
                  {packs()!.unchecked}
                </span>
              </Show>
            </span>
          </Show>
          {problem(needsPage)}
        </>
      ),
    };
    const here = () =>
      opening()?.projectId === project().id ? opening() : undefined;
    const retryFailure = () =>
      retryOpening()?.projectId === project().id ? retryOpening() : undefined;
    const openFailure = () =>
      retryFailure() ?? (here()?.failed === undefined ? undefined : here());
    const saved = () => installations()?.all.find((row) => row.root === bindingPage.value()?.root);
    const candidate = () => bindingPage.value()?.root === null && bindingPage.value()?.preferredEnvironmentId === null
      ? installations()?.soleRegistered : undefined;
    type Software = LocalInstallationFacts & {
      readonly build: { readonly version: string; readonly channel?: string | null } | null;
    };
    const softwarePage = createPageLoad<Software | undefined>();
    const installation = () => saved() ?? (canAutoSelect(softwarePage.value()) ? candidate() : undefined);
    const alternatives = () => (installations()?.all ?? []).filter((row) => row.root !== installation()?.root);
    const softwareRead = createMemo(() => {
      const root = (saved() ?? candidate())?.root;
      if (!root) return async () => undefined;
      return dataRead<Software | undefined>("", "installation-facts", [root], () =>
        supervisorApi("").installations.facts<Software>(root),
      );
    });
    createEffect(() => {
      void softwarePage.load(softwareRead(), { retainValue: false });
    });
    const noInstallations = () => installations()?.all.length === 0;
    const installationPending = () =>
      !noInstallations() &&
      (installations() === undefined ||
        (candidate() && softwarePage.pending()) ||
        (bindingPage.value() === undefined && !bindingPage.error()));
    const openWorkflow = (workflowId?: string) => {
      // Let Shell recheck automatic choices at open time.
      const target = saved();
      setBannerShown(true);
      if (workflowId === undefined)
        props.shell.openProject(project().id, target, project().name);
      else
        props.shell.openProject(project().id, target, project().name, workflowId);
    };
    const open = () => openWorkflow();
    const retryOpen = () => {
      const failure = here();
      open();
      setRetryOpening(failure);
    };
    const locationFacts = createMemo(() => [
      ...(project().filesFolder || project().folder
        ? [
            {
              label: message("projects.facts.filesFolder"),
              value: (
                <ProductPath
                  value={(project().filesFolder ?? project().folder)!}
                />
              ),
              action: (
                <Show when={installations()?.openFolder}>
                  <ProductButton
                    density="panel"
                    icon={ExternalLink}
                    onClick={(event) => {
                      const anchor = event.currentTarget;
                      folderFailure.clear();
                      props.source
                        .openFolder(project().id)
                        .catch(() =>
                          folderFailure.show(
                            anchor,
                            message("projects.facts.folderFailed"),
                          ),
                        );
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
          <>
            <Show
              when={
                installation() ||
                noInstallations() ||
                (!bindingPage.error() && !installationPage.error())
              }
            >
              <span>
                {installation()?.name ??
                  message(
                    installationPending()
                      ? "projects.facts.reading"
                      : "projects.facts.noInstallation",
                  )}
                <Show when={installationPending()}><ProductWaitClock /></Show>
                <Show when={installation()}>
                  <span class="dinkster-project-fact-detail">
                    {" - "}
                    {message("projects.facts.thisComputer")}
                  </span>
                </Show>
              </span>
            </Show>
            <Show when={!noInstallations()}>{problem(bindingPage)}</Show>
            <Show when={installationPage.error()}>
              <ProductInlineProblem
                message={message("projects.facts.installationsReadFailed")}
                onRetry={() => installationPage.load(installationRead())}
                retryPending={installationPage.pending()}
              />
            </Show>
          </>
        ),
        note: installation()
          ? message("projects.facts.software", {
              version:
                softwarePage.value()?.build?.version ??
                message("projects.facts.versionUnknown"),
              channel:
                softwarePage.value()?.build?.channel ??
                message("projects.facts.channelUnknown"),
            })
          : bindingPage.value()?.preferredEnvironmentId
            ? message("projects.facts.unavailablePreference", {
                id: bindingPage.value()!.preferredEnvironmentId!,
              })
            : undefined,
        action: (
          <>
            <Show
              when={
                bindingPage.value()?.preferredEnvironmentId && !installation()
              }
            >
              <ProductRetryButton
                pending={bindingPage.pending() || installationPage.pending()}
                onClick={() => {
                  void Promise.all([
                    bindingPage.refresh(),
                    installationPage.load(installationRead()),
                  ]);
                }}
              />
            </Show>
            <Show
              when={firstRun()}
              fallback={
                <Show when={!installationPending() && alternatives().length > 0}>
                  <ProductMenu
                    label={message(bindingPage.value()?.preferredEnvironmentId ? "projects.facts.changeSaved" : "projects.facts.saveInstallation")}
                    heading={message("projects.facts.saveScope")}
                    disabled={installationChanging()}
                    items={alternatives().map((row) => ({
                      label: row.name,
                      onSelect: () => void selectInstallation(project(), row.root),
                    }))}
                  />
                </Show>
              }
            >
              <ProductButton
                density="panel"
                intent="add"
                fill="outline"
                onClick={() => setDialog("setup")}
              >
                {message("projects.setup.title")}
              </ProductButton>
            </Show>
          </>
        ),
      },
    ]);
    return (
      <>
        <div class="projects-page-detail">
          <folderFailure.Notice />
          <ProductProjectHeader
            title={project().name}
            subtitle={projectSubtitle(project())}
            actions={
              <Show
                when={here() && here()!.failed === undefined && !retryFailure()}
                fallback={
                  <>
                    <ProductMenu
                      label={message("projects.menu.label")}
                      icon={Ellipsis}
                      iconOnly
                      items={[
                        ...(props.onOpenWindow
                          ? [
                              {
                                label: message("projects.menu.openWindow"),
                                onSelect: () =>
                                  props.onOpenWindow!(project().id),
                              },
                            ]
                          : []),
                        {
                          label: message("projects.menu.rename"),
                          onSelect: () => {
                            setDialog("rename");
                          },
                        },
                        ...(props.accountConnection && project().uid
                          ? [
                              {
                                label: message("projectAccount.title"),
                                onSelect: () => setDialog("account"),
                              },
                            ]
                          : []),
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
                    <Show when={!installationPending() && alternatives().length > 0}>
                      <ProductMenu
                        label={message("projects.action.openWith")}
                        heading={message("projects.action.sessionOnly")}
                        items={alternatives().map((row) => ({
                          label: row.name,
                          onSelect: () => props.shell.openProject(project().id, row, project().name),
                        }))}
                      />
                    </Show>
                    <Show
                      when={openFailure() !== undefined}
                      fallback={
                        <ProductButton
                          icon={FolderOpen}
                          labels={[
                            message("projects.action.tryAgain"),
                            message("projects.action.open"),
                            message("projects.action.opening"),
                          ]}
                          fill="solid"
                          data-testid="projects-open"
                          onClick={open}
                        >
                          {message("projects.action.open")}
                        </ProductButton>
                      }
                    >
                      <Show
                        when={openFailure()?.requiresEditorUpdate}
                        fallback={
                          <ProductRetryButton
                            data-testid="projects-open"
                            pending={retryFailure() !== undefined}
                            onClick={retryOpen}
                          />
                        }
                      >
                        <ProductButton
                          density="panel"
                          icon={
                            retryFailure() === undefined ? RotateCw : undefined
                          }
                          data-testid="projects-open"
                          pending={retryFailure() !== undefined}
                          onClick={retryOpen}
                        >
                          {message("problemFix.checkAgain")}
                        </ProductButton>
                      </Show>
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
            problem={
              <Show when={unsavedPage.error()} fallback={
                <Show when={unsavedPage.pending() && !unsavedPage.value()}><ProductWaitClock /></Show>
              }>
                <ProductInlineProblem
                  message={message("projects.unsaved.failed")}
                  retryPresentation="text"
                  onRetry={() =>
                    unsavedPage.load(unsavedRead(), { loading: false })
                  }
                  retryPending={unsavedPage.pending()}
                />
              </Show>
            }
          />
          <Show
            when={
              openFailure() !== undefined &&
              bannerShown() &&
              !openFailure()?.reportedByLibrary
            }
          >
            <ProductErrorBanner
              onDismiss={() => setBannerShown(false)}
              action={
                openFailure()?.showLog ? (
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
              {projectFailure(project(), openFailure()!)}
            </ProductErrorBanner>
          </Show>
          <Show when={logProject() === project().id}>
            <EngineLogDialog
              baseUrl=""
              onDismiss={() => setLogProject(undefined)}
            />
          </Show>
          <ProductProjectFacts
            label={message("projects.facts.label")}
            columns={[
              locationFacts(),
              [
                packFact,
                {
                  label: message("projects.facts.size"),
                  value: (
                    <>
                      <Show when={usagePage.value() || !usagePage.error()}>
                        <Show
                          when={usage()}
                          fallback={usagePage.value() ? message("projects.packs.unknown") :
                            <>{message("projects.facts.reading")}<ProductWaitClock /></>}
                        >
                          {(value) => (
                            <>
                              {formatByteSize(value().bytes)}
                              <span class="dinkster-project-fact-detail">
                                {" - "}
                                {message("projects.facts.outputs", {
                                  count: value().outputs,
                                })}
                              </span>
                            </>
                          )}
                        </Show>
                      </Show>
                      {problem(usagePage)}
                    </>
                  ),
                },
              ],
            ]}
          />
          <ProductProjectSection
            title={message("projects.workflows.title")}
            asideAfterTitle
            aside={
              <Show when={workflows()?.length}>
                <span class="dinkster-metadata">{workflows()!.length}</span>
              </Show>
            }
          >
            <Show
              when={(workflows()?.length ?? 0) > 0}
              fallback={
                <Show when={!workflowPage.error() || workflows() !== undefined}>
                  <Show
                    when={workflows() !== undefined}
                    fallback={
                      <ProductPanelMessage
                        message={<>{message("projects.workflows.loading")}<ProductWaitClock /></>}
                      />
                    }
                  >
                    <ProductEmptyState
                      title={message(
                        unsavedPage.value() === undefined ||
                          (unsavedPage.value()?.get(project().id) ?? 0) > 0
                          ? "projects.workflows.noSaved"
                          : "projects.workflows.empty",
                      )}
                    />
                  </Show>
                </Show>
              }
            >
              <ProductTileGrid size="wide">
                <For each={workflows()}>
                  {(workflow) => {
                    // Draw saved documents as the minimap does; unreadable documents keep the icon.
                    const documentPage = detailPage(
                      `document:${workflow.digest}`,
                      (current) => current.workflowDocument(workflow.digest),
                      "projects.workflows.unreadable",
                      "project",
                    );
                    setDocumentPages((pages) => [...pages, documentPage]);
                    onCleanup(() =>
                      setDocumentPages((pages) =>
                        pages.filter((page) => page !== documentPage),
                      ),
                    );
                    const document = () => documentPage.value();
                    return (
                      <ProductTile
                        label={workflow.name}
                        caption={workflow.name}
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
                        onClick={() => openWorkflow(workflow.id)}
                      />
                    );
                  }}
                </For>
              </ProductTileGrid>
            </Show>
            {problem(
              {
                error: () =>
                  workflowPage.error() ??
                  definitionsPage.error() ??
                  documentPages()
                    .find((page) => page.error())
                    ?.error(),
                pending: () =>
                  [workflowPage, definitionsPage, ...documentPages()].some(
                    (page) => page.error() && page.pending(),
                  ),
                refresh: async () => {
                  await Promise.all(
                    [workflowPage, definitionsPage, ...documentPages()]
                      .filter((page) => page.error())
                      .map((page) => page.refresh()),
                  );
                },
              },
              true,
            )}
          </ProductProjectSection>
          <Show when={workflows() !== undefined}>
            <ProductProjectSection
              title={message("projects.outputs.title")}
              asideAfterTitle
              aside={
                <Show when={(outputs()?.length ?? 0) > 0}>
                  <Show
                    when={outputsHidden(id)}
                    fallback={
                      <ProductButton
                        density="panel"
                        icon={EyeOff}
                        onClick={() => toggleOutputs(id)}
                      >
                        {message("projects.outputs.hide")}
                      </ProductButton>
                    }
                  >
                    <ProductButton
                      density="panel"
                      icon={Eye}
                      onClick={() => toggleOutputs(id)}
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
                  <Show
                    when={outputs() !== undefined}
                    fallback={
                      <Show when={!outputPage.error()}>
                        <ProductPanelMessage
                          message={<>{message("projects.outputs.loading")}<ProductWaitClock /></>}
                        />
                      </Show>
                    }
                  >
                    <ProductEmptyState
                      title={message("projects.outputs.empty")}
                    />
                  </Show>
                }
              >
                <Show when={!outputsHidden(id)}>
                  <ProductTileGrid size="narrow">
                    <For each={outputs()?.map((output) => output.asset.digest)}>
                      {(digest) => {
                        const output = () => outputs()!.find((output) => output.asset.digest === digest)!;
                        const kind = () => browserMediaKind(output().asset.mediaType);
                        const picture = createMemo<ReturnType<typeof assetThumbnail> | undefined>((previous) => {
                          const asset = source().asset?.(digest);
                          if (!asset) return;
                          if (previous?.key === asset.key) return previous;
                          return outputAvailability().get(digest) === "available"
                            ? assetThumbnail(asset, output().asset.mediaType) : undefined;
                        }, undefined, { equals: (a, b) => a?.key === b?.key });
                        const [pictureFailed, setPictureFailed] = createSignal(false);
                        createEffect(() => { picture()?.key; setPictureFailed(false); });
                        const availability = () =>
                          outputAvailability().get(digest);
                        const missing = () => availability() === "missing";
                        return (
                          <ProductTile
                            label={output().asset.name}
                            disabled={availability() !== "available"}
                            tooltip={
                              missing()
                                ? message("projects.outputs.missing")
                                : availability() === undefined
                                  ? availabilityPage.error()
                                    ? undefined
                                    : message("projects.facts.reading")
                                  : output().asset.name
                            }
                            picture={
                              picture() !== undefined &&
                              kind() &&
                              !pictureFailed() ? (
                                <ViewerImage
                                  image={picture()!}
                                  thumbnail={128}
                                  place="collection"
                                  alt=""
                                  onError={() => setPictureFailed(true)}
                                />
                              ) : undefined
                            }
                            empty={
                              <>
                                <ProductIcon
                                  icon={
                                    kind() === "picture"
                                      ? ImageIcon
                                      : kind() === "video"
                                        ? Film
                                        : kind() === "sound"
                                          ? AudioLines
                                          : File
                                  }
                                />
                                <span>{output().asset.name}</span>
                                <span>
                                  {missing()
                                    ? message("projects.outputs.missing")
                                    : availability() === undefined
                                      ? availabilityPage.error()
                                        ? undefined
                                        : message("projects.facts.reading")
                                      : output().asset.mediaType.split("/")[0]}
                                </span>
                              </>
                            }
                            onClick={open}
                          />
                        );
                      }}
                    </For>
                  </ProductTileGrid>
                </Show>
              </Show>
              {problem(outputPage, true)}
              {problem(availabilityPage, true)}
            </ProductProjectSection>
          </Show>
        </div>
        <Show when={dialog() === "setup" && firstRun()}>
          <ProductDialog
            title={message("projects.setup.title")}
            size="wide"
            growth="down"
            onDismiss={closeDialog}
          >
            {setupInstructions("dialog")}
          </ProductDialog>
        </Show>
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
            unsavedWorkflows={unsavedPage.value()?.get(project().id) ?? 0}
            read={props.source.projectRemoval}
            remove={props.source.deleteProject}
            onDeleted={removed}
            onCancel={closeDialog}
          />
        </Show>
        <Show when={dialog() === "account" && props.accountConnection} keyed>
          {(connection) => (
            <ProjectAccountLink
              connection={connection}
              projectId={id}
              onSignIn={props.onSignIn}
              onClose={closeDialog}
              onSaved={(saved) => {
                void replace(saved);
                closeDialog();
                setNotification({ message: message("projectAccount.saved") });
              }}
            />
          )}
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
    creationInstallations().find((row) => row.root === newInstallation());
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
  createEffect(() => {
    if (newProject()) void refreshTemplates();
  });
  createEffect(
    on(
      () => [readIdentity()(), props.shell.recovery?.revision()],
      () => {
        if (newProject()) void refreshTemplates();
      },
      { defer: true },
    ),
  );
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
      const installationRoot = chosenInstallation()?.root;
      setNewInstallation(installationRoot);
      const attempt = creationAttempt() ?? {
        id: `p-${uuidv4()}`,
        creation: {
          filesFolder: filesFolder(),
          defaultFilesFolder: filesChoice() === undefined,
          startWith,
        },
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
                when={folderChooser.ready() && !folderChooser.available()}
                fallback={
                  <span class="dinkster-project-form-path">
                    <Show when={!folderChooser.error()}>
                      <span
                        data-testid="new-project-files"
                        data-tooltip-label={filesFolder() || undefined}
                      >
                        {filesFolder() || message("projects.new.folderUnknown")}
                      </span>
                    </Show>
                    <folderChooser.Action
                      label={message("projects.facts.change")}
                      icon={Pencil}
                      disabled={creationLocked()}
                      onClick={() => {
                        void chooseFilesFolder();
                      }}
                    />
                  </span>
                }
              >
                <ProductTextInput
                  aria-label={message("projects.facts.filesFolder")}
                  value={filesFolder()}
                  disabled={creationLocked()}
                  onInput={(event) => setFilesChoice(event.currentTarget.value)}
                />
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
              options={[
                { value: "", label: message("projects.facts.chooseBeforeRun") },
                ...creationInstallations().map((row) => ({
                  value: row.root,
                  label: message("projects.installationOnComputer", {
                    name: row.name,
                  }),
                })),
              ]}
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

  const setupInstructions = (surface: "projects" | "dialog" = "projects") => (
    <Show when={firstRun()}>
      <SetupForm
        surface={surface}
        onStatusChange={props.onSetupStatusChange}
        onInstallation={() => void rereadPage()}
      />
    </Show>
  );
  const setup = () => (
    <>
      <div class="projects-page-first-run" data-testid="projects-first-run">
        <Show when={projects() === null}>
          <ProductPanelMessage
            tone="error"
            message={message("projects.unreadable")}
            action={
              <ProductRetryButton
                pending={page.pending()}
                onClick={() => rereadPage()}
              />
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
                <ConnectedProjects local={(props.shell.session ?? sharedShellSession()).connection} projects={live()} />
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
                          <ProductRetryButton
                            pending={page.pending()}
                            onClick={() => rereadPage()}
                          />
                        }
                      />
                    }
                  >
                    <Show when={live()?.length === 0}>
                      <ProductPanelMessage
                        tone="empty"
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
              <Show when={selected()?.id} keyed>
                {(_id) => detail(() => selected()!)}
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
