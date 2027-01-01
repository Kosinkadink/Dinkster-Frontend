import { retainPageValue, retainedPageValue } from "@dinkster/ui"
import { dataRead } from "./data-invalidation.js"
import { mediaOwner } from "./asset-content.js"
import { appDiagnostic } from "./locale.js"
import { missingAssetText } from "./asset-browser/helpers.js"
import { asNodeId, createSignal, diag, type DocumentSession, stampEnvironment, t, occurrenceKey, subgraphDefIdOf, type Diagnostic, type NodeSchema, type WorkflowDocument } from "@dinkster/core"
import { DinksterConnection, requestWithDeadline, type ConnectionStatus, type ModelDownloadRequirement, type SchemaRegistry } from "@dinkster/client"
import { batch } from "solid-js"
import { WORKFLOW_PRIORITY_READERS } from "./workflow-thread.js"
import { WorkflowViewWorker } from "./workflow-view-worker.js"
import { usedSchemasForMap } from "./workflow-worker-snapshot.js"
import { isFrozenTab } from "./editors.js"
import { savedAssetLocation, stampAssetLocations, workflowDependencies, type AssetLocationHint, type WorkflowAssetOccurrence, type WorkflowDependencies, type WorkflowDependenciesInput, type WorkflowNamedAssetOccurrence } from "./workflow-asset-locations.js"
import { activeProjectId } from "./projects.js"
import { type Tab } from "./app-state-navigation.js"
import { FRONTEND_VERSION, type Backend, type WorkerCatalogState } from "./app-state-persistence.js"
import { workerFor } from "./run-machines.js"
import type { AppState } from "./app-state.js";
import { sameExecutionDocument } from "./workflow-view-worker.js";
import { AppStatePiece, type BackendLifecycle, type TabLifecycle } from "./app-state-piece.js";

type WorkflowChecksHost = Pick<
  AppState,
  | "disposed"
  | "machines"
  | "tabs"
  | "workflowThreads"
  | "backendForTab"
  | "registryForTab"
  | "workflowCatalogPending"
  | "settleWorkflow"
  | "problems"
  | "compilePreviews"
  | "virtualNodeSchemas"
  | "assetConnectionGenerations"
  | "backendFor"
>;

/**
 * What each open workflow needs before it can run: its asset, model and
 * file-fact checks against its backend, the asset locations those checks
 * found, the source and stamped documents built from them, and the
 * dependencies worker that tells the checks when to look again.
 */
export class WorkflowChecks
  extends AppStatePiece<WorkflowChecksHost>
  implements TabLifecycle, BackendLifecycle
{
  private readonly workflowAssetChecks = new Map<
    DocumentSession,
    {
      readonly backend: Backend;
      readonly registry: SchemaRegistry | undefined;
      readonly generation: number;
      catalog: WorkerCatalogState;
      machineRevision: number;
      document: WorkflowDocument;
      readonly unresolvedFiles: readonly WorkflowNamedAssetOccurrence[];
      readonly wiredOccurrences: ReadonlySet<string>;
      readonly signature: string;
      readonly status: ConnectionStatus;
      readonly controller: AbortController;
      completion: Promise<void>;
      retryMissing: (() => void) | undefined;
    }
  >();

  private readonly workflowAssetLocations = new WeakMap<
    DocumentSession,
    Map<string, AssetLocationHint>
  >();

  private readonly workflowModelChecks = new Map<
    DocumentSession,
    {
      readonly backend: Backend;
      readonly registry: SchemaRegistry | undefined;
      document: WorkflowDocument;
      models: readonly WorkflowNamedAssetOccurrence[];
      readonly signature: string;
      readonly status: ConnectionStatus;
      readonly controller: AbortController;
    }
  >();

  private readonly emptyDependencySchemas = new Map<string, NodeSchema>();

  readonly workflowDependenciesChanged = createSignal(0);

  private readonly workflowDependenciesWorker = new WorkflowViewWorker<
    WorkflowDependenciesInput,
    WorkflowDependencies
  >(
    () => {
      throw new Error("Workflow dependencies run on the workflow thread");
    },
    workflowDependencies,
    () => {
      if (!this.app.disposed) {
        for (const tab of this.app.tabs.get()) void this.refreshWorkflowAssets(tab);
        this.workflowDependenciesChanged.update((version) => version + 1);
      }
    },
    {
      executionOnly: true,
      thread: {
        pool: this.app.workflowThreads,
        kind: "dependencies",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );

  private refreshWorkflowModels(
    tab: Tab,
    models: readonly WorkflowNamedAssetOccurrence[],
  ): void {
    const backend = this.app.backendForTab(tab);
    const registry = this.app.registryForTab(tab);
    const document = tab.store.doc;
    const occurrences =
      registry === undefined || backend.protocol !== "dinkster"
        ? []
        : models.filter((occurrence) => occurrence.asset === undefined);
    const signature = JSON.stringify(occurrences);
    const status = backend.connection.status.get();
    const previous = this.workflowModelChecks.get(tab.store);
    if (
      previous?.backend === backend &&
      !previous.controller.signal.aborted &&
      previous.registry === registry &&
      previous.signature === signature &&
      previous.status === status
    ) {
      previous.document = document;
      previous.models = models;
      return;
    }
    previous?.controller.abort();
    const check = {
      backend,
      registry,
      document,
      models,
      signature,
      status,
      controller: new AbortController(),
    };
    this.workflowModelChecks.set(tab.store, check);
    const isCurrent = (): boolean =>
      !this.app.disposed &&
      !check.controller.signal.aborted &&
      this.workflowModelChecks.get(tab.store) === check &&
      this.app.tabs.get().includes(tab) &&
      tab.store.doc === check.document &&
      this.app.backendForTab(tab) === backend &&
      this.app.registryForTab(tab) === registry &&
      !this.app.workflowCatalogPending(tab);
    const publish = (diagnostics: readonly Diagnostic[]): void => {
      if (!isCurrent()) return;
      const existing = this.app.problems
        .get()
        .filter(
          (problem) =>
            problem.owner === tab.id &&
            problem.code.startsWith("model.availability."),
        );
      if (
        JSON.stringify(
          existing.map(({ owner: _owner, ...problem }) => problem),
        ) === JSON.stringify(diagnostics)
      )
        return;
      this.app.problems.update((problems) => [
        ...problems.filter(
          (problem) =>
            problem.owner !== tab.id ||
            !problem.code.startsWith("model.availability."),
        ),
        ...diagnostics.map((diagnostic) => ({ ...diagnostic, owner: tab.id })),
      ]);
    };
    const problem = (
      occurrence: WorkflowNamedAssetOccurrence,
      state: string,
      params: Record<string, string> = {},
      plannable = false,
    ): Diagnostic =>
      diag(
        "error",
        "validation",
        `model.availability.${state}`,
        t(`modelPresence.${state}`, {
          name: occurrence.name,
          backend: backend.label,
          ...params,
        }),
        {
          refs: [
            {
              graphId: occurrence.graph,
              nodeId: occurrence.node,
              valueKey: occurrence.input,
              direction: "input",
            },
          ],
          ...(occurrence.instancePath === undefined
            ? {}
            : {
                anchor: {
                  occurrence: {
                    instancePath: occurrence.instancePath.map(asNodeId),
                    node: asNodeId(occurrence.node),
                  },
                },
              }),
          data: {
            name: occurrence.name,
            kind: occurrence.kind,
            graph: occurrence.graph,
            node: occurrence.node,
            input: occurrence.input,
            backend: backend.id,
            plannable,
          },
        },
      );
    const invalid = occurrences
      .filter((occurrence) => !occurrence.valid)
      .map((occurrence) => problem(occurrence, "invalid"));
    const wanted = occurrences.filter((occurrence) => occurrence.valid);
    // Keep an open problem box stable during a fresh read, but never retain another binding's result.
    publish([
      ...invalid,
      ...this.app.problems
        .get()
        .filter(
          (entry) =>
            entry.owner === tab.id &&
            entry.code.startsWith("model.availability.") &&
            entry.code !== "model.availability.invalid" &&
            entry.data?.["backend"] === backend.id &&
            wanted.some(
              (item) =>
                item.graph === entry.data?.["graph"] &&
                item.node === entry.data["node"] &&
                item.input === entry.data["input"] &&
                item.name === entry.data["name"] &&
                item.kind === entry.data["kind"] &&
                JSON.stringify(item.instancePath) ===
                  JSON.stringify(entry.anchor?.occurrence?.instancePath),
            ),
        ),
    ]);
    if (backend.protocol !== "dinkster" || wanted.length === 0) return;
    const requirements = wanted.map(({ name, kind }) => ({ name, kind }));
    const read = dataRead(
      backend.connection,
      "model-presence",
      [
        backend.connection.principalGeneration.get(),
        requirements,
      ],
      () =>
        backend.connection.api.models.modelPresence(
          requirements,
          AbortSignal.timeout(5000),
        ),
      { shared: () => !this.app.workflowCatalogPending(tab), live: false },
    );
    const publishRows = (rows: Awaited<ReturnType<typeof read>>): void => {
      publish([
        ...invalid,
        ...rows.flatMap((row, index) => {
          if (row.status === "local") return [];
          const locations =
            row.status === "folder-disabled" ? row.disabledLocations : [];
          const folder = locations[0] ?? "";
          return [
            problem(
              wanted[index]!,
              row.status,
              {
                folder:
                  locations.length > 1
                    ? t("modelPresence.moreFolders", {
                        folder,
                        count: locations.length - 1,
                      })
                    : folder,
              },
              row.status === "missing" && row.plannable,
            ),
          ];
        }),
      ]);
    };
    const retained = retainedPageValue(read);
    if (retained !== undefined) publishRows(retained);
    const unchecked = (): void => {
      if (retained !== undefined) return;
      publish([
        ...invalid,
        diag(
          "warning",
          "validation",
          "model.availability.unchecked",
          t("modelPresence.unchecked", { backend: backend.label }),
        ),
      ]);
    };
    if (status !== "connected") return;
    const signal = AbortSignal.any([
      check.controller.signal,
      AbortSignal.timeout(5000),
    ]);
    void read()
      .then((rows) => {
        if (!isCurrent()) return;
        if (signal.aborted) return unchecked();
        publishRows(rows);
      })
      .catch(unchecked);
  }

  /** Missing model identities and their diagnostics from the current workflow checks. */
  missingWorkflowModels(tab: Tab):
    | {
        readonly models: readonly ModelDownloadRequirement[];
        readonly diagnostics: readonly Diagnostic[];
      }
    | undefined {
    const check = this.workflowModelChecks.get(tab.store);
    const backend = this.app.backendForTab(tab);
    const current = (): boolean =>
      !this.app.disposed &&
      this.app.tabs.get().includes(tab) &&
      check?.document === tab.store.doc &&
      check.backend === this.app.backendForTab(tab) &&
      check.registry === this.app.registryForTab(tab);
    if (!current() || backend.protocol !== "dinkster") return undefined;
    const ownedProblems = this.app.problems
      .get()
      .filter((entry) => entry.owner === tab.id);
    const problems = ownedProblems.filter(
      (entry) =>
        entry.code === "model.availability.missing" &&
        entry.data?.["backend"] === backend.id &&
        typeof entry.data["name"] === "string" &&
        typeof entry.data["kind"] === "string",
    );
    const registry = this.app.registryForTab(tab);
    const exactProblems =
      this.workflowAssetChecks.get(tab.store)?.backend === backend
        ? ownedProblems.filter(
            (entry) => entry.code === "asset.availability.missing",
          )
        : [];
    const matches = (
      entry: Diagnostic,
      occurrence: WorkflowNamedAssetOccurrence,
    ): boolean =>
      occurrence.asset !== undefined &&
      entry.data?.["digest"] === occurrence.asset.digest &&
      entry.data["graph"] === occurrence.graph &&
      entry.data["node"] === occurrence.node &&
      entry.data["input"] === occurrence.input;
    const exactOccurrences =
      exactProblems.length === 0
        ? []
        : check!.models.filter((occurrence) =>
            exactProblems.some((entry) => matches(entry, occurrence)),
          );
    const exactModels = exactOccurrences.map(
      (occurrence): ModelDownloadRequirement => ({
        name: occurrence.name,
        kind: occurrence.kind,
        asset: occurrence.asset!,
      }),
    );
    const keys = new Set<string>();
    const models = [
      ...problems.map(
        (entry): ModelDownloadRequirement => ({
          name: entry.data!["name"] as string,
          kind: entry.data!["kind"] as string,
        }),
      ),
      ...exactModels,
    ].filter((requirement) => {
      const key = JSON.stringify([
        requirement.name,
        requirement.kind,
        requirement.asset?.digest,
      ]);
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });
    return {
      models,
      diagnostics: [
        ...problems,
        ...exactProblems.filter((entry) =>
          exactOccurrences.some((occurrence) => matches(entry, occurrence)),
        ),
      ],
    };
  }

  /** Reuse current availability and background compile results; edits never compile on the page. */
  /** Whether an edit touched any node or enclosing subgraph instance referenced by active missing-asset checks. */
  missingRunAssetChanged(
    tab: Tab,
    previous: WorkflowDocument,
    current: WorkflowDocument,
  ): boolean {
    if (previous === current || isFrozenTab(tab)) return false;
    const check = this.workflowAssetChecks.get(tab.store);
    if (check === undefined) return false;
    if (previous.root !== current.root) return true;
    const pathTouched = (
      graph: string,
      node: string,
      path: readonly string[] | undefined,
    ): boolean => {
      const beforeGraph = previous.graphs[graph];
      const afterGraph = current.graphs[graph];
      if (
        beforeGraph?.nodes[node] !== afterGraph?.nodes[node] ||
        beforeGraph?.links !== afterGraph?.links ||
        beforeGraph?.nets !== afterGraph?.nets ||
        beforeGraph?.boundary !== afterGraph?.boundary
      )
        return true;
      let parent: string = current.root;
      for (const instance of path ?? []) {
        const oldParentGraph = previous.graphs[parent];
        const newParentGraph = current.graphs[parent];
        const oldParent = oldParentGraph?.nodes[instance];
        const newParent = newParentGraph?.nodes[instance];
        if (
          oldParent !== newParent ||
          oldParentGraph?.links !== newParentGraph?.links ||
          oldParentGraph?.nets !== newParentGraph?.nets ||
          oldParentGraph?.boundary !== newParentGraph?.boundary
        )
          return true;
        const child =
          newParent === undefined ? undefined : subgraphDefIdOf(newParent.type);
        if (child === undefined) return true;
        parent = child;
      }
      return false;
    };
    for (const field of check.unresolvedFiles) {
      if (pathTouched(field.graph, field.node, field.instancePath)) return true;
    }
    for (const problem of this.app.problems.get()) {
      if (
        problem.owner !== tab.id ||
        (problem.code !== "model.availability.missing" &&
          problem.code !== "asset.availability.missing")
      )
        continue;
      const ref = problem.refs?.[0];
      if (
        ref?.graphId !== undefined &&
        ref.nodeId !== undefined &&
        pathTouched(
          ref.graphId,
          ref.nodeId,
          problem.anchor?.occurrence?.instancePath,
        )
      )
        return true;
    }
    return false;
  }

  missingRunAssets(tab: Tab): {
    readonly files: number;
    readonly models: number;
    readonly diagnostics: readonly Diagnostic[];
  } {
    const check = this.workflowAssetChecks.get(tab.store);
    const backend = this.app.backendForTab(tab);
    if (isFrozenTab(tab) || check?.backend !== backend)
      return { files: 0, models: 0, diagnostics: [] };
    const currentResult = this.app.compilePreviews.previewComparisonCompile(tab);
    const cached =
      this.app.compilePreviews.liveRecipes.get(tab) ?? this.app.compilePreviews.comparisonCompiles.get(tab);
    const held = cached?.connection === backend.id ? cached : undefined;
    const result = currentResult ?? held?.result;
    if (result === undefined) return { files: 0, models: 0, diagnostics: [] };
    const observations =
      currentResult === undefined && held
        ? [check.document, held.document]
        : [check.document];
    const unchangedBinding = (
      graph: string,
      node: string,
      input: string,
      path: readonly string[] = [],
    ): boolean =>
      observations.every((document) => {
        const current = tab.store.doc;
        if (current.root !== document.root) return false;
        const before = document.graphs[graph];
        const after = current.graphs[graph];
        const oldNode = before?.nodes[node];
        const newNode = after?.nodes[node];
        if (
          !oldNode ||
          !newNode ||
          oldNode.type !== newNode.type ||
          oldNode.mode !== newNode.mode ||
          oldNode.dynamic !== newNode.dynamic ||
          oldNode.values[input] !== newNode.values[input] ||
          before?.links !== after?.links ||
          before?.nets !== after?.nets ||
          before?.boundary !== after?.boundary
        )
          return false;
        let parent: string = current.root;
        for (const instance of path) {
          const oldGraph = document.graphs[parent];
          const newGraph = current.graphs[parent];
          if (
            oldGraph?.links !== newGraph?.links ||
            oldGraph?.nets !== newGraph?.nets ||
            oldGraph?.boundary !== newGraph?.boundary
          )
            return false;
          const oldParent = oldGraph?.nodes[instance];
          const newParent = newGraph?.nodes[instance];
          if (
            !oldParent ||
            !newParent ||
            oldParent.type !== newParent.type ||
            oldParent.mode !== newParent.mode ||
            oldParent.values !== newParent.values ||
            oldParent.dynamic !== newParent.dynamic
          )
            return false;
          const child = subgraphDefIdOf(newParent.type);
          if (child === undefined) return false;
          parent = child;
        }
        return parent === graph;
      });
    const included = result.ok
      ? new Set(Object.values(result.artifact.provenance.toSource))
      : undefined;
    const wanted = (nodeId: string, path?: readonly string[]): boolean =>
      path !== undefined &&
      (included ?? check.wiredOccurrences).has(
        occurrenceKey({
          instancePath: path.map(asNodeId),
          node: asNodeId(nodeId),
        }),
      );
    const diagnostics: Diagnostic[] = check.unresolvedFiles
      .filter(
        (field) =>
          wanted(field.node, field.instancePath) &&
          unchangedBinding(
            field.graph,
            field.node,
            field.input,
            field.instancePath,
          ),
      )
      .map((field) => {
        const name =
          field.name.split(/[\\/]/).filter(Boolean).at(-1) ?? field.name;
        return appDiagnostic(
          "warning",
          "schema",
          "widget.ASSET.unresolvedImport",
          'canvas.hover.widget.missingFile', { name },
          {
            refs: [
              {
                graphId: field.graph,
                nodeId: field.node,
                valueKey: field.input,
                direction: "input",
              },
            ],
            anchor: {
              occurrence: {
                instancePath: (field.instancePath ?? []).map(asNodeId),
                node: asNodeId(field.node),
              },
            },
            data: {
              requested: field.name,
              expectedKind: field.kind || "unspecified",
            },
          },
        );
      });
    for (const problem of this.app.problems.get()) {
      if (
        problem.owner !== tab.id ||
        (problem.code !== "model.availability.missing" &&
          problem.code !== "asset.availability.missing")
      )
        continue;
      const ref = problem.refs?.[0];
      if (
        ref?.graphId !== undefined &&
        ref.nodeId !== undefined &&
        ref.valueKey !== undefined &&
        unchangedBinding(
          ref.graphId,
          ref.nodeId,
          ref.valueKey,
          problem.anchor?.occurrence?.instancePath,
        ) &&
        wanted(
          ref.nodeId,
          problem.anchor?.occurrence?.instancePath ??
            (ref.graphId === tab.store.doc.root ? [] : undefined),
        )
      )
        diagnostics.push(problem);
    }
    const files = new Set<string>(),
      models = new Set<string>();
    for (const problem of diagnostics) {
      const model =
        problem.code === "model.availability.missing" ||
        String(problem.data?.["kind"] ?? "").startsWith("model/");
      const key = String(
        problem.data?.["digest"] ??
          JSON.stringify([
            problem.data?.["kind"] ?? problem.data?.["expectedKind"],
            problem.data?.["requested"] ?? problem.data?.["name"],
          ]),
      );
      (model ? models : files).add(key);
    }
    return { files: files.size, models: models.size, diagnostics };
  }

  private readonly stopWatchingMachines = this.app.machines.changed.subscribe(() => {
    for (const tab of this.app.tabs.get()) void this.refreshWorkflowAssets(tab);
  });

  refreshWorkflowAssets(tab: Tab): Promise<void> {
    if (this.app.disposed || isFrozenTab(tab)) return Promise.resolve();
    const backend = this.app.backendForTab(tab);
    if (this.app.workflowCatalogPending(tab)) {
      const assets = this.workflowAssetChecks.get(tab.store);
      const models = this.workflowModelChecks.get(tab.store);
      assets?.controller.abort();
      models?.controller.abort();
      if (
        (assets && assets.backend !== backend) ||
        (models && models.backend !== backend)
      ) {
        this.app.problems.update((problems) =>
          problems.filter(
            (problem) =>
              problem.owner !== tab.id ||
              (!problem.code.startsWith("asset.availability.") &&
                !problem.code.startsWith("model.availability.") &&
                problem.code !== "asset.facts.failed"),
          ),
        );
      }
      return Promise.resolve();
    }
    const registry = this.app.registryForTab(tab);
    const document = tab.store.doc;
    const generation = backend.lookupGeneration.get();
    const status = backend.connection.status.get();
    const catalog = backend.workerCatalog.get();
    const machineRevision = this.app.machines.changed.get();
    const previous = this.workflowAssetChecks.get(tab.store);
    if (
      previous?.backend === backend &&
      !previous.controller.signal.aborted &&
      previous.registry === registry &&
      previous.generation === generation &&
      previous.catalog === catalog &&
      previous.machineRevision === machineRevision &&
      previous.status === status &&
      sameExecutionDocument(previous.document, document)
    ) {
      previous.document = document;
      const modelCheck = this.workflowModelChecks.get(tab.store);
      if (
        modelCheck?.backend === backend &&
        modelCheck.registry === registry &&
        modelCheck.status === status
      ) {
        modelCheck.document = document;
      }
      return previous.completion;
    }
    const snapshot = this.workflowDependenciesWorker.snapshot(
      tab.id,
      {
        document,
        schemas: usedSchemasForMap(
          document,
          registry?.schemas ?? this.emptyDependencySchemas,
          this.app.virtualNodeSchemas(),
        ),
        authoritativeSchemas: registry !== undefined,
        typeDisplayNames: registry?.resolve.typeDisplayNames,
        typeAcceptance: registry?.resolve.typeAcceptance?.(),
        lookupEntries: backend.lookups.snapshotEntries(),
      },
      JSON.stringify([backend.id, generation]),
    );
    if (snapshot.pending || snapshot.result === undefined) {
      return snapshot.completion.then(
        () => this.workflowAssetChecks.get(tab.store)?.completion,
      );
    }
    let occurrences = snapshot.result.assets;
    const models = snapshot.result.models;
    const plan = this.app.machines.plan(tab, backend);
    if (
      plan && status === "connected" && catalog.status === "ready" &&
      catalog.workers.some(worker => worker.borrowedModelLoaders?.length)
    ) {
      // A stored field can represent several subgraph instances. Keep the
      // warning anchored to a local use if any instance still needs the file.
      const loaders = new Map(catalog.workers.filter(worker => worker.status === "connected")
        .map(worker => [worker.name, worker.borrowedModelLoaders]));
      const field = (use: WorkflowNamedAssetOccurrence | WorkflowAssetOccurrence) =>
        JSON.stringify([use.graph, use.node, use.input, use.asset?.digest]);
      const localPaths = new Map<string, readonly string[] | null>();
      for (const model of models) {
        if (!model.asset) continue;
        const type = document.graphs[model.graph]?.nodes[model.node]?.type;
        if (!type) continue;
        const owner = model.owner;
        const key = owner
          ? JSON.stringify([owner.graphId, owner.nodeId, owner.valueKey, model.asset.digest])
          : field(model);
        if (localPaths.get(key)) continue;
        const path = model.instancePath ?? [];
        const target = workerFor(plan, {
          instancePath: path.map(asNodeId), node: asNodeId(model.node),
        });
        localPaths.set(key, loaders.get(target)?.includes(type) ? null : owner?.instancePath ?? path);
      }
      occurrences = occurrences.flatMap(item => {
        const path = localPaths.get(field(item));
        if (path === null) return [];
        return [path ? { ...item, instancePath: path } : item];
      });
    }
    const unresolvedFiles = snapshot.result.unresolvedFiles;
    const wiredOccurrences = snapshot.result.wiredOccurrences;
    this.refreshWorkflowModels(tab, models);
    const signature = JSON.stringify([
      occurrences,
      models,
      unresolvedFiles,
      [...wiredOccurrences],
    ]);
    if (
      previous?.backend === backend &&
      !previous.controller.signal.aborted &&
      previous.registry === registry &&
      previous.generation === generation &&
      previous.signature === signature &&
      previous.status === status
    ) {
      previous.document = document;
      previous.catalog = catalog;
      previous.machineRevision = machineRevision;
      this.refreshWorkflowFileFacts(tab, occurrences);
      return previous.completion;
    }
    previous?.controller.abort();
    const check = {
      backend,
      registry,
      generation,
      catalog,
      machineRevision,
      document,
      unresolvedFiles,
      wiredOccurrences,
      signature,
      status,
      controller: new AbortController(),
      completion: Promise.resolve(),
      retryMissing: undefined as (() => void) | undefined,
    };
    this.workflowAssetChecks.set(tab.store, check);
    const isCurrent = (): boolean =>
      !this.app.disposed &&
      !check.controller.signal.aborted &&
      this.workflowAssetChecks.get(tab.store) === check &&
      this.app.tabs.get().includes(tab) &&
      this.app.backendForTab(tab) === backend &&
      tab.store.doc === check.document &&
      this.app.registryForTab(tab) === registry &&
      backend.lookupGeneration.get() === generation &&
      !this.app.workflowCatalogPending(tab);
    const publish = (diagnostics: readonly Diagnostic[]): void => {
      if (!isCurrent()) return;
      this.refreshWorkflowFileFacts(tab, occurrences, diagnostics);
    };
    if (backend.protocol !== "dinkster" || occurrences.length === 0) {
      publish([]);
      return check.completion;
    }
    const digests = [
      ...new Set(occurrences.map(({ asset }) => asset.digest)),
    ].sort();
    const read = dataRead(
      backend.connection,
      "asset-presence",
      [mediaOwner(backend.connection), digests],
      () =>
        backend.connection.checkAssetAvailability(digests, {
          signal: AbortSignal.timeout(5000),
        }),
      { versioned: true, cacheable: () => !this.app.workflowCatalogPending(tab), live: false },
    );
    let latestRows = retainedPageValue(read);
    const publishRows = (rows: Awaited<ReturnType<typeof read>>): void => {
      latestRows = rows;
      const missing = new Set(
        rows.filter((row) => row.status === "missing").map((row) => row.digest),
      );
      publish(
        occurrences
          .filter(({ asset }) => missing.has(asset.digest))
          .map((occurrence) => {
            const { graph, node, input, index, asset } = occurrence;
            const hint =
              this.workflowAssetLocations.get(tab.store)?.get(asset.digest) ??
              savedAssetLocation(tab.store.doc, occurrence);
            const model = models.find(
              (entry) =>
                entry.graph === graph &&
                entry.node === node &&
                entry.input === input &&
                entry.asset?.digest === asset.digest,
            );
            return appDiagnostic(
              "warning",
              "validation",
              "asset.availability.missing",
              'diagnostic.assetMissing', { name: asset.name, machine: backend.label },
              {
                refs: [
                  {
                    graphId: graph,
                    nodeId: node,
                    valueKey: input,
                    direction: "input",
                  },
                ],
                ...(occurrence.instancePath === undefined
                  ? {}
                  : {
                      anchor: {
                        occurrence: {
                          instancePath: occurrence.instancePath.map(asNodeId),
                          node: asNodeId(node),
                        },
                      },
                    }),
                data: {
                  name: asset.name,
                  backend: backend.label,
                  detail: `${asset.name} is missing on ${backend.label}: ${graph}/${node}/${input} [${index + 1}].`,
                  graph,
                  node,
                  input,
                  nodeMessage: missingAssetText(asset.name, backend.label),
                  digest: asset.digest,
                  virtualPath: asset.virtualPath,
                  index,
                  ...(model === undefined ? {} : { kind: model.kind }),
                  ...(hint
                    ? {
                        lastKnownMachine: hint.machine,
                        lastKnownPaths: [...hint.paths],
                      }
                    : {}),
                },
              },
            );
          }),
      );
    };
    const retained = retainedPageValue(read);
    if (retained !== undefined) publishRows(retained);
    else publish([]);
    const unchecked = (): void => {
      if (retained !== undefined) return;
      publish([
        appDiagnostic(
          "warning",
          "validation",
          "asset.availability.unchecked",
          'diagnostic.assetPresenceUnchecked', { machine: backend.label },
        ),
      ]);
    };
    if (status !== "connected") return check.completion;
    let retrying = true;
    let retryRequested = false;
    const finishPresenceRead = (): void => {
      retrying = false;
      if (!retryRequested) return;
      retryRequested = false;
      check.retryMissing?.();
    };
    check.retryMissing = () => {
      if (!isCurrent()) return;
      if (retrying) {
        retryRequested = true;
        return;
      }
      const missing =
        latestRows
          ?.filter((row) => row.status === "missing")
          .map((row) => row.digest) ?? [];
      if (missing.length === 0) return;
      retrying = true;
      void requestWithDeadline(
        (signal) =>
          backend.connection.checkAssetAvailability(missing, { signal }),
        undefined,
        check.controller.signal,
      )
        .then((answers) => {
          if (!isCurrent()) return;
          const byDigest = new Map(
            answers.map((answer) => [answer.digest, answer]),
          );
          const rows = latestRows!.map(
            (row) => byDigest.get(row.digest) ?? row,
          );
          retainPageValue(read.retained, rows);
          publishRows(rows);
        })
        .catch(() => {
          // An unanswered scan observation leaves the last presence answer visible.
        })
        .finally(finishPresenceRead);
    };
    const signal = AbortSignal.any([
      check.controller.signal,
      AbortSignal.timeout(5000),
    ]);
    const observation = read()
      .then(async (rows) => {
        if (!isCurrent()) return;
        if (signal.aborted) return unchecked();
        publishRows(rows);
        const availableDigests = [
          ...new Set(
            rows
              .filter((row) => row.status === "available")
              .map((row) => row.digest),
          ),
        ];
        if (availableDigests.length === 0) return;
        const recordLocations = (digest: string, paths: readonly string[]) => {
          if (!isCurrent() || signal.aborted || paths.length === 0) return;
          let observed = this.workflowAssetLocations.get(tab.store);
          if (!observed)
            this.workflowAssetLocations.set(tab.store, (observed = new Map()));
          observed.set(digest, { machine: backend.label, paths: [...paths] });
        };
        if (
          availableDigests.length > 1 &&
          typeof backend.connection.fetchAssetLocationsBatch === "function"
        ) {
          await backend.connection
            .fetchAssetLocationsBatch(availableDigests, signal)
            .then((batch) => {
              for (const [digest, locations] of batch) {
                recordLocations(
                  digest,
                  locations.map((location) => location.path),
                );
              }
            })
            .catch(() => undefined); // Operator location access is optional; presence remains authoritative.
        } else {
          await Promise.all(
            availableDigests.map((digest) =>
              backend.connection
                .fetchAssetLocations(digest, signal)
                .then((paths) => {
                  recordLocations(digest, paths);
                })
                .catch(() => undefined),
            ),
          ); // Operator location access is optional; presence remains authoritative.
        }
      }, unchecked)
      .finally(finishPresenceRead);
    // Cancellation also settles saves when a transport ignores its signal.
    check.completion = new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
      void observation.then(resolve, resolve);
    });
    return check.completion;
  }

  private refreshWorkflowFileFacts(
    tab: Tab,
    occurrences: readonly WorkflowAssetOccurrence[],
    availability?: readonly Diagnostic[],
  ): void {
    const backend = this.app.backendForTab(tab);
    const provider = backend.fileFacts;
    const owned = this.app.problems
      .get()
      .filter((problem) => problem.owner === tab.id);
    const missing = new Set(
      (availability ?? owned)
        .filter((problem) => problem.code === "asset.availability.missing")
        .map((problem) => problem.data?.["digest"]),
    );
    if (backend.connection.status.get() === "connected") {
      const scans = new Set<string>();
      for (const { asset, exactFrames } of occurrences) {
        const video = asset.mediaType.startsWith("video/");
        if (video && exactFrames) scans.add(asset.digest);
        else void provider.ensure(asset.digest, video ? "preview" : "file");
      }
      // Unit changes can briefly expose whole-clip defaults before the
      // converted range arrives. Only scan for a surviving frame demand.
      if (scans.size) {
        const check = this.workflowAssetChecks.get(tab.store);
        void this.app.settleWorkflow(tab).then((current) => {
          if (current !== tab || check?.document !== tab.store.doc ||
              check.controller.signal.aborted || this.app.backendForTab(tab) !== backend) return;
          for (const digest of scans) void provider.ensure(digest, "video");
        });
      }
    }
    const diagnostics = occurrences.flatMap(
      ({ graph, node, input, asset, instancePath }) => {
        const reason = provider.reason(asset.digest);
        return reason === undefined || missing.has(asset.digest)
          ? []
          : [
              diag(
                "warning",
                "validation",
                "asset.facts.failed",
                `${asset.name}: ${reason}`,
                {
                  data: { appFailure: provider.failure(asset.digest) },
                  refs: [
                    {
                      graphId: graph,
                      nodeId: node,
                      valueKey: input,
                      direction: "input",
                    },
                  ],
                  ...(instancePath === undefined
                    ? {}
                    : {
                        anchor: {
                          occurrence: {
                            instancePath: instancePath.map(asNodeId),
                            node: asNodeId(node),
                          },
                        },
                      }),
                },
              ),
            ];
      },
    );
    const nextManaged = [
      ...(availability ??
        owned
          .filter(
            (problem) =>
              problem.code === "asset.availability.missing" ||
              problem.code === "asset.availability.unchecked",
          )
          .map(({ owner: _owner, ...problem }) => problem)),
      ...diagnostics,
    ];
    const previousManaged = owned
      .filter(
        (problem) =>
          problem.code === "asset.facts.failed" ||
          problem.code === "asset.availability.missing" ||
          problem.code === "asset.availability.unchecked",
      )
      .map(({ owner: _owner, ...problem }) => problem);
    if (JSON.stringify(previousManaged) !== JSON.stringify(nextManaged)) {
      // Publish presence and read failures together so a missing file never counts twice.
      this.app.problems.update((problems) => [
        ...problems.filter(
          (problem) =>
            problem.owner !== tab.id ||
            (problem.code !== "asset.facts.failed" &&
              (availability === undefined ||
                (problem.code !== "asset.availability.missing" &&
                  problem.code !== "asset.availability.unchecked"))),
        ),
        ...[...(availability ?? []), ...diagnostics].map((problem) => ({
          ...problem,
          owner: tab.id,
        })),
      ]);
    }
  }

  stampedDocumentOf(tab: Tab): WorkflowDocument {
    if (isFrozenTab(tab)) return tab.store.doc;
    const doc = stampAssetLocations(
      tab.store.doc,
      this.workflowAssetLocations.get(tab.store),
    );
    const reg = this.app.registryForTab(tab);
    if (!reg) return doc;
    const stamp = stampEnvironment(doc, {
      resolve: reg.resolve,
      ...(reg.packs !== undefined ? { packs: reg.packs } : {}),
      ...(reg.server !== undefined ? { server: reg.server } : {}),
      frontendVersion: FRONTEND_VERSION,
    });
    return stamp !== undefined ? { ...doc, environment: stamp } : doc;
  }

  async documentWithAssetLocations(
    tab: Tab,
  ): Promise<WorkflowDocument> {
    const document = tab.store.doc;
    const snapshot = this.stampedDocumentOf(tab);
    await this.refreshWorkflowAssets(tab);
    if (
      this.app.disposed ||
      tab.store.doc !== document ||
      !this.app.tabs.get().includes(tab)
    )
      return snapshot;
    const check = this.workflowAssetChecks.get(tab.store);
    if (!check) return snapshot;
    await check.completion;
    if (
      this.app.disposed ||
      tab.store.doc !== document ||
      check.controller.signal.aborted ||
      this.workflowAssetChecks.get(tab.store) !== check ||
      !this.app.tabs.get().includes(tab) ||
      this.app.backendForTab(tab) !== check.backend
    )
      return snapshot;
    return stampAssetLocations(
      snapshot,
      this.workflowAssetLocations.get(tab.store),
    );
  }

  /**
   * Per-tab digest of the last uploaded source document, validated by the
   * connection lifetime, document and schema the stamp depends on. Repeated
   * queues reuse the uploaded bytes. Keyed by
   * the Tab OBJECT, not its id: tab ids are lineages, a same-lineage
   * replacement session starts back at revision 0, and an id-keyed entry
   * could answer with the OLD session's digest for a revision-0 lookup.
   * The WeakMap also owns the async write - a digest uploaded for a tab
   * replaced mid-flight lands on the dead object and is simply collected.
   */
  private readonly sourceDocCache = new WeakMap<
    Tab,
    {
      connection: DinksterConnection;
      revision: number;
      schemaHash: string;
      digest: string;
      document: WorkflowDocument;
      project: string;
      generation: number | undefined;
    }
  >();

  /**
   * The submit-time sourceDocument stamp for a native backend: upload the
   * stamped document (content-addressed and cached per revision+schema, so
   * an unchanged document never re-uploads) and hand back its digest.
   * ADVISORY by contract - any failure, including a server without
   * --library-root, degrades to an unstamped submission, never a blocked
   * queue.
   */
  async sourceDocumentFor(
    tab: Tab,
    backend: Extract<Backend, { protocol: "dinkster" }>,
  ): Promise<{ sourceDocument: string } | undefined> {
    const revision = tab.store.revision;
    const snapshot = tab.store.doc;
    const registry = this.app.registryForTab(tab);
    const schemaHash = registry?.hash;
    const project = activeProjectId();
    const generation = this.app.assetConnectionGenerations.get(backend.connection);
    const current = (): boolean =>
      !this.app.disposed &&
      activeProjectId() === project &&
      this.app.backendFor(backend.id) === backend &&
      this.app.assetConnectionGenerations.get(backend.connection) === generation;
    const cached = this.sourceDocCache.get(tab);
    try {
      const document = this.stampedDocumentOf(tab);
      const digest =
        cached?.connection === backend.connection &&
        cached.revision === revision &&
        cached.schemaHash === schemaHash &&
        cached.document === snapshot &&
        cached.project === project &&
        cached.generation === generation
          ? cached.digest
          : await backend.connection.uploadAsset(JSON.stringify(document), AbortSignal.timeout(30_000));
      if (!current()) return undefined;
      if (schemaHash !== undefined)
        this.sourceDocCache.set(tab, {
          connection: backend.connection,
          revision,
          schemaHash,
          digest,
          document: snapshot,
          project,
          generation,
        });
      return { sourceDocument: digest };
    } catch {
      return undefined; // absence of a stamp is fully valid
    }
  }

  readonly submissions = createSignal(new Map<string, { tab: Tab; label: string }>());

  // A continuation keeps its tab id. A replacement releases it, and a late
  // completion from the old session must not clear the new session's guard.
  async submitOnce(tab: Tab, run: (posting: () => void) => Promise<void>): Promise<void> {
    const { id } = tab;
    if (this.submissions.get().has(id)) return;
    let attempt = { tab, label: "queue.preparing" };
    this.submissions.update(current => new Map(current).set(id, attempt));
    const posting = () => {
      if (this.submissions.get().get(id) !== attempt) return;
      attempt = { ...attempt, label: "queue.submitting" };
      this.submissions.update(current => new Map(current).set(id, attempt));
    };
    try {
      await run(posting);
    } finally {
      if (this.submissions.get().get(id) === attempt) this.clearSubmission(id);
    }
  }

  private clearSubmission(id: string): void {
    if (!this.submissions.get().has(id)) return;
    const next = new Map(this.submissions.get());
    next.delete(id);
    this.submissions.set(next);
  }

  sessionContinued(current: Tab, replacement: Tab): void {
    const attempt = this.submissions.get().get(current.id);
    if (attempt?.tab === current) attempt.tab = replacement;
  }

  sessionReleased(id: string, tab: Tab): void {
    if (this.submissions.get().get(id)?.tab === tab) this.clearSubmission(id);
    this.workflowDependenciesWorker.release(id);
    this.forgetTab(tab);
  }

  principalChanged(tab: Tab): void {
    this.forgetTab(tab);
  }

  /** A tab whose session is gone, or whose backend now answers for another signed-in person, keeps no asset or model check. */
  private forgetTab(tab: Tab): void {
    this.workflowAssetChecks.get(tab.store)?.controller.abort();
    this.workflowAssetChecks.delete(tab.store);
    this.workflowModelChecks.get(tab.store)?.controller.abort();
    this.workflowModelChecks.delete(tab.store);
  }

  /** The tab's running checks stop so the next refresh reads the files again. */
  filesChanged(tab: Tab): void {
    this.workflowAssetChecks.get(tab.store)?.controller.abort();
    this.workflowModelChecks.get(tab.store)?.controller.abort();
  }

  /** Asset checks on that backend retry the files they could not find. */
  backendMountProgress(backend: Backend): void {
    for (const check of this.workflowAssetChecks.values()) {
      if (check.backend === backend) check.retryMissing?.();
    }
  }

  dispose(): void {
    this.stopWatchingMachines();
    this.workflowDependenciesWorker.dispose();
    for (const check of this.workflowAssetChecks.values())
      check.controller.abort();
    this.workflowAssetChecks.clear();
    for (const check of this.workflowModelChecks.values())
      check.controller.abort();
    this.workflowModelChecks.clear();
  }
}
