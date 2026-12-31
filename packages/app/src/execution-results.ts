
import { canonicalJson, regionOutputMetadataOf, automaticValuesOfJob, compile, loadDocument, nodeStatesFromDinksterJob, subgraphDefIdOf, type NodeOutputSummary, type NodeProgress, type WorkflowDocument } from "@dinkster/core"
import { hydrateDinksterTerminalExecution, type ExecutionStore, type ExecutionState, type HistoryRunRecord, type PrepareExecutionHydration, type SchemaRegistry } from "@dinkster/client"
import { activeProjectId } from "./projects.js"
import { executionResultsKey, loadExecutionResults, persistedCompileProof, removeExecutionResult, type ExecutionResultBackendIdentity, type PersistedExecutionResult } from "./execution-result-persistence.js"
import { workspaceRecord } from "./app-state-workspace-events.js"
import { type Backend } from "./app-state-persistence.js"
import type { AppState } from "./app-state.js";
import { AppStatePiece } from "./app-state-piece.js";
import { previewTrace } from "./preview-trace.js";

type ExecutionResultsHost = Pick<
  AppState,
  | "store"
  | "disposed"
  | "backends"
  | "backendClientId"
  | "packLocaleSources"
  | "assetConnectionGenerations"
  | "retainedRegistries"
  | "backendFor"
>;

/**
 * Finished runs brought back into the execution store: the results this
 * browser saved for a backend, restored after a reload once the engine's
 * history and the run's document still prove them, and the outputs of
 * finished runs that come back from a reconnect without them.
 */
export class ExecutionResults extends AppStatePiece<ExecutionResultsHost> {
  backendHistoryChanged(backend: Backend): void {
    this.app.store.invalidateRestored(backend.id);
    this.refreshPersistedExecutionResults();
  }

  executionResultIdentity(
    backend: Backend,
    registry: SchemaRegistry | undefined = backend.registry.get(),
  ): ExecutionResultBackendIdentity | undefined {
    if (backend.protocol !== "dinkster" || registry?.server === undefined)
      return undefined;
    return {
      connection: backend.id,
      baseUrl: backend.baseUrl,
      clientId: `${this.app.backendClientId}:${backend.id}`,
      serverVersion: registry.server.version,
      schemaWire: registry.server.schemaWire,
    };
  }

  private async validatedExecutionResult(
    backend: Backend & { readonly protocol: "dinkster" },
    registry: SchemaRegistry,
    result: PersistedExecutionResult,
    stillCurrent: () => boolean,
    document: WorkflowDocument,
    historyScope: string,
    history: HistoryRunRecord,
  ): Promise<
    Parameters<ExecutionStore["restoreCompleted"]>[0] | null | undefined
  > {
    if (
      result.ref.connection !== backend.id ||
      result.proof.connection !== backend.id
    )
      return undefined;
    // The catalog hash includes installation metadata. Across a catalog
    // change, require the original source to attest every used interface.
    const changedCatalog = result.proof.schemaHash !== registry.hash;
    if (changedCatalog) {
      for (const graph of Object.values(document.graphs)) {
        for (const node of Object.values(graph.nodes)) {
          if (subgraphDefIdOf(node.type) !== undefined) continue;
          const stamp = document.environment?.nodes[node.type];
          const schema = registry.resolve(node.type);
          if (!stamp || stamp.signature !== schema?.signature || stamp.pack !== schema.pack)
            return null;
        }
      }
    }
    if (
      history.scope !== historyScope ||
      history.state !== "completed" ||
      history.jobRef !== result.jobRef ||
      history.clientId !== result.backend.clientId ||
      history.jobId !== result.ref.prompt ||
      history.sourceDocument !== result.sourceDocument ||
      history.principalId !== result.submittedBy?.principalId ||
      history.principalKind !== result.submittedBy?.kind
    )
      return undefined;
    if (!stillCurrent()) return null;
    const job = changedCatalog ? undefined : await backend.connection.fetchJob(result.ref.prompt);
    if (
      job !== undefined &&
      (job.state !== "completed" ||
        job.jobRef !== result.jobRef ||
        job.sourceDocument !== result.sourceDocument ||
        job.submittedBy?.principalId !== result.submittedBy?.principalId ||
        job.submittedBy?.kind !== result.submittedBy?.kind)
    )
      return undefined;
    if (!stillCurrent()) return null;
    const choices = new Map(
      (result.proof.choices ?? []).map((choice) => [
        JSON.stringify([choice.graph, choice.selector]),
        choice.candidate,
      ]),
    );
    const compiled = compile({
      document,
      revision: result.proof.revision,
      resolve: registry.resolve,
      scope: result.proof.scope,
      connection: backend.id,
      schemaHash: registry.hash,
      executionBypass: result.proof.executionBypass,
      listCountChoices: result.proof.listCountChoices ?? {},
      candidateOverride: ({ graph, selector, candidates }) => {
        const choice = choices.get(JSON.stringify([graph, selector]));
        return choice !== undefined && candidates.includes(choice)
          ? choice
          : undefined;
      },
      pickCandidate: () => 0,
      ...(registry.graphFeatures === undefined
        ? {}
        : { graphFeatures: registry.graphFeatures }),
    });
    if (!compiled.ok) return changedCatalog ? null : undefined;
    // Compare the entire lowered recipe under the recorded hash, but install
    // only the freshly compiled artifact. Never carry live values across drift.
    const proof = persistedCompileProof(changedCatalog
      ? { ...compiled.artifact, schemaHash: result.proof.schemaHash }
      : compiled.artifact);
    if (canonicalJson(proof) !== canonicalJson(result.proof))
      return changedCatalog ? null : undefined;

    // A restart drops live job values, but sealed saved files remain server-owned.
    // Never use browser descriptors or terminal output roots to revive intermediates.
    const terminal =
      job === undefined
        ? await backend.connection.fetchTerminalResultAssets(
            result.jobRef,
            result.ref.prompt,
            historyScope,
          )
        : undefined;
    if (!stillCurrent()) return null;
    if (
      job === undefined &&
      (terminal === undefined || terminal.state !== "completed")
    )
      return terminal === undefined && !changedCatalog ? undefined : null;
    // Aggregate completeness also covers unrelated outputs; each saved file
    // carries its own authority for the original and associated preview.
    const artifacts =
      job?.artifacts ??
      terminal?.offers.flatMap((offer) =>
        offer.artifact === undefined || !offer.complete ? [] : [offer.artifact],
      ) ?? [];
    const jobNodes = job === undefined ? {} : nodeStatesFromDinksterJob(job);
    const targets = workspaceRecord(job?.outputs) ? job.outputs : {};
    const nodes: Record<string, NodeProgress> = {};
    const outputs: Record<string, Record<string, unknown>> = {};
    let retry = false;
    for (const [nodeId, progress] of Object.entries(jobNodes)) {
      if (progress.state !== "done" && progress.state !== "cached") continue;
      const descriptors = targets[nodeId];
      const hints = result.nodes[nodeId]?.outputs;
      const outputIds = new Set([...Object.keys(hints ?? {}), ...Object.keys(progress.outputs ?? {})]);
      if (progress.unmadeOutputs?.length)
        nodes[nodeId] = {
          state: progress.state,
          unmadeOutputs: progress.unmadeOutputs,
        };
      for (const outputId of outputIds) {
        if (!stillCurrent() || !this.app.store.canRestoreCompleted(result.ref))
          return null;
        // A type is only a hint for the preview loader. Never revive a cached
        // URL or value: the rendition read still has to succeed for this job.
        const target = progress.outputs?.[outputId];
        const hint = hints?.[outputId];
        const typeId = target?.typeId ?? hint?.typeId;
        if (typeof typeId !== "string" || progress.unmadeOutputs?.includes(outputId)) continue;
        const inline = target?.value !== undefined || hint?.inline || (hint && "value" in hint);
        if (!inline && typeId !== "REGION") {
          nodes[nodeId] = {
            ...progress,
            outputs: { ...nodes[nodeId]?.outputs, [outputId]: target ?? { typeId } },
          };
          // The Runs panel also needs the live target's descriptor for its thumbnail.
          if (target && workspaceRecord(descriptors))
            outputs[nodeId] = { ...outputs[nodeId], [outputId]: descriptors[outputId] };
          continue;
        }
        // Inline companions require an authoritative value. A service failure
        // must not strand independent previews or trigger a retry per port.
        if (retry) continue;
        const peek = await backend.connection
          .values()
          .peek({ jobId: result.ref.prompt, nodeId, outputId });
        if (!stillCurrent() || !this.app.store.canRestoreCompleted(result.ref))
          return null;
        if (!peek.available) {
          if (
            peek.status === 0 ||
            peek.status === 408 ||
            peek.status === 429 ||
            peek.status >= 500 ||
            peek.reason === "malformed-response"
          )
            retry = true;
          continue;
        }
        const descriptor = peek.descriptor;
        const meta =
          descriptor.typeId === "REGION"
            ? regionOutputMetadataOf(descriptor.meta)
            : undefined;
        const summary: NodeOutputSummary = {
          typeId: descriptor.typeId,
          ...(descriptor.length === undefined
            ? {}
            : { length: descriptor.length }),
          ...(descriptor.value === undefined
            ? {}
            : { value: descriptor.value }),
          ...(meta === undefined ? {} : { meta }),
        };
        nodes[nodeId] = {
          ...progress,
          outputs: { ...nodes[nodeId]?.outputs, [outputId]: summary },
        };
        outputs[nodeId] = { ...outputs[nodeId], [outputId]: descriptor };
      }
    }
    for (const artifact of artifacts) {
      const progress =
        job === undefined ? { state: "done" as const } : jobNodes[artifact.nodeId];
      if (
        (progress?.state === "done" || progress?.state === "cached") &&
        nodes[artifact.nodeId] === undefined
      ) {
        nodes[artifact.nodeId] = progress;
      }
    }
    if (retry && artifacts.length === 0 && !Object.values(nodes).some(node => node.outputs)) return null;
    if (Object.keys(nodes).length === 0) return changedCatalog ? null : undefined;
    return {
      ref: result.ref,
      artifact: compiled.artifact,
      nodes,
      outputs,
      artifacts,
      ...(result.submittedBy === undefined
        ? {}
        : { submittedBy: result.submittedBy }),
      automaticValues: job === undefined ? [] : automaticValuesOfJob(job),
      jobRef: result.jobRef,
      sourceDocument: result.sourceDocument,
      ...(history.workflowName === undefined
        ? {}
        : { workflowName: history.workflowName }),
      queuedAt: result.queuedAt,
      endedAt: result.endedAt,
    };
  }

  private readonly resultRestorations = new WeakMap<
    Backend,
    { dirty: boolean }
  >();

  private pendingResultRestorations = 0;

  refreshPersistedExecutionResults(): void {
    for (const backend of this.app.backends.get()) {
      if (backend.protocol !== "dinkster") continue;
      const pending = this.resultRestorations.get(backend);
      if (pending !== undefined) {
        pending.dirty = true;
        continue;
      }
      const request = { dirty: true };
      this.resultRestorations.set(backend, request);
      void (async () => {
        try {
          while (
            request.dirty &&
            !this.app.disposed &&
            this.app.backends.get().includes(backend)
          ) {
            request.dirty = false;
            const registry = backend.registry.get();
            if (
              registry === undefined ||
              backend.schemaState.get().status !== "ready"
            )
              return;
            await this.restoreExecutionResults(
              backend,
              registry,
              () => backend.schemaState.get().status === "ready",
            );
          }
        } finally {
          this.resultRestorations.delete(backend);
        }
      })();
    }
  }

  async restoreExecutionResults(
    backend: Backend & { readonly protocol: "dinkster" },
    registry: SchemaRegistry,
    schemasCurrent: () => boolean,
  ): Promise<void> {
    const identity = this.executionResultIdentity(backend, registry);
    if (identity === undefined || !schemasCurrent()) return previewTrace("restore", "not-ready");
    const scope = executionResultsKey();
    const generation = backend.connection.historyGeneration.get();
    let connectionChanged = false;
    const unsubscribe = backend.connection.status.subscribe(() => {
      connectionChanged = true;
    });
    const current = (): boolean => {
      const held = backend.registry.get();
      return (
        !this.app.disposed &&
        !connectionChanged &&
        generation === backend.connection.historyGeneration.get() &&
        executionResultsKey() === scope &&
        this.app.backends.get().includes(backend) &&
        schemasCurrent() &&
        (held === registry ||
          (held !== undefined && this.app.packLocaleSources.get(held) === registry))
      );
    };
    this.pendingResultRestorations += 1;
    try {
      const results = loadExecutionResults(identity);
      if (!results.length) previewTrace("restore", "empty");
      if (!results.length) return;
      const historyScope = await backend.connection.historyScope();
      for (const result of results) {
        if (!current()) return previewTrace("restore", "obsolete");
        if (!this.app.store.canRestoreCompleted(result.ref)) {
          previewTrace("restore", "occupied");
          continue;
        }
        let held = this.app.store.get(result.ref);
        const resultCurrent = (): boolean =>
          current() && this.app.store.get(result.ref) === held;
        try {
          const history = await backend.connection.getHistoryRun(result.jobRef, historyScope);
          if (!resultCurrent()) return previewTrace("restore", "obsolete");
          // Absence in this authority says nothing about a reference saved
          // under another scope. Do not read its source or retire it here.
          if (history === undefined || history.scope !== historyScope) continue;
          const source = await backend.connection.fetchAssetText(
            result.sourceDocument,
          );
          if (!current()) return previewTrace("restore", "obsolete");
          if (source === undefined) {
            previewTrace("restore", "missing-source");
            removeExecutionResult(result);
            continue;
          }
          let document: WorkflowDocument;
          try {
            const loaded = loadDocument(JSON.parse(source) as unknown).document;
            if (loaded === undefined) {
              previewTrace("restore", "invalid-source");
              removeExecutionResult(result);
              continue;
            }
            document = loaded;
          } catch {
            previewTrace("restore", "invalid-source");
            removeExecutionResult(result);
            continue;
          }
          const restored = await this.validatedExecutionResult(
            backend,
            registry,
            result,
            resultCurrent,
            document,
            historyScope,
            history,
          );
          if (restored === null || !resultCurrent()) {
            previewTrace("restore", restored === null ? "deferred" : "obsolete");
            continue;
          }
          if (restored === undefined) {
            previewTrace("restore", "unproven");
            removeExecutionResult(result);
          } else if (this.app.store.canRestoreCompleted(restored.ref)) {
            this.app.retainedRegistries.set(restored.artifact, registry);
            this.app.store.restoreCompleted(restored);
            previewTrace("restore", "restored");
            held = this.app.store.get(restored.ref);
            // Hydrated results do not enter reconnect reconciliation; recover
            // their coded warnings from the optional durable journal here.
            void backend.connection
              .backfillRunLog(restored.jobRef, historyScope)
              .catch(() => {});
          } else previewTrace("restore", "occupied");
        } catch {
          // A transport failure proves nothing; retry the persisted result on a later reload.
          previewTrace("restore", "retry");
        }
      }
    } catch {
      // Unavailable authority does not disprove a saved result.
      previewTrace("restore", "retry");
    } finally {
      this.pendingResultRestorations -= 1;
      unsubscribe();
    }
  }

  /** Keys already hydrated (or being hydrated) from /history. */
  readonly hydrated = new Set<string>();

  private readonly terminalReads = new WeakMap<ExecutionState, Promise<void>>();

  // The store subscription and the socket's terminal notification run in the
  // same turn. A later notification must read again after result persistence.
  hydrateTerminal(backend: Backend, ref: ExecutionState["ref"]): Promise<void> {
    const state = this.app.store.get(ref);
    if (!state) return Promise.resolve();
    const pending = this.terminalReads.get(state);
    if (pending) return pending;
    const read = hydrateDinksterTerminalExecution(
      backend.connection, this.app.store, ref, this.prepareExecutionHydration(backend),
    );
    this.terminalReads.set(state, read);
    queueMicrotask(() => this.terminalReads.delete(state));
    return read;
  }

  prepareExecutionHydration(
    backend: Backend,
  ): PrepareExecutionHydration {
    const connection = backend.connection;
    return (ref) => {
      const generation = this.app.assetConnectionGenerations.get(connection);
      const held = this.app.store.get(ref);
      if (held === undefined) return async () => false;
      const project = activeProjectId();
      const current = (): boolean => {
        const state = this.app.store.get(ref);
        return (
          !this.app.disposed &&
          activeProjectId() === project &&
          generation === this.app.assetConnectionGenerations.get(connection) &&
          this.app.backendFor(backend.id) === backend &&
          state !== undefined &&
          state.artifact === held.artifact &&
          state.jobRef === held.jobRef &&
          state.sourceDocument === held.sourceDocument
        );
      };
      return async (job) => {
        if (!current()) return false;
        if (job === undefined) return true;
        if (held.jobRef !== undefined && job.jobRef !== held.jobRef)
          return false;
        if (job.sourceDocument !== held.sourceDocument) return false;
        return current();
      };
    };
  }

  /** Cached runs fetch their output descriptors after reconnect. */
  hydrateCachedOutputs(
    execs: ReadonlyMap<string, ExecutionState>,
  ): void {
    if (this.app.disposed) return;
    for (const state of execs.values()) {
      if (
        !["completed", "error", "cancelled"].includes(state.status) ||
        state.artifactsHydrated
      )
        continue;
      if (this.hydrated.has(state.key)) continue;
      // Route by the execution's OWN connection; a removed backend's runs
      // simply stay unhydrated (retried if it is ever re-added).
      const backend = this.app.backendFor(state.ref.connection);
      if (!backend) continue;
      this.hydrated.add(state.key);
      void this.hydrateTerminal(backend, state.ref)
        .then(() => {
          if (!this.app.store.get(state.ref)?.artifactsHydrated)
            this.hydrated.delete(state.key);
        })
        .catch(() => this.hydrated.delete(state.key));
    }
  }
}
