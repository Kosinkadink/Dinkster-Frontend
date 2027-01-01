import { ProjectNeedsCheckError } from "./request-failure.js"
import { canonicalJson, createSignal, diag, t, resolveImportedNodePacks } from "@dinkster/core"
import { RequestFailure, PackInstallError, type LibraryProject, type ProjectNeeds, type PackPreparationProgress, type PackInstallResult } from "@dinkster/client"
import { type AssetConsentRequest, type ImportAssetReference } from "./dialog-requests.js"
import { activeProjectId, scopedStorageKey } from "./projects.js"
import { type Backend, type ProjectPackInstallationReview, type ProjectNeedsReview } from "./app-state-persistence.js"
import type { AppState } from "./app-state.js";
import type { BackendLifecycle, TabLifecycle } from "./app-state-piece.js";

type ProjectNeedsHost = Pick<
  AppState,
  | "problems"
  | "replaceProblems"
  | "liveTabContinuing"
  | "refreshBackendSchemas"
  | "backends"
  | "backendForTab"
  | "assetConnectionGenerations"
  | "activeTab"
  | "tabs"
  | "openFromLibrary"
  | "log"
  | "libraryLinks"
  | "disposed"
  | "activeTabId"
  | "addBackend"
  | "startBackend"
  | "setTabTarget"
  | "machines"
>;

/**
 * What a project needs from the engine it runs on: the check that reads the
 * engine's packs against the open workflows, its review and notices, and
 * enabling or installing the packs the person accepts.
 */
export class ProjectNeedsController implements BackendLifecycle, TabLifecycle {
  constructor(private readonly app: ProjectNeedsHost) {}

  readonly projectNeedsReview = createSignal<ProjectNeedsReview | undefined>(
    undefined,
  );
  readonly projectPackNotification = createSignal<
    { readonly message: string } | undefined
  >(undefined);
  private readonly projectNeedsChecks = new Map<Backend, AbortController>();
  private readonly projectNeedsFailureOwners = new WeakMap<Backend, symbol>();
  private readonly projectNeedsNotices = new WeakMap<
    Backend,
    Map<string, { readonly shown: Set<string>; readonly owner: symbol }>
  >();
  private readonly projectPackReviews = new WeakMap<
    ProjectPackInstallationReview,
    {
      readonly review: ProjectNeedsReview;
      readonly environment: { readonly id: string; readonly snapshot: string };
      readonly versions: ReadonlyMap<string, string | null>;
      readonly recheck: () => Promise<void>;
    }
  >();
  readonly projectPackInstallations = new Map<
    Backend,
    "applying" | "uncertain" | "installed"
  >();
  readonly projectPackContinuations = createSignal<ReadonlyMap<string, {
    readonly tabId: string;
    readonly busy: boolean;
    readonly error?: string;
    readonly retry: () => Promise<void>;
  }>>(new Map());
  private readonly releaseContinuations = new Map<string, () => void>();

  private async reconnectSeparateProject(
    review: ProjectNeedsReview,
    prepared: ProjectPackInstallationReview,
    result: PackInstallResult,
    tab: ReturnType<ProjectNeedsHost["activeTab"]>,
    expected: ReadonlyMap<string, string | null>,
  ): Promise<void> {
    if (!tab || !review.owned() || this.app.backendForTab(tab) !== review.backend) {
      this.projectPackInstallations.delete(review.backend);
      return;
    }
    const store = tab.store;
    const document = store.doc;
    const revision = store.revision;
    let target: Backend | undefined;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.releaseContinuations.delete(tab.id);
      this.projectPackContinuations.update((current) => {
        const next = new Map(current);
        next.delete(tab.id);
        return next;
      });
      this.projectPackInstallations.delete(review.backend);
      if (target) this.projectPackInstallations.delete(target);
    };
    this.releaseContinuations.set(tab.id, release);
    const owned = (): boolean => {
      const live = this.app.liveTabContinuing(store);
      return !released && !this.app.disposed && activeProjectId() === review.project.id && live !== undefined &&
        this.app.backendForTab(live) === (target ?? review.backend);
    };
    const retry = async (): Promise<void> => {
      if (!owned()) { release(); return; }
      if (this.projectPackContinuations.get().get(tab.id)?.busy) return;
      this.projectPackContinuations.update((current) => new Map(current).set(tab.id, { tabId: tab.id, busy: true, retry }));
      try {
        const route = await review.backend.connection.api.packs.reconnectTarget(prepared.installation.preparation, review.project.id);
        if (!owned()) return;
        if (route.installationId !== result.preferredEnvironmentId) throw new Error(t("projectNeeds.activationChanged"));
        const source = new URL(review.backend.baseUrl || "/", location.href);
        const url = new URL(route.basePath, source.origin);
        if (url.origin !== location.origin || url.search || url.hash) throw new Error(t("projectNeeds.activationChanged"));
        const existing = this.app.backends.get().find((backend) => backend.baseUrl === url.pathname);
        target ??= existing ?? this.app.addBackend(url.pathname, review.project.name, false, "dinkster", "temporary");
        if (!target) throw new Error(t("projectNeeds.activationReconnect"));
        this.projectPackInstallations.set(target, "installed");
        const live = this.app.liveTabContinuing(store);
        if (!live) return;
        // Retarget only this live document. Account controls can now authenticate at the target prefix.
        if (this.app.backendForTab(live) === review.backend) this.app.setTabTarget(live.id, target.id);
        await this.app.startBackend(target);
        const generation = target.connection.principalGeneration.get();
        const environment = await target.connection.activeEnvironment();
        const project = await target.connection.getProject(review.project.id);
        const needs = await target.connection.projectNeeds(review.project.id);
        if (!owned()) return;
        const status = target.supervisor.get();
        const destination = environment?.runDestination;
        if (environment?.id !== result.preferredEnvironmentId || environment.snapshot !== String(result.current) ||
          !project.uid || project.uid !== review.project.uid || project.deleted || needs.installed === undefined || needs.unknown.length > 0 ||
          !destination || status?.state !== "ready" || status.instance !== route.instance ||
          status.homeId !== destination.homeId || String(status.selectionEpoch) !== destination.selection ||
          destination.environmentId !== environment.id || destination.snapshot !== environment.snapshot || !status.open || status.open.root !== result.destination ||
          status.open.installationId !== environment.id || generation !== target.connection.principalGeneration.get())
          throw new Error(t("projectNeeds.activationChanged"));
        const selectionCurrent = (): boolean => {
          const latest = target!.supervisor.get();
          return latest?.state === "ready" && latest.instance === status.instance && latest.homeId === destination.homeId &&
            String(latest.selectionEpoch) === destination.selection && latest.open?.root === status.open!.root &&
            latest.open.installationId === environment.id && generation === target!.connection.principalGeneration.get();
        };
        const installed = new Map(needs.installed.map(({ pack, version }) => [pack, version]));
        const selected = [...new Set([...review.enable, ...review.changes.map(({ pack }) => pack)])];
        if (selected.some((pack) => !expected.has(pack) || !installed.has(pack) || installed.get(pack) !== expected.get(pack))) throw new Error(t("projectNeeds.activationChanged"));
        await this.app.refreshBackendSchemas(target);
        if (!target.registry.get() || !owned()) throw new Error(t("projectNeeds.activationReconnect"));
        const latest = await target.connection.getProject(project.id);
        const current = this.app.liveTabContinuing(store);
        if (!owned() || latest.uid !== project.uid || latest.revision !== project.revision ||
          !selectionCurrent() ||
          current?.store.revision !== revision || canonicalJson(current.store.doc) !== canonicalJson(document)) throw new Error(t("projectNeeds.activationChanged"));
        await target.connection.setProjectExtraPacks(project.id, [...new Set([...needs.extra, ...selected])].sort(), latest.revision);
        if (!owned()) return;
        if (!selectionCurrent()) throw new Error(t("projectNeeds.activationChanged"));
        this.app.machines.bind(current, target, { id: project.id, uid: project.uid, name: project.name,
          destination, generation, root: status.open.root, preparationInstance: route.instance });
        if (this.projectNeedsReview.get() === review) this.projectNeedsReview.set(undefined);
        release();
        this.projectPackNotification.set({ message: t("projectNeeds.enabled") });
        await this.app.refreshBackendSchemas(target);
      } catch (error) {
        this.app.log("warn", "Project installation reconnect", error instanceof Error ? error.message : String(error));
        if (owned()) this.projectPackContinuations.update((current) => new Map(current).set(tab.id, { tabId: tab.id, busy: false, error: t("projectNeeds.installedReconnectFailed"), retry }));
      } finally {
        if (!owned()) release();
      }
    };
    await retry();
  }

  private clearProjectNeedsFailure(backend: Backend): void {
    const owner = this.projectNeedsFailureOwners.get(backend);
    if (owner !== undefined) this.app.problems.clear(owner);
  }

  private showProjectNeedsFailure(backend: Backend, checking = false): void {
    const owner =
      this.projectNeedsFailureOwners.get(backend) ??
      Symbol("project-needs-check");
    this.projectNeedsFailureOwners.set(backend, owner);
    this.app.replaceProblems(owner, [
      diag(
        "warning",
        "validation",
        "project.needsCheck",
        t(checking ? "projectNeeds.checking" : "projectNeeds.checkFailed"),
        { data: { backendId: backend.id, checking } },
      ),
    ]);
  }

  async retryProjectNeeds(backendId: string): Promise<void> {
    const backend = this.app.backends
      .get()
      .find((candidate) => candidate.id === backendId);
    if (
      backend === undefined ||
      backend.connection.status.get() !== "connected" ||
      this.projectPackInstallations.get(backend) === "applying"
    )
      return;
    const check = this.checkProjectNeeds(backend);
    const request = this.projectNeedsChecks.get(backend);
    this.showProjectNeedsFailure(backend, true);
    try {
      await check;
    } catch {
      this.showProjectNeedsFailure(backend);
    } finally {
      if (
        this.projectNeedsChecks.get(backend) === request &&
        this.app.problems
          .get()
          .some(
            (entry) =>
              entry.owner === this.projectNeedsFailureOwners.get(backend) &&
              entry.data?.["checking"] === true,
          )
      )
        this.clearProjectNeedsFailure(backend);
    }
  }

  async checkProjectNeeds(
    backend: Backend,
    requestedPacks?: ProjectNeeds["packs"],
    stillWanted: () => boolean = () => true,
    automatic = false,
  ): Promise<void> {
    if (
      backend.connection.status.get() !== "connected" ||
      this.projectPackInstallations.get(backend) === "applying"
    )
      return;
    const previous = this.projectNeedsReview.get();
    const requested =
      requestedPacks ??
      (previous?.backend === backend && previous.owned()
        ? previous.requested
        : undefined);
    const selectedStore =
      requested === undefined ? undefined : this.app.activeTab()?.store;
    const projectId = activeProjectId();
    const registry = backend.registry.get();
    const generation = this.app.assetConnectionGenerations.get(backend.connection);
    if (
      this.app.problems
        .get()
        .some(
          (entry) =>
            entry.owner === this.projectNeedsFailureOwners.get(backend) &&
            entry.data?.["checking"] === true,
        )
    )
      this.clearProjectNeedsFailure(backend);
    this.projectNeedsChecks.get(backend)?.abort();
    const request = new AbortController();
    this.projectNeedsChecks.set(backend, request);
    const documents = this.app.tabs
      .get()
      .filter((tab) => this.app.backendForTab(tab) === backend)
      .map((tab) => ({
        tab,
        store: tab.store,
        revision: tab.store.revision,
        document: tab.store.doc,
        title: tab.title,
      }));
    const owned = (): boolean =>
      !this.app.disposed &&
      activeProjectId() === projectId &&
      (selectedStore === undefined ||
        this.app.activeTab() === this.app.liveTabContinuing(selectedStore)) &&
      this.app.backends.get().includes(backend) &&
      documents.every(({ store, revision, document }) => {
        const tab = this.app.liveTabContinuing(store);
        return (
          tab !== undefined &&
          this.app.backendForTab(tab) === backend &&
          tab.store.revision === revision &&
          (tab.store.doc === document ||
            (tab.store !== store &&
              canonicalJson(tab.store.doc) === canonicalJson(document)))
        );
      });
    const current = (): boolean =>
      !request.signal.aborted &&
      owned() &&
      backend.connection.status.get() === "connected" &&
      this.projectPackInstallations.get(backend) !== "applying" &&
      this.app.assetConnectionGenerations.get(backend.connection) === generation &&
      backend.registry.get() === registry &&
      this.projectNeedsChecks.get(backend) === request;
    try {
      let facts: { project: LibraryProject; needs: ProjectNeeds } | undefined;
      for (let attempt = 0; attempt < (automatic ? 3 : 1); attempt += 1) {
        if (!current() || !stillWanted()) return;
        try {
          const project = await backend.connection.getProject(
            projectId,
            request.signal,
          );
          if (!current() || !stillWanted()) return;
          const needs = await backend.connection.projectNeeds(
            projectId,
            request.signal,
          );
          if (needs.installed === undefined)
            throw new Error("The engine did not supply installed pack facts");
          facts = { project, needs };
          break;
        } catch (error) {
          if (!current() || !stillWanted()) return;
          this.app.log(
            "warn",
            "Project needs",
            error instanceof Error ? error.message : String(error),
          );
          if (
            (error instanceof RequestFailure && error.status === 404) ||
            (error instanceof Error &&
              error.message === "Project is unavailable")
          ) {
            this.clearProjectNeedsFailure(backend);
            return;
          }
          if (!automatic || attempt === 2) throw error;
          await new Promise<void>((resolve) => {
            const finish = (): void => {
              clearTimeout(timer);
              request.signal.removeEventListener("abort", finish);
              resolve();
            };
            const timer = setTimeout(finish, attempt === 0 ? 3000 : 6000);
            request.signal.addEventListener("abort", finish, { once: true });
          });
        }
      }
      if (facts === undefined) return;
      const { project, needs } = facts;
      if (!current() || !stillWanted()) return;
      if (needs.installed === undefined)
        throw new Error("The engine did not supply installed pack facts");
      this.clearProjectNeedsFailure(backend);
      const required = new Map<
        string,
        { pack: string; version: string | null }
      >();
      const add = (pack: string): void => {
        required.set(pack, { pack, version: null });
      };
      for (const pack of needs.packs) add(pack.pack);
      for (const pack of needs.extra) add(pack);
      const errors = new Set<string>();
      const unknownWorkflows: {
        name: string;
        tabIds: string[];
        open: () => Promise<boolean>;
      }[] = [];
      const unknown = await Promise.all(
        needs.unknown.map(async ({ scope, id }) => {
          try {
            return await backend.connection.getLibraryRecord(id, scope);
          } catch {
            return undefined;
          }
        }),
      );
      if (!current() || !stillWanted()) return;
      for (const record of unknown)
        if (record?.name.trim()) {
          errors.add(record.name);
          unknownWorkflows.push({
            name: record.name,
            tabIds: documents
              .filter(
                ({ tab }) =>
                  this.app.libraryLinks.get(tab.id)?.recordId === record.id,
              )
              .map(({ tab }) => tab.id),
            open: () => this.app.openFromLibrary(record.id, backend.id, owned, record.name),
          });
        }
      const unresolvedHints = new Set<string>();
      const livePacks = new Set<string>();
      for (const { tab, document, title } of documents) {
        for (const imported of resolveImportedNodePacks(
          document,
          registry?.resolve ?? (() => undefined),
        )) {
          const node =
            document.graphs[imported.graphId]!.nodes[imported.nodeId]!;
          if (node.virtual === true || node.type.startsWith("#")) continue;
          const saved = document.environment?.nodes[node.type];
          const schema = registry?.resolve(node.type);
          if (schema === undefined && (saved?.pack ?? imported.pack) !== undefined) {
            if (saved?.pack !== undefined) unresolvedHints.add(saved.pack);
            if (imported.pack !== undefined) unresolvedHints.add(imported.pack);
            continue;
          }
          const pack =
            schema?.pack ??
            (schema === undefined ? undefined : "core");
          if (pack === undefined) {
            // An explicit catalog choice can install partial assistance. Other
            // missing node types remain unresolved after the reviewed change.
            if (requested !== undefined && requested.length > 0) continue;
            if (title.trim()) {
              errors.add(title);
              if (
                !unknownWorkflows.some(({ tabIds }) => tabIds.includes(tab.id))
              ) {
                unknownWorkflows.push({
                  name: title,
                  tabIds: [tab.id],
                  open: async () => {
                    const live = this.app.liveTabContinuing(tab.store);
                    if (!live || !owned()) return false;
                    this.app.activeTabId.set(live.id);
                    return true;
                  },
                });
              }
            }
            continue;
          }
          livePacks.add(pack);
          if (pack !== "core") add(pack);
        }
      }
      for (const pack of unresolvedHints)
        if (!livePacks.has(pack) && !needs.extra.includes(pack)) required.delete(pack);
      // Only a person's catalog selection pins a version. Workflow stamps are provenance.
      for (const selection of requested ?? []) required.set(selection.pack, selection);
      const installed = new Map(
        needs.installed.map(({ pack, version }) => [pack, version]),
      );
      const enabled = new Set([
        ...needs.extra,
        ...needs.packs.map(({ pack }) => pack),
      ]);
      const selected = [...required.values()].filter(
        ({ pack }) =>
          requested === undefined ||
          requested.some((entry) => entry.pack === pack),
      );
      const changes = selected.filter(({ pack, version }) => {
        const current = installed.get(pack);
        if (current === undefined) return true;
        return version !== null && current !== version;
      });
      const changing = new Set(changes.map(({ pack }) => pack));
      const enable = [...new Set(selected.map(({ pack }) => pack))]
        .filter((pack) => !enabled.has(pack) && !changing.has(pack))
        .sort();
      const notices = this.projectNeedsNotices.get(backend) ?? new Map();
      this.projectNeedsNotices.set(backend, notices);
      const projectKey = project.uid ?? project.id;
      const notice = notices.get(projectKey) ?? {
        shown: new Set<string>(),
        owner: Symbol("project-needs"),
      };
      notices.set(projectKey, notice);
      if (enable.length === 0 && changes.length === 0) {
        this.app.problems.clear(notice.owner);
        if (this.projectNeedsReview.get()?.backend === backend)
          this.projectNeedsReview.set(undefined);
        return;
      }
      this.app.replaceProblems(notice.owner, [
        diag(
          "warning",
          "validation",
          "project.needs",
          [
            t("projectNeeds.title"),
            ...enable,
            ...changes.map(({ pack }) => pack),
          ].join("\n"),
          { data: { backendId: backend.id } },
        ),
      ]);
      const cause = canonicalJson({
        enable,
        changes: [...changes].sort((a, b) => a.pack.localeCompare(b.pack)),
      });
      const storageKey = `${scopedStorageKey("dinkster.projectNeedsShown")}/${encodeURIComponent(backend.baseUrl)}/${projectKey}`;
      try {
        const saved: unknown = JSON.parse(
          globalThis.localStorage?.getItem(storageKey) ?? "[]",
        );
        if (Array.isArray(saved))
          for (const item of saved)
            if (typeof item === "string") notice.shown.add(item);
      } catch {
        /* Storage refusal leaves this editor's in-memory suppression intact. */
      }
      if (
        automatic &&
        notice.shown.has(cause) &&
        this.projectNeedsReview.get()?.backend !== backend
      )
        return;
      notice.shown.add(cause);
      try {
        globalThis.localStorage?.setItem(
          storageKey,
          JSON.stringify([...notice.shown]),
        );
      } catch {
        /* Storage refusal leaves this editor's in-memory suppression intact. */
      }
      this.projectNeedsReview.set({
        backend,
        project,
        needs: { ...needs, installed: needs.installed },
        enable,
        changes,
        errors: [...errors].sort(),
        unknownWorkflows,
        current,
        owned,
        ...(requested === undefined ? {} : { requested }),
      });
    } catch (error) {
      if (!current() || !stillWanted()) return;
      if (automatic) this.showProjectNeedsFailure(backend);
      else throw new ProjectNeedsCheckError();
    }
  }

  async enableReviewedProjectPacks(review: ProjectNeedsReview): Promise<void> {
    if (this.projectPackInstallations.has(review.backend))
      throw new Error(t("search.installUnknown"));
    if (
      this.projectNeedsReview.get() !== review ||
      !review.current() ||
      review.project.uid === undefined
    ) {
      throw new Error("Project changed. Review its needs again.");
    }
    const project = await review.backend.connection.getProject(
      review.project.id,
    );
    const needs = await review.backend.connection.projectNeeds(
      review.project.id,
    );
    if (
      this.projectPackInstallations.has(review.backend) ||
      this.projectNeedsReview.get() !== review ||
      !review.current() ||
      project.uid !== review.project.uid ||
      project.revision !== review.project.revision ||
      JSON.stringify(needs) !== JSON.stringify(review.needs)
    ) {
      throw new Error(
        "Project or installed packs changed. Review its needs again.",
      );
    }
    await review.backend.connection.setProjectExtraPacks(
      project.id,
      [...new Set([...needs.extra, ...review.enable])].sort(),
      project.revision,
    );
    if (!review.current()) return;
    this.projectNeedsReview.set(undefined);
    this.projectPackNotification.set({ message: t("projectNeeds.enabled") });
    await this.app.refreshBackendSchemas(review.backend);
  }

  async reviewProjectPackInstallation(
    review: ProjectNeedsReview,
    signal: AbortSignal,
    onProgress: (progress: PackPreparationProgress) => void,
    scope: "every-project" | "only-project" = "every-project",
  ): Promise<ProjectPackInstallationReview> {
    const current = (): void => {
      signal.throwIfAborted();
      if (this.projectPackInstallations.has(review.backend))
        throw new Error(t("search.installUnknown"));
      if (
        this.projectNeedsReview.get() !== review ||
        !review.current() ||
        review.project.uid === undefined
      ) {
        throw new Error(t("projectNeeds.changed"));
      }
    };
    const recheck = async (): Promise<void> => {
      current();
      const project = await review.backend.connection.getProject(
        review.project.id,
        signal,
      );
      const needs = await review.backend.connection.projectNeeds(
        review.project.id,
        signal,
      );
      const running = await review.backend.connection.activeEnvironment(signal);
      current();
      if (
        project.uid !== review.project.uid ||
        project.revision !== review.project.revision ||
        JSON.stringify(needs) !== JSON.stringify(review.needs) ||
        running?.id !== environment?.id ||
        running?.snapshot !== environment?.snapshot
      ) {
        throw new Error(t("projectNeeds.changed"));
      }
    };
    current();
    if (
      review.errors.length > 0 ||
      review.needs.unknown.length > 0 ||
      review.changes.length === 0 ||
      new Set(review.changes.map(({ pack }) => pack)).size !==
        review.changes.length
    ) {
      throw new Error(t("projectNeeds.identifiedNeedsRequired"));
    }
    const environment =
      await review.backend.connection.activeEnvironment(signal);
    await recheck();
    const packs = review.changes.map(({ pack, version }) => ({
      pack,
      version,
    }));
    const plan = await review.backend.connection.api.packs.planInstall(
      packs,
      { project: review.project.id, revision: review.project.revision, scope },
      signal,
      (progress) => {
        current();
        onProgress(progress);
      },
    );
    const expiresAt = performance.now() + plan.expiresInSeconds * 1000;
    await recheck();
    if (performance.now() >= expiresAt)
      throw new Error(t("search.installExpired"));
    const versions = new Map(review.needs.installed.map(({ pack, version }) => [pack, version]));
    const selected = new Map(plan.plan.sources?.packs.map(({ pack, version }) => [pack, version]));
    for (const [pack, version] of selected) versions.set(pack, version);
    for (const { pack, version } of review.changes) {
      if (selected.has(pack)) continue;
      if (version === null) throw new Error(t("projectNeeds.changed"));
      versions.set(pack, version);
    }
    const prepared = {
      installation: plan,
      expiresAt,
      scope,
    };
    const retain = (
      affectedProjects: readonly LibraryProject[] | null,
    ): ProjectPackInstallationReview => {
      const result = { ...prepared, affectedProjects };
      if (
        environment !== null &&
        plan.confirmation !== undefined &&
        plan.plan["format"] === "dinkster.project-pack-plan/1"
      ) {
        this.projectPackReviews.set(result, { review, environment, versions, recheck });
      }
      return result;
    };
    const impact =
      plan.plan["format"] === "dinkster.project-pack-plan/1"
        ? plan.plan.packChanges
        : undefined;
    if (impact == null || environment === null) return retain(null);
    const changed = new Set(impact.map(({ pack }) => pack));
    const readProjects = async (): Promise<readonly LibraryProject[]> => {
      const projects = new Map<string, LibraryProject>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await review.backend.connection.listProjects(
          cursor,
          signal,
        );
        current();
        for (const project of page.items) {
          if (projects.has(project.id))
            throw new Error(t("projectNeeds.changed"));
          projects.set(project.id, project);
        }
        cursor = page.cursor ?? undefined;
        if (cursor !== undefined && cursors.has(cursor))
          throw new Error(t("projectNeeds.changed"));
        if (cursor !== undefined) cursors.add(cursor);
      } while (cursor !== undefined);
      return [...projects.values()].sort((a, b) => a.id.localeCompare(b.id));
    };
    const projects = await readProjects();
    if (
      !projects.some(
        ({ id, uid, revision }) =>
          id === review.project.id &&
          uid === review.project.uid &&
          revision === review.project.revision,
      )
    ) {
      throw new Error(t("projectNeeds.changed"));
    }
    const affected: LibraryProject[] = [];
    const observedNeeds = new Map<string, ProjectNeeds>();
    let known = true;
    for (const project of projects) {
      if (
        project.deleted ||
        project.id === review.project.id ||
        changed.size === 0
      )
        continue;
      if (
        project.environment == null ||
        project.environment.lastRunAt === null ||
        project.environment.id !== environment.id
      )
        continue;
      const needs = await review.backend.connection.projectNeeds(
        project.id,
        signal,
      );
      current();
      observedNeeds.set(project.id, needs);
      if (needs.unknown.length > 0) known = false;
      if (
        needs.packs.some(({ pack }) => changed.has(pack)) ||
        needs.extra.some((pack) => changed.has(pack))
      ) {
        affected.push(project);
      }
    }
    for (const [id, needs] of observedNeeds) {
      const latest = await review.backend.connection.projectNeeds(id, signal);
      current();
      if (JSON.stringify(latest) !== JSON.stringify(needs))
        throw new Error(t("projectNeeds.changed"));
    }
    if (JSON.stringify(await readProjects()) !== JSON.stringify(projects))
      throw new Error(t("projectNeeds.changed"));
    await recheck();
    if (performance.now() >= expiresAt)
      throw new Error(t("search.installExpired"));
    return retain(known ? affected : null);
  }

  async applyReviewedProjectPacks(
    review: ProjectNeedsReview,
    prepared: ProjectPackInstallationReview,
  ): Promise<void> {
    const retained = this.projectPackReviews.get(prepared);
    this.projectPackReviews.delete(prepared);
    if (
      retained?.review !== review ||
      prepared.installation.confirmation === undefined ||
      prepared.scope === undefined ||
      review.project.uid === undefined
    )
      throw new Error(t("projectNeeds.changed"));
    if (this.projectPackInstallations.has(review.backend))
      throw new Error(t("search.installUnknown"));
    if (performance.now() >= prepared.expiresAt)
      throw new Error(t("search.installExpired"));
    await retained.recheck();
    if (this.projectPackInstallations.has(review.backend))
      throw new Error(t("search.installUnknown"));
    if (performance.now() >= prepared.expiresAt)
      throw new Error(t("search.installExpired"));
    const backend = review.backend;
    const initiatingTab = this.app.activeTab();
    let acknowledged = false;
    this.projectPackInstallations.set(backend, "applying");
    try {
      const result = await backend.connection.api.packs.apply(
        prepared.installation,
      );
      acknowledged = true;
      if (prepared.scope === "only-project") {
        this.projectPackInstallations.set(backend, "installed");
        await this.reconnectSeparateProject(review, prepared, result, initiatingTab, retained.versions);
        return;
      }
      if (backend.connection.status.get() !== "connected") {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            unsubscribe();
            reject(new Error(t("projectNeeds.activationReconnect")));
          }, 15_000);
          const unsubscribe = backend.connection.status.subscribe((status) => {
            if (status !== "connected") return;
            clearTimeout(timer);
            unsubscribe();
            resolve();
          });
        });
      }
      const project = await backend.connection.getProject(review.project.id);
      const environment = await backend.connection.activeEnvironment();
      const needs = await backend.connection.projectNeeds(review.project.id);
      const latest = await backend.connection.getProject(review.project.id);
      const running = await backend.connection.activeEnvironment();
      if (needs.installed === undefined)
        throw new Error(t("projectNeeds.activationChanged"));
      const expected = retained.versions;
      const selected = [
        ...new Set([
          ...review.enable,
          ...review.changes.map(({ pack }) => pack),
        ]),
      ];
      const installed = new Map(
        needs.installed.map(({ pack, version }) => [pack, version]),
      );
      if (
        this.projectNeedsReview.get() !== review ||
        !review.owned() ||
        backend.connection.status.get() !== "connected" ||
        project.deleted ||
        project.uid !== review.project.uid ||
        latest.uid !== project.uid ||
        latest.revision !== project.revision ||
        JSON.stringify(latest.environment) !==
          JSON.stringify(project.environment) ||
        environment === null ||
        running?.id !== environment.id ||
        running.snapshot !== environment.snapshot ||
        environment.snapshot !== String(result.current) ||
        environment.id !== retained.environment.id ||
        needs.unknown.length > 0 ||
        selected.some(
          (pack) =>
            !expected.has(pack) || !installed.has(pack) || installed.get(pack) !== expected.get(pack),
        )
      ) {
        throw new Error(t("projectNeeds.activationChanged"));
      }
      await backend.connection.setProjectExtraPacks(
        project.id,
        [...new Set([...needs.extra, ...selected])].sort(),
        latest.revision,
      );
      if (!review.owned()) return;
      if (this.projectNeedsReview.get() === review)
        this.projectNeedsReview.set(undefined);
      this.projectPackNotification.set({ message: t("projectNeeds.enabled") });
    } catch (error) {
      const rejected =
        error instanceof PackInstallError &&
        ([400, 401, 403, 404].includes(error.status) ||
          (error.status === 409 &&
            [
              "invalid-confirmation",
              "plan-stale",
              "install-in-progress",
              "composition-in-progress",
            ].includes(String(error.body?.["error"]))));
      if (!acknowledged && !rejected) {
        this.projectPackInstallations.set(backend, "uncertain");
        throw new Error(t("search.installUnknown"));
      }
      throw error;
    } finally {
      if (this.projectPackInstallations.get(backend) === "applying")
        this.projectPackInstallations.delete(backend);
    }
    await this.app.refreshBackendSchemas(backend);
  }

  /** A backend that stopped being connected has no check to finish and no failure to show. */
  backendDisconnected(backend: Backend): void {
    this.projectNeedsChecks.get(backend)?.abort();
    this.clearProjectNeedsFailure(backend);
  }

  sessionReleased(id: string): void {
    this.releaseContinuations.get(id)?.();
  }

  dispose(): void {
    for (const release of this.releaseContinuations.values()) release();
    for (const controller of this.projectNeedsChecks.values())
      controller.abort();
    this.projectNeedsChecks.clear();
  }
}
