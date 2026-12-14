/**
 * Scene overlay derivation: everything the renderer layers on top of one
 * installed scene - run states, companion values,
 * selector resolutions, badges, previews - derived in one
 * pass from the tab's bound execution and the current view. Framework-free:
 * no reactive state, no renderer; the HOST applies the model and owns
 * scheduling (directly after a scene rebuild, and on execution/preview/
 * registry ticks). The two effects this pass can start stay behind injected
 * seams - loader.resolve may kick a preview decode and reports back through
 * the host's ticks, never through this module.
 */

import {
  companionText,
  CONVERSION_REVIEW_BADGE,
  DEPRECATED_BADGE,
  EXECUTION_BLOCKED_BADGE,
  executionExpandedBadge,
  executionErrorBadge,
  isCanvasIconName,
  LAST_RUN_BADGE,
  LOG_INFO_BADGE,
  logWarningBadge,
  mediaDiagnosticBadge,
  outputRowKey,
  PROBLEM_ERROR_BADGE,
  PROBLEM_WARNING_BADGE,
  problemBadge,
  regionIterationBadge,
  regionLimitBadge,
  subgraphBadge,
  subgraphOccurrenceCounts,
  UNAVAILABLE_BADGE,
  type CompanionMap,
  type NodeBadge,
  type NodeOutputText,
  type NodePreview,
  type OutputTextMap,
  type ProblemKind,
  type RowProblemMap,
  type Scene,
} from "@dinkster/canvas";
import {
  allRowsOf,
  analyzeSelectionExecution,
  asNodeId,
  asPortId,
  boundaryItems,
  buildGraphConnectivity,
  companionSourceOf,
  diag,
  deriveGlslMirrorBindings,
  deriveMirrorEstimates,
  elabInputsOf,
  elabOutputsOf,
  elaborateInterface,
  formatReadOnlyValue,
  isDeprecated,
  isMathExpressionGrammar,
  noteWork,
  outputsOf,
  parseListTypeId,
  parseDinksterRuntimePath,
  parseOccurrenceKey,
  parseTypedLiteralWire,
  supportsFormulaMirror,
  supportsOutputRepresentation,
  documentIdentityOf,
  occurrencesForView,
  runtimeIdsFor,
  subgraphDefIdOf,
  t,
  type CompanionSourceMap,
  type CompanionTapValueResolver,
  type CompileArtifact,
  type Diagnostic,
  type GraphDef,
  type ElaboratedEditor,
  type Json,
  type RegionOutputMetadata,
  type NodeProgress,
  type NodeSchema,
  type NodeDecoration,
  type NodeDecorationContribution,
  type TypeDisplayNames,
  type ValueDiagnostic,
  type WidgetRegistry,
  type WorkflowDocument,
  inputsOf,
} from "@dinkster/core";
import {
  fetchRequest,
  imageAssetRefsOf,
  type DinksterValuesClient,
  type ExecutionLogEntry,
  type ExecutionState,
} from "@dinkster/client";
import { pictureDescriptorFacts } from "./video-frames.js";
import {
  mediaBeforeRun,
  mediaPassThroughOf,
  type MediaBeforeRun,
} from "./media-before-run.js";
import {
  deriveCompanions,
  liveExactnessFor,
  recordedProducerDisplay,
  type LiveRecipe,
} from "./companion-display.js";
import {
  displayCompanionSources,
  type DisplayCompanionSnapshot,
} from "./display-companion-sources.js";
import {
  projectExecutionNodeStates,
  projectRegionIterationLabels,
  regionRuntimeIdForNode,
} from "./execution-projection.js";
import {
  cancelledIterationMessage,
  iterationForView,
  selectedRegionIteration,
} from "./region-iteration.js";
import {
  mirrorImageEstimateIdentity,
  type MirrorImageEstimate,
  type MirrorImageEstimateRequest,
  type MirrorImageEstimator,
} from "./mirror-image-previews.js";
import {
  deriveNodePreviewSurface,
  selectedPreviewAssetForRows,
  type PreviewLoader,
  type NodePreviewStripItem,
  type PreviewSource,
  type SelectedPreviewAsset,
} from "./node-previews.js";
import type { NodeProblemLine, NodeProblemMap } from "./problem-display.js";
import {
  anyKindPreviewInput,
  anyKindPreviewOutput,
  estimatedValuePreview,
  heldRegionsPreview,
  waitingValuePreview,
} from "./value-preview.js";
import { problemBoxRows, runtimeProblemBoxLines } from "./problem-box.js";
import type {
  ExecutedImage,
  ExecutedImageBatch,
} from "./executed-image-inventory.js";

const controllerSensitiveFor = (
  artifact: Pick<LiveRecipe, "prompt" | "provenance" | "snapshot">,
  resolveSchema: ((type: string) => NodeSchema | undefined) | undefined,
) => {
  const controlled = new Set(
    Object.entries(artifact.provenance.toSource).flatMap(([runtimeId, key]) => {
      try {
        const source = parseOccurrenceKey(key);
        let graphId: string = artifact.snapshot.root;
        if (!graphId || artifact.snapshot.graphs[graphId] === undefined)
          return [runtimeId];
        for (const instanceId of source.instancePath) {
          const instance = artifact.snapshot.graphs[graphId]?.nodes[instanceId];
          const child = instance && subgraphDefIdOf(instance.type);
          if (!child || artifact.snapshot.graphs[child] === undefined)
            return [runtimeId];
          graphId = child;
        }
        const node = artifact.snapshot.graphs[graphId]?.nodes[source.node];
        if (!node || !resolveSchema) return [runtimeId];
        const schema = resolveSchema(node.type);
        if (!schema) return [runtimeId];
        const sensitive = inputsOf(schema).some(
          (item) =>
            item.widget?.controller === "after_generate" &&
            (node.controllers?.[item.id] ??
              item.widget.controllerInitial ??
              "randomize") !== "fixed",
        );
        return sensitive ? [runtimeId] : [];
      } catch {
        return [runtimeId];
      }
    }),
  );
  const provenRuntimeIds = new Set(Object.keys(artifact.provenance.toSource));
  return (runtimeId: string): boolean => {
    const pending = [runtimeId];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (!provenRuntimeIds.has(id) || artifact.prompt[id] === undefined)
        return true;
      if (controlled.has(id)) return true;
      for (const input of Object.values(artifact.prompt[id]?.inputs ?? {})) {
        if (
          Array.isArray(input) &&
          input.length === 2 &&
          typeof input[0] === "string" &&
          typeof input[1] === "number"
        )
          pending.push(input[0]);
      }
    }
    return false;
  };
};

export interface RetainedExecutionView {
  readonly execution: ExecutionState;
  /** Runtime occurrences whose data was copied from an older execution. */
  readonly retainedRuntimeIds: ReadonlySet<string>;
}

const digestOutputs = (outputs: ExecutionState["outputs"][string]) => {
  const retained = Object.fromEntries(
    Object.entries(outputs).filter(
      ([, descriptor]) => imageAssetRefsOf(descriptor).length > 0,
    ),
  );
  return Object.keys(retained).length > 0 ? retained : undefined;
};

type RecordedAutomatic = Extract<
  NonNullable<ExecutionState["automaticValues"]>[number],
  { readonly workedOut: boolean }
>;

/** Calls `visit` for each automatic row of the viewed scene that the run recorded a value for. */
function eachRecordedAutomaticRow(
  scene: Scene,
  execution: Pick<ExecutionState, "artifact" | "automaticValues"> | undefined,
  instancePath: readonly string[] | undefined,
  keep: (record: RecordedAutomatic) => boolean,
  visit: (
    node: Scene["nodes"][number],
    row: Extract<
      Scene["nodes"][number]["layout"]["rows"][number],
      { kind: "widget" }
    >,
    record: RecordedAutomatic,
  ) => void,
): void {
  const records =
    execution?.automaticValues?.filter(
      (record): record is RecordedAutomatic =>
        record.source !== "round-seed" && keep(record),
    ) ?? [];
  const artifact = execution?.artifact;
  if (
    records.length === 0 ||
    artifact === undefined ||
    instancePath === undefined
  )
    return;
  const toSource = artifact.provenance.toSource;
  // A field promoted to a subgraph node is recorded on the inner node that
  // ran, under the inner input; the run's own document says which boundary
  // item reaches it, through every subgraph in between.
  const graphs = artifact.snapshot.graphs;
  const defOf = (
    graphId: string | undefined,
    nodeId: string,
  ): string | undefined => {
    const type =
      graphId === undefined ? undefined : graphs[graphId]?.nodes[nodeId]?.type;
    return type === undefined ? undefined : subgraphDefIdOf(type);
  };
  let viewedGraph: string | undefined = artifact.snapshot.root;
  for (const instance of instancePath)
    viewedGraph = defOf(viewedGraph, instance);
  const boundaryItemOf = (
    defId: string | undefined,
    hops: readonly string[],
    inputId: string,
  ): string | undefined => {
    const [hop, ...rest] = hops;
    const inputs =
      defId === undefined
        ? undefined
        : boundaryItems(graphs[defId]?.boundary, "inputs");
    if (inputs === undefined || hop === undefined) return undefined;
    const port =
      rest.length === 0
        ? inputId
        : boundaryItemOf(defOf(defId, hop), rest, inputId);
    return inputs.find(
      (item) =>
        item.binds.kind === "port" &&
        item.binds.node === hop &&
        item.binds.port === port,
    )?.id;
  };
  const keyOf = (
    node: Scene["nodes"][number],
    record: RecordedAutomatic,
  ): string | undefined => {
    const occurrence = documentIdentityOf(
      record.runtimeNodeId,
      toSource,
    )?.occurrence;
    if (occurrence === undefined) return undefined;
    const path = node.source?.instancePath ?? instancePath;
    const nodeId = node.source?.nodeId ?? node.id;
    if (!path.every((part, index) => occurrence.instancePath[index] === part))
      return undefined;
    if (occurrence.instancePath.length === path.length)
      return occurrence.node === nodeId ? record.inputId : undefined;
    if (occurrence.instancePath[path.length] !== nodeId) return undefined;
    const hops = [
      ...occurrence.instancePath.slice(path.length + 1),
      occurrence.node,
    ];
    return boundaryItemOf(
      defOf(node.source?.graphId ?? viewedGraph, nodeId),
      hops,
      record.inputId,
    );
  };
  for (const node of scene.nodes) {
    const recorded = records.flatMap((record) => {
      const key = keyOf(node, record);
      return key === undefined ? [] : [{ key, record }];
    });
    if (recorded.length === 0) continue;
    for (const row of node.layout.rows) {
      if (row.kind !== "widget" || row.automatic === undefined) continue;
      const found = recorded.find((item) => item.key === row.valueKey);
      if (found !== undefined) visit(node, row, found.record);
    }
  }
}

/**
 * The fields the viewed graph's last run filled with their default because
 * it could not work out their automatic value, while the editor works one
 * out now, and the fields whose value a node got at compile time differs
 * from the one the run worked out for the field's own node: warnings
 * anchored to the field and listed in Problems. A field that is fixed or
 * wired is not automatic, so its warnings go; a later run replaces the
 * records.
 */
export function lastRunAutomaticDiagnostics(args: {
  readonly scene: Scene;
  readonly execution:
    | Pick<ExecutionState, "artifact" | "automaticValues">
    | undefined;
  readonly instancePath: readonly string[] | undefined;
}): readonly Diagnostic[] {
  const out: Diagnostic[] = [];
  eachRecordedAutomaticRow(
    args.scene,
    args.execution,
    args.instancePath,
    (record) => !record.workedOut,
    (node, row, record) => {
      if (row.automatic?.state !== "worked-out") return;
      out.push(
        diag(
          "warning",
          "runtime",
          "automatic.lastRunDefault",
          `The last run could not work out ${row.label} and used the default, ${formatReadOnlyValue(record.value)}.`,
          {
            anchor: {
              port: { node: asNodeId(node.id), port: asPortId(row.inputId) },
            },
            data: { input: row.valueKey, runtimeId: record.runtimeNodeId },
          },
        ),
      );
    },
  );
  // A node that got the field's value copied in at compile time ran with
  // that value, while the field's own node was worked out again when queued.
  const taps = args.execution?.artifact?.automaticTaps ?? [];
  const toSource = args.execution?.artifact?.provenance.toSource;
  const differing = (record: RecordedAutomatic) => {
    const occurrence = documentIdentityOf(
      record.runtimeNodeId,
      toSource,
    )?.occurrence;
    return taps.filter((tap) => {
      if (tap.inputId !== record.inputId || sameJson(tap.value, record.value))
        return false;
      if (tap.runtimeNodeId === record.runtimeNodeId) return true;
      const source = documentIdentityOf(
        tap.runtimeNodeId,
        toSource,
      )?.occurrence;
      return (
        occurrence !== undefined &&
        source !== undefined &&
        source.node === occurrence.node &&
        sameJson(source.instancePath, occurrence.instancePath)
      );
    });
  };
  eachRecordedAutomaticRow(
    args.scene,
    args.execution,
    args.instancePath,
    (record) => differing(record).length > 0,
    (node, row, record) => {
      // A compile passes one value on for a field, so the nodes that got it
      // share one warning; a group per value keeps any other value apart.
      const byValue = new Map<string, Map<string, string>>();
      for (const tap of differing(record)) {
        const key = JSON.stringify(tap.value);
        let receivers = byValue.get(key);
        if (receivers === undefined) byValue.set(key, (receivers = new Map()));
        receivers.set(tap.receiverRuntimeId, tap.receiver);
      }
      for (const [key, receivers] of byValue) {
        const names = [...receivers.values()];
        const who =
          names.length === 1
            ? names[0]
            : names.length === 2
              ? `${names[0]} and ${names[1]}`
              : `${names.length} nodes`;
        out.push(
          diag(
            "warning",
            "runtime",
            "automatic.lastRunTapDiffers",
            `The last run used ${formatReadOnlyValue(record.value)} for ${row.label}, but ${who} got ${formatReadOnlyValue(JSON.parse(key) as Json)}.`,
            {
              anchor: {
                port: { node: asNodeId(node.id), port: asPortId(row.inputId) },
              },
              data: { input: row.valueKey, runtimeId: record.runtimeNodeId },
            },
          ),
        );
      }
    },
  );
  return out;
}

const sameJson = (a: Json, b: Json): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * A frozen view of a past run: each automatic row shows the value that run
 * recorded, not one worked out now, and warns only where the run used the
 * default.
 */
export function withRecordedAutomaticValues(
  scene: Scene,
  execution: Pick<ExecutionState, "artifact" | "automaticValues"> | undefined,
  instancePath: readonly string[] | undefined,
): Scene {
  const recorded = new Map<string, Map<string, RecordedAutomatic>>();
  eachRecordedAutomaticRow(
    scene,
    execution,
    instancePath,
    () => true,
    (node, row, record) => {
      let rows = recorded.get(node.id);
      if (rows === undefined) recorded.set(node.id, (rows = new Map()));
      rows.set(row.valueKey, record);
    },
  );
  if (recorded.size === 0) return scene;
  const diagnostics = scene.diagnostics.filter((d) => {
    const port = d.anchor?.port;
    return (
      d.code !== "automatic.default" ||
      port === undefined ||
      !recorded.get(port.node)?.has(String(d.data?.["input"] ?? port.port))
    );
  });
  const nodes = scene.nodes.map((node) => {
    const rows = recorded.get(node.id);
    if (rows === undefined) return node;
    return {
      ...node,
      layout: {
        ...node.layout,
        rows: node.layout.rows.map((row) => {
          const record =
            row.kind === "widget" ? rows.get(row.valueKey) : undefined;
          if (record === undefined || row.kind !== "widget") return row;
          if (!record.workedOut) {
            diagnostics.push(
              diag(
                "warning",
                "runtime",
                "automatic.default",
                `Could not work out ${row.label}. Using the default, ${formatReadOnlyValue(record.value)}.`,
                {
                  anchor: {
                    port: {
                      node: asNodeId(node.id),
                      port: asPortId(row.inputId),
                    },
                  },
                  data: {
                    input: row.valueKey,
                    runtimeId: record.runtimeNodeId,
                  },
                },
              ),
            );
          }
          return {
            ...row,
            automatic: {
              value: record.value,
              state: record.workedOut
                ? ("worked-out" as const)
                : ("default" as const),
            },
          };
        }),
      },
    };
  });
  return { ...scene, nodes, diagnostics };
}

/**
 * Fill holes in a run from older executions of the same in-memory lineage,
 * from the moment the run is queued through its terminal state, so proven
 * prior results stay visible while the run is in flight. Each runtime
 * occurrence is proved independently against one cached full comparison
 * compile. Current-run data always wins; uncertain candidates are ignored
 * rather than weakened into a cache guess.
 *
 * A partial run's own prompt nodes were explicitly requested to recompute
 * and stay blank; a WHOLE run's prompt covers every node, so its occurrences
 * are filled until the run reports each one itself.
 */
export function retainProvenExecution(
  current: ExecutionState,
  executions: readonly ExecutionState[],
  live: LiveRecipe | undefined,
  instancePath: readonly string[] | undefined,
  resolveSchema?: ((type: string) => NodeSchema | undefined) | undefined,
): RetainedExecutionView {
  const currentArtifact = current.artifact;
  const unchanged = (): RetainedExecutionView => ({
    execution: current,
    retainedRuntimeIds: new Set(),
  });
  if (!live || !currentArtifact || !instancePath) return unchanged();
  if (
    live.connection !== current.ref.connection ||
    currentArtifact.connection !== current.ref.connection
  )
    return unchanged();
  if (
    live.snapshot.lineage !== currentArtifact.snapshot.lineage ||
    live.schemaHash !== currentArtifact.schemaHash
  )
    return unchanged();

  const nodes = { ...current.nodes };
  const outputs = { ...current.outputs };
  const previews = { ...current.previews };
  const artifacts = [...current.artifacts];
  const idsFor = (artifact: Pick<LiveRecipe, "prompt" | "provenance">) => {
    const occurrences = occurrencesForView({
      instancePath,
      runtimeIds: Object.keys(artifact.prompt),
      toSource: artifact.provenance.toSource,
    });
    return new Set(
      [...occurrences.own.values(), ...occurrences.inner.values()].flat(),
    );
  };
  const liveIds = idsFor(live);
  const liveControllerSensitive = controllerSensitiveFor(live, resolveSchema);
  // Only a partial run's prompt blocks retention: those nodes were requested
  // to recompute. A whole run's prompt is every node, so blocking on it
  // would blank all prior proven previews at queue time.
  const requestedIds =
    currentArtifact.scope.kind === "partial"
      ? new Set(Object.keys(currentArtifact.prompt))
      : new Set<string>();
  const occupied = new Set([
    ...Object.keys(current.nodes),
    ...Object.keys(current.outputs),
    ...Object.keys(current.previews),
    ...current.artifacts.map((artifact) => artifact.nodeId),
  ]);
  const selected = new Set<string>();
  const candidates = executions
    .filter(
      (candidate) =>
        candidate.key !== current.key && candidate.queuedAt < current.queuedAt,
    )
    .sort((a, b) => b.queuedAt - a.queuedAt);

  for (const candidate of candidates) {
    const ran = candidate.artifact;
    if (!ran || candidate.status !== "completed") continue;
    if (
      candidate.ref.connection !== current.ref.connection ||
      ran.connection !== current.ref.connection
    )
      continue;
    if (ran.snapshot.lineage !== live.snapshot.lineage) continue;
    const exact = liveExactnessFor(live, ran);
    if (!exact) continue;
    const ranControllerSensitive = controllerSensitiveFor(ran, resolveSchema);
    const candidateIds = idsFor(ran);
    const runtimeIds = new Set([
      ...Object.keys(candidate.nodes),
      ...Object.keys(candidate.outputs),
      ...Object.keys(candidate.previews),
      ...candidate.artifacts.map((artifact) => artifact.nodeId),
    ]);
    for (const runtimeId of runtimeIds) {
      if (
        requestedIds.has(runtimeId) ||
        occupied.has(runtimeId) ||
        selected.has(runtimeId) ||
        !liveIds.has(runtimeId) ||
        !candidateIds.has(runtimeId) ||
        live.provenance.toSource[runtimeId] === undefined ||
        live.provenance.toSource[runtimeId] !==
          ran.provenance.toSource[runtimeId] ||
        liveControllerSensitive(runtimeId) ||
        ranControllerSensitive(runtimeId) ||
        !exact(runtimeId)
      )
        continue;
      const priorNode = candidate.nodes[runtimeId];
      const resolvedNode =
        priorNode?.state === "done" || priorNode?.state === "cached"
          ? priorNode
          : undefined;
      if (priorNode !== undefined && resolvedNode === undefined) continue;
      if (resolvedNode !== undefined) {
        nodes[runtimeId] = { ...priorNode, state: "cached" };
      }
      const priorOutputs = candidate.outputs[runtimeId];
      // Only content-addressed outputs are safe to carry across runs among
      // recorded outputs: V1 filename URLs can be recycled by the backend, so
      // retaining them could display different bytes under an old identity.
      // The loader will derive the cached preview from digest.
      if (
        current.nodes[runtimeId] === undefined &&
        current.previews[runtimeId] === undefined &&
        outputs[runtimeId] === undefined &&
        priorOutputs !== undefined
      ) {
        const safe = digestOutputs(priorOutputs);
        if (safe) outputs[runtimeId] = safe;
      }
      if (nodes[runtimeId] === undefined && outputs[runtimeId] !== undefined)
        nodes[runtimeId] = { state: "cached" };
      // Preview frames hold their payload bytes in memory, so a retained
      // frame always shows exactly the bytes received for this occurrence.
      const priorFrame = candidate.previews[runtimeId];
      if (
        nodes[runtimeId] !== undefined &&
        previews[runtimeId] === undefined &&
        priorFrame !== undefined
      ) {
        previews[runtimeId] = priorFrame;
      }
      // Saved artifacts are content-addressed even when the node's value is
      // a tensor whose rendition belongs to the previous job.
      const priorArtifacts = candidate.artifacts.filter(
        (artifact) => artifact.nodeId === runtimeId,
      );
      artifacts.push(...priorArtifacts);
      if (
        nodes[runtimeId] !== undefined ||
        outputs[runtimeId] !== undefined ||
        priorArtifacts.length > 0
      ) {
        selected.add(runtimeId);
      }
    }
  }
  if (selected.size === 0) return unchanged();
  return {
    execution: { ...current, nodes, outputs, previews, artifacts },
    retainedRuntimeIds: selected,
  };
}

/** One derivation pass, ready for the host to install on the renderer. */
export interface SceneOverlayModel {
  /** Per scene-node run state (occurrence-projected); {} without execution. */
  readonly states: Readonly<Record<string, NodeProgress>>;
  /** node id -> valueKey -> display, for renderer.setCompanions. */
  readonly companions: CompanionMap;
  /** Driven inputs of the CURRENT graph (read-only widget guard). */
  readonly companionSources: CompanionSourceMap;
  readonly regionMetadataFor: (
    nodeId: string,
    outputId: string,
    path?: readonly string[],
  ) => RegionOutputMetadata | undefined;
  /**
   * Runtime ids a document node's OWN occurrence holds in this view;
   * undefined when navigation provenance is untrustworthy (occurrence-keyed
   * consumers, e.g. the lens context, must abstain rather than guess).
   */
  readonly ownRuntimeIds: ((nodeId: string) => readonly string[]) | undefined;
  readonly badges: Readonly<Record<string, NodeBadge[]>>;
  /**
   * Chronological run log records attributed to each scene node in this
   * view (own + nested occurrences); feeds bottom-badge popovers.
   */
  readonly runLogsByNode: ReadonlyMap<string, readonly ExecutionLogEntry[]>;
  /**
   * Run error report entries anchored to each scene node in this view; the
   * single projection behind the bottom error badge, its popover, and its
   * tooltip.
   */
  readonly runErrorsByNode: ReadonlyMap<string, readonly Diagnostic[]>;
  /** Root-absence messages projected from runtime nodes onto this canvas view. */
  readonly blockedByNode: ReadonlyMap<string, string>;
  /** Runtime expansion child counts projected onto their visible parent nodes. */
  readonly expandedByNode: ReadonlyMap<string, number>;
  readonly nodeProblems: NodeProblemMap;
  readonly rowProblems: RowProblemMap;
  /** Nodes whose problems from the run have lost their color: changed since it (run-problem-standing.ts). */
  readonly lastRunNodes: ReadonlySet<string>;
  readonly previews: Readonly<Record<string, NodePreview>>;
  /** Scene node -> source authority for host-owned media element failures. */
  readonly previewSources: Readonly<Record<string, PreviewSource>>;
  readonly executedImages: Readonly<Record<string, ExecutedImagePreview>>;
  /** Selected input previews that actually won source precedence. */
  readonly selectedInputPreviews: Readonly<
    Record<string, SelectedInputPreview>
  >;
  /** Standard-view text and scalar result surfaces; image previews take precedence. */
  readonly outputTexts: OutputTextMap;
}

export interface AppliedNodeDecorations {
  readonly badges: Readonly<Record<string, readonly NodeBadge[]>>;
  readonly presentation: Readonly<Record<string, NodeDecoration>>;
}

const plainRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) =>
      descriptor.get === undefined && descriptor.set === undefined,
  );
};

const decorationText = (value: unknown, field: string, max: number): string => {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error(
      `${field} must be a trimmed visible string of at most ${max} characters`,
    );
  }
  return value;
};

const decorationBadge = (value: unknown): NodeBadge => {
  if (!plainRecord(value)) throw new Error("badge must be a plain object");
  const allowed = new Set([
    "id",
    "glyph",
    "fallbackGlyph",
    "variant",
    "appearance",
    "placement",
    "interactive",
    "color",
    "icon",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key)))
    throw new Error("badge contains an unsupported field");
  const id = decorationText(value["id"], "badge id", 128);
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(id))
    throw new Error("badge id must be namespaced lowercase ASCII");
  const glyph = decorationText(value["glyph"], "badge glyph", 40);
  const color = decorationText(value["color"], "badge color", 9);
  if (!/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/u.test(color))
    throw new Error("badge color must be #RRGGBB or #RRGGBBAA");
  if (value["fallbackGlyph"] !== undefined)
    decorationText(value["fallbackGlyph"], "badge fallback glyph", 40);
  if (value["variant"] !== undefined && value["variant"] !== "label")
    throw new Error("badge variant must be 'label'");
  if (value["appearance"] !== undefined && value["appearance"] !== "policy")
    throw new Error("badge appearance must be 'policy'");
  if (
    value["placement"] !== undefined &&
    value["placement"] !== "above" &&
    value["placement"] !== "below"
  ) {
    throw new Error("badge placement must be 'above' or 'below'");
  }
  if (value["interactive"] !== undefined && value["interactive"] !== false)
    throw new Error("extension badges cannot be interactive");
  const icon = value["icon"];
  if (
    icon !== undefined &&
    (typeof icon !== "string" || !isCanvasIconName(icon))
  )
    throw new Error("badge icon must name a canvas icon");
  return Object.freeze({
    id,
    glyph,
    color,
    ...(value["placement"] === undefined
      ? {}
      : { placement: value["placement"] as "above" | "below" }),
    ...(value["interactive"] === undefined
      ? {}
      : { interactive: false as const }),
    ...(icon === undefined ? {} : { icon }),
  });
};

const normalizedDecoration = (
  value: unknown,
):
  | (Omit<NodeDecoration, "badges"> & {
      readonly badges?: readonly NodeBadge[];
    })
  | undefined => {
  if (value === undefined) return undefined;
  if (!plainRecord(value)) throw new Error("decoration must be a plain object");
  const allowed = new Set(["badges", "color", "titleSuffix", "status"]);
  if (Object.keys(value).some((key) => !allowed.has(key)))
    throw new Error("decoration contains an unsupported field");
  if (
    value["badges"] !== undefined &&
    (!Array.isArray(value["badges"]) || value["badges"].length > 16)
  ) {
    throw new Error("decoration badges must be an array of at most 16 items");
  }
  const color =
    value["color"] === undefined
      ? undefined
      : decorationText(value["color"], "color", 9);
  if (
    color !== undefined &&
    !/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/u.test(color)
  ) {
    throw new Error("color must be #RRGGBB or #RRGGBBAA");
  }
  const titleSuffix =
    value["titleSuffix"] === undefined
      ? undefined
      : decorationText(value["titleSuffix"], "title suffix", 64);
  const status =
    value["status"] === undefined
      ? undefined
      : decorationText(value["status"], "status", 64);
  const badges =
    value["badges"] === undefined
      ? undefined
      : Object.freeze(value["badges"].map(decorationBadge));
  return Object.freeze({
    ...(badges === undefined ? {} : { badges }),
    ...(color === undefined ? {} : { color }),
    ...(titleSuffix === undefined ? {} : { titleSuffix }),
    ...(status === undefined ? {} : { status }),
  });
};

/** Apply sorted contribution callbacks transactionally and isolate failures by contribution. */
export function applyNodeDecorations(args: {
  readonly scene: Scene;
  readonly documentId: string;
  readonly graphId: string;
  readonly contributions: readonly NodeDecorationContribution[];
  readonly badges: Readonly<Record<string, readonly NodeBadge[]>>;
  readonly onResult?: (id: string, error?: unknown) => void;
}): AppliedNodeDecorations {
  const badges: Record<string, readonly NodeBadge[]> = { ...args.badges };
  const presentation: Record<string, NodeDecoration> = {};
  for (const contribution of [...args.contributions].sort((left, right) =>
    left.id.localeCompare(right.id),
  )) {
    try {
      const staged = args.scene.nodes.flatMap((node) => {
        const result = normalizedDecoration(
          contribution.decorate(
            Object.freeze({
              documentId: args.documentId,
              graphId: args.graphId,
              id: node.id,
              type: node.node.type,
              title: node.layout?.title ?? node.node.title ?? node.id,
              mode: node.node.mode ?? "active",
            }),
          ),
        );
        return result === undefined ? [] : [{ nodeId: node.id, result }];
      });
      for (const { nodeId, result } of staged) {
        if (result.badges !== undefined)
          badges[nodeId] = [...(badges[nodeId] ?? []), ...result.badges];
        const current = presentation[nodeId];
        const titleSuffix = [current?.titleSuffix, result.titleSuffix]
          .filter((value) => value !== undefined)
          .join(" ");
        const color = result.color ?? current?.color;
        const status = result.status ?? current?.status;
        presentation[nodeId] = {
          ...(color === undefined ? {} : { color }),
          ...(titleSuffix === "" ? {} : { titleSuffix }),
          ...(status === undefined ? {} : { status }),
        };
      }
      args.onResult?.(contribution.id);
    } catch (error) {
      args.onResult?.(contribution.id, error);
    }
  }
  return { badges, presentation };
}

export interface ExecutedImagePreview {
  readonly key: string;
  readonly images: readonly ExecutedImage[];
  readonly batch?: ExecutedImageBatch;
  readonly refusal?: string;
  readonly index: number;
  readonly count: number;
  readonly mediaKind?: "image" | "video" | "audio" | "model3d";
  readonly strip?: readonly NodePreviewStripItem[];
  readonly playable?: true;
}

export interface SelectedInputPreview {
  readonly name: string;
  readonly count: number;
  readonly preview: NodePreview;
}

/** First selected asset claimed by a registered preview renderer, if any. */
export function selectedPreviewAssetForNode(
  node: Scene["nodes"][number],
  previewRendererFor: WidgetRegistry["previewRendererFor"],
  values: Readonly<Record<string, Json>> = node.node.values,
): SelectedPreviewAsset | undefined {
  if (node.layout === undefined) return undefined;
  return selectedPreviewAssetForRows(
    values,
    node.layout.rows.flatMap((row) =>
      row.kind === "widget"
        ? [{ widgetType: row.spec.widgetType, valueKey: row.valueKey }]
        : [],
    ),
    previewRendererFor,
  );
}

/** First supported output representation satisfied by this node's effective values. */
export function representedPreviewAssetForNode(
  node: Scene["nodes"][number],
  schema: NodeSchema,
  previewRendererFor: WidgetRegistry["previewRendererFor"],
  graph?: GraphDef,
  resolveSchema?: (type: string) => NodeSchema | undefined,
  mediaOutputs?: ReadonlyMap<string, MediaBeforeRun>,
  values: Readonly<Record<string, Json>> = node.node.values,
): SelectedPreviewAsset | undefined {
  if (node.layout === undefined) return undefined;
  if (
    graph !== undefined &&
    resolveSchema !== undefined &&
    node.elaborated !== undefined
  ) {
    for (const output of elabOutputsOf(node.elaborated)) {
      if (output.spec.preview !== true) continue;
      const media =
        mediaOutputs === undefined
          ? mediaBeforeRun(graph, resolveSchema, {
              nodeId: node.id,
              outputId: output.address.port,
            })
          : mediaOutputs.get(output.address.port);
      if (media === undefined || media.edits.length === 0) continue;
      const selected = selectedPreviewAssetForRows(
        { asset: media.asset as unknown as Json },
        [{ widgetType: "ASSET", valueKey: "asset" }],
        previewRendererFor,
      );
      if (selected !== undefined)
        return {
          ...selected,
          edits: media.edits,
          outputId: output.address.port,
        };
    }
  }
  for (const output of outputsOf(schema)) {
    const represents = output.represents;
    if (!supportsOutputRepresentation(represents)) continue;
    if (
      represents.applies !== undefined &&
      !Object.entries(represents.applies).every(([comboId, values]) => {
        const selected = node.node.dynamic?.[comboId]?.selected;
        return selected !== undefined && values.includes(selected);
      })
    )
      continue;
    const selected = selectedPreviewAssetForRows(
      values,
      node.layout.rows.flatMap((row) =>
        row.kind === "widget" && row.inputId === represents.input
          ? [{ widgetType: row.spec.widgetType, valueKey: row.valueKey }]
          : [],
      ),
      previewRendererFor,
    );
    if (selected?.mediaKind === "image")
      return { ...selected, outputId: output.id };
  }
  return undefined;
}

/**
 * The file chosen on the node wired into `inputId`, when the output it is
 * wired from stands for that file (Load Image, Load Video), so a node that
 * draws what arrives can show it before a run.
 */
export function chosenUpstreamAsset(
  def: GraphDef,
  nodeId: string,
  inputId: string,
  resolveSchema: (nodeType: string) => NodeSchema | undefined,
  previewRendererFor: WidgetRegistry["previewRendererFor"],
  tapValueOf?: CompanionTapValueResolver,
  knownMedia?: { readonly input?: MediaBeforeRun },
): SelectedPreviewAsset | undefined {
  const media =
    knownMedia === undefined
      ? mediaBeforeRun(def, resolveSchema, { nodeId, inputId })
      : knownMedia.input;
  if (media !== undefined) {
    const selected = selectedPreviewAssetForRows(
      { asset: media.asset as unknown as Json },
      [{ widgetType: "ASSET", valueKey: "asset" }],
      previewRendererFor,
    );
    if (selected !== undefined)
      return {
        ...selected,
        ...(media.edits.length === 0 ? {} : { edits: media.edits }),
      };
  }
  const arriving = companionSourceOf(
    def,
    { node: asNodeId(nodeId), tap: asPortId(inputId) },
    undefined,
    tapValueOf,
    resolveSchema,
  );
  if (arriving?.kind !== "producer") return undefined;
  const producer = def.nodes[arriving.node];
  const schema =
    producer === undefined ? undefined : resolveSchema(producer.type);
  const represents =
    schema === undefined
      ? undefined
      : outputsOf(schema).find((output) => output.id === arriving.output)
          ?.represents;
  if (producer === undefined || represents === undefined) return undefined;
  if (
    represents.applies !== undefined &&
    !Object.entries(represents.applies).every(([comboId, values]) =>
      values.includes(producer.dynamic?.[comboId]?.selected ?? ""),
    )
  )
    return undefined;
  const chosen = companionSourceOf(
    def,
    { node: producer.id, tap: asPortId(represents.input) },
    undefined,
    tapValueOf,
    resolveSchema,
  );
  if (chosen?.kind !== "literal") return undefined;
  const value = parseTypedLiteralWire(chosen.value)?.value ?? chosen.value;
  const selected = selectedPreviewAssetForRows(
    { asset: value },
    [{ widgetType: "ASSET", valueKey: "asset" }],
    previewRendererFor,
  );
  // Unknown picture edits must not fall back to the original file.
  return selected?.mediaKind === "image" || selected?.mediaKind === "video"
    ? undefined
    : selected;
}

/**
 * The regions drawn in the node wired into `inputId`, when the output it is
 * wired from represents them (Create Bounding Boxes' boxes while nothing
 * replaces them), with the frame the node's own regions editor draws them
 * in: its typed size, or the size of its picture when that picture is a
 * chosen file. Undefined when they are not known before a run.
 */
export function drawnUpstreamRegions(
  def: GraphDef,
  nodeId: string,
  inputId: string,
  resolveSchema: (nodeType: string) => NodeSchema | undefined,
  previewRendererFor: WidgetRegistry["previewRendererFor"],
): Json | undefined {
  const arriving = companionSourceOf(
    def,
    { node: asNodeId(nodeId), tap: asPortId(inputId) },
    undefined,
    undefined,
    resolveSchema,
  );
  if (arriving?.kind !== "producer") return undefined;
  const producer = def.nodes[arriving.node];
  const schema =
    producer === undefined ? undefined : resolveSchema(producer.type);
  if (producer === undefined || schema === undefined) return undefined;
  if (
    !allRowsOf(schema.body).some(
      (row) => row.kind === "output" && row.represents?.rendition === "regions",
    )
  )
    return undefined;
  const elaborated = elaborateInterface(
    schema,
    producer,
    buildGraphConnectivity(def)(producer.id),
    { promoteGhosts: false, nodeId: producer.id },
  );
  const represents = elabOutputsOf(elaborated).find(
    (output) => output.spec.id === arriving.output,
  )?.spec.represents;
  const record =
    represents?.rendition === "regions"
      ? producer.values[represents.input]
      : undefined;
  if (
    represents === undefined ||
    record === null ||
    typeof record !== "object" ||
    Array.isArray(record)
  )
    return undefined;
  const editor = elaborated.items.find(
    (item): item is ElaboratedEditor =>
      item.kind === "editor" &&
      Object.values(item.widget.writes ?? {}).includes(represents.input),
  );
  const reads = editor?.widget.reads;
  const inputs = elabInputsOf(elaborated).filter(
    (input) => input.inactiveOption !== true,
  );
  const valueOf = (path: string | undefined): unknown => {
    const input =
      path === undefined
        ? undefined
        : inputs.find((item) => item.spec.id === path);
    return input === undefined
      ? undefined
      : (producer.values[path!] ?? input.spec.widget?.default);
  };
  const picture = reads?.["image"];
  if (
    picture !== undefined &&
    inputs.some((input) => input.spec.id === picture)
  ) {
    // The editor writes the size of its picture with the boxes.
    return chosenUpstreamAsset(
      def,
      producer.id,
      picture,
      resolveSchema,
      previewRendererFor,
    ) === undefined
      ? undefined
      : record;
  }
  const width = valueOf(reads?.["frame_width"]),
    height = valueOf(reads?.["frame_height"]);
  return typeof width === "number" && typeof height === "number"
    ? { ...record, image_size: [height, width] }
    : undefined;
}

/**
 * Preview's "background" picture before a run, when it is a chosen file
 * that has loaded: its size, and a copy of it for regions to be drawn on.
 */
function regionsBackground(
  def: GraphDef,
  nodeId: string,
  resolveSchema: (nodeType: string) => NodeSchema | undefined,
  previewRendererFor: WidgetRegistry["previewRendererFor"],
  loader: PreviewLoader,
) {
  const chosen = chosenUpstreamAsset(
    def,
    nodeId,
    "background",
    resolveSchema,
    previewRendererFor,
  );
  const source =
    chosen?.mediaKind === "image"
      ? loader.inputAssetSource?.(chosen.digest, chosen.mediaType, "image")
      : undefined;
  const decoded = source === undefined ? undefined : loader.resolve(source);
  const src = decoded?.src;
  if (
    src === undefined ||
    decoded?.width === undefined ||
    decoded.height === undefined
  )
    return undefined;
  return {
    width: decoded.width,
    height: decoded.height,
    picture: async (_index: number, signal: AbortSignal) =>
      URL.createObjectURL(await (await fetchRequest(src, { signal })).blob()),
  };
}

const kindNoun = (typeId: string): string => {
  const leaf = typeId.includes(".")
    ? typeId.slice(typeId.lastIndexOf(".") + 1)
    : typeId;
  return leaf.replaceAll("_", " ").toLowerCase();
};

const shapeFromMeta = (typeId: string, meta: unknown): string | undefined => {
  if (typeId === "LATENT") {
    const facts = pictureDescriptorFacts({ typeId, meta });
    return facts === undefined
      ? undefined
      : `${facts.width} x ${facts.height} latent cells`;
  }
  if (typeof meta !== "object" || meta === null) return undefined;
  const shape = (meta as { readonly shape?: unknown }).shape;
  if (
    !Array.isArray(shape) ||
    shape.length === 0 ||
    !shape.every((dim) => typeof dim === "number")
  )
    return undefined;
  return shape.join(" x ");
};

const formatRecordedNonInlineSummary = (
  summary: {
    readonly typeId: string;
    readonly length?: number | undefined;
    readonly meta?: unknown;
  },
  detail: unknown,
): string => {
  const detailObj =
    typeof detail === "object" && detail !== null
      ? (detail as {
          readonly meta?: unknown;
          readonly elements?: readonly unknown[];
          readonly elementsTruncated?: boolean;
        })
      : undefined;
  const inner = parseListTypeId(summary.typeId);
  if (inner !== undefined && summary.length !== undefined) {
    const count = summary.length;
    const nested = parseListTypeId(inner) !== undefined;
    const noun = nested
      ? count === 1
        ? "list"
        : "lists"
      : `${kindNoun(inner)}${count === 1 ? "" : "s"}`;
    const elements = Array.isArray(detailObj?.elements)
      ? detailObj.elements
      : undefined;
    const shapes =
      elements === undefined || elements.length === 0
        ? undefined
        : new Set(
            elements.map((item) =>
              typeof item === "object" && item !== null
                ? shapeFromMeta(
                    inner,
                    (item as { readonly meta?: unknown }).meta,
                  )
                : undefined,
            ),
          );
    if (shapes !== undefined && !shapes.has(undefined)) {
      if (shapes.size > 1) return `${count} ${noun}, sizes vary`;
      if (elements?.length === count && detailObj?.elementsTruncated !== true) {
        return `${count} ${noun} (${[...shapes][0]})`;
      }
    }
    return `${count} ${noun}`;
  }
  const noun = kindNoun(summary.typeId);
  const shape =
    shapeFromMeta(summary.typeId, summary.meta) ??
    shapeFromMeta(summary.typeId, detailObj?.meta);
  return shape === undefined ? noun : `${noun} (${shape})`;
};

const recordedNonInlineSummary = (
  exec: ExecutionState | undefined,
  runtimeIds: readonly string[],
  portId: string,
  frozen: boolean,
  exactProducer: (runtimeId: string) => boolean,
): { readonly text: string; readonly stale?: true } | undefined => {
  if (exec === undefined || runtimeIds.length === 0) return undefined;
  const summaries: string[] = [];
  let exact = true;
  for (const runtimeId of runtimeIds) {
    const progress = exec.nodes[runtimeId];
    if (progress === undefined) continue;
    const outputId =
      exec.artifact?.provenance.outputAliases?.[runtimeId]?.[portId] ?? portId;
    if (progress.unmadeOutputs?.includes(outputId)) return undefined;
    const summary = progress.outputs?.[outputId];
    if (summary === undefined || summary.value !== undefined) return undefined;
    summaries.push(
      formatRecordedNonInlineSummary(
        summary,
        exec.outputs[runtimeId]?.[outputId],
      ),
    );
    if (!frozen && !exactProducer(runtimeId)) exact = false;
  }
  if (summaries.length === 0) return undefined;
  const unique = new Set(summaries);
  const text = [...unique].join("; ");
  return exact ? { text } : { text, stale: true };
};

/** Mirrored nodes in dependency order; cyclic mirror components are omitted. */
function orderedMirrorNodeIds(
  bindings: ReturnType<typeof deriveGlslMirrorBindings>,
): readonly string[] {
  const indegree = new Map<string, number>();
  const downstream = new Map<string, string[]>();
  for (const nodeId of bindings.keys()) indegree.set(nodeId, 0);
  for (const [nodeId, binding] of bindings) {
    const dependencies = new Set(
      binding.images
        .map((image) => image.driver.node)
        .filter((driver) => bindings.has(driver)),
    );
    indegree.set(nodeId, dependencies.size);
    for (const driver of dependencies) {
      const dependents = downstream.get(driver) ?? [];
      dependents.push(nodeId);
      downstream.set(driver, dependents);
    }
  }
  const ordered = [...indegree]
    .filter(([, degree]) => degree === 0)
    .map(([nodeId]) => nodeId);
  for (let index = 0; index < ordered.length; index++) {
    for (const dependent of downstream.get(ordered[index]!) ?? []) {
      const degree = indegree.get(dependent)! - 1;
      indegree.set(dependent, degree);
      if (degree === 0) ordered.push(dependent);
    }
  }
  return ordered;
}

/** Exact output a node-level image mirror represents, when unambiguous. */
function mirroredImageOutputId(schema: NodeSchema): string | undefined {
  const imageOutputs = outputsOf(schema).filter(
    (output) =>
      output.type.kind === "concrete" &&
      output.type.name === "IMAGE" &&
      output.isList !== true,
  );
  return imageOutputs.length === 1 ? imageOutputs[0]!.id : undefined;
}

export function deriveSceneOverlays(args: {
  readonly scene: Scene;
  readonly companionSources?: (
    def: GraphDef | undefined,
    path: readonly string[] | undefined,
    defaults: boolean,
    producerValue?: (
      nodeId: string,
      outputId: string,
      path?: readonly string[],
    ) => Json | undefined,
  ) => DisplayCompanionSnapshot;
  /** The tab's BOUND execution (frozen pin or lineage latest). */
  readonly exec: ExecutionState | undefined;
  readonly graphId: string;
  readonly doc: WorkflowDocument | undefined;
  readonly def: GraphDef | undefined;
  /** Nodes with unstored editor values in this display-only definition. */
  readonly draftNodes?: ReadonlySet<string>;
  /** Undefined means navigation provenance is untrustworthy: never guess. */
  readonly instancePath: readonly string[] | undefined;
  /** Frozen tab: the document is the execution's snapshot. */
  readonly frozen: boolean;
  /** Manual migration badges belong only to the opt-in review mode. */
  readonly reviewReplacements?: boolean;
  readonly replacementNodes?: ReadonlySet<string> | undefined;
  /** Live-tab exactness oracle (liveExactnessFor); undefined = stale. */
  readonly exactProducer: ((runtimeId: string) => boolean) | undefined;
  /** Runtime occurrences explicitly retained from older executions. */
  readonly retainedRuntimeIds?: ReadonlySet<string> | undefined;
  /** Current compile + widget/solver diagnostics projected onto this view. */
  readonly nodeProblems?: NodeProblemMap;
  /** Nodes whose runtime error badge the user dismissed for THIS run. */
  readonly dismissedErrorNodes?: ReadonlySet<string>;
  readonly dismissedLogTabs?: ReadonlySet<string> | undefined;
  readonly rowProblems?: RowProblemMap;
  /**
   * Live tabs: whether a node no longer runs as the run ran it, given the
   * runtime ids in this view that failed (all of its runtime ids when none
   * is known to have failed); run-problem-standing.ts. Absent = unchanged.
   */
  readonly runChanged?: (
    sceneNodeId: string,
    runtimeIds: readonly string[],
  ) => boolean;
  readonly resolveSchema:
    | ((type: string) => NodeSchema | undefined)
    | undefined;
  /**
   * Locally evaluate schema-declared expression mirrors and display the
   * results as companion estimates (execution.mirrorPreviews setting).
   * Frozen tabs never estimate: their document is the run's snapshot.
   */
  readonly mirrorPreviews?: boolean;
  /**
   * GPU estimate cache for schema-declared glsl mirrors (same setting and
   * frozen-tab rules as expression estimates); undefined = no image
   * estimates.
   */
  readonly imageEstimator?: MirrorImageEstimator;
  readonly previewRendererFor: WidgetRegistry["previewRendererFor"];
  readonly loader: PreviewLoader;
  readonly outputPreviewKeyPrefix?: string;
  readonly outputPreviewIndex?: (key: string) => number;
  /** Native peek client for terminal runs; undefined = no peeking. */
  readonly values: DinksterValuesClient | undefined;
  readonly typeDisplayNames?: TypeDisplayNames | undefined;
  readonly iterationSelections?: Readonly<Record<string, number>>;
  readonly enteredRegionRuntimeId?: string;
}): SceneOverlayModel {
  const { scene, exec, graphId: gid, instancePath } = args;
  const regionExact = (runtimeId: string): boolean => {
    if (args.frozen) return true;
    const source = runtimeId.replace(/\[\d+\]/g, "").replaceAll("/", ".");
    return (
      args.exactProducer?.(source) === true &&
      Object.keys(exec?.artifact?.prompt ?? {})
        .filter((id) => id.startsWith(`${source}.`))
        .every((id) => args.exactProducer?.(id) === true)
    );
  };
  const executionToSource = { ...exec?.artifact?.provenance.toSource };
  const executionDisplayIds = [
    ...Object.entries(exec?.nodes ?? {}).map(
      ([runtimeId, progress]) =>
        [runtimeId, progress.displayRuntimeNodeId] as const,
    ),
    ...Object.entries(exec?.blockedNodes ?? {}).map(
      ([runtimeId, blocked]) =>
        [runtimeId, blocked.displayRuntimeNodeId] as const,
    ),
    ...Object.entries(exec?.expandedNodes ?? {}).map(
      ([runtimeId, expansion]) =>
        [runtimeId, expansion.displayRuntimeNodeId] as const,
    ),
  ];
  for (const [runtimeId, displayRuntimeNodeId] of executionDisplayIds) {
    if (displayRuntimeNodeId === undefined) continue;
    executionToSource[runtimeId] =
      exec?.artifact?.provenance.toSource[displayRuntimeNodeId] ??
      displayRuntimeNodeId;
  }

  // Occurrence mapping for the CURRENT view: which runtime ids each scene
  // node owns given the instance path the user navigated. The artifact's
  // provenance is authoritative when present; parsing the occurrence-key
  // grammar covers artifact-less (reconciled) runs. An unknown path
  // (desynced navigation) yields no mapping and every occurrence-keyed
  // overlay abstains rather than guessing which instance of a
  // multiply-instantiated def is meant.
  const occ =
    exec && instancePath !== undefined
      ? occurrencesForView({
          instancePath,
          runtimeIds: new Set([
            ...Object.keys(exec.nodes),
            ...Object.keys(exec.outputs),
            ...Object.keys(exec.previews),
            ...Object.keys(exec.blockedNodes ?? {}),
            ...Object.keys(exec.expandedNodes ?? {}),
            ...exec.activities.map((activity) => activity.nodeId),
            ...exec.artifacts.map((artifact) => artifact.nodeId),
            ...exec.logs.flatMap((entry) =>
              entry.runtimeNodeId === undefined ? [] : [entry.runtimeNodeId],
            ),
            ...(exec.valueDiagnostics ?? []).map(
              (diagnostic) => diagnostic.nodeId,
            ),
          ]),
          toSource: executionToSource,
        })
      : undefined;
  /** Runtime ids of a document node's OWN occurrence in this view. */
  const ownRuntimeIds = occ
    ? (nodeId: string) => occ.own.get(nodeId) ?? []
    : undefined;

  const states = exec
    ? projectExecutionNodeStates({
        states: exec.nodes,
        scene,
        instancePath,
        toSource: exec.artifact?.provenance.toSource,
      })
    : {};
  const regionIterationLabels = exec
    ? projectRegionIterationLabels({
        regions: exec.regions ?? {},
        states: exec.nodes,
        scene,
        instancePath,
        toSource: exec.artifact?.provenance.toSource,
        terminal: exec.status !== "queued" && exec.status !== "running",
        selections: args.iterationSelections ?? {},
      })
    : {};

  // Run log attribution: one pass over the bounded log buffer, through the
  // inverted occurrence map (runtime id -> scene node, nested occurrences
  // roll up to their subgraph-instance node), keeps the per-node slices the
  // bottom badges and their popovers read chronological (logs sort by seq).
  const sceneNodeOfRuntime = new Map<string, string>();
  if (occ !== undefined) {
    for (const [sceneNodeId, ids] of occ.own)
      for (const id of ids) sceneNodeOfRuntime.set(id, sceneNodeId);
    for (const [sceneNodeId, ids] of occ.inner)
      for (const id of ids) sceneNodeOfRuntime.set(id, sceneNodeId);
  }
  const mediaDiagnosticsByNode = new Map<string, ValueDiagnostic[]>();
  for (const diagnostic of exec?.valueDiagnostics ?? []) {
    const nodeId = sceneNodeOfRuntime.get(diagnostic.nodeId);
    if (nodeId === undefined) continue;
    const entries = mediaDiagnosticsByNode.get(nodeId) ?? [];
    entries.push(diagnostic);
    mediaDiagnosticsByNode.set(nodeId, entries);
  }
  const runLogsByNode = new Map<string, ExecutionLogEntry[]>();
  if (exec !== undefined) {
    for (const entry of exec.logs) {
      if (
        entry.runtimeNodeId === undefined ||
        (entry.level === "info" && entry.logOnly === true)
      )
        continue;
      const sceneNodeId = sceneNodeOfRuntime.get(entry.runtimeNodeId);
      if (sceneNodeId === undefined) continue;
      const list = runLogsByNode.get(sceneNodeId);
      if (list === undefined) runLogsByNode.set(sceneNodeId, [entry]);
      else list.push(entry);
    }
  }
  const blockedByNode = new Map<string, string>();
  for (const [runtimeNodeId, blocked] of Object.entries(
    exec?.blockedNodes ?? {},
  )) {
    const sceneNodeId = sceneNodeOfRuntime.get(runtimeNodeId);
    if (sceneNodeId !== undefined)
      blockedByNode.set(sceneNodeId, blocked.message);
  }
  const expandedByNode = new Map<string, number>();
  for (const [runtimeNodeId, expansion] of Object.entries(
    exec?.expandedNodes ?? {},
  )) {
    const sceneNodeId = sceneNodeOfRuntime.get(runtimeNodeId);
    if (sceneNodeId !== undefined)
      expandedByNode.set(sceneNodeId, expansion.childCount);
  }
  // Error diagnostics anchored to each scene node of this view: the anchor
  // names a root occurrence, so the node visible HERE is the next
  // instance-path segment under the navigated path (the anchor node at the
  // leaf). This one projection is the ONLY driver of the bottom error badge
  // and feeds its popover details and tooltip - all views over the job error
  // report, never a second error channel (Dinkster issue #368).
  const runErrorsByNode = new Map<string, Diagnostic[]>();
  // Problems drops the engine's repeat of a problem the app already shows on
  // the node; its tab goes with it, so one problem draws one tab.
  const shownProblems =
    args.nodeProblems === undefined
      ? undefined
      : new Set(
          Object.values(args.nodeProblems).flatMap((lines) =>
            lines.map((line) => line.diagnostic),
          ),
        );
  if (exec !== undefined && instancePath !== undefined) {
    for (const d of exec.errors) {
      if (d.severity !== "error") continue;
      if (
        d.origin === "validation" &&
        shownProblems !== undefined &&
        !shownProblems.has(d)
      )
        continue;
      const anchor = d.anchor?.occurrence;
      if (anchor === undefined) continue;
      const path = anchor.instancePath;
      for (const node of scene.nodes) {
        const viewedPath = node.source?.instancePath ?? instancePath;
        if (
          path.length < viewedPath.length ||
          !viewedPath.every((segment, i) => path[i] === segment)
        )
          continue;
        const visible =
          path.length > viewedPath.length
            ? path[viewedPath.length]!
            : anchor.node;
        if ((node.source?.nodeId ?? node.id) !== visible) continue;
        const list = runErrorsByNode.get(node.id);
        if (list === undefined) runErrorsByNode.set(node.id, [d]);
        else list.push(d);
      }
    }
  }

  // A run's problems on a node lose their color once the node has changed
  // since the run: no Failed state, a gray Last run tab, no row outlines.
  // A node is judged by its failed runtime nodes, so a subgraph node follows
  // the failed nodes inside it rather than every node inside it.
  const lastRunNodes = new Set<string>();
  if (
    !args.frozen &&
    occ !== undefined &&
    args.runChanged !== undefined &&
    exec !== undefined
  ) {
    for (const n of scene.nodes) {
      if (!runErrorsByNode.has(n.id) && states[n.id]?.state !== "error")
        continue;
      const ids = runtimeIdsFor(occ, n.id);
      const failed = new Set(
        ids.filter((id) => exec.nodes[id]?.state === "error"),
      );
      for (const diagnostic of runErrorsByNode.get(n.id) ?? []) {
        const id = diagnostic.data?.["runtimeId"];
        if (typeof id === "string") failed.add(id);
      }
      if (args.runChanged(n.id, failed.size > 0 ? [...failed] : ids))
        lastRunNodes.add(n.id);
    }
  }
  // Once a run has ended, the live editor keeps only its errors; what ran,
  // came from cache or was skipped is drawn in the frozen view.
  const ended =
    exec !== undefined && exec.status !== "queued" && exec.status !== "running";
  const shownStates = Object.fromEntries(
    Object.entries(states).filter(([id, progress]) =>
      progress.state === "error"
        ? !lastRunNodes.has(id)
        : args.frozen ||
          !ended ||
          (progress.state !== "done" &&
            progress.state !== "cached" &&
            progress.state !== "skipped"),
    ),
  );
  const runtimeRows: Record<string, Record<string, ProblemKind>> = {};
  for (const node of scene.nodes) {
    if (lastRunNodes.has(node.id) || args.dismissedErrorNodes?.has(node.id))
      continue;
    const errors = (runErrorsByNode.get(node.id) ?? []).filter(
      (diagnostic) =>
        diagnostic.anchor?.occurrence?.node ===
        (node.source?.nodeId ?? node.id),
    );
    if (errors.length === 0) continue;
    for (const line of runtimeProblemBoxLines(
      errors,
      [],
      "error",
      problemBoxRows(node),
    )) {
      if (line.row !== undefined)
        (runtimeRows[node.id] ??= {})[line.row] = "error";
    }
  }
  let rowProblems = { ...args.rowProblems };
  for (const [nodeId, rows] of Object.entries(runtimeRows))
    rowProblems[nodeId] = { ...rowProblems[nodeId], ...rows };
  if (lastRunNodes.size > 0 || (args.dismissedErrorNodes?.size ?? 0) > 0) {
    const rows: Record<string, Readonly<Record<string, ProblemKind>>> = {
      ...rowProblems,
    };
    for (const id of new Set([
      ...lastRunNodes,
      ...(args.dismissedErrorNodes ?? []),
    ])) {
      const kept: Record<string, ProblemKind> = {};
      for (const line of args.nodeProblems?.[id] ?? []) {
        if (line.row === undefined || line.diagnostic.origin === "runtime")
          continue;
        if (kept[line.row] !== "error") kept[line.row] = line.kind;
      }
      if (Object.keys(kept).length > 0) rows[id] = kept;
      else delete rows[id];
    }
    rowProblems = rows;
  }
  for (const node of scene.nodes) {
    if (
      args.nodeProblems !== undefined &&
      !(
        args.nodeProblems[node.id]?.some(
          (line) => line.diagnostic.code === "boundary.danglingNode",
        ) ?? false
      )
    )
      continue;
    for (const item of node.elaborated?.items ?? []) {
      if (
        (item.kind !== "input" && item.kind !== "output") ||
        item.spec.unavailable?.code !== "boundary.danglingNode"
      )
        continue;
      const port = item.address.port;
      const wired = (scene.links ?? []).some((link) =>
        item.kind === "input"
          ? link.to.kind === "port" &&
            link.to.node === node.id &&
            link.to.port === port
          : link.from.kind === "port" &&
            link.from.node === node.id &&
            link.from.port === port,
      );
      if (!wired) continue;
      const key = item.kind === "output" ? outputRowKey(port) : port;
      const rows = rowProblems[node.id] ?? {};
      rowProblems[node.id] = { ...rows, [key]: rows[key] ?? "warning" };
    }
  }

  const sourceSnapshot = (
    def: GraphDef | undefined,
    path: readonly string[] | undefined,
    defaults: boolean,
    producerValue?: (
      nodeId: string,
      outputId: string,
      path?: readonly string[],
    ) => Json | undefined,
  ): DisplayCompanionSnapshot => {
    if (args.companionSources !== undefined)
      return args.companionSources(def, path, defaults, producerValue);
    const types = new Set([
      ...Object.values(def?.nodes ?? {}).map((node) => node.type),
      ...Object.values(args.doc?.graphs ?? {}).flatMap((graph) =>
        Object.values(graph.nodes).map((node) => node.type),
      ),
    ]);
    const evaluated = displayCompanionSources({
      document: args.doc,
      def,
      instancePath: path,
      schemas: new Map(
        [...types].flatMap((type) => {
          const schema = args.resolveSchema?.(type);
          return schema === undefined ? [] : [[type, schema] as const];
        }),
      ),
      automaticValues: defaults
        ? new Map(
            scene.nodes.map((node) => [
              node.id,
              new Map(
                node.layout.rows.flatMap((row) =>
                  row.kind === "widget" && row.automatic !== undefined
                    ? [[row.valueKey, row.automatic.value] as const]
                    : [],
                ),
              ),
            ]),
          )
        : undefined,
      mirrorPreviews: args.mirrorPreviews === true,
    });
    return {
      pending: false,
      sources: evaluated.sources,
      ...(evaluated.media === undefined ? {} : { media: evaluated.media }),
    };
  };

  // Companion (propagated) values: every link/net-driven widget row displays
  // the value it WOULD execute with, read-only - literals from the document,
  // producer scalars from the tab's BOUND execution's inline output
  // summaries (never "latest globally"). Provenance and depth rules live in
  // deriveCompanions.

  // Mirror estimates: locally computed per-output scalars for nodes whose
  // schema declares a supported expression mirror (display only, fail-soft).
  const mirrorsOn = args.mirrorPreviews === true;
  const draftAffected =
    args.def !== undefined &&
    args.draftNodes !== undefined &&
    args.draftNodes.size > 0
      ? analyzeSelectionExecution(args.def, args.draftNodes).downstream
      : new Set<string>();
  const recordedProducerArgs = {
    execNodes: exec?.nodes,
    frozen: args.frozen,
    runtimeIdsOf: (nodeId: string, path?: readonly string[]) => {
      if (
        path === undefined ||
        JSON.stringify(path) === JSON.stringify(instancePath)
      )
        return draftAffected.has(nodeId) ? [] : (ownRuntimeIds?.(nodeId) ?? []);
      if (exec === undefined) return [];
      return (
        occurrencesForView({
          instancePath: path,
          runtimeIds: new Set(Object.keys(exec.nodes)),
          toSource: executionToSource,
        }).own.get(nodeId) ?? []
      );
    },
    exactProducer: args.exactProducer,
    retainedRuntimeIds: args.retainedRuntimeIds,
    ...(exec?.artifact?.provenance.outputAliases !== undefined
      ? { outputAliases: exec.artifact.provenance.outputAliases }
      : {}),
  };
  const currentProducerValue = (
    nodeId: string,
    outputId: string,
    path?: readonly string[],
  ): Json | undefined => {
    const display = recordedProducerDisplay(
      recordedProducerArgs,
      nodeId,
      outputId,
      true,
      path,
    );
    return display?.stale === true ? undefined : display?.value;
  };
  const regionMetadataFor: SceneOverlayModel["regionMetadataFor"] = (
    nodeId,
    outputId,
    path,
  ) => {
    const ids = recordedProducerArgs.runtimeIdsOf(nodeId, path);
    if (ids.length === 0) return undefined;
    let agreed: RegionOutputMetadata | undefined;
    for (const id of ids) {
      if (
        !args.frozen &&
        args.retainedRuntimeIds?.has(id) !== true &&
        args.exactProducer?.(id) !== true
      )
        return undefined;
      const output =
        recordedProducerArgs.outputAliases?.[id]?.[outputId] ?? outputId;
      const summary = exec?.nodes[id]?.outputs?.[output];
      if (summary?.typeId !== "REGION" || summary.meta === undefined)
        return undefined;
      if (
        agreed !== undefined &&
        JSON.stringify(agreed) !== JSON.stringify(summary.meta)
      )
        return undefined;
      agreed = summary.meta;
    }
    return agreed;
  };
  const viewedSnapshot = sourceSnapshot(
    args.def,
    instancePath,
    true,
    currentProducerValue,
  );
  const estimates =
    viewedSnapshot.estimates !== undefined
      ? viewedSnapshot.estimates
      : args.companionSources === undefined &&
          mirrorsOn &&
          !args.frozen &&
          args.def !== undefined &&
          args.resolveSchema !== undefined
        ? deriveMirrorEstimates(args.def, args.resolveSchema, {
            producerValue: currentProducerValue,
            ...(args.doc === undefined || instancePath === undefined
              ? {}
              : {
                  occurrence: { document: args.doc, instancePath },
                }),
          })
        : undefined;

  const nodeProblems: Record<string, readonly NodeProblemLine[]> = {
    ...args.nodeProblems,
  };
  for (const [nodeId, estimate] of estimates ?? []) {
    const node = args.def?.nodes[nodeId];
    const schema =
      node === undefined ? undefined : args.resolveSchema?.(node.type);
    if (
      estimate.error === undefined ||
      !isMathExpressionGrammar(schema?.mirror?.grammarVersion) ||
      args.draftNodes?.has(nodeId)
    )
      continue;
    const diagnostic = diag(
      "error",
      "schema",
      "expression.invalid",
      estimate.error,
      {
        refs: [
          {
            graphId: args.graphId,
            nodeId,
            portId: "expression",
            valueKey: "expression",
            direction: "input",
          },
        ],
      },
    );
    nodeProblems[nodeId] = [
      ...(nodeProblems[nodeId] ?? []),
      { kind: "error", diagnostic, row: "expression" },
    ];
    rowProblems[nodeId] = { ...rowProblems[nodeId], expression: "error" };
  }

  const viewed = deriveCompanions({
    def: args.def,
    sourceSnapshot: viewedSnapshot,
    ...(args.doc === undefined || instancePath === undefined
      ? {}
      : { occurrence: { document: args.doc, instancePath } }),
    ...recordedProducerArgs,
    resolveSchema: args.resolveSchema,
    estimates,
  });
  // A subgraph opened in place shows its body's arriving values as entering
  // that occurrence shows them, keyed by the drawn copies of its nodes.
  const companions = { ...viewed.companions };
  const sources = new Map(viewed.sources);
  const frameEstimates = new Map<
    string,
    ReturnType<typeof deriveMirrorEstimates> extends ReadonlyMap<
      string,
      infer E
    >
      ? E
      : never
  >();
  for (const frame of args.doc === undefined ? [] : scene.nodes) {
    if (frame.frame === undefined) continue;
    const occurrence = {
      document: args.doc!,
      instancePath: frame.frame.instancePath,
    };
    const body = args.doc!.graphs[frame.frame.graphId];
    const innerSnapshot = sourceSnapshot(
      body,
      frame.frame.instancePath,
      false,
      currentProducerValue,
    );
    const innerEstimates =
      innerSnapshot.estimates !== undefined
        ? innerSnapshot.estimates
        : args.companionSources === undefined &&
            mirrorsOn &&
            !args.frozen &&
            body !== undefined &&
            args.resolveSchema !== undefined
          ? deriveMirrorEstimates(body, args.resolveSchema, {
              producerValue: currentProducerValue,
              occurrence,
            })
          : undefined;
    const inner = deriveCompanions({
      def: body,
      sourceSnapshot: innerSnapshot,
      occurrence,
      ...recordedProducerArgs,
      resolveSchema: args.resolveSchema,
      ...(innerEstimates === undefined ? {} : { estimates: innerEstimates }),
    });
    for (const node of scene.nodes) {
      if (node.source?.frameId !== frame.id) continue;
      const values = inner.companions[node.source.nodeId];
      if (values !== undefined) companions[node.id] = values;
      const nodeSources = inner.sources.get(node.source.nodeId);
      if (nodeSources !== undefined) sources.set(node.id, nodeSources);
      const estimate = innerEstimates?.get(node.source.nodeId);
      if (estimate !== undefined) frameEstimates.set(node.id, estimate);
    }
  }
  const derived = { companions, sources };

  const subgraphOccurrences =
    args.doc === undefined ? undefined : subgraphOccurrenceCounts(args.doc);

  const badges: Record<string, NodeBadge[]> = {};
  for (const n of scene.nodes) {
    const list: NodeBadge[] = [];
    const s = n.isSubgraph ? undefined : args.resolveSchema?.(n.node.type);
    // Bottom lane, left to right: error, warning, info. The error tab is the
    // ONE visual for the job error report (rider on Dinkster #368: errors are
    // never a log level); dismissal hides it for this run only.
    const runErrors = runErrorsByNode.get(n.id);
    if (
      runErrors !== undefined &&
      args.dismissedErrorNodes?.has(n.id) !== true
    ) {
      list.push(
        lastRunNodes.has(n.id)
          ? LAST_RUN_BADGE
          : executionErrorBadge(runErrors.length),
      );
    }
    if (blockedByNode.has(n.id)) list.push(EXECUTION_BLOCKED_BADGE);
    const expanded = expandedByNode.get(n.id);
    if (expanded !== undefined) list.push(executionExpandedBadge(expanded));
    // Execution errors own their runtime tab; warnings still belong to Problems.
    const problemLines = (nodeProblems[n.id] ?? []).filter(
      (line) =>
        !(
          line.kind === "error" &&
          (runErrorsByNode.has(n.id) || lastRunNodes.has(n.id)) &&
          line.diagnostic.origin === "runtime"
        ),
    );
    const errorLines = problemLines.filter((line) => line.kind === "error");
    const warningLines = problemLines.filter((line) => line.kind === "warning");
    const nodeLogs = runLogsByNode.get(n.id);
    if (nodeLogs !== undefined) {
      const warnings = nodeLogs.filter(
        (entry) =>
          entry.level === "warning" &&
          !(
            entry.code !== undefined &&
            entry.origin === undefined &&
            warningLines.some(
              (line) =>
                line.diagnostic.code === `runtime.${entry.code}` &&
                line.diagnostic.data?.["runtimeId"] === entry.runtimeNodeId,
            )
          ),
      ).length;
      if (warnings > 0 && !args.dismissedLogTabs?.has(`${n.id}\u0000warning`))
        list.push(logWarningBadge(warnings));
      if (
        nodeLogs.some((entry) => entry.level !== "warning") &&
        !args.dismissedLogTabs?.has(`${n.id}\u0000info`)
      )
        list.push(LOG_INFO_BADGE);
    }
    for (const diagnostic of mediaDiagnosticsByNode.get(n.id) ?? []) {
      const port =
        diagnostic.code === "alpha_dropped"
          ? diagnostic.outputId
          : diagnostic.inputId;
      const id = `core.media.${diagnostic.code}.${diagnostic.nodeId}.${port}`;
      if (list.some((badge) => badge.id === id)) continue;
      list.push(
        mediaDiagnosticBadge(
          id,
          `${diagnostic.code === "alpha_dropped" ? "Alpha dropped" : "Mask polarity"}: ${port}`,
        ),
      );
    }
    // A node that cannot run here says so on its tab, with no count.
    if (
      errorLines.some(
        (line) =>
          line.diagnostic.code === "dinksterGraph.residentProcessBoundary" ||
          line.diagnostic.code === "dinksterGraph.nodeUnavailable",
      )
    ) {
      list.push(UNAVAILABLE_BADGE);
    } else if (errorLines.length > 0) {
      list.push(problemBadge(PROBLEM_ERROR_BADGE, errorLines.length));
    }
    if (warningLines.length > 0)
      list.push(problemBadge(PROBLEM_WARNING_BADGE, warningLines.length));
    if (n.isSubgraph) {
      const defId = subgraphDefIdOf(n.node.type);
      const occurrences =
        defId === undefined || subgraphOccurrences === undefined
          ? 1
          : (subgraphOccurrences.get(defId) ?? 0);
      list.push(subgraphBadge(occurrences));
    } else if (args.reviewReplacements === true) {
      if (args.replacementNodes?.has(n.id)) list.push(CONVERSION_REVIEW_BADGE);
      else if (s !== undefined && isDeprecated(s)) list.push(DEPRECATED_BADGE);
    }
    const iterationLabel = regionIterationLabels[n.id];
    if (iterationLabel !== undefined && exec !== undefined) {
      const runtimeId = regionRuntimeIdForNode(n, {
        regions: exec.regions,
        instancePath,
        toSource: exec.artifact?.provenance.toSource,
      });
      const region =
        runtimeId === undefined ? undefined : exec.regions[runtimeId];
      const index =
        region === undefined
          ? undefined
          : selectedRegionIteration(
              region,
              args.iterationSelections?.[runtimeId!],
            );
      const terminal = exec.status !== "queued" && exec.status !== "running";
      const exact = runtimeId !== undefined && regionExact(runtimeId);
      const iteration =
        !terminal ||
        runtimeId === undefined ||
        index === undefined ||
        region === undefined
          ? undefined
          : {
              runtimeId,
              index,
              count:
                region.iterations ??
                Math.max(index + 1, region.finishedIterations ?? 0),
            };
      list.push(
        regionIterationBadge(
          iterationLabel,
          iteration,
          region?.iterationStates?.[index!] === "failed",
          exact,
          region?.kind !== "repeat" || n.frame !== undefined,
        ),
      );
      if (
        region?.stoppedAtLimit === true &&
        region.finishedIterations !== undefined
      )
        list.push(regionLimitBadge(region.finishedIterations));
    }
    if (list.length > 0) badges[n.id] = list;
  }

  // In-node previews: decoded imagery or explicit loading/failure state;
  // resolve kicks decodes for
  // misses (the host's preview tick re-derives when one lands).
  const previews: Record<string, NodePreview> = {};
  const pendingCompanionPreviews = new Set<string>();
  const previewSources: Record<string, PreviewSource> = {};
  const executedImages: Record<string, ExecutedImagePreview> = {};
  const selectedInputPreviews: Record<string, SelectedInputPreview> = {};
  const outputTexts: Record<string, NodeOutputText> = {};
  // Activity history can name unselected rounds; preview records are already filtered.
  const previewRecordIds =
    exec === undefined
      ? []
      : new Set([
          ...Object.keys(exec.nodes),
          ...Object.keys(exec.outputs),
          ...Object.keys(exec.previews),
          ...exec.artifacts.map((artifact) => artifact.nodeId),
        ]);
  const previewOccurrences = new Map<string, NonNullable<typeof occ>>();
  const previewRuntimeIds = (
    node: Scene["nodes"][number],
    own: boolean,
    id = node.source?.nodeId ?? node.id,
  ): readonly string[] => {
    const path = node.source?.instancePath ?? instancePath;
    if (path === undefined || exec === undefined) return [];
    const key = JSON.stringify(path);
    let view = previewOccurrences.get(key);
    if (view === undefined) {
      view = occurrencesForView({
        instancePath: path,
        runtimeIds: previewRecordIds,
        toSource: executionToSource,
      });
      previewOccurrences.set(key, view);
    }
    const ids = own ? (view.own.get(id) ?? []) : runtimeIdsFor(view, id);
    if (
      args.iterationSelections !== undefined &&
      exec.status !== "queued" &&
      exec.status !== "running"
    )
      return ids;
    const rounds = ids.map((runtimeId) => {
      const path = parseDinksterRuntimePath(runtimeId);
      const roundIndex =
        path?.reduce(
          (last, segment, index) =>
            segment.iteration === undefined ? last : index,
          -1,
        ) ?? -1;
      const roundPath =
        roundIndex < 0
          ? undefined
          : runtimeId
              .split("/")
              .slice(0, roundIndex + 1)
              .join("/");
      return { runtimeId, path, roundIndex, roundPath };
    });
    if (
      !rounds.some((round) =>
        round.path?.some((segment) => segment.iteration !== undefined),
      )
    )
      return ids;
    const finished = rounds.filter(
      ({ runtimeId, path, roundIndex, roundPath }) => {
        if (
          exec.nodes[runtimeId]?.state !== "done" &&
          exec.nodes[runtimeId]?.state !== "cached"
        )
          return false;
        if (roundPath === undefined) return true;
        const region = roundPath.replace(/\[\d+\]$/, "");
        const state =
          exec.regions?.[region]?.iterationStates?.[
            path![roundIndex]!.iteration!
          ];
        return state === undefined || state === "completed";
      },
    );
    finished.sort((a, b) => {
      const aFinished =
        a.roundPath === undefined
          ? undefined
          : exec.roundFinishedAt?.[a.roundPath];
      const bFinished =
        b.roundPath === undefined
          ? undefined
          : exec.roundFinishedAt?.[b.roundPath];
      if (
        aFinished !== undefined &&
        bFinished !== undefined &&
        aFinished !== bFinished
      )
        return bFinished - aFinished;
      const aRounds =
        a.path?.flatMap((segment) =>
          segment.iteration === undefined ? [] : [segment.iteration],
        ) ?? [];
      const bRounds =
        b.path?.flatMap((segment) =>
          segment.iteration === undefined ? [] : [segment.iteration],
        ) ?? [];
      for (let i = 0; i < Math.max(aRounds.length, bRounds.length); i++) {
        const difference = (bRounds[i] ?? -1) - (aRounds[i] ?? -1);
        if (difference !== 0) return difference;
      }
      return 0;
    });
    return finished[0] === undefined ? [] : [finished[0].runtimeId];
  };
  const exactPreviewProducer = (runtimeId: string): boolean => {
    if (args.exactProducer?.(runtimeId) === true) return true;
    const source = executionToSource[runtimeId.replace(/\[\d+\]/g, "")];
    return source !== undefined && args.exactProducer?.(source) === true;
  };
  const noMedia: {
    outputs: ReadonlyMap<string, MediaBeforeRun>;
    input?: MediaBeforeRun;
  } = { outputs: new Map() };
  noteWork("wiringIndexes");
  const wiredInputs = new Set(
    (scene.links ?? []).flatMap((link) =>
      link.to.kind === "port" ? [`${link.to.node}\u0000${link.to.port}`] : [],
    ),
  );
  for (const n of scene.nodes) {
    const iteration =
      exec === undefined ||
      args.iterationSelections === undefined ||
      exec.status === "queued" ||
      exec.status === "running"
        ? undefined
        : iterationForView(
            exec,
            n.source?.instancePath ?? instancePath ?? [],
            args.iterationSelections,
          );
    const runtimeIds = previewRuntimeIds(n, false);
    if (
      iteration !== undefined &&
      n.previewCapable === true &&
      !runtimeIds.some(
        (id) =>
          exec?.nodes[id]?.state === "done" ||
          exec?.nodes[id]?.state === "cached",
      )
    ) {
      const state = iteration.region.iterationStates?.[iteration.index];
      if (
        state === "cancelled" ||
        (runtimeIds.length === 0 &&
          state !== "completed" &&
          iteration.index >= (iteration.region.finishedIterations ?? 0))
      ) {
        previews[n.id] = {
          status: "unavailable",
          reservePanel: true,
          statusCaption: t(
            state === "cancelled"
              ? "repeatHistory.cancelledCaption"
              : "repeatHistory.notRunCaption",
          ),
          statusMessage:
            state === "cancelled"
              ? cancelledIterationMessage(iteration.region)
              : t("repeatHistory.notRun"),
        };
        continue;
      }
    }
    if (blockedByNode.has(n.id) && n.previewCapable === true) {
      previews[n.id] = { status: "unavailable", statusMessage: "blocked" };
      continue;
    }
    const previewRuntimeIdsOf = (nodeId: string): readonly string[] =>
      previewRuntimeIds(
        n,
        true,
        nodeId === n.id ? (n.source?.nodeId ?? n.id) : nodeId,
      );
    const previewProducerValue = (outputId: string): Json | undefined => {
      if (draftAffected.has(n.id)) return undefined;
      const display = recordedProducerDisplay(
        {
          ...recordedProducerArgs,
          runtimeIdsOf: previewRuntimeIdsOf,
          exactProducer: exactPreviewProducer,
        },
        n.id,
        outputId,
        true,
      );
      return display?.stale === true ? undefined : display?.value;
    };
    const schema = n.isSubgraph ? undefined : args.resolveSchema?.(n.node.type);
    const anyKindInput =
      schema === undefined || anyKindPreviewOutput(schema) === undefined
        ? undefined
        : anyKindPreviewInput(schema);
    const editor = n.elaborated?.items.find(
      (item): item is ElaboratedEditor =>
        item.kind === "editor" &&
        item.inactiveOption !== true &&
        mediaPassThroughOf(item.widget.widgetType) !== undefined,
    );
    const previewInput =
      editor === undefined
        ? anyKindInput
        : editor.parts.reads[
            mediaPassThroughOf(editor.widget.widgetType)!.source
          ];
    const wired =
      previewInput !== undefined &&
      wiredInputs.has(`${n.id}\u0000${previewInput}`);
    const media = viewedSnapshot.media?.get(n.id) ?? noMedia;
    const sources = derived.sources.get(n.id);
    // The file row and its picture use the same resolved source. An unknown
    // wire must not revive the dormant file kept for when it is disconnected.
    const previewValues =
      sources === undefined
        ? n.node.values
        : {
            ...n.node.values,
            ...Object.fromEntries(
              [...sources].map(([id, source]) => {
                const display = derived.companions[n.id]?.[id];
                return [
                  id,
                  source.kind === "literal"
                    ? (parseTypedLiteralWire(source.value)?.value ??
                      source.value)
                    : display?.stale === true
                      ? null
                      : (display?.value ?? null),
                ];
              }),
            ),
          };
    const representedAsset =
      schema !== undefined && !args.frozen && mirrorsOn
        ? (representedPreviewAssetForNode(
            n,
            schema,
            args.previewRendererFor,
            args.def,
            args.resolveSchema,
            media.outputs,
            previewValues,
          ) ??
          (anyKindInput === undefined ||
          n.isSubgraph ||
          args.def === undefined ||
          args.resolveSchema === undefined
            ? undefined
            : chosenUpstreamAsset(
                args.def,
                n.id,
                anyKindInput,
                args.resolveSchema,
                args.previewRendererFor,
                undefined,
                media,
              )))
        : undefined;
    const surface = deriveNodePreviewSurface({
      nodeId: n.id,
      isSubgraph: n.isSubgraph,
      schema,
      ...(n.elaborated === undefined ? {} : { elaborated: n.elaborated }),
      exec,
      runtimeIds,
      runtimeIdsOf: previewRuntimeIdsOf,
      running: states[n.id]?.state === "running",
      frozen: args.frozen,
      exactProducer: exactPreviewProducer,
      ...(args.retainedRuntimeIds === undefined
        ? {}
        : { retainedRuntimeIds: args.retainedRuntimeIds }),
      companionSources: derived.sources,
      values: args.values,
      // An edit anywhere makes the answer pending. Until the new one arrives every node keeps
      // what it showed under the last answer; nodes show nothing only before the first answer.
      selectedAsset:
        mirrorsOn &&
        viewedSnapshot.pending &&
        viewedSnapshot.media === undefined
          ? undefined
          : (representedAsset ??
            selectedPreviewAssetForNode(
              n,
              args.previewRendererFor,
              previewValues,
            )),
      loader: args.loader,
      ...(args.typeDisplayNames === undefined
        ? {}
        : { typeDisplayNames: args.typeDisplayNames }),
      outputKey: `${args.outputPreviewKeyPrefix ?? ""}\u0000${exec?.key ?? "none"}\u0000${gid}\u0000${JSON.stringify(instancePath ?? [])}\u0000${n.id}`,
      ...(args.outputPreviewIndex === undefined
        ? {}
        : { outputIndex: args.outputPreviewIndex }),
    });
    if (
      mirrorsOn &&
      viewedSnapshot.pending &&
      !args.frozen &&
      n.previewCapable &&
      surface.preview === undefined &&
      (previewInput === undefined || wired)
    ) {
      previews[n.id] = { status: "loading" };
      pendingCompanionPreviews.add(n.id);
      continue;
    }
    if (
      anyKindInput !== undefined &&
      (surface.preview === undefined ||
        (surface.preview.state === "cached" &&
          !args.frozen &&
          exec?.status !== "queued" &&
          exec?.status !== "running"))
    ) {
      // Before a value arrives the node says what is missing, or shows what
      // is already known from the workflow itself.
      const regions =
        args.def === undefined ||
        args.resolveSchema === undefined ||
        !mirrorsOn ||
        args.frozen
          ? undefined
          : drawnUpstreamRegions(
              args.def,
              n.id,
              anyKindInput,
              args.resolveSchema,
              args.previewRendererFor,
            );
      const known =
        regions !== undefined
          ? heldRegionsPreview(
              regions,
              regionsBackground(
                args.def!,
                n.id,
                args.resolveSchema!,
                args.previewRendererFor,
                args.loader,
              ),
            )
          : estimatedValuePreview(
              estimates?.get(n.id)?.outputs[anyKindPreviewOutput(schema!)!],
            );
      if (known !== undefined || surface.preview === undefined) {
        previews[n.id] = known ?? waitingValuePreview(wired);
        continue;
      }
    }
    // A refused output's caption row says why the preview is unavailable.
    if (surface.preview !== undefined) {
      previews[n.id] =
        surface.refusal === undefined ||
        surface.preview.statusMessage !== undefined
          ? surface.preview
          : {
              ...surface.preview,
              statusMessage: surface.refusal,
              ...(surface.refusal === t("repeatHistory.notKept")
                ? {
                    reservePanel: true,
                    statusCaption: t("repeatHistory.notKeptCaption"),
                  }
                : {}),
            };
    }
    if (surface.source !== undefined) previewSources[n.id] = surface.source;
    if (surface.executedOutput !== undefined)
      executedImages[n.id] = surface.executedOutput;
    if (surface.selectedInput !== undefined)
      selectedInputPreviews[n.id] = surface.selectedInput;
    if (surface.text !== undefined) outputTexts[n.id] = surface.text;
    const estimate = estimates?.get(n.id) ?? frameEstimates.get(n.id);
    const textOutputs =
      schema === undefined
        ? []
        : outputsOf(schema).filter(
            (output) =>
              output.preview === true &&
              output.type.kind === "concrete" &&
              output.type.name === "STRING",
          );
    if (textOutputs.length > 0) {
      const text =
        textOutputs.length === 1
          ? estimate?.outputs[textOutputs[0]!.id]
          : undefined;
      if (surface.text === undefined && typeof text === "string")
        outputTexts[n.id] = { text };
      continue;
    }
    if (
      schema?.mirror?.kind === "expression" &&
      isMathExpressionGrammar(schema.mirror.grammarVersion)
    ) {
      const output = outputsOf(schema).find(
        (item) => item.type.kind === "concrete" && item.type.name === "FLOAT",
      );
      const recorded =
        output === undefined ? undefined : previewProducerValue(output.id);
      const value =
        recorded ??
        (output === undefined ? undefined : estimate?.outputs[output.id]);
      outputTexts[n.id] =
        value === undefined
          ? { text: "", unknown: true }
          : { text: companionText(value) };
      continue;
    }
    if (schema !== undefined && supportsFormulaMirror(schema)) {
      const nodeInterface =
        n.elaborated ??
        (args.def === undefined
          ? undefined
          : elaborateInterface(
              schema,
              n.node,
              buildGraphConnectivity(args.def)(asNodeId(n.id)),
              { promoteGhosts: false, nodeId: asNodeId(n.id) },
            ));
      const outputs =
        nodeInterface === undefined
          ? []
          : elabOutputsOf(nodeInterface).filter(
              (output) =>
                output.spec.mirror !== undefined &&
                output.kept === undefined &&
                output.wireable !== false,
            );
      const ownIds = previewRuntimeIdsOf(n.id);
      let staleSummary = false;
      let hasSummary = false;
      const lines = outputs.flatMap((output) => {
        const recorded = previewProducerValue(output.address.port);
        const value =
          recorded !== undefined
            ? recorded
            : estimate?.outputs[output.address.port];
        if (value !== undefined) {
          const text = typeof value === "string" ? value : companionText(value);
          return [
            outputs.length === 1
              ? text
              : `${output.spec.displayName ?? output.spec.id}: ${text}`,
          ];
        }
        if (!draftAffected.has(n.id)) {
          const summary = recordedNonInlineSummary(
            exec,
            ownIds,
            output.address.port,
            args.frozen,
            exactPreviewProducer,
          );
          if (summary !== undefined) {
            hasSummary = true;
            if (summary.stale === true) staleSummary = true;
            return [
              outputs.length === 1
                ? summary.text
                : `${output.spec.displayName ?? output.spec.id}: ${summary.text}`,
            ];
          }
        }
        return [];
      });
      if (lines.length > 0)
        outputTexts[n.id] = {
          text: lines.join("\n"),
          ...(hasSummary ? { summary: true as const } : {}),
          ...(staleSummary ? { stale: true as const } : {}),
        };
      else if (mirrorsOn) outputTexts[n.id] = { text: "", unknown: true };
      continue;
    }
    const hasCurrentOutput =
      schema?.mirror?.kind === "expression" &&
      outputsOf(schema).some(
        (output) => previewProducerValue(output.id) !== undefined,
      );
    const replacesText =
      !args.frozen &&
      mirrorsOn &&
      schema?.mirror?.kind === "expression" &&
      draftAffected.has(n.id);
    if (replacesText) delete outputTexts[n.id];
    if (
      surface.preview === undefined &&
      (surface.text === undefined || replacesText) &&
      estimate !== undefined &&
      !hasCurrentOutput
    ) {
      if (estimate.error !== undefined) {
        outputTexts[n.id] = {
          text: `Preview error\n${estimate.error}`,
          error: true,
        };
      }
    }
  }

  // Image estimates: GPU-computed previews for nodes whose schema declares a
  // supported glsl mirror, fed by the SINGLE upstream node's attributed
  // decoded preview (display only, fail-soft). Mirrored nodes run in
  // topological order, so an attributed estimate can feed the downstream
  // suffix in the same pass. Same gating as expression estimates. An
  // estimate applies only where no current-proof preview exists (absent or
  // retained-'cached' panels).
  if (
    args.imageEstimator !== undefined &&
    mirrorsOn &&
    !args.frozen &&
    args.def !== undefined &&
    args.resolveSchema !== undefined
  ) {
    const bindings = deriveGlslMirrorBindings(args.def, args.resolveSchema);
    const sceneNodes = new Map(scene.nodes.map((node) => [node.id, node]));
    for (const nodeId of orderedMirrorNodeIds(bindings)) {
      const n = sceneNodes.get(nodeId);
      if (n === undefined) continue;
      if (n.isSubgraph) continue;
      const existing = previews[n.id];
      if (
        existing !== undefined &&
        existing.state !== "cached" &&
        !pendingCompanionPreviews.has(n.id)
      )
        continue;
      const binding = bindings.get(n.id);
      if (binding === undefined || binding.images.length !== 1) continue;
      const driverNode = binding.images[0]!.driver.node;
      const upstream = previews[driverNode];
      const upstreamSource = previewSources[driverNode];
      if (
        upstream === undefined ||
        upstreamSource === undefined ||
        (upstream.kind !== undefined && upstream.kind !== "image") ||
        upstream.image === undefined ||
        upstream.animation !== undefined ||
        upstream.status !== undefined
      )
        continue;
      // The binding names the exact producer output, but the producer's
      // panel shows node-wide imagery. Only a source attributed to exactly
      // the driven output may feed the estimate; unattributed imagery
      // (selected input assets, artifacts, live frames)
      // carries no output-level provenance, so it fails closed. Output
      // cardinality is no proof: a one-output node's panel can show its
      // selected input asset, which is not the produced output.
      if (upstreamSource.outputId !== binding.images[0]!.driver.output)
        continue;
      if (
        upstreamSource.runtimeId !== undefined &&
        args.exactProducer?.(upstreamSource.runtimeId) !== true
      )
        continue;
      const width = upstream.width ?? 0;
      const height = upstream.height ?? 0;
      if (
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width <= 0 ||
        height <= 0
      )
        continue;
      // Fail-soft boundary: a broken estimator loses one node's estimate,
      // never the whole overlay derivation.
      let estimate: MirrorImageEstimate | undefined;
      const request: MirrorImageEstimateRequest = {
        nodeId: n.id,
        nodeType: n.node.type,
        binding,
        image: upstream.image,
        imageKey: upstreamSource.key,
        width,
        height,
      };
      try {
        estimate = args.imageEstimator.estimate(request);
      } catch {
        continue;
      }
      if (estimate === undefined) continue;
      const preview: NodePreview = {
        kind: "image",
        image: estimate.image,
        width: estimate.width,
        height: estimate.height,
        state: "estimate",
      };
      previews[n.id] = preview;
      const schema = args.resolveSchema(n.node.type);
      const outputId =
        schema === undefined ? undefined : mirroredImageOutputId(schema);
      if (outputId !== undefined) {
        previewSources[n.id] = {
          key: `mirror:${mirrorImageEstimateIdentity(request)}`,
          mediaKind: "image",
          outputId,
          load: () => Promise.resolve(preview),
        };
      }
    }
  }

  const enteredId = args.enteredRegionRuntimeId;
  const enteredRegion =
    enteredId === undefined ? undefined : exec?.regions[enteredId];
  const enteredIndex =
    enteredRegion === undefined
      ? undefined
      : selectedRegionIteration(
          enteredRegion,
          args.iterationSelections?.[enteredId!],
        );
  if (
    enteredId !== undefined &&
    enteredRegion !== undefined &&
    enteredIndex !== undefined
  ) {
    const count =
      enteredRegion.iterations ??
      enteredRegion.finishedIterations ??
      enteredIndex + 1;
    const exact = regionExact(enteredId);
    const iteration =
      exec?.status === "queued" || exec?.status === "running"
        ? undefined
        : { runtimeId: enteredId, index: enteredIndex, count };
    badges["@boundary:inputs"] = [
      regionIterationBadge(
        `iteration ${enteredIndex + 1} of ${count}`,
        iteration,
        enteredRegion.iterationStates?.[enteredIndex] === "failed",
        exact,
      ),
      ...(enteredRegion.stoppedAtLimit === true &&
      enteredRegion.finishedIterations !== undefined
        ? [regionLimitBadge(enteredRegion.finishedIterations)]
        : []),
    ];
  }

  return {
    states: shownStates,
    companions: derived.companions,
    companionSources: derived.sources,
    regionMetadataFor,
    ownRuntimeIds,
    badges,
    runLogsByNode,
    runErrorsByNode,
    blockedByNode,
    expandedByNode,
    nodeProblems,
    rowProblems,
    lastRunNodes,
    previews,
    previewSources,
    executedImages,
    selectedInputPreviews,
    outputTexts,
  };
}
