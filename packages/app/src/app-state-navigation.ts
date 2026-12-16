import type { PaletteEntry } from "./NodePalette.js"
import { asNodeId, canonicalJson, effectiveWidgetDefault, type HistorySnapshotRecord, type PatchOp, type DocumentSession, type SharedDocumentSession, type CollabSessionDescriptor, isIntegerWidgetValue, inputsOf, numericStepConstraints, randomNumericValue, stepNumericValue, type StoredNumberFix, subgraphDefIdOf, type CommandInvocation, type ConnectionId, type ControllerInputProvenance, type ControllerInputSource, type ControllerNodeInputSource, type ControllerMode, type Diagnostic, type DiagnosticAnchor, type ExecutionRef, type JsonObject, type Json, type NodeData, type NodeId, type NodeSchema, type GraphDef, type Signal, type WorkflowDocument, type WidgetSpec, type Vec2, type CompileArtifact, widgetValueOf } from "@dinkster/core"
import type { ExecutionState, SchemaRegistry } from "@dinkster/client"
import type { Viewport } from "@dinkster/canvas"
export type { SelectionExecutionScopes } from "./selection-execution-scopes.js";
import type { ImportAssetDigestHint } from "./import-asset-autoresolve.js"
import { GLSL_EDITOR_KIND, isReadOnlyTab } from "./editors.js"
import { resolveNodeOccurrence } from "./problem-display.js"
import type { PresenceChannel } from "./collab-presence.js"
import type { Backend } from "./app-state-persistence.js"

export function legacyAssetDigestHints(
  json: unknown,
): readonly ImportAssetDigestHint[] {
  if (typeof json !== "object" || json === null) return [];
  const models = (json as Record<string, unknown>)["models"];
  if (!Array.isArray(models)) return [];
  const hints: ImportAssetDigestHint[] = [];
  for (const model of models) {
    if (typeof model !== "object" || model === null) continue;
    const record = model as Record<string, unknown>;
    if (
      typeof record["name"] !== "string" ||
      typeof record["hash_type"] !== "string" ||
      record["hash_type"].toLowerCase() !== "blake3" ||
      typeof record["hash"] !== "string" ||
      !/^[0-9a-f]{64}$/i.test(record["hash"])
    )
      continue;
    hints.push({
      name: record["name"],
      digest: `blake3:${record["hash"].toLowerCase()}`,
    });
  }
  return hints;
}

/**
 * One planned controller advancement: the new value plus the exact state it
 * was derived from. `expected` is the RAW stored value (undefined when the
 * widget default was in effect), `current` is the EFFECTIVE compiled value,
 * and `mode` is the EFFECTIVE controller mode at queue time -
 * the compare-and-set tokens that let completion-time application skip any
 * input whose value or controller mode the user changed after queueing:
 * switching to 'fixed' mid-run parks the value, in-flight plans
 * included.
 */
export type AdvancementStep = AdvancementInputLocation & {
  readonly value: Json;
  readonly expected: Json | undefined;
  readonly current: Json;
  readonly mode: ControllerMode;
  /** Value candidates through the queue-time effective source, for ABA detection. */
  readonly valueSources: readonly ControllerInputSource[];
  /** Every undriven compiled terminal owned by this one stored control. */
  readonly controllers: readonly ControllerInputProvenance[];
};

/** A queue-time advancement plan bound to the exact session it targets. */
export interface AdvancementPlan {
  readonly session: DocumentSession;
  readonly artifact: CompileArtifact;
  readonly steps: readonly AdvancementStep[];
  /** Per-input value mutation generation captured with the queue-time snapshot. */
  readonly generations: ReadonlyMap<string, number>;
  readonly modeGenerations: ReadonlyMap<string, number>;
}

/** A compile of a tab's document in the background, with what it was compiled against. */
export interface ComparisonCompileEntry<Result> {
  readonly store: DocumentSession;
  readonly revision: number;
  readonly document: WorkflowDocument;
  readonly connection: ConnectionId;
  readonly registry: SchemaRegistry;
  readonly extensions: number;
  readonly facts: number;
  readonly execution: ExecutionState | undefined;
  readonly result: Result;
}

export type AdvancementInputLocation = {
  readonly graphId: string;
  readonly nodeId: string;
  readonly inputId: string;
};

export const advancementInputKey = (step: AdvancementInputLocation): string =>
  JSON.stringify([
    "graphs",
    step.graphId,
    "nodes",
    step.nodeId,
    "values",
    step.inputId,
  ]);

export const controllerSourceLocation = (
  source: ControllerInputSource,
): AdvancementInputLocation => ({
  graphId: source.graph,
  nodeId: source.occurrence.node,
  inputId: source.valueKey,
});

export const controllerStoredValue = (
  document: WorkflowDocument,
  location: AdvancementInputLocation,
): Json | undefined =>
  document.graphs[location.graphId]?.nodes[location.nodeId]?.values[
    location.inputId
  ];

export const controllerInputKey = (
  runtimeId: string,
  terminal: ControllerNodeInputSource,
): string =>
  JSON.stringify([
    runtimeId,
    terminal.graph,
    terminal.occurrence.instancePath,
    terminal.occurrence.node,
    terminal.valueKey,
  ]);

// Promoted widget defaults mirror live fallback values, which the value CAS checks separately.
export const controllerSemanticsKey = (input: ControllerInputProvenance): string =>
  canonicalJson({
    runtimeId: input.runtimeId,
    terminal: input.terminal,
    sources: input.sources,
    ownerPriority: input.ownerPriority,
    optional: input.optional,
    driven: input.driven,
    widget: {
      widgetType: input.widget.widgetType,
      options: input.widget.options,
      controller: input.widget.controller,
      controllerInitial: input.widget.controllerInitial,
    },
  });

export interface ControllerMutationState {
  next: number;
  readonly inputs: Map<
    string,
    AdvancementInputLocation & {
      value: Json | undefined;
      generation: number;
    }
  >;
  readonly controllers: Map<
    string,
    {
      readonly input: ControllerInputProvenance;
      mode: ControllerMode;
      generation: number;
    }
  >;
}

export interface ComboRefreshStep {
  readonly graphId: string;
  readonly nodeId: string;
  readonly nodeType: string;
  readonly inputId: string;
  readonly expected: Json | undefined;
  readonly current: string;
  readonly mode: ControllerMode;
}

export interface ComboRefreshPlan {
  readonly session: DocumentSession;
  readonly backend: Backend;
  readonly registry: SchemaRegistry;
  readonly route: string;
  readonly steps: readonly ComboRefreshStep[];
}

export function comboRefreshAdvancementPlan(
  session: DocumentSession,
  route: string,
  backend: Backend,
  registry: SchemaRegistry,
): ComboRefreshPlan | undefined {
  const document = session.doc;
  const steps: ComboRefreshStep[] = [];
  for (const graph of Object.values(document.graphs))
    for (const node of Object.values(graph.nodes)) {
      const schema = registry.resolve(node.type);
      if (!schema) continue;
      for (const input of inputsOf(schema)) {
        const widget = input.widget;
        if (
          widget === undefined ||
          widgetValueOf(widget) !== "choice" ||
          widget.controller !== "after_refresh" ||
          widget.remote?.route !== route
        )
          continue;
        const mode =
          node.controllers?.[input.id] ??
          widget.controllerInitial ??
          "randomize";
        if (mode === "fixed") continue;
        const linkDriven =
          Object.values(graph.links).some(
            (link) =>
              "port" in link.to &&
              link.to.node === node.id &&
              link.to.port === input.id,
          ) ||
          Object.values(graph.nets).some((net) =>
            net.sinks.some(
              (sink) => sink.node === node.id && sink.port === input.id,
            ),
          );
        if (linkDriven) continue;
        const expected = node.values[input.id];
        const effective = expected ?? effectiveWidgetDefault(widget);
        if (typeof effective !== "string" && typeof effective !== "number")
          continue;
        steps.push({
          graphId: graph.id,
          nodeId: node.id,
          nodeType: node.type,
          inputId: input.id,
          expected,
          current: String(effective),
          mode,
        });
      }
    }
  return steps.length > 0
    ? { session, backend, registry, route, steps }
    : undefined;
}

export function comboRefreshAdvancement(
  document: WorkflowDocument,
  plan: ComboRefreshPlan,
  options: readonly string[],
  resolve: (type: string) => NodeSchema | undefined,
  random: () => number = Math.random,
): CommandInvocation | undefined {
  if (options.length === 0) return undefined;
  const invocations: CommandInvocation[] = [];
  for (const step of plan.steps) {
    const node = document.graphs[step.graphId]?.nodes[step.nodeId];
    if (
      !node ||
      node.type !== step.nodeType ||
      node.values[step.inputId] !== step.expected
    )
      continue;
    const graph = document.graphs[step.graphId]!;
    const linkDriven =
      Object.values(graph.links).some(
        (link) =>
          "port" in link.to &&
          link.to.node === node.id &&
          link.to.port === step.inputId,
      ) ||
      Object.values(graph.nets).some((net) =>
        net.sinks.some(
          (sink) => sink.node === node.id && sink.port === step.inputId,
        ),
      );
    if (linkDriven) continue;
    const schema = resolve(node.type);
    const input =
      schema === undefined
        ? undefined
        : inputsOf(schema).find((item) => item.id === step.inputId);
    const widget = input?.widget;
    if (
      widget === undefined ||
      widgetValueOf(widget) !== "choice" ||
      widget.controller !== "after_refresh" ||
      widget.remote?.route !== plan.route
    )
      continue;
    const mode =
      node.controllers?.[step.inputId] ??
      widget.controllerInitial ??
      "randomize";
    if (mode !== step.mode) continue;
    const index = options.indexOf(step.current);
    const next =
      mode === "increment"
        ? options[index < 0 ? 0 : (index + 1) % options.length]!
        : mode === "decrement"
          ? options[
              index < 0
                ? options.length - 1
                : (index + options.length - 1) % options.length
            ]!
          : options[
              Math.min(
                options.length - 1,
                Math.max(0, Math.floor(random() * options.length)),
              )
            ]!;
    invocations.push({
      command: "node.setValue",
      params: {
        graphId: step.graphId,
        nodeId: step.nodeId,
        inputId: step.inputId,
        value: next,
      },
    });
  }
  return invocations.length > 0
    ? { command: "batch", params: { invocations } as unknown as Json }
    : undefined;
}

export function effectiveControllerState(
  document: WorkflowDocument,
  sources: readonly ControllerInputSource[],
  widget: WidgetSpec,
  optional: boolean,
): {
  readonly current: Json | undefined;
  readonly mode: ControllerMode;
  readonly valueSources: readonly ControllerInputSource[];
} {
  let current: Json | undefined;
  let mode: ControllerMode | undefined;
  let valueSourceCount = sources.length;
  for (const [index, source] of sources.entries()) {
    const node = document.graphs[source.graph]?.nodes[source.occurrence.node];
    if (current === undefined) {
      current = controllerStoredValue(
        document,
        controllerSourceLocation(source),
      );
      if (current !== undefined) valueSourceCount = index + 1;
    }
    if (mode === undefined) mode = node?.controllers?.[source.valueKey];
  }
  if (current === undefined && (widget.default !== undefined || !optional)) {
    current = effectiveWidgetDefault(widget);
  }
  return {
    current,
    mode: mode ?? widget.controllerInitial ?? "randomize",
    valueSources: sources.slice(0, valueSourceCount),
  };
}

/** Build one atomic, undoable controller advancement for a completed prompt. */
export function controllerAdvancement(
  document: WorkflowDocument,
  artifact: CompileArtifact,
  random: () => number = Math.random,
): CommandInvocation | undefined {
  const steps = controllerAdvancementPlan(document, artifact, random);
  return advancementInvocation(steps);
}

/** The batch invocation for a set of advancement steps ([] -> undefined). */
export function advancementInvocation(
  steps: readonly AdvancementStep[],
): CommandInvocation | undefined {
  const invocations = steps.map((step) => ({
    command: "node.setValue",
    params: {
      graphId: step.graphId,
      nodeId: step.nodeId,
      inputId: step.inputId,
      value: step.value,
    },
  }));
  return invocations.length > 0
    ? { command: "batch", params: { invocations } as unknown as Json }
    : undefined;
}

/**
 * The per-input advancement plan for a compiled prompt: which controller
 * inputs advance, to what value, and from which stored value. Pure - the
 * caller owns when (and whether) to apply it.
 */
export function controllerAdvancementPlan(
  document: WorkflowDocument,
  artifact: Pick<CompileArtifact, "provenance">,
  random: () => number = Math.random,
): readonly AdvancementStep[] {
  const steps: AdvancementStep[] = [];
  const controllersByOwner = new Map<
    string,
    {
      readonly owner: ControllerInputSource;
      readonly controllers: ControllerInputProvenance[];
    }
  >();
  for (const input of artifact.provenance.controllerInputs ?? []) {
    if (input.sources.length === 0) continue;
    const owner = input.sources[0]!;
    const ownerKey = advancementInputKey(controllerSourceLocation(owner));
    let group = controllersByOwner.get(ownerKey);
    if (group === undefined) {
      group = { owner, controllers: [] };
      controllersByOwner.set(ownerKey, group);
    }
    if (!input.driven) group.controllers.push(input);
  }
  for (const { owner, controllers } of controllersByOwner.values()) {
    controllers.sort((a, b) => a.ownerPriority - b.ownerPriority);
    const input = controllers[0];
    if (input === undefined) continue;
    const location = controllerSourceLocation(owner);
    const graph = document.graphs[owner.graph];
    if (!graph?.nodes[location.nodeId]) continue;
    const state = effectiveControllerState(
      document,
      input.sources,
      input.widget,
      input.optional,
    );
    if (state.current === undefined || state.mode === "fixed") continue;
    let value: Json;
    if (widgetValueOf(input.widget) === "choice") {
      const options = input.widget.options["options"];
      if (
        !Array.isArray(options) ||
        !options.every((option) => typeof option === "string") ||
        options.length === 0 ||
        typeof state.current !== "string"
      )
        continue;
      const index = options.indexOf(state.current);
      value =
        state.mode === "increment"
          ? options[index < 0 ? 0 : (index + 1) % options.length]!
          : state.mode === "decrement"
            ? options[
                index < 0
                  ? options.length - 1
                  : (index + options.length - 1) % options.length
              ]!
            : options[
                Math.min(
                  options.length - 1,
                  Math.max(0, Math.floor(random() * options.length)),
                )
              ]!;
    } else {
      const current = state.current;
      if (
        typeof current !== "number" &&
        (widgetValueOf(input.widget) !== "integer" || !isIntegerWidgetValue(current))
      )
        continue;
      const constraints = numericStepConstraints(input.widget);
      value =
        state.mode === "increment"
          ? stepNumericValue(current, 1, constraints)
          : state.mode === "decrement"
            ? stepNumericValue(current, -1, constraints)
            : randomNumericValue(constraints, random);
    }
    const valueSources = new Map<string, ControllerInputSource>();
    for (const controller of controllers) {
      const candidateState = effectiveControllerState(
        document,
        controller.sources,
        controller.widget,
        controller.optional,
      );
      for (const source of candidateState.valueSources) {
        const location = controllerSourceLocation(source);
        valueSources.set(advancementInputKey(location), source);
      }
    }
    steps.push({
      ...location,
      value,
      expected: controllerStoredValue(document, location),
      current: state.current,
      mode: state.mode,
      valueSources: [...valueSources.values()],
      controllers,
    });
  }
  return steps;
}

/**
 * Legacy boolean tokens (wire v10): the exact two-option combo vocabularies
 * the backend now translates to BOOLEAN. Old documents stored the
 * option string; these are the ONLY strings normalizeLegacyBooleans rewrites.
 */
export const LEGACY_BOOLEAN_TOKENS: ReadonlyMap<string, boolean> = new Map([
  ["enable", true],
  ["on", true],
  ["true", true],
  ["yes", true],
  ["disable", false],
  ["off", false],
  ["false", false],
  ["no", false],
]);

/**
 * Typed accessors the canvas host publishes for OTHER panels (control
 * surfaces and inspectors): the live node selection and geometric group
 * membership of the graph currently rendered. A registration contract, not a
 * reach into canvas internals - membership capture at invocation time is the
 * same convention view.moveGroup uses. `groupMembers` answers only for the
 * graph on screen (undefined otherwise: geometry of unrendered graphs is
 * unknown, and callers must treat that as "membership unresolved").
 */
export interface CanvasBridge {
  readonly selectedNodes: () => readonly string[];
  readonly groupMembers: (
    graphId: string,
    groupId: string,
  ) => readonly string[] | undefined;
  readonly groupGeometry?: (
    document: WorkflowDocument,
    graphId: string,
  ) => ReturnType<import("@dinkster/core").GroupGeometryResolver> | undefined;
  readonly acceptedScene?: (
    document: WorkflowDocument,
    graphId: string,
  ) => import("@dinkster/canvas").Scene | undefined;
  readonly onFrame?: (
    listener: (frame: import("@dinkster/canvas").CanvasFrame) => void,
  ) => () => void;
  /** App-level actions live here so commands do not reach into renderer internals. */
  readonly deleteSelection: () => void | Promise<void>;
  readonly selectAll: () => void;
  readonly copySelection?: () => Promise<void>;
  readonly pasteSelection?: (connectInputs: boolean) => Promise<void>;
  readonly cameraBookmark?: (slot: number, save: boolean) => void;
  readonly setSelectedMode: (mode: "active" | "muted" | "bypassed") => void;
  readonly toggleSelectedCollapsed: () => void;
  readonly zoomBy: (factor: number) => void;
  readonly fitSelection: () => void;
  readonly armNodePlacement: (
    type: string,
    expected?: { readonly schemaKey: string; readonly backendId: string },
  ) => boolean;
  /** The blueprints node search lists, so Ctrl+K finds the same ones. */
  readonly blueprintEntries?: () => readonly PaletteEntry[];
  /** Arms the placement ghost for the blueprint entry of that type, as node search does. */
  readonly armBlueprintPlacement?: (type: string, backendId: string) => boolean;
  readonly createEmptySubgraph?: (
    position?: Vec2,
  ) => boolean | Promise<boolean>;
  /** Extracts the captured selection and group contents with the default name. */
  readonly extractSubgraph?: () => boolean | Promise<boolean>;
  /** Flattens the sole selected subgraph occurrence by one level. */
  readonly flattenSubgraph?: () => boolean | Promise<boolean>;
  readonly canExtractSubgraph?: () => boolean;
  readonly canFlattenSubgraph?: () => boolean;
}

export interface NodeHelpRequest {
  readonly backendId: ConnectionId;
  readonly pack: string;
  readonly nodeType: string;
}

/** Selected entity ids of the graph currently rendered (see canvasSelection). */
export interface CanvasSelectionSnapshot {
  readonly nodes: readonly string[];
  readonly links: readonly string[];
  readonly groups: readonly string[];
}

export const EMPTY_CANVAS_SELECTION: CanvasSelectionSnapshot = {
  nodes: [],
  links: [],
  groups: [],
};

/** The open widget editor as focus facts (see widgetFocus). */
export interface WidgetFocus {
  readonly nodeId: string;
  /** The node.values key the editor writes. */
  readonly valueKey: string;
  /** The display label painted on the widget row. */
  readonly label: string;
}

/** A validated Problems-row request waiting for CanvasHost to install its scene. */
export interface DiagnosticFocusRequest {
  readonly tab: Tab;
  readonly anchor: DiagnosticAnchor;
  /** Mark this field without opening its editor. */
  readonly focusRow?: string;
  readonly openField?: string;
  readonly openAssetInput?: string;
  readonly openConversionReview?: boolean;
  readonly missingAssetDigest?: string;
  /** The problem Show on canvas picked; the node's box opens on its line. */
  readonly diagnostic?: Diagnostic;
  /** Current view context for solver anchors that carry only a port. */
  readonly portInstancePath?: readonly string[];
}

export type NodeMode = "active" | "muted" | "bypassed";

/** Toggle a mode for a whole selection: only an all-target selection turns off. */
export function toggledSelectionMode(
  modes: readonly NodeMode[],
  target: Exclude<NodeMode, "active">,
): NodeMode {
  return modes.length > 0 && modes.every((mode) => mode === target)
    ? "active"
    : target;
}

/** Minimize a mixed selection; restore only when every node is minimized. */
export function toggledSelectionCollapsed(
  collapsed: readonly boolean[],
): boolean {
  return collapsed.some((value) => !value);
}

export interface TabViewUpdate {
  readonly updatedAt: number;
  readonly sequence: number;
  readonly actorId: string;
}

interface TabGraphViewport extends Viewport {
  readonly update: TabViewUpdate;
}

export interface SubmittedEditView {
  readonly stack: readonly string[];
  readonly path: readonly string[];
  readonly companions: readonly ((
    tab: Tab,
    invocation: CommandInvocation,
    after: WorkflowDocument,
  ) => CommandInvocation | undefined)[];
}

export interface PendingEditRecovery {
  readonly tabId: string;
  readonly invocation: CommandInvocation;
  readonly stack: readonly string[];
  readonly path: readonly string[];
}

export interface TabViewState {
  readonly graphViewports: Readonly<Record<string, TabGraphViewport>>;
  readonly appScroll?: {
    readonly scrollTop: number;
    readonly update: TabViewUpdate;
  };
}

export interface Tab {
  readonly id: string;
  readonly title: string;
  /**
   * Which center-region editor renders this tab (editors.ts). A tab is
   * conceptually (document, editorKind). Editor kinds are
   * EditorRegistry descriptors referenced by this value.
   */
  readonly editorKind: string;
  /**
   * App-view arrange mode: when true the app editor shows its authoring
   * tools (reorder, rename, remove) instead of the clean use-mode form.
   * This interaction mode is transient; persisted view position is kept
   * separately from both the tab record and document data.
   */
  readonly appArrange?: boolean;
  /**
   * Authoritative document state: commands in, patches out, undo/redo.
   * Nothing outside the DocumentSession may assume single-writer document
   * access.
   */
  readonly store: DocumentSession;
  /** Subgraph drill-in path; the LAST entry is the graph being edited. */
  readonly graphStack: Signal<readonly string[]>;
  /**
   * Instance node ids navigated THROUGH to reach the current graph (one per
   * graphStack entry beyond the root). A def instantiated twice is two
   * different occurrence chains; the definition-only graphStack cannot tell
   * them apart, so execution overlays key off this path. Kept in sync by
   * pushGraph/truncateGraphStack; read through viewInstancePath, which
   * abstains (undefined) when the two signals disagree - e.g. after a
   * direct graphStack write - so a stale path can never mis-attribute
   * runtime state.
   */
  readonly instancePath: Signal<readonly string[]>;
  /**
   * Present on FROZEN tabs: this tab renders the compile artifact's snapshot
   * of that execution, read-only. The snapshot is the exact document the
   * prompt was lowered from, so progress/errors/outputs shown here are
   * truthful no matter what happens to the live document afterwards.
   */
  readonly execution?: ExecutionRef;
  /** A source document has no run and keeps the schemas it was opened with. */
  readonly readOnlyDocument?: {
    readonly backend: Backend;
    readonly registry: SchemaRegistry | undefined;
  };
  /** Canvas ownership handoff when Open as copy replaces a frozen tab. */
  readonly replacesFrozenTabId?: string;
}

export { isReadOnlyTab } from "./editors.js";

export interface GlslEditorTarget {
  readonly tabId: string;
  readonly graphId: string;
  readonly nodeId: string;
  readonly inputId: "fragment_shader";
  readonly instancePath: readonly string[];
  readonly openedStoredValue: Json | undefined;
  readonly openedSchemaDefault: unknown;
  readonly openedValue: string;
}

export const isSessionOnlyEditorKind = (kind: string): boolean =>
  kind === GLSL_EDITOR_KIND;

/** A tab's live shared-session membership (session-only; never persisted). */
export interface CollabTabState {
  readonly descriptor: CollabSessionDescriptor;
  /** Collab backend base URL the session was joined through. */
  readonly baseUrl: string;
  /** The tab's store, typed to its shared surface (status, settle, close). */
  readonly session: SharedDocumentSession;
  /** The membership's presence pipe (cursors/selection); dies with it. */
  readonly presence: PresenceChannel;
}

export const SAVE_AS_UNAVAILABLE =
  "This workflow could not be saved under a new name. Try again.";
let newWorkflowOrdinal = 0;
export function nextNewWorkflowOrdinal(): number { return ++newWorkflowOrdinal; }

/** Build a schema-independent document for New and native clean startup. */
export function emptyWorkflowJson(): JsonObject {
  const suffix = `${Date.now()}-${++newWorkflowOrdinal}`;
  const lineage = `workflow-${suffix}`;
  const root = `graph-${suffix}`;
  return {
    format: "dinkster-workflow",
    formatVersion: 1,
    lineage,
    root,
    graphs: {
      [root]: {
        id: root,
        name: "root",
        nodes: {},
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 1,
      },
    },
    view: { graphs: { [root]: { nodes: {} } } },
  };
}

/** How a frozen tab's snapshot relates to the live document of its lineage. */
export type FrozenSyncStatus = "in-sync" | "diverged" | "no-live-tab";

/**
 * Problems ownership: every entry belongs to a tab id string or an app-scoped
 * symbol. The panel shows visible tabs plus every symbol owner; background
 * tabs retain their entries hidden, and closing a tab drops them. Ownership
 * is keyed by tab id, never graph id - two documents that both contain a
 * graph 'g0' can never cross-contaminate.
 *
 * App owners are symbols because document lineage is an arbitrary string.
 * Symbols prevent any document lineage from colliding with app diagnostics
 * or clearing them when its tab closes.
 */
export const GLOBAL_PROBLEMS_OWNER: unique symbol = Symbol("global-problems");

export type ProblemOwner = string | symbol;

/** A Problems entry: the diagnostic plus the owner it belongs to. */
export type OwnedDiagnostic = Diagnostic & { readonly owner: ProblemOwner };

/** A change the editor made by itself, reported in its tab's notice. */
export interface Adjustment {
  readonly kind: "replaced" | "removedChoice" | "numberOutsideLimits";
  /** Restoring this value keeps the same numeric cause from being corrected again. */
  readonly numberCauses?: readonly Pick<
    StoredNumberFix,
    "before" | "stamp" | "owner"
  >[];
  readonly graphId: string;
  readonly nodeId: string;
  /** Where choosing the change in Review takes the canvas. */
  readonly anchor?: DiagnosticAnchor;
  /** The single changed field, when the entry identifies one. */
  readonly rowValueKey?: string;
  /** The node's name when the change was made. */
  readonly node: string;
  /** What changed, worded by whoever made the change. */
  readonly details: readonly string[];
  /** Changed rows, outputs or replaced nodes this change counts as. */
  readonly count: number;
}

/** Each workflow tab's report of the editor's own changes, kept until it is saved or closed. */
export interface AdjustmentNotice {
  readonly owner: string;
  readonly adjustments: readonly Adjustment[];
  /** The recorded patches of every batch that made them, oldest first. */
  readonly records: readonly (HistorySnapshotRecord & {
    readonly before: WorkflowDocument;
  })[];
  /** The kind of adjustment each record made, in the order of `records`. */
  readonly recordKinds: readonly Adjustment["kind"][];
  /** Dismissed by its cross: only the status bar count remains. */
  readonly dismissed: boolean;
  /** Brought back by the status bar count, which opens it with Review. */
  readonly reopened?: boolean;
  /** The tab's revision at which Undo or Redo was refused, until the document changes. */
  readonly refusedAt?: number;
  /** The last Undo: what Redo puts back, and how many adjustments the user had changed since and Undo kept. */
  readonly undone?: {
    readonly redo: readonly PatchOp[];
    readonly kept: number;
  };
}

/** `ready`: Undo takes everything back; `undone`: Redo puts it back; `refused`: something changed since. */
export type AdjustmentNoticeState = "ready" | "undone" | "refused";

/** Each graph's instance path through its first reachable occurrence. */
export const firstOccurrencePaths = (
  document: WorkflowDocument,
): Map<string, readonly NodeId[]> => {
  const paths = new Map<string, readonly NodeId[]>([[document.root, []]]);
  for (const [graphId, path] of paths)
    for (const node of Object.values(document.graphs[graphId]?.nodes ?? {})) {
      const child = subgraphDefIdOf(node.type);
      if (child !== undefined && !paths.has(child))
        paths.set(child, [...path, node.id]);
    }
  return paths;
};

export const sameProblemIdentity = (a: OwnedDiagnostic, b: OwnedDiagnostic): boolean =>
  a.owner === b.owner &&
  a.origin === b.origin &&
  a.code === b.code &&
  a.message === b.message;

/**
 * Report-ingress dedupe only: gesture refusals repeat the identical
 * {owner, origin, code, message} tuple on every attempt and must keep one
 * live row. Replacement batches (compile/submit) bypass this because
 * identical tuples there can carry distinct anchors that each need their
 * own activatable entry.
 */
export const dedupedReportDiagnostics = (
  owner: ProblemOwner,
  diagnostics: readonly Diagnostic[],
): readonly OwnedDiagnostic[] => {
  const entries: OwnedDiagnostic[] = [];
  for (const diagnostic of diagnostics) {
    const entry: OwnedDiagnostic = { ...diagnostic, owner };
    if (!entries.some((candidate) => sameProblemIdentity(candidate, entry)))
      entries.push(entry);
  }
  return entries;
};

/**
 * The Problems projection for a set of visible canvases: their own entries
 * plus all app-scoped symbol owners, in log order. The caller supplies every
 * visible tab id.
 */
export const visibleProblems = (
  problems: readonly OwnedDiagnostic[],
  visibleOwners: ReadonlySet<string>,
): readonly OwnedDiagnostic[] =>
  problems.filter(
    (d) => typeof d.owner === "symbol" || visibleOwners.has(d.owner),
  );

/** Graph definition a tab currently shows. */
export const currentGraphId = (tab: Tab): string =>
  tab.graphStack.get()[tab.graphStack.get().length - 1] ?? tab.store.doc.root;

/** Subgraph definition the tab currently edits, if the Boundary panel applies. */
export const editedSubgraphDefinition = (
  tab: Tab | undefined,
): GraphDef | undefined => {
  if (!tab) return undefined;
  const definition = tab.store.doc.graphs[currentGraphId(tab)];
  return definition?.boundary ? definition : undefined;
};

/**
 * Drill into a subgraph: record the definition AND the instance node the
 * user entered through. The instance path updates first so any subscriber
 * reacting to the stack change already sees a consistent pair.
 */
export function pushGraph(tab: Tab, defId: string, viaNode: string): void {
  tab.instancePath.update((p) => [...p, viaNode]);
  tab.graphStack.update((s) => [...s, defId]);
}

/** Navigate up: truncate the stack to `length` entries (breadcrumbs). */
export function truncateGraphStack(tab: Tab, length: number): void {
  tab.instancePath.update((p) => p.slice(0, Math.max(0, length - 1)));
  tab.graphStack.update((s) => s.slice(0, length));
}

/** Drop navigation suffixes whose occurrence/definition was removed by undo. */
export function reconcileGraphNavigation(tab: Tab): void {
  const path = tab.instancePath.get();
  const stack = tab.graphStack.get();
  const root = tab.store.doc.root;
  let graphId: string = root;
  let validHops = 0;
  while (validHops < path.length && validHops + 1 < stack.length) {
    const node = tab.store.doc.graphs[graphId]?.nodes[path[validHops]!];
    const next = stack[validHops + 1];
    if (
      next === undefined ||
      !occurrenceReferencesDefinition(node, next) ||
      !tab.store.doc.graphs[next]
    )
      break;
    graphId = next;
    validHops += 1;
  }
  if (
    stack[0] !== root ||
    validHops !== path.length ||
    stack.length !== path.length + 1
  ) {
    tab.instancePath.set(path.slice(0, validHops));
    tab.graphStack.set([root, ...stack.slice(1, validHops + 1)]);
  }
}

/** The exact occurrence-hop predicate shared by navigation and occurrence-scoped panels. */
export const occurrenceReferencesDefinition = (
  node: NodeData | undefined,
  definitionId: string,
): boolean => node !== undefined && subgraphDefIdOf(node.type) === definitionId;

/**
 * Jump to a saved navigation context (camera bookmarks): replace BOTH
 * signals with a consistent pair. Instance path first, same ordering
 * contract as pushGraph. Callers own validating the context against the
 * current document; this only performs the swap.
 */
export function restoreNavigation(
  tab: Tab,
  graphStack: readonly string[],
  instancePath: readonly string[],
): void {
  tab.instancePath.set(instancePath);
  tab.graphStack.set(graphStack);
}

/**
 * Instance node ids from the root to the graph currently shown ([] at the
 * root). Undefined when the navigation signals are out of sync (a direct
 * graphStack write bypassed pushGraph): callers must then abstain from
 * occurrence-exact overlays instead of guessing which instance is meant.
 */
export function viewInstancePath(tab: Tab): readonly string[] | undefined {
  const stack = tab.graphStack.get();
  const path = tab.instancePath.get();
  return path.length === stack.length - 1 ? path : undefined;
}

export interface DiagnosticFocusPlan {
  readonly graphStack: readonly string[];
  readonly instancePath: readonly string[];
  readonly nodeId?: string;
  readonly linkId?: string;
}

/**
 * Resolve a diagnostic's node occurrence against the current document.
 * Qualified compile anchors carry their full subgraph instance path;
 * port-only solver anchors use the caller's validated current view path.
 * Any stale hop or node returns undefined so activation silently no-ops.
 */
export function diagnosticFocusPlan(
  doc: WorkflowDocument,
  anchor: DiagnosticAnchor | undefined,
  portInstancePath: readonly string[] = [],
): DiagnosticFocusPlan | undefined {
  const occurrence =
    anchor?.occurrence ??
    (anchor?.port
      ? { instancePath: portInstancePath.map(asNodeId), node: anchor.port.node }
      : undefined);
  if (!occurrence) {
    if (anchor?.link === undefined) return undefined;
    const graphStack: string[] = [doc.root];
    for (const instance of portInstancePath) {
      const graph = doc.graphs[graphStack[graphStack.length - 1]!];
      const node = graph?.nodes[instance];
      const child = node && subgraphDefIdOf(node.type);
      if (child === undefined || doc.graphs[child] === undefined)
        return undefined;
      graphStack.push(child);
    }
    const graph = doc.graphs[graphStack[graphStack.length - 1]!];
    return graph?.links?.[anchor.link] === undefined
      ? undefined
      : {
          graphStack,
          instancePath: [...portInstancePath],
          linkId: anchor.link,
        };
  }
  const resolved = resolveNodeOccurrence(doc, occurrence);
  return resolved === undefined
    ? undefined
    : {
        graphStack: resolved.graphStack,
        instancePath: resolved.instancePath,
        nodeId: resolved.nodeId,
      };
}

/** Pick the owner tab and validate its current document without mutating app state. */
export function diagnosticFocusTarget(
  tabs: readonly Tab[],
  activeTabId: string,
  diagnostic: Diagnostic | OwnedDiagnostic,
): { readonly tab: Tab; readonly plan: DiagnosticFocusPlan } | undefined {
  const owner =
    "owner" in diagnostic && typeof diagnostic.owner === "string"
      ? diagnostic.owner
      : activeTabId;
  const tab = tabs.find((candidate) => candidate.id === owner);
  const path = tab ? viewInstancePath(tab) : undefined;
  const plan =
    tab && path !== undefined
      ? diagnosticFocusPlan(tab.store.doc, diagnostic.anchor, path)
      : undefined;
  return tab && plan ? { tab, plan } : undefined;
}

// ---------------------------------------------------------------------------
// Extension gate persistence (local, per-browser; deployment policy is the
// embedding host's channel, never stored here)
// ---------------------------------------------------------------------------
