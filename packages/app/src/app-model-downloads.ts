import { asNodeId, createSignal, type Diagnostic, type ReadonlySignal } from "@dinkster/core"
import { lookupAnswersOf } from "./lookup-demand.js"
import { type ModelDownloadJob, type ModelDownloadRequirement } from "@dinkster/client"
import { ModelDownloadsController, type ModelDownloadState, type ModelDownloadTask } from "./model-downloads.js"
import { installAssetConsent } from "./dialog-requests.js"
import { workflowModelOccurrences } from "./workflow-asset-locations.js"
import { activeProjectId } from "./projects.js"
import { type Tab } from "./app-state-navigation.js"
import { type Backend } from "./app-state-persistence.js"
import type { AppState } from "./app-state.js";
import { AppStatePiece } from "./app-state-piece.js";

type ModelDownloadsHost = Pick<
  AppState,
  | "disposed"
  | "tabs"
  | "backends"
  | "backendsTick"
  | "problems"
  | "activeTabId"
  | "diagnosticFocus"
  | "backendForTab"
  | "registryForTab"
  | "workflowChecks"
  | "assetConsent"
>;

/**
 * Model downloads as the app sees them across backends and projects: one
 * transfer controller per backend and project, the jobs this window observed,
 * the download tasks the status bar lists, and the missing-model review
 * dialog with where it sends the user (a node's asset field or Storage).
 */
export class ModelDownloads extends AppStatePiece<ModelDownloadsHost> {
  private readonly modelDownloadControllers = new Map<
    Backend,
    Map<string, ModelDownloadsController>
  >();

  private readonly observedModelDownloads = new Map<
    Backend,
    readonly ModelDownloadJob[]
  >();

  private readonly modelDownloadsChanged = createSignal(0);

  readonly modelDownloadTasks = createSignal<
    ReadonlyMap<Backend, readonly ModelDownloadTask[]>
  >(new Map());

  modelDownloadsFor(
    backend: Backend,
    project = activeProjectId(),
  ): ModelDownloadsController {
    let projects = this.modelDownloadControllers.get(backend);
    if (!projects) {
      projects = new Map();
      this.modelDownloadControllers.set(backend, projects);
    }
    let controller = projects.get(project);
    if (!controller) {
      controller = new ModelDownloadsController(
        backend.connection,
        project,
        (jobs) => {
          this.observedModelDownloads.set(backend, jobs);
          this.publishModelDownloadTasks(backend);
        },
      );
      projects.set(project, controller);
      controller.rows.subscribe(() => this.publishModelDownloadTasks(backend));
    }
    return controller;
  }

  /** Project inventory comes only from engine job records, not workflow requirements. */
  modelDownloadJobsFor(
    backend: Backend,
    project = activeProjectId(),
  ): ReadonlySignal<readonly ModelDownloadJob[]> {
    const get = (): readonly ModelDownloadJob[] =>
      (this.observedModelDownloads.get(backend) ?? []).filter(
        (job) => job.project === project,
      );
    return {
      get,
      subscribe: (listener) =>
        this.observeModelDownloads(backend, project, () => listener(get())),
    };
  }

  /** Exact per-variant state, including transfers discovered outside this window. */
  modelDownloadStateFor(
    backend: Backend,
    requirement: ModelDownloadRequirement,
    project = activeProjectId(),
  ): ReadonlySignal<ModelDownloadState | undefined> {
    const get = (): ModelDownloadState | undefined => {
      const row = this.modelDownloadControllers
        .get(backend)
        ?.get(project)
        ?.rows.get()
        .find(
          (entry) =>
            entry.requirement.name === requirement.name &&
            entry.requirement.kind === requirement.kind &&
            entry.requirement.asset?.digest === requirement.asset?.digest,
        );
      const job = [...(this.observedModelDownloads.get(backend) ?? [])]
        .reverse()
        .find(
          (entry) =>
            entry.project === project &&
            entry.name === requirement.name &&
            entry.kind === requirement.kind &&
            entry.digest === requirement.asset?.digest,
        );
      if (!job) return row;
      if (
        row &&
        row.job?.jobId !== job.jobId &&
        ["completed", "cancelled", "failed"].includes(job.status)
      )
        return row;
      if (
        row?.job?.jobId === job.jobId &&
        !["completed", "cancelled", "failed"].includes(job.status) &&
        (["completed", "cancelled", "failed"].includes(row.job.status) ||
          row.job.received > job.received)
      )
        return row;
      return { requirement, pending: row?.pending ?? false, job };
    };
    return {
      get,
      subscribe: (listener) =>
        this.observeModelDownloads(backend, project, () => listener(get())),
    };
  }

  private observeModelDownloads(
    backend: Backend,
    project: string,
    listener: () => void,
  ): () => void {
    let subscribed = true;
    const observe = (): (() => void) =>
      subscribed && !this.app.disposed && this.app.backends.get().includes(backend)
        ? this.modelDownloadsFor(backend, project).observe()
        : () => {};
    const unsubscribe = this.modelDownloadsChanged.subscribe(listener);
    let stop = observe();
    const unsubscribePrincipal =
      backend.protocol === "dinkster"
        ? backend.connection.principalGeneration.subscribe(() => {
            stop();
            stop = observe();
          })
        : () => {};
    return () => {
      subscribed = false;
      unsubscribe();
      unsubscribePrincipal();
      stop();
    };
  }

  private publishModelDownloadTasks(backend: Backend): void {
    const tasks = new Map<string, ModelDownloadTask>();
    const addJob = (job: ModelDownloadJob): void => {
      if (["completed", "cancelled", "failed"].includes(job.status)) {
        tasks.delete(job.jobId);
        return;
      }
      tasks.set(job.jobId, {
        key: job.jobId,
        name: job.name,
        size: job.size,
        received: job.received,
        queued: false,
      });
    };
    const observed = new Map(
      (this.observedModelDownloads.get(backend) ?? []).map((job) => [
        job.jobId,
        job,
      ]),
    );
    for (const job of observed.values()) addJob(job);
    for (const [project, controller] of this.modelDownloadControllers.get(
      backend,
    ) ?? []) {
      for (const row of controller.rows.get()) {
        if (row.job) {
          const latest = observed.get(row.job.jobId);
          if (
            !latest ||
            (!["completed", "cancelled", "failed"].includes(latest.status) &&
              (["completed", "cancelled", "failed"].includes(row.job.status) ||
                row.job.received >= latest.received))
          )
            addJob(row.job);
        }
        if (row.queued && row.plan?.status === "consent-required") {
          const key = `queue:${JSON.stringify([project, row.requirement.name, row.requirement.kind, row.requirement.asset?.digest])}`;
          tasks.set(key, {
            key,
            name: row.requirement.name,
            size: row.plan.size,
            received: 0,
            queued: true,
          });
        }
      }
    }
    this.modelDownloadTasks.update((current) => {
      const next = new Map(current);
      if (tasks.size) next.set(backend, [...tasks.values()]);
      else next.delete(backend);
      return next;
    });
    this.modelDownloadsChanged.update((revision) => revision + 1);
  }

  releaseModelDownloads(backend: Backend): void {
    for (const controller of this.modelDownloadControllers
      .get(backend)
      ?.values() ?? []) {
      if (this.app.assetConsent.get()?.modelDownloadController === controller)
        this.app.assetConsent.set(undefined);
      controller.dispose();
    }
    this.modelDownloadControllers.delete(backend);
    this.observedModelDownloads.delete(backend);
    this.publishModelDownloadTasks(backend);
  }

  /** Stops every transfer controller and clears what this window observed; AppState calls it once while it is disposed. */
  dispose(): void {
    for (const projects of this.modelDownloadControllers.values())
      for (const controller of projects.values()) controller.dispose();
    this.modelDownloadControllers.clear();
    this.observedModelDownloads.clear();
    this.modelDownloadTasks.set(new Map());
    this.modelDownloadsChanged.update((revision) => revision + 1);
  }
  readonly storageOpenRequest = createSignal<
    { readonly id: string; readonly hiddenModels: boolean } | undefined
  >(undefined);

  modelReview: AbortController | undefined;

  /** Review this workflow's missing models only while its checked document and backend remain current. */
  reviewModelDownload(tab: Tab, diagnostic?: Diagnostic): void {
    const missing = this.app.workflowChecks.missingWorkflowModels(tab);
    if (
      !missing?.models.length ||
      (diagnostic !== undefined && !missing.diagnostics.includes(diagnostic))
    )
      return;
    const registry = this.app.registryForTab(tab);
    const exact =
      diagnostic?.code === "asset.availability.missing" &&
      registry !== undefined
        ? workflowModelOccurrences(
            tab.store.doc,
            registry.resolve,
            lookupAnswersOf(this.app.backendForTab(tab).lookups),
          ).find(
            (occurrence) =>
              occurrence.asset?.digest === diagnostic.data?.["digest"] &&
              occurrence.graph === diagnostic.data?.["graph"] &&
              occurrence.node === diagnostic.data?.["node"] &&
              occurrence.input === diagnostic.data?.["input"],
          )
        : undefined;
    const focusedModel = exact
      ? { name: exact.name, kind: exact.kind, asset: exact.asset! }
      : diagnostic &&
        missing.models.find(
          (model) =>
            model.asset === undefined &&
            model.name === diagnostic.data?.["name"] &&
            model.kind === diagnostic.data?.["kind"],
        );
    this.openModelDownloads(this.app.backendForTab(tab), missing.models, {
      workflowTitle: tab.title,
      tab,
      missing: missing.models,
      ...(focusedModel === undefined ? {} : { focusedModel }),
    });
  }

  /** Review without submitting a run; supplied sources must come from authoritative model metadata. */
  openModelDownloads(
    backend: Backend,
    models: readonly (ModelDownloadRequirement & {
      readonly source?: string;
    })[],
    options: {
      readonly workflowTitle?: string;
      readonly focusedModel?: ModelDownloadRequirement;
      readonly missing?: readonly ModelDownloadRequirement[];
      readonly tab?: Tab;
      readonly signal?: AbortSignal;
      readonly stillCurrent?: () => boolean;
    } = {},
  ): void {
    if (
      this.app.disposed ||
      backend.protocol !== "dinkster" ||
      !this.app.backends.get().includes(backend) ||
      models.length === 0
    )
      return;
    const { tab, workflowTitle } = options;
    const document = tab?.store.doc;
    const registry = tab && this.app.registryForTab(tab);
    const project = activeProjectId();
    const current = (): boolean =>
      !this.app.disposed &&
      activeProjectId() === project &&
      this.app.backends.get().includes(backend) &&
      !options.signal?.aborted &&
      (options.stillCurrent?.() ?? true) &&
      (!tab ||
        (this.app.tabs.get().includes(tab) &&
          this.app.backendForTab(tab) === backend &&
          tab.store.doc === document &&
          this.app.registryForTab(tab) === registry));
    if (!current()) return;
    this.modelReview?.abort();
    const controller = new AbortController();
    this.modelReview = controller;
    const transfers = this.modelDownloadsFor(backend, project);
    transfers.ensure(models);
    if (options.missing) transfers.ensure(options.missing, true);
    for (const requirement of models) {
      const row = this.modelDownloadStateFor(
        backend,
        requirement,
        project,
      ).get();
      if (
        requirement.source !== undefined &&
        !row?.source &&
        !row?.plan &&
        !row?.job
      )
        transfers.setSource(requirement, requirement.source);
    }
    const invalidate = (): void => {
      if (!current()) controller.abort();
    };
    const unsubscribe = [
      this.app.backendsTick.subscribe(invalidate),
      ...(tab
        ? [
            this.app.tabs.subscribe(invalidate),
            tab.store.document.subscribe(invalidate),
          ]
        : []),
    ];
    installAssetConsent({
      models,
      ...(workflowTitle === undefined ? {} : { workflowTitle }),
      slot: this.app.assetConsent,
      ...(options.focusedModel === undefined
        ? {}
        : { focusedModel: options.focusedModel }),
      signal: options.signal
        ? AbortSignal.any([controller.signal, options.signal])
        : controller.signal,
      beforeRetry: current,
      modelDownloads: {
        connection: backend.connection,
        controller: transfers,
        providerConnection: backend.connection,
        backendUrl: backend.baseUrl,
        project,
      },
      enableLocation: async (location) => {
        await backend.connection.api.models.projectLocation(location, true);
      },
      unhideModel: async (identity) => {
        await backend.connection.api.models.unhideModel(identity);
      },
      locateModel: (requirement, status) => {
        if (tab) this.locateModelDownload(tab, backend, requirement, status);
        else if (status === "destination-required" && current())
          this.storageOpenRequest.set({ id: backend.id, hiddenModels: false });
      },
      onSettled: () => {
        unsubscribe.forEach((dispose) => dispose());
        if (this.modelReview === controller) this.modelReview = undefined;
      },
    });
  }

  openModelStorage(tab: Tab, diagnostic: Diagnostic): void {
    if (
      !this.app.tabs.get().includes(tab) ||
      !this.app.problems
        .get()
        .some((entry) => entry === diagnostic && entry.owner === tab.id) ||
      (diagnostic.code !== "model.availability.model-hidden" &&
        diagnostic.code !== "model.availability.folder-disabled")
    )
      return;
    const backend = this.app.backendForTab(tab);
    if (diagnostic.data?.["backend"] !== backend.id) return;
    this.storageOpenRequest.set({
      id: backend.id,
      hiddenModels: diagnostic.code === "model.availability.model-hidden",
    });
  }

  locateModelDownload(
    tab: Tab,
    backend: Backend,
    requirement: ModelDownloadRequirement,
    status: "duplicate" | "destination-required",
  ): void {
    if (
      this.app.disposed ||
      !this.app.tabs.get().includes(tab) ||
      this.app.backendForTab(tab) !== backend
    )
      return;
    if (status === "destination-required") {
      this.storageOpenRequest.set({ id: backend.id, hiddenModels: false });
      return;
    }
    const registry = this.app.registryForTab(tab);
    const occurrence =
      registry &&
      workflowModelOccurrences(
        tab.store.doc,
        registry.resolve,
        lookupAnswersOf(backend.lookups),
      ).find(
        (entry) =>
          entry.name === requirement.name &&
          entry.kind === requirement.kind &&
          entry.asset?.digest === requirement.asset?.digest,
      );
    if (!occurrence) return;
    this.app.activeTabId.set(tab.id);
    this.app.diagnosticFocus.set({
      tab,
      openAssetInput: occurrence.input,
      anchor: {
        occurrence: {
          instancePath: (occurrence.instancePath ?? []).map(asNodeId),
          node: asNodeId(occurrence.node),
        },
      },
    });
  }
}
