import {
  createEffect,
  createMemo,
  createSignal as createSolidSignal,
  For,
  onCleanup,
  onMount,
  Show,
  type Accessor,
  type JSX,
} from "solid-js";
import {
  copyText,
  createPageLoad,
  ProductDisclosure,
  ProductIcon,
  ProductImageUnavailable,
  ProductSegmented,
} from "@dinkster/ui";
import {
  asPromptId,
  diag,
  documentIdentityOf,
  documentResolver,
  executionKey,
  nodeStatesFromDinksterJob,
  parseDinksterRuntimePath,
  t,
  type CollectionEntry,
  type CollectionSource,
  type MessageParams,
} from "@dinkster/core";
import {
  fetchMediaBlob,
  type DinksterValuesClient,
  type ExecutionState,
  type ExecutionStatus,
  type PrincipalSummary,
} from "@dinkster/client";
import { failureMessage } from "./request-failure.js";
import { backendAuthority } from "./engine-reads.js";
import { dataRead } from "./data-invalidation.js";
import {
  LIBRARY_SCOPE,
  type AppState,
  type Backend,
  type Tab,
} from "./app-state.js";
import { LogPanel } from "./LogPanel.js";
import {
  formatCollectionDate,
  historyRunOfEntry,
  runIdOfEntry,
} from "./collections.js";
import {
  ExecutionOpenButton,
  executionProgress,
  executionStatusLabel,
} from "./ExecutionActivityCard.js";
import { runAttributionLabel, type RunAttribution } from "./run-attribution.js";
import { CollectionPanel } from "./CollectionPanel.js";
import { resolveNodeOccurrence } from "./problem-display.js";
import { ProductButton } from "./ProductControls.js";
import type { ShellNavigation } from "./Shell.js";
import { ProductEmptyState } from "./ProductSurfaces.js";
import { useSignal } from "./solid-adapter.js";
import { activateProblem } from "./ProblemsPanel.js";
import { stoppedRepeats } from "./region-iteration.js";
import { activeProjectId } from "./projects.js";
import { appDiagnostic, useAppMessage } from "./locale.js";
import {
  ChosenRun,
  RunDetails,
  RunRow,
  RunSection,
  placeInLine,
  runAge,
  runIsPending,
  tookText,
  useNow,
  type ChosenRunFact,
} from "./RunControls.js";
import {
  ExecutedImageViewer,
  ViewerImage,
  executionOutputProvenance,
  type ExecutionOutputProvenance,
} from "./ExecutedImageViewer.js";
import {
  executedFiles,
  executedImageInventory,
  executedImageLabel,
  executedMediaItems,
  isPlayableMedia,
  type ExecutedImage,
} from "./executed-image-inventory.js";
import {
  ExecutionSquare,
  RunSquare,
  fileIcon,
  runStatusIcon,
} from "./RunThumbnail.js";

type Read<T extends { get(): unknown }> = Accessor<ReturnType<T["get"]>>;

/** What the Runs and Logs panels read from the shell. */
export type RunsViewHost = {
  readonly app: AppState;
  readonly props: {
    readonly projectOpening?: boolean;
    readonly shell?: Pick<ShellNavigation, "showProjects">;
  };
  readonly message: (key: string, params?: MessageParams) => string;
  readonly executions: Read<AppState["store"]["executions"]>;
  readonly tabs: Read<AppState["tabs"]>;
  readonly overlayPins: Read<AppState["overlayPins"]>;
  readonly backends: Read<AppState["backends"]>;
  readonly backendsTick: Read<AppState["backendsTick"]>;
  readonly activeTabId: Read<AppState["activeTabId"]>;
  readonly activeTab: () => Tab | undefined;
  readonly activeExecution: () => ExecutionState | undefined;
  readonly activeBackend: () => Backend;
  readonly multiBackend: () => boolean;
  readonly runsVisible: Accessor<boolean>;
  readonly storedRuns: CollectionSource;
  readonly browserHistory: CollectionSource;
  readonly libraryTick: () => number;
  readonly libraryEntryAction: (
    sourceId: string,
    entry: CollectionEntry,
    actionId: string,
    value?: string,
  ) => void | Promise<boolean | void>;
  readonly librarySourceAction: (
    sourceId: string,
    actionId: string,
    owner?: string,
  ) => void;
};

/**
 * The Runs panel and the Logs panel, with the run they share: the one chosen
 * in Runs is the one whose log Logs shows.
 */
export function createRunsView(host: RunsViewHost) {
  const {
    app,
    props,
    message,
    executions,
    tabs,
    overlayPins,
    backends,
    backendsTick,
    activeTabId,
    activeTab,
    activeExecution,
    activeBackend,
    multiBackend,
    storedRuns,
    browserHistory,
    libraryTick,
    libraryEntryAction,
    librarySourceAction,
  } = host;
  const logs = useSignal(app.logs);
  const logsDropped = useSignal(app.logsDropped);
  const [runScope, setRunScope] = createSolidSignal("workflow");
  const [selectedRunKey, setSelectedRunKey] = createSolidSignal<string>();
  const [selectedStoredRun, setSelectedStoredRun] =
    createSolidSignal<ExecutionState>();
  createEffect(() => {
    activeTabId();
    setSelectedRunKey(undefined);
    setSelectedStoredRun(undefined);
  });
  const selectedRun = (): ExecutionState | undefined =>
    selectedRunKey() === undefined
      ? activeExecution()
      : (executions().get(selectedRunKey()!) ??
        (selectedStoredRun()?.key === selectedRunKey()
          ? selectedStoredRun()
          : undefined));
  const hiddenHistoryExecutions = useSignal(app.hiddenHistoryExecutions);
  const workflowExecutions = (): readonly ExecutionState[] => {
    executions();
    const tab = activeTab();
    return tab
      ? app
          .executionsForTab(tab)
          .filter((execution) => !hiddenHistoryExecutions().has(execution.key))
      : [];
  };

  /** The live tab an execution's lineage belongs to, if it is open. */
  const liveTabOf = (exec: ExecutionState): Tab | undefined => {
    tabs();
    const lineage = exec.artifact?.snapshot.lineage;
    return lineage ? app.liveTabFor(lineage) : undefined;
  };

  /**
   * How this row relates to its live tab's overlay: 'pinned' when explicitly
   * pinned, 'latest' when it is what follow-latest resolves to, undefined
   * when another run overlays that tab (or no live tab is open).
   */
  const overlayRoleOf = (
    exec: ExecutionState,
  ): "pinned" | "latest" | undefined => {
    executions();
    overlayPins();
    const live = liveTabOf(exec);
    if (!live) return undefined;
    const shown = app.executionForTab(live);
    if (!shown || executionKey(shown.ref) !== executionKey(exec.ref))
      return undefined;
    return app.overlayModeForTab(live);
  };

  /**
   * Executions grouped per backend, in backends order (removed backends'
   * leftover runs trail in a "(disconnected)" group). Single-backend: one
   * unlabeled group - none of the multi-backend chrome renders.
   */
  const executionGroups = (): {
    backend?: Backend;
    id: string;
    execs: ExecutionState[];
  }[] => {
    backendsTick();
    const byConnection = new Map<string, ExecutionState[]>();
    for (const exec of workflowExecutions()) {
      const list = byConnection.get(exec.ref.connection) ?? [];
      list.push(exec);
      byConnection.set(exec.ref.connection, list);
    }
    const groups: { backend?: Backend; id: string; execs: ExecutionState[] }[] =
      [];
    for (const backend of backends()) {
      const execs = byConnection.get(backend.id);
      byConnection.delete(backend.id);
      if (execs || backends().length === 1)
        groups.push({ backend, id: backend.id, execs: execs ?? [] });
    }
    for (const [id, execs] of byConnection) groups.push({ id, execs });
    return groups;
  };
  const cancelling = useSignal(app.cancellingExecutions);
  const createAttributionLabel = (
    attribution: Accessor<RunAttribution>,
    connection: Accessor<string | undefined>,
    visible: Accessor<boolean>,
  ) => {
    const backend = createMemo(() => {
      if (!visible() || !host.runsVisible()) return undefined;
      const identity = attribution();
      if (
        identity.principalId === undefined ||
        (identity.principalId === "local" && identity.kind !== "agent")
      )
        return undefined;
      const owner = backends().find((entry) => entry.id === connection());
      return owner?.protocol === "dinkster" ? owner : undefined;
    });
    const generation = createMemo(() => {
      const owner = backend();
      return owner
        ? useSignal(owner.connection.principalGeneration)
        : undefined;
    });
    const page = createMemo(() => {
      const owner = backend();
      const principal = generation()?.();
      if (owner === undefined || principal === undefined) return undefined;
      const page = createPageLoad<readonly PrincipalSummary[]>();
      createEffect(() => {
        void page.load(
          dataRead(
            owner.connection,
            "principals",
            [principal],
            () => owner.connection.api.identity.principals(),
            { retainOnFailure: false },
          ),
          { retainValue: false },
        );
      });
      return page;
    });
    return () => {
      const read = page();
      return runAttributionLabel(
        attribution(),
        read === undefined || read.pending() || read.error()
          ? []
          : (read.value() ?? []),
        message,
      );
    };
  };
  // A run is named by the workflow it was queued under, so renaming its tab later leaves the run's row alone.
  const runName = (execution: ExecutionState): string =>
    execution.workflowName ?? app.tabTitleFor(execution.ref);
  const executionFacts = (
    execution: ExecutionState,
    attribution: string | undefined,
  ): ChosenRunFact[] => {
    const nodes = Object.values(execution.nodes);
    const progress =
      execution.status === "running" ? executionProgress(execution) : undefined;
    backendsTick();
    const backend =
      backends().length > 1
        ? app.backendFor(execution.ref.connection)
        : undefined;
    return [
      ...(execution.startedAt === undefined
        ? []
        : [
            {
              label: message("runs.chosen.started"),
              text: formatCollectionDate(execution.startedAt),
            },
          ]),
      ...(execution.startedAt === undefined || execution.endedAt === undefined
        ? []
        : [
            {
              label: message("runs.chosen.took"),
              text: tookText((execution.endedAt - execution.startedAt) / 1000),
            },
          ]),
      ...(progress === undefined
        ? []
        : [
            {
              label: message("runs.chosen.nodes"),
              text: message("runs.chosen.nodesProgress", {
                done: progress.finished,
                total: progress.total,
              }),
            },
          ]),
      ...(execution.status === "completed" && nodes.length > 0
        ? [
            {
              label: message("runs.chosen.nodes"),
              text: message("runs.chosen.nodesText", {
                ran: nodes.filter((node) => node.state === "done").length,
                cached: nodes.filter((node) => node.state === "cached").length,
              }),
            },
          ]
        : []),
      ...(execution.artifact?.scope.kind === "partial"
        ? [
            {
              label: message("runs.chosen.scope"),
              text: message("runs.chosen.partial"),
            },
          ]
        : []),
      ...(backend === undefined
        ? []
        : [{ label: message("runs.chosen.backend"), text: backend.label }]),
      ...(attribution === undefined
        ? []
        : [{ label: message("runs.chosen.submittedBy"), text: attribution }]),
    ];
  };
  const ExecutionRow = (p: {
    exec: ExecutionState;
    all: readonly ExecutionState[];
  }) => {
    const live = () => liveTabOf(p.exec);
    const pending = createMemo(() => runIsPending(p.exec));
    // A finished run shows its outputs while it is the chosen run; a running or
    // queued one only once its name is pressed, so the list stays one line each.
    const selected = () =>
      selectedRunKey() === p.exec.key ||
      (selectedRunKey() === undefined &&
        !runIsPending(p.exec) &&
        selectedRun()?.key === p.exec.key);
    const [detailsOpen, setDetailsOpen] = createSolidSignal(false);
    const attribution = createAttributionLabel(
      () => p.exec.submittedBy ?? {},
      () => p.exec.ref.connection,
      () => selected() && detailsOpen(),
    );
    // No button goes beside a finished run's menu here, so the menu sits at the end of the title line.
    const [menuMount, setMenuMount] = createSolidSignal<HTMLElement>();
    const reason = (): string | undefined =>
      p.exec.status === "error"
        ? message("runs.outputs.failed")
        : undefined;
    const copyDetails = () => copyText(JSON.stringify(p.exec, null, 2));
    const pin = () => {
      const tab = live();
      if (!tab) return;
      if (overlayRoleOf(p.exec) === "pinned") app.followLatestExecution(tab.id);
      else app.pinExecutionOverlay(tab.id, p.exec.ref);
    };
    return (
      <RunRow
        entry={p.exec}
        name={runName(p.exec)}
        workflow={runName(p.exec)}
        statusInNote
        all={p.all}
        testId="execution-row"
        nodeTitle={runtimeNodeTitle}
        unconfirmed={app.store.isUnconfirmed(p.exec.ref)}
        cancelling={cancelling().has(executionKey(p.exec.ref))}
        onCancel={() => {
          void app.cancelExecution(p.exec.ref);
        }}
        onOpen={() => {
          void app.openExecutionView(p.exec.ref);
        }}
        thumbnail={
          <Show when={!pending()}>
            <ExecutionSquare
              execution={p.exec}
              assetUrl={(digest) =>
                app.assetUrlForExecution(p.exec.ref, digest)
              }
              values={(backendsTick(), app.valuesForExecution(p.exec.ref))}
            />
          </Show>
        }
        selected={selected()}
        lineEnd={
          <Show when={selected() && !runIsPending(p.exec)}>
            <span class="run-row-menu" ref={setMenuMount} />
          </Show>
        }
        onSelect={() =>
          setSelectedRunKey(
            selected() && selectedRunKey() === p.exec.key
              ? undefined
              : p.exec.key,
          )
        }
      >
        <Show when={selected()}>
          <StoppedRepeats execution={p.exec} />
          <Outputs
            app={app}
            execution={p.exec}
            chosen={
              <Show
                when={pending()}
                fallback={
                  <ChosenRun
                    name={runName(p.exec)}
                    reason={reason()}
                    facts={executionFacts(p.exec, attribution())}
                    detailsOpen={detailsOpen()}
                    onDetails={setDetailsOpen}
                    pinned={overlayRoleOf(p.exec) === "pinned"}
                    onPin={live() ? pin : undefined}
                    menuMount={menuMount()}
                    onCopyDetails={copyDetails}
                  />
                }
              >
                <ProductDisclosure
                  surface="runs"
                  title={message("runs.details")}
                  open={detailsOpen()}
                  onClick={(event) => event.stopPropagation()}
                  onToggle={(open) => setDetailsOpen(open)}
                >
                  <RunDetails
                    facts={executionFacts(p.exec, attribution())}
                    pinned={overlayRoleOf(p.exec) === "pinned"}
                    onPin={live() ? pin : undefined}
                    onCopyDetails={copyDetails}
                  />
                </ProductDisclosure>
              </Show>
            }
          />
        </Show>
      </RunRow>
    );
  };

  const RunList = (p: {
    runs: readonly ExecutionState[];
    all: readonly ExecutionState[];
  }) => (
    <For each={p.runs.map((run) => run.key)}>
      {(key) => (
        <Show when={executions().get(key)}>
          {(execution) => <ExecutionRow exec={execution()} all={p.all} />}
        </Show>
      )}
    </For>
  );
  /**
   * Best-effort display title for a runtime node id: resolve through compile
   * provenance (region iteration suffixes and inner path segments included)
   * to the document node and use its title. Falls back to the raw runtime id
   * (foreign runs, unresolvable occurrences).
   */
  const runtimeNodeTitle = (
    exec: ExecutionState,
    runtimeId: string,
  ): string => {
    const identity = documentIdentityOf(
      runtimeId,
      exec.artifact?.provenance.toSource,
    );
    const tab = liveTabOf(exec) ?? activeTab();
    const doc = exec.artifact?.snapshot ?? tab?.store.doc;
    if (identity === undefined || tab === undefined || doc === undefined)
      return runtimeId;
    const resolved = resolveNodeOccurrence(doc, identity.occurrence);
    const node =
      resolved === undefined
        ? undefined
        : doc.graphs[resolved.graphId]?.nodes[resolved.nodeId];
    if (node === undefined) return runtimeId;
    const registry = app.registryForTab(tab);
    const name =
      node.title ||
      (registry
        ? documentResolver(doc, registry.resolve)(node.type)?.displayName
        : undefined);
    return name !== undefined && name !== "" && name !== runtimeId
      ? name
      : runtimeId;
  };
  /** Focus a log row's node on canvas through the diagnostic focus path. */
  const focusRuntimeNode = (exec: ExecutionState, runtimeId: string): void => {
    const identity = documentIdentityOf(
      runtimeId,
      exec.artifact?.provenance.toSource,
    );
    if (identity === undefined) return;
    activateProblem(
      app,
      diag(
        "info",
        "runtime",
        "execution-log.focus",
        message("problems.action.showOnCanvas"),
        {
          anchor: { execution: exec.ref, occurrence: identity.occurrence },
        },
      ),
    );
  };
  const StoppedRepeats = (p: { execution: ExecutionState }) => (
    <For each={stoppedRepeats(p.execution)}>
      {(repeat) => (
        <ProductButton
          variant="ghost"
          size="compact"
          onClick={async (event) => {
            event.stopPropagation();
            app.selectRegionIteration(
              p.execution,
              repeat.runtimeId,
              repeat.index,
            );
            if (await app.openExecutionView(p.execution.ref))
              focusRuntimeNode(p.execution, repeat.runtimeId);
          }}
        >
          {message("repeatHistory.stopped", {
            name:
              runtimeNodeTitle(p.execution, repeat.runtimeId) ===
              repeat.runtimeId
                ? message("canvas.hover.region.repeatTitle")
                : runtimeNodeTitle(p.execution, repeat.runtimeId),
            index: repeat.index + 1,
            count: repeat.count,
          })}
        </ProductButton>
      )}
    </For>
  );
  const executionLogFocus = useSignal(app.executionLogFocus);
  const [appLogRequest, setAppLogRequest] = createSolidSignal<number>();
  const LogsBody = () => (
    <LogPanel
      entries={logs}
      appScopeRequest={appLogRequest}
      dropped={logsDropped}
      onClear={() => app.clearLogs()}
      executions={() => {
        executions();
        return app.executionList();
      }}
      active={selectedRun}
      nodeTitle={runtimeNodeTitle}
      onFocusNode={focusRuntimeNode}
      {...(props.shell === undefined
        ? {}
        : {
            onShowProjects: () => {
              app.flushPersistTabs(true);
              props.shell?.showProjects();
            },
          })}
      canFocusNode={(exec, id) => {
        const tab = liveTabOf(exec);
        const identity = documentIdentityOf(
          id,
          exec.artifact?.provenance.toSource,
        );
        return (
          tab !== undefined &&
          identity !== undefined &&
          resolveNodeOccurrence(tab.store.doc, identity.occurrence) !==
            undefined
        );
      }}
      filterRequest={executionLogFocus}
      onFilterApplied={(token) => app.consumeExecutionLogFocus(token)}
    />
  );
  const storedExecution = (
    entry: CollectionEntry,
  ): ExecutionState | undefined => {
    executions();
    return app
      .executionList()
      .find((execution) =>
        entry.owner === undefined
          ? execution.key === entry.id
          : execution.ref.connection === entry.owner &&
            execution.jobRef === runIdOfEntry(entry),
      );
  };
  const StoredRun = (p: {
    entry: CollectionEntry;
    selected: () => boolean;
    canDelete: boolean;
  }) => {
    const [loaded, setLoaded] = createSolidSignal<{
      execution: ExecutionState;
      values: DinksterValuesClient;
    }>();
    const [loadError, setLoadError] = createSolidSignal<string>();
    const [loading, setLoading] = createSolidSignal(false);
    const [settled, setSettled] = createSolidSignal(false);
    let requested = false;
    let alive = true;
    let unsubscribe: (() => void) | undefined;
    onCleanup(() => {
      alive = false;
      unsubscribe?.();
    });
    const load = async (): Promise<void> => {
      const entry = p.entry;
      const backend = app.backends
        .get()
        .find((candidate) => candidate.id === entry.owner);
      if (backend?.protocol !== "dinkster") return;
      const project = activeProjectId();
      let connectionChanged = false;
      unsubscribe = backend.connection.status.subscribe(() => {
        connectionChanged = true;
      });
      const current = () =>
        alive &&
        !connectionChanged &&
        p.entry.id === entry.id &&
        p.entry.owner === entry.owner &&
        activeProjectId() === project &&
        app.backends.get().includes(backend);
      setLoading(true);
      try {
        const runId = runIdOfEntry(entry);
        const run = await backend.connection.getHistoryRun(
          runId,
          LIBRARY_SCOPE,
        );
        if (!current()) return;
        if (
          run === undefined ||
          run.scope !== LIBRARY_SCOPE ||
          run.jobRef !== runId
        )
          throw new Error("Stored run is no longer available");
        const job = await backend.connection.fetchHistoryJob(run);
        if (!current()) return;
        if (job === undefined) {
          // An interrupted run never finished, so the engine kept no outputs to load; its reason line says so.
          if (run.state === "interrupted") return;
          throw new Error("Retained outputs are no longer available");
        }
        if (job.state === "queued" || job.state === "running")
          throw new Error("Stored run is no longer terminal");
        const rawOutputs = job.outputs;
        if (
          rawOutputs !== undefined &&
          (typeof rawOutputs !== "object" ||
            rawOutputs === null ||
            Array.isArray(rawOutputs) ||
            !Object.values(rawOutputs).every(
              (outputs) =>
                typeof outputs === "object" &&
                outputs !== null &&
                !Array.isArray(outputs),
            ))
        ) {
          throw new Error("Stored run outputs are malformed");
        }
        const execution: ExecutionState = {
          ref: { connection: backend.id, prompt: asPromptId(run.jobId) },
          key: JSON.stringify([backend.id, run.clientId, run.jobId, runId]),
          status: run.state === "failed" ? "error" : run.state,
          nodes: nodeStatesFromDinksterJob(job),
          blockedNodes: {},
          expandedNodes: {},
          regions: {},
          outputs: (rawOutputs as ExecutionState["outputs"]) ?? {},
          artifacts: job.artifacts ?? [],
          artifactsHydrated: true,
          previews: {},
          activities: [],
          logs: [],
          logsDropped: 0,
          errors:
            run.error?.message === undefined
              ? []
              : [appDiagnostic("error", "runtime", "history.failed", "runs.outputs.failed", {}, { data: { detail: run.error.message } })],
          jobRef: runId,
          ...(run.sourceDocument === undefined
            ? {}
            : { sourceDocument: run.sourceDocument }),
          ...(run.workflowName === undefined
            ? {}
            : { workflowName: run.workflowName }),
          queuedAt: run.submittedAt * 1000,
          endedAt: run.finishedAt * 1000,
        };
        const values = backend.connection.historyValues(run);
        setLoaded({ execution, values });
      } catch (error) {
        if (alive)
          setLoadError(failureMessage(error, message("runs.loadError")));
      } finally {
        if (alive) {
          setLoading(false);
          setSettled(true);
        }
      }
    };
    createEffect(() => {
      if (!p.selected()) return;
      const known = storedExecution(p.entry);
      const inspected = loaded()?.execution;
      setSelectedStoredRun(known === undefined ? inspected : undefined);
      setSelectedRunKey(known?.key ?? inspected?.key ?? p.entry.id);
      if (known === undefined && !requested) {
        requested = true;
        void load();
      }
    });
    const thumbnail = () => {
      backendsTick();
      const asset = historyRunOfEntry(p.entry)?.thumbnail;
      const backend = app.backends
        .get()
        .find((candidate) => candidate.id === p.entry.owner);
      return asset !== undefined && backend?.protocol === "dinkster"
        ? {
            url: backend.connection.assetUrl(asset.digest),
            mediaType: asset.mediaType,
          }
        : undefined;
    };
    const known = () => storedExecution(p.entry);
    const record = () => historyRunOfEntry(p.entry);
    const storedStatus = (): ExecutionStatus => {
      const state = record()?.state;
      return state === undefined
        ? (known()?.status ?? "completed")
        : state === "failed"
          ? "error"
          : state;
    };
    // The square counts and shows what the run made, so a stored run loads its job once it scrolls into view.
    let square!: HTMLSpanElement;
    onMount(() => {
      if (typeof IntersectionObserver === "undefined") return;
      const observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        if (storedExecution(p.entry) === undefined && !requested) {
          requested = true;
          void load();
        }
      });
      observer.observe(square);
      onCleanup(() => observer.disconnect());
    });
    const now = useNow();
    const note = () => {
      const execution = known();
      const run = record();
      const status =
        run === undefined
          ? execution?.status
          : run.state === "failed"
            ? "error"
            : run.state;
      // Durable records count seconds; the store counts milliseconds.
      const ended =
        run === undefined ? execution?.endedAt : run.finishedAt * 1000;
      if (ended === undefined) return p.entry.subtitle;
      // Runs of one workflow are told apart by their age; the job id stays in the opened run.
      const grouped = p.entry.children?.length ?? 0;
      const parts = [
        ...(status === undefined ? [] : [executionStatusLabel(status)]),
        runAge(ended, now()),
        ...(grouped > 1
          ? [message("runs.row.grouped", { count: grouped })]
          : []),
      ];
      return parts.join(", ");
    };
    const [detailsOpen, setDetailsOpen] = createSolidSignal(false);
    const attribution = createAttributionLabel(
      () => {
        const run = record();
        return run === undefined
          ? (known()?.submittedBy ?? {})
          : {
              principalId: run.principalId,
              kind: run.principalKind,
            };
      },
      () => p.entry.owner,
      () => p.selected() && detailsOpen(),
    );
    const facts = (): ChosenRunFact[] => {
      const run = record();
      if (run === undefined) {
        const execution = known();
        return execution === undefined
          ? []
          : executionFacts(execution, attribution());
      }
      const label = attribution();
      return [
        ...(run.startedAt === undefined
          ? []
          : [
              {
                label: message("runs.chosen.started"),
                text: formatCollectionDate(run.startedAt * 1000),
              },
            ]),
        ...(run.startedAt === undefined
          ? []
          : [
              {
                label: message("runs.chosen.took"),
                text: tookText(run.finishedAt - run.startedAt),
              },
            ]),
        ...(run.state === "completed"
          ? [
              {
                label: message("runs.chosen.nodes"),
                text: message("runs.chosen.nodesText", {
                  ran: run.executed,
                  cached: run.cached,
                }),
              },
            ]
          : []),
        ...(known()?.artifact?.scope.kind === "partial"
          ? [
              {
                label: message("runs.chosen.scope"),
                text: message("runs.chosen.partial"),
              },
            ]
          : []),
        ...(backends().length > 1
          ? [
              {
                label: message("runs.chosen.backend"),
                text:
                  backends().find((backend) => backend.id === p.entry.owner)
                    ?.label ?? message("runs.outputs.backendDisconnected"),
              },
            ]
          : []),
        ...(label === undefined
          ? []
          : [{ label: message("runs.chosen.submittedBy"), text: label }]),
      ];
    };
    // Keep the engine's technical reason in copied details, not the summary.
    const reason = (): string | undefined => {
      const run = record();
      if (run?.state === "interrupted")
        return message(
          run.error?.["phase"] === "running"
            ? "runs.chosen.wasRunning"
            : "runs.chosen.neverStarted",
        );
      return run?.state === "failed" ? message("runs.outputs.failed") : undefined;
    };
    const act = (actionId: "resubmit" | "open" | "delete") => () =>
      libraryEntryAction("runs", p.entry, actionId);
    const [menuMount, setMenuMount] = createSolidSignal<HTMLElement>();
    const chosen = () => (
      <ChosenRun
        name={known() ? runName(known()!) : p.entry.title}
        reason={reason()}
        facts={facts()}
        detailsOpen={detailsOpen()}
        onDetails={setDetailsOpen}
        pinned={known() !== undefined && overlayRoleOf(known()!) === "pinned"}
        onPin={
          known() !== undefined && liveTabOf(known()!) !== undefined
            ? () => {
                const execution = known();
                const tab =
                  execution === undefined ? undefined : liveTabOf(execution);
                if (execution === undefined || tab === undefined) return;
                if (overlayRoleOf(execution) === "pinned")
                  app.followLatestExecution(tab.id);
                else app.pinExecutionOverlay(tab.id, execution.ref);
              }
            : undefined
        }
        onRunAgain={
          record()?.state === "interrupted" &&
          record()?.sourceDocument !== undefined
            ? act("resubmit")
            : undefined
        }
        onOpenWorkflow={
          record()?.sourceDocument !== undefined ? act("open") : undefined
        }
        menuMount={menuMount()}
        onCopyDetails={async () => {
          if (p.entry.diagnostics !== undefined)
            await copyText(p.entry.diagnostics);
        }}
        onDelete={p.canDelete ? act("delete") : undefined}
      />
    );
    return (
      <div class="runs-stored-row" data-job={record()?.jobId ?? p.entry.id}>
        <div class="run-row-line">
          <span class="run-row-thumbnail" ref={square}>
            <Show
              when={known() ?? loaded()?.execution}
              fallback={
                <Show when={thumbnail() !== undefined || settled()}>
                  <RunSquare
                    picture={thumbnail()}
                    icon={runStatusIcon(storedStatus())}
                    status={storedStatus()}
                  />
                </Show>
              }
            >
              {(execution) => (
                <ExecutionSquare
                  execution={execution()}
                  assetUrl={(digest) =>
                    app.assetUrlForExecution(execution().ref, digest)
                  }
                  values={
                    known() === undefined
                      ? loaded()?.values
                      : (backendsTick(),
                        app.valuesForExecution(execution().ref))
                  }
                />
              )}
            </Show>
          </span>
          <span class="run-row-text">
            <span class="run-row-name">
              {known() ? runName(known()!) : p.entry.title}
            </span>
            <span class="run-row-note">{note()}</span>
          </span>
          <Show when={known()?.artifact && known()}>
            {(execution) => (
              <ExecutionOpenButton
                entry={execution()}
                title={p.entry.title}
                onOpen={() => {
                  void app.openExecutionView(execution().ref);
                }}
              />
            )}
          </Show>
          <Show when={p.selected()}>
            <span class="run-row-menu" ref={setMenuMount} />
          </Show>
        </div>
        <Show when={p.selected()}>
          <Show when={loading()}>
            <p role="status">{message("runs.loading")}</p>
          </Show>
          <Show when={loadError()}>
            {(error) => (
              <p
                role="status"
                data-tooltip-label={error()}
                data-tooltip-visible-label
              >
                {error()}
              </p>
            )}
          </Show>
          <Show when={known() ?? loaded()?.execution}>
            {(execution) => <StoppedRepeats execution={execution()} />}
          </Show>
          <Show
            when={known()}
            fallback={
              <Show when={loaded()} fallback={chosen()}>
                {(source) => (
                  <Outputs
                    app={app}
                    execution={source().execution}
                    source={source()}
                    chosen={chosen()}
                  />
                )}
              </Show>
            }
          >
            {(execution) => (
              <Outputs app={app} execution={execution()} chosen={chosen()} />
            )}
          </Show>
        </Show>
      </div>
    );
  };
  // Without a workflow, show all runs and retain the person's choice for its return.
  const shownRunScope = () =>
    props.projectOpening || activeTab() ? runScope() : "all";
  /** The runs the panel's scope covers: this workflow's, or every workflow's. */
  const scopedRuns = (): readonly ExecutionState[] => {
    executions();
    return shownRunScope() === "all"
      ? app.executionList()
      : workflowExecutions();
  };
  const runningRuns = () =>
    scopedRuns().filter((execution) => execution.status === "running");
  const queuedRuns = () => {
    const all = app.executionList();
    return scopedRuns()
      .filter((execution) => execution.status === "queued")
      .sort((a, b) => (placeInLine(a, all) ?? 0) - (placeInLine(b, all) ?? 0));
  };
  const RunsPanel = () => {
    const authorities = createMemo(() =>
      backends().map((backend) => {
        const principal = useSignal(backend.connection.principalGeneration);
        const page = createPageLoad<boolean>();
        createEffect(() => {
          principal();
          void page.load(backendAuthority(backend, "jobs:cancel"), {
            retainValue: false,
          });
        });
        return { backend, page };
      }),
    );
    const canDelete = (owner: string | undefined): boolean => {
      const authority = authorities().find(
        (entry) => entry.backend.id === owner,
      );
      return authority?.page.value() === true && !authority.page.pending();
    };
    return (
      <div class="rail-panel-body runs-panel" data-testid="runs-panel">
        <Show when={props.projectOpening || activeTab()}>
          <div data-testid="runs-scope" data-selected-id={shownRunScope()}>
            <ProductSegmented
              label={message("runs.scope")}
              value={shownRunScope()}
              options={(["workflow", "all"] as const).map((scope) => ({
                value: scope,
                label: message(`runs.scope.${scope}`),
                disabled: props.projectOpening
                  ? message("collection.state.loading")
                  : undefined,
              }))}
              onChange={(scope) => setRunScope(scope)}
            />
          </div>
        </Show>
        <Show
          when={!props.projectOpening}
          fallback={
            <ProductEmptyState
              tone="loading"
              title={message("collection.state.loading")}
            />
          }
        >
          <Show when={runningRuns().length > 0}>
            <RunSection
              title={message("runs.section.running", {
                count: runningRuns().length,
              })}
              testId="runs-running"
            >
              <RunList runs={runningRuns()} all={app.executionList()} />
            </RunSection>
          </Show>
          <Show when={queuedRuns().length > 0}>
            <RunSection
              title={message("runs.section.queued", {
                count: queuedRuns().length,
              })}
              testId="runs-queued"
            >
              <RunList runs={queuedRuns()} all={app.executionList()} />
            </RunSection>
          </Show>
          <Show
            when={shownRunScope() === "workflow"}
            fallback={
              <>
                <CollectionPanel
                  sources={[
                    activeBackend().protocol === "dinkster"
                      ? storedRuns
                      : browserHistory,
                  ]}
                  listOnly
                  populatedTitle={message("runs.section.finished")}
                  refreshTick={libraryTick}
                  searchLabel={message("runs.search")}
                  renderState={(state) =>
                    state.kind === "empty" ? (
                      <Show
                        when={
                          runningRuns().length === 0 &&
                          queuedRuns().length === 0
                        }
                      >
                        <ProductEmptyState
                          title={message("runs.stored.empty")}
                        />
                      </Show>
                    ) : undefined
                  }
                  entryContent={(entry, selected) => (
                    <StoredRun
                      entry={entry()}
                      selected={selected}
                      canDelete={canDelete(entry().owner)}
                    />
                  )}
                  onAction={libraryEntryAction}
                  sourceActions={[
                    {
                      sourceId: "runs",
                      id: "clear",
                      label: message("runs.clear.action"),
                      visible: canDelete,
                    },
                  ]}
                  onSourceAction={librarySourceAction}
                />
              </>
            }
          >
            <Show
              when={workflowExecutions().length > 0}
              fallback={<ProductEmptyState title={message("runs.empty")} />}
            >
              <Show
                when={workflowExecutions().some(
                  (execution) => !runIsPending(execution),
                )}
              >
                <RunSection
                  title={message("runs.section.finished")}
                  testId="runs-finished"
                >
                  <For each={executionGroups().map((group) => group.id)}>
                    {(id) => (
                      <Show
                        when={executionGroups().find(
                          (group) => group.id === id,
                        )}
                      >
                        {(group) => (
                          <div
                            class="backend-group"
                            role="list"
                            aria-label={
                              group().backend?.label ??
                              message("runs.machine.removedExecutions", { id })
                            }
                          >
                            <Show
                              when={
                                multiBackend() || group().backend === undefined
                              }
                            >
                              <h3
                                class="backend-group-title"
                                classList={{
                                  disconnected: group().backend === undefined,
                                }}
                                data-testid="backend-group"
                                data-connection={id}
                                role={
                                  group().backend === undefined
                                    ? "status"
                                    : undefined
                                }
                              >
                                {group().backend?.label ??
                                  message(
                                    "runs.machine.removedOrDisconnected",
                                    { id },
                                  )}
                              </h3>
                            </Show>
                            <RunList
                              runs={group().execs.filter(
                                (execution) => !runIsPending(execution),
                              )}
                              all={app.executionList()}
                            />
                          </div>
                        )}
                      </Show>
                    )}
                  </For>
                </RunSection>
              </Show>
            </Show>
          </Show>
        </Show>
      </div>
    );
  };
  return {
    cancelling,
    runtimeNodeTitle,
    setRunScope,
    setAppLogRequest,
    LogsBody,
    RunsPanel,
  };
}

function outputIterationGroup(
  runtimeId: string,
  workflowLabel: string,
): { readonly key: string; readonly label: string } {
  const iterations =
    parseDinksterRuntimePath(runtimeId)?.flatMap((segment) =>
      segment.iteration === undefined
        ? []
        : [{ nodeId: segment.nodeId, iteration: segment.iteration }],
    ) ?? [];
  if (iterations.length === 0) return { key: "workflow", label: workflowLabel };
  return {
    key: JSON.stringify(iterations),
    label: iterations
      .map((segment) =>
        t("runs.outputs.iteration", {
          node: segment.nodeId,
          index: segment.iteration + 1,
        }),
      )
      .join(" / "),
  };
}

/**
 * Opens a saved file the viewer does not show, such as text, in a new browser
 * tab. The engine serves assets as plain bytes, so the file is read and
 * handed to the tab typed by its recorded media type.
 */
async function openSavedFile(url: string, mediaType: string): Promise<void> {
  // Opened before the read, while the click still allows a new tab.
  const tab = window.open("", "_blank");
  if (tab === null) return;
  tab.opener = null;
  try {
    const { blob } = await fetchMediaBlob(url, { mediaType });
    const objectUrl = URL.createObjectURL(blob);
    tab.location.href = objectUrl;
    // The tab plays from the object URL, so it is released only once the tab closes.
    const watch = setInterval(() => {
      if (!tab.closed) return;
      clearInterval(watch);
      URL.revokeObjectURL(objectUrl);
    }, 5000);
  } catch {
    tab.location.href = url;
  }
}

/** A saved file's short kind, as its tile's label: "WAV", "MP4". */
const fileExtension = (file: {
  readonly name: string;
  readonly virtualPath: string;
  readonly mediaType: string;
}): string => {
  const name = file.name || file.virtualPath;
  const dot = name.lastIndexOf(".");
  return (
    dot > 0 ? name.slice(dot + 1) : (file.mediaType.split("/").at(-1) ?? "")
  )
    .slice(0, 5)
    .toUpperCase();
};

/** A finished run's pictures and saved files, followed by its actions and facts. */
function Outputs(props: {
  app: AppState;
  execution: ExecutionState;
  source?: {
    values: DinksterValuesClient;
  };
  chosen: JSX.Element;
}) {
  const message = useAppMessage();
  const backendTick = useSignal(props.app.backendsTick);
  const [viewerIndex, setViewerIndex] = createSolidSignal<number>();
  const [failed, setFailed] = createSolidSignal<ReadonlySet<string>>(new Set());
  const currentExecutionKey = createMemo(() => props.execution.key);
  const values = () => {
    backendTick();
    return (
      props.source?.values ?? props.app.valuesForExecution(props.execution.ref)
    );
  };
  createEffect(() => {
    currentExecutionKey();
    setViewerIndex(undefined);
    setFailed(new Set<string>());
  });
  const images = createMemo(() =>
    executedImageInventory(props.execution, {
      assetUrlForExecution: (ref, digest) =>
        props.app.assetUrlForExecution(ref, digest),
      values: values(),
    }),
  );
  const imageGroups = createMemo(() => {
    const groups = new Map<
      string,
      {
        readonly label: string;
        readonly images: {
          readonly image: ExecutedImage;
          readonly index: number;
        }[];
      }
    >();
    for (const [index, image] of images().slice(0, 4).entries()) {
      const { key, label } = outputIterationGroup(
        image.runtimeId,
        message("runs.outputs.workflow"),
      );
      const group = groups.get(key) ?? { label, images: [] };
      group.images.push({ image, index });
      groups.set(key, group);
    }
    return [...groups.values()];
  });
  const provenance = (): ExecutionOutputProvenance => {
    backendTick();
    return executionOutputProvenance(
      props.execution,
      props.app.backendFor(props.execution.ref.connection),
      props.app.backends.get().length > 1,
    );
  };
  const markFailed = (key: string): void => {
    setFailed((current) => new Set(current).add(key));
  };
  const emptyState = (): { readonly state: string; readonly title: string } => {
    if (
      props.execution.status === "queued" ||
      props.execution.status === "running"
    )
      return {
        state: "waiting",
        title: "",
      };
    if (props.execution.status === "error")
      return {
        state: "error",
        title: message("runs.outputs.failed"),
      };
    if (!provenance().backendAvailable)
      return {
        state: "owner-unavailable",
        title: message("runs.outputs.backendDisconnected"),
      };
    if (
      props.app.backendFor(props.execution.ref.connection)?.protocol ===
        "dinkster" &&
      !props.execution.artifactsHydrated &&
      Object.keys(props.execution.outputs).length === 0
    )
      return {
        state: "loading",
        title: message("runs.outputs.loading"),
      };
    return {
      state: "empty",
      title: message("runs.outputs.empty"),
    };
  };
  // A saved video or sound opens in the viewer after the pictures; any other saved file opens in a new browser tab.
  const files = createMemo(() => executedFiles(props.execution));
  const viewerItems = createMemo(() => [
    ...images(),
    ...executedMediaItems(props.execution, (ref, digest) =>
      props.app.assetUrlForExecution(ref, digest),
    ),
  ]);
  return (
    <>
      <div
        class="outputs runs-output-thumbnails"
        data-chosen="true"
        aria-label={message("runs.outputs.imageCount", {
          count: images().length,
        })}
      >
        <For
          each={imageGroups()}
          fallback={
            <Show
              when={
                emptyState().state !== "waiting" &&
                emptyState().state !== "empty" &&
                emptyState().state !== "error"
              }
            >
              <span
                classList={{ "run-row-note": emptyState().state === "error" }}
                data-state={emptyState().state}
                role="status"
                data-tooltip-label={
                  emptyState().state === "error"
                    ? emptyState().title
                    : undefined
                }
                data-tooltip-visible-label
              >
                {emptyState().title}
              </span>
            </Show>
          }
        >
          {(group) => (
            <section class="output-iteration-group" aria-label={group.label}>
              <h3>{group.label}</h3>
              <div class="output-iteration-images" role="list">
                <For each={group.images}>
                  {({ image, index }) => (
                    <div role="listitem">
                      <ProductButton
                        type="button"
                        class="output-thumbnail"
                        aria-label={message("runs.outputs.openImage", {
                          image: executedImageLabel(
                            image,
                            index,
                            images().length,
                          ),
                        })}
                        onClick={(event) => {
                          event.stopPropagation();
                          setViewerIndex(index);
                        }}
                      >
                        <span class="output-thumbnail-preview">
                          <Show
                            when={!failed().has(image.key)}
                            fallback={<ProductImageUnavailable />}
                          >
                            <ViewerImage
                              image={image}
                              alt=""
                              checker
                              onError={() => markFailed(image.key)}
                            />
                          </Show>
                          <span class="output-thumbnail-position">
                            {message("outputs.position", { index: index + 1, count: images().length })}
                          </span>
                        </span>
                      </ProductButton>
                    </div>
                  )}
                </For>
              </div>
            </section>
          )}
        </For>
        <Show when={images().length > 4}>
          <ProductButton
            size="compact"
            aria-label={message("runs.outputs.all", { count: images().length })}
            onClick={(event) => {
              event.stopPropagation();
              setViewerIndex(4);
            }}
          >
            +{images().length - 4}
          </ProductButton>
        </Show>
        <For each={files()}>
          {(file) => (
            <ProductButton
              type="button"
              class="output-file-tile"
              data-kind={file.mediaType.split("/")[0]}
              aria-label={message("runs.chosen.openFile", {
                name: file.name || file.virtualPath,
              })}
              data-tooltip-label={file.name || file.virtualPath}
              onClick={(event) => {
                event.stopPropagation();
                const index = viewerItems().findIndex(
                  (item) =>
                    item.kind === "artifact" &&
                    item.digest === file.digest &&
                    isPlayableMedia(item.mediaType),
                );
                if (index >= 0) {
                  setViewerIndex(index);
                  return;
                }
                void openSavedFile(
                  props.app.assetUrlForExecution(
                    props.execution.ref,
                    file.digest,
                  ),
                  file.mediaType,
                );
              }}
            >
              <ProductIcon icon={fileIcon(file.mediaType)} />
              <span>{fileExtension(file)}</span>
            </ProductButton>
          )}
        </For>
      </div>
      {props.chosen}
      <Show when={viewerIndex() !== undefined}>
        <ExecutedImageViewer
          images={viewerItems()}
          initialIndex={viewerIndex()!}
          provenance={provenance()}
          tabs={props.app.pages}
          backendUrl={
            props.app.backendFor(props.execution.ref.connection)?.baseUrl
          }
          videoPlayback={props.app.videoPlayback}
          videoFacts={async (digest) => {
            const backend = props.app.backendFor(
              props.execution.ref.connection,
            );
            await backend?.fileFacts.ensure(digest);
            return backend?.fileFacts.read(digest);
          }}
          onRequestClose={() => setViewerIndex(undefined)}
        />
      </Show>
    </>
  );
}
