import { isDinksterRegionEntry, occurrencesForViews, parseOccurrenceKey, runtimeIdsFor, activeLocale, canonicalJson, compile, createSignal, type ElaborateOptions, occurrenceKey, scopeClosure, type CompileInput, type DocumentSession, type CompileResult, type ConnectionId, type Diagnostic, type ExecutionScope, type ScopeClosure, type WorkflowDocument, type CompileArtifact } from "@dinkster/core"
import { lookupAnswersOf } from "./lookup-demand.js"
import { deepFreeze, t } from "@dinkster/core"
import type { QueueCompileInput, queueCompile } from "./selection-execution-scopes.js"
import type { MachinePlan } from "./run-machines.js"
import { workflowCompileInput } from "./workflow-preparation.js"
import { pictureDescriptorFacts, videoInputFacts } from "./video-frames.js"
import { videoTiming } from "./video-preview.js"
import { editorInputSource } from "./in-node-editor-source.js"
import { type ExecutionState, type SchemaRegistry } from "@dinkster/client"
import { WORKFLOW_PRIORITY_COMPILES, WORKFLOW_PRIORITY_READERS } from "./workflow-thread.js"
import { WorkflowViewWorker, type ViewRead } from "./workflow-view-worker.js"
import { usedSchemasForMap } from "./workflow-worker-snapshot.js"
import { isAvailabilityProblem } from "./availability-problems.js"
import { lastRunListCountChoices, lastRunListCounts, resolveLiveRecipeForEstimates, type LiveRecipe, type LiveRecipeResult } from "./companion-display.js"
import { availabilityStands, fullScopeClosure, liveRecipe, type AvailabilityStandsInput, selectionExecutionScopes, type ComparisonCompileInput, type LiveRecipeInput, type SentLiveRecipe, type SelectionExecutionScopes, type SelectionScopesInput } from "./selection-execution-scopes.js"
import { occurrenceWalker, type OccurrencePlace } from "@dinkster/core"
import { workspaceRecord } from "./app-state-workspace-events.js"
import { type ComparisonCompileEntry, type Tab } from "./app-state-navigation.js"
import type { Backend } from "./app-state-persistence.js"
import type { AppState } from "./app-state.js";
import { sameExcept, sameExecutionDocument } from "./workflow-view-worker.js";
import { AppStatePiece, type TabLifecycle } from "./app-state-piece.js";

// The prompt omits Repeat bodies and their seed bindings. Leave changed
// occurrences out of the comparison so upstreamRecipesEqual also rejects
// their consumers, without discarding facts from independent producers.
function mediaRecipe(live: CompileArtifact, recorded: CompileArtifact): LiveRecipe | undefined {
  const now = live.dinksterGraph;
  const was = recorded.dinksterGraph;
  if (!now && !was) return live;
  if (canonicalJson(now?.seedFields ?? {}) !== canonicalJson(was?.seedFields ?? {})) return undefined;
  const changed: ReturnType<typeof parseOccurrenceKey>[] = [];
  for (const id of new Set([...Object.keys(now?.nodes ?? {}), ...Object.keys(was?.nodes ?? {})])) {
    const a = now?.nodes[id];
    const b = was?.nodes[id];
    if ((a && isDinksterRegionEntry(a) || b && isDinksterRegionEntry(b)) && canonicalJson(a) !== canonicalJson(b))
      changed.push(parseOccurrenceKey(id));
  }
  if (!changed.length) return live;
  const views = occurrencesForViews({
    instancePaths: changed.map((entry) => entry.instancePath),
    runtimeIds: Object.keys(live.prompt),
    toSource: live.provenance.toSource,
  });
  const prompt = { ...live.prompt };
  changed.forEach(({ node }, index) => {
    for (const id of runtimeIdsFor(views[index]!, node)) delete prompt[id];
  });
  return { ...live, prompt };
}

type CompilePreviewsHost = Pick<
  AppState,
  | "backendForTab"
  | "executionForTab"
  | "extensionRevision"
  | "registryForTab"
  | "showTransientStatus"
  | "disposed"
  | "workflowThreads"
  | "workflowCatalogPending"
  | "virtualNodeKinds"
  | "tabs"
  | "retainedRegistries"
  | "resolverWithVirtualNodes"
  | "keptRegistryForTab"
  | "compileTab"
  | "virtualNodeSchemas"
  | "compilePreviews"
>;

/**
 * What the open workflows would run, worked out ahead of a run: the
 * comparison and live-recipe compiles, availability and scope-closure
 * previews, selection execution scopes, and the media facts and last-run
 * estimates they read. Each tab's previews live here until the tab closes.
 */
export class CompilePreviews
  extends AppStatePiece<CompilePreviewsHost>
  implements TabLifecycle
{
  /** Held media facts for one use of a node; reading never starts a request or decodes a picture. */
  inputFactsForTab(
    tab: Tab,
    at: OccurrencePlace,
    nodeId: string,
    path: string,
    display = false,
  ): ReturnType<NonNullable<ElaborateOptions["inputFacts"]>> {
    const graph = tab.store.doc.graphs[at.graphId];
    const resolve = (
      this.app.registryForTab(tab) ??
      (display ? this.app.keptRegistryForTab(tab) : undefined)
    )?.resolve;
    if (!graph || !resolve) return undefined;
    const backend = this.app.backendForTab(tab);
    const chosen = videoInputFacts(
      occurrenceWalker(tab.store.doc, resolve),
      display ? backend.fileFacts.displayRead : backend.fileFacts.read,
      { ...at, nodeId, inputId: path },
    );
    return this.recordedInputFactsForTab(tab, at, nodeId, path, chosen);
  }

  /** Supplement captured graph facts only with matching completed-run output. */
  recordedInputFactsForTab(
    tab: Tab,
    at: OccurrencePlace,
    nodeId: string,
    path: string,
    chosen: ReturnType<NonNullable<ElaborateOptions["inputFacts"]>>,
  ): ReturnType<NonNullable<ElaborateOptions["inputFacts"]>> {
    if (chosen && !chosen.pending?.length) return chosen;
    const backend = this.app.backendForTab(tab);
    const execution = this.app.executionForTab(tab);
    if (execution?.status !== "completed" || !execution.artifact) return chosen;
    const recorded = execution.artifact;
    const source = editorInputSource(
      this.app,
      tab,
      { ...at, nodeId, inputId: path },
      undefined,
      () => {
        const registry = this.app.registryForTab(tab);
        if (!registry) return undefined;
        const generation = backend.lookupGeneration.get();
        const extensions = this.app.extensionRevision.get();
        const cached = this.videoFactCompiles.get(tab);
        if (
          cached && sameExecutionDocument(cached.document, tab.store.doc) &&
          cached.registry === registry &&
          cached.connection === backend.id &&
          cached.generation === generation &&
          cached.extensions === extensions &&
          cached.recorded === recorded
        )
          return cached.result;
        const input = this.compileInputForTab(tab, recorded.scope);
        // Compare upstream recipes without asking these same incoming facts recursively.
        const compiled =
          input && compile({ ...input, inputFacts: () => undefined });
        const artifact = compiled?.ok ? mediaRecipe(compiled.artifact, recorded) : undefined;
        const result = artifact && { ok: true as const, artifact };
        this.videoFactCompiles.set(tab, {
          document: tab.store.doc,
          registry,
          connection: backend.id,
          generation,
          extensions,
          recorded,
          result,
        });
        return result;
      },
    );
    if (source?.kind !== "producer") return chosen;
    const descriptor =
      execution.outputs[source.query.nodeId]?.[source.query.outputId];
    const picture = pictureDescriptorFacts(descriptor);
    if (picture) return picture;
    if (
      !workspaceRecord(descriptor) ||
      descriptor["typeId"] !== "VIDEO" ||
      !workspaceRecord(descriptor["meta"])
    )
      return chosen;
    const facts = videoTiming(descriptor["meta"]);
    const { frameCount, frameCountKind: _kind, ...numeric } = facts;
    return {
      ...numeric,
      ...(frameCount === undefined ? {} : { frames: frameCount }),
    };
  }

  private readonly videoFactCompiles = new WeakMap<
    Tab,
    {
      document: WorkflowDocument;
      registry: SchemaRegistry;
      connection: ConnectionId;
      generation: number;
      extensions: number;
      recorded: CompileArtifact;
      result: LiveRecipeResult | undefined;
    }
  >();

  /**
   * The shared CompileInput for a tab's TARGET backend: its registry
   * resolve, identity, schema hash, and capability-negotiated graph wire
   * features (e.g. $typed). Queue compiles (compileTab) and would-run scope
   * previews (CanvasHost's selection highlight) both build from HERE so
   * they can never disagree on capabilities - a $typed-lowered workflow
   * must not preview as an error closure while the actual queue succeeds.
   */
  /** The list counts the last run gives each producer whose recipe is unchanged, worked out for one document. */
  private readonly lastRunEstimates = new WeakMap<
    Tab,
    {
      readonly document: WorkflowDocument;
      readonly registry: SchemaRegistry;
      readonly connection: ConnectionId;
      readonly execution: ExecutionState | undefined;
      readonly extensions: number;
      readonly facts: number;
      readonly files: number;
      readonly counts: ReturnType<typeof lastRunListCounts>;
      readonly fallback: ReturnType<typeof lastRunListCountChoices>;
    }
  >();

  /**
   * Without `lastRunEstimates` the last run's list counts are left out: the workers work them out for each wired part,
   * where the page would compile the whole workflow for them.
   */
  compileInputForTab(
    tab: Tab,
    scope: ExecutionScope,
    lastRunEstimates = true,
  ): CompileInput | undefined {
    const backend = this.app.backendForTab(tab);
    const registry = backend.registry.get();
    if (!registry) return undefined;
    const input = workflowCompileInput(registry, {
      document: tab.store.doc,
      revision: tab.store.revision,
      resolve: this.app.resolverWithVirtualNodes(registry.resolve),
      scope,
      connection: backend.id,
      // An automatic lookup field copied into another node passes on the
      // answer its row shows; a frozen view of a run calls no lookups.
      ...(tab.execution === undefined
        ? {
            lookupAnswers: lookupAnswersOf(backend.lookups),
            fileFacts: backend.fileFacts.read,
            inputFacts: (at: OccurrencePlace, nodeId: string, path: string) =>
              this.inputFactsForTab(tab, at, nodeId, path),
          }
        : {}),
    });
    if (tab.execution !== undefined)
      return {
        ...input,
        listCountChoices:
          this.app.executionForTab(tab)?.artifact?.listCountChoices ?? {},
      };
    if (!lastRunEstimates) return input;
    const execution = this.app.executionForTab(tab);
    const hasListCounts =
      execution?.artifact !== undefined &&
      (execution.artifact.listCountChoices !== undefined ||
        Object.values(execution.nodes).some((node) =>
          Object.values(node.outputs ?? {}).some(
            (output) =>
              output.typeId.startsWith("list<") && output.length !== undefined,
          ),
        ));
    if (!hasListCounts) return input;
    // Verify the producer recipe without last-run estimates; asking the comparison
    // cache here would recursively compile this same tab. Several readers build this
    // input after one edit, so the answer is kept while everything the compile reads is the same.
    const extensions = this.app.extensionRevision.get();
    const facts = backend.lookupGeneration.get(),
      files = backend.fileFacts.generation.get();
    let estimates = this.lastRunEstimates.get(tab);
    if (
      estimates === undefined ||
      !sameExecutionDocument(estimates.document, input.document) ||
      estimates.registry !== registry ||
      estimates.connection !== backend.id ||
      estimates.execution !== execution ||
      estimates.extensions !== extensions ||
      estimates.facts !== facts ||
      estimates.files !== files
    ) {
      const comparison = resolveLiveRecipeForEstimates(input, registry, registry.hash, execution, extensions, facts, [this.liveRecipes.get(tab), this.comparisonCompiles.get(tab)]);
      estimates = {
        document: input.document,
        registry,
        connection: backend.id,
        execution,
        extensions,
        facts,
        files,
        counts: lastRunListCounts(comparison, execution),
        fallback: lastRunListCountChoices(comparison, execution),
      };
      this.lastRunEstimates.set(tab, estimates);
    }
    const { counts, fallback } = estimates;
    return {
      ...input,
      ...(fallback === undefined ? {} : { listCountFallback: fallback }),
      ...(counts === undefined
        ? {}
        : {
            listCountEstimateOf: (instancePath, node, port) =>
              counts[occurrenceKey({ instancePath, node })]?.[port],
          }),
    };
  }

  /**
   * Comparison compiles (exact live companion values): one full-scope
   * compile per (tab, revision, registry) reused across overlay refreshes.
   * NOT the queue path - queue() must always compile fresh (random policies
   * re-roll per queue); this cache only feeds recipe COMPARISON, where
   * liveExactnessFor rejects any random roll outright, so a cached roll can
   * never leak into an exactness verdict. Keyed by the Tab OBJECT (WeakMap):
   * a same-lineage replacement session restarts at revision 0, so an
   * id-keyed entry could answer a fresh session with the OLD session's
   * compile. Validated identical authority promotion carries comparison proof
   * only; the originating store identity still forces full artifacts to refresh.
   * Closed tabs collect without bookkeeping.
   */
  comparisonCompiles = new WeakMap<
    Tab,
    ComparisonCompileEntry<CompileResult>
  >();

  /** Live compiles from the comparison worker, which hold only what the readers of the current document's recipe use. */
  liveRecipes = new WeakMap<
    Tab,
    ComparisonCompileEntry<LiveRecipeResult>
  >();

  readonly comparisonCompilesChanged = createSignal(0);

  private readonly comparisonCompileWorker = new WorkflowViewWorker<
    LiveRecipeInput,
    SentLiveRecipe
  >(
    () => {
      throw new Error("Comparison compile runs on the workflow thread");
    },
    (input, read) => liveRecipe(input, undefined, read).result,
    () => {
      if (!this.app.disposed)
        this.comparisonCompilesChanged.update((version) => version + 1);
    },
    {
      executionOnly: true,
      thread: {
        pool: this.app.workflowThreads,
        kind: "liveRecipe",
        priority: WORKFLOW_PRIORITY_COMPILES,
      },
    },
  );

  private readonly pendingComparisonCompiles = new Map<
    Tab,
    {
      readonly document: WorkflowDocument;
      readonly connection: ConnectionId;
      readonly registry: SchemaRegistry;
      readonly extensions: number;
      readonly facts: number;
      readonly execution: ExecutionState | undefined;
      frame?: number | undefined;
      timer?: ReturnType<typeof setTimeout> | undefined;
    }
  >();

  /** Whether the problems of nodes that cannot run are the same as for an earlier version of the workflow. */
  private readonly availabilityStandsWorker = new WorkflowViewWorker<
    AvailabilityStandsInput,
    boolean
  >(
    () => {
      throw new Error("Availability checks run on the workflow thread");
    },
    (input, read) =>
      input.beforeEdit !== undefined &&
      availabilityStands(input, input.beforeEdit, read),
    () => {
      if (!this.app.disposed)
        this.comparisonCompilesChanged.update((version) => version + 1);
    },
    {
      executionOnly: true,
      thread: {
        pool: this.app.workflowThreads,
        kind: "availabilityStands",
        priority: WORKFLOW_PRIORITY_COMPILES,
      },
    },
  );

  private readonly availabilityDocumentTokens = new WeakMap<
    WorkflowDocument,
    number
  >();

  private lastAvailabilityDocumentToken = 0;

  private readonly availabilityPreviews = new WeakMap<
    Tab,
    {
      readonly document: WorkflowDocument;
      readonly registry: SchemaRegistry;
      readonly connection: ConnectionId;
      readonly extensions: number;
      readonly facts: number;
      readonly execution: ExecutionState | undefined;
      readonly diagnostics: readonly Diagnostic[];
    }
  >();

  /** Live occurrence diagnostics do not depend on node title overrides. */
  previewAvailabilityDiagnostics(tab: Tab): readonly Diagnostic[] | undefined {
    const registry = this.app.registryForTab(tab);
    if (!registry || this.app.disposed) return undefined;
    const connection = this.app.backendForTab(tab).id;
    const extensions = this.app.extensionRevision.get();
    const facts = this.app.backendForTab(tab).lookupGeneration.get();
    const execution = this.app.executionForTab(tab);
    const document = tab.store.doc;
    const cached = this.availabilityPreviews.get(tab);
    if (
      cached &&
      cached.registry === registry &&
      cached.connection === connection &&
      cached.extensions === extensions &&
      cached.facts === facts &&
      cached.execution === execution &&
      (sameExecutionDocument(cached.document, document) ||
        workflowNodeTitlesOnlyChanged(cached.document, document))
    ) {
      if (cached.document !== document)
        this.availabilityPreviews.set(tab, { ...cached, document });
      return cached.diagnostics;
    }
    // After an edit a worker compiles only the wired parts that changed, and the last answer stands when they compile as before.
    if (
      cached &&
      cached.registry === registry &&
      cached.connection === connection &&
      cached.extensions === extensions &&
      cached.facts === facts &&
      cached.execution === execution &&
      execution === undefined &&
      typeof Worker !== "undefined"
    ) {
      const input = this.selectionScopesInput(
        tab,
        [],
        document,
        cached.document,
      );
      if (!input) return undefined;
      const { nodeIds: _nodeIds, ...compileInput } = input;
      const backend = this.app.backendForTab(tab);
      let token = this.availabilityDocumentTokens.get(cached.document);
      if (token === undefined)
        this.availabilityDocumentTokens.set(
          cached.document,
          (token = ++this.lastAvailabilityDocumentToken),
        );
      const snapshot = this.availabilityStandsWorker.snapshot(
        tab.id,
        { ...compileInput, beforeEdit: cached.document },
        JSON.stringify([
          connection,
          registry.hash,
          extensions,
          compileInput.locale,
          backend.lookupGeneration.get(),
          backend.fileFacts.generation.get(),
          tab.execution,
          token,
        ]),
        this.selectionScopesReads(tab),
      );
      if (snapshot.pending || snapshot.result === undefined) return undefined;
      if (snapshot.result) {
        this.availabilityPreviews.set(tab, { ...cached, document });
        return cached.diagnostics;
      }
    }
    const result = this.previewComparisonCompile(tab);
    if (result === undefined) return undefined;
    const diagnostics = result.ok
      ? []
      : result.diagnostics.filter(isAvailabilityProblem);
    this.availabilityPreviews.set(tab, {
      document,
      registry,
      connection,
      extensions,
      facts,
      execution,
      diagnostics,
    });
    return diagnostics;
  }

  /** Paint edits first; comparison-only diagnostics and previews wait for a pause. */
  previewComparisonCompile(tab: Tab): LiveRecipeResult | undefined {
    const registry = this.app.registryForTab(tab);
    if (!registry || this.app.disposed || this.app.workflowCatalogPending(tab))
      return undefined;
    const extensions = this.app.extensionRevision.get();
    const backend = this.app.backendForTab(tab);
    const connection = backend.id;
    const facts = backend.lookupGeneration.get();
    const execution = this.app.executionForTab(tab);
    for (const cached of [
      this.liveRecipes.get(tab),
      this.comparisonCompiles.get(tab),
    ]) {
      if (
        cached &&
        sameExecutionDocument(cached.document, tab.store.doc) &&
        cached.connection === connection &&
        cached.registry === registry &&
        cached.extensions === extensions &&
        cached.facts === facts &&
        cached.execution === execution
      )
        return cached.result;
    }
    if (typeof Worker !== "undefined") {
      const input = this.selectionScopesInput(tab, [], tab.store.doc);
      if (!input) return undefined;
      const { nodeIds: _nodeIds, ...compileInput } = input;
      const signature = JSON.stringify([
        connection,
        registry.hash,
        extensions,
        compileInput.locale,
        backend.lookupGeneration.get(),
        backend.fileFacts.generation.get(),
        tab.execution,
      ]);
      const snapshot = this.comparisonCompileWorker.snapshot(
        tab.id,
        { ...compileInput, signature },
        signature,
        this.selectionScopesReads(tab),
      );
      if (snapshot.pending || snapshot.result === undefined) return undefined;
      const sent = snapshot.result;
      const result: LiveRecipeResult = sent.ok
        ? {
            ok: true,
            artifact: Object.freeze({
              ...sent.artifact,
              snapshot: tab.store.doc,
              revision: tab.store.revision,
            }),
          }
        : sent;
      this.liveRecipes.set(tab, {
        store: tab.store,
        revision: tab.store.revision,
        document: tab.store.doc,
        connection,
        registry,
        extensions,
        facts,
        execution,
        result,
      });
      return result;
    }
    const pending = this.pendingComparisonCompiles.get(tab);
    if (
      pending &&
      sameExecutionDocument(pending.document, tab.store.doc) &&
      pending.connection === connection &&
      pending.registry === registry &&
      pending.extensions === extensions &&
      pending.facts === facts &&
      pending.execution === execution
    )
      return undefined;
    if (pending?.frame !== undefined) cancelAnimationFrame(pending.frame);
    if (pending?.timer !== undefined) clearTimeout(pending.timer);
    const request: NonNullable<typeof pending> = {
      document: tab.store.doc,
      connection,
      registry,
      extensions,
      facts,
      execution,
    };
    this.pendingComparisonCompiles.set(tab, request);
    request.frame = requestAnimationFrame(() => {
      request.frame = undefined;
      request.timer = setTimeout(() => {
        this.pendingComparisonCompiles.delete(tab);
        if (
          this.app.disposed ||
          !this.app.tabs.get().includes(tab) ||
          !sameExecutionDocument(request.document, tab.store.doc) ||
          this.app.backendForTab(tab).id !== connection ||
          this.app.registryForTab(tab) !== registry ||
          this.app.extensionRevision.get() !== extensions
        )
          return;
        if (this.compileTabCached(tab) !== undefined) {
          this.comparisonCompilesChanged.update((version) => version + 1);
        }
      }, 100);
    });
    return undefined;
  }

  compileTabCached(tab: Tab): CompileResult | undefined {
    const registry = this.app.registryForTab(tab);
    if (!registry || this.app.workflowCatalogPending(tab)) return undefined;
    const extensions = this.app.extensionRevision.get();
    const cached = this.comparisonCompiles.get(tab);
    const connection = this.app.backendForTab(tab).id;
    const facts = this.app.backendForTab(tab).lookupGeneration.get();
    const execution = this.app.executionForTab(tab);
    if (
      cached &&
      cached.store === tab.store &&
      cached.revision === tab.store.revision &&
      cached.connection === connection &&
      cached.registry === registry &&
      cached.extensions === extensions &&
      cached.facts === facts &&
      cached.execution === execution
    ) {
      return cached.result;
    }
    const result = this.app.compileTab(tab);
    if (result) {
      this.comparisonCompiles.set(tab, {
        store: tab.store,
        revision: tab.store.revision,
        document: tab.store.doc,
        connection,
        registry,
        extensions,
        facts,
        execution,
        result,
      });
    }
    return result;
  }

  /** One full would-run projection per execution document and compile target. */
  private readonly scopeClosureWorker = new WorkflowViewWorker<
    ComparisonCompileInput,
    ScopeClosure | null
  >(
    () => {
      throw new Error("Scope closure runs on the workflow thread");
    },
    fullScopeClosure,
    () => {
      if (!this.app.disposed)
        this.comparisonCompilesChanged.update((version) => version + 1);
    },
    {
      executionOnly: true,
      thread: {
        pool: this.app.workflowThreads,
        kind: "scopeClosure",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );

  private readonly scopeClosureExecutions = new WeakMap<
    Tab,
    {
      readonly execution: ExecutionState | undefined;
      readonly generation: number;
    }
  >();

  private scopeClosures = new WeakMap<
    Tab,
    {
      revision: number;
      document: WorkflowDocument;
      schemaHash: string;
      connection: ConnectionId;
      graphFeatures: string;
      resolve: CompileInput["resolve"];
      facts: number;
      execution: ExecutionState | undefined;
      closure?: ScopeClosure;
    }
  >();

  private readonly scopeClosuresGiven = new WeakMap<
    Tab,
    { readonly result: ScopeClosure; readonly closure: ScopeClosure }
  >();

  scopeClosureCached(tab: Tab): ScopeClosure | undefined {
    const input = this.compileInputForTab(tab, { kind: "full" });
    if (!input || this.app.disposed) return undefined;
    if (typeof Worker !== "undefined") {
      if (!documentHasLazySelector(input.document, input.resolve))
        return undefined;
      const workerInput = this.selectionScopesInput(tab, []);
      if (!workerInput) return undefined;
      const { nodeIds: _nodeIds, ...projection } = workerInput;
      const backend = this.app.backendForTab(tab);
      const execution = this.app.executionForTab(tab);
      let held = this.scopeClosureExecutions.get(tab);
      if (!held || held.execution !== execution) {
        held = { execution, generation: (held?.generation ?? 0) + 1 };
        this.scopeClosureExecutions.set(tab, held);
      }
      const snapshot = this.scopeClosureWorker.snapshot(
        tab.id,
        projection,
        JSON.stringify([
          input.connection,
          input.schemaHash,
          input.graphFeatures,
          this.app.extensionRevision.get(),
          projection.locale,
          backend.lookupGeneration.get(),
          backend.fileFacts.generation.get(),
          tab.execution,
          held.generation,
        ]),
        this.selectionScopesReads(tab),
      );
      // A previous document's inactive branches must not paint while this one is pending.
      if (snapshot.pending || snapshot.result == null) return undefined;
      // The same object while the answer and the revision are the same, so a reader can tell that nothing changed.
      const given = this.scopeClosuresGiven.get(tab);
      if (
        given !== undefined &&
        given.result === snapshot.result &&
        given.closure.revision === tab.store.revision
      )
        return given.closure;
      const closure = { ...snapshot.result, revision: tab.store.revision };
      this.scopeClosuresGiven.set(tab, { result: snapshot.result, closure });
      return closure;
    }
    const graphFeatures = JSON.stringify(input.graphFeatures ?? []);
    const facts = this.app.backendForTab(tab).lookupGeneration.get();
    const execution = this.app.executionForTab(tab);
    const cached = this.scopeClosures.get(tab);
    if (
      cached &&
      sameExecutionDocument(cached.document, input.document) &&
      cached.schemaHash === input.schemaHash &&
      cached.connection === input.connection &&
      cached.graphFeatures === graphFeatures &&
      cached.facts === facts &&
      cached.execution === execution &&
      cached.resolve === input.resolve
    ) {
      return cached.closure && cached.revision !== tab.store.revision
        ? { ...cached.closure, revision: tab.store.revision }
        : cached.closure;
    }
    // A full would-run compile per revision is only worth paying when the
    // document can actually produce lazy-selector cones. Selector-less
    // documents (the common case, incl. large graphs) provably yield an
    // empty inactiveExclusive map, so skip the compile entirely.
    const closure = documentHasLazySelector(input.document, input.resolve)
      ? scopeClosure(input)
      : undefined;
    this.scopeClosures.set(tab, {
      revision: tab.store.revision,
      document: input.document,
      schemaHash: input.schemaHash,
      connection: input.connection,
      graphFeatures,
      resolve: input.resolve,
      facts,
      execution,
      ...(closure ? { closure } : {}),
    });
    return closure;
  }

  readonly selectionScopesChanged = createSignal(0);

  private readonly selectionScopePreviews = new WeakMap<
    Tab,
    {
      readonly document: WorkflowDocument;
      readonly registry: SchemaRegistry | undefined;
      readonly extensions: number;
      readonly locale: string;
      readonly keys: Set<string>;
      readonly lookupGeneration: number;
      readonly fileGeneration: number;
      readonly execution: ReturnType<AppState["executionForTab"]>;
      readonly backend: ReturnType<AppState["backendForTab"]>;
      readonly frozenExecution: Tab["execution"];
      readonly generation: number;
      readonly read: (query: ViewRead) => unknown;
    }
  >();

  readonly selectionScopesWorker = new WorkflowViewWorker<
    SelectionScopesInput,
    Omit<SelectionExecutionScopes, "analysis">
  >(
    () => {
      throw new Error("Selection scopes run on the workflow thread");
    },
    (input, read) => {
      const { analysis: _analysis, ...result } = selectionExecutionScopes(
        input,
        read,
      ) ?? { analysis: undefined };
      return result;
    },
    () => {
      if (!this.app.disposed)
        this.selectionScopesChanged.update((version) => version + 1);
    },
    {
      executionOnly: true,
      thread: {
        pool: this.app.workflowThreads,
        kind: "selectionScopes",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );

  private selectionScopesInput(
    tab: Tab,
    nodeIds: readonly string[],
    document = tab.store.doc,
    beforeEdit?: WorkflowDocument,
  ): SelectionScopesInput | undefined {
    if (this.app.workflowCatalogPending(tab)) return undefined;
    const input = this.compileInputForTab(tab, { kind: "full" }, false);
    const registry = this.app.registryForTab(tab);
    if (!input || !registry) return undefined;
    const backend = this.app.backendForTab(tab);
    const execution =
      tab.execution === undefined && backend.protocol === "dinkster"
        ? this.app.executionForTab(tab)
        : undefined;
    const ran =
      execution?.status === "completed"
        ? this.lastRunInput(execution)
        : undefined;
    const virtualSchemas = this.app.virtualNodeSchemas();
    return {
      document,
      schemas: usedSchemasForMap(
        document,
        registry.schemas,
        virtualSchemas,
        beforeEdit,
      ),
      virtualSchemas,
      typeDisplayNames: registry.resolve.typeDisplayNames,
      typeAcceptance: registry.resolve.typeAcceptance?.(),
      revision: input.revision,
      connection: input.connection,
      schemaHash: input.schemaHash,
      graphFeatures: input.graphFeatures,
      nodeIds,
      locale: activeLocale.get().tag,
      ...(input.listCountChoices === undefined
        ? {}
        : { listCountChoices: input.listCountChoices }),
      heldFacts: tab.execution === undefined,
      ...(ran === undefined ? {} : { execution: ran }),
    };
  }

  private readonly lastRunInputs = new WeakMap<
    ExecutionState,
    {
      readonly from: readonly unknown[];
      readonly input: NonNullable<SelectionScopesInput["execution"]>;
    }
  >();

  private lastRunInput(
    execution: ExecutionState,
  ): SelectionScopesInput["execution"] {
    if (execution.artifact === undefined) return undefined;
    const from = [
      execution.artifact,
      execution.ref.connection,
      execution.nodes,
      execution.outputs,
    ];
    const known = this.lastRunInputs.get(execution);
    if (
      known !== undefined &&
      known.from.every((value, index) => value === from[index])
    )
      return known.input;
    const input = {
      artifact: execution.artifact,
      connection: execution.ref.connection,
      runtimeIds: [
        ...Object.keys(execution.nodes),
        ...Object.keys(execution.outputs),
      ],
      outputs: execution.outputs,
      nodes: execution.nodes,
    };
    this.lastRunInputs.set(execution, { from, input });
    return input;
  }

  private selectionScopesReads(tab: Tab): (query: ViewRead) => unknown {
    const backend = this.app.backendForTab(tab);
    const lookup =
      tab.execution === undefined
        ? lookupAnswersOf({ entry: backend.lookups.snapshot() })
        : undefined;
    const file =
      tab.execution === undefined ? backend.fileFacts.snapshot() : undefined;
    return ({ method, args }) =>
      method === "lookup"
        ? lookup?.(
            ...(args as Parameters<NonNullable<CompileInput["lookupAnswers"]>>),
          )
        : method === "file"
          ? file?.(
              ...(args as Parameters<NonNullable<CompileInput["fileFacts"]>>),
            )
          : undefined;
  }

  private nextQueueRead = 0;

  // Unlike a hover preview, a queue action cannot supersede an earlier click.
  private async queueRead<T>(tab: Tab, kind: "selectionScopes" | "queueCompile", input: SelectionScopesInput | QueueCompileInput): Promise<T | undefined> {
    const thread = this.app.workflowThreads.threadFor(input.document.lineage);
    const slot = `queue:${++this.nextQueueRead}`;
    const read = this.selectionScopesReads(tab);
    try {
      return await new Promise<T | undefined>((resolve) => {
        thread.submit<typeof input, T>(slot, kind, WORKFLOW_PRIORITY_COMPILES, input, undefined, {
          read: (query) => query.method === "pick" ? Math.floor(Math.random() * Number(query.args[0])) : read(query),
          onResult: (_, result) => resolve(result),
          onError: () => resolve(undefined),
        });
      });
    } finally {
      thread.releaseSlot(slot);
    }
  }

  private queueCurrent(tab: Tab, input: ComparisonCompileInput, registry: SchemaRegistry | undefined): boolean {
    if (this.app.disposed || !this.app.tabs.get().includes(tab)) return false;
    if (this.app.registryForTab(tab) === registry && sameExecutionDocument(tab.store.doc, input.document)) return true;
    this.app.showTransientStatus(t("queue.workflowChanged"), { tone: "error" });
    return false;
  }

  async queuedScopes(tab: Tab, nodeIds: readonly string[]) {
    const input = this.selectionScopesInput(tab, nodeIds);
    if (!input) return undefined;
    if (typeof Worker !== "undefined") {
      const registry = this.app.registryForTab(tab);
      const result = await this.queueRead<Omit<SelectionExecutionScopes, "analysis"> & { last: readonly string[] }>(tab, "selectionScopes", input);
      if (!this.queueCurrent(tab, input, registry)) return undefined;
      if (result) return result;
    }
    const scopes = selectionExecutionScopes(input, this.selectionScopesReads(tab));
    return scopes && { ...scopes, last: scopes.analysis.last };
  }

  async queuedCompile(tab: Tab, scope: ExecutionScope, machines: MachinePlan | undefined, executionBypass: CompileInput['executionBypass'], requireLookupAnswers = false) {
    const input = this.selectionScopesInput(tab, []);
    const registry = this.app.registryForTab(tab);
    if (!input || !registry) return undefined;
    const prepared = await this.queueRead<ReturnType<typeof queueCompile>>(tab, "queueCompile", { ...input, scope, machines, executionBypass, requireLookupAnswers });
    if (!this.queueCurrent(tab, input, registry)) return undefined;
    if (!prepared) return { result: this.app.compileTab(tab, scope, undefined, undefined, machines, executionBypass, requireLookupAnswers) };
    if (prepared.result.ok) this.app.retainedRegistries.set(deepFreeze(prepared.result.artifact), registry);
    return prepared;
  }

  /** Availability is advisory; queue actions still validate the current document. */
  previewSelectionExecutionScopes(
    tab: Tab,
    nodeIds: readonly string[],
  ): Omit<SelectionExecutionScopes, "analysis"> | undefined {
    const document = tab.store.doc;
    const registry = this.app.registryForTab(tab);
    const extensions = this.app.extensionRevision.get();
    const locale = activeLocale.get().tag;
    const backend = this.app.backendForTab(tab);
    const lookupGeneration = backend.lookupGeneration.get();
    const fileGeneration = backend.fileFacts.generation.get();
    const execution = this.app.executionForTab(tab);
    const selection = JSON.stringify([...nodeIds].sort());
    let cached = this.selectionScopePreviews.get(tab);
    // Node positions and styling cannot change an execution closure. Keep the
    // answer across view-only commands, but never across semantic changes.
    const sameDocument =
      cached !== undefined && sameExecutionDocument(cached.document, document);
    if (
      !cached ||
      !sameDocument ||
      cached.registry !== registry ||
      cached.extensions !== extensions ||
      cached.locale !== locale ||
      cached.lookupGeneration !== lookupGeneration ||
      cached.fileGeneration !== fileGeneration ||
      cached.backend !== backend ||
      cached.frozenExecution !== tab.execution ||
      cached.execution?.key !== execution?.key ||
      cached.execution?.status !== execution?.status ||
      cached.execution?.artifact !== execution?.artifact ||
      cached.execution?.outputs !== execution?.outputs ||
      JSON.stringify(Object.keys(cached.execution?.nodes ?? {})) !==
        JSON.stringify(Object.keys(execution?.nodes ?? {}))
    ) {
      cached = {
        document,
        registry,
        extensions,
        locale,
        keys: cached?.keys ?? new Set(),
        lookupGeneration,
        fileGeneration,
        backend,
        frozenExecution: tab.execution,
        execution,
        generation: (cached?.generation ?? 0) + 1,
        read: this.selectionScopesReads(tab),
      };
      this.selectionScopePreviews.set(tab, cached);
    }
    const input = this.selectionScopesInput(tab, nodeIds, cached.document);
    if (!input) return undefined;
    const key = JSON.stringify([tab.id, selection]);
    cached.keys.add(key);
    const snapshot = this.selectionScopesWorker.snapshot(
      key,
      input,
      JSON.stringify([
        cached.generation,
        extensions,
        locale,
        input.connection,
        input.schemaHash,
        input.graphFeatures,
        tab.execution,
      ]),
      cached.read,
    );
    return snapshot.pending ? undefined : snapshot.result;
  }

  /**
   * Derive the executable scopes for the current root-graph selection. A
   * subgraph instance expands to its descendant output occurrences because
   * instances themselves do not survive prompt flattening.
   */
  selectionExecutionScopes(
    tab: Tab,
    nodeIds: readonly string[],
  ): SelectionExecutionScopes | undefined {
    const input = this.selectionScopesInput(tab, nodeIds);
    return (
      input && selectionExecutionScopes(input, this.selectionScopesReads(tab))
    );
  }

  /**
   * A proven continuation replaces the tab's session with the same document:
   * its comparison recipes carry over to the replacement tab.
   */
  sessionContinued(
    current: Tab,
    replacement: Tab,
    session: DocumentSession,
    sameDocument: boolean,
    backend: Backend,
  ): void {
    const comparison = this.comparisonCompiles.get(current);
    if (
      sameDocument &&
      comparison &&
      sameExecutionDocument(comparison.document, current.store.doc) &&
      comparison.registry === this.app.registryForTab(current) &&
      comparison.connection === backend.id &&
      comparison.extensions === this.app.extensionRevision.get()
    ) {
      // Proven continuation preserves comparison recipes, not a current-session
      // artifact: the cached store remains the predecessor for full compiles.
      this.comparisonCompiles.set(replacement, {
        ...comparison,
        document: session.doc,
      });
    }
    const recipe = this.liveRecipes.get(current);
    if (
      sameDocument &&
      recipe &&
      sameExecutionDocument(recipe.document, current.store.doc) &&
      recipe.registry === this.app.registryForTab(current) &&
      recipe.connection === backend.id &&
      recipe.extensions === this.app.extensionRevision.get()
    ) {
      this.liveRecipes.set(replacement, { ...recipe, document: session.doc });
    }
  }

  releaseObsoleteSelectionScopes(tab: Tab): void {
    const cached = this.selectionScopePreviews.get(tab);
    if (cached && !sameExecutionDocument(cached.document, tab.store.doc))
      this.releaseSelectionScopes(tab);
  }

  private releaseSelectionScopes(tab: Tab): void {
    for (const key of this.selectionScopePreviews.get(tab)?.keys ?? [])
      this.selectionScopesWorker.release(key);
    this.selectionScopePreviews.delete(tab);
  }

  /** A tab id that no longer names this session stops its work on the workflow threads. */
  sessionReleased(id: string, tab: Tab): void {
    this.comparisonCompileWorker.release(id);
    this.availabilityStandsWorker.release(id);
    this.scopeClosureWorker.release(id);
    this.releaseSelectionScopes(tab);
  }

  /** A tab whose backend now answers for another signed-in person keeps no comparison or availability preview. */
  principalChanged(tab: Tab): void {
    this.comparisonCompiles.delete(tab);
    this.availabilityPreviews.delete(tab);
  }

  dispose(): void {
    for (const request of this.pendingComparisonCompiles.values()) {
      if (request.frame !== undefined) cancelAnimationFrame(request.frame);
      if (request.timer !== undefined) clearTimeout(request.timer);
    }
    this.pendingComparisonCompiles.clear();
    this.comparisonCompileWorker.dispose();
    this.availabilityStandsWorker.dispose();
    this.scopeClosureWorker.dispose();
  }
}

/**
 * True when any node in any graph resolves to a schema with a lazy-switch
 * `selector`. Cheap O(nodes) scan with per-type memoization; gates the full
 * would-run closure compile in scopeClosureCached.
 */
export function documentHasLazySelector(
  document: WorkflowDocument,
  resolve: CompileInput["resolve"],
): boolean {
  const byType = new Map<string, boolean>();
  for (const graph of Object.values(document.graphs)) {
    for (const node of Object.values(graph.nodes)) {
      let has = byType.get(node.type);
      if (has === undefined) {
        has = resolve(node.type)?.selector !== undefined;
        byType.set(node.type, has);
      }
      if (has) return true;
    }
  }
  return false;
}

function workflowNodeTitlesOnlyChanged(
  current: WorkflowDocument,
  candidate: WorkflowDocument,
): boolean {
  if (!sameExcept(current, candidate, "graphs")) return false;
  if (
    Object.keys(current.graphs).length !== Object.keys(candidate.graphs).length
  )
    return false;
  return Object.entries(candidate.graphs).every(([id, graph]) => {
    const before = current.graphs[id];
    if (before === graph) return true;
    if (
      !before ||
      !sameExcept(before, graph, "nodes") ||
      Object.keys(before.nodes).length !== Object.keys(graph.nodes).length
    )
      return false;
    return Object.entries(graph.nodes).every(([nodeId, node]) => {
      const previous = before.nodes[nodeId];
      return (
        previous === node ||
        (previous !== undefined &&
          (previous.title === undefined ||
            typeof previous.title === "string") &&
          (node.title === undefined || typeof node.title === "string") &&
          sameExcept(previous, node, "title"))
      );
    });
  });
}
