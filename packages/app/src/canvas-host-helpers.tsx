import { Show, For } from "solid-js"
import { buildScene, sceneNodeTarget, scopedSceneId, defaultTokens, type InteractionController, commandForScene, type Hit, type GhostLink, type LinkDoubleClickContext, type LinkDropContext, type CompanionDisplay, type CompanionMap, type StoredValueRow, type Scene, type SceneNetStub, type SceneNode, type ToolboxButtonRect, type TextMeasurer, type WidgetMeasure } from "@dinkster/canvas"
import { colorFieldHasOpacity, colorKind, resolveColorText } from "@dinkster/widgets"
import { defaultValuesOf, hasKnownLinkDropAnchorType, admittedInputType, catalogTypesCompatible, cardinalityOf, normalizedComboOptions, typesCompatible, initialDynamicStateOf, documentResolver, elaborateInterface, valueKeyOf, elabOutputsOf, elabInputsOf, flattenShellRefusalDiagnostic, type scopeClosure, asNodeId, subgraphDefIdOf, diag, occurrenceDynamicView, occurrencesForView, autoConnectTarget, canonicalTypeIdOf, messageName, isPortEndpoint, type CommandInvocation, type CommandOutcome, type Diagnostic, type EditorSizing, type GraphDef, type Json, type JsonObject, type MenuTarget, type NodeSchema, type ResolvedGeometryItem, type WidgetSpec, type WidgetView, type WorkflowDocument, type TypeExpr, type TypeAcceptance } from "@dinkster/core"
import type { AppState, Tab } from "./app-state.js"
import type { SelectedInputPreview } from "./scene-overlays.js"
import type { PaletteAnchor } from "./NodePalette.js"
import { unresolvedAssetBasename } from "./WidgetEditor.js"
import { extractInvocation, flattenInvocation, type LifecycleSelectionSnapshot } from "./subgraph-lifecycle.js"
import { boundaryItems, widgetValueOf } from "@dinkster/core"
import { appDiagnostic, useAppMessage } from "./locale.js"

export type WidgetLayoutRow = Extract<Hit, { kind: "widget" }>["row"];

const outputPreviewDocumentTokens = new WeakMap<object, number>();
const companionGraphTokens = new WeakMap<object, number>();
let nextCompanionGraphToken = 0;
/** A number that stands for one graph object, and for no other. */
export function companionGraphToken(graph: object): number {
  let token = companionGraphTokens.get(graph);
  if (token === undefined)
    companionGraphTokens.set(graph, (token = ++nextCompanionGraphToken));
  return token;
}
const automaticValuesIn = (scene: Scene) => {
  const values = new Map(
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
  );
  return {
    values,
    text: JSON.stringify([...values].map(([id, fields]) => [id, [...fields]])),
  };
};
const automaticValuesByNodes = new WeakMap<
  Scene["nodes"],
  ReturnType<typeof automaticValuesIn>
>();
/** The automatic value of every field a picture shows one for, with the same written out, worked out once per picture. */
export function automaticValuesOf(scene: Scene): ReturnType<typeof automaticValuesIn> {
  let made = automaticValuesByNodes.get(scene.nodes);
  if (made === undefined)
    automaticValuesByNodes.set(scene.nodes, (made = automaticValuesIn(scene)));
  return made;
}
let nextOutputPreviewDocumentToken = 1;

export function outputPreviewDocumentToken(document: object): number {
  const existing = outputPreviewDocumentTokens.get(document);
  if (existing !== undefined) return existing;
  const token = nextOutputPreviewDocumentToken++;
  outputPreviewDocumentTokens.set(document, token);
  return token;
}

export function widgetEditorSizing(
  view: WidgetView,
  spec: WidgetSpec,
): EditorSizing | undefined {
  try {
    const sizing = view.editorSizing?.(spec);
    if (sizing === undefined) return undefined;
    const validSize = (size: {
      readonly width: number;
      readonly height: number;
    }): boolean =>
      Number.isFinite(size.width) &&
      size.width > 0 &&
      Number.isFinite(size.height) &&
      size.height > 0;
    if (
      !validSize(sizing.preferred) ||
      (sizing.min !== undefined && !validSize(sizing.min)) ||
      (sizing.max !== undefined && !validSize(sizing.max)) ||
      (sizing.min !== undefined &&
        sizing.max !== undefined &&
        (sizing.min.width > sizing.max.width ||
          sizing.min.height > sizing.max.height))
    )
      return undefined;
    return {
      preferred: { ...sizing.preferred },
      ...(sizing.min === undefined ? {} : { min: { ...sizing.min } }),
      ...(sizing.max === undefined ? {} : { max: { ...sizing.max } }),
      ...(sizing.resizable === true ? { resizable: true } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Project compiler occurrence cones onto the graph occurrence being viewed. */
export function inactiveSceneNodesFor(
  inactiveExclusive: ReadonlyMap<string, ReadonlySet<string>>,
  instancePath: readonly string[],
): ReadonlySet<string> {
  const runtimeIds = new Set<string>();
  for (const cone of inactiveExclusive.values()) {
    for (const runtimeId of cone) runtimeIds.add(runtimeId);
  }
  const occurrences = occurrencesForView({ instancePath, runtimeIds });
  return new Set([...occurrences.own.keys(), ...occurrences.inner.keys()]);
}

/**
 * The color a COLOR field without opacity uses, when its wire brings a color
 * with opacity: the field keeps the color and drops the opacity.
 */
export function usedWiredColor(
  row: Extract<Hit, { kind: "widget" }>["row"],
  arriving: Json | undefined,
): { readonly arriving: string; readonly used: string } | undefined {
  if (
    row.spec.widgetType !== colorKind.type ||
    colorFieldHasOpacity(row.spec.options) ||
    typeof arriving !== "string"
  )
    return undefined;
  const result = resolveColorText(arriving, false);
  return result.kind === "color" && result.droppedOpacity
    ? { arriving, used: result.code }
    : undefined;
}

/** Wired values as the rows use them: a wired color row paints the color it uses. */
export function companionsAsUsed(
  scene: Scene,
  companions: CompanionMap,
): CompanionMap {
  let used: Record<string, Record<string, CompanionDisplay>> | undefined;
  for (const node of scene.nodes) {
    const values = companions[node.id];
    if (values === undefined) continue;
    for (const row of node.layout.rows) {
      if (row.kind !== "widget") continue;
      const companion = values[row.valueKey];
      const color = usedWiredColor(row, companion?.value);
      if (companion === undefined || color === undefined) continue;
      used ??= { ...companions };
      used[node.id] = {
        ...used[node.id],
        [row.valueKey]: { ...companion, value: color.used },
      };
    }
  }
  return used ?? companions;
}

export interface CanvasPreviewA11yTarget {
  readonly id: string;
  readonly label: string;
}

export function selectedInputPreviewA11yTargets(
  scene: Scene,
  previews: Readonly<Record<string, SelectedInputPreview>>,
): readonly CanvasPreviewA11yTarget[] {
  return scene.nodes.flatMap((node) => {
    const selected = previews[node.id];
    if (selected === undefined) return [];
    const preview = selected.preview;
    const state =
      preview.status === "unavailable" || preview.status === "failed"
        ? "unavailable"
        : preview.status === "loading"
          ? "loading"
          : Number.isFinite(preview.width) && Number.isFinite(preview.height)
            ? `${preview.width} by ${preview.height} pixels`
            : "unavailable";
    const count =
      selected.count > 1 ? `, ${selected.count} selected images` : "";
    return [
      {
        id: node.id,
        label: `${node.layout.title}, selected input ${selected.name}${count}: ${state}`,
      },
    ];
  });
}

export function CanvasPreviewA11y(props: {
  readonly targets: readonly CanvasPreviewA11yTarget[];
}) {
  const message = useAppMessage();
  return (
    <Show when={props.targets.length > 0}>
      <div
        class="canvas-widget-a11y"
        role="group"
        aria-label={message("canvas.selectedInputPreviews")}
      >
        <For each={props.targets}>
          {(item) => (
            <div
              role="img"
              data-testid="canvas-preview-a11y"
              aria-label={item.label}
            >
              {item.label}
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

/** Derive the installed lazy-cone overlay, including every clearing state. */
export function lazyInactiveSceneNodes(args: {
  readonly frozen: boolean;
  readonly closure: ReturnType<typeof scopeClosure>;
  readonly instancePath: readonly string[] | undefined;
}): ReadonlySet<string> | undefined {
  if (args.frozen || !args.closure || !args.instancePath) return undefined;
  return inactiveSceneNodesFor(
    args.closure.inactiveExclusive,
    args.instancePath,
  );
}

export const clipboardScopes = new Map<
  string,
  {
    readonly tab: Tab;
    readonly graphId: string;
    readonly instancePath: readonly string[] | undefined;
    readonly sources: ReadonlyMap<string, GraphDef["nodes"][string]>;
    readonly endpointTypes: ReadonlyMap<string, string>;
  }
>();
export const clipboardEndpointKey = (
  kind: "input" | "output" | "tap",
  node: string,
  port: string,
): string => JSON.stringify([kind, node, port]);

export const clipboardSceneEndpointTypes = (
  source: Scene,
): ReadonlyMap<string, string> => {
  const result = new Map<string, string>();
  for (const node of source.nodes) {
    // Pins are the single harvest source: every ports row emits a matching
    // pin, and widget-backed inputs and collapsed-section ports exist ONLY
    // as pins. Pins also carry the solver-substituted type on both the copy
    // and paste side, so a section collapse between copy and paste cannot
    // flip the type representation and falsely reject a stub.
    for (const pin of node.layout.pins) {
      if (pin.widgetTap === true) {
        if (node.missingSchema !== true && node.schemaPending !== true)
          result.set(
            clipboardEndpointKey("tap", node.id, pin.address.port),
            JSON.stringify(pin.type),
          );
        continue;
      }
      result.set(
        clipboardEndpointKey(
          pin.direction === "in" ? "input" : "output",
          node.id,
          pin.address.port,
        ),
        JSON.stringify(pin.type),
      );
    }
  }
  return result;
};

export function armedPlacementStatus(displayName: string): string {
  return `Placing ${displayName} - click the canvas to place, Esc to cancel`;
}

/**
 * World position for a client-space pointer that lies inside the canvas
 * rect; undefined outside it. Arming a placement seeds its ghost from the
 * last window-level pointer position through this, so the node appears
 * under the cursor immediately even when an overlay (Search Dinkster, the
 * palette) was the pointer's hit target and the canvas never heard a
 * pointermove there.
 */
export function seededPointerWorld(
  client: { readonly x: number; readonly y: number } | undefined,
  rect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
  toWorld: (x: number, y: number) => { x: number; y: number },
): { x: number; y: number } | undefined {
  if (client === undefined) return undefined;
  if (
    client.x < rect.left ||
    client.x > rect.right ||
    client.y < rect.top ||
    client.y > rect.bottom
  )
    return undefined;
  return toWorld(client.x - rect.left, client.y - rect.top);
}

export interface PlacementGeometry {
  readonly width: number;
  readonly height: number;
  readonly headerHeight: number;
}

export function titleCenteredPlacement(
  pointer: { readonly x: number; readonly y: number },
  geometry: PlacementGeometry,
): { readonly x: number; readonly y: number } {
  return {
    x: pointer.x - geometry.width / 2,
    y: pointer.y - geometry.headerHeight / 2,
  };
}

export function armedPlacementGhost(
  displayName: string,
  pointer: { readonly x: number; readonly y: number },
  geometry: PlacementGeometry,
) {
  return {
    ...titleCenteredPlacement(pointer, geometry),
    width: geometry.width,
    height: geometry.height,
    title: displayName,
  };
}

export function palettePickCommitsImmediately(
  type: string,
  placement: PaletteAnchor,
): boolean {
  return type === "__dinkster.reroute" || placement.splice !== undefined;
}

/**
 * The problems of one field's stored value, checked through the same widget
 * kind the editors use, so a document that arrives with an out-of-range INT,
 * an unknown COMBO option or an invalid save target is reported without
 * anyone opening an editor. Only a stored value is checked: a schema default
 * is the schema author's contract, not the document's.
 */
export function storedValueProblems(
  registry: ReturnType<AppState["widgetRegistryForTab"]>,
  graphId: string,
  row: StoredValueRow & {
    readonly nodeTitle?: string;
    readonly label?: string;
  },
  value: Json | undefined,
): Diagnostic[] {
  const refs = [
    {
      graphId,
      nodeId: row.nodeId,
      portId: row.inputId,
      valueKey: row.valueKey,
      direction: "input" as const,
    },
  ];
  const describe = (diagnostic: Diagnostic): Diagnostic => {
    const nodeMessage =
      row.label === undefined
        ? diagnostic.message
        : `${row.label}: ${diagnostic.message}`;
    return {
      ...diagnostic,
      refs,
      message:
        row.nodeTitle === undefined
          ? nodeMessage
          : `${row.nodeTitle}: ${nodeMessage}`,
      data: {
        ...diagnostic.data,
        nodeMessage,
        ...(row.label === undefined
          ? {}
          : {
              nodeMessageParts: [
                messageName("input", row.label),
                ` ${diagnostic.message}`,
              ],
            }),
      },
    };
  };
  const kind = registry.kind(row.spec.widgetType);
  // unavailableFieldProblems names a field of a kind this version cannot draw.
  if (!kind) return [];
  // JSON cannot store undefined, so undefined means "not stored". An
  // explicit null IS stored (ASSET and MOUNT use it as "no value") and must
  // reach the validator.
  if (value === undefined) return [];
  if (row.derivedValue !== undefined) value = row.derivedValue;
  if (
    widgetValueOf(row.spec) === "file" &&
    row.spec.selection !== true &&
    row.spec.place !== true &&
    typeof value === "string"
  ) {
    // Model names are valid bindings; the backend presence read owns their availability.
    if (row.spec.kind?.startsWith("model/")) return [];
    return [
      describe(
        unresolvedAssetImportDiagnostic({
          graphId,
          nodeId: row.nodeId,
          inputId: row.inputId,
          valueKey: row.valueKey,
          requested: value,
          ...(row.spec.kind !== undefined
            ? { expectedKind: row.spec.kind }
            : {}),
        }),
      ),
    ];
  }
  if (!kind.valueSchema.validate(value, row.spec)) {
    return [
      describe(
        appDiagnostic(
          "warning",
          "schema",
          `widget.${row.spec.widgetType}.badValue`,
          "diagnostic.savedValueDoesNotFit",
        ),
      ),
    ];
  }
  return kind.validate(value, row.spec).map(describe);
}

/**
 * One line per field whose kind this version cannot draw. The node leaves the
 * field out and keeps its stored value, so the line is the node's and names the
 * field in its chip, as the node names it.
 */
export function unavailableFieldProblems(
  registry: ReturnType<AppState["widgetRegistryForTab"]>,
  graphId: string,
  node: Pick<SceneNode, "id" | "elaborated"> & {
    readonly layout: { readonly title: string };
  },
): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const item of node.elaborated?.items ?? []) {
    const field =
      item.kind === "editor"
        ? {
            widget: item.widget,
            name: item.id
              .slice(item.id.lastIndexOf(".") + 1)
              .replaceAll("_", " "),
            type: undefined,
            pinless: true,
          }
        : item.kind === "input" &&
            item.spec.widget !== undefined &&
            item.spec.hidden !== true &&
            item.spec.forceInput !== true
          ? {
              widget: item.spec.widget,
              name: item.spec.displayName ?? item.spec.id,
              type: canonicalTypeIdOf(item.spec.type),
              pinless: item.spec.socketless === true,
            }
          : undefined;
    if (
      field === undefined ||
      registry.kind(field.widget.widgetType) !== undefined
    )
      continue;
    const sentence = "Not available in this version of Dinkster.";
    out.push(
      diag(
        "warning",
        "schema",
        "widget.kindUnavailable",
        `${node.layout.title}: ${field.name}: ${sentence}`,
        {
          refs: [{ graphId, nodeId: node.id }],
          data: {
            nodeMessage: `${field.name}: ${sentence}`,
            nodeMessageParts: [
              field.pinless
                ? { kind: "input", text: field.name, pinless: true }
                : messageName("input", field.name, field.type),
              ` ${sentence}`,
            ],
          },
        },
      ),
    );
  }
  return out;
}

export function unresolvedAssetImportDiagnostic(args: {
  readonly graphId: string;
  readonly nodeId: string;
  readonly inputId: string;
  readonly valueKey: string;
  readonly requested: string;
  readonly expectedKind?: string;
}): Diagnostic {
  const basename = unresolvedAssetBasename(args.requested);
  return appDiagnostic(
    "warning",
    "schema",
    "widget.ASSET.unresolvedImport",
    "canvas.hover.widget.missingFile", { name: basename },
    {
      refs: [
        {
          graphId: args.graphId,
          nodeId: args.nodeId,
          portId: args.inputId,
          valueKey: args.valueKey,
          direction: "input",
        },
      ],
      data: {
        requested: args.requested,
        expectedKind: args.expectedKind ?? "unspecified",
      },
    },
  );
}

/** Keep native selection/drag behavior from stealing canvas pointer gestures. */
export function installCanvasGestureGuards(
  canvas: HTMLCanvasElement,
): () => void {
  const onPointerDown = (): void => {
    const active = canvas.ownerDocument.activeElement;
    // An input's selection is not represented consistently by getSelection(),
    // and clearing it while the user is editing would be worse than the stray
    // shell-selection bug. The dragstart guard below still protects the canvas.
    if (active?.tagName === "INPUT" || active?.tagName === "TEXTAREA") return;

    const selection = canvas.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0)
      return;
    for (let index = 0; index < selection.rangeCount; index += 1) {
      const ancestor = selection.getRangeAt(index).commonAncestorContainer;
      if (ancestor !== canvas && !canvas.contains(ancestor)) {
        selection.removeAllRanges();
        return;
      }
    }
  };
  const onDragStart = (event: DragEvent): void => event.preventDefault();

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("dragstart", onDragStart);
  return () => {
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("dragstart", onDragStart);
  };
}

export function linkSpliceInvocations(
  graphId: string,
  nodeId: string,
  schema: NodeSchema,
  splice: LinkDoubleClickContext,
): CommandInvocation[] {
  if (
    !hasKnownLinkDropAnchorType(splice.fromType) ||
    !hasKnownLinkDropAnchorType(splice.toType)
  )
    return [];
  const input = autoConnectTarget(schema, splice.fromType, "in");
  const output = autoConnectTarget(schema, splice.toType, "out");
  if (!input || !output) return [];
  const materialize = (
    target: NonNullable<typeof input>,
  ): CommandInvocation[] =>
    target.materialize
      ? [
          {
            command: "dynamic.materialize",
            params: {
              graphId,
              nodeId,
              frames: target.materialize.map((frame) => ({
                ...frame,
                members: [...frame.members],
              })),
            },
          },
        ]
      : [];
  const inputEnd = { node: nodeId, port: input.port };
  const outputEnd = { node: nodeId, port: output.port };
  return [
    { command: "link.disconnect", params: { graphId, linkId: splice.linkId } },
    ...materialize(input),
    ...materialize(output),
    {
      command: "link.connect",
      params: { graphId, from: splice.fixedFrom, to: inputEnd },
    },
    {
      command: "link.connect",
      params: { graphId, from: outputEnd, to: splice.fixedInto },
    },
  ];
}

export function rerouteDropInvocations(
  graphId: string,
  rerouteId: string,
  position: { readonly x: number; readonly y: number },
  drop: LinkDropContext,
): CommandInvocation[] {
  const reroute = { reroute: rerouteId };
  const from = drop.seeking === "in" ? drop.fixedFrom : reroute;
  const to = drop.seeking === "in" ? reroute : drop.fixedInto;
  if (!from || !to) return [];
  return [
    { command: "reroute.add", params: { graphId, position } },
    ...(drop.fixedMaterialize
      ? [
          {
            command: "dynamic.materialize",
            params: {
              graphId,
              nodeId: drop.fixedMaterialize.nodeId,
              frames: drop.fixedMaterialize.frames.map((frame) => ({
                ...frame,
                members: [...frame.members],
              })),
            },
          } as CommandInvocation,
        ]
      : []),
    { command: "link.connect", params: { graphId, from, to } },
  ];
}

export function placedSceneItemId(
  frame: SceneNode | undefined,
  itemId: string,
  scene: Scene | undefined,
  kind = "node",
): string {
  let id = itemId;
  // A frame only comes from a scene.
  if (scene === undefined) return id;
  while (frame?.frame !== undefined) {
    id = scopedSceneId(sceneNodeTarget(scene, frame).nodeId, kind, id);
    frame = scene.nodes.find((node) => node.id === frame!.source?.frameId);
  }
  return id;
}

export function frameOwnerGuard(
  frame: SceneNode | undefined,
  scene: Scene,
): (document: WorkflowDocument) => boolean {
  const owners: { graphId: string; nodeId: string; type: string }[] = [];
  while (frame !== undefined) {
    const { graphId, nodeId } = sceneNodeTarget(scene, frame);
    owners.push({ graphId, nodeId, type: frame.node.type });
    frame = scene.nodes.find((node) => node.id === frame?.source?.frameId);
  }
  return (document) =>
    owners.every(
      (owner) =>
        document.graphs[owner.graphId]?.nodes[owner.nodeId]?.type ===
        owner.type,
    );
}

/**
 * Finish a link-drop insertion against the fresh node's elaborated surface.
 * Materialization and connect stay in the caller's node.add batch so the
 * operation remains atomic and one-step undoable.
 */
export function linkDropInvocations(
  drop: LinkDropContext,
  graphId: string,
  nodeId: string,
  schema: NodeSchema | undefined,
  scene?: Scene,
  document?: WorkflowDocument,
): CommandInvocation[] {
  const target = schema
    ? autoConnectTarget(schema, drop.anchorType, drop.seeking)
    : undefined;
  if (target === undefined) return [];
  const destination = drop.destination;
  const frame =
    destination?.frameId === undefined
      ? undefined
      : scene?.nodes.find((node) => node.id === destination.frameId);
  const sceneNodeId = placedSceneItemId(frame, nodeId, scene);
  const newEnd = {
    node: sceneNodeId,
    port: target.port,
  };
  const from = drop.seeking === "in" ? drop.fixedFrom : newEnd;
  const to = drop.seeking === "in" ? newEnd : drop.fixedInto;
  if (
    drop.boundarySource === undefined &&
    (from === undefined || to === undefined)
  )
    return [];
  const out: CommandInvocation[] = [];
  const materializeOf = (
    owner: string,
    frames: readonly {
      construct: string;
      members: readonly string[];
      seq?: number;
    }[],
  ): CommandInvocation => ({
    command: "dynamic.materialize",
    params: {
      graphId,
      nodeId: owner,
      frames: frames.map((f) => ({ ...f, members: [...f.members] })),
    },
  });
  if (drop.fixedMaterialize !== undefined) {
    const invocation = materializeOf(
      drop.fixedMaterialize.nodeId,
      drop.fixedMaterialize.frames,
    );
    out.push(
      scene === undefined
        ? invocation
        : {
            ...invocation,
            params: {
              ...(invocation.params as JsonObject),
              graphId: scene.graphId,
            },
          },
    );
  }
  if (target.materialize !== undefined) {
    out.push(materializeOf(nodeId, target.materialize));
  }
  if (drop.boundarySource !== undefined) {
    const { side, item } = drop.boundarySource;
    out.push({
      command:
        side === "inputs" ? "boundary.addBinding" : "boundary.setBinding",
      params: { graphId, side, itemId: item, node: nodeId, port: target.port },
    });
  } else {
    out.push({
      command: "link.connect",
      params: { graphId: scene?.graphId ?? graphId, from: from!, to: to! },
    });
  }
  if (scene === undefined || document === undefined) return out;
  const addedSources =
    frame?.frame === undefined
      ? new Map()
      : new Map([
          [
            sceneNodeId,
            {
              graphId,
              nodeId,
              frameId: frame.id,
              instancePath: frame.frame.instancePath,
              offsetX: frame.frame.offsetX,
              offsetY: frame.frame.offsetY,
            },
          ],
        ]);
  return out.flatMap((invocation) => {
    const routed = commandForScene(scene, invocation, document, addedSources);
    return routed.command === "batch"
      ? (routed.params as unknown as { invocations: CommandInvocation[] })
          .invocations
      : [routed];
  });
}

/** Configured readers in declaration order; choosing one commits one undoable insertion. */
export function recordFieldInsertions(args: {
  readonly schemas: Iterable<NodeSchema>;
  readonly fromType: TypeExpr;
  readonly toType: TypeExpr;
  readonly acceptsList?: boolean | string;
  readonly acceptance?: TypeAcceptance;
  readonly graphId: string;
  readonly nodeId: string;
  readonly from: JsonObject;
  readonly to: JsonObject;
  readonly position: { readonly x: number; readonly y: number };
  readonly materialize?: readonly {
    readonly nodeId: string;
    readonly frames: readonly {
      readonly construct: string;
      readonly members: readonly string[];
      readonly seq?: number;
    }[];
  }[];
}): readonly {
  readonly label: string;
  readonly invocation: CommandInvocation;
}[] {
  if (
    args.fromType.kind !== "record" ||
    !hasKnownLinkDropAnchorType(args.toType)
  )
    return [];
  const fromType = args.fromType;
  const compatible = (from: TypeExpr, to: TypeExpr): boolean =>
    args.acceptance === undefined
      ? typesCompatible(from, to)
      : catalogTypesCompatible(from, to, args.acceptance) === true;
  const readers = [...args.schemas].filter(
    (schema) =>
      schema.editorRole === "record-read" &&
      elabInputsOf(
        elaborateInterface(schema, {
          values: defaultValuesOf(schema) as Record<string, Json>,
        }),
      ).some(
        (input) =>
          input.spec.type.kind === "record" &&
          input.spec.type.name === fromType.name,
      ),
  );
  // An ambiguous catalog cannot identify the record's reader safely.
  if (readers.length !== 1) return [];
  const schema = readers[0]!;
  const dynamic = initialDynamicStateOf(schema);
  const defaults = defaultValuesOf(schema) as Record<string, Json>;
  const surface = elaborateInterface(schema, { values: defaults, dynamic });
  const input = elabInputsOf(surface).find(
    (item) =>
      item.spec.type.kind === "record" && item.spec.type.name === fromType.name,
  );
  const projection = schema.body.find(
    (item) =>
      item.kind === "output" &&
      item.type.kind === "record_field" &&
      item.type.input === input?.spec.id,
  );
  if (
    input === undefined ||
    projection?.kind !== "output" ||
    projection.type.kind !== "record_field" ||
    !compatible(fromType, input.spec.type)
  )
    return [];
  const selectorId = projection.type.index;
  const selector = elabInputsOf(surface).find(
    (item) => item.spec.id === selectorId,
  );
  if (selector?.spec.widget === undefined) return [];
  return normalizedComboOptions(selector.spec.widget).flatMap((option) => {
    const values = { ...defaults, [valueKeyOf(selector)]: option.value };
    const configured = elaborateInterface(schema, { values, dynamic });
    if (
      configured.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "error" ||
          diagnostic.code === "record-field-removed",
      )
    )
      return [];
    const output = elabOutputsOf(configured).find(
      (item) => item.spec.id === projection.id && item.wireable !== false,
    );
    if (
      output === undefined ||
      !hasKnownLinkDropAnchorType(output.spec.type) ||
      !compatible(
        output.spec.type,
        admittedInputType(
          args.toType,
          args.acceptsList,
          cardinalityOf(output.spec.type),
        ),
      )
    )
      return [];
    const invocations: CommandInvocation[] = [
      ...(args.materialize ?? []).map(
        (step): CommandInvocation => ({
          command: "dynamic.materialize",
          params: {
            graphId: args.graphId,
            nodeId: step.nodeId,
            frames: step.frames.map((frame) => ({
              ...frame,
              members: [...frame.members],
            })),
          },
        }),
      ),
      {
        command: "node.add",
        params: {
          graphId: args.graphId,
          type: schema.type,
          position: args.position,
          values,
          dynamic,
        },
      },
      {
        command: "link.connect",
        params: {
          graphId: args.graphId,
          from: args.from,
          to: { node: args.nodeId, port: input.address.port },
        },
      },
      {
        command: "link.connect",
        params: {
          graphId: args.graphId,
          from: { node: args.nodeId, port: output.address.port },
          to: args.to,
        },
      },
    ];
    return [
      {
        label: option.label,
        invocation: {
          command: "batch",
          params: { invocations } as unknown as Json,
        },
      },
    ];
  });
}

/** Presentation-only dangling noodle shown while a link-drop palette is open. */
export function linkDropPaletteGhost(
  context: LinkDropContext,
  worldX: number,
  worldY: number,
): GhostLink {
  const presentation = {
    ...(context.anchorTypeName !== undefined
      ? { typeName: context.anchorTypeName }
      : {}),
  };
  return context.seeking === "in"
    ? {
        x1: context.anchorX,
        y1: context.anchorY,
        x2: worldX,
        y2: worldY,
        ...presentation,
      }
    : {
        x1: worldX,
        y1: worldY,
        x2: context.anchorX,
        y2: context.anchorY,
        ...presentation,
      };
}

/** Turn toolbar menu buttons into the same target used by right-click. */
export function toolboxMenuRequest(
  hit: ToolboxButtonRect,
  selectedNodeIds: readonly string[],
  groupId?: string,
):
  | {
      readonly target: MenuTarget;
      readonly worldX: number;
      readonly worldY: number;
      readonly submenuId?: string;
    }
  | undefined {
  const nodeId = selectedNodeIds[0];
  const id = hit.button.id;
  if (id !== "core.more" && id !== "core.arrange" && id !== "core.flatten" && id !== "core.color" && id !== "core.mode") return undefined;
  const target: MenuTarget | undefined = nodeId !== undefined ? { kind: "node", nodeId }
    : (id === "core.arrange" || id === "core.color") && groupId !== undefined ? { kind: "group", groupId } : undefined;
  if (!target) return undefined;
  return {
    target,
    worldX: hit.x + hit.size / 2,
    worldY: hit.y + hit.size / 2,
    ...(id === "core.more" ? {} : { submenuId: id === "core.arrange" || id === "core.flatten" ? id : id.replace("core.", target.kind === "group" ? "core.group." : "core.node.") }),
  };
}

/** Normalize a node-name edit into the one collaborative document command. */
export function nodeTitleInvocation(
  graphId: string,
  nodeId: string,
  entered: string,
  originalTitle: string,
): CommandInvocation | undefined {
  const title = entered.trim();
  if (title.length === 0) return undefined;
  return {
    command: "node.setTitle",
    params: { graphId, nodeId, title: title === originalTitle ? null : title },
  };
}

const lifecyclePlanFailure = (
  action: "extract" | "flatten",
  message: string,
  graphId?: string,
  nodeId?: string,
  instancePath: readonly string[] = [],
): Diagnostic =>
  appDiagnostic(
    "error",
    "command",
    "subgraph.lifecycle.boundaryUnresolved",
    action === 'extract' ? 'diagnostic.extractFailed' : 'diagnostic.flattenFailed', {},
    {
      data: { detail: message },
      ...(graphId !== undefined && nodeId !== undefined
        ? {
            refs: [{ graphId, nodeId }],
            anchor: {
              occurrence: {
                instancePath: instancePath.map(asNodeId),
                node: asNodeId(nodeId),
              },
            },
          }
        : {}),
    },
  );

export function extractSubgraphInvocationThroughBridge(args: {
  readonly document: WorkflowDocument;
  readonly graphId: string;
  readonly instancePath: readonly string[];
  readonly selection: LifecycleSelectionSnapshot;
  readonly resolveSchema: (type: string) => NodeSchema | undefined;
  readonly report: (diagnostic: Diagnostic) => void;
}): CommandInvocation | undefined {
  try {
    const invocation = extractInvocation(
      args.document,
      args.graphId,
      args.instancePath,
      args.selection,
      undefined,
      args.resolveSchema,
    );
    if (invocation !== undefined) return invocation;
    args.report(
      lifecyclePlanFailure(
        "extract",
        "selection geometry or schema plan could not be resolved",
      ),
    );
  } catch (error) {
    args.report(
      lifecyclePlanFailure(
        "extract",
        `selection planning failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }
  return undefined;
}

export async function flattenSubgraphThroughBridge(args: {
  readonly intoGroup?: boolean;
  readonly document: WorkflowDocument;
  readonly graphId: string;
  readonly instancePath: readonly string[];
  readonly nodeId: string;
  readonly occurrence: ResolvedGeometryItem | undefined;
  readonly bodyOrigin?: { readonly x: number; readonly y: number };
  readonly resolveSchema: (type: string) => NodeSchema | undefined;
  readonly seedControllerEnabled: boolean;
  readonly measure: TextMeasurer;
  readonly widgetMeasure: WidgetMeasure;
  readonly report: (diagnostic: Diagnostic) => void;
  readonly dispatch: (
    invocation: CommandInvocation,
  ) => CommandOutcome | Promise<CommandOutcome>;
  readonly selectNodes: (nodeIds: readonly string[]) => void;
}): Promise<boolean> {
  const report = (message: string): false => {
    args.report(
      lifecyclePlanFailure(
        "flatten",
        message,
        args.graphId,
        args.nodeId,
        args.instancePath,
      ),
    );
    return false;
  };
  const occurrenceNode = args.document.graphs[args.graphId]?.nodes[args.nodeId];
  const bodyId = subgraphDefIdOf(occurrenceNode?.type ?? "");
  if (bodyId === undefined)
    return report("selected occurrence definition could not be resolved");
  const shellRefusal =
    occurrenceNode === undefined
      ? undefined
      : flattenShellRefusalDiagnostic(
          occurrenceNode,
          args.graphId,
          args.instancePath,
          args.nodeId,
        );
  if (shellRefusal !== undefined) {
    args.report(shellRefusal);
    return false;
  }
  if (args.occurrence === undefined)
    return report("occurrence geometry could not be resolved");

  let invocation: CommandInvocation | undefined;
  try {
    const resolve = documentResolver(args.document, args.resolveSchema);
    const bodyScene = buildScene({
      document: args.document,
      seedControllerEnabled: args.seedControllerEnabled,
      graphId: bodyId,
      resolve,
      tokens: defaultTokens,
      measure: args.measure,
      widgetMeasure: args.widgetMeasure,
      occurrence: {
        owner: {
          instancePath: args.instancePath.map(asNodeId),
          node: asNodeId(args.nodeId),
        },
        plannerAvailable: true,
      },
      occurrenceView: occurrenceDynamicView(args.document, resolve, [
        ...args.instancePath,
        args.nodeId,
      ]),
    });
    invocation = flattenInvocation(
      args.document,
      args.graphId,
      args.instancePath,
      args.nodeId,
      args.occurrence,
      geometryOfLifecycleScene(bodyScene),
      args.resolveSchema,
      args.bodyOrigin,
      args.intoGroup,
    );
  } catch (error) {
    return report(
      `occurrence planning failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (invocation === undefined)
    return report("occurrence geometry or schema plan could not be resolved");

  const before = new Set(
    Object.keys(args.document.graphs[args.graphId]?.nodes ?? {}),
  );
  let outcome: CommandOutcome;
  try {
    outcome = await args.dispatch(invocation);
  } catch (error) {
    return report(
      `dispatch failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!outcome.ok) {
    if (outcome.diagnostics.length === 0)
      return report("command was refused without diagnostics");
    for (const diagnostic of outcome.diagnostics) args.report(diagnostic);
    return false;
  }
  try {
    args.selectNodes(
      Object.keys(outcome.doc.graphs[args.graphId]?.nodes ?? {}).filter(
        (id) => !before.has(id),
      ),
    );
  } catch (error) {
    args.report(
      appDiagnostic(
        "error",
        "command",
        "subgraph.lifecycle.selectionUpdateFailed",
        'diagnostic.flattenSelectionFailed', {},
        { data: { detail: error instanceof Error ? error.message : String(error) } },
      ),
    );
  }
  return true;
}

export const geometryOfLifecycleScene = (
  source: Scene,
  frameId?: string,
): readonly ResolvedGeometryItem[] => [
  ...source.nodes
    .filter((node) => node.source?.frameId === frameId)
    .map(
      (node): ResolvedGeometryItem => ({
        id: node.id,
        kind: "node",
        x: node.x,
        y: node.y,
        width: node.layout.width,
        height: node.layout.height,
      }),
    ),
  ...source.reroutes
    .filter((item) => item.source?.frameId === frameId)
    .map(
      (item): ResolvedGeometryItem => ({
        id: item.id,
        kind: "reroute",
        x: item.x,
        y: item.y,
        width: 0,
        height: 0,
      }),
    ),
  ...source.groups
    .filter((item) => item.source?.frameId === frameId)
    .map(
      (item): ResolvedGeometryItem => ({
        id: item.id,
        kind: "group",
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
      }),
    ),
];

/**
 * Classify a delete gesture whose selection includes at least one effective
 * occurrence link. Occurrence deliveries delete one at a time through the
 * planner seam; any accompanying definition item, boundary pseudo-node, or
 * second delivery refuses by name instead of splitting across command paths.
 */
export function occurrenceDeleteDecision<Identity>(args: {
  readonly effectiveLinks: readonly (readonly Identity[] | undefined)[];
  readonly boundaryCount: number;
  readonly nodeCount: number;
  readonly rerouteCount: number;
  readonly groupCount: number;
  readonly netViewCount?: number;
  readonly drilled: boolean;
}):
  | { kind: "mixed" }
  | { kind: "multi" }
  | { kind: "occurrence"; identity: Identity } {
  const onlyEffectiveLinks =
    args.effectiveLinks.length > 0 &&
    args.effectiveLinks.every((identity) => identity !== undefined) &&
    args.boundaryCount === 0 &&
    args.nodeCount === 0 &&
    args.rerouteCount === 0 &&
    args.groupCount === 0 &&
    (args.netViewCount ?? 0) === 0;
  if (!onlyEffectiveLinks || !args.drilled) return { kind: "mixed" };
  const identities = args.effectiveLinks.flatMap((items) => items ?? []);
  const unique = identities.filter(
    (identity, index) =>
      identities.findIndex(
        (candidate) => JSON.stringify(candidate) === JSON.stringify(identity),
      ) === index,
  );
  return unique.length === 1
    ? { kind: "occurrence", identity: unique[0]! }
    : { kind: "multi" };
}

export function lifecycleOtherSelectionCount(
  controller: Pick<
    InteractionController,
    | "getLinkSelection"
    | "getRerouteSelection"
    | "getGroupSelection"
    | "getNetViewSelection"
  >,
): number {
  return (
    controller.getLinkSelection().size +
    controller.getRerouteSelection().size +
    controller.getGroupSelection().size +
    controller.getNetViewSelection().size
  );
}

export function selectionDeleteInvocation(args: {
  readonly graphId: string;
  readonly def: GraphDef;
  readonly scene: Scene;
  readonly nodeIds: readonly string[];
  readonly selectedLinks: readonly string[];
  readonly rerouteIds?: readonly string[];
  readonly groupIds?: readonly string[];
  readonly selectedNetViews?: readonly SceneNetStub[];
}): CommandInvocation | undefined {
  const { graphId, def, scene, nodeIds, selectedLinks } = args;
  const rerouteIds = [...(args.rerouteIds ?? [])];
  const groupIds = [...(args.groupIds ?? [])];
  const selectedNetViews = [...(args.selectedNetViews ?? [])];
  const deletedNodes = new Set(nodeIds);
  const linkIds: string[] = [];
  const netSinks: { node: string; port: string }[] = [];
  const boundaryOps: { command: string; params: JsonObject }[] = [];
  const freedNodes = new Set<string>();
  for (const id of selectedLinks) {
    const link = scene.links.find((candidate) => candidate.id === id);
    if (!link) continue;
    if (link.from.kind === "boundary" && link.to.kind === "port") {
      const boundaryFrom = link.from;
      const primaryDeleted =
        boundaryFrom.side === "inputs" &&
        deletedNodes.has(
          boundaryItems(def.boundary, "inputs").find(
            (item) => item.id === boundaryFrom.item,
          )?.binds.node ?? "",
        );
      if (deletedNodes.has(link.to.node) || primaryDeleted) continue;
      boundaryOps.push({
        command: "boundary.unbind",
        params: {
          graphId,
          side: link.from.side,
          itemId: link.from.item,
          node: link.to.node,
          port: link.to.port,
        },
      });
      freedNodes.add(link.to.node);
    } else if (link.to.kind === "boundary" && link.from.kind === "port") {
      if (deletedNodes.has(link.from.node)) continue;
      boundaryOps.push({
        command: "boundary.unbind",
        params: {
          graphId,
          side: link.to.side,
          itemId: link.to.item,
          node: link.from.node,
          port: link.from.port,
        },
      });
    } else if (link.to.kind === "boundary" && link.from.kind === "widgetTap") {
      if (deletedNodes.has(link.from.node)) continue;
      boundaryOps.push({
        command: "boundary.unbind",
        params: {
          graphId,
          side: link.to.side,
          itemId: link.to.item,
          node: link.from.node,
          tap: link.from.input,
        },
      });
    } else if (link.netId !== undefined && link.to.kind === "port") {
      netSinks.push({
        node: link.to.node,
        port: link.to.port,
      });
      freedNodes.add(link.to.node);
    } else {
      linkIds.push(id);
      if (link.to.kind === "port") freedNodes.add(link.to.node);
    }
  }
  if (nodeIds.length > 0) {
    for (const link of Object.values(def.links)) {
      if (
        "node" in link.from &&
        deletedNodes.has(link.from.node) &&
        isPortEndpoint(link.to) &&
        !deletedNodes.has(link.to.node)
      )
        freedNodes.add(link.to.node);
    }
    for (const net of Object.values(def.nets)) {
      if (!deletedNodes.has(net.source.node)) continue;
      for (const sink of net.sinks)
        if (!deletedNodes.has(sink.node)) freedNodes.add(sink.node);
    }
    for (const item of boundaryItems(def.boundary, "inputs") ?? []) {
      if (item.binds.kind === "unbound") continue;
      if (!deletedNodes.has(item.binds.node)) continue;
      for (const binding of item.alsoBinds ?? []) {
        if (binding.kind === "unbound") continue;
        if (!deletedNodes.has(binding.node)) freedNodes.add(binding.node);
      }
    }
  }
  const hasDeleteItems =
    nodeIds.length > 0 ||
    linkIds.length > 0 ||
    netSinks.length > 0 ||
    rerouteIds.length > 0;
  const removedNets = new Set(
    selectedNetViews
      .filter((stub) => stub.role === "source")
      .map((stub) => stub.netId),
  );
  const graphDeletesNet = (netId: string): boolean => {
    const net = def.nets[netId];
    return net !== undefined && deletedNodes.has(net.source.node);
  };
  const graphDeletesSink = (stub: SceneNetStub): boolean =>
    deletedNodes.has(stub.nodeId) ||
    netSinks.some(
      (sink) => sink.node === stub.nodeId && sink.port === stub.portId,
    );
  const invocations: { command: string; params: JsonObject }[] = [
    ...(hasDeleteItems
      ? [
          {
            command: "graph.deleteItems",
            params: {
              graphId,
              nodeIds: [...nodeIds],
              linkIds,
              netSinks,
              rerouteIds,
            } as JsonObject,
          },
        ]
      : []),
    ...boundaryOps,
    ...groupIds.map((groupId) => ({
      command: "view.removeGroup",
      params: { graphId, groupId } as JsonObject,
    })),
    ...[...removedNets]
      .filter((netId) => !graphDeletesNet(netId))
      .map((netId) => ({
        command: "net.remove",
        params: { graphId, netId } as JsonObject,
      })),
    ...selectedNetViews.flatMap((stub) =>
      stub.role === "sink" &&
      !removedNets.has(stub.netId) &&
      !graphDeletesNet(stub.netId) &&
      !graphDeletesSink(stub)
        ? [
            {
              command: "net.disconnectInput",
              params: {
                graphId,
                to: { node: stub.nodeId, port: stub.portId },
              } as JsonObject,
            },
          ]
        : [],
    ),
    ...[...freedNodes]
      .filter((nodeId) => !nodeIds.includes(nodeId))
      .map((nodeId) => ({
        command: "dynamic.compact",
        params: { graphId, nodeId } as JsonObject,
      })),
  ];
  if (invocations.length === 0) return undefined;
  return invocations.length === 1
    ? (invocations[0]! as CommandInvocation)
    : ({
        command: "batch",
        params: { invocations },
      } as unknown as CommandInvocation);
}
