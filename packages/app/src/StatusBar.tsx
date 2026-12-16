import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import {
  noEngineOpen,
  type MemoryStatus,
  type MountSettings,
} from "@dinkster/client";
import { formatByteProgress, formatByteSize } from "@dinkster/core";
import { SPACED_SLASH } from '@dinkster/core/display-tokens'
import {
  createPageLoad,
  ProductButton as UiProductButton,
  ProductFixesCount,
  ProductRunActivity,
  ProductRunIcon,
  ProductScrollbar,
} from "@dinkster/ui";
import CircleArrowUp from "lucide-solid/icons/circle-arrow-up";
import Workflow from "lucide-solid/icons/workflow";
import Snowflake from "lucide-solid/icons/snowflake";
import Download from "lucide-solid/icons/download";
import Server from "lucide-solid/icons/server";
import TriangleAlert from "lucide-solid/icons/triangle-alert";
import {
  backendConnectionStatus,
  type AppState,
  type Backend,
  type Tab,
} from "./app-state.js";
import {
  executionProgress,
  executionStatusLabel,
} from "./ExecutionActivityCard.js";
import { APP_EDITOR_KIND, GRAPH_EDITOR_KIND } from "./editors.js";
import { executionActivity } from "./execution-activity.js";
import { FrameRateStatus } from "./FrameRateStatus.js";
import { observeMemoryStatus } from "./memory-status.js";
import { graphicsCardName } from "./graphics-card-name.js";
import { Icon } from "./Icon.js";
import { ProductButton } from "./ProductControls.js";
import { useAppMessage } from "./locale.js";
import type { PanelIndicator } from "./panels.js";
import { useSignal } from "./solid-adapter.js";
import type { SetupStatus } from "./SetupForm.js";
import type { HomeRecovery } from "./home-recovery.js";
import { engineMountSettingsRead } from "./engine-reads.js";
import {
  FRONTEND_BUILD,
  installBuildAssetFailureListeners,
} from "./shell-route.js";

interface BackgroundTask {
  readonly key: string;
  readonly backend: string;
  readonly text: string;
}

function BackendTasks(props: {
  readonly app: AppState;
  readonly backend: Backend;
  readonly update: (tasks: readonly BackgroundTask[]) => void;
}) {
  const message = useAppMessage();
  const composition = useSignal(props.backend.composition);
  const supervisor = useSignal(props.backend.supervisor);
  const connection = useSignal(props.backend.connection.status);
  const downloadTasks = useSignal(props.app.modelDownloadTasks);
  const downloads = () =>
    connection() !== "connected"
      ? []
      : (downloadTasks().get(props.backend) ?? []).map((task) => ({
          key: task.key,
          backend: props.backend.label,
          text: task.queued
            ? message("shell.status.downloadWaiting", { name: task.name })
            : task.size > 0
              ? message("shell.status.download", {
                  name: task.name,
                  ...formatByteProgress(task.received, task.size),
                })
              : message("shell.status.downloadReceived", {
                  name: task.name,
                  received: formatByteSize(task.received),
                }),
        }));
  const mountsPage = createPageLoad<MountSettings>();
  createEffect(() => {
    if (connection() !== "connected") return;
    void props.app.modelDownloadsFor(props.backend).refresh();
    if (props.backend.protocol === "dinkster") {
      void mountsPage.load(engineMountSettingsRead(props.backend.connection), {
        loading: false,
      });
    }
  });
  const scans = createMemo((): readonly BackgroundTask[] => {
    if (connection() !== "connected" || mountsPage.error() !== undefined)
      return [];
    const mounts = mountsPage.value()?.mounts ?? [];
    return mounts
      .filter(
        (mount) => mount.state === "pending" || mount.state === "scanning",
      )
      .map((mount) => ({
        key: mount.id,
        backend: props.backend.label,
        text: mount.scanProgress?.waitingForRun
          ? message("shell.status.readingWaiting", { name: mount.id })
          : mount.scanProgress === undefined
            ? message("shell.status.reading", { name: mount.id })
            : message("shell.status.readingProgress", {
                name: mount.id,
                done: mount.scanProgress.filesDone,
                total: mount.scanProgress.filesTotal,
              }),
      }));
  });
  createEffect(() => {
    const progress =
      connection() === "connected"
        ? (supervisor()?.progress ?? composition())
        : undefined;
    props.update([
      ...downloads(),
      ...scans(),
      ...(progress === undefined
        ? []
        : [
            {
              key: "composition",
              backend: props.backend.label,
              text: message("shell.status.composingPacks", {
                done: progress.done,
                total: progress.total,
              }),
            },
          ]),
    ]);
  });
  onCleanup(() => props.update([]));
  return null;
}

function MemoryItem(props: {
  readonly backend: Backend;
  readonly connected: () => boolean;
  readonly open: () => void;
}) {
  const message = useAppMessage();
  const connection = useSignal(props.backend.connection.status);
  const principal = useSignal(props.backend.connection.principalGeneration);
  const [sample, setSample] = createSignal<MemoryStatus>();
  const [received, setReceived] = createSignal(0);
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    principal();
    setSample(undefined);
    setReceived(0);
    untrack(() => {
      const controller = observeMemoryStatus(
        props.backend.connection,
        (status, details, receivedAt) => {
          if (details && sample() !== undefined) return;
          setSample(status);
          setReceived(receivedAt);
          setNow(Date.now());
        },
        () => {},
      );
      const timer = setInterval(() => setNow(Date.now()), 1000);
      onCleanup(() => {
        controller.dispose();
        clearInterval(timer);
      });
    });
  });
  const cards = createMemo(() =>
    Object.entries(sample()?.memoryGovernor ?? {})
      .flatMap(([device, governor]) => {
        const measurement = governor.measured;
        if (
          /^cpu(?:$|:)/.test(device) ||
          measurement === null ||
          measurement.totalBytes <= 0
        )
          return [];
        const used =
          measurement.totalBytes -
          (measurement.driverFreeBytes ?? measurement.freeBytes);
        return [
          {
            device,
            name: graphicsCardName(measurement.gpuName ?? device),
            used,
            total: measurement.totalBytes,
            share: used / measurement.totalBytes,
          },
        ];
      })
      .sort((a, b) => b.share - a.share),
  );
  const stale = () =>
    sample() !== undefined &&
    connection() === "connected" &&
    now() - received() > 6000;
  const label = () =>
    message(stale() ? "shell.status.memorySummaryStale" : "shell.status.memorySummary", {
      cards: cards().map((card) => message("shell.status.memoryCard", {
        name: card.name,
        used: formatByteSize(card.used),
        total: formatByteSize(card.total),
      })).join("; "),
    });
  return (
    <Show
      when={props.connected() && connection() === "connected" && cards()[0]}
    >
      {(card) => (
        <ProductButton
          variant="ghost"
          size="compact"
          class="status-item status-memory"
          data-testid="status-memory"
          data-stale={stale() ? "" : undefined}
          aria-label={label()}
          data-tooltip-label={label()}
          onClick={props.open}
        >
          <span aria-hidden="true">
            {formatByteSize(card().used)}{SPACED_SLASH}{formatByteSize(card().total)}
          </span>
          <svg
            class="status-memory-track"
            viewBox="0 0 100 4"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <rect
              width={Math.max(0, Math.min(1, card().share)) * 100}
              height="4"
            />
          </svg>
        </ProductButton>
      )}
    </Show>
  );
}

export function StatusBar(props: {
  readonly recovery?: HomeRecovery | undefined;
  readonly updating?: (() => boolean) | undefined;
  readonly app: AppState;
  readonly backend: () => Backend;
  readonly tab: () => Tab | undefined;
  readonly problems: () => PanelIndicator | undefined;
  readonly context: () => string | undefined;
  readonly visible: () => boolean;
  readonly placement: () => string | undefined;
  readonly extensions: JSX.Element;
  readonly setupStatus?: () => SetupStatus | undefined;
  readonly openPanel: (id: string) => void;
  readonly openRuns: () => void;
  readonly openAppLog: () => void;
}) {
  const message = useAppMessage();
  const executions = useSignal(props.app.store.executions);
  const backends = useSignal(props.app.backends);
  const backendTick = useSignal(props.app.backendsTick);
  const settings = useSignal(props.app.settings.changed);
  const canvas = useSignal(props.app.canvasBridge);
  const adjustmentNotices = useSignal(props.app.adjustmentNotices);
  // After its cross, the notice leaves only this count until the workflow is saved or closed.
  const adjusted = () => {
    const tab = props.tab();
    const notice =
      tab === undefined ? undefined : adjustmentNotices().get(tab.id);
    if (notice === undefined || !notice.dismissed) return 0;
    return notice.adjustments.reduce(
      (total, adjustment) => total + adjustment.count,
      0,
    );
  };
  const [tasks, setTasks] = createSignal<
    ReadonlyMap<string, readonly BackgroundTask[]>
  >(new Map());
  const allTasks = createMemo(() => [...tasks().values()].flat());
  const workflowTab = () => {
    const tab = props.tab();
    return (
      tab !== undefined &&
      tab.readOnlyDocument === undefined &&
      (tab.editorKind === GRAPH_EDITOR_KIND ||
        tab.editorKind === APP_EDITOR_KIND)
    );
  };
  const enginePending = () => {
    backendTick();
    const tab = props.tab();
    const backend = props.backend();
    const state = backend.supervisor.get()?.state;
    return (
      tab !== undefined &&
      tab.execution === undefined &&
      (state === "starting" ||
        (state === "ready" && props.app.workflowCatalogPending(tab)) ||
        (backend.id === "local" &&
          props.recovery !== undefined &&
          props.recovery.state() !== "ready"))
    );
  };
  const run = createMemo(() => {
    executions();
    const tab = props.tab();
    const own = tab === undefined ? [] : props.app.executionsForTab(tab);
    const running = own.filter((execution) => execution.status === "running");
    return {
      ...executionActivity(own),
      leading: running.length === 1 ? running[0] : undefined,
      frozen: tab?.execution === undefined ? undefined : own[0],
    };
  });
  const busy = () => run().running > 0 || run().waiting > 0;
  const activityLabel = () =>
    message("runs.activity", {
      running: run().running,
      waiting: run().waiting,
    });
  const runWords = () => {
    const frozen = run().frozen;
    if (frozen !== undefined && !busy()) {
      return frozen.status === "completed" &&
        frozen.startedAt !== undefined &&
        frozen.endedAt !== undefined
        ? message("shell.status.completedIn", {
            seconds: Math.round((frozen.endedAt - frozen.startedAt) / 1000),
          })
        : executionStatusLabel(frozen.status).toLocaleLowerCase();
    }
    const progress =
      run().leading === undefined
        ? undefined
        : executionProgress(run().leading!);
    return progress === undefined ? "" : `${Math.round(progress.value * 100)}%`;
  };
  const runTitle = () =>
    props.tab()?.execution !== undefined
      ? message("shell.status.frozen")
      : busy()
        ? props.tab()!.title
        : message("shell.status.idle");
  const runLabel = () =>
    message(props.tab()?.execution === undefined
      ? runWords() === "" ? "shell.status.runLabel" : "shell.status.runLabelProgress"
      : runWords() === "" ? "shell.status.runLabelFrozen" : "shell.status.runLabelFrozenProgress", {
      title: String(props.tab()?.title),
      activity: busy() ? activityLabel() : message("shell.status.noActivity"),
      progress: runWords(),
    });
  const libraryPause = () => {
    backendTick();
    const own = props.backend().supervisor.get()?.libraryPause;
    return props.backend().id === "local"
      ? (props.recovery?.libraryPause() ?? own)
      : own;
  };
  const isUpdating = () =>
    props.backend().id === "local" &&
    (props.updating?.() ?? props.recovery?.updating() ?? false);
  const olderPage = () => {
    backendTick();
    installBuildAssetFailureListeners();
    return props.app.isOlderPage(props.tab());
  };
  const showNewVersion = () => {
    if (isUpdating() || props.backend().id !== "local") return false;
    const served = props.recovery?.frontendBuild();
    if (
      FRONTEND_BUILD !== "development" &&
      served !== undefined &&
      served !== FRONTEND_BUILD
    )
      return true;
    return olderPage();
  };
  const [reloading, setReloading] = createSignal(false);
  const reloadPage = async (): Promise<void> => {
    if (reloading()) return;
    setReloading(true);
    try {
      await props.app.prepareForReload();
    } finally {
      location.reload();
    }
  };
  const connection = () => {
    backendTick();
    if (isUpdating()) return "updating";
    if (
      props.backend().id === "local" &&
      props.recovery &&
      props.recovery.state() !== "ready"
    )
      return props.recovery.state();
    const supervisor = props.backend().supervisor.get();
    if (libraryPause() !== undefined) return "starting";
    if (noEngineOpen(supervisor) || supervisor?.state === "stopped")
      return "no-engine";
    if (supervisor?.state === "starting" || supervisor?.state === "failed")
      return supervisor.state;
    return backendConnectionStatus(props.backend());
  };
  const connectionWords = () => {
    if (isUpdating()) return message("shell.status.updating");
    if (connection() === "restarting")
      return message("shell.status.restarting");
    if (props.backend().id === "local" && props.recovery?.state() === "failed")
      return message("shell.opening.notAnswering");
    const pause = libraryPause();
    if (pause !== undefined)
      return message(
        pause === "moving"
          ? "shell.library.movingWait"
          : "shell.library.updatingWait",
      );
    if (props.setupStatus?.() !== undefined)
      return message(
        props.setupStatus() === "setting-up"
          ? "shell.status.settingUp"
          : "shell.status.notSetUp",
      );
    switch (connection()) {
      case "no-engine":
        return message("shell.engine.notRunning");
      case "starting":
        return message("shell.engine.starting");
      case "failed":
        return message("shell.engine.failed");
      default:
        return message(`shell.status.connection.${connection()}`);
    }
  };
  const backendName = () =>
    props.backend().id === "local"
      ? message("shell.status.local")
      : props.backend().label;
  const connectionLabel = () =>
    isUpdating()
      ? message("shell.status.backendUpdating", { backend: backendName() })
      : message("shell.status.backendConnection", { backend: backendName(), connection: connectionWords() });
  const backgroundLabel = () =>
    allTasks()
      .map((task) => message("shell.status.backendTask", { backend: task.backend, task: task.text }))
      .join("; ");
  let footer!: HTMLElement;
  let row!: HTMLDivElement;
  onMount(() => {
    const fit = () => {
      footer.dataset["compact"] = "0";
      for (
        let level = 1;
        level <= 6 && row.scrollWidth > row.clientWidth;
        level++
      )
        footer.dataset["compact"] = String(level);
    };
    const resize = new ResizeObserver(fit);
    const mutation = new MutationObserver(fit);
    resize.observe(footer);
    mutation.observe(row, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    fit();
    onCleanup(() => {
      resize.disconnect();
      mutation.disconnect();
    });
  });
  return (
    <>
      <For each={backends()}>
        {(backend) => (
          <BackendTasks
            app={props.app}
            backend={backend}
            update={(entries) =>
              setTasks((current) => {
                const next = new Map(current);
                if (entries.length === 0) next.delete(backend.id);
                else next.set(backend.id, entries);
                return next;
              })
            }
          />
        )}
      </For>
      <footer
        ref={footer}
        class="statusbar statusbar-state"
        data-testid="status-bar"
        aria-label={message("shell.applicationStatus")}
        hidden={!props.visible() && props.placement() === undefined}
      >
        <div ref={row} class="status-items">
          <Show when={props.placement()}>
            {(value) => (
              <span class="placement-status" data-testid="placement-status">
                {value()}
              </span>
            )}
          </Show>
          <ProductButton
            icon={Server}
            variant="ghost"
            size="compact"
            class="status-item status-connection"
            data-testid="status-connection"
            data-state={connection()}
            data-recovery={
              !isUpdating() &&
              props.backend().id === "local" &&
              props.recovery?.state() !== "ready"
                ? props.recovery?.state()
                : undefined
            }
            aria-label={connectionLabel()}
            data-tooltip-label={connectionLabel()}
            onClick={() => props.openPanel("backends")}
          >
            <span class="status-connection-dot" aria-hidden="true" />
            <span class="status-connection-name">
              {isUpdating()
                ? message("shell.status.backendUpdating", { backend: backendName() })
                : backendName()}
            </span>
            <Show
              when={
                !isUpdating() &&
                !enginePending() &&
                libraryPause() === undefined &&
                (!props.recovery ||
                  props.recovery.state() === "ready" ||
                  props.backend().id !== "local") &&
                (props.setupStatus?.() !== undefined ||
                  connection() !== "connected")
              }
            >
              <span>{connectionWords()}</span>
            </Show>
          </ProductButton>
          <Show when={!isUpdating() && libraryPause() !== undefined}>
            <span
              class="status-item"
              role="status"
              data-testid={
                libraryPause() !== undefined
                  ? "library-pause-status"
                  : undefined
              }
            >
              {connectionWords()}
            </span>
          </Show>
          <Show
            when={
              workflowTab() &&
              (!enginePending() ||
                isUpdating() ||
                busy() ||
                props.tab()?.execution !== undefined)
            }
          >
            <ProductButton
              variant="ghost"
              size="compact"
              class="status-item"
              data-testid="status-run"
              aria-label={runLabel()}
              data-tooltip-label={runLabel()}
              onClick={props.openRuns}
            >
              <Show when={props.tab()?.execution !== undefined}>
                <Icon icon={Snowflake} />
                <span>
                  {message(
                    run().frozen !== undefined && !busy() && runWords() !== ""
                      ? "shell.status.frozenEnded"
                      : "shell.status.frozen",
                  )}
                </span>
              </Show>
              <Show
                when={busy()}
                fallback={
                  <Show when={props.tab()?.execution === undefined}>
                    <ProductRunIcon icon={Workflow} />
                  </Show>
                }
              >
                <ProductRunActivity
                  running={run().running}
                  waiting={run().waiting}
                  label={activityLabel()}
                />
              </Show>
              <Show when={props.tab()?.execution === undefined}>
                <span classList={{ "status-run-title": busy() }}>
                  {runTitle()}
                </span>
              </Show>
              <Show when={runWords()}>{(words) => <span>{words()}</span>}</Show>
            </ProductButton>
          </Show>
          <Show when={props.problems()}>
            {(problem) => (
              <ProductButton
                icon={TriangleAlert}
                variant="ghost"
                size="compact"
                class="status-item status-problems"
                data-testid="status-problems"
                data-severity={problem().severity}
                aria-label={problem().label}
                data-tooltip-label={problem().label}
                onClick={() => props.openPanel("problems")}
              >
                {message("shell.status.problemCount", {
                  count: problem().count,
                })}
              </ProductButton>
            )}
          </Show>
          <Show when={showNewVersion()}>
            <span
              class="status-item status-new-version"
              data-testid="status-new-version"
            >
              <Icon icon={CircleArrowUp} />
              <span>{message("shell.status.newVersion")}</span>
              <UiProductButton
                intent="neutral"
                pending={reloading()}
                onClick={() => void reloadPage()}
              >
                {message("shell.status.reload")}
              </UiProductButton>
            </span>
          </Show>
          <Show when={adjusted() > 0}>
            <span
              class="status-item status-adjusted"
              data-testid="status-adjusted"
            >
              <ProductFixesCount
                size="compact"
                count={adjusted()}
                label={message("fixesNotice.count", { count: adjusted() })}
                onOpen={() => props.app.reopenAdjustmentNotice(props.tab()!.id)}
              />
            </span>
          </Show>
          <Show when={allTasks().length > 0}>
            <ProductButton
              variant="ghost"
              size="compact"
              class="status-item"
              data-testid="status-background"
              aria-label={backgroundLabel()}
              data-tooltip-label={backgroundLabel()}
              onClick={props.openAppLog}
            >
              <Icon icon={Download} />
              <span class="status-background-description">
                {allTasks().length === 1
                  ? allTasks()[0]!.text
                  : message("shell.status.tasks", { count: allTasks().length })}
              </span>
              <span class="status-background-count" aria-hidden="true">
                {allTasks().length}
              </span>
            </ProductButton>
          </Show>
          <Show
            when={
              (backendTick(),
              !isUpdating() &&
                !olderPage() &&
                props.setupStatus?.() === undefined &&
                !["no-engine", "starting", "failed"].includes(connection()) &&
                props.backend().connection.status.get() === "connected" &&
                props.backend().schemaState.get().status === "error")
            }
          >
            <ProductButton
              variant="ghost"
              size="compact"
              class="status-item"
              data-testid="status-catalog"
              onClick={() => props.openPanel("backends")}
            >
              {message("shell.status.nodesNotLoaded")}
            </ProductButton>
          </Show>
          <span class="status-extensions" data-testid="status-trailing">
            {props.extensions}
          </span>
          <span class="status-context">
            <Show when={props.context()}>
              {(context) => (
                <span data-testid="status-workflow-context">{context()}</span>
              )}
            </Show>
            <Show
              when={
                (settings(),
                props.visible() &&
                  props.app.settings.get<boolean>("diagnostics.frameRate"))
              }
            >
              <FrameRateStatus onFrame={canvas()?.onFrame} />
            </Show>
          </span>
          <Show when={props.backend()} keyed>
            {(backend) => (
              <MemoryItem
                backend={backend}
                connected={() => connection() === "connected"}
                open={() => props.openPanel("memory")}
              />
            )}
          </Show>
        </div>
      </footer>
      <ProductScrollbar />
    </>
  );
}
