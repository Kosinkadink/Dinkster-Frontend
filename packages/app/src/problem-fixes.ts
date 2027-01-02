import {
  asNodeId,
  buildGraphConnectivity,
  canonicalJson,
  occurrenceWalker,
  createSignal,
  diag,
  isJoinReplacementRule,
  isOutsideStep,
  joinedNodeRemovalInvocation,
  messageName,
  outputJoinSourceGuard,
  parseDinksterSchema,
  planReplacementJoins,
  ruleProblemRefs,
  subgraphDefIdOf,
  t,
  workflowPartsWith,
  type CompanionSourceMap,
  type Diagnostic,
  type DocumentSession,
  type JoinReplacementRule,
  type PreparedDocumentDispatch,
  type SchemaResolver,
  type StoredProblemFix,
  type StoredSaveTargetFix,
} from "@dinkster/core";
import Check from "lucide-solid/icons/check";
import FolderOpen from "lucide-solid/icons/folder-open";
import RotateCw from "lucide-solid/icons/rotate-cw";
import Wrench from "lucide-solid/icons/wrench";
import type { MountSettings, SchemaRegistry } from "@dinkster/client";
import type { AppState, Backend, Tab } from "./app-state.js";
import type { BackendLifecycle } from "./app-state-piece.js";
import { isFrozenTab, isReadOnlyTab } from "./editors.js";
import {
  invalidateModelSettingsStore,
  invalidateMountsStore,
} from "./data-invalidation.js";
import { resolveNodeOccurrence } from "./problem-display.js";
import { fetchSavePlaces } from "./storage-places.js";
import type { WorkflowProblems } from "./workflow-problem-scan.js";
import { sameExecutionDocument } from "./workflow-view-worker.js";

interface ImportedJoinFix {
  readonly kind: "import-join";
  readonly part: { readonly graphId: string; readonly nodeId: string };
  readonly rule: JoinReplacementRule;
  readonly stamp: string;
}

interface SaveTargetGroup {
  readonly kind: "save-targets";
  readonly backend: Backend;
  readonly fixes: readonly StoredSaveTargetFix[];
  readonly defaultMount: string | undefined;
  readonly defaultReady: boolean;
}

const readyMounts = (settings: MountSettings): ReadonlySet<string> =>
  new Set(
    settings.mounts
      .filter(
        (mount) =>
          mount.mode === "readwrite" &&
          mount.state === "ready" &&
          !mount.saveError,
      )
      .map((mount) => mount.id),
  );

const saveTargetStamp = (fixes: readonly StoredSaveTargetFix[]): string =>
  JSON.stringify(
    fixes
      .map((fix) => [
        fix.part.graphId,
        fix.part.instancePath ?? [],
        fix.part.nodeId,
        fix.valueKey,
        fix.stamp,
      ])
      .sort(),
  );

export interface ProblemFix {
  readonly key: string;
  readonly offered: StoredProblemFix | SaveTargetGroup | ImportedJoinFix;
  readonly state: "offered" | "storing" | "stale";
  readonly message?: string;
}

export function problemFixLabel(
  fix: ProblemFix,
  message: typeof t = t,
): string {
  return fix.state === "storing"
    ? message("problemFix.storing")
    : fix.state === "stale"
      ? message("problemFix.checkAgain")
      : fix.offered.kind === "save-targets"
        ? message(
            fix.offered.defaultReady
              ? "problemFix.useProjectDefaultForAll"
              : "problems.action.modelStorage",
          )
        : fix.offered.kind === "import-join"
          ? message("problemFix.removeAndJoin")
          : fix.offered.kind === "rule"
            ? [...fix.offered.label].length <= 24
              ? fix.offered.label
              : message("problemFix.fix")
            : message("problemFix.useNumber", {
                value: String(fix.offered.after),
              });
}

export function problemFixLabels(
  fix: ProblemFix,
  message: typeof t = t,
): readonly string[] {
  if (fix.offered.kind === "rule") return [];
  return [
    fix.offered.kind === "save-targets"
      ? message("problemFix.useProjectDefaultForAll")
      : fix.offered.kind === "import-join"
        ? message("problemFix.removeAndJoin")
        : message("problemFix.useNumber", { value: String(fix.offered.after) }),
    message("problemFix.storing"),
    message("problemFix.checkAgain"),
    ...(fix.offered.kind === "save-targets"
      ? [message("problems.action.modelStorage")]
      : []),
  ];
}

export function problemFixDescription(fix: ProblemFix): string | undefined {
  if (fix.offered.kind !== "rule") return undefined;
  return (
    [
      [...fix.offered.label].length > 24 ? fix.offered.label : "",
      fix.offered.description,
    ]
      .filter(Boolean)
      .join("\n") || undefined
  );
}

export const problemFixIcon = (fix: ProblemFix) =>
  fix.state === "stale"
    ? RotateCw
    : fix.offered.kind === "save-targets" && !fix.offered.defaultReady
      ? FolderOpen
      : fix.offered.kind === "rule" || fix.offered.kind === "import-join"
        ? Wrench
        : Check;

export const problemFixMessage = (fix: ProblemFix): string | undefined =>
  fix.offered.kind === "import-join"
    ? (fix.message ?? t("problemFix.removalChangesResult"))
    : undefined;

export const problemFixKey = (fix: StoredProblemFix): string =>
  JSON.stringify([
    fix.part.graphId,
    fix.part.instancePath ?? [],
    fix.part.nodeId,
    fix.kind,
    fix.kind === "rule" ? fix.rule : fix.valueKey,
  ]);

/** A root insertion can affect both ends of a wire, including occurrences
 * and definitions in the wired part. Unrelated parts keep their values. */
export function rootInsertionScope({
  currentDocument, document, forward,
}: Extract<PreparedDocumentDispatch, { ok: true }>, resolve: SchemaResolver | undefined) {
  const root = document.root;
  const before = currentDocument.graphs[root]!;
  const after = document.graphs[root]!;
  const added = new Set<string>();
  const existing = new Set<string>();
  for (const { path } of forward) {
    const [area, graph, field, id] = path;
    if (area === "view") continue;
    if (area !== "graphs" || graph !== root) return;
    if (field === "nextOrdinal" || field === "actorCursors") continue;
    if (typeof id !== "string") return;
    if (field === "nodes" && !before.nodes[id]) {
      const node = after.nodes[id];
      if (!node || subgraphDefIdOf(node.type) !== undefined) return;
      added.add(id);
    } else if (field === "reroutes" && !before.reroutes[id]) continue;
    else if (field === "links" && !before.links[id]) {
      const link = after.links[id];
      if (!link) return;
      // Another consumer of a fixed, already connected output changes neither
      // the producer's connectivity nor any type binding in its existing part.
      const { from, to } = link;
      if ("port" in from && "node" in to && !before.nodes[to.node]) {
        const source = before.nodes[from.node];
        if (source && buildGraphConnectivity(before)(from.node).isOutputConnected(from.port, "port") &&
            resolve?.(source.type)?.body.some(row => row.kind === "output" && row.id === from.port &&
              row.type.kind === "concrete" && row.typeFromFirst === undefined)) continue;
      }
      for (const end of [link.from, link.to]) {
        if ("node" in end) {
          if (before.nodes[end.node]) existing.add(end.node);
        } else if (before.reroutes[end.reroute]) return;
      }
    } else return;
  }
  const prior = new Map<string, Set<string>>();
  const next = new Map<string, Set<string>>([[root, added]]);
  if (existing.size) {
    prior.set(root, existing);
    const parts = workflowPartsWith(document, (graph, node) => graph.id === root && existing.has(node.id));
    for (const part of parts) for (const graph of part.graphs) {
      if (graph.id !== root) {
        // A referenced definition belongs to the part in its entirety. The
        // insertion only changes the root, so its node IDs are the same.
        const ids = new Set<string>(graph.nodes.map(node => node.id));
        prior.set(graph.id, ids);
        next.set(graph.id, ids);
        continue;
      }
      for (const node of graph.nodes) {
        if (before.nodes[node.id]) existing.add(node.id);
        added.add(node.id);
      }
    }
  }
  return { before: prior, after: next };
}

/** Fix all never opens another interaction or starts a lookup. */
export function problemFixIsImmediate(fix: ProblemFix): boolean {
  if (fix.offered.kind === "import-join") return false;
  if (fix.offered.kind === "save-targets") return fix.offered.defaultReady;
  return fix.offered.part.steps.every((step) => {
    if (isOutsideStep(step)) return false;
    switch (step.step) {
      case "pick":
      case "ask":
      case "openPicker":
      case "openEditor":
      case "pasteImage":
      case "call":
        return false;
      case "set":
      case "append":
      case "setEach":
        return step.value.kind !== "lookup";
      case "randomize":
        return step.low?.kind !== "lookup" && step.high?.kind !== "lookup";
      case "addMember":
      case "addNode":
        return Object.values(step.values).every(
          (value) => value.kind !== "lookup",
        );
      default:
        return true;
    }
  });
}

/** The box and Problems share one offered snapshot and one in-flight write. */
export class ProblemFixes implements BackendLifecycle {
  readonly changed = createSignal(0);
  private readonly offers = new WeakMap<
    DocumentSession,
    Map<string, ProblemFix>
  >();
  private readonly mounts = new WeakMap<
    Backend,
    { settings?: MountSettings }
  >();
  private readonly scans = new WeakMap<
    DocumentSession,
    {
      document: DocumentSession["doc"];
      readonly registry: ReturnType<AppState["registryForTab"]>;
      readonly backend: Backend;
      readonly generation: number;
      readonly fileGeneration: number;
      readonly notices: ReturnType<AppState["adjustments"]["adjustmentNotices"]["get"]>;
      readonly controller: AbortController;
      pending: boolean;
      result: WorkflowProblems;
    }
  >();

  constructor(private readonly app: AppState) {}

  backendStatusChanged(backend: Backend): void {
    this.invalidateMounts(backend);
  }

  backendFilesChanged(backend: Backend, additionsOnly: boolean): void {
    if (!additionsOnly) this.invalidateMounts(backend);
  }

  backendSchemasLoaded(
    backend: Backend,
    before: SchemaRegistry | undefined,
  ): void {
    if (before === undefined) return;
    for (const tab of this.app.tabs.get()) {
      if (
        isFrozenTab(tab) ||
        this.app.backendForTab(tab).id !== backend.id ||
        this.app.schemaDiagnosticsPending.has(tab.id) ||
        isReadOnlyTab(tab)
      )
        continue;
      void this.applyNewExternalNumberFixes(tab, { resolve: before.resolve });
    }
  }

  /** Applies the number fixes that a change from `beforeOptions` to `afterOptions` newly offers. */
  async applyNewExternalNumberFixes(
    tab: Tab,
    beforeOptions: NonNullable<Parameters<AppState["scanTabProblemFixes"]>[2]>,
    afterOptions: NonNullable<
      Parameters<AppState["scanTabProblemFixes"]>[2]
    > = {},
  ): Promise<void> {
    const store = tab.store;
    const backend = this.app.backendForTab(tab);
    try {
      while (
        !this.app.disposed &&
        tab.store === store &&
        this.app.tabs.get().includes(tab) &&
        this.app.backendForTab(tab) === backend
      ) {
        const document = store.doc;
        const registry = this.app.registryForTab(tab);
        const generation = backend.lookupGeneration.get();
        const [before, after] = await Promise.all([
          this.app.scanTabProblemsInBackground(tab, document, {
            ...beforeOptions,
            numbersOnly: true,
          }),
          this.app.scanTabProblemsInBackground(tab, document, {
            ...afterOptions,
            numbersOnly: true,
          }),
        ]);
        if (
          this.app.disposed ||
          tab.store !== store ||
          !this.app.tabs.get().includes(tab) ||
          this.app.backendForTab(tab) !== backend
        )
          return;
        // Keep the original cause when another edit or fact arrives while checking.
        if (
          this.app.registryForTab(tab) !== registry ||
          backend.lookupGeneration.get() !== generation
        ) {
          afterOptions = {};
          continue;
        }
        if (store.doc !== document) continue;
        const fixes = after.fixes.filter(
          (fix) =>
            fix.kind === "number" &&
            !before.fixes.some(
              (old) =>
                problemFixKey(old) === problemFixKey(fix) &&
                old.stamp === fix.stamp,
            ),
        );
        await this.app.applyProblemFixes(tab, fixes, true);
        return;
      }
    } catch (error) {
      if (!this.app.disposed) console.warn("Automatic number check failed", error);
    }
  }

  private invalidateMounts(backend: Backend): void {
    invalidateMountsStore(backend.connection, { notify: false });
    invalidateModelSettingsStore(backend.connection, { notify: false });
    this.mounts.delete(backend);
    this.changed.update((value) => value + 1);
  }

  private async readMounts(
    backend: Backend,
    revalidate = false,
  ): Promise<MountSettings | undefined> {
    if (revalidate) {
      invalidateMountsStore(backend.connection, { notify: false });
      invalidateModelSettingsStore(backend.connection, { notify: false });
    }
    let entry = this.mounts.get(backend);
    if (entry === undefined) {
      entry = {};
      this.mounts.set(backend, entry);
    }
    try {
      const settings = await fetchSavePlaces(backend.connection);
      if (this.mounts.get(backend) !== entry) return undefined;
      entry.settings = settings;
      this.changed.update((value) => value + 1);
      return settings;
    } catch {
      if (this.mounts.get(backend) === entry) {
        delete entry.settings;
        this.changed.update((value) => value + 1);
      }
      return undefined;
    }
  }

  private backgroundScan(tab: Tab): WorkflowProblems {
    const store = tab.store;
    const backend = this.app.backendForTab(tab);
    const registry = this.app.registryForTab(tab);
    const generation = backend.lookupGeneration.get();
    const fileGeneration = backend.fileFacts.generation.get();
    const notices = this.app.adjustments.adjustmentNotices.get();
    const previous = this.scans.get(store);
    if (
      previous !== undefined &&
      sameExecutionDocument(previous.document, store.doc) &&
      previous.registry === registry &&
      previous.backend === backend &&
      previous.generation === generation &&
      previous.fileGeneration === fileGeneration &&
      previous.notices === notices
    ) {
      previous.document = store.doc;
      return previous.result;
    }
    previous?.controller.abort();
    const controller = new AbortController();
    const entry = {
      document: store.doc,
      registry,
      backend,
      generation,
      fileGeneration,
      notices,
      controller,
      pending: true,
      result:
        previous?.backend === backend
          ? previous.result
          : { fixes: [], saveTargets: [], companions: new Map() },
    };
    this.scans.set(store, entry);
    void this.app
      .scanTabProblemsInBackground(tab, store.doc, {
        signal: controller.signal,
        slot: "problems:background",
      })
      .then((result) => {
        if (
          this.scans.get(store) !== entry ||
          tab.store !== store ||
          !sameExecutionDocument(store.doc, entry.document) ||
          this.app.registryForTab(tab) !== registry ||
          this.app.backendForTab(tab) !== backend ||
          backend.lookupGeneration.get() !== generation ||
          backend.fileFacts.generation.get() !== fileGeneration ||
          this.app.adjustments.adjustmentNotices.get() !== notices ||
          !this.app.tabs.get().includes(tab)
        )
          return;
        entry.document = store.doc;
        entry.pending = false;
        entry.result = result;
        this.changed.update((value) => value + 1);
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof Error && error.message === "Workflow closed")
        )
          return;
        console.warn("Workflow problem check failed", error);
      });
    return entry.result;
  }

  companionInputs(
    tab: Tab,
    graphId: string,
    instancePath: readonly string[],
  ): CompanionSourceMap {
    if (typeof Worker === "undefined") {
      const resolve = this.app.registryForTab(tab)?.resolve;
      return resolve === undefined
        ? new Map()
        : occurrenceWalker(tab.store.doc, resolve).sourcesOf({
            graphId,
            instancePath,
          });
    }
    return (
      this.backgroundScan(tab).companions.get(
        JSON.stringify([graphId, instancePath]),
      ) ?? new Map()
    );
  }

  private saveTargets(
    tab: Tab,
    candidates: readonly StoredSaveTargetFix[],
  ): SaveTargetGroup | null | undefined {
    const backend = this.app.backendForTab(tab);
    if (backend === undefined || candidates.length === 0) return null;
    if (!this.mounts.has(backend)) void this.readMounts(backend);
    const settings = this.mounts.get(backend)?.settings;
    if (settings === undefined) return undefined;
    const ready = readyMounts(settings);
    const fixes = candidates.filter((fix) => !ready.has(fix.before.mount));
    return fixes.length === 0
      ? null
      : {
          kind: "save-targets",
          backend,
          fixes,
          defaultMount: settings.activeOutputMount,
          defaultReady:
            settings.activeOutputMount !== undefined &&
            ready.has(settings.activeOutputMount),
        };
  }

  scan(tab: Tab): readonly ProblemFix[] {
    const result =
      typeof Worker === "undefined"
        ? {
            fixes: this.app.scanTabProblemFixes(tab),
            saveTargets: this.app.scanTabSaveTargetFixes(tab, new Set()),
          }
        : this.backgroundScan(tab);
    const live: { key: string; offered: ProblemFix["offered"] }[] =
      result.fixes.map((offered) => ({ key: problemFixKey(offered), offered }));
    const registry = this.app.registryForTab(tab);
    if (!isReadOnlyTab(tab) && registry !== undefined)
      for (const graph of Object.values(tab.store.doc.graphs)) {
        for (const node of Object.values(graph.nodes)) {
          const rule = node.ext?.["importer.joinRule"];
          if (
            registry.resolve(node.type) !== undefined ||
            !isJoinReplacementRule(rule) ||
            rule.apply !== "fix" ||
            rule.from !== node.type ||
            parseDinksterSchema(node.type, { body: rule.sourceBody }).schema ===
              undefined ||
            (rule.fromVersion !== undefined &&
              (node.ext?.["importer.comfyNodeType"] !== node.type ||
                node.ext?.["importer.comfyNodeVersion"] !==
                  rule.fromVersion)) ||
            (rule.fromSignature !== undefined &&
              tab.store.doc.environment?.nodes[node.type]?.signature !==
                rule.fromSignature)
          )
            continue;
          live.push({
            key: JSON.stringify(["import-join", graph.id, node.id]),
            offered: {
              kind: "import-join",
              part: { graphId: graph.id, nodeId: node.id },
              rule,
              stamp: outputJoinSourceGuard(tab.store.doc, graph.id),
            },
          });
        }
      }
    let offers = this.offers.get(tab.store);
    if (offers === undefined) {
      offers = new Map();
      this.offers.set(tab.store, offers);
    }
    const targets = this.saveTargets(tab, result.saveTargets);
    const held = offers.get("save-targets")?.offered;
    if (targets != null) live.push({ key: "save-targets", offered: targets });
    else if (targets === undefined && held?.kind === "save-targets")
      live.push({ key: "save-targets", offered: held });
    const keys = new Set(live.map(({ key }) => key));
    for (const key of offers.keys())
      if (!keys.has(key) && offers.get(key)?.state !== "storing")
        offers.delete(key);
    return live.map(({ key, offered }) => {
      const previous = offers.get(key);
      if (previous !== undefined) {
        if (
          offered.kind === "rule" &&
          previous.offered.kind === "rule" &&
          (offered.label !== previous.offered.label ||
            offered.message !== previous.offered.message)
        ) {
          const updated = {
            ...previous,
            offered: {
              ...previous.offered,
              label: offered.label,
              message: offered.message,
            },
          };
          offers.set(key, updated);
          return updated;
        }
        if (
          offered.kind !== "save-targets" ||
          previous.offered.kind !== "save-targets" ||
          previous.state === "storing" ||
          (offered.defaultMount === previous.offered.defaultMount &&
            offered.defaultReady === previous.offered.defaultReady &&
            saveTargetStamp(offered.fixes) ===
              saveTargetStamp(previous.offered.fixes))
        )
          return previous;
        const stale =
          previous.state === "stale" ||
          (previous.offered.defaultReady && offered.defaultReady);
        const updated: ProblemFix = {
          key,
          offered,
          state: stale ? "stale" : "offered",
          ...(stale ? { message: t("problemFix.workflowChanged") } : {}),
        };
        offers.set(key, updated);
        return updated;
      }
      const fix: ProblemFix = { key, offered, state: "offered" };
      offers.set(key, fix);
      return fix;
    });
  }

  refreshImportJoins(tab: Tab): void {
    const offers = this.offers.get(tab.store);
    const registry = this.app.registryForTab(tab);
    if (offers === undefined || registry === undefined) return;
    for (const [key, previous] of offers) {
      if (previous.state !== "stale" || previous.offered.kind !== "import-join")
        continue;
      const { graphId, nodeId } = previous.offered.part;
      if (
        outputJoinSourceGuard(tab.store.doc, graphId) === previous.offered.stamp
      )
        continue;
      const node = tab.store.doc.graphs[graphId]?.nodes[nodeId];
      const rule = node?.ext?.["importer.joinRule"];
      if (
        !isJoinReplacementRule(rule) ||
        canonicalJson(rule) !== canonicalJson(previous.offered.rule)
      )
        continue;
      const source = parseDinksterSchema(node!.type, {
        body: rule.sourceBody,
      }).schema!;
      const planned = planReplacementJoins(
        tab.store.doc,
        graphId,
        nodeId,
        source,
        rule.joins,
        registry.schemas.values(),
        registry.resolve,
        new Set(),
        tab.store.allocationActor,
      );
      if (planned.plan === undefined) continue;
      offers.set(key, {
        key,
        offered: { ...previous.offered, stamp: planned.plan.sourceGuard },
        state: "offered",
      });
      this.changed.update((value) => value + 1);
    }
  }

  hasRuleOffers(tab: Tab): boolean {
    const offers = this.offers.get(tab.store);
    if (offers === undefined) return false;
    for (const entry of offers.values()) {
      if (entry.offered.kind === "rule" && entry.state !== "storing")
        return true;
    }
    return false;
  }

  /** Only a presentation overlay may rebase a still-current offer, never a workflow edit. */
  refreshRulePresentation(tab: Tab, before: readonly StoredProblemFix[]): void {
    const offers = this.offers.get(tab.store);
    if (offers === undefined) return;
    const previousLive = new Map(
      before.map((fix) => [problemFixKey(fix), fix]),
    );
    for (const offered of this.app.scanTabProblemFixes(tab)) {
      if (offered.kind !== "rule") continue;
      const key = problemFixKey(offered);
      const previous = offers.get(key);
      if (previous?.offered.kind !== "rule" || previous.state === "storing")
        continue;
      const stillCurrent =
        previous.state === "offered" &&
        previous.offered.stamp === previousLive.get(key)?.stamp;
      offers.set(key, {
        ...previous,
        offered: stillCurrent
          ? offered
          : {
              ...previous.offered,
              label: offered.label,
              message: offered.message,
            },
      });
    }
    this.changed.update((value) => value + 1);
  }

  forProblem(tab: Tab, diagnostic: Diagnostic): ProblemFix | undefined {
    const key = diagnostic.data?.["problemFixKey"];
    const missing = [
      "compile.schema.unknown",
      "schema.unresolvedType",
      "validation.unknown-node-type",
      "import.schema.missing",
    ].includes(diagnostic.code);
    const target = !missing
      ? undefined
      : diagnostic.anchor?.occurrence === undefined
        ? diagnostic.refs?.[0]
        : resolveNodeOccurrence(tab.store.doc, diagnostic.anchor.occurrence);
    const fix = this.offers
      .get(tab.store)
      ?.get(
        typeof key === "string"
          ? key
          : JSON.stringify(["import-join", target?.graphId, target?.nodeId]),
      );
    return fix?.offered.kind === "number" &&
      this.app.settings.get<string>("automaticFixes.numberOutsideLimits") !==
        "ask"
      ? undefined
      : fix;
  }

  diagnostics(tab: Tab): readonly Diagnostic[] {
    const registry = this.app.registryForTab(tab);
    const defaults =
      typeof Worker === "undefined"
        ? this.app.scanTabDefaultNumberProblems(tab)
        : (this.backgroundScan(tab).defaultNumbers ?? []);
    return [
      ...defaults,
      ...this.scan(tab).flatMap((fix): readonly Diagnostic[] => {
        const { offered } = fix;
        if (offered.kind === "import-join") return [];
        if (offered.kind === "save-targets") {
          const names = [
            ...new Set(offered.fixes.map((target) => target.before.mount)),
          ];
          const mounts = names.map((name) => JSON.stringify(name)).join(", ");
          const missing = offered.defaultReady
            ? t("problemFix.saveTargetsMissing", { mounts })
            : `${
                names.length === 1
                  ? t(
                      offered.defaultMount === undefined
                        ? "saveTargetWidget.bothTitle"
                        : "saveTargetWidget.bothUnavailableTitle",
                      { id: names[0]!, mount: offered.defaultMount ?? "" },
                    )
                  : t(
                      offered.defaultMount === undefined
                        ? "problemFix.saveTargetsNoDefault"
                        : "problemFix.saveTargetsUnavailableDefault",
                      { mounts, mount: offered.defaultMount ?? "" },
                    )
              } ${t("saveTargetWidget.noDefaultBody")}`;
          return [
            diag(
              "warning",
              "environment",
              "saveTarget.mountsMissing",
              fix.message ?? missing,
              {
                data: { problemFixKey: fix.key },
                refs: offered.fixes.map((target) => ({
                  graphId: target.part.graphId,
                  nodeId: target.part.nodeId,
                  valueKey: target.valueKey,
                  portId: target.valueKey,
                  direction: "input" as const,
                })),
              },
            ),
          ];
        }
        const node =
          tab.store.doc.graphs[offered.part.graphId]?.nodes[
            offered.part.nodeId
          ];
        const title =
          node?.title ||
          (node === undefined
            ? offered.part.nodeId
            : (registry?.resolve(node.type)?.displayName ?? node.type));
        const text =
          offered.kind === "rule"
            ? (fix.message ?? offered.message)
            : `${offered.label}: ${fix.message ?? t("problemFix.numberOutsideLimits", { value: String(offered.before) })}`;
        const data = {
          problemFixKey: fix.key,
          nodeMessage: text,
          ...(offered.kind === "rule"
            ? { rule: offered.rule, hasFix: true, fields: offered.fields }
            : {
                nodeMessageParts: [
                  messageName("input", offered.label),
                  ` ${fix.message ?? t("problemFix.numberOutsideLimits", { value: String(offered.before) })}`,
                ],
              }),
        };
        const diagnostic = diag(
          offered.kind === "rule" ? offered.severity : "warning",
          offered.kind === "rule" ? "compile" : "environment",
          offered.kind === "rule"
            ? "node.rule.failed"
            : "automatic.numberOutsideLimits",
          `${title}: ${text}`,
          {
            ...(offered.kind === "number"
              ? {
                  refs: [
                    {
                      graphId: offered.part.graphId,
                      nodeId: offered.part.nodeId,
                      valueKey: offered.valueKey,
                      portId: offered.valueKey,
                      direction: "input" as const,
                    },
                  ],
                }
              : {}),
            anchor: {
              occurrence: {
                instancePath: (offered.part.instancePath ?? []).map(asNodeId),
                node: asNodeId(offered.part.nodeId),
              },
            },
            data,
          },
        );
        return [
          offered.kind === "rule"
            ? {
                ...diagnostic,
                refs: ruleProblemRefs(
                  diagnostic,
                  offered.part.graphId,
                  offered.part.nodeId,
                ),
              }
            : diagnostic,
        ];
      }),
    ];
  }

  recheck(tab: Tab, key: string): void {
    const offers = this.offers.get(tab.store);
    if (offers?.get(key)?.state === "storing") return;
    const backend =
      key === "save-targets" ? this.app.backendForTab(tab) : undefined;
    if (backend !== undefined) {
      void this.readMounts(backend, true).then((settings) => {
        if (
          settings === undefined ||
          this.offers.get(tab.store) !== offers ||
          this.app.backendForTab(tab) !== backend ||
          offers?.get(key)?.state === "storing"
        )
          return;
        offers?.delete(key);
        this.scan(tab);
        this.changed.update((value) => value + 1);
      });
      return;
    }
    offers?.delete(key);
    this.scan(tab);
    this.changed.update((value) => value + 1);
  }

  async apply(
    tab: Tab,
    fixes: readonly ProblemFix[],
    options: { readonly noWait?: boolean } = {},
  ): Promise<void> {
    const offers = this.offers.get(tab.store);
    if (
      isReadOnlyTab(tab) ||
      fixes.length === 0 ||
      fixes.some(
        (fix) => fix.state !== "offered" || offers?.get(fix.key) !== fix,
      ) ||
      (fixes.some((fix) => fix.offered.kind === "import-join") &&
        fixes.length !== 1)
    )
      return;
    for (const fix of fixes) offers!.set(fix.key, { ...fix, state: "storing" });
    this.changed.update((value) => value + 1);
    try {
      const join = fixes[0]!;
      if (join.offered.kind === "import-join") {
        const { graphId, nodeId } = join.offered.part;
        const current = this.scan(tab).find(
          (fix) => fix.key === join.key,
        )?.offered;
        const registry = this.app.registryForTab(tab);
        const document = tab.store.doc;
        const node = document.graphs[graphId]?.nodes[nodeId];
        const rule = node?.ext?.["importer.joinRule"];
        let message = t("problemFix.workflowChanged");
        if (
          current?.kind === "import-join" &&
          registry !== undefined &&
          isJoinReplacementRule(rule) &&
          outputJoinSourceGuard(document, graphId) === join.offered.stamp &&
          canonicalJson(rule) === canonicalJson(join.offered.rule)
        ) {
          const source = parseDinksterSchema(node!.type, {
            body: rule.sourceBody,
          }).schema!;
          const planned = planReplacementJoins(
            document,
            graphId,
            nodeId,
            source,
            rule.joins,
            registry.schemas.values(),
            registry.resolve,
            new Set(),
            tab.store.allocationActor,
          );
          const invocation =
            planned.plan === undefined
              ? undefined
              : joinedNodeRemovalInvocation(
                  document,
                  planned.plan,
                  tab.store.allocationActor,
                );
          if (invocation !== undefined) {
            const result = await this.app.dispatchTo(tab, invocation, () => {});
            if (result.ok) {
              offers!.delete(join.key);
              return;
            }
            message = result.diagnostics[0]?.message ?? message;
          } else
            message =
              planned.diagnostics[0]?.message ??
              t("problemFix.joinCannotKeepWires");
        }
        offers!.set(join.key, { ...join, state: "stale", message });
        return;
      }
      const regular = fixes.flatMap((fix) =>
        fix.offered.kind === "save-targets" ||
        fix.offered.kind === "import-join"
          ? []
          : [fix.offered],
      );
      const group = fixes.find(
        (fix) => fix.offered.kind === "save-targets",
      )?.offered;
      const targets = group?.kind === "save-targets" ? group : undefined;
      const store = tab.store;
      if (targets !== undefined) await this.readMounts(targets.backend, true);
      const currentMounts = (): ReadonlySet<string> | undefined => {
        if (
          targets === undefined ||
          this.app.backendForTab(tab) !== targets.backend ||
          tab.store !== store
        )
          return undefined;
        const settings = this.mounts.get(targets.backend)?.settings;
        if (
          settings === undefined ||
          settings.activeOutputMount !== targets.defaultMount
        )
          return undefined;
        const ready = readyMounts(settings);
        return targets.defaultReady &&
          targets.defaultMount !== undefined &&
          ready.has(targets.defaultMount)
          ? ready
          : undefined;
      };
      const outcome = await this.app.applyProblemFixes(tab, regular, false, {
        ...options,
        ...(targets === undefined
          ? {}
          : {
              saveTargets: { fixes: targets.fixes, readyMounts: currentMounts },
              unchanged: (document) => {
                const mounts = currentMounts();
                return (
                  mounts !== undefined &&
                  saveTargetStamp(
                    this.app.scanTabSaveTargetFixes(tab, mounts, document),
                  ) === saveTargetStamp(targets.fixes)
                );
              },
            }),
      });
      for (const fix of fixes) {
        if (outcome.kind === "done") offers!.delete(fix.key);
        else
          offers!.set(fix.key, {
            ...fix,
            state: "stale",
            message: outcome.message ?? t("problemFix.workflowChanged"),
          });
      }
    } catch (error) {
      for (const fix of fixes)
        offers!.set(fix.key, {
          ...fix,
          state: "stale",
          message: String(error),
        });
    } finally {
      this.changed.update((value) => value + 1);
    }
  }
}
