/**
 * Canvas2D renderer (initial implementation spike): draws a Scene with pan/zoom, DPR handling,
 * viewport culling, per-node execution state styling, and widget rows painted
 * through an injected WidgetPainter (registry-backed in the app; a plain
 * label/value fallback here). Framework-free; subscribes to nothing - the
 * owner pushes scene/state and the renderer repaints on a rAF dirty loop.
 */

import {
  atomNamesOf,
  canonicalTypeIdOf,
  cardinalityOf,
  effectiveWidgetDefault,
  formatReadOnlyValue,
  formatReadOnlyWidgetValue,
  formatWidgetDisplayValue,
  formatWidgetValue,
  isComboWidgetInput,
  t as translate,
  typeExprFromTypeId,
  type CanvasLayerContribution,
  type CanvasLayerNode,
  type Json,
  type NodeDecoration,
  type NodeProgress,
  type NodeRunState,
  type TypeExpr,
} from "@dinkster/core";
import {
  BYPASSED_BADGE,
  boundaryBadgeNode,
  LAST_RUN_BADGE,
  layoutNodeBadges,
  MUTED_BADGE,
  nodeBadgeBounds,
  type BadgePlacement,
  PROBLEM_ERROR_BADGE,
  PROBLEM_WARNING_BADGE,
  outputRowKey,
  type BadgeMap,
  type NodeBadge,
  type ProblemKind,
  type RowProblemMap,
} from "./badges.js";
import {
  automaticNumberLayout,
  controllerChipRect,
  controllerChipTextRight,
  CONTROLLER_CHIP_TEXT_GAP,
  EDGE_ACTION_GLYPH_HALF,
  edgeActionCenterX,
  widgetFieldBounds,
} from "./controller-chip.js";
import {
  linkBounds,
  linkControlOffset,
  minimizeArrowRect,
  previewEdgeShown,
} from "./hit.js";
import { NodePaintCache } from "./node-paint-cache.js";
import {
  animationFrameAt,
  containRect,
  minimizedStripContent,
  paintContainedImage,
  previewCaptionParts,
  previewHasPanel,
  splitPreviewRect,
  type NodePreview,
  type OutputTextMap,
  type PreviewMap,
} from "./previews.js";
import {
  memberSpans,
  positionDeclaredPreview,
  projectNodeLayoutHeight,
  projectNodeLayoutWidth,
  projectPictureHeight,
  projectTextBoxLines,
  sectionSubgraphMarkRect,
  shapeChainRect,
  TITLE_START,
  widgetChromeRect,
  withCompactPreviewRegion,
  withFoldedPreviewRegion,
  withPreviewRegion,
  withTextOutputRegion,
  type LayoutLine,
  type LayoutRow,
  type MemberGrip,
  type MemberRemoval,
  type NodeLayout,
  type NoteLookupLine,
  type PinLayout,
  noteLookupRows,
  noteLookupRetryRect,
} from "./layout.js";
import {
  boundaryFieldNode,
  boundarySceneId,
  GROUP_HEADER_HEIGHT,
  moveFrameOrigin,
  netNameRect,
  previewFoldedOf,
  REROUTE_RADIUS,
  REROUTE_SOCKET_OFFSET,
  REROUTE_SOCKET_RADIUS,
  sceneEndId,
  scenePaintOrder,
  structuralEqual,
  type Scene,
  type SceneBoundaryNode,
  type SceneGroup,
  type SceneLinkEnd,
  type SceneNetStub,
  type SceneNode,
} from "./scene.js";
import {
  BOUNDARY_SELECTION_OUTLINE_OUTSET,
  MULTI_SELECTION_OUTLINE_PAD,
  MULTI_SELECTION_OUTLINE_STROKE_WIDTH,
  SELECTION_OUTLINE_STROKE_WIDTH,
  TOOLBOX_GAP_FROM_ATTACHED_BADGE,
  toolboxLayout,
  type ToolboxLayout,
  type ToolboxRow,
} from "./toolbox.js";
import {
  paintRepeatChoice,
  paintSeedControllerIcon,
  paintToolboxIcon,
} from "./icons.js";
import { isButtonIcon, paintButtonIcon } from "./button-icons.js";
import {
  canvasDetailLevel,
  canvasPaintTokens,
  defaultTokens,
  IN_NODE_EDITORS,
  presentedType,
  previewKindLabel,
  typeColor,
  type CanvasDetailLevel,
  type DesignTokens,
} from "./tokens.js";
import {
  fitFileName,
  fitText,
  measureWidth,
  paintCenteredText,
  rowLabelFloor,
  rowValueWidth,
  wrapText,
} from "./text-fit.js";
import { foldChanged, foldForPaint, type FoldPaint } from "./motion.js";

const productMotion = canvasPaintTokens.motion;
const productMotionProgress = productMotion.sample;

/**
 * Views whose editor is parked. Such a row opens nothing, so the
 * `raised-editors` look draws it as a plain inset row showing its summary,
 * with no icon, chevron or hover wash. Its icon stays in the registry
 * painter's table of raised rows for when an editor returns.
 */
export const PARKED_EDITOR_VIEWS: ReadonlySet<string> = new Set([
  "core.compositor",
]);
export const INACTIVE_ROW_LABEL = "inactive";

/** Pin color for a declared type: canonical id (closed lists included) when
 * the type is recursively closed, else the neutral default. */
const pinColorOf = (t: DesignTokens, type: TypeExpr): string =>
  presentedType(t, type).color;

export interface PinSlice {
  readonly startAngle: number;
  readonly endAngle: number;
  readonly color: string;
}

/** Read-only values; string companions keep their first line, flat lists keep one line per item. */
export const companionText = (value: Json): string =>
  typeof value === "string"
    ? (value.split("\n")[0] ?? "")
    : formatReadOnlyValue(value);

/**
 * The first MultiType divider sits perpendicular to the node border,
 * pointing at the noodle side (inputs live on the left border, outputs on
 * the right), so the split reads as a deliberate seam rather than an
 * arbitrary rotation.
 */
export const pinBaseAngle = (direction: "in" | "out"): number =>
  direction === "in" ? Math.PI : 0;

/** Convert a finite accepted type set into one pie wedge per member. */
export const pinSlices = (
  tokens: DesignTokens,
  type: TypeExpr,
  direction: "in" | "out" = "out",
): readonly PinSlice[] => {
  const names =
    type.kind === "union"
      ? type.names
      : type.kind === "variable" &&
          type.allowedTypes !== undefined &&
          type.allowedTypes.length > 0
        ? atomNamesOf(type)
        : undefined;
  if (names === undefined || names.length === 0) return [];
  const span = (Math.PI * 2) / names.length;
  const base = pinBaseAngle(direction);
  return names.map((name, index) => ({
    startAngle: base + span * index,
    endAngle: base + span * (index + 1),
    color: typeColor(tokens, name),
  }));
};

export const PIN_SLICE_DIVIDER_SCREEN_PX = canvasPaintTokens.pin.dividerScreen;
export const PIN_SLICE_DIVIDER_MIN_WORLD =
  canvasPaintTokens.pin.dividerMinWorld;
export const PIN_SLICE_DIVIDER_MAX_WORLD =
  canvasPaintTokens.pin.dividerMaxWorld;

/**
 * Diamond pins (definitely-list cardinality) scale their vertex radius up so
 * the smaller diamond area reads as the same visual weight as circle pins.
 */
export const PIN_DIAMOND_SCALE = canvasPaintTokens.pin.diamondScale;

export type PinShape = "circle" | "diamond" | "scalar-list";

interface PinPaint {
  readonly shape: PinShape;
  readonly colors: readonly string[];
  readonly optional: boolean;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly scale: number;
  readonly background: string;
  /** Wildcard/Any pins use a neutral body with a dashed outer identity ring. */
  readonly any?: boolean;
  /** First MultiType divider angle (see pinBaseAngle). Defaults to 0. */
  readonly baseAngle?: number;
}

/**
 * Shape axis of a pin: cardinality decides, everything else is fill/ring. A
 * pin that accepts a list takes one value or a list whatever its type is
 * matched to, so it keeps the one-value-or-list shape: an input's pin, or
 * the pin a subgraph's Inputs panel shows for such an input.
 */
export const pinShapeOf = (
  type: TypeExpr,
  direction: "in" | "out" = "out",
  acceptsList = false,
): PinShape => {
  if (acceptsList) return "scalar-list";
  if (cardinalityOf(type) === "list") return "diamond";
  if (
    direction === "in" &&
    type.kind === "variable" &&
    (type.allowedTypes === undefined || type.allowedTypes.length === 0)
  )
    return "scalar-list";
  return "circle";
};

const EITHER_PIN = {
  diamond: canvasPaintTokens.pin.eitherDiamond,
  circle: canvasPaintTokens.pin.eitherCircle,
  ring: canvasPaintTokens.pin.eitherRing,
};

/** The radius of a pin's outer outline: a diamond's corner, or a circle's radius. */
const pinShapeRadius = (shape: PinShape, radius: number): number =>
  shape === "diamond"
    ? radius * PIN_DIAMOND_SCALE
    : shape === "scalar-list"
      ? radius * EITHER_PIN.diamond
      : radius;

const pinShapeRadialScale = (shape: PinShape): number =>
  shape === "diamond"
    ? PIN_DIAMOND_SCALE
    : shape === "scalar-list"
      ? EITHER_PIN.diamond
      : 1;

/** Trace the pin's outer outline path for the shape axis (no fill/stroke). */
const pinOutlinePath = (
  ctx: CanvasRenderingContext2D,
  shape: PinShape,
  x: number,
  y: number,
  r: number,
): void => {
  ctx.beginPath();
  if (shape === "circle") {
    ctx.arc(x, y, r, 0, Math.PI * 2);
    return;
  }
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
};

/** Fill one pin outline with a single color or MultiType wedges. */
const fillPinBody = (
  ctx: CanvasRenderingContext2D,
  pin: PinPaint,
  colors: readonly string[],
  shape: PinShape,
  r: number,
): void => {
  if (colors.length === 1) {
    pinOutlinePath(ctx, shape, pin.x, pin.y, r);
    ctx.fillStyle = colors[0]!;
    ctx.fill();
    return;
  }
  // MultiType wedges and dividers clip to the outline so ONE fill
  // implementation covers every shape; wedge arcs deliberately overshoot
  // the outline (r * 2 reaches past a diamond's corners).
  const base = pin.baseAngle ?? 0;
  const span = (Math.PI * 2) / colors.length;
  ctx.save();
  pinOutlinePath(ctx, shape, pin.x, pin.y, r);
  ctx.clip();
  for (const [index, color] of colors.entries()) {
    ctx.beginPath();
    ctx.moveTo(pin.x, pin.y);
    ctx.arc(
      pin.x,
      pin.y,
      r * 2,
      base + span * index,
      base + span * (index + 1),
    );
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.strokeStyle = pin.background;
  ctx.lineWidth = Math.min(
    PIN_SLICE_DIVIDER_MAX_WORLD,
    Math.max(
      PIN_SLICE_DIVIDER_MIN_WORLD,
      PIN_SLICE_DIVIDER_SCREEN_PX / pin.scale,
    ),
  );
  for (let index = 0; index < colors.length; index += 1) {
    const angle = base + span * index;
    ctx.beginPath();
    ctx.moveTo(pin.x, pin.y);
    ctx.lineTo(
      pin.x + Math.cos(angle) * r * 2,
      pin.y + Math.sin(angle) * r * 2,
    );
    ctx.stroke();
  }
  ctx.restore();
};

/**
 * Paint a pin from independent shape, fill-pattern, and optionality axes. The
 * one-value-or-list pin is the list diamond with a smaller circle in front,
 * separated by a dark ring.
 */
const paintPin = (ctx: CanvasRenderingContext2D, pin: PinPaint): void => {
  const colors = pin.colors.length === 0 ? [pin.background] : pin.colors;
  const r = pinShapeRadius(pin.shape, pin.radius);
  fillPinBody(ctx, pin, colors, pin.shape, r);
  pinOutlinePath(ctx, pin.shape, pin.x, pin.y, r);
  ctx.strokeStyle = pin.background;
  ctx.lineWidth = canvasPaintTokens.pin.outlineStroke;
  if (pin.any) ctx.setLineDash([...canvasPaintTokens.dash.anyPin]);
  ctx.stroke();
  if (pin.any) ctx.setLineDash([]);
  if (pin.shape === "scalar-list") {
    const circle = pin.radius * EITHER_PIN.circle;
    fillPinBody(ctx, pin, colors, "circle", circle);
    pinOutlinePath(ctx, "circle", pin.x, pin.y, circle);
    ctx.strokeStyle = pin.background;
    ctx.lineWidth = pin.radius * EITHER_PIN.ring;
    ctx.stroke();
  }
  if (pin.optional) {
    ctx.beginPath();
    ctx.arc(
      pin.x,
      pin.y,
      Math.max(
        canvasPaintTokens.pin.optionalMinRadius,
        pin.radius * canvasPaintTokens.pin.optionalRadiusRatio,
      ),
      0,
      Math.PI * 2,
    );
    ctx.fillStyle = pin.background;
    ctx.fill();
  }
};

/** Paint one ordinary pin or its MultiType slices. */
export const paintTypedPin = (
  ctx: CanvasRenderingContext2D,
  tokens: DesignTokens,
  type: TypeExpr,
  x: number,
  y: number,
  scale: number,
  optional = false,
  direction: "in" | "out" = "out",
  radius = tokens.pinRadius,
  acceptsList: boolean | string = false,
): void => {
  // Shape carries cardinality; fill pattern, wildcard ring, and color come
  // from the ELEMENT type, so list<union<...>> segments the diamond and
  // list<Any> keeps the dashed identity ring. typeColor also peels canonical
  // 'list<...>'/'asset<...>' ids, so color always says what data flows.
  let element: TypeExpr = type;
  while (element.kind === "list" || element.kind === "asset")
    element = element.element;
  const slices = pinSlices(
    tokens,
    typeof acceptsList === "string"
      ? {
          kind: "union",
          names: [...new Set([...(atomNamesOf(element) ?? []), acceptsList])],
        }
      : element,
    direction,
  );
  paintPin(ctx, {
    shape: pinShapeOf(type, direction, Boolean(acceptsList)),
    colors:
      slices.length === 0
        ? [pinColorOf(tokens, type)]
        : slices.map((slice) => slice.color),
    optional,
    x,
    y,
    radius,
    scale,
    background: tokens.colors.canvasBackground,
    any: element.kind === "wildcard",
    baseAngle: pinBaseAngle(direction),
  });
};

export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/**
 * A companion (propagated) value for one widget row: what the link-driven
 * input WOULD execute with. Display-only - the stored dormant value stays
 * untouched underneath. `stale` marks execution-derived values whose
 * upstream has since changed (document-static literals are always exact).
 */
export interface CompanionDisplay {
  readonly value: Json;
  /**
   * expected=current proof, cached=recipe-proven older run, stale=unproven,
   * estimate=locally computed from a schema-declared mirror (display only).
   * nothing=a finished run proved no value arrives; unknown=a wire whose
   * value is not known yet. Nothing reads as words; unknown keeps the
   * stored value in its own widget look, struck through.
   */
  readonly state?:
    | "expected"
    | "cached"
    | "stale"
    | "estimate"
    | "nothing"
    | "unknown";
  /** Compatibility for existing callers; new retained values use state. */
  readonly stale?: boolean;
}

/**
 * The words a wired row reads when a run proved the value absent.
 * Undefined for a companion that carries a value.
 */
export const companionWords = (
  companion: CompanionDisplay,
): string | undefined =>
  companion.state === "nothing" ? "Nothing" : undefined;

/**
 * Whether a row draws a value arriving by wire with its own view, as it draws
 * what a run brought, rather than in the shared read-only style of a field.
 * In the raised look an editor shown in the node does when the value is
 * known exactly, so its look does not depend on how the value became known;
 * an unproven or cached value keeps the shared style and its cue.
 */
export function drawsPassedValueAsEditor(
  row: Extract<LayoutRow, { kind: "widget" }>,
  companion: CompanionDisplay,
  tokens: DesignTokens,
): boolean {
  return (
    tokens.widgetRowLook === "raised-editors" &&
    IN_NODE_EDITORS[row.viewId] !== undefined &&
    companion.stale !== true &&
    (companion.state === undefined ||
      companion.state === "expected" ||
      companion.state === "estimate")
  );
}

/** node id -> widget row valueKey -> companion. Derived, never stored. */
export type CompanionMap = Readonly<
  Record<string, Readonly<Record<string, CompanionDisplay>>>
>;

/** What a folded editor's row reads when it depends on more than the row's own value, such as a clip's length or a run's images. */
export interface EditorSummary {
  /** What the row reads in place of the view's own value text. */
  readonly text?: string;
  /** A problem still held by the editor, painted only while its row is folded. */
  readonly problem?: "error" | "warning";
  /** The value the row draws in place of the stored one, such as what a wire brought; null when nothing is known yet. */
  readonly value?: Json;
  /** Drawn in the placeholder color, for an editor that holds nothing. */
  readonly placeholder?: boolean;
  /** A small picture before the text, such as the stored frame or the last 3D view. */
  readonly thumbnail?: CanvasImageSource;
  /** Pictures before each asset name; null reserves a pending picture, undefined needs no picture. */
  readonly thumbnails?: readonly (CanvasImageSource | null | undefined)[];
}

/** node id -> value key -> what that folded editor row reads. Derived by the host, never stored. */
export type EditorSummaryMap = Readonly<
  Record<string, Readonly<Record<string, EditorSummary>>>
>;

/**
 * node id -> row key -> strongest problem on that row. Widget rows key by
 * valueKey, fallback rows (unresolved schema) by their stored value key, and
 * inputs drawn without a field by their port id. Derived per scene build,
 * never stored.
 */
export type RowMarkMap = RowProblemMap;

/** How a declared button draws besides ready: turned off, or working with its words and Cancel. */
export type ButtonPaint =
  | { readonly kind: "off" }
  | { readonly kind: "busy"; readonly text: string };

/** Button paint per node id, then per button id; a button with no entry is ready. */
export type ButtonPaintMap = Readonly<
  Record<string, Readonly<Record<string, ButtonPaint>>>
>;

/** The width at a busy button's right end that reads "Cancel" and cancels when clicked. */
export const BUTTON_CANCEL_ZONE = 64;

/**
 * The boundary item selected in the Boundary panel: its row on the Inputs or
 * Outputs panel, and the inner pins and field rows it goes to (node id ->
 * input port ids or field value keys, and output port ids).
 */
export interface BoundaryFocusMarks {
  readonly side: "inputs" | "outputs";
  readonly item: string;
  readonly inputs: Readonly<Record<string, ReadonlySet<string>>>;
  readonly outputs: Readonly<Record<string, ReadonlySet<string>>>;
}

/**
 * One output's result: its text on the output pin's line. Tones follow the
 * companion design language ('value' = execution-derived companion color,
 * 'stale' = a value from an earlier run, marked with a clock, 'muted' =
 * chrome).
 */
export interface DataPanelRow {
  readonly label: string;
  /** The output this row reports: the row sits on that output pin's line. */
  readonly port?: string;
  readonly text: string;
  /** Shown instead of text when text does not fit, such as a list's count without its word. */
  readonly shortText?: string;
  readonly accessibleDescription?: string;
  readonly tone?: "value" | "muted" | "stale";
}

/**
 * Results lens (alternate canvas view): node id -> output rows. A node with
 * an entry shows its pins and these rows in place of its fields. Layout is
 * untouched by contract - nodes keep their size, position, pins, and header
 * - so spatial memory survives switching lenses.
 */
export type DataPanelMap = Readonly<Record<string, readonly DataPanelRow[]>>;

/** Each row on its visible output pin's line, by port; a folded section's outputs have no line of their own. */
function dataPanelPlacement(
  l: NodeLayout,
  rows: readonly DataPanelRow[],
): ReadonlyMap<string, DataPanelRow> {
  const lines = new Set<string>();
  for (const pin of l.pins) {
    if (
      pin.direction === "out" &&
      pin.widgetTap !== true &&
      pin.collapsedSection === undefined
    )
      lines.add(pin.portId);
  }
  return new Map(
    rows.flatMap((row) =>
      row.port !== undefined && lines.has(row.port)
        ? [[row.port, row] as const]
        : [],
    ),
  );
}

export interface WidgetRowAffordance {
  readonly active: boolean;
  readonly label: string;
  readonly disabled?: boolean;
}

/** Renderer-facing lens capabilities. Lens ids never enter the paint path. */
export interface RendererLensCapabilities {
  readonly nodeBodyContent?: (
    node: SceneNode,
  ) => readonly DataPanelRow[] | null;
  readonly widgetRowAffordance?: (
    node: SceneNode,
    row: Extract<LayoutRow, { kind: "widget" }>,
  ) => WidgetRowAffordance | undefined;
  readonly previewSurfaceAffordance?: (
    node: SceneNode,
  ) => WidgetRowAffordance | undefined;
}

/** Row-local geometry shared by lens-affordance paint and interaction. */
export function widgetRowAffordanceRect(
  rowWidth: number,
  rowHeight: number,
): {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
} {
  const paint = canvasPaintTokens.lensAffordance;
  const size = Math.max(
    paint.rowMinSize,
    Math.min(paint.rowMaxSize, rowHeight - paint.rowPadding),
  );
  return {
    x: Math.max(0, rowWidth - CONTROLLER_CHIP_TEXT_GAP - size),
    y: (rowHeight - size) / 2,
    width: size,
    height: size,
  };
}

/** Node-local geometry for the App inputs lens control over a preview surface. */
export function previewSurfaceAffordanceRect(
  node: SceneNode,
):
  | {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | undefined {
  const region = node.layout.preview ?? node.layout.textOutput;
  if (region === undefined) return undefined;
  const paint = canvasPaintTokens.lensAffordance;
  const size = paint.previewSize;
  const caption = Math.min(region.height, defaultTokens.previewCaptionHeight);
  // Over the picture or text when there is one, else at the caption row's end.
  return {
    x: region.x + region.width - size - paint.previewInset,
    y:
      region.height > caption
        ? region.y + caption + paint.previewInset
        : region.y + (caption - size) / 2,
    width: size,
    height: size,
  };
}

/**
 * What a text result's caption says at its right end: the string's own lines,
 * line breaks plus one, not counting a final line break. Like a picture's
 * size, it does not change with the node's width.
 */
const textResultLineCount = (text: string): string => {
  const own = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  if (own.length === 0) return "empty";
  const count = own.split("\n").length;
  return `${count} ${count === 1 ? "line" : "lines"}`;
};

export interface WidgetPaintArgs {
  readonly ctx: CanvasRenderingContext2D;
  readonly row: Extract<LayoutRow, { kind: "widget" }>;
  readonly value: Json | undefined;
  /** Present when a link/net drives this input: paint THIS, read-only. */
  readonly companion?: CompanionDisplay;
  /** Alpha before connected-row dimming, reserved for legible companion text. */
  readonly companionAlpha?: number;
  /** What the host says this editor row reads, in place of the text its view derives from the value. */
  readonly editorSummary?: EditorSummary;
  /** Paint a rounded thumbnail through the renderer's retained picture pixels. */
  readonly paintThumbnail?: (
    image: CanvasImageSource,
    rect: { x: number; y: number; width: number; height: number },
    radius: number,
  ) => void;
  /** The host already displays this field's name directly above the row. */
  readonly labelHidden?: boolean;
  /** Alpha for the subgraph mark (row.subgraphMark), which a driven row does not dim. */
  readonly markAlpha?: number;
  /** Absolute content origin/size (inside node padding). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly rowHeight: number;
  readonly connected: boolean;
  /** True only while the pointer is over this complete widget row. */
  readonly hovered?: boolean;
  /** The row is being dragged; `value` is the value under the pointer, not yet stored. */
  readonly dragging?: boolean;
  /** The narrowest name space used during this value change. */
  readonly labelFit?: { width?: number };
  readonly tokens: DesignTokens;
  /** What the host knows about this machine, keyed by widget kind; see `setWidgetFacts`. */
  readonly facts?: Readonly<Record<string, Json>>;
}

/** A row the pointer is dragging, painted with the value under the pointer until release stores it. */
export interface RowDrag {
  readonly nodeId: string;
  readonly valueKey: string;
  readonly value: Json;
}

export type WidgetPainter = (args: WidgetPaintArgs) => void;

/** A changing value can shorten its name, but cannot lengthen it until release. */
export function fitWidgetLabel(args: WidgetPaintArgs, width: number): string {
  const available = Math.max(0, Math.min(width, args.labelFit?.width ?? width));
  if (args.labelFit !== undefined) args.labelFit.width = available;
  return fitText(args.ctx, args.row.label, available);
}

/** In-flight link drag, drawn on top of the scene. */
export interface GhostLink {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly typeName?: string;
}

export interface PlacementGhost {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly title: string;
}

/**
 * Structured scope-preview overlay: in-scope membership for every kind of
 * scene entity a wire can touch. Built from the core ScopeClosure (one
 * semantic source of truth) - the renderer only tests membership.
 */
export interface ScopeHighlight {
  readonly nodes: ReadonlySet<string>;
  readonly reroutes: ReadonlySet<string>;
}

/** Ephemeral overlay state owned by the interaction layer (never document state). */
export interface OverlayState {
  readonly selection?: ReadonlySet<string>;
  readonly linkSelection?: ReadonlySet<string>;
  readonly rerouteSelection?: ReadonlySet<string>;
  readonly groupSelection?: ReadonlySet<string>;
  readonly netViewSelection?: ReadonlySet<string>;
  /** Live drag offsets by node OR reroute id (world units); committed on release. */
  readonly dragOffsets?: ReadonlyMap<
    string,
    { readonly dx: number; readonly dy: number }
  >;
  readonly ghostLink?: GhostLink;
  /** Multi-noodle drag (an output's fan-out moving as one): drawn like ghostLink. */
  readonly ghostLinks?: readonly GhostLink[];
  /** Scene links suppressed while a rewire drag's ghost stands in for them. */
  readonly hiddenLinkIds?: ReadonlySet<string>;
  /** Pins revealed as legal drop targets during a link drag: 'nodeId:portId:dir'. */
  readonly dropTargets?: ReadonlySet<string>;
  /** Node whose body currently resolves to the highlighted auto-selected pin. */
  readonly bodyDropNode?: string;
  /** Field row under a link drag that takes the wire when dropped. */
  readonly dropRow?: { readonly nodeId: string; readonly valueKey: string };
  /** The reroute whose ghost in/out sockets are revealed (pointer hover). */
  readonly hoveredReroute?: string;
  /** Link whose midpoint handle is under the idle pointer. */
  readonly hoveredLinkMidpoint?: string;
  /** Node under the idle pointer: its widget-backed input pins reveal. */
  readonly hoveredNode?: string;
  /** One ordinary node pin under the idle pointer; identity is allocation-light. */
  readonly hoveredPin?: {
    readonly nodeId: string;
    readonly portId: string;
    readonly direction: "in" | "out";
    readonly widgetTap?: true;
  };
  /** Keyboard-list location, independent of selection and pointer hover. */
  readonly focusedTarget?: {
    readonly nodeId: string;
    readonly pin?: {
      readonly portId: string;
      readonly direction: "in" | "out";
      readonly widgetTap?: true;
    };
  };
  /** One widget row under the idle pointer. */
  readonly hoveredWidget?: {
    readonly nodeId: string;
    readonly valueKey: string;
  };
  /** A box's header, closed row or tab under the idle pointer, by box key. */
  /** A box under the pointer; `target` names the field a held wire would reach in a closed box. */
  readonly hoveredBox?: {
    readonly nodeId: string;
    readonly boxId: string;
    readonly target?: string;
  };
  /** A field line whose rail or pin list is under the pointer. */
  readonly hoveredLine?: {
    readonly nodeId: string;
    readonly key: string;
    readonly listRow?: number;
  };
  /** A button on a node under the idle pointer, by `growth:<group>` or `button:<id>`: its face lightens. */
  readonly hoveredButton?: { readonly nodeId: string; readonly key: string };
  /** A button on a node held down, keyed as hoveredButton: it sinks. */
  readonly pressedButton?: { readonly nodeId: string; readonly key: string };
  /** The removable member under the pointer: its remove cross shows. */
  readonly hoveredMember?: {
    readonly nodeId: string;
    readonly construct: string;
    readonly member: string;
  };
  /** The member grip under the pointer: drawn brighter. */
  readonly hoveredGrip?: {
    readonly nodeId: string;
    readonly construct: string;
    readonly member: string;
  };
  /**
   * A member being dragged by its grip: it is dimmed where it stands, and
   * `line` (node-local) marks where a release would put it.
   */
  readonly memberDrag?: {
    readonly nodeId: string;
    readonly construct: string;
    readonly member: string;
    readonly line?: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
    };
  };
  readonly hoveredBadge?: { readonly nodeId: string; readonly badgeId: string };
  /** The node whose title-bar minimize arrow is under the idle pointer. */
  readonly hoveredMinimize?: string;
  /** Live rubber-band selection rectangle (world coords, normalized). */
  readonly marquee?: {
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
  };
  /** Live text box height used only for paint; committed as view.setTextBoxLines on release. */
  readonly textBoxLines?: {
    readonly nodeId: string;
    readonly valueKey: string;
    readonly lines: number;
  };
  /** Live height of an unfolded editor's picture used only for paint; committed as view.setPictureHeight on release. */
  readonly pictureHeight?: {
    readonly nodeId: string;
    readonly valueKey: string;
    readonly height: number;
  };
  /** The text box edge under the pointer, being dragged, or holding keyboard focus. */
  readonly textBoxEdge?: { readonly nodeId: string; readonly valueKey: string };
  /** The node whose preview caption row is under the idle pointer. */
  readonly hoveredPreviewCaption?: string;
  /** The node whose preview bar (its bottom edge) is under the pointer or being dragged. */
  readonly previewEdge?: string;
  /** Live node geometry used only for paint; committed as view.setNodeSize on release. */
  readonly resizePreview?: {
    readonly nodeId: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** Live group-drag offset (member nodes ride dragOffsets); committed as view.moveGroup. */
  readonly groupDragOffset?: {
    readonly groupId: string;
    readonly dx: number;
    readonly dy: number;
  };
  /** Groups that directly dragged nodes would join on release. */
  readonly receivingGroups?: ReadonlySet<string>;
  /** Innermost open frame under the dragged selection's pointer. */
  readonly receivingFrame?: string;
  /** Live group-resize preview; committed as view.setGroupBounds on release. */
  readonly groupResizeGhost?: {
    readonly groupId: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** Pending node placement preview, centered near the live pointer in world coordinates. */
  readonly placementGhost?: PlacementGhost;
}

/**
 * One remote participant's ephemeral presence, projected for painting.
 * Derived by the app from presence frames (never document state, mirroring
 * OverlayState's "ephemeral, interaction-owned" posture): the renderer only
 * paints what it is handed - cursors and selection tints for actors viewing
 * the CURRENT graph; the app filters by graph before calling setPresence.
 */
export interface PresenceActor {
  readonly id: string;
  /** Short human-readable tag drawn beside the cursor. */
  readonly label: string;
  /** CSS color, deterministic per actor (app-side hash of the actor id). */
  readonly color: string;
  /** World-space cursor position; absent while the actor's pointer is off-canvas. */
  readonly cursor?: { readonly x: number; readonly y: number };
  /** Node ids the actor has selected (current graph only). */
  readonly selection: ReadonlySet<string>;
  /** Reroute ids the actor has selected (current graph only). */
  readonly rerouteSelection?: ReadonlySet<string>;
  /** Node id under the actor's idle pointer (faint outline, weaker than selection). */
  readonly hover?: string;
  /**
   * The actor's in-progress drag: world offsets per scene id. Dragged nodes
   * and reroutes paint dashed ghosts at the offset position; real entities
   * stay put until the op commits (presence never mutates scene layout).
   * Ids not in the current scene are ignored.
   */
  readonly drag?: ReadonlyMap<
    string,
    { readonly dx: number; readonly dy: number }
  >;
  /** In-progress remote noodle. Resolved only for paint, never hit testing. */
  readonly link?: {
    readonly origin:
      | {
          readonly kind: "port";
          readonly node: string;
          readonly port: string;
          readonly side: "in" | "out";
        }
      | {
          readonly kind: "widgetTap";
          readonly node: string;
          readonly input: string;
        }
      | {
          readonly kind: "reroute";
          readonly reroute: string;
          readonly side?: "in" | "out";
        };
    readonly cursor: { readonly x: number; readonly y: number };
  };
  /**
   * The actor's visible world rectangle. The MAIN canvas deliberately does
   * not paint it (a full-viewport rectangle is noise at 1:1); the minimap
   * projects it as a colored "where are they" frame. Carried here so both
   * surfaces read presence from the one installed set.
   */
  readonly view?: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
}

/**
 * Drop-target key for a node pin. A widget tap deliberately shares its
 * input's port id on the 'out' side, so tap pins get a distinct `:tap`
 * suffix - otherwise a real output with the same id (LoadImage 'image')
 * would collide: one compatible pin would light up/legalize both.
 */
export const dropTargetKey = (
  nodeId: string,
  portId: string,
  direction: "in" | "out",
  widgetTap = false,
): string => `${nodeId}:${portId}:${direction}${widgetTap ? ":tap" : ""}`;

/** Drop-target key for a reroute junction (distinct namespace from pins). */
export const rerouteTargetKey = (rerouteId: string): string =>
  `reroute::${rerouteId}`;

/** Drop-target key for a boundary pseudo-node pin (item id or the add slot). */
export const boundaryTargetKey = (
  side: "inputs" | "outputs",
  item: string,
): string => `boundary::${side}::${item}`;

/** Dim factor for ghost (unmaterialized dynamic) pins, labels, and widgets. */
const GHOST_ALPHA = canvasPaintTokens.opacity.ghost;
const PIN_HOVER_GROWTH = canvasPaintTokens.pin.hoverGrowth;
const LINE_LIST_UNFOLD = "Unfold";
const STATUS_RING_GAP = canvasPaintTokens.pin.statusRingGap;
const STATUS_RING_STROKE_WIDTH = canvasPaintTokens.pin.statusRingStroke;

/** Half the widest link stroke plus the midpoint dot: pads link bounds so
 * culling and fit account for painted thickness, not just the centerline. */
const LINK_PAINT_PAD = canvasPaintTokens.link.paintPadding;

const finiteScale = (scale: number): number => Math.max(scale, Number.EPSILON);

/** Keep critical structure visible without changing its world geometry. */
const screenAwareStroke = (
  worldWidth: number,
  scale: number,
  minScreenWidth: number,
): number => Math.max(worldWidth, minScreenWidth / finiteScale(scale));

const screenAwareDash = (
  world: readonly number[],
  minimumScreen: readonly number[],
  scale: number,
): number[] =>
  world.map((segment, index) =>
    Math.max(
      segment,
      (minimumScreen[index] ?? minimumScreen.at(-1) ?? 1) / finiteScale(scale),
    ),
  );

const nodeStateDash = (
  state: NodeRunState | undefined,
  scale: number,
): number[] | undefined => {
  switch (state) {
    case "pending":
    case "cached":
    case "skipped":
    case "error": {
      const dash = canvasPaintTokens.stateDash[state];
      return screenAwareDash(dash.world, dash.screen, scale);
    }
    default:
      return undefined;
  }
};

const modeDash = (
  mode: "active" | "muted" | "bypassed",
  scale: number,
): number[] | undefined => {
  if (mode === "active") return undefined;
  const dash = canvasPaintTokens.stateDash[mode];
  return screenAwareDash(dash.world, dash.screen, scale);
};

/** The disclosure triangle shared by section rows, the title-bar minimize arrow and the preview caption's fold arrow. */
function paintDisclosureArrow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  open: boolean,
): void {
  const paint = canvasPaintTokens.node.section;
  ctx.beginPath();
  if (open) {
    ctx.moveTo(cx - paint.arrowHalfWidth, cy - paint.arrowBack);
    ctx.lineTo(cx + paint.arrowHalfWidth, cy - paint.arrowBack);
    ctx.lineTo(cx, cy + paint.arrowTip);
  } else {
    ctx.moveTo(cx - paint.arrowBack, cy - paint.arrowHalfWidth);
    ctx.lineTo(cx + paint.arrowTip, cy);
    ctx.lineTo(cx - paint.arrowBack, cy + paint.arrowHalfWidth);
  }
  ctx.closePath();
  ctx.fill();
}

const detailRadius = (
  radius: number,
  scale: number,
  detailLevel: CanvasDetailLevel,
): number =>
  detailLevel === "overview"
    ? screenAwareStroke(radius, scale, canvasPaintTokens.pin.overviewMinRadius)
    : radius;

/**
 * The painted center of a pin on a box's side at edge `x` and row center `y`.
 * Crisp edges draw the 1 px border inside the box, so the pin moves half a
 * line inward to sit centered on it, and half a pixel down so its odd
 * diameter covers whole pixel rows. Wires and hit targets keep the edge and
 * the row center, which the pin covers.
 */
const edgePinPoint = (
  t: DesignTokens,
  direction: "in" | "out",
  x: number,
  y: number,
): { x: number; y: number } => {
  if (!t.crispEdges) return { x, y };
  const inset = canvasPaintTokens.node.outline.crisp / 2;
  return {
    x: direction === "in" ? x + inset : x - inset,
    y: y + canvasPaintTokens.widget.pixelCenter,
  };
};

/**
 * A pin's name on its row, `x` already inset from the node's edge: its
 * capitals are centered on the pin's painted center. Leaves the `middle`
 * baseline and left alignment the row loops use.
 */
const paintPinLabel = (
  ctx: CanvasRenderingContext2D,
  t: DesignTokens,
  label: string,
  x: number,
  rowCenterY: number,
  align: "left" | "right",
): void => {
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(
    label,
    x,
    edgePinPoint(t, "in", x, rowCenterY).y +
      (t.fontSize * canvasPaintTokens.type.capHeight) / 2,
  );
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
};

/**
 * The radius of a pin's drop and warning ring: it clears the pin by the ring
 * gap, around the one-value-or-list pin's diamond corners too, and keeps that
 * gap as a pointed pin grows from `pinRadius` to `radius`.
 */
const statusRingRadius = (
  shape: PinShape,
  pinRadius: number,
  radius: number,
): number =>
  (shape === "scalar-list" ? pinShapeRadius(shape, pinRadius) : pinRadius) +
  STATUS_RING_GAP +
  (radius - pinRadius) * pinShapeRadialScale(shape);

const statusRingCullPad = (radius: number, scale: number): number =>
  radius +
  STATUS_RING_GAP +
  screenAwareStroke(STATUS_RING_STROKE_WIDTH, scale, STATUS_RING_STROKE_WIDTH) /
    2;

const linkCullPad = (scale: number): number =>
  Math.max(
    canvasPaintTokens.link.cullMinPadding,
    screenAwareStroke(
      canvasPaintTokens.link.selectedStroke,
      scale,
      canvasPaintTokens.link.selectedMinScreenStroke,
    ) / 2,
  ) +
  canvasPaintTokens.link.cullScreenPadding / finiteScale(scale);

const structureCullPad = (
  scale: number,
  pinRadius: number,
  detailLevel: CanvasDetailLevel,
): number => {
  const radius = detailRadius(pinRadius, scale, detailLevel);
  const hoveredRingPad =
    statusRingCullPad(radius, scale) + PIN_HOVER_GROWTH * Math.SQRT2;
  return Math.max(
    PIN_OVERHANG,
    hoveredRingPad,
    canvasPaintTokens.toolbox.nodeSelectionOutset +
      screenAwareStroke(
        SELECTION_OUTLINE_STROKE_WIDTH,
        scale,
        canvasPaintTokens.toolbox.selectionMinScreenStroke,
      ) /
        2 +
      canvasPaintTokens.toolbox.cullScreenPadding / finiteScale(scale),
  );
};

function linkVisualBounds(
  link: Scene["links"][number],
  x1 = link.x1,
  y1 = link.y1,
  x2 = link.x2,
  y2 = link.y2,
): ReturnType<typeof linkBounds> {
  const bounds = linkBounds(x1, y1, x2, y2);
  const name =
    link.netName === undefined
      ? undefined
      : netNameRect({ ...link, x1, y1, x2, y2 });
  if (name !== undefined) {
    bounds.minX = Math.min(bounds.minX, name.x);
    bounds.maxX = Math.max(bounds.maxX, name.x + name.width);
    bounds.minY = Math.min(bounds.minY, name.y);
    bounds.maxY = Math.max(bounds.maxY, name.y + name.height);
  }
  return bounds;
}

/**
 * World-space bounds of everything the scene persistently paints: nodes,
 * boundary pseudo-nodes, reroute dots, groups,
 * net stub tags, links (control-hull - a reverse link bulges far past both
 * endpoints). Powers fitToScene so "fit" frames the
 * whole drawing, not just the plain nodes.
 */
export function sceneVisualBounds(
  scene: Scene,
  previews: PreviewMap = {},
  badgeBounds?: (
    node: SceneNode,
  ) => { x: number; y: number; width: number; height: number } | undefined,
): { minX: number; minY: number; maxX: number; maxY: number } | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number, w: number, h: number): void => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };
  for (const n of scene.nodes) {
    include(n.x, n.y, n.layout.width, n.layout.height);
    const bounds = badgeBounds?.(n);
    if (bounds) include(bounds.x, bounds.y, bounds.width, bounds.height);
  }
  for (const b of scene.boundaryNodes)
    include(b.x, b.y, b.layout.width, b.layout.height);
  for (const link of scene.links) {
    if (link.hidden === true) continue;
    const b = linkVisualBounds(link);
    include(
      b.minX - LINK_PAINT_PAD,
      b.minY - LINK_PAINT_PAD,
      b.maxX - b.minX + LINK_PAINT_PAD * 2,
      b.maxY - b.minY + LINK_PAINT_PAD * 2,
    );
  }
  for (const r of scene.reroutes)
    include(
      r.x - REROUTE_RADIUS,
      r.y - REROUTE_RADIUS,
      REROUTE_RADIUS * 2,
      REROUTE_RADIUS * 2,
    );
  for (const g of scene.groups) include(g.x, g.y, g.width, g.height);
  for (const s of scene.netStubs) include(s.x, s.y, s.width, s.height);
  return minX === Infinity ? undefined : { minX, minY, maxX, maxY };
}

/** Core's sparse world-anchored grid uses the same layer door as packs. */
export function canvasGridLayer(
  tokens: DesignTokens,
  paint: Readonly<{
    spacing: number;
    minScreenSpacing: number;
    dotRadius: number;
  }> = canvasPaintTokens.grid,
): CanvasLayerContribution {
  let pattern: CanvasPattern | null | undefined;
  let patternSpacing = 0;
  let patternPixels = 0;
  let patternColor = "";
  return {
    id: "core.canvas.grid",
    position: "background",
    order: -1000,
    draw: ({ context, viewport, colors }) => {
      const gridDot = colors?.gridDot ?? tokens.colors.gridDot;
      let spacing: number = paint.spacing;
      while (spacing * viewport.scale < paint.minScreenSpacing) spacing *= 2;
      const pixels = Math.max(
        1,
        Math.ceil(
          spacing * viewport.scale * (globalThis.devicePixelRatio ?? 1),
        ),
      );
      if (
        pattern === undefined ||
        spacing !== patternSpacing ||
        pixels !== patternPixels ||
        gridDot !== patternColor
      ) {
        const tile =
          typeof OffscreenCanvas === "undefined"
            ? context.canvas.ownerDocument.createElement("canvas")
            : new OffscreenCanvas(pixels, pixels);
        tile.width = tile.height = pixels;
        const ctx = tile.getContext("2d")! as
          | CanvasRenderingContext2D
          | OffscreenCanvasRenderingContext2D;
        const density = pixels / spacing;
        ctx.scale(density, density);
        ctx.beginPath();
        // Each corner supplies one quarter of the world-origin dot across repeats.
        for (const y of [0, spacing])
          for (const x of [0, spacing]) {
            ctx.moveTo(x + paint.dotRadius, y);
            ctx.arc(x, y, paint.dotRadius, 0, Math.PI * 2);
          }
        ctx.fillStyle = gridDot;
        ctx.fill();
        pattern = context.createPattern(tile, "repeat");
        pattern?.setTransform({ a: 1 / density, d: 1 / density });
        patternSpacing = spacing;
        patternPixels = pixels;
        patternColor = gridDot;
      }
      if (!pattern) return;
      context.fillStyle = pattern;
      context.fillRect(viewport.x, viewport.y, viewport.width, viewport.height);
    },
  };
}

const NODE_SKIP_PAINT_KEYS = new Set([
  "x",
  "y",
  "elaborated",
  "fieldRows",
  "source",
  "frame",
]);

/** One node's measured body, kept by node id and reused while every input it was measured from is unchanged. */
interface KeptBodyRegion {
  readonly node: SceneNode;
  readonly preview: NodePreview | undefined;
  readonly outputText: OutputTextMap[string] | undefined;
  readonly previousText: NodeLayout["textOutput"];
  readonly canvas: HTMLCanvasElement | undefined;
  readonly tokens: DesignTokens;
  readonly result: SceneNode;
}

/**
 * True when the scenes differ only in value-count metadata. The scene decoder keeps unchanged nodes and links as the
 * same objects, so only replaced ones are compared.
 */
function onlyListCountsChanged(before: Scene, after: Scene): boolean {
  const { nodes: beforeNodes, links: beforeLinks, ...beforeRest } = before;
  const { nodes: afterNodes, links: afterLinks, ...afterRest } = after;
  if (
    beforeNodes.length !== afterNodes.length ||
    beforeLinks.length !== afterLinks.length ||
    !structuralEqual(beforeRest, afterRest)
  )
    return false;
  const withoutNodeCounts = (node: SceneNode): SceneNode => ({
    ...node,
    layout: {
      ...node.layout,
      pins: node.layout.pins.map(({ listCountFact: _count, ...pin }) => pin),
    },
  });
  const withoutLinkCounts = ({
    listCountFact: _fact,
    listCount: _count,
    ...link
  }: Scene["links"][number]) => link;
  let changed = false;
  for (let index = 0; index < afterNodes.length; index++) {
    const a = beforeNodes[index]!,
      b = afterNodes[index]!;
    if (a === b) continue;
    if (!structuralEqual(withoutNodeCounts(a), withoutNodeCounts(b)))
      return false;
    changed ||= !structuralEqual(a, b);
  }
  for (let index = 0; index < afterLinks.length; index++) {
    const a = beforeLinks[index]!,
      b = afterLinks[index]!;
    if (a === b) continue;
    if (!structuralEqual(withoutLinkCounts(a), withoutLinkCounts(b)))
      return false;
    changed ||= !structuralEqual(a, b);
  }
  return changed;
}

function sameNodeTilePaintWithoutPosition(a: SceneNode, b: SceneNode): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (NODE_SKIP_PAINT_KEYS.has(key)) continue;
    if (!structuralEqual(a[key as keyof SceneNode], b[key as keyof SceneNode]))
      return false;
  }
  const sourceA =
    a.source === undefined
      ? undefined
      : { ...a.source, offsetX: 0, offsetY: 0 };
  const sourceB =
    b.source === undefined
      ? undefined
      : { ...b.source, offsetX: 0, offsetY: 0 };
  if (!structuralEqual(sourceA, sourceB)) return false;
  const frameA =
    a.frame === undefined ? undefined : { ...a.frame, offsetX: 0, offsetY: 0 };
  const frameB =
    b.frame === undefined ? undefined : { ...b.frame, offsetX: 0, offsetY: 0 };
  return structuralEqual(frameA, frameB);
}

const LINK_SKIP_PAINT_KEYS = new Set([
  "x1",
  "y1",
  "x2",
  "y2",
  "fromType",
  "toType",
  "source",
]);

function sameLinkTilePaintWithoutPosition(
  a: Scene["links"][number],
  b: Scene["links"][number],
): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (LINK_SKIP_PAINT_KEYS.has(key)) continue;
    if (!structuralEqual(a[key as keyof typeof a], b[key as keyof typeof b]))
      return false;
  }
  const sourceA =
    a.source === undefined
      ? undefined
      : { ...a.source, offsetX: 0, offsetY: 0 };
  const sourceB =
    b.source === undefined
      ? undefined
      : { ...b.source, offsetX: 0, offsetY: 0 };
  return structuralEqual(sourceA, sourceB);
}

function isMutablePreviewImage(image: CanvasImageSource | undefined): boolean {
  if (image === undefined) return false;
  if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap)
    return false;
  if (
    typeof HTMLImageElement !== "undefined" &&
    image instanceof HTMLImageElement
  )
    return false;
  return true;
}

function stripPreviewCallbacks(
  preview: PreviewMap[string] | undefined,
): unknown {
  if (preview === undefined) return undefined;
  const { audio, download, ...rest } = preview;
  return {
    ...rest,
    ...(audio === undefined
      ? {}
      : {
          audio: {
            identity: audio.identity,
            meta: audio.meta,
            canScrub: audio.canScrub,
            canSelectBatch: audio.canSelectBatch,
            initialBatch: audio.initialBatch,
          },
        }),
    ...(download === undefined
      ? {}
      : {
          download: {
            src: download.src,
            name: download.name,
            previewOnly: download.previewOnly,
          },
        }),
  };
}

export interface CanvasFrame {
  readonly timestamp: number;
  readonly work: Readonly<{ started: number; ended: number }>;
  readonly painted: boolean;
  readonly continuing: boolean;
}

export class CanvasRenderer {
  private baseScene: Scene = {
    graphId: "",
    nodes: [],
    links: [],
    reroutes: [],
    netStubs: [],
    groups: [],
    boundaryNodes: [],
    diagnostics: [],
  };
  private scene: Scene = {
    graphId: "",
    nodes: [],
    links: [],
    reroutes: [],
    netStubs: [],
    groups: [],
    boundaryNodes: [],
    diagnostics: [],
  };
  private scenePending = false;
  private connectedInputPins: ReadonlyMap<string, TypeExpr | undefined> =
    new Map();
  /**
   * Values a finished run proved absent: the pins and wires of a node it
   * skipped, and the inputs those wires feed. Keys as connectedInputPins
   * (`node\0port`), outputs and inputs apart because a field's output pin
   * shares its input's id; links by id.
   */
  private nothingOutputs: ReadonlySet<string> = new Set();
  private nothingInputs: ReadonlySet<string> = new Set();
  /** Node alpha before any row dimming, for the problem outline on a field row. */
  private problemMarkAlpha?: number;
  private nothingLinks: ReadonlySet<string> = new Set();
  /** Input pins whose wire comes from a muted node: drawn faded with that wire. */
  private mutedInputPins: ReadonlySet<string> = new Set();
  private connectedOutputPins: ReadonlySet<string> = new Set();
  private connectedWidgetTaps: ReadonlySet<string> = new Set();
  /** Inputs driven only by a boundary input drawn without its wire. */
  private wirelessBoundaryInputPins: ReadonlySet<string> = new Set();
  /** Like connectedInputPins but excluding boundary bindings (row inertness). */
  private valueDrivenInputPins: ReadonlySet<string> = new Set();
  /** Inner input (node id, input id) -> the value an Inputs panel field sends it. */
  private panelFieldValues: ReadonlyMap<string, Json> = new Map();
  private nodeStates: Readonly<Record<string, NodeProgress>> = {};
  private viewport: Viewport = {
    x: canvasPaintTokens.viewport.initialOffset,
    y: canvasPaintTokens.viewport.initialOffset,
    scale: 1,
  };
  private viewportAnimation:
    | { from: Viewport; to: Viewport; started: number; sampled: number }
    | undefined;
  private dirty = true;
  private rafId: number | undefined;
  private paintEnded = -Infinity;
  private paintDuration = 0;
  private frameWork: Readonly<{ started: number; ended: number }> | undefined;
  private readonly frameListeners = new Set<(frame: CanvasFrame) => void>();
  private disposed = false;
  private hasRunningNodes = false;
  private reducedMotion = false;
  private animationTimeMs = 0;
  private paintTime = performance.now();
  private readonly placements = new Map<
    string,
    { started: number; fromWire: boolean }
  >();
  private readonly wirePlacements = new Map<string, number>();
  private readonly placementWires = new Map<
    string,
    { wire: GhostLink | { readonly linkId: string }; ghost?: PlacementGhost }
  >();
  private readonly folds = new Map<
    string,
    { from: NodeLayout; to: NodeLayout; started: number; initial?: FoldPaint }
  >();
  private readonly foldPaint = new Map<string, FoldPaint>();
  private previewChecker: CanvasPattern | null | undefined;
  private readonly previewPixels = new Map<
    string,
    {
      readonly nodeId: string;
      readonly image: CanvasImageSource;
      readonly pixels: OffscreenCanvas;
      readonly left: number;
      readonly top: number;
    }
  >();
  private previewPixelCount = 0;
  private readonly graphTiles = new Map<string, ImageBitmap | null>();
  /**
   * Tiles whose picture is right except inside the `dirty` areas (graph
   * units). The next paint of such a tile starts from this picture and paints
   * only those areas, so content elsewhere in the tile is not painted again.
   */
  private readonly staleGraphTiles = new Map<
    string,
    {
      readonly tile: ImageBitmap;
      readonly dirty: ReturnType<typeof linkBounds>[];
    }
  >();
  /** While a tile is painted in part: the areas being painted, in that tile's pixels. */
  private partialTilePaint:
    | readonly {
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
      }[]
    | undefined;
  private readonly graphTileBins = new Map<
    string,
    {
      readonly nodes: readonly string[];
      readonly links: readonly string[];
      readonly hasStaticNodesOrBoundaries: boolean;
    }
  >();
  private graphTileTransform = "";
  private graphTileSurface: OffscreenCanvas | undefined;
  private graphPatchSurface: OffscreenCanvas | undefined;
  private dynamicTileSurface: OffscreenCanvas | undefined;
  private readonly nodePaintCache = new NodePaintCache();
  private replayNodePaint = false;
  private paintedTileScene: Scene | undefined;
  private paintedTileDynamicIds: ReadonlySet<string> = new Set();
  private scaleSettleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly beforePaintCallbacks = new Set<() => void>();
  private canvasLayers: readonly CanvasLayerContribution[] = [];
  private readonly frameGrid: CanvasLayerContribution;
  private canvasLayerNodes: readonly CanvasLayerNode[] = [];
  private canvasLayerError: (id: string, error: unknown) => void = () => {};
  private readonly failedCanvasLayers = new Set<string>();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private tokens: DesignTokens,
    private readonly paintWidget: WidgetPainter = defaultWidgetPainter,
  ) {
    this.fixedDetailMinScale = tokens.detailMinScale;
    this.frameGrid = canvasGridLayer(tokens, canvasPaintTokens.frameGrid);
    this.loop = this.loop.bind(this);
    this.scheduleFrame();
  }

  private replacePaintScene(scene: Scene): void {
    this.clearDragPaint();
    const {
      nodes: beforeNodes,
      links: beforeLinks,
      groups: beforeGroups,
      reroutes: beforeReroutes,
      diagnostics: _beforeDiagnostics,
      typeAcceptance: _beforeAcceptance,
      groupMembership: _beforeMembership,
      occurrence: _beforeOccurrence,
      ...before
    } = this.scene;
    const {
      nodes: afterNodes,
      links: afterLinks,
      groups: afterGroups,
      reroutes: afterReroutes,
      diagnostics: _afterDiagnostics,
      typeAcceptance: _afterAcceptance,
      groupMembership: _afterMembership,
      occurrence: _afterOccurrence,
      ...after
    } = scene;
    if (
      !structuralEqual(before, after) ||
      beforeNodes.length !== afterNodes.length ||
      beforeNodes.some((node, index) => node.id !== afterNodes[index]?.id) ||
      beforeLinks.length !== afterLinks.length ||
      beforeLinks.some((link, index) => link.id !== afterLinks[index]?.id) ||
      beforeGroups.length !== afterGroups.length ||
      beforeGroups.some(
        (group, index) => group.id !== afterGroups[index]?.id,
      ) ||
      beforeReroutes.length !== afterReroutes.length ||
      beforeReroutes.some(
        (reroute, index) => reroute.id !== afterReroutes[index]?.id,
      )
    ) {
      this.scene = scene;
      this.invalidate();
      return;
    }
    this.scene = scene;
    this.requestRender();
  }

  private readonly releasedGestures = new Set<symbol>();
  private sceneAfterGestures: { scene: Scene; animate: boolean } | undefined;

  /** Keep the released geometry available to both paint and the next pointer. */
  retainGesturePresentation(): () => void {
    const overlay = this.overlay;
    if (
      overlay.dragOffsets === undefined &&
      overlay.resizePreview === undefined &&
      overlay.groupDragOffset === undefined &&
      overlay.groupResizeGhost === undefined
    )
      return () => {};
    const token = Symbol();
    this.releasedGestures.add(token);
    this.sceneAfterGestures ??= { scene: this.baseScene, animate: false };
    const move = <T extends { x: number; y: number }>(
      item: T,
      id: string,
    ): T => {
      const offset = overlay.dragOffsets?.get(id);
      return offset === undefined
        ? item
        : { ...item, x: item.x + offset.dx, y: item.y + offset.dy };
    };
    const paintedNodes = this.scene.nodes.map((node) =>
      this.nodeForPaint(node),
    );
    const deltas = new Map(
      paintedNodes.map((node, index) => [
        node.id,
        {
          dx: node.x - this.scene.nodes[index]!.x,
          dy: node.y - this.scene.nodes[index]!.y,
        },
      ]),
    );
    const rebaseSource = <
      T extends {
        readonly source?: {
          readonly frameId: string;
          readonly offsetX: number;
          readonly offsetY: number;
        };
      },
    >(
      item: T,
    ): T => {
      const delta =
        item.source === undefined ? undefined : deltas.get(item.source.frameId);
      if (delta === undefined || (delta.dx === 0 && delta.dy === 0))
        return item;
      return {
        ...item,
        source: {
          ...item.source!,
          offsetX: item.source!.offsetX + delta.dx,
          offsetY: item.source!.offsetY + delta.dy,
        },
      };
    };
    const scene: Scene = {
      ...this.scene,
      nodes: paintedNodes.map((node) => {
        const rebased = rebaseSource(node);
        const delta = deltas.get(node.id)!;
        return node.frame === undefined || (delta.dx === 0 && delta.dy === 0)
          ? rebased
          : {
              ...rebased,
              frame: moveFrameOrigin(node.frame, delta.dx, delta.dy),
            };
      }),
      links: this.scene.links.map((link) => {
        const from = this.linkEndForPaint(
          link.from,
          "out",
          link.x1,
          link.y1,
          link.source?.frameId,
        );
        const to = this.linkEndForPaint(
          link.to,
          "in",
          link.x2,
          link.y2,
          link.source?.frameId,
        );
        return rebaseSource({
          ...link,
          x1: from.x,
          y1: from.y,
          x2: to.x,
          y2: to.y,
        });
      }),
      reroutes: this.scene.reroutes.map((item) =>
        rebaseSource(move(item, item.id)),
      ),
      netStubs: this.scene.netStubs.map((item) => {
        const pin = overlay.dragOffsets?.get(item.nodeId) ?? ZERO_OFFSET;
        const body = overlay.netViewSelection?.has(item.id)
          ? (overlay.dragOffsets?.get(item.id) ?? ZERO_OFFSET)
          : item.authoredAbsolute === true
            ? ZERO_OFFSET
            : pin;
        return {
          ...item,
          x: item.x + body.dx,
          y: item.y + body.dy,
          pinX: item.pinX + pin.dx,
          pinY: item.pinY + pin.dy,
        };
      }),
      boundaryNodes: this.scene.boundaryNodes.map((item) =>
        move(item, boundarySceneId(item.side)),
      ),
      groups: this.scene.groups.map((item) => {
        const moved = rebaseSource(move(item, item.id));
        const drag = overlay.groupDragOffset;
        const resize = overlay.groupResizeGhost;
        return resize?.groupId === item.id
          ? {
              ...moved,
              x: resize.x,
              y: resize.y,
              width: resize.width,
              height: resize.height,
            }
          : drag?.groupId === item.id
            ? { ...moved, x: moved.x + drag.dx, y: moved.y + drag.dy }
            : moved;
      }),
    };
    const {
      dragOffsets: _drag,
      resizePreview: _resize,
      groupDragOffset: _groupDrag,
      groupResizeGhost: _groupResize,
      ...rest
    } = overlay;
    // Retained drag tiles still contain the source geometry beneath the moving surface.
    this.invalidateNodeTiles(this.dynamicOverlayIds(overlay));
    this.overlay = rest;
    this.baseScene = scene;
    this.replacePaintScene(scene);
    this.refreshSceneGeometry();
    return () => {
      if (
        !this.releasedGestures.delete(token) ||
        this.releasedGestures.size > 0
      )
        return;
      const next = this.sceneAfterGestures;
      this.sceneAfterGestures = undefined;
      if (next !== undefined) this.setScene(next.scene, next.animate);
    };
  }

  setScene(scene: Scene, animate = false): void {
    if (this.releasedGestures.size > 0) {
      if (scene.graphId === this.scene.graphId) {
        this.sceneAfterGestures = { scene, animate };
        return;
      }
      this.releasedGestures.clear();
      this.sceneAfterGestures = undefined;
    }
    const previous = this.scene;
    const countsOnly = onlyListCountsChanged(this.baseScene, scene);
    this.baseScene = scene;
    this.replacePaintScene(this.measuredScene(scene));
    // Captured pin geometry remains valid when only value-count metadata changes.
    if (countsOnly) return;
    if (!animate || this.reducedMotion) {
      this.placements.clear();
      this.wirePlacements.clear();
      if (!animate && this.placementWires.size > 0) {
        this.placementWires.clear();
        this.invalidate();
      }
      this.folds.clear();
      this.foldPaint.clear();
    } else {
      const now = performance.now();
      const oldNodes = new Map(previous.nodes.map((node) => [node.id, node]));
      const newNodes = new Set(this.scene.nodes.map((node) => node.id));
      for (const id of this.placements.keys())
        if (!newNodes.has(id)) this.placements.delete(id);
      for (const id of this.folds.keys())
        if (!newNodes.has(id)) this.folds.delete(id);
      for (const node of this.scene.nodes) {
        const before = oldNodes.get(node.id);
        if (before === undefined)
          this.placements.set(node.id, {
            started: now,
            fromWire: this.placementWires.has(node.id),
          });
        else if (
          before.node.type !== node.node.type ||
          !structuralEqual(before.node.dynamic, node.node.dynamic)
        )
          this.folds.delete(node.id);
        else if (
          before.layout !== node.layout &&
          foldChanged(before.layout, node.layout)
        ) {
          const active = this.folds.get(node.id);
          const initial =
            active === undefined
              ? undefined
              : foldForPaint(
                  active.from,
                  active.to,
                  now - active.started,
                  active.initial,
                );
          this.folds.set(node.id, {
            from: initial?.layout ?? before.layout,
            to: node.layout,
            started: now,
            ...(initial === undefined ? {} : { initial }),
          });
        } else {
          const active = this.folds.get(node.id);
          if (active !== undefined)
            this.folds.set(node.id, { ...active, to: node.layout });
        }
      }
      const oldLinks = new Set(previous.links.map((link) => link.id));
      for (const link of this.scene.links) {
        if (
          !oldLinks.has(link.id) &&
          !this.placementWires.has(sceneEndId(link.from)) &&
          !this.placementWires.has(sceneEndId(link.to)) &&
          (this.placements.has(sceneEndId(link.from)) ||
            this.placements.has(sceneEndId(link.to)))
        ) {
          this.wirePlacements.set(link.id, now);
        }
      }
      const newLinks = new Set(this.scene.links.map((link) => link.id));
      for (const id of this.wirePlacements.keys())
        if (!newLinks.has(id)) this.wirePlacements.delete(id);
    }
    for (const node of this.scene.nodes) this.placementWires.delete(node.id);
    this.updatePresentation();
    this.refreshDetailMinScale();
    this.refreshConnectivity();
    this.refreshSceneGeometry();
    // Notify AFTER installation so listeners (gesture cancellation) observe
    // the new scene through getScene().
    for (const listener of this.sceneReplacedListeners) listener(this.scene);
  }

  private refreshSceneGeometry(): void {
    this.canvasLayerNodes = Object.freeze(
      this.scene.nodes.map((node) =>
        Object.freeze({
          id: node.id,
          type: node.node.type,
          title: node.layout.title,
          x: node.x,
          y: node.y,
          width: node.layout.width,
          height: node.layout.height,
        }),
      ),
    );
  }

  setCanvasLayers(
    layers: readonly CanvasLayerContribution[],
    onError?: (id: string, error: unknown) => void,
  ): void {
    this.canvasLayers = layers;
    this.canvasLayerError = onError ?? (() => {});
    this.failedCanvasLayers.clear();
    this.invalidate();
  }

  private readonly sceneReplacedListeners = new Set<(scene: Scene) => void>();

  /**
   * Observe scene replacement. Anything holding captures derived from the
   * previous scene (an in-flight gesture's ids, rows, positions) must treat
   * them as stale once this fires. Returns an unsubscribe.
   */
  onSceneReplaced(listener: (scene: Scene) => void): () => void {
    this.sceneReplacedListeners.add(listener);
    return () => this.sceneReplacedListeners.delete(listener);
  }

  private readonly presentationListeners = new Set<() => void>();

  /** Host-owned controls follow the same sampled geometry as canvas paint. */
  onPresentationChange(listener: () => void): () => void {
    this.presentationListeners.add(listener);
    return () => this.presentationListeners.delete(listener);
  }

  nodePresentationForPaint(nodeId: string): { opacity: number; scale: number } {
    const placement = this.placements.get(nodeId);
    const progress =
      placement === undefined
        ? 1
        : productMotionProgress(
            (this.paintTime - placement.started) / productMotion.nodePlace,
            productMotion.easeOutCurve,
          );
    return {
      opacity: progress,
      scale: placement?.fromWire
        ? 1
        : productMotion.nodeScale + (1 - productMotion.nodeScale) * progress,
    };
  }

  rowPresentationForPaint(
    nodeId: string,
    row: LayoutRow,
  ): { opacity: number; scale: number; clip?: { y: number; height: number } } {
    const fold = this.foldPaint.get(nodeId);
    const clip = fold?.rowClip.get(row);
    const placement = this.nodePresentationForPaint(nodeId);
    return {
      opacity: (fold?.rowOpacity.get(row) ?? 1) * placement.opacity,
      scale: placement.scale,
      ...(clip === undefined ? {} : { clip }),
    };
  }

  private overlay: OverlayState = {};

  /** Hold the wire and optional outlined preview until the placement's edit reaches the scene. */
  setPlacementWire(
    nodeId: string,
    wire: GhostLink | { readonly linkId: string } | undefined,
    ghost?: PlacementGhost,
  ): void {
    if (wire === undefined) this.placementWires.delete(nodeId);
    else
      this.placementWires.set(nodeId, {
        wire,
        ...(ghost === undefined ? {} : { ghost }),
      });
    this.invalidate();
  }

  getOverlay(): OverlayState {
    return this.overlay;
  }

  /**
   * Where the list a folded line shows under the pointer stands, beside the
   * node's right edge: one entry per field with its pin, then "Unfold".
   */
  getLineListLayout():
    | {
        readonly node: SceneNode;
        readonly line: LayoutLine;
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      }
    | undefined {
    const hovered = this.overlay.hoveredLine;
    const node =
      hovered &&
      this.scene.nodes.find((candidate) => candidate.id === hovered.nodeId);
    const line = node?.layout.lines?.find(
      (candidate) => candidate.key === hovered!.key,
    );
    if (
      node === undefined ||
      line === undefined ||
      !line.folded ||
      node.layout.minimized
    )
      return undefined;
    const list = canvasPaintTokens.node.line.list;
    const offset = this.overlay.dragOffsets?.get(node.id);
    const ctx = this.canvas.getContext("2d")!;
    ctx.save();
    ctx.font = `${list.fontSize}px ${this.tokens.fontFamily}`;
    const labelWidth = Math.max(
      ...[...line.fields.map((field) => field.label), LINE_LIST_UNFOLD].map(
        (text) => ctx.measureText(text).width,
      ),
    );
    ctx.restore();
    const row = node.layout.rows[line.first]!;
    return {
      node,
      line,
      x: node.x + (offset?.dx ?? 0) + node.layout.width + list.gap,
      y:
        node.y +
        (offset?.dy ?? 0) +
        row.y +
        row.height / 2 -
        list.padY -
        list.rowHeight * (line.fields.length / 2 + 0.5),
      width: list.padX * 2 + list.pinSize + list.labelGap + labelWidth,
      height:
        list.padY * 2 +
        (line.fields.length + 1) * list.rowHeight +
        list.separatorStroke,
    };
  }

  private drawLineList(ctx: CanvasRenderingContext2D): void {
    const layout = this.getLineListLayout();
    if (layout === undefined) return;
    const { line, x, y, width, height } = layout;
    const t = this.tokens;
    const list = canvasPaintTokens.node.line.list;
    ctx.save();
    ctx.font = `${list.fontSize}px ${t.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.fillStyle = t.colors.nodeHeader;
    ctx.strokeStyle = t.colors.nodeOutline;
    ctx.lineWidth = list.stroke;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, list.radius);
    ctx.fill();
    ctx.stroke();
    ctx.clip();
    const pointed = this.overlay.hoveredLine?.listRow;
    if (
      pointed !== undefined &&
      pointed >= 0 &&
      pointed <= line.fields.length
    ) {
      ctx.fillStyle = t.colors.nodeSelectedHeader;
      ctx.fillRect(
        x,
        y +
          list.padY +
          pointed * list.rowHeight +
          (pointed === line.fields.length ? list.separatorStroke : 0),
        width,
        list.rowHeight,
      );
    }
    ctx.textAlign = "left";
    for (const [index, field] of line.fields.entries()) {
      const cy = y + list.padY + (index + 0.5) * list.rowHeight;
      const name = canonicalTypeIdOf(field.type);
      ctx.fillStyle =
        name !== undefined ? typeColor(t, name) : t.colors.linkDefault;
      ctx.beginPath();
      ctx.arc(
        x + list.padX + list.pinSize / 2,
        cy,
        list.pinSize / 2,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.fillStyle = t.colors.value;
      ctx.fillText(
        field.label,
        x + list.padX + list.pinSize + list.labelGap,
        cy,
      );
    }
    const actionTop = y + list.padY + line.fields.length * list.rowHeight;
    ctx.strokeStyle = t.colors.nodeHeaderRule;
    ctx.lineWidth = list.separatorStroke;
    ctx.beginPath();
    ctx.moveTo(x, actionTop);
    ctx.lineTo(x + width, actionTop);
    ctx.stroke();
    const cy = actionTop + list.separatorStroke + list.rowHeight / 2;
    const chevron = canvasPaintTokens.node.line.chevron;
    const cx = x + list.padX + list.pinSize / 2;
    ctx.strokeStyle = t.colors.title;
    ctx.lineWidth = chevron.stroke;
    ctx.beginPath();
    ctx.moveTo(cx - chevron.width / 2, cy - chevron.height / 2);
    ctx.lineTo(cx, cy + chevron.height / 2);
    ctx.lineTo(cx + chevron.width / 2, cy - chevron.height / 2);
    ctx.stroke();
    ctx.fillStyle = t.colors.title;
    ctx.fillText(
      LINE_LIST_UNFOLD,
      x + list.padX + list.pinSize + list.labelGap,
      cy,
    );
    ctx.restore();
  }

  setOverlay(overlay: OverlayState): void {
    const previous = this.overlay;
    if (
      this.getDetailLevel() === "overview" &&
      (((this.scene.links.length >= 256 || this.scene.reroutes.length >= 256) &&
        (previous.dragOffsets === undefined) !==
          (overlay.dragOffsets === undefined)) ||
        (this.scene.links.length >= 256 &&
          (previous.resizePreview === undefined) !==
            (overlay.resizePreview === undefined)))
    ) {
      this.overlay = overlay;
      this.invalidate();
      return;
    }
    const nodes = new Set<string>();
    const local = new Set<keyof OverlayState>([
      "selection",
      "dragOffsets",
      "groupDragOffset",
      "receivingGroups",
      "resizePreview",
      "marquee",
      "ghostLink",
      "ghostLinks",
      "groupResizeGhost",
      "placementGhost",
      "hoveredLine",
      "bodyDropNode",
      "dropRow",
      "hoveredNode",
      "hoveredPin",
      "hoveredWidget",
      "hoveredBox",
      "hoveredButton",
      "pressedButton",
      "hoveredMember",
      "hoveredGrip",
      "memberDrag",
      "hoveredBadge",
      "hoveredMinimize",
      "textBoxLines",
      "pictureHeight",
      "textBoxEdge",
      "hoveredPreviewCaption",
      "previewEdge",
    ]);
    const transient = new Set<keyof OverlayState>([
      "dragOffsets",
      "groupDragOffset",
      "receivingGroups",
      "resizePreview",
      "textBoxLines",
      "pictureHeight",
      "marquee",
      "ghostLink",
      "ghostLinks",
      "groupResizeGhost",
      "placementGhost",
    ]);
    const keys = new Set([
      ...Object.keys(previous),
      ...Object.keys(overlay),
    ] as (keyof OverlayState)[]);
    for (const key of keys) {
      const before = previous[key];
      const after = overlay[key];
      if (before === after) continue;
      // The keyboard ring is painted above retained imagery, not into node tiles.
      if (key === "focusedTarget") continue;
      if (
        key === "hoveredLine" &&
        previous.hoveredLine !== undefined &&
        overlay.hoveredLine !== undefined &&
        previous.hoveredLine.nodeId === overlay.hoveredLine.nodeId &&
        previous.hoveredLine.key === overlay.hoveredLine.key
      ) {
        continue;
      }
      if (
        key === "selection" ||
        key === "linkSelection" ||
        key === "rerouteSelection" ||
        key === "groupSelection" ||
        key === "receivingGroups" ||
        key === "netViewSelection" ||
        key === "dropTargets" ||
        key === "hiddenLinkIds"
      ) {
        const left = previous[key];
        const right = overlay[key];
        const changed = [...(left ?? []), ...(right ?? [])].filter(
          (id) => !!left?.has(id) !== !!right?.has(id),
        );
        if (changed.length === 0) continue;
        if (key === "receivingGroups") continue;
        if (
          key === "selection" ||
          key === "groupSelection" ||
          key === "rerouteSelection" ||
          key === "netViewSelection"
        ) {
          for (const id of changed) nodes.add(id);
          continue;
        }
      }
      if (!local.has(key)) {
        this.overlay = overlay;
        this.invalidate();
        return;
      }
      if (transient.has(key)) {
        continue;
      } else {
        for (const state of [previous, overlay]) {
          const value = state[key];
          if (typeof value === "string") nodes.add(value);
          else if (value && "nodeId" in value) nodes.add(value.nodeId);
        }
      }
    }
    this.invalidateNodeTiles(nodes);
    this.overlay = overlay;
    this.invalidateNodeTiles(nodes);
    this.dirty = true;
    this.scheduleFrame();
  }

  getScene(): Scene {
    return this.scene;
  }

  private measureCtx: CanvasRenderingContext2D | null | undefined;

  /** Measure a tab's text in the font drawBadgeTabs paints it with. */
  private measureBadgeTabText(text: string): number {
    const ctx =
      this.measureCtx === undefined
        ? (this.measureCtx = this.canvas.getContext("2d"))
        : this.measureCtx;
    if (!ctx) return text.length * this.tokens.badgeTab.fontSize;
    return measureWidth(
      ctx,
      text,
      `${canvasPaintTokens.type.semiboldWeight} ${this.tokens.badgeTab.fontSize}px ${this.tokens.fontFamily}`,
    );
  }

  /** Measure widget-row text in the same font used by render(). */
  measureWidgetText(text: string): number {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return 0;
    ctx.save();
    ctx.font = `${this.tokens.fontSize}px ${this.tokens.fontFamily}`;
    const width = ctx.measureText(text).width;
    ctx.restore();
    return width;
  }

  /** How many lines a text box's value takes once wrapped as the box paints it. */
  textBoxContentLines(
    node: SceneNode,
    row: Extract<LayoutRow, { kind: "widget" }>,
  ): number {
    const ctx = this.canvas.getContext("2d");
    const value =
      row.derivedValue !== undefined
        ? row.derivedValue
        : node.node.values[row.valueKey];
    const text =
      value === undefined || value === null
        ? ""
        : formatWidgetValue(value, row.spec);
    if (!ctx) return text.split("\n").length;
    const t = this.tokens;
    const width =
      (row.width ?? node.layout.width - row.inset * 2) -
      t.multilineText.scrollbarWidth -
      t.multilineText.scrollbarInset -
      t.multilineText.textInset -
      t.multilineText.padding;
    ctx.save();
    ctx.font = `${t.multilineText.fontSize}px ${t.fontFamily}`;
    const lines = text
      .split("\n")
      .reduce((count, line) => count + wrapText(ctx, line, width).length, 0);
    ctx.restore();
    return lines;
  }

  /** Screen -> world coordinates. */
  toWorld(sx: number, sy: number): { x: number; y: number } {
    const { x, y, scale } = this.viewport;
    return { x: (sx - x) / scale, y: (sy - y) / scale };
  }

  private updateNodePaint(
    before: Readonly<Record<string, unknown>>,
    after: Readonly<Record<string, unknown>>,
    apply: () => void,
  ): void {
    const ids = new Set(
      [...Object.keys(before), ...Object.keys(after)].filter(
        (id) => !structuralEqual(before[id], after[id]),
      ),
    );
    if (ids.size === 0) {
      apply();
      return;
    }
    this.invalidateNodeTiles(ids);
    apply();
    this.invalidateNodeTiles(ids);
    this.requestRender();
  }

  setNodeStates(states: Readonly<Record<string, NodeProgress>>): void {
    const fedBefore = this.nothingFedNodes();
    this.updateNodePaint(this.nodeStates, states, () => {
      this.nodeStates = states;
      this.hasRunningNodes = Object.values(states).some(
        (state) => state.state === "running",
      );
      this.refreshNothing();
    });
    // A field fed by a skipped node reads "Nothing", so the nodes those
    // wires reach repaint with it.
    const fed = new Set([...fedBefore, ...this.nothingFedNodes()]);
    if (fed.size > 0) {
      this.invalidateNodeTiles(fed);
      this.requestRender();
    }
  }

  /** Recompute the values a finished run proved absent (see `nothingOutputs`). */
  private refreshNothing(): void {
    const outputs = new Set<string>();
    const inputs = new Set<string>();
    const links = new Set<string>();
    for (const node of this.scene.nodes) {
      if (this.nodeStates[node.id]?.state !== "skipped") continue;
      for (const pin of node.layout.pins)
        if (pin.direction === "out")
          outputs.add(`${node.id}\u0000${pin.portId}`);
    }
    for (const link of this.scene.links) {
      const from = link.from;
      if (
        (from.kind !== "port" && from.kind !== "widgetTap") ||
        this.nodeStates[from.node]?.state !== "skipped"
      )
        continue;
      links.add(link.id);
      if (link.to.kind === "port")
        inputs.add(`${link.to.node}\u0000${link.to.port}`);
    }
    this.nothingOutputs = outputs;
    this.nothingInputs = inputs;
    this.nothingLinks = links;
  }

  private nothingFedNodes(): Set<string> {
    const nodes = new Set<string>();
    for (const link of this.scene.links)
      if (this.nothingLinks.has(link.id) && link.to.kind === "port")
        nodes.add(link.to.node);
    return nodes;
  }

  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    if (reduced) {
      this.placements.clear();
      this.wirePlacements.clear();
      this.folds.clear();
      this.foldPaint.clear();
    }
    for (const listener of this.presentationListeners) listener();
    this.invalidate();
  }

  private fixedDetailMinScale: number;
  private automaticDetails = false;
  private viewportGesture = false;
  private detailSettleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly detailScaleListeners = new Set<(scale: number) => void>();

  setDetailMinScale(scale: number): void {
    this.fixedDetailMinScale = scale;
    this.refreshDetailMinScale();
  }

  setDetailMode(mode: "automatic" | "fixed"): void {
    this.automaticDetails = mode === "automatic";
    this.refreshDetailMinScale();
  }

  onDetailMinScaleChange(listener: (scale: number) => void): () => void {
    this.detailScaleListeners.add(listener);
    return () => this.detailScaleListeners.delete(listener);
  }

  setViewportGesture(active: boolean): void {
    if (this.viewportGesture === active) return;
    this.viewportGesture = active;
    if (active) {
      clearTimeout(this.detailSettleTimer);
      this.detailSettleTimer = undefined;
    } else this.refreshDetailMinScale();
  }

  refreshDetailMinScale(): void {
    if (
      this.automaticDetails &&
      (this.viewportGesture ||
        this.viewportAnimation !== undefined ||
        this.detailSettleTimer !== undefined)
    )
      return;
    const { x, y, scale } = this.viewport;
    const count = this.automaticDetails
      ? this.scene.nodes.filter(
          (node) =>
            node.x * scale + x <= this.canvas.clientWidth &&
            (node.x + node.layout.width) * scale + x >= 0 &&
            node.y * scale + y <= this.canvas.clientHeight &&
            (node.y + node.layout.height) * scale + y >= 0,
        ).length
      : 0;
    const threshold = this.automaticDetails
      ? count <= 40
        ? 0.15
        : count <= 150
          ? 0.22
          : 0.3
      : this.fixedDetailMinScale;
    if (this.tokens.detailMinScale === threshold) return;
    const previousDetailLevel = this.getDetailLevel();
    this.tokens = { ...this.tokens, detailMinScale: threshold };
    if (this.getDetailLevel() !== previousDetailLevel) this.invalidate();
    else this.requestRender();
    for (const listener of this.detailScaleListeners) listener(threshold);
  }

  setColors(
    colors: DesignTokens["colors"],
    typePaint?: Pick<DesignTokens, "typeColors" | "typeFallbackLightness">,
  ): void {
    this.tokens = {
      ...this.tokens,
      ...typePaint,
      colors,
      stateColors: {
        ...this.tokens.stateColors,
        pending: colors.pendingOutline,
        skipped: colors.skippedOutline,
      },
    };
    this.previewChecker = undefined;
    this.invalidate();
  }

  getTokens(): DesignTokens {
    return this.tokens;
  }

  private companions: CompanionMap = {};

  /** Companion (propagated) values per node/valueKey. Derived, never stored. */
  setCompanions(companions: CompanionMap): void {
    this.updateNodePaint(this.companions, companions, () => {
      this.companions = companions;
    });
  }

  private widgetFacts: Readonly<Record<string, Json>> = {};

  /**
   * What the host knows about this machine, keyed by widget kind, handed to
   * every closed row's view, such as the mounts a save target row names.
   */
  setWidgetFacts(facts: Readonly<Record<string, Json>>): void {
    if (structuralEqual(this.widgetFacts, facts)) return;
    this.widgetFacts = facts;
    this.invalidate();
  }

  private editorSummaries: EditorSummaryMap = {};

  /** What folded editor rows read, per node and value key. Derived, never stored. */
  setEditorSummaries(summaries: EditorSummaryMap): void {
    this.updateNodePaint(this.editorSummaries, summaries, () => {
      this.editorSummaries = summaries;
    });
  }

  private presence: readonly PresenceActor[] = [];

  /**
   * Remote participants to paint (shared sessions). Its OWN channel, not
   * OverlayState: the interaction controller replaces the overlay wholesale
   * on every gesture, which would clobber presence riding inside it - same
   * reasoning as setNodeStates/setCompanions.
   */
  setPresence(actors: readonly PresenceActor[]): void {
    this.presence = actors;
    this.requestRender();
  }

  getPresence(): readonly PresenceActor[] {
    return this.presence;
  }

  private rowMarks: RowMarkMap = {};
  private buttonPaint: ButtonPaintMap = {};
  private hasBusyButtons = false;

  /** Off and working buttons per node; a working button's spinner turns while any is set. */
  setButtonPaint(paint: ButtonPaintMap): void {
    this.updateNodePaint(this.buttonPaint, paint, () => {
      this.buttonPaint = paint;
      this.hasBusyButtons = Object.values(paint).some((buttons) =>
        Object.values(buttons).some((item) => item.kind === "busy"),
      );
    });
  }

  /**
   * The strongest problem per row. A row with a problem is outlined in that
   * problem's color: the field, or the input's row when it has no field.
   * Nothing is drawn at the node's edge for it.
   */
  setRowMarks(marks: RowMarkMap): void {
    this.updateNodePaint(this.rowMarks, marks, () => {
      this.rowMarks = marks;
    });
  }

  private previewHeadingControls: Readonly<Record<string, boolean>> = {};

  /**
   * Nodes whose host draws the open preview heading's count, size and
   * actions itself; false leaves only the fold arrow, without "Preview".
   */
  setPreviewHeadingControls(nodes: Readonly<Record<string, boolean>>): void {
    this.updateNodePaint(this.previewHeadingControls, nodes, () => {
      this.previewHeadingControls = nodes;
    });
  }

  private videoPreviewPlayers: Readonly<Record<string, boolean>> = {};

  /** Only a mounted player replaces the canvas poster; capped previews keep it. */
  setVideoPreviewPlayers(nodes: Readonly<Record<string, boolean>>): void {
    this.updateNodePaint(this.videoPreviewPlayers, nodes, () => {
      this.videoPreviewPlayers = nodes;
    });
  }

  getRowMarks(): RowMarkMap {
    return this.rowMarks;
  }

  private problemRowHighlight:
    | { readonly nodeId: string; readonly row: string }
    | undefined;

  getProblemRowHighlight():
    | { readonly nodeId: string; readonly row: string }
    | undefined {
    return this.problemRowHighlight;
  }

  /** The row whose line is pointed at in the node's problem box, drawn stronger. */
  setProblemRowHighlight(
    highlight: { readonly nodeId: string; readonly row: string } | undefined,
  ): void {
    const previous = this.problemRowHighlight;
    if (
      previous?.nodeId === highlight?.nodeId &&
      previous?.row === highlight?.row
    )
      return;
    const ids = new Set(
      [previous?.nodeId, highlight?.nodeId].filter(
        (id): id is string => id !== undefined,
      ),
    );
    this.invalidateNodeTiles(ids);
    this.problemRowHighlight = highlight;
    this.requestRender();
  }

  private paintRowProblem(
    ctx: CanvasRenderingContext2D,
    nodeId: string,
    key: string,
    rect: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radius: number;
    },
  ): void {
    const color = this.rowProblemColor(nodeId, key);
    if (color === undefined) return;
    const highlighted =
      this.problemRowHighlight?.nodeId === nodeId &&
      this.problemRowHighlight.row === key;
    const paint = canvasPaintTokens.widget;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = highlighted
      ? paint.problemHighlightStroke
      : paint.diagnosticStroke;
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.width, rect.height, rect.radius);
    if (highlighted) {
      const alpha = ctx.globalAlpha;
      ctx.globalAlpha = alpha * paint.problemHighlightOpacity;
      ctx.fill();
      ctx.globalAlpha = alpha;
    }
    ctx.stroke();
  }

  private rowProblemColor(nodeId: string, key: string): string | undefined {
    const kind: ProblemKind | undefined = this.rowMarks[nodeId]?.[key];
    return kind === undefined
      ? undefined
      : kind === "error"
        ? this.tokens.colors.error
        : PROBLEM_WARNING_BADGE.color;
  }

  private rowDrags: Readonly<Record<string, RowDrag>> = {};
  private dragLabelFit: { width?: number } = {};

  setRowDrag(drag: RowDrag | undefined): void {
    const previous =
      drag === undefined ? undefined : this.rowDrags[drag.nodeId];
    if (previous === undefined || previous.valueKey !== drag?.valueKey)
      this.dragLabelFit = {};
    const next = drag === undefined ? {} : { [drag.nodeId]: drag };
    this.updateNodePaint(this.rowDrags, next, () => {
      this.rowDrags = next;
    });
  }

  private openRows: Readonly<Record<string, string>> = {};

  /**
   * The row whose field is open over the canvas. The canvas leaves that row
   * unpainted, except a Repeat mark that keeps its pressed face beside its list.
   */
  setOpenRow(
    row: { readonly nodeId: string; readonly valueKey: string } | undefined,
  ): void {
    const next = row === undefined ? {} : { [row.nodeId]: row.valueKey };
    this.updateNodePaint(this.openRows, next, () => {
      this.openRows = next;
    });
  }

  private boundaryFocus: BoundaryFocusMarks | undefined;

  /**
   * Marks the selected boundary item in the selection color: its row on the
   * boundary pseudo-node, and the inner pins and field rows it goes to.
   */
  setBoundaryFocus(focus: BoundaryFocusMarks | undefined): void {
    const perNode = (
      marks: BoundaryFocusMarks | undefined,
    ): Record<string, readonly string[]> => {
      const out: Record<string, string[]> = {};
      for (const [prefix, map] of [
        ["in", marks?.inputs ?? {}],
        ["out", marks?.outputs ?? {}],
      ] as const) {
        for (const [nodeId, keys] of Object.entries(map))
          (out[nodeId] ??= []).push(
            ...[...keys].map((key) => `${prefix}:${key}`),
          );
      }
      return out;
    };
    const before = this.boundaryFocus;
    this.updateNodePaint(perNode(before), perNode(focus), () => {
      this.boundaryFocus = focus;
    });
    if (before?.side === focus?.side && before?.item === focus?.item) return;
    for (const bnode of this.scene.boundaryNodes) {
      if (bnode.side !== before?.side && bnode.side !== focus?.side) continue;
      this.invalidateGraphBounds({
        minX: bnode.x,
        minY: bnode.y,
        maxX: bnode.x + bnode.layout.width,
        maxY: bnode.y + bnode.layout.height,
      });
    }
    this.requestRender();
  }

  private lensCapabilities: RendererLensCapabilities = {};

  setLensCapabilities(capabilities: RendererLensCapabilities): void {
    if (
      this.lensCapabilities.nodeBodyContent === capabilities.nodeBodyContent &&
      this.lensCapabilities.widgetRowAffordance ===
        capabilities.widgetRowAffordance &&
      this.lensCapabilities.previewSurfaceAffordance ===
        capabilities.previewSurfaceAffordance
    )
      return;
    this.lensCapabilities = capabilities;
    this.invalidate();
  }

  getLensCapabilities(): RendererLensCapabilities {
    return this.lensCapabilities;
  }

  /** Field controls and editors stop before a lens control's trailing slot. */
  widgetContentWidth(
    node: SceneNode,
    row: Extract<LayoutRow, { kind: "widget" }>,
  ): number {
    const width = row.width ?? node.layout.width - row.inset * 2;
    if (this.lensCapabilities.widgetRowAffordance?.(node, row) === undefined)
      return width;
    return Math.max(
      0,
      widgetRowAffordanceRect(width, this.tokens.rowHeight).x -
        CONTROLLER_CHIP_TEXT_GAP,
    );
  }

  /** Hidden steppers leave the whole automatic readout available for inspection. */
  widgetRowStepperZone(
    node: SceneNode,
    row: Extract<LayoutRow, { kind: "widget" }>,
    driven?: { readonly value?: Json },
  ): number {
    const display = this.widgetPaintState(node, row, driven);
    if (display.companion !== undefined || row.automatic === undefined)
      return this.tokens.rowGeometry.stepperZone;
    const ctx = this.canvas.getContext("2d")!;
    ctx.save();
    ctx.font = `${this.tokens.fontSize}px ${this.tokens.fontFamily}`;
    const layout = automaticNumberLayout(
      row,
      display.value,
      this.widgetContentWidth(node, row),
      this.tokens,
      ctx,
    );
    ctx.restore();
    return layout?.stepperZone ?? this.tokens.rowGeometry.stepperZone;
  }

  /** The value and wire state shared by field painting and label-mark hit testing. */
  widgetPaintState(
    node: SceneNode,
    row: Extract<LayoutRow, { kind: "widget" }>,
    driven?: { readonly value?: Json },
  ): Pick<WidgetPaintArgs, "value" | "companion" | "connected"> {
    const arriving = this.rowCompanion(node.id, row, driven);
    const companion = arriving?.state === "unknown" ? undefined : arriving;
    const written =
      row.editor === true && row.viewId === "core.saveTarget"
        ? Object.values(row.parts?.writes ?? {})
        : [];
    const connected =
      arriving !== undefined ||
      (written.length > 0 &&
        written.every(
          (inputId) =>
            this.rowCompanion(node.id, {
              ...row,
              inputId,
              valueKey: inputId,
            }) !== undefined,
        ));
    const drag =
      this.rowDrags[node.id]?.valueKey === row.valueKey
        ? this.rowDrags[node.id]
        : undefined;
    const automatic =
      drag === undefined &&
      row.spec.automatic === true &&
      node.node.values[row.valueKey] === undefined;
    return {
      value:
        drag !== undefined
          ? drag.value
          : companion === undefined &&
              this.editorSummaries[node.id]?.[row.valueKey]?.value !== undefined
            ? this.editorSummaries[node.id]![row.valueKey]!.value
            : row.derivedValue !== undefined
              ? row.derivedValue
              : automatic
                ? effectiveWidgetDefault(row.spec)
                : node.node.values[row.valueKey],
      ...(companion !== undefined ? { companion } : {}),
      connected,
    };
  }

  getDesignTokens(): DesignTokens {
    return this.tokens;
  }

  setTypeDisplayNames(
    typeDisplayNames: DesignTokens["typeDisplayNames"],
  ): void {
    if (structuralEqual(this.tokens.typeDisplayNames, typeDisplayNames)) return;
    this.tokens = { ...this.tokens, typeDisplayNames };
    this.invalidate();
  }

  getDetailLevel(): CanvasDetailLevel {
    return canvasDetailLevel(this.viewport.scale, this.tokens.detailMinScale);
  }

  private badges: BadgeMap = {};

  /** Header badges per node (subgraph marker, error chip, extensions). */
  setBadges(badges: BadgeMap): void {
    this.updateNodePaint(this.badges, badges, () => {
      this.badges = badges;
    });
  }

  getBadges(): BadgeMap {
    return this.badges;
  }

  private badgeLayoutOptions(node: SceneNode) {
    const tokens = this.tokens;
    const badges = this.badges[node.id] ?? [];
    const state = this.nodeStates[node.id]?.state;
    const missing = node.unrecognized === true || node.missingSchema === true;
    const strong =
      missing ||
      state === "running" ||
      state === "done" ||
      state === "error" ||
      badges.some((badge) => badge.id === PROBLEM_ERROR_BADGE.id);
    const paint = canvasPaintTokens.node.outline;
    const stroke = screenAwareStroke(
      missing
        ? paint.idle * paint.unrecognizedFactor
        : strong
          ? paint.strong
          : paint.idle,
      this.viewport.scale,
      strong ? paint.strongScreen : paint.screen,
    );
    const hovered = this.overlay.hoveredBadge;
    let outset = stroke / 2;
    if (this.overlay.bodyDropNode === node.id) {
      const drop = canvasPaintTokens.node.drop;
      outset = Math.max(
        outset,
        drop.outset +
          screenAwareStroke(drop.stroke, this.viewport.scale, drop.stroke) / 2,
      );
    }
    if (this.scopeHighlight?.nodes.has(node.id)) {
      const scope = canvasPaintTokens.node.scope;
      outset = Math.max(
        outset,
        scope.outset +
          screenAwareStroke(
            scope.stroke,
            this.viewport.scale,
            scope.minScreenStroke,
          ) /
            2,
      );
    }
    return {
      tokens,
      outset,
      ...(hovered?.nodeId === node.id ? { hoveredId: hovered.badgeId } : {}),
      measureLabel: (text: string) => this.measureBadgeTabText(text),
    };
  }

  /** Supply live resize/drag node geometry when computing camera/tile extents. */
  getNodeBadgeBounds(node: SceneNode) {
    return nodeBadgeBounds(
      node,
      this.badges[node.id] ?? [],
      this.badgeLayoutOptions(node),
    );
  }

  /** Bounds of a node with its tabs, or undefined when it has no badges, so badge-free nodes skip the layout. */
  private badgedNodeBounds(node: SceneNode) {
    return this.badges[node.id]?.length
      ? this.getNodeBadgeBounds(node)
      : undefined;
  }

  getNodeBadgeLayout(node: SceneNode): readonly BadgePlacement[] {
    return layoutNodeBadges(
      node,
      this.badges[node.id] ?? [],
      this.badgeLayoutOptions(node),
    );
  }

  /** World title box shared by painting and the name editor. */
  getNodeTitleRect(node: SceneNode, badges = this.getNodeBadgeLayout(node)) {
    const t = this.tokens;
    const headerX = node.x + (node.frame?.header?.x ?? 0);
    let x = headerX + TITLE_START;
    if (
      node.regionKind !== undefined &&
      node.regionKind !== "repeat" &&
      this.getDetailLevel() !== "overview"
    ) {
      const paint = canvasPaintTokens.region;
      const ctx = this.canvas.getContext("2d")!;
      ctx.save();
      ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${Math.max(paint.fontMinSize, t.titleFontSize - paint.fontReduction)}px ${t.fontFamily}`;
      x +=
        paint.labelInset +
        ctx.measureText(node.regionKind).width +
        paint.titleGap;
      ctx.restore();
    }
    const marks = badges.filter((entry) => entry.badge.placement === "title");
    const right =
      marks.length > 0
        ? Math.min(...marks.map((entry) => entry.x))
        : headerX + (node.frame?.header?.width ?? node.layout.width) - t.padX;
    const height = t.titleFontSize * canvasPaintTokens.type.titleEditorLeading;
    return {
      x,
      y: node.y + (node.layout.headerHeight - height) / 2,
      width: Math.max(0, right - x - canvasPaintTokens.node.titleBadgeGap),
      height,
    };
  }

  private paintedTitle(node: SceneNode): string {
    const status = this.nodeDecorations[node.id]?.status;
    return status === undefined
      ? node.layout.title
      : `${node.layout.title} (${status})`;
  }

  /** Whether the title is painted cut with an ellipsis at the current zoom, so a hover can show it whole. */
  isNodeTitleCut(node: SceneNode): boolean {
    const t = this.tokens;
    const overview = this.getDetailLevel() === "overview";
    if (!overview && t.titleOverflow !== "ellipsis") return false;
    const room = overview
      ? node.layout.width - TITLE_START - t.padX
      : this.getNodeTitleRect(node).width;
    const ctx = this.canvas.getContext("2d")!;
    ctx.save();
    ctx.font = `${node.layout.titleRenamed ? "italic " : ""}${canvasPaintTokens.type.semiboldWeight} ${t.titleFontSize}px ${t.fontFamily}`;
    const width = measureWidth(ctx, this.paintedTitle(node));
    ctx.restore();
    return width > room;
  }

  /** The words actually painted, so help can distinguish a full label from a cut or hidden one. */
  getBadgeText(entry: BadgePlacement): string {
    const { badge } = entry;
    if (badge.placement === "title")
      return badge.count === undefined
        ? ""
        : badge.bare === true
          ? `x${badge.count}`
          : String(badge.count);
    if (entry.compact && badge.icon !== undefined) return "";
    const ctx = this.canvas.getContext("2d")!;
    const paint = { ...canvasPaintTokens.badge.tab, ...this.tokens.badgeTab };
    const width = entry.overflow
      ? entry.width
      : Math.max(
          0,
          entry.width -
            paint.padding * 2 -
            (badge.icon === undefined ? 0 : paint.iconSize + paint.iconGap) -
            (badge.iterationArrows !== undefined && !entry.compact
              ? 2 * (paint.iconSize + paint.iconGap)
              : 0),
        );
    ctx.save();
    ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${paint.fontSize}px ${this.tokens.fontFamily}`;
    const text = fitText(ctx, badge.glyph, width);
    ctx.restore();
    return text;
  }

  private nodeDecorations: Readonly<Record<string, NodeDecoration>> = {};

  setNodeDecorations(
    decorations: Readonly<Record<string, NodeDecoration>>,
  ): void {
    this.updateNodePaint(this.nodeDecorations, decorations, () => {
      this.nodeDecorations = decorations;
    });
  }

  getNodeDecorations(): Readonly<Record<string, NodeDecoration>> {
    return this.nodeDecorations;
  }

  private toolbox: readonly ToolboxRow[] = [];

  /** Selection toolbox rows (host-derived, like badges). */
  setToolbox(rows: readonly ToolboxRow[]): void {
    if (this.toolbox.length === 0 && rows.length === 0) return;
    this.toolbox = rows;
    this.requestRender();
  }

  /**
   * Live toolbox placement, or undefined when hidden: no buttons, no node
   * selection, or a marquee, wire, node drag or resize in flight - chrome
   * must never cover the drop target. It follows the selection where this
   * frame paints it: open-in-place
   * and fold morphs, and the grow-in of placed nodes. One shared answer for
   * drawing AND hit-testing, so a click can never land on an invisible button.
   */
  getToolboxLayout(): ToolboxLayout | undefined {
    if (this.toolbox.length === 0) return undefined;
    if (this.getDetailLevel() === "overview") return undefined;
    const o = this.overlay;
    if (
      o.marquee ||
      o.ghostLink ||
      o.ghostLinks ||
      o.resizePreview ||
      o.dragOffsets?.size
    )
      return undefined;
    if (!o.selection || o.selection.size === 0) return undefined;
    const union = this.selectionUnionOutlineRect();
    const unionOuterTop = union
      ? union.y - MULTI_SELECTION_OUTLINE_STROKE_WIDTH / this.viewport.scale / 2
      : undefined;
    const off = (id: string) => o.dragOffsets?.get(id) ?? ZERO_OFFSET;
    let attachedBadgeTop: number | undefined;
    const nodes: SceneNode[] = [];
    for (const sceneNode of this.scene.nodes) {
      if (!o.selection.has(sceneNode.id)) continue;
      const live = this.nodeForPaint(sceneNode);
      const moved = live;
      // A placed node grows in about its center, tabs included.
      const { scale } = this.nodePresentationForPaint(live.id);
      const { width, height } = moved.layout;
      const centerY = moved.y + height / 2;
      const scaleY = (y: number) => centerY + (y - centerY) * scale;
      for (const entry of this.getNodeBadgeLayout(moved)) {
        if ((entry.badge.placement ?? "above") !== "above") continue;
        attachedBadgeTop = Math.min(
          attachedBadgeTop ?? Infinity,
          scaleY(entry.y),
        );
      }
      nodes.push(
        scale === 1
          ? moved
          : {
              ...moved,
              x: moved.x + (width * (1 - scale)) / 2,
              y: scaleY(moved.y),
              layout: {
                ...moved.layout,
                width: width * scale,
                height: height * scale,
              },
            },
      );
    }
    const boundaryNodes = this.scene.boundaryNodes
      .filter((node) => o.selection!.has(boundarySceneId(node.side)))
      .map((node) => {
        const { dx, dy } = off(boundarySceneId(node.side));
        return { ...node, x: node.x + dx, y: node.y + dy };
      });
    const badgeDefinesOccupiedTop =
      attachedBadgeTop !== undefined &&
      (unionOuterTop === undefined || attachedBadgeTop <= unionOuterTop);
    const occupiedTop =
      attachedBadgeTop === undefined
        ? unionOuterTop
        : unionOuterTop === undefined
          ? attachedBadgeTop
          : Math.min(unionOuterTop, attachedBadgeTop);
    return toolboxLayout(
      { ...this.scene, nodes, boundaryNodes },
      o.selection,
      this.toolbox,
      this.viewport.scale,
      occupiedTop,
      badgeDefinesOccupiedTop ? TOOLBOX_GAP_FROM_ATTACHED_BADGE : undefined,
    );
  }

  /** Bounds of the painted heterogeneous selection union, before stroke outset. */
  private selectionUnionOutlineRect():
    | { x: number; y: number; width: number; height: number }
    | undefined {
    const boxes: { x1: number; y1: number; x2: number; y2: number }[] = [];
    const off = (id: string) =>
      this.overlay.dragOffsets?.get(id) ?? ZERO_OFFSET;
    const rerouteRadius = detailRadius(
      REROUTE_RADIUS,
      this.viewport.scale,
      this.getDetailLevel(),
    );
    const tabsShown = this.getDetailLevel() !== "overview";
    for (const sceneNode of this.scene.nodes) {
      if (!this.overlay.selection?.has(sceneNode.id)) continue;
      // The box goes around the node's tabs, never through them.
      const node = this.nodeForPaint(sceneNode);
      const b = (tabsShown ? this.badgedNodeBounds(node) : undefined) ?? {
        x: node.x,
        y: node.y,
        width: node.layout.width,
        height: node.layout.height,
      };
      boxes.push({ x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height });
    }
    for (const node of this.scene.boundaryNodes) {
      const id = boundarySceneId(node.side);
      if (!this.overlay.selection?.has(id)) continue;
      const o = off(id);
      boxes.push({
        x1: node.x + o.dx,
        y1: node.y + o.dy,
        x2: node.x + o.dx + node.layout.width,
        y2: node.y + o.dy + node.layout.height,
      });
    }
    for (const reroute of this.scene.reroutes) {
      if (!this.overlay.rerouteSelection?.has(reroute.id)) continue;
      const o = off(reroute.id);
      boxes.push({
        x1: reroute.x + o.dx - rerouteRadius,
        y1: reroute.y + o.dy - rerouteRadius,
        x2: reroute.x + o.dx + rerouteRadius,
        y2: reroute.y + o.dy + rerouteRadius,
      });
    }
    for (const stub of this.scene.netStubs) {
      if (!this.overlay.netViewSelection?.has(stub.id)) continue;
      const o = off(stub.id);
      boxes.push({
        x1: stub.x + o.dx,
        y1: stub.y + o.dy,
        x2: stub.x + o.dx + stub.width,
        y2: stub.y + o.dy + stub.height,
      });
    }
    for (const group of this.scene.groups) {
      if (!this.overlay.groupSelection?.has(group.id)) continue;
      const groupOffset = this.overlay.groupDragOffset;
      const selectedOffset = off(group.id);
      const dx =
        selectedOffset.dx +
        (groupOffset?.groupId === group.id ? groupOffset.dx : 0);
      const dy =
        selectedOffset.dy +
        (groupOffset?.groupId === group.id ? groupOffset.dy : 0);
      boxes.push({
        x1: group.x + dx,
        y1: group.y + dy,
        x2: group.x + dx + group.width,
        y2: group.y + dy + group.height,
      });
    }
    if (boxes.length < 2) return undefined;
    const x1 =
      Math.min(...boxes.map((box) => box.x1)) - MULTI_SELECTION_OUTLINE_PAD;
    const y1 =
      Math.min(...boxes.map((box) => box.y1)) - MULTI_SELECTION_OUTLINE_PAD;
    const x2 =
      Math.max(...boxes.map((box) => box.x2)) + MULTI_SELECTION_OUTLINE_PAD;
    const y2 =
      Math.max(...boxes.map((box) => box.y2)) + MULTI_SELECTION_OUTLINE_PAD;
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }

  private previews: PreviewMap = {};
  private outputTexts: OutputTextMap = {};

  private outputTextLineCount(layout: NodeLayout, text: string): number {
    return CanvasRenderer.outputTextLineCount(
      layout,
      text,
      this.canvas,
      this.tokens,
    );
  }

  private static valueRowText(
    preview: NodePreview | undefined,
    layout: NodeLayout,
    canvas: HTMLCanvasElement | undefined,
    tokens: DesignTokens,
  ): string | undefined {
    const value = preview?.value;
    if (value?.kind === "message" && value.empty === true) return value.message;
    if (value?.kind === "lines" && value.lines.length === 1)
      return value.lines[0];
    if (
      value?.kind === "text" &&
      CanvasRenderer.outputTextLineCount(layout, value.text, canvas, tokens) ===
        1
    )
      return value.text;
    return undefined;
  }

  private static previewTitleSuffix(
    node: SceneNode,
    preview: NodePreview | undefined,
    tokens: DesignTokens,
  ): string {
    const typeId =
      node.previewKindInTitle !== true || node.previewType === undefined
        ? undefined
        : canonicalTypeIdOf(node.previewType);
    const kind =
      typeId === undefined
        ? undefined
        : previewKindLabel(typeId, tokens.typeDisplayNames);
    const undecided = node.layout.pins.some(
      (pin) =>
        pin.direction === "in" && (atomNamesOf(pin.type)?.length ?? 0) > 1,
    );
    return [
      node.layout.titleSuffix,
      undecided
        ? undefined
        : preview?.value?.kind === "message" && preview.value.empty === true
          ? preview.caption
          : kind,
    ]
      .filter((part) => part !== undefined && part !== "")
      .join(" ");
  }

  private static outputTextLineCount(
    layout: NodeLayout,
    text: string,
    canvas: HTMLCanvasElement | undefined,
    tokens: DesignTokens,
  ): number {
    const maxWidth = Math.max(
      0,
      layout.width -
        tokens.padX * 2 -
        canvasPaintTokens.preview.outputPadding * 2,
    );
    const canonical = text.replace(/\r\n?/g, "\n").split("\n");
    const ctx = canvas?.getContext("2d");
    if (ctx == null)
      return Math.max(
        1,
        Math.min(canvasPaintTokens.node.textOutputMaxRows, canonical.length),
      );
    ctx.save();
    ctx.font = `italic ${tokens.fontSize}px ${tokens.fontFamily}`;
    let count = 0;
    for (const line of canonical) {
      count += wrapText(
        ctx,
        line,
        maxWidth,
        canvasPaintTokens.node.textOutputMaxRows - count,
      ).length;
      if (count >= canvasPaintTokens.node.textOutputMaxRows) break;
    }
    ctx.restore();
    return Math.max(
      1,
      Math.min(canvasPaintTokens.node.textOutputMaxRows, count),
    );
  }

  /** A decoded preview picture, or a rounded widget thumbnail without a checker. */
  private paintPreviewPicture(
    ctx: CanvasRenderingContext2D,
    image: CanvasImageSource,
    fit: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    },
    pixelOwner?: SceneNode,
    radius?: number,
  ): void {
    const t = this.tokens;
    if (typeof ctx.getTransform === "function" && ctx.canvas !== undefined) {
      // A picture wholly outside the areas being painted would be clipped away; skip the work.
      const m = ctx.getTransform();
      const xs = [fit.x, fit.x + fit.width].flatMap((x) =>
        [fit.y, fit.y + fit.height].map((y) => m.a * x + m.c * y + m.e),
      );
      const ys = [fit.x, fit.x + fit.width].flatMap((x) =>
        [fit.y, fit.y + fit.height].map((y) => m.b * x + m.d * y + m.f),
      );
      const left = Math.min(...xs),
        right = Math.max(...xs),
        top = Math.min(...ys),
        bottom = Math.max(...ys);
      const areas = this.partialTilePaint ?? [
        { left: 0, top: 0, right: ctx.canvas.width, bottom: ctx.canvas.height },
      ];
      if (
        !areas.some(
          (area) =>
            right > area.left &&
            left < area.right &&
            bottom > area.top &&
            top < area.bottom,
        )
      )
        return;
    }
    const m = ctx.getTransform();
    // Reuse opaque device pixels, including their antialiased edges, rather than
    // sampling an unchanged decoded picture again when nearby content changes.
    const cacheKey =
      pixelOwner !== undefined &&
      typeof ImageBitmap !== "undefined" &&
      image instanceof ImageBitmap &&
      ctx.globalAlpha === 1 &&
      this.previews[pixelOwner.id]?.animation === undefined &&
      typeof OffscreenCanvas !== "undefined" &&
      ctx.canvas instanceof OffscreenCanvas &&
      m.a > 0 &&
      m.d > 0 &&
      m.b === 0 &&
      m.c === 0
        ? JSON.stringify([
            pixelOwner.id,
            this.nodeBodyFill(pixelOwner),
            radius,
            m.a,
            m.d,
            m.e,
            m.f,
            fit.x,
            fit.y,
            fit.width,
            fit.height,
            ctx.canvas.width,
            ctx.canvas.height,
          ])
        : undefined;
    const cached =
      cacheKey === undefined ? undefined : this.previewPixels.get(cacheKey);
    if (cached !== undefined) {
      this.previewPixels.delete(cacheKey!);
      this.previewPixelCount -= cached.pixels.width * cached.pixels.height;
      if (cached.image === image) {
        this.previewPixels.set(cacheKey!, cached);
        this.previewPixelCount += cached.pixels.width * cached.pixels.height;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(cached.pixels, cached.left, cached.top);
        ctx.restore();
        return;
      }
    }
    if (radius === undefined && this.previewChecker === undefined) {
      const size = canvasPaintTokens.preview.checkerSize;
      const half = size / 2;
      const tile =
        typeof OffscreenCanvas === "undefined"
          ? this.canvas.ownerDocument.createElement("canvas")
          : new OffscreenCanvas(size, size);
      tile.width = tile.height = size;
      const tileContext = tile.getContext("2d")! as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D;
      tileContext.fillStyle = t.colors.previewChecker;
      tileContext.fillRect(0, 0, size, size);
      tileContext.fillStyle = t.colors.previewCheckerAlt;
      tileContext.fillRect(0, 0, half, half);
      tileContext.fillRect(half, half, half, half);
      this.previewChecker = ctx.createPattern(tile, "repeat");
    }
    // Squares start at the picture's top-left corner, so they move with the
    // node and scale with it instead of sliding under it on a graph-fixed grid.
    if (radius === undefined)
      this.previewChecker?.setTransform({ e: fit.x, f: fit.y });
    // The checker stops one device pixel inside the picture: an edge that
    // falls part way across a pixel would otherwise show the checker through
    // the picture's partly covered edge pixels as a dashed line.
    const inset =
      1 / (this.viewport.scale * (globalThis.devicePixelRatio ?? 1));
    if (radius === undefined) {
      ctx.fillStyle = this.previewChecker ?? t.colors.previewChecker;
      ctx.fillRect(
        fit.x + inset,
        fit.y + inset,
        Math.max(0, fit.width - inset * 2),
        Math.max(0, fit.height - inset * 2),
      );
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(fit.x, fit.y, fit.width, fit.height, radius);
      ctx.clip();
    }
    try {
      paintContainedImage(ctx, image, fit);
    } catch {
      // A closed/detached ImageBitmap must never kill the frame loop.
    } finally {
      if (radius !== undefined) ctx.restore();
    }
    if (cacheKey !== undefined) {
      const left = Math.max(0, Math.floor(m.a * fit.x + m.e) - 1);
      const top = Math.max(0, Math.floor(m.d * fit.y + m.f) - 1);
      const width =
        Math.min(
          ctx.canvas.width,
          Math.ceil(m.a * (fit.x + fit.width) + m.e) + 1,
        ) - left;
      const height =
        Math.min(
          ctx.canvas.height,
          Math.ceil(m.d * (fit.y + fit.height) + m.f) + 1,
        ) - top;
      const count = width * height;
      const budget = this.canvas.width * this.canvas.height;
      if (width <= 0 || height <= 0 || count > budget) return;
      try {
        const snapshot = ctx.getImageData(left, top, width, height);
        // Opaque node interiors can be copied exactly, without blending twice.
        for (let index = 3; index < snapshot.data.length; index += 4)
          if (snapshot.data[index] !== 255) return;
        while (this.previewPixelCount + count > budget) {
          const oldest = this.previewPixels.entries().next().value!;
          this.previewPixels.delete(oldest[0]);
          this.previewPixelCount -=
            oldest[1].pixels.width * oldest[1].pixels.height;
        }
        const pixels = new OffscreenCanvas(width, height);
        pixels.getContext("2d")!.putImageData(snapshot, 0, 0);
        this.previewPixels.set(cacheKey, {
          nodeId: pixelOwner!.id,
          image,
          pixels,
          left,
          top,
        });
        this.previewPixelCount += count;
      } catch {
        // Cross-origin pictures still paint when their pixels cannot be read.
      }
    }
  }

  /**
   * The caption row over a preview or text result: an arrow when it folds,
   * the word, and at the right end what the region holds. Folded, a small
   * picture stands before that detail.
   */
  private paintPreviewCaption(
    ctx: CanvasRenderingContext2D,
    rect: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    },
    caption: {
      readonly arrow?: "open" | "folded" | undefined;
      readonly label: string;
      readonly icon?: "image" | "film" | "audio-lines" | undefined;
      readonly iconColor?: string | undefined;
      readonly detail: string;
      readonly detailParts?: readonly string[] | undefined;
      readonly detailColor: string;
      readonly detailFont: string;
      readonly thumbnail?: CanvasImageSource;
      readonly thumbnailSize?: {
        readonly width?: number;
        readonly height?: number;
      };
      readonly hovered: boolean;
      readonly pixelOwner?: SceneNode | undefined;
    },
  ): void {
    const t = this.tokens;
    const paint = canvasPaintTokens.preview.caption;
    const cy = rect.y + rect.height / 2;
    if (caption.hovered) {
      ctx.fillStyle = t.colors.widgetRaised;
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.width, rect.height, paint.radius);
      ctx.fill();
    }
    const ink =
      caption.arrow === undefined
        ? t.colors.valueMark
        : caption.hovered
          ? t.colors.title
          : t.colors.label;
    let x = rect.x + paint.padLeft;
    if (caption.arrow !== undefined) {
      const arrowWidth = canvasPaintTokens.node.section.arrowHalfWidth * 2;
      ctx.fillStyle = ink;
      paintDisclosureArrow(
        ctx,
        x + arrowWidth / 2,
        cy,
        caption.arrow === "open",
      );
      x += arrowWidth + paint.gap;
    }
    if (caption.icon !== undefined) {
      paintToolboxIcon(
        ctx,
        caption.icon,
        x,
        cy - t.fontSize / 2,
        t.fontSize,
        caption.iconColor ?? caption.detailColor,
      );
      x += t.fontSize + paint.gap;
    }
    const right = rect.x + rect.width - paint.padRight;
    ctx.font = `${t.fontSize}px ${t.fontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = ink;
    const label = fitText(ctx, caption.label, Math.max(0, right - x));
    ctx.fillText(label, x, cy);
    const room = Math.max(
      0,
      right - (x + measureWidth(ctx, label) + paint.gap),
    );
    const size = caption.thumbnailSize;
    const thumbWidth =
      caption.thumbnail === undefined
        ? 0
        : size !== undefined && (size.width ?? 0) > 0 && (size.height ?? 0) > 0
          ? Math.min(
              paint.thumbMaxWidth,
              (paint.thumbHeight * size.width!) / size.height!,
            )
          : paint.thumbMaxWidth;
    ctx.font = caption.detailFont;
    const fixedDetail = caption.detailParts?.[0] ?? "";
    const thumb =
      thumbWidth > 0 &&
      room >= thumbWidth + paint.gap + measureWidth(ctx, fixedDetail);
    ctx.fillStyle = caption.detailColor;
    ctx.textAlign = "right";
    const detailRoom = Math.max(0, room - (thumb ? thumbWidth + paint.gap : 0));
    let detail = caption.detail;
    if (caption.detailParts !== undefined) {
      const parts = [...caption.detailParts];
      while (
        parts.length > 0 &&
        measureWidth(ctx, parts.join(" ")) > detailRoom
      )
        parts.pop();
      detail = parts.join(" ");
    } else detail = fitText(ctx, detail, detailRoom);
    ctx.fillText(detail, right, cy);
    if (thumb) {
      const detailWidth =
        detail === "" ? 0 : measureWidth(ctx, detail) + paint.gap;
      const box = {
        x: right - detailWidth - thumbWidth,
        y: cy - paint.thumbHeight / 2,
        width: thumbWidth,
        height: paint.thumbHeight,
      };
      this.paintPreviewPicture(
        ctx,
        caption.thumbnail!,
        size === undefined ? box : containRect(box, size),
        caption.hovered ? undefined : caption.pixelOwner,
      );
    }
    ctx.textAlign = "left";
  }

  /** Project a measurement scene with the same preview/text regions the canvas paints, without installing it. */
  sceneWithBodyRegions(
    scene: Scene,
    previews: PreviewMap = this.previews,
    outputTexts: OutputTextMap = this.outputTexts,
  ): Scene {
    return CanvasRenderer.sceneWithBodyRegions(
      scene,
      this.canvas,
      this.tokens,
      previews,
      outputTexts,
      this.scene,
    );
  }

  private readonly keptBodyRegions = new Map<string, KeptBodyRegion>();

  /** The scene to install, with body regions; only installed scenes keep measured bodies for the next one. */
  private measuredScene(scene: Scene): Scene {
    return CanvasRenderer.sceneWithBodyRegions(
      scene,
      this.canvas,
      this.tokens,
      this.previews,
      this.outputTexts,
      this.scene,
      this.keptBodyRegions,
    );
  }

  /** Measure body regions before a renderer exists, including in command workers. */
  static sceneWithBodyRegions(
    scene: Scene,
    canvas: HTMLCanvasElement | undefined,
    baseTokens: DesignTokens,
    previews: PreviewMap = {},
    outputTexts: OutputTextMap = {},
    previousScene?: Scene,
    kept?: Map<string, KeptBodyRegion>,
  ): Scene {
    if (
      Object.keys(previews).length === 0 &&
      Object.keys(outputTexts).length === 0 &&
      !scene.nodes.some(
        (node) =>
          node.frame !== undefined ||
          node.previewCapable === true ||
          node.textResultRow === true,
      )
    )
      return scene;
    const previousLayouts = new Map(
      previousScene?.nodes.map((node) => [node.id, node.layout]),
    );
    const context = canvas?.getContext("2d");
    const bodyOf = (node: SceneNode): SceneNode => {
      if (node.frame !== undefined) return node;
      if (node.previewSection === false) return node;
      if (node.previewInBody === true && node.layout.minimized !== true)
        return node;
      const folded = previewFoldedOf(node);
      const preview = previews[node.id];
      if (context != null) {
        const suffix = CanvasRenderer.previewTitleSuffix(
          node,
          preview,
          baseTokens,
        );
        const titleWidth =
          measureWidth(
            context,
            node.layout.title,
            `${node.layout.titleRenamed ? "italic " : ""}${canvasPaintTokens.type.semiboldWeight} ${baseTokens.titleFontSize}px ${baseTokens.fontFamily}`,
          ) +
          measureWidth(
            context,
            suffix === "" ? "" : ` ${suffix}`,
            `${baseTokens.titleFontSize}px ${baseTokens.fontFamily}`,
          );
        const words =
          CanvasRenderer.valueRowText(
            preview,
            node.layout,
            canvas,
            baseTokens,
          ) ?? preview?.statusMessage;
        const caption = canvasPaintTokens.preview.caption;
        const detailFont = `${Math.max(canvasPaintTokens.type.smallMinSize, baseTokens.fontSize - canvasPaintTokens.type.smallReduction)}px ${baseTokens.fontFamily}`;
        const stateWidth = Math.max(
          ...[
            "from earlier",
            "\u2248 before running",
            "no value yet",
            "nothing yet",
            "no picture yet",
            "no sound yet",
            "unavailable",
            "loading...",
          ].map((text) => measureWidth(context, text, detailFont)),
        );
        const captionWidth =
          node.previewCapable !== true || node.layout.minimized === true
            ? 0
            : baseTokens.padX * 2 +
              caption.padLeft +
              caption.padRight +
              canvasPaintTokens.node.section.arrowHalfWidth * 2 +
              caption.gap * 2 +
              measureWidth(
                context,
                "Preview",
                `${baseTokens.fontSize}px ${baseTokens.fontFamily}`,
              ) +
              stateWidth;
        const rowWidth =
          words === undefined
            ? 0
            : measureWidth(
                context,
                words,
                `${Math.max(canvasPaintTokens.type.smallMinSize, baseTokens.fontSize - canvasPaintTokens.type.smallReduction)}px ${baseTokens.fontFamily}`,
              ) +
              baseTokens.padX * 2 +
              caption.padLeft +
              caption.padRight +
              baseTokens.fontSize +
              caption.gap * 2 +
              canvasPaintTokens.lensAffordance.previewSize +
              canvasPaintTokens.lensAffordance.previewInset;
        const minWidth = Math.max(
          node.layout.minWidth,
          titleWidth +
            TITLE_START +
            baseTokens.padX +
            canvasPaintTokens.node.titleWidthPadding,
          rowWidth,
          captionWidth,
        );
        node = {
          ...node,
          layout: {
            ...projectNodeLayoutWidth(
              node.layout,
              Math.max(node.layout.width, minWidth),
            ),
            minWidth,
          },
        };
      }
      const outputText =
        outputTexts[node.id] ??
        (node.textResultRow === true ? { text: "" } : undefined);
      const audio =
        preview?.kind === "audio" || node.audioPreview === true
          ? canvasPaintTokens.node.audioPreview
          : undefined;
      const firstPicture =
        node.layout.sizeOverride === undefined &&
        (preview?.width ?? 0) > 0 &&
        (preview?.height ?? 0) > 0 &&
        (preview?.image !== undefined ||
          (preview?.kind === "video" && preview.src !== undefined));
      const tokens =
        audio !== undefined
          ? {
              ...baseTokens,
              previewMinHeight: audio.minHeight,
              previewDefaultHeight: audio.minHeight,
            }
          : firstPicture
            ? {
                ...baseTokens,
                previewDefaultHeight: Math.min(
                  baseTokens.previewDefaultHeight,
                  Math.max(
                    baseTokens.previewMinHeight,
                    ((node.layout.width - baseTokens.padX * 2) *
                      preview!.height!) /
                      preview!.width!,
                  ),
                ),
              }
            : baseTokens;
      if (node.layout.minimized === true) {
        const content = minimizedStripContent(preview, outputText);
        return content === "picture"
          ? {
              ...node,
              layout: folded
                ? withFoldedPreviewRegion(node.layout, tokens)
                : withPreviewRegion(node.layout, tokens),
            }
          : content === "text"
            ? {
                ...node,
                layout: withTextOutputRegion(
                  node.layout,
                  baseTokens,
                  CanvasRenderer.outputTextLineCount(
                    node.layout,
                    outputText!.text,
                    canvas,
                    baseTokens,
                  ),
                  folded,
                ),
              }
            : node;
      }
      // Only the caption row: before a picture, while it loads or failed, and folded.
      const valueRow =
        CanvasRenderer.valueRowText(
          preview,
          node.layout,
          canvas,
          baseTokens,
        ) !== undefined;
      const panel =
        (audio !== undefined ||
          (preview !== undefined && previewHasPanel(preview))) &&
        !folded &&
        !valueRow;
      let baseLayout =
        node.previewCapable === true || (preview !== undefined && !panel)
          ? withCompactPreviewRegion(node.layout, tokens)
          : node.layout;
      if (node.videoPreview === true) {
        const minWidth = Math.max(
          baseLayout.minWidth,
          canvasPaintTokens.node.videoPreview.minWidth,
        );
        baseLayout = {
          ...projectNodeLayoutWidth(
            baseLayout,
            Math.max(baseLayout.width, minWidth),
          ),
          minWidth,
        };
      }
      if (panel) {
        let layout = withPreviewRegion(baseLayout, tokens);
        if (audio !== undefined) {
          const minWidth = Math.max(layout.minWidth, audio.minWidth);
          const height = audio.minHeight + tokens.previewCaptionHeight;
          layout = projectNodeLayoutWidth(
            layout,
            Math.max(layout.width, minWidth),
          );
          layout = {
            ...layout,
            minWidth,
            height: layout.height - layout.preview!.height + height,
            preview: { ...layout.preview!, height },
          };
        }
        return { ...node, layout };
      }
      if (
        (audio !== undefined ||
          (preview !== undefined && previewHasPanel(preview))) &&
        folded &&
        !valueRow
      ) {
        return {
          ...node,
          layout: withFoldedPreviewRegion(baseLayout, baseTokens),
        };
      }
      if (preview === undefined && outputText !== undefined) {
        if (
          node.textResultRow === true ||
          (outputText.summary !== true &&
            outputText.unknown !== true &&
            CanvasRenderer.outputTextLineCount(
              node.layout,
              outputText.text,
              canvas,
              baseTokens,
            ) === 1)
        ) {
          return {
            ...node,
            layout: withCompactPreviewRegion(node.layout, baseTokens),
          };
        }
        // The text result takes the place of the caption row a node that
        // can preview reserves before its first picture.
        const previous =
          outputText.unknown === true
            ? previousLayouts.get(node.id)?.textOutput
            : undefined;
        const lineCount =
          previous === undefined || previous.folded === true
            ? CanvasRenderer.outputTextLineCount(
                node.layout,
                outputText.text,
                canvas,
                baseTokens,
              )
            : Math.ceil(
                (previous.height - baseTokens.previewCaptionHeight) /
                  baseTokens.rowHeight,
              );
        return {
          ...node,
          layout: withTextOutputRegion(
            node.layout,
            baseTokens,
            lineCount,
            folded,
          ),
        };
      }
      return baseLayout === node.layout
        ? node
        : { ...node, layout: baseLayout };
    };
    // An unchanged scene node with the same preview and text result keeps its measured body.
    const measured = new Map<string, KeptBodyRegion>();
    let nodes = scene.nodes.map((node) => {
      const preview = previews[node.id];
      const outputText = outputTexts[node.id];
      const previousText =
        outputText?.unknown === true
          ? previousLayouts.get(node.id)?.textOutput
          : undefined;
      const entry = kept?.get(node.id);
      // The host rebuilds preview and text objects on every refresh, so they are compared by content, callbacks apart.
      const result =
        entry !== undefined &&
        entry.node === node &&
        entry.canvas === canvas &&
        entry.tokens === baseTokens &&
        (entry.preview === preview ||
          structuralEqual(
            stripPreviewCallbacks(entry.preview),
            stripPreviewCallbacks(preview),
          )) &&
        (entry.outputText === outputText ||
          structuralEqual(entry.outputText, outputText)) &&
        (entry.previousText === previousText ||
          structuralEqual(entry.previousText, previousText))
          ? entry.result
          : ((body) => ({
              ...body,
              layout: positionDeclaredPreview(body.layout, baseTokens),
            }))(bodyOf(node));
      if (kept !== undefined)
        measured.set(node.id, {
          node,
          preview,
          outputText,
          previousText,
          canvas,
          tokens: baseTokens,
          result,
        });
      return result;
    });
    if (kept !== undefined) {
      kept.clear();
      for (const [id, entry] of measured) kept.set(id, entry);
    }
    for (const frame of nodes
      .filter((node) => node.frame !== undefined)
      .sort((a, b) => b.frame!.depth - a.frame!.depth)) {
      const children = nodes.filter(
        (node) => node.source?.frameId === frame.id,
      );
      const padding = frame.frame!.padding!;
      const minWidth = Math.max(
        frame.layout.minWidth,
        ...children.map(
          (child) => child.x + child.layout.width + padding.x - frame.x,
        ),
      );
      const minHeight = Math.max(
        frame.layout.minHeight,
        ...children.map(
          (child) =>
            child.y +
            child.layout.height +
            (padding.bottom ?? padding.y) -
            frame.y,
        ),
      );
      const width = Math.max(frame.layout.width, minWidth);
      const height = Math.max(frame.layout.height, minHeight);
      const dx = width - frame.layout.width;
      nodes = nodes.map((node) =>
        node.id !== frame.id
          ? node
          : {
              ...node,
              layout: {
                ...node.layout,
                width,
                height,
                minWidth,
                minHeight,
                pins: node.layout.pins.map((pin) =>
                  pin.repeatControl === "round" ||
                  (pin.direction !== "out" && pin.repeatControl !== "until")
                    ? pin
                    : {
                        ...pin,
                        ...(pin.x === undefined ? {} : { x: pin.x + dx }),
                        ...(pin.innerX === undefined
                          ? {}
                          : { innerX: pin.innerX + dx }),
                      },
                ),
                rows: node.layout.rows.map((row) =>
                  row.kind === "widget" && row.repeatPin?.side === "out"
                    ? { ...row, inset: row.inset + dx }
                    : row,
                ),
              },
            },
      );
    }
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const anchor = (
      end: SceneLinkEnd,
      direction: "in" | "out",
      fallback: { x: number; y: number },
      frameId?: string,
    ): { x: number; y: number } => {
      if (end.kind !== "port" && end.kind !== "widgetTap") return fallback;
      const node = byId.get(end.node);
      const pinDirection =
        node?.frame !== undefined && node.id === frameId
          ? direction === "out"
            ? "in"
            : "out"
          : direction;
      const pin =
        end.kind === "widgetTap"
          ? node?.layout.pins.find(
              (candidate) =>
                candidate.widgetTap === true &&
                candidate.address.port === end.input,
            )
          : node?.layout.pins.find(
              (candidate) =>
                (candidate.direction === pinDirection ||
                  (candidate.repeatControl !== undefined &&
                    candidate.direction === direction)) &&
                candidate.portId === end.port &&
                candidate.widgetTap !== true,
            );
      if (node === undefined || pin === undefined) return fallback;
      const x = node.id === frameId ? (pin.innerX ?? pin.x) : pin.x;
      return {
        x: node.x + (x ?? (pin.direction === "out" ? node.layout.width : 0)),
        y: node.y + pin.y,
      };
    };
    const links = scene.links.map((link) => {
      const from = anchor(
        link.from,
        "out",
        { x: link.x1, y: link.y1 },
        link.source?.frameId,
      );
      const to = anchor(
        link.to,
        "in",
        { x: link.x2, y: link.y2 },
        link.source?.frameId,
      );
      return { ...link, x1: from.x, y1: from.y, x2: to.x, y2: to.y };
    });
    const netStubs = scene.netStubs.map((stub) => {
      const node = byId.get(stub.nodeId);
      const direction = stub.role === "source" ? "out" : "in";
      const key = stub.portId;
      const pin = node?.layout.pins.find(
        (candidate) =>
          candidate.direction === direction &&
          candidate.portId === key &&
          candidate.widgetTap !== true,
      );
      if (node === undefined || pin === undefined) return stub;
      const pinX = direction === "out" ? node.x + node.layout.width : node.x;
      const pinY = node.y + pin.y;
      return stub.authored === true
        ? { ...stub, pinX, pinY }
        : {
            ...stub,
            pinX,
            pinY,
            x: pinX + (stub.x - stub.pinX),
            y: pinY + (stub.y - stub.pinY),
          };
    });
    return {
      ...scene,
      nodes,
      links,
      netStubs,
    };
  }

  /** Preview imagery/placeholders per node, allocated inside the node body. */
  setNodePreviews(previews: PreviewMap): void {
    for (const [key, entry] of this.previewPixels) {
      if (
        previews[entry.nodeId]?.image === entry.image ||
        Object.values(this.editorSummaries[entry.nodeId] ?? {}).some(
          (summary) =>
            summary.thumbnail === entry.image ||
            summary.thumbnails?.includes(entry.image),
        )
      )
        continue;
      this.previewPixels.delete(key);
      this.previewPixelCount -= entry.pixels.width * entry.pixels.height;
    }
    // Canvas/video pixels can change without replacing their source object;
    // immutable decoded images and status-only entries invalidate only when changed.
    const mutableIds = new Set<string>();
    for (const [id, preview] of Object.entries(previews)) {
      if (
        isMutablePreviewImage(preview.image) ||
        preview.animation?.frames.some((frame) => isMutablePreviewImage(frame))
      ) {
        mutableIds.add(id);
      }
    }
    if (mutableIds.size > 0) {
      this.invalidateNodeTiles(mutableIds);
      this.requestRender();
    }
    // Body regions follow which nodes have a preview and what each minimized
    // node has to show; caption contents do not change the node's width.
    const regionSignature = (map: PreviewMap): string =>
      [
        ...this.baseScene.nodes.map((node) => {
          const preview = map[node.id];
          if (preview === undefined && this.outputTexts[node.id] !== undefined)
            return `${node.id}:text`;
          if (preview === undefined && node.previewCapable !== true) return "";
          const row =
            CanvasRenderer.valueRowText(
              preview,
              node.layout,
              this.canvas,
              this.tokens,
            ) !== undefined;
          return `${node.id}:${row ? "row" : preview !== undefined && previewHasPanel(preview) ? "panel" : "caption"}`;
        }),
        ...this.baseScene.nodes
          .filter((node) => node.layout.minimized === true)
          .map(
            (node) =>
              `${node.id}:${minimizedStripContent(map[node.id], this.outputTexts[node.id]) ?? ""}`,
          ),
      ].join("\u0000");
    const before = regionSignature(this.previews);
    const after = regionSignature(previews);
    const beforeStripped = Object.fromEntries(
      Object.entries(this.previews).map(([id, p]) => [
        id,
        stripPreviewCallbacks(p),
      ]),
    );
    const afterStripped = Object.fromEntries(
      Object.entries(previews).map(([id, p]) => [id, stripPreviewCallbacks(p)]),
    );
    this.updateNodePaint(beforeStripped, afterStripped, () => {
      this.previews = previews;
      if (before !== after) {
        this.replacePaintScene(this.measuredScene(this.baseScene));
        for (const listener of this.sceneReplacedListeners)
          listener(this.scene);
      }
    });
  }

  getNodePreviews(): PreviewMap {
    return this.previews;
  }

  setScenePending(pending: boolean): void {
    if (this.scenePending === pending) return;
    this.scenePending = pending;
    this.invalidateNodeTiles(
      new Set(
        this.scene.nodes
          .filter((node) => {
            const preview = this.previews[node.id];
            return (
              node.layout.preview !== undefined &&
              this.outputTexts[node.id] === undefined &&
              (preview?.statusMessage === "nothing yet" ||
                (preview?.image === undefined &&
                  preview?.status === undefined &&
                  node.textPreview !== true &&
                  node.audioPreview !== true))
            );
          })
          .map((node) => node.id),
      ),
    );
    this.requestRender();
  }

  /** Automatic text and scalar results per node, allocated inside the body. */
  setNodeOutputTexts(outputTexts: OutputTextMap): void {
    if (
      this.outputTexts === outputTexts ||
      (Object.keys(this.outputTexts).length === 0 &&
        Object.keys(outputTexts).length === 0)
    )
      return;
    const lineCounts = (texts: OutputTextMap): string =>
      this.baseScene.nodes
        .flatMap((node) =>
          texts[node.id] === undefined
            ? []
            : [
                `${node.id}\u0000${this.outputTextLineCount(node.layout, texts[node.id]!.text)}`,
              ],
        )
        .sort()
        .join("\u0000");
    const before = lineCounts(this.outputTexts);
    const after = lineCounts(outputTexts);
    this.updateNodePaint(this.outputTexts, outputTexts, () => {
      this.outputTexts = outputTexts;
      if (before !== after) {
        this.replacePaintScene(this.measuredScene(this.baseScene));
        for (const listener of this.sceneReplacedListeners)
          listener(this.scene);
      }
    });
  }

  getNodeOutputTexts(): OutputTextMap {
    return this.outputTexts;
  }

  private scopeHighlight: ScopeHighlight | undefined;
  private inactiveNodes: ReadonlySet<string> | undefined;

  /**
   * Partial-execution scope preview: everything OUTSIDE the given sets (and
   * links touching it) renders dimmed. Pure overlay state - never document
   * state, never recomputed in the draw loop.
   */
  setScopeHighlight(scope: ScopeHighlight | undefined): void {
    if (this.scopeHighlight === scope) return;
    this.scopeHighlight = scope;
    this.invalidate();
  }

  getScopeHighlight(): ScopeHighlight | undefined {
    return this.scopeHighlight;
  }

  /** Compiler-derived lazy-selector cones; membership only, never topology. */
  setInactiveNodes(nodes: ReadonlySet<string> | undefined): void {
    if (nodes === this.inactiveNodes) return;
    const changed = new Set(
      [...(nodes ?? []), ...(this.inactiveNodes ?? [])].filter(
        (id) =>
          (nodes?.has(id) === true) !== (this.inactiveNodes?.has(id) === true),
      ),
    );
    // Even an empty set disables overview wire batching, so preserve that transition.
    const batchingChanged =
      (nodes === undefined) !== (this.inactiveNodes === undefined);
    this.invalidateNodeTiles(changed);
    this.inactiveNodes = nodes;
    this.invalidateNodeTiles(changed);
    if (batchingChanged) this.clearGraphTiles();
    if (changed.size > 0 || batchingChanged) this.requestRender();
  }

  getInactiveNodes(): ReadonlySet<string> | undefined {
    return this.inactiveNodes;
  }

  /** One link end's out-of-scope verdict under the active scope highlight. */
  private endOutOfScope(end: SceneLinkEnd): boolean {
    const s = this.scopeHighlight;
    switch (end.kind) {
      case "port":
        return (
          this.inactiveNodes?.has(end.node) === true ||
          (s !== undefined && !s.nodes.has(end.node))
        );
      case "reroute":
        return s !== undefined && !s.reroutes.has(end.reroute);
      case "widgetTap":
        return (
          this.inactiveNodes?.has(end.node) === true ||
          (s !== undefined && !s.nodes.has(end.node))
        );
      case "boundary":
        return false;
    }
  }

  private viewportListeners = new Set<(vp: Viewport) => void>();
  /** User preference only; the grid remains renderer-owned presentation. */
  private gridVisible = true;

  setGridVisible(visible: boolean): void {
    if (this.gridVisible === visible) return;
    this.gridVisible = visible;
    this.requestRender();
  }

  getGridVisible(): boolean {
    return this.gridVisible;
  }

  setViewport(
    viewport: Viewport,
    options?: { readonly interactiveZoom?: boolean },
  ): void {
    const scaleChanged = viewport.scale !== this.viewport.scale;
    this.cancelViewportAnimation();
    if (
      options?.interactiveZoom === true ||
      (this.viewportGesture && scaleChanged)
    ) {
      if (scaleChanged) this.markScaleChanging();
    } else {
      clearTimeout(this.scaleSettleTimer);
      this.scaleSettleTimer = undefined;
    }
    this.applyViewport(viewport);
    this.scheduleFrame();
  }

  /** Accumulate wheel targets and settle within 100ms of the latest input. */
  animateViewport(update: (viewport: Viewport) => Viewport): void {
    const target = this.viewportAnimation?.to ?? this.viewport;
    const to = update(target);
    if (this.reducedMotion) {
      this.setViewport(to, {
        interactiveZoom: to.scale !== this.viewport.scale,
      });
      return;
    }
    if (to.x === target.x && to.y === target.y && to.scale === target.scale)
      return;
    if (to.scale !== target.scale || to.scale !== this.viewport.scale)
      this.markScaleChanging();
    if (!this.viewportAnimation) this.paintEnded = -Infinity;
    // Retarget from the last visible frame without discarding its elapsed time.
    const sampled = this.viewportAnimation?.sampled ?? performance.now();
    this.viewportAnimation = {
      from: { ...this.viewport },
      to,
      started: sampled,
      sampled,
    };
    this.scheduleFrame();
  }

  cancelViewportAnimation(): void {
    this.viewportAnimation = undefined;
  }

  private markScaleChanging(): void {
    this.clearGraphTiles();
    clearTimeout(this.scaleSettleTimer);
    this.scaleSettleTimer = setTimeout(() => {
      this.scaleSettleTimer = undefined;
      if (!this.disposed) this.requestRender();
    }, canvasPaintTokens.graphCache.scaleSettleMs);
  }

  hasActiveZoomAnimation(): boolean {
    return (
      this.viewportAnimation !== undefined &&
      this.viewportAnimation.from.scale !== this.viewportAnimation.to.scale
    );
  }

  isScaleChanging(): boolean {
    return this.hasActiveZoomAnimation() || this.scaleSettleTimer !== undefined;
  }

  scheduleBeforePaint(callback: () => void): void {
    if (this.disposed) return;
    this.beforePaintCallbacks.add(callback);
    this.scheduleFrame();
  }

  cancelBeforePaint(callback: () => void): void {
    this.beforePaintCallbacks.delete(callback);
  }

  private applyViewport(viewport: Viewport): void {
    const previousScale = this.viewport.scale;
    this.viewport = viewport;
    this.dirty = true;
    if (this.viewportGesture && viewport.scale !== previousScale) {
      this.markScaleChanging();
    }
    for (const cb of this.viewportListeners) cb(viewport);
    clearTimeout(this.detailSettleTimer);
    this.detailSettleTimer = undefined;
    if (this.automaticDetails && !this.viewportGesture) {
      this.detailSettleTimer = setTimeout(() => {
        this.detailSettleTimer = undefined;
        this.refreshDetailMinScale();
      }, 150);
    }
  }

  /** Observe every viewport change (pan/zoom/fit/jump). Returns unsubscribe. */
  onViewportChange(cb: (vp: Viewport) => void): () => void {
    this.viewportListeners.add(cb);
    return () => this.viewportListeners.delete(cb);
  }

  getViewport(): Viewport {
    return this.viewport;
  }

  private dynamicOverlayIds(overlay: OverlayState = this.overlay): Set<string> {
    const ids = new Set<string>();
    for (const id of this.folds.keys()) ids.add(id);
    if (overlay.dragOffsets !== undefined) {
      for (const id of overlay.dragOffsets.keys()) ids.add(id);
    }
    if (overlay.groupDragOffset !== undefined)
      ids.add(overlay.groupDragOffset.groupId);
    if (overlay.resizePreview !== undefined)
      ids.add(overlay.resizePreview.nodeId);
    if (overlay.textBoxLines !== undefined)
      ids.add(overlay.textBoxLines.nodeId);
    if (overlay.pictureHeight !== undefined)
      ids.add(overlay.pictureHeight.nodeId);
    return ids;
  }

  private clearGraphTiles(): void {
    this.clearDragPaint();
    for (const tile of this.graphTiles.values()) tile?.close();
    this.graphTiles.clear();
    this.clearStaleGraphTiles();
    this.graphTileBins.clear();
    this.graphTileTransform = "";
    this.paintedTileScene = undefined;
    this.paintedTileDynamicIds = new Set();
  }

  private clearStaleGraphTiles(): void {
    for (const stale of this.staleGraphTiles.values()) stale.tile.close();
    this.staleGraphTiles.clear();
  }

  private clearDragPaint(): void {
    this.nodePaintCache.clear();
  }

  private reconcilePaintedSceneTiles(
    nextDynamicIds: ReadonlySet<string>,
  ): void {
    const prevScene = this.paintedTileScene;
    const prevDynamicIds = this.paintedTileDynamicIds;
    const nextScene = this.scene;
    if (
      (this.graphTiles.size === 0 && this.staleGraphTiles.size === 0) ||
      prevScene === undefined
    )
      return;
    const sameDynamic =
      prevDynamicIds.size === nextDynamicIds.size &&
      [...prevDynamicIds].every((id) => nextDynamicIds.has(id));
    if (prevScene === nextScene && sameDynamic) return;
    if (
      prevScene.nodes.length !== nextScene.nodes.length ||
      prevScene.links.length !== nextScene.links.length ||
      prevScene.groups.length !== nextScene.groups.length ||
      prevScene.reroutes.length !== nextScene.reroutes.length
    ) {
      this.clearGraphTiles();
      return;
    }
    const prevInvalidateIds = new Set<string>();
    const nextInvalidateIds = new Set<string>();
    for (const id of nextDynamicIds) {
      if (!prevDynamicIds.has(id)) prevInvalidateIds.add(id);
    }
    for (const id of prevDynamicIds) {
      if (!nextDynamicIds.has(id)) nextInvalidateIds.add(id);
    }
    for (let index = 0; index < nextScene.nodes.length; index++) {
      const prevNode = prevScene.nodes[index]!;
      const nextNode = nextScene.nodes[index]!;
      if (nextDynamicIds.has(nextNode.id) && prevDynamicIds.has(nextNode.id))
        continue;
      if (prevNode === nextNode) continue;
      const moved = nextNode.x !== prevNode.x || nextNode.y !== prevNode.y;
      if (moved || !sameNodeTilePaintWithoutPosition(prevNode, nextNode)) {
        if (!prevDynamicIds.has(prevNode.id))
          prevInvalidateIds.add(prevNode.id);
        if (!nextDynamicIds.has(nextNode.id))
          nextInvalidateIds.add(nextNode.id);
      }
    }
    for (let index = 0; index < nextScene.groups.length; index++) {
      const prevGroup = prevScene.groups[index]!;
      const nextGroup = nextScene.groups[index]!;
      if (nextDynamicIds.has(nextGroup.id) && prevDynamicIds.has(nextGroup.id))
        continue;
      if (prevGroup === nextGroup || structuralEqual(prevGroup, nextGroup))
        continue;
      if (!prevDynamicIds.has(prevGroup.id))
        prevInvalidateIds.add(prevGroup.id);
      if (!nextDynamicIds.has(nextGroup.id))
        nextInvalidateIds.add(nextGroup.id);
    }
    for (let index = 0; index < nextScene.reroutes.length; index++) {
      const prevReroute = prevScene.reroutes[index]!;
      const nextReroute = nextScene.reroutes[index]!;
      if (
        nextDynamicIds.has(nextReroute.id) &&
        prevDynamicIds.has(nextReroute.id)
      )
        continue;
      if (
        prevReroute === nextReroute ||
        structuralEqual(prevReroute, nextReroute)
      )
        continue;
      if (!prevDynamicIds.has(prevReroute.id))
        prevInvalidateIds.add(prevReroute.id);
      if (!nextDynamicIds.has(nextReroute.id))
        nextInvalidateIds.add(nextReroute.id);
    }
    for (let index = 0; index < nextScene.links.length; index++) {
      const prevLink = prevScene.links[index]!;
      const nextLink = nextScene.links[index]!;
      const prevFromId = sceneEndId(prevLink.from);
      const prevToId = sceneEndId(prevLink.to);
      const nextFromId = sceneEndId(nextLink.from);
      const nextToId = sceneEndId(nextLink.to);
      const wasDynamic =
        prevDynamicIds.has(prevFromId) ||
        prevDynamicIds.has(prevToId) ||
        (prevLink.source?.frameId !== undefined &&
          prevDynamicIds.has(prevLink.source.frameId));
      const isDynamic =
        nextDynamicIds.has(nextFromId) ||
        nextDynamicIds.has(nextToId) ||
        (nextLink.source?.frameId !== undefined &&
          nextDynamicIds.has(nextLink.source.frameId));
      if (wasDynamic && isDynamic) continue;
      if (prevLink === nextLink && wasDynamic === isDynamic) continue;
      const moved =
        nextLink.x1 !== prevLink.x1 ||
        nextLink.y1 !== prevLink.y1 ||
        nextLink.x2 !== prevLink.x2 ||
        nextLink.y2 !== prevLink.y2;
      if (
        wasDynamic !== isDynamic ||
        moved ||
        !sameLinkTilePaintWithoutPosition(prevLink, nextLink)
      ) {
        if (!wasDynamic) {
          prevInvalidateIds.add(prevFromId);
          prevInvalidateIds.add(prevToId);
        }
        if (!isDynamic) {
          nextInvalidateIds.add(nextFromId);
          nextInvalidateIds.add(nextToId);
        }
      }
    }
    if (prevInvalidateIds.size > 0) {
      this.scene = prevScene;
      try {
        this.invalidateNodeTiles(prevInvalidateIds);
      } finally {
        this.scene = nextScene;
      }
    }
    if (nextInvalidateIds.size > 0) {
      this.invalidateNodeTiles(nextInvalidateIds);
    }
  }

  private invalidateGraphBounds(bounds: ReturnType<typeof linkBounds>): void {
    this.clearDragPaint();
    if (this.graphTiles.size === 0 && this.staleGraphTiles.size === 0) return;
    const [scale, densityX, densityY] = this.graphTileTransform
      .split("/")
      .map(Number) as [number, number, number];
    const { tilePixels: size, bleedPixels: bleed } =
      canvasPaintTokens.graphCache;
    const reaches = (key: string): boolean => {
      const [column, row] = key.split("/").map(Number) as [number, number];
      const x = (column * size - bleed) / (densityX * scale);
      const y = (row * size - bleed) / (densityY * scale);
      const width = (size + bleed * 2) / (densityX * scale);
      const height = (size + bleed * 2) / (densityY * scale);
      return !(
        bounds.maxX < x ||
        bounds.minX > x + width ||
        bounds.maxY < y ||
        bounds.minY > y + height
      );
    };
    for (const [key, stale] of this.staleGraphTiles) {
      if (!reaches(key)) continue;
      // Many separate areas are joined into one box: the tile is then mostly changed anyway.
      if (stale.dirty.length < 16) stale.dirty.push(bounds);
      else
        stale.dirty.splice(
          0,
          stale.dirty.length,
          [...stale.dirty, bounds].reduce((all, one) => ({
            minX: Math.min(all.minX, one.minX),
            minY: Math.min(all.minY, one.minY),
            maxX: Math.max(all.maxX, one.maxX),
            maxY: Math.max(all.maxY, one.maxY),
          })),
        );
    }
    for (const [key, tile] of this.graphTiles) {
      if (!reaches(key)) continue;
      // An empty tile has no picture to start from; it is painted whole.
      if (tile !== null)
        this.staleGraphTiles.set(key, { tile, dirty: [bounds] });
      this.graphTiles.delete(key);
    }
  }

  private staticNodePaintBounds(
    node: SceneNode,
  ): ReturnType<typeof linkBounds> {
    const layout = node.layout;
    const pad = structureCullPad(
      this.viewport.scale,
      this.tokens.pinRadius,
      this.getDetailLevel(),
    );
    const badges =
      this.getDetailLevel() !== "overview"
        ? this.badgedNodeBounds(node)
        : undefined;
    return {
      minX: Math.min(node.x - pad, badges?.x ?? node.x),
      maxX: Math.max(
        node.x + layout.width + pad,
        badges ? badges.x + badges.width : node.x + layout.width,
      ),
      minY: Math.min(node.y - pad, badges?.y ?? node.y),
      maxY: Math.max(
        node.y + layout.height + pad,
        badges ? badges.y + badges.height : node.y + layout.height,
      ),
    };
  }

  private staticLinkPaintBounds(
    link: Scene["links"][number],
  ): ReturnType<typeof linkBounds> {
    const from = this.staticLinkEndForPaint(
      link.from,
      "out",
      link.x1,
      link.y1,
      link.source?.frameId,
    );
    const to = this.staticLinkEndForPaint(
      link.to,
      "in",
      link.x2,
      link.y2,
      link.source?.frameId,
    );
    const bounds = linkVisualBounds(link, from.x, from.y, to.x, to.y);
    const pad = linkCullPad(this.viewport.scale);
    return {
      minX: bounds.minX - pad,
      maxX: bounds.maxX + pad,
      minY: bounds.minY - pad,
      maxY: bounds.maxY + pad,
    };
  }

  private staticLinkEndForPaint(
    end: SceneLinkEnd,
    direction: "in" | "out",
    fallbackX: number,
    fallbackY: number,
    frameId?: string,
  ): { readonly x: number; readonly y: number } {
    if (
      (end.kind !== "port" && end.kind !== "widgetTap") ||
      (end.node !== this.overlay.textBoxLines?.nodeId &&
        end.node !== this.overlay.pictureHeight?.nodeId &&
        !this.folds.has(end.node) &&
        !this.placements.has(end.node))
    ) {
      return { x: fallbackX, y: fallbackY };
    }
    return this.linkEndForPaint(end, direction, fallbackX, fallbackY, frameId);
  }

  private staticGroupPaintBounds(
    group: Scene["groups"][number],
  ): ReturnType<typeof linkBounds> {
    const scale = this.viewport.scale;
    const paint = canvasPaintTokens.group;
    const stroke = Math.max(paint.selectedStroke, paint.stroke);
    const groupStroke = screenAwareStroke(stroke, scale, stroke);
    const pad =
      paint.selectionOutset +
      groupStroke / 2 +
      paint.cullScreenPadding / finiteScale(scale);
    return {
      minX: group.x - pad,
      maxX: group.x + group.width + pad,
      minY: group.y - pad,
      maxY: group.y + group.height + pad,
    };
  }

  private staticReroutePaintBounds(
    reroute: Scene["reroutes"][number],
  ): ReturnType<typeof linkBounds> {
    const scale = this.viewport.scale;
    const detailLevel = this.getDetailLevel();
    const rerouteRadius = detailRadius(REROUTE_RADIUS, scale, detailLevel);
    const pad = Math.max(
      REROUTE_SOCKET_OFFSET +
        REROUTE_SOCKET_RADIUS +
        canvasPaintTokens.reroute.cullPadding,
      rerouteRadius + canvasPaintTokens.reroute.cullPadding,
      statusRingCullPad(rerouteRadius, scale),
    );
    return {
      minX: reroute.x - pad,
      maxX: reroute.x + pad,
      minY: reroute.y - pad,
      maxY: reroute.y + pad,
    };
  }

  private staticStubPaintBounds(
    stub: SceneNetStub,
  ): ReturnType<typeof linkBounds> {
    const paint = canvasPaintTokens.net;
    const out = paint.selectionOutset + paint.leadCullPadding;
    return {
      minX: Math.min(stub.x, stub.pinX) - out,
      maxX: Math.max(stub.x + stub.width, stub.pinX) + out,
      minY: Math.min(stub.y, stub.pinY) - out,
      maxY: Math.max(stub.y + stub.height, stub.pinY) + out,
    };
  }

  private staticBoundaryNodePaintBounds(
    bnode: Scene["boundaryNodes"][number],
  ): ReturnType<typeof linkBounds> {
    const pad = structureCullPad(
      this.viewport.scale,
      this.tokens.pinRadius,
      this.getDetailLevel(),
    );
    return {
      minX: bnode.x - pad,
      maxX: bnode.x + bnode.layout.width + pad,
      minY: bnode.y - pad,
      maxY: bnode.y + bnode.layout.height + pad,
    };
  }

  private invalidateNodeTiles(ids: ReadonlySet<string>): void {
    if (
      ids.size === 0 ||
      (this.graphTiles.size === 0 && this.staleGraphTiles.size === 0)
    )
      return;
    const matched = new Set<string>();
    for (const node of this.scene.nodes) {
      if (!ids.has(node.id)) continue;
      matched.add(node.id);
      this.invalidateGraphBounds(this.staticNodePaintBounds(node));
    }
    for (const group of this.scene.groups) {
      if (!ids.has(group.id)) continue;
      matched.add(group.id);
      this.invalidateGraphBounds(this.staticGroupPaintBounds(group));
    }
    for (const reroute of this.scene.reroutes) {
      if (!ids.has(reroute.id)) continue;
      matched.add(reroute.id);
      this.invalidateGraphBounds(this.staticReroutePaintBounds(reroute));
    }
    for (const bnode of this.scene.boundaryNodes) {
      const id = boundarySceneId(bnode.side);
      if (!ids.has(id)) continue;
      matched.add(id);
      this.invalidateGraphBounds(this.staticBoundaryNodePaintBounds(bnode));
    }
    for (const stub of this.scene.netStubs) {
      if (!ids.has(stub.id) && !ids.has(stub.nodeId)) continue;
      if (ids.has(stub.id)) matched.add(stub.id);
      this.invalidateGraphBounds(this.staticStubPaintBounds(stub));
    }
    if (matched.size !== ids.size) {
      this.clearGraphTiles();
      return;
    }
    for (const link of this.scene.links) {
      if (
        ids.has(sceneEndId(link.from)) ||
        ids.has(sceneEndId(link.to)) ||
        (link.source?.frameId !== undefined && ids.has(link.source.frameId))
      ) {
        this.invalidateGraphBounds(this.staticLinkPaintBounds(link));
      }
    }
  }

  private requestRender(): void {
    this.dirty = true;
    this.scheduleFrame();
  }

  invalidate(): void {
    this.previewPixels.clear();
    this.previewPixelCount = 0;
    this.clearGraphTiles();
    this.requestRender();
  }

  /**
   * Synchronous repaint, bypassing the rAF dirty loop. For ResizeObserver
   * callbacks: they run after layout but BEFORE the frame paints, so
   * resizing the backing store and redrawing here lands in the SAME frame -
   * waiting for the next rAF tick would flash one frame of the
   * CSS-stretched stale bitmap.
   */
  renderNow(): void {
    if (this.disposed) return;
    this.dirty = false;
    this.render();
  }

  /** Fit everything the scene paints into the canvas (used on load). */
  fitToScene(margin: number = canvasPaintTokens.viewport.fitMargin): void {
    const bounds = sceneVisualBounds(this.scene, this.previews, (node) =>
      this.badgedNodeBounds(node),
    );
    if (!bounds) return;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w <= 0 || h <= 0) return;
    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const fitScale = Math.min(
      (w - margin * 2) / spanX,
      (h - margin * 2) / spanY,
    );
    const detailMinScale = this.tokens.detailMinScale;
    const detailFits =
      (spanX + PIN_OVERHANG * 2) * detailMinScale <= w &&
      (spanY + PIN_OVERHANG * 2) * detailMinScale <= h;
    const scale = Math.min(
      canvasPaintTokens.viewport.maxFitScale,
      Math.max(
        canvasPaintTokens.viewport.minFitScale,
        detailFits ? Math.max(detailMinScale, fitScale) : fitScale,
      ),
    );
    this.setViewport({
      x: (w - spanX * scale) / 2 - bounds.minX * scale,
      y: (h - spanY * scale) / 2 - bounds.minY * scale,
      scale,
    });
  }

  dispose(): void {
    this.cancelViewportAnimation();
    this.releasedGestures.clear();
    this.sceneAfterGestures = undefined;
    clearTimeout(this.detailSettleTimer);
    clearTimeout(this.scaleSettleTimer);
    this.scaleSettleTimer = undefined;
    this.beforePaintCallbacks.clear();
    this.detailScaleListeners.clear();
    this.disposed = true;
    if (this.rafId !== undefined) cancelAnimationFrame(this.rafId);
    this.rafId = undefined;
    this.sceneReplacedListeners.clear();
    this.presentationListeners.clear();
    this.viewportListeners.clear();
    this.frameListeners.clear();
    this.previewPixels.clear();
    this.previewPixelCount = 0;
    this.clearGraphTiles();
    this.graphTileSurface = undefined;
    this.graphPatchSurface = undefined;
    this.dynamicTileSurface = undefined;
  }

  private scheduleFrame(): void {
    if (this.disposed || this.rafId !== undefined) return;
    this.rafId = requestAnimationFrame(this.loop);
  }

  /** Application work in the latest frame callback, excluding browser frame pacing. */
  getFrameWork(): Readonly<{ started: number; ended: number }> | undefined {
    return this.frameWork;
  }

  onFrame(listener: (frame: CanvasFrame) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  private loop(timestamp: number): void {
    if (this.disposed) return;
    const started = performance.now();
    this.rafId = undefined;
    const animation = this.viewportAnimation;
    if (
      animation &&
      !this.dirty &&
      this.beforePaintCallbacks.size === 0 &&
      performance.now() - animation.started < 100 &&
      this.paintDuration > 16.7 &&
      performance.now() - this.paintEnded < 4
    ) {
      // Yield one frame for input delivery only after an over-budget paint.
      for (const cb of this.viewportListeners) cb(this.viewport);
      this.scheduleFrame();
      this.frameWork = { started, ended: performance.now() };
      return;
    }
    if (animation) {
      // A frame timestamp can precede wheel delivery in this same frame.
      animation.sampled = performance.now();
      const progress = this.reducedMotion
        ? 1
        : Math.min(
            1,
            Math.max(0, (animation.sampled - animation.started) / 100),
          );
      const eased = 1 - (1 - progress) ** 3;
      if (progress === 1) this.viewportAnimation = undefined;
      // Linear transform interpolation preserves the wheel's world-space anchor.
      this.applyViewport(
        progress === 1
          ? animation.to
          : {
              x: animation.from.x + (animation.to.x - animation.from.x) * eased,
              y: animation.from.y + (animation.to.y - animation.from.y) * eased,
              scale:
                animation.from.scale +
                (animation.to.scale - animation.from.scale) * eased,
            },
      );
    }
    if (this.beforePaintCallbacks.size > 0) {
      for (const cb of [...this.beforePaintCallbacks]) {
        if (!this.beforePaintCallbacks.delete(cb)) continue;
        cb();
        if (this.disposed) return;
      }
    }
    const animateExecution =
      (this.hasRunningNodes ||
        this.hasBusyButtons ||
        this.hasAnimatedCarryLines()) &&
      !this.reducedMotion;
    if (animateExecution) {
      this.animationTimeMs = timestamp;
      this.dirty = true;
    }
    const animateStructure =
      this.placements.size > 0 ||
      this.wirePlacements.size > 0 ||
      this.folds.size > 0;
    if (animateStructure) this.dirty = true;
    const painted = this.dirty;
    if (this.dirty) {
      this.dirty = false;
      const started = performance.now();
      this.render();
      this.paintEnded = performance.now();
      this.paintDuration = this.paintEnded - started;
    }
    if (
      this.dirty ||
      animateExecution ||
      animateStructure ||
      this.viewportAnimation
    )
      this.scheduleFrame();
    this.frameWork = { started, ended: performance.now() };
    if (this.frameListeners.size > 0) {
      const frame: CanvasFrame = {
        timestamp,
        work: this.frameWork,
        painted,
        continuing: this.rafId !== undefined,
      };
      for (const listener of this.frameListeners) listener(frame);
    }
  }

  private refreshConnectivity(): void {
    this.refreshNothing();
    this.mutedInputPins = new Set(
      this.scene.links.flatMap((link) =>
        link.sourceMuted === true && link.to.kind === "port"
          ? [`${link.to.node}\u0000${link.to.port}`]
          : [],
      ),
    );
    this.connectedInputPins = new Map<string, TypeExpr | undefined>([
      ...this.scene.links
        .filter((link) => link.drivesValue !== false && link.to.kind === "port")
        .map((link): readonly [string, TypeExpr | undefined] => {
          const to = link.to as Extract<SceneLinkEnd, { kind: "port" }>;
          return [
            `${to.node}\u0000${to.port}`,
            link.typeName === undefined
              ? link.fromType
              : { kind: "concrete", name: link.typeName },
          ];
        }),
      ...this.scene.netStubs
        .filter((stub) => stub.role === "sink")
        .map((stub): readonly [string, TypeExpr | undefined] => [
          `${stub.nodeId}\u0000${stub.portId}`,
          stub.typeName === undefined
            ? undefined
            : { kind: "concrete", name: stub.typeName },
        ]),
    ]);
    this.connectedOutputPins = new Set([
      ...this.scene.links
        .filter(
          (link) => link.from.kind === "port" || link.from.kind === "widgetTap",
        )
        .map((link) => {
          const from = link.from as Extract<
            SceneLinkEnd,
            { kind: "port" | "widgetTap" }
          >;
          return from.kind === "port"
            ? `${from.node}\u0000${from.port}`
            : `${from.node}\u0000${from.input}`;
        }),
      ...this.scene.netStubs
        .filter((stub) => stub.role === "source")
        .map((stub) => `${stub.nodeId}\u0000${stub.portId}`),
    ]);
    this.connectedWidgetTaps = new Set(
      this.scene.links
        .filter((link) => link.from.kind === "widgetTap")
        .map((link) => {
          const from = link.from as Extract<
            SceneLinkEnd,
            { kind: "widgetTap" }
          >;
          return `${from.node}\u0000${from.input}`;
        }),
    );
    const wireless = new Set<string>();
    for (const link of this.scene.links)
      if (
        link.boundary === true &&
        link.hidden === true &&
        link.to.kind === "port"
      )
        wireless.add(`${link.to.node}\u0000${link.to.port}`);
    this.wirelessBoundaryInputPins = wireless;
    // Boundary bindings are excluded here: a bound SELECTOR row stays the
    // occurrence-local editor (edits route to the owning instance), so it
    // must not paint inert. Pins keep using the full set - visually the
    // binding IS a connection.
    this.valueDrivenInputPins = new Set(
      this.scene.links
        .filter(
          (link) =>
            link.drivesValue !== false &&
            link.boundary !== true &&
            link.to.kind === "port",
        )
        .map((link) => {
          const to = link.to as Extract<SceneLinkEnd, { kind: "port" }>;
          return `${to.node}\u0000${to.port}`;
        }),
    );
    // A field on the Inputs panel sends its value down its wire, so the inner
    // field shows that value arriving rather than its own dormant one.
    const panelFieldValues = new Map<string, Json>();
    const panel = this.scene.boundaryNodes.find(
      (bnode) => bnode.side === "inputs" && bnode.fields !== undefined,
    );
    const sentValue = (
      from: SceneLinkEnd,
      to: Extract<SceneLinkEnd, { kind: "port" }>,
      fields: Readonly<Record<string, string>> | undefined,
    ): Json | undefined => {
      if (
        panel === undefined ||
        from.kind !== "boundary" ||
        from.side !== "inputs"
      )
        return undefined;
      const key =
        fields === undefined
          ? panel.fields!.heads[from.item]
          : fields[`${to.node}\u0000${to.port}`];
      const row = panel.layout.rows.find(
        (candidate) =>
          candidate.kind === "widget" && candidate.valueKey === key,
      );
      // A dropdown that leads options stays the inner node's editor of the
      // occurrence's choice, as a selector row bound to the boundary does.
      if (row?.kind !== "widget" || row.selector !== undefined)
        return undefined;
      const wired = panel.fields!.wired;
      return Object.hasOwn(wired, row.valueKey)
        ? wired[row.valueKey]!.value
        : (panel.fields!.node.values[row.valueKey] ??
            row.automatic?.value ??
            effectiveWidgetDefault(row.spec));
    };
    // Inner inputs each sent value reaches, directly or through reroutes.
    const viaReroute = new Set<string>();
    let pending = this.scene.links.flatMap((link) =>
      link.drivesValue !== false &&
      link.from.kind === "boundary" &&
      link.from.side === "inputs"
        ? [{ from: link.from, to: link.to, fields: link.boundaryFields }]
        : [],
    );
    while (pending.length > 0) {
      const next: typeof pending = [];
      for (const { from, to, fields } of pending) {
        if (to.kind === "port") {
          const targets =
            fields === undefined
              ? [to]
              : Object.keys(fields)
                  .filter(
                    (key) =>
                      key === `${to.node}\u0000${to.port}` ||
                      key.startsWith(`${to.node}\u0000${to.port}.`),
                  )
                  .map((key) => ({
                    ...to,
                    port: key.slice(to.node.length + 1),
                  }));
          for (const target of targets) {
            const value = sentValue(from, target, fields);
            if (value !== undefined)
              panelFieldValues.set(`${target.node}\u0000${target.port}`, value);
          }
        } else if (to.kind === "reroute" && !viaReroute.has(to.reroute)) {
          viaReroute.add(to.reroute);
          for (const link of this.scene.links)
            if (
              link.from.kind === "reroute" &&
              link.from.reroute === to.reroute
            )
              next.push({ from, to: link.to, fields });
        }
      }
      pending = next;
    }
    this.panelFieldValues = panelFieldValues;
  }

  private updatePresentation(): void {
    this.paintTime = performance.now();
    this.foldPaint.clear();
    for (const [id, placement] of this.placements) {
      if (this.paintTime - placement.started >= productMotion.nodePlace)
        this.placements.delete(id);
    }
    for (const [id, started] of this.wirePlacements) {
      if (
        this.paintTime - started >=
        productMotion.wireDelay + productMotion.wireDraw
      )
        this.wirePlacements.delete(id);
    }
    for (const [id, fold] of this.folds) {
      if (
        this.paintTime - fold.started >=
        Math.max(
          productMotion.fold,
          productMotion.foldRowsDelay + productMotion.foldRows,
        )
      )
        this.folds.delete(id);
      else
        this.foldPaint.set(
          id,
          foldForPaint(
            fold.from,
            fold.to,
            this.paintTime - fold.started,
            fold.initial,
          ),
        );
    }
  }

  private render(): void {
    this.updatePresentation();
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const dpr = globalThis.devicePixelRatio ?? 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    // A collapsed/hidden host yields zero CSS size: nothing to paint, and
    // the scale transform below would divide by zero.
    if (w <= 0 || h <= 0) return;
    // The backing store is integer pixels. Compare and assign the ROUNDED
    // dimensions: at fractional devicePixelRatio, comparing against the
    // fractional product would mismatch every frame and reallocate the
    // backing store on every repaint.
    const pixelWidth = Math.max(1, Math.round(w * dpr));
    const pixelHeight = Math.max(1, Math.round(h * dpr));
    if (
      this.canvas.width !== pixelWidth ||
      this.canvas.height !== pixelHeight
    ) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
      if (this.previewPixelCount > pixelWidth * pixelHeight) {
        this.previewPixels.clear();
        this.previewPixelCount = 0;
      }
    }
    const t = this.tokens;
    ctx.setTransform(pixelWidth / w, 0, 0, pixelHeight / h, 0, 0);
    ctx.fillStyle = t.colors.canvasBackground;
    ctx.fillRect(0, 0, w, h);

    const { scale } = this.viewport;
    // Align paint, not the logical camera, to physical pixels so camera-only
    // translation preserves sharp retained imagery without bitmap resampling.
    const vx =
      Math.round((this.viewport.x * pixelWidth) / w) / (pixelWidth / w);
    const vy =
      Math.round((this.viewport.y * pixelHeight) / h) / (pixelHeight / h);
    ctx.translate(vx, vy);
    ctx.scale(scale, scale);

    // Visible world rect for culling.
    const view = { x: -vx / scale, y: -vy / scale, w: w / scale, h: h / scale };
    this.drawCanvasLayers("background", ctx, view, scale);
    if (
      this.graphTileSurface?.getContext("2d")?.isContextLost() ||
      this.graphPatchSurface?.getContext("2d")?.isContextLost() ||
      this.dynamicTileSurface?.getContext("2d")?.isContextLost()
    ) {
      this.clearGraphTiles();
      this.graphTileSurface = undefined;
      this.graphPatchSurface = undefined;
      this.dynamicTileSurface = undefined;
    }
    const animateCarry = this.hasAnimatedCarryLines();
    const scaleChanging = this.isScaleChanging();
    const dynamicFrameActive =
      this.overlay.resizePreview !== undefined &&
      this.scene.nodes.some(
        (n) =>
          n.id === this.overlay.resizePreview?.nodeId && n.frame !== undefined,
      );
    if (
      !scaleChanging &&
      !dynamicFrameActive &&
      typeof OffscreenCanvas !== "undefined" &&
      typeof OffscreenCanvas.prototype.transferToImageBitmap === "function" &&
      !animateCarry &&
      !this.hasRunningNodes &&
      !this.hasBusyButtons &&
      !this.placements.size &&
      !this.wirePlacements.size
    ) {
      const dynamicIds = this.dynamicOverlayIds();
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.drawGraphTiles(ctx, pixelWidth, pixelHeight, dpr, dpr, dynamicIds);
      ctx.restore();
      this.drawTopGraphOverlays(ctx, scale);
    } else if (
      !scaleChanging &&
      typeof OffscreenCanvas !== "undefined" &&
      !animateCarry &&
      !this.hasRunningNodes &&
      !this.hasBusyButtons &&
      !this.placements.size &&
      !this.wirePlacements.size &&
      !this.folds.size
    ) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.drawGraphUncached(ctx, pixelWidth, pixelHeight, dpr, dpr);
      ctx.restore();
      this.drawTopGraphOverlays(ctx, scale);
    } else {
      this.drawGraph(ctx, view, scale);
    }

    const tl = this.getToolboxLayout();
    if (tl) this.drawToolbox(ctx, tl);
    this.drawKeyboardFocus(ctx, scale);
    this.drawPresence(ctx, scale);
    this.drawCanvasLayers("foreground", ctx, view, scale);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const listener of this.presentationListeners) listener();
  }

  /** Full-scene repaints share the retained images' raster origins and alpha composition, not their candidate bins or pixels. */
  private drawGraphUncached(
    ctx: CanvasRenderingContext2D,
    pixelWidth: number,
    pixelHeight: number,
    densityX: number,
    densityY: number,
  ): void {
    const { tilePixels: size, bleedPixels: bleed } =
      canvasPaintTokens.graphCache;
    const { x, y, scale } = this.viewport;
    const pixelX = Math.round(x * densityX);
    const pixelY = Math.round(y * densityY);
    const surface = (this.graphTileSurface ??= new OffscreenCanvas(
      size + bleed * 2,
      size + bleed * 2,
    ));
    for (
      let row = Math.floor(-pixelY / size);
      row < Math.ceil((pixelHeight - pixelY) / size);
      row++
    ) {
      for (
        let column = Math.floor(-pixelX / size);
        column < Math.ceil((pixelWidth - pixelX) / size);
        column++
      ) {
        surface.width = surface.height = size + bleed * 2;
        const target = surface.getContext(
          "2d",
        )! as unknown as CanvasRenderingContext2D;
        const originX = -column * size + bleed;
        const originY = -row * size + bleed;
        target.setTransform(
          densityX * scale,
          0,
          0,
          densityY * scale,
          originX,
          originY,
        );
        this.drawGraph(
          target,
          {
            x: -originX / (densityX * scale),
            y: -originY / (densityY * scale),
            w: (size + bleed * 2) / (densityX * scale),
            h: (size + bleed * 2) / (densityY * scale),
          },
          scale,
          this.scene,
          "tile-merged",
        );
        ctx.drawImage(
          surface,
          bleed,
          bleed,
          size,
          size,
          column * size + pixelX,
          row * size + pixelY,
          size,
          size,
        );
      }
    }
  }

  private dynamicNodePaintBounds(
    entry: SceneNode,
  ): ReturnType<typeof linkBounds> {
    const node = this.nodeForPaint(entry);
    const layout = node.layout;
    const pad = structureCullPad(
      this.viewport.scale,
      this.tokens.pinRadius,
      this.getDetailLevel(),
    );
    const badges =
      this.getDetailLevel() !== "overview"
        ? this.badgedNodeBounds(node)
        : undefined;
    return {
      minX: Math.min(node.x - pad, badges?.x ?? node.x),
      maxX: Math.max(
        node.x + layout.width + pad,
        badges ? badges.x + badges.width : node.x + layout.width,
      ),
      minY: Math.min(node.y - pad, badges?.y ?? node.y),
      maxY: Math.max(
        node.y + layout.height + pad,
        badges ? badges.y + badges.height : node.y + layout.height,
      ),
    };
  }

  private dynamicLinkPaintBounds(
    link: Scene["links"][number],
  ): ReturnType<typeof linkBounds> {
    const from = this.linkEndForPaint(
      link.from,
      "out",
      link.x1,
      link.y1,
      link.source?.frameId,
    );
    const to = this.linkEndForPaint(
      link.to,
      "in",
      link.x2,
      link.y2,
      link.source?.frameId,
    );
    const bounds = linkVisualBounds(link, from.x, from.y, to.x, to.y);
    const pad = linkCullPad(this.viewport.scale);
    return {
      minX: bounds.minX - pad,
      maxX: bounds.maxX + pad,
      minY: bounds.minY - pad,
      maxY: bounds.maxY + pad,
    };
  }

  private drawGraphTiles(
    ctx: CanvasRenderingContext2D,
    pixelWidth: number,
    pixelHeight: number,
    densityX: number,
    densityY: number,
    dynamicIds: ReadonlySet<string>,
  ): void {
    const cache = canvasPaintTokens.graphCache;
    const { tilePixels: size, bleedPixels: bleed } = cache;
    const { x, y, scale } = this.viewport;
    const detailLevel = this.getDetailLevel();
    const pixelX = Math.round(x * densityX);
    const pixelY = Math.round(y * densityY);
    const firstColumn = Math.floor(-pixelX / size);
    const lastColumn = Math.ceil((pixelWidth - pixelX) / size) - 1;
    const firstRow = Math.floor(-pixelY / size);
    const lastRow = Math.ceil((pixelHeight - pixelY) / size) - 1;
    const fullTileSize = size + bleed * 2;
    const sameDynamic =
      this.paintedTileDynamicIds.size === dynamicIds.size &&
      [...dynamicIds].every((id) => this.paintedTileDynamicIds.has(id));
    const retainDrag =
      dynamicIds.size > 0 &&
      this.overlay.dragOffsets?.size === dynamicIds.size &&
      this.scene.nodes.filter(
        (node) => node.frame === undefined && dynamicIds.has(node.id),
      ).length === dynamicIds.size &&
      this.overlay.resizePreview === undefined &&
      this.overlay.textBoxLines === undefined &&
      this.overlay.pictureHeight === undefined &&
      (lastColumn - firstColumn + 1) *
        (lastRow - firstRow + 1) *
        fullTileSize ** 2 <=
        8 * 1024 * 1024;
    if (!retainDrag || !sameDynamic) this.clearDragPaint();
    const overviewUnbatched =
      detailLevel === "overview" &&
      (this.scene.links.length >= 256 || this.scene.reroutes.length >= 256) &&
      (this.overlay.dragOffsets !== undefined ||
        this.overlay.resizePreview !== undefined);
    const transform = `${scale}/${densityX}/${densityY}/${detailLevel}/${overviewUnbatched}`;
    if (transform !== this.graphTileTransform) {
      this.clearGraphTiles();
      this.graphTileTransform = transform;
    } else if (
      !retainDrag ||
      this.paintedTileScene !== this.scene ||
      (this.paintedTileDynamicIds.size > 0 && !sameDynamic)
    ) {
      this.reconcilePaintedSceneTiles(dynamicIds);
    }
    const used = new Set<string>();
    const staticIds = retainDrag ? new Set<string>() : dynamicIds;
    type TileScene = {
      nodes: SceneNode[];
      links: Scene["links"][number][];
      hasOtherContent: boolean;
      hasStaticNodesOrBoundaries: boolean;
    };
    let scenes: Map<string, TileScene> | undefined;
    const assignToGrid = <T>(
      grid: Map<string, T>,
      bounds: ReturnType<typeof linkBounds>,
      append: (bin: T, bounds: ReturnType<typeof linkBounds>) => void,
    ): void => {
      const left = Math.max(
        firstColumn,
        Math.floor((bounds.minX * densityX * scale - bleed) / size) - 1,
      );
      const right = Math.min(
        lastColumn,
        Math.floor((bounds.maxX * densityX * scale + bleed) / size) + 1,
      );
      const top = Math.max(
        firstRow,
        Math.floor((bounds.minY * densityY * scale - bleed) / size) - 1,
      );
      const bottom = Math.min(
        lastRow,
        Math.floor((bounds.maxY * densityY * scale + bleed) / size) + 1,
      );
      for (let r = top; r <= bottom; r++) {
        for (let c = left; c <= right; c++) {
          const bin = grid.get(`${c}/${r}`);
          if (!bin) continue;
          const tx = (c * size - bleed) / (densityX * scale);
          const ty = (r * size - bleed) / (densityY * scale);
          const tw = (size + bleed * 2) / (densityX * scale);
          const th = (size + bleed * 2) / (densityY * scale);
          if (
            bounds.maxX < tx ||
            bounds.minX > tx + tw ||
            bounds.maxY < ty ||
            bounds.minY > ty + th
          )
            continue;
          append(bin, bounds);
        }
      }
    };

    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        const key = `${column}/${row}`;
        used.add(key);
        let tile = this.graphTiles.get(key);
        if (tile === undefined) {
          if (scenes === undefined) {
            scenes = new Map();
            for (let r = firstRow; r <= lastRow; r++) {
              for (let c = firstColumn; c <= lastColumn; c++) {
                const id = `${c}/${r}`;
                if (!this.graphTiles.has(id)) {
                  scenes.set(id, {
                    nodes: [],
                    links: [],
                    hasOtherContent: false,
                    hasStaticNodesOrBoundaries: false,
                  });
                }
              }
            }
            for (const entry of this.scene.nodes) {
              if (staticIds.has(entry.id)) continue;
              assignToGrid(
                scenes,
                this.staticNodePaintBounds(entry),
                (scene) => {
                  scene.nodes.push(entry);
                  scene.hasStaticNodesOrBoundaries = true;
                },
              );
            }
            for (const link of this.scene.links) {
              if (
                staticIds.has(sceneEndId(link.from)) ||
                staticIds.has(sceneEndId(link.to)) ||
                (link.source?.frameId !== undefined &&
                  staticIds.has(link.source.frameId))
              )
                continue;
              assignToGrid(scenes, this.staticLinkPaintBounds(link), (scene) =>
                scene.links.push(link),
              );
            }
            for (const group of this.scene.groups) {
              if (dynamicIds.has(group.id)) continue;
              assignToGrid(
                scenes,
                this.staticGroupPaintBounds(group),
                (scene) => {
                  scene.hasOtherContent = true;
                },
              );
            }
            for (const reroute of this.scene.reroutes) {
              if (dynamicIds.has(reroute.id)) continue;
              assignToGrid(
                scenes,
                this.staticReroutePaintBounds(reroute),
                (scene) => {
                  scene.hasOtherContent = true;
                },
              );
            }
            for (const stub of this.scene.netStubs) {
              const stubDynamic =
                dynamicIds.has(stub.id) || dynamicIds.has(stub.nodeId);
              if (stubDynamic) continue;
              assignToGrid(
                scenes,
                this.staticStubPaintBounds(stub),
                (scene) => {
                  scene.hasOtherContent = true;
                },
              );
            }
            for (const bnode of this.scene.boundaryNodes) {
              if (dynamicIds.has(boundarySceneId(bnode.side))) continue;
              assignToGrid(
                scenes,
                this.staticBoundaryNodePaintBounds(bnode),
                (scene) => {
                  scene.hasOtherContent = true;
                  scene.hasStaticNodesOrBoundaries = true;
                },
              );
            }
          }
          const tileScene = scenes.get(key)!;
          this.graphTileBins.set(key, {
            nodes: tileScene.nodes.map((node) => node.id),
            links: tileScene.links.map((link) => link.id),
            hasStaticNodesOrBoundaries: tileScene.hasStaticNodesOrBoundaries,
          });
          const stale = this.staleGraphTiles.get(key);
          this.staleGraphTiles.delete(key);
          if (
            tileScene.nodes.length === 0 &&
            tileScene.links.length === 0 &&
            !tileScene.hasOtherContent
          ) {
            stale?.tile.close();
            this.graphTiles.set(key, null);
            continue;
          }
          const surface = (this.graphTileSurface ??= new OffscreenCanvas(
            size + bleed * 2,
            size + bleed * 2,
          ));
          // Reset paint state as well as pixels before rendering another tile.
          surface.width = surface.height = size + bleed * 2;
          const target = surface.getContext(
            "2d",
          )! as unknown as CanvasRenderingContext2D;
          const originX = -column * size + bleed;
          const originY = -row * size + bleed;
          const view = {
            x: -originX / (densityX * scale),
            y: -originY / (densityY * scale),
            w: (size + bleed * 2) / (densityX * scale),
            h: (size + bleed * 2) / (densityY * scale),
          };
          if (stale === undefined) {
            target.setTransform(
              densityX * scale,
              0,
              0,
              densityY * scale,
              originX,
              originY,
            );
            this.drawGraph(
              target,
              view,
              scale,
              { ...this.scene, nodes: tileScene.nodes, links: tileScene.links },
              "static",
              staticIds,
            );
          } else {
            // Whole pixels, one beyond each changed area, so edges inside an area are painted as in a whole tile.
            // Areas that meet are joined so each pixel is replaced once.
            const areas: {
              left: number;
              top: number;
              right: number;
              bottom: number;
            }[] = [];
            for (const dirty of stale.dirty) {
              let area = {
                left: Math.max(
                  0,
                  Math.floor(dirty.minX * densityX * scale + originX) - 1,
                ),
                top: Math.max(
                  0,
                  Math.floor(dirty.minY * densityY * scale + originY) - 1,
                ),
                right: Math.min(
                  fullTileSize,
                  Math.ceil(dirty.maxX * densityX * scale + originX) + 1,
                ),
                bottom: Math.min(
                  fullTileSize,
                  Math.ceil(dirty.maxY * densityY * scale + originY) + 1,
                ),
              };
              if (area.right <= area.left || area.bottom <= area.top) continue;
              for (let index = areas.length - 1; index >= 0; index--) {
                const other = areas[index]!;
                if (
                  other.right < area.left ||
                  other.left > area.right ||
                  other.bottom < area.top ||
                  other.top > area.bottom
                )
                  continue;
                area = {
                  left: Math.min(area.left, other.left),
                  top: Math.min(area.top, other.top),
                  right: Math.max(area.right, other.right),
                  bottom: Math.max(area.bottom, other.bottom),
                };
                areas.splice(index, 1);
                index = areas.length;
              }
              areas.push(area);
            }
            target.drawImage(stale.tile, 0, 0);
            stale.tile.close();
            const patch = (this.graphPatchSurface ??= new OffscreenCanvas(
              fullTileSize,
              fullTileSize,
            ));
            for (const area of areas) {
              patch.width = patch.height = fullTileSize;
              const paint = patch.getContext(
                "2d",
              )! as unknown as CanvasRenderingContext2D;
              // Paint may spill past an item's bounds by up to the bleed, as it may past a tile's edge.
              const inArea = (bounds: ReturnType<typeof linkBounds>): boolean =>
                !(
                  bounds.maxX * densityX * scale + originX <
                    area.left - bleed ||
                  bounds.minX * densityX * scale + originX >
                    area.right + bleed ||
                  bounds.maxY * densityY * scale + originY < area.top - bleed ||
                  bounds.minY * densityY * scale + originY > area.bottom + bleed
                );
              this.partialTilePaint = [area];
              paint.setTransform(
                densityX * scale,
                0,
                0,
                densityY * scale,
                originX,
                originY,
              );
              try {
                this.drawGraph(
                  paint,
                  view,
                  scale,
                  {
                    ...this.scene,
                    nodes: tileScene.nodes.filter((node) =>
                      inArea(this.staticNodePaintBounds(node)),
                    ),
                    links: tileScene.links.filter((link) =>
                      inArea(this.staticLinkPaintBounds(link)),
                    ),
                  },
                  "static",
                  staticIds,
                );
              } finally {
                this.partialTilePaint = undefined;
              }
              // Rasterize without an extra clip, which can change antialiasing at item edges.
              const width = area.right - area.left,
                height = area.bottom - area.top;
              target.clearRect(area.left, area.top, width, height);
              target.drawImage(
                patch,
                area.left,
                area.top,
                width,
                height,
                area.left,
                area.top,
                width,
                height,
              );
            }
          }
          tile = surface.transferToImageBitmap();
          this.graphTiles.set(key, tile);
        }
      }
    }

    // Bin dynamic moving items onto the visible tile grid without creating ImageBitmaps.
    type DynBin = {
      nodes: SceneNode[];
      links: Scene["links"][number][];
      bounds: ReturnType<typeof linkBounds>[];
    };
    let dynBins: Map<string, DynBin> | undefined;
    if (dynamicIds.size > 0 || (this.overlay.receivingGroups?.size ?? 0) > 0) {
      dynBins = new Map();
      for (let r = firstRow; r <= lastRow; r++) {
        for (let c = firstColumn; c <= lastColumn; c++) {
          dynBins.set(`${c}/${r}`, { nodes: [], links: [], bounds: [] });
        }
      }
      const off = (id: string) =>
        this.overlay.dragOffsets?.get(id) ?? ZERO_OFFSET;
      for (const entry of this.scene.nodes) {
        if (!dynamicIds.has(entry.id)) continue;
        const bounds = this.dynamicNodePaintBounds(entry);
        const original = retainDrag
          ? this.staticNodePaintBounds(entry)
          : bounds;
        assignToGrid(
          dynBins,
          {
            minX: Math.min(bounds.minX, original.minX),
            maxX: Math.max(bounds.maxX, original.maxX),
            minY: Math.min(bounds.minY, original.minY),
            maxY: Math.max(bounds.maxY, original.maxY),
          },
          (bin, area) => {
            bin.nodes.push(entry);
            bin.bounds.push(area);
          },
        );
      }
      for (const link of this.scene.links) {
        if (
          !dynamicIds.has(sceneEndId(link.from)) &&
          !dynamicIds.has(sceneEndId(link.to)) &&
          !(
            link.source?.frameId !== undefined &&
            dynamicIds.has(link.source.frameId)
          )
        )
          continue;
        const bounds = this.dynamicLinkPaintBounds(link);
        const original = retainDrag ? this.staticLinkPaintBounds(link) : bounds;
        assignToGrid(
          dynBins,
          {
            minX: Math.min(bounds.minX, original.minX),
            maxX: Math.max(bounds.maxX, original.maxX),
            minY: Math.min(bounds.minY, original.minY),
            maxY: Math.max(bounds.maxY, original.maxY),
          },
          (bin, area) => {
            bin.links.push(link);
            bin.bounds.push(area);
          },
        );
      }
      for (const group of this.scene.groups) {
        const groupMoving =
          dynamicIds.has(group.id) ||
          this.overlay.groupDragOffset?.groupId === group.id;
        const receiving = this.overlay.receivingGroups?.has(group.id) === true;
        if (!groupMoving && !receiving) continue;
        const gOff = this.overlay.groupDragOffset;
        const sOff = off(group.id);
        const dx = sOff.dx + (gOff?.groupId === group.id ? gOff.dx : 0);
        const dy = sOff.dy + (gOff?.groupId === group.id ? gOff.dy : 0);
        const base = this.staticGroupPaintBounds(group);
        assignToGrid(
          dynBins,
          {
            minX: base.minX + dx,
            maxX: base.maxX + dx,
            minY: base.minY + dy,
            maxY: base.maxY + dy,
          },
          (bin, area) => {
            bin.bounds.push(area);
          },
        );
      }
      for (const reroute of this.scene.reroutes) {
        if (!dynamicIds.has(reroute.id)) continue;
        const o = off(reroute.id);
        const base = this.staticReroutePaintBounds(reroute);
        assignToGrid(
          dynBins,
          {
            minX: base.minX + o.dx,
            maxX: base.maxX + o.dx,
            minY: base.minY + o.dy,
            maxY: base.maxY + o.dy,
          },
          (bin, area) => {
            bin.bounds.push(area);
          },
        );
      }
      for (const stub of this.scene.netStubs) {
        const bodyOff = this.overlay.netViewSelection?.has(stub.id)
          ? off(stub.id)
          : stub.authoredAbsolute === true
            ? ZERO_OFFSET
            : off(stub.nodeId);
        const pinOff = off(stub.nodeId);
        const moving = dynamicIds.has(stub.id) || dynamicIds.has(stub.nodeId);
        if (!moving) continue;
        const out =
          canvasPaintTokens.net.selectionOutset +
          canvasPaintTokens.net.leadCullPadding;
        const bounds = {
          minX: Math.min(stub.x + bodyOff.dx, stub.pinX + pinOff.dx) - out,
          maxX:
            Math.max(stub.x + bodyOff.dx + stub.width, stub.pinX + pinOff.dx) +
            out,
          minY: Math.min(stub.y + bodyOff.dy, stub.pinY + pinOff.dy) - out,
          maxY:
            Math.max(stub.y + bodyOff.dy + stub.height, stub.pinY + pinOff.dy) +
            out,
        };
        const original = retainDrag ? this.staticStubPaintBounds(stub) : bounds;
        const combined = {
          minX: Math.min(bounds.minX, original.minX),
          minY: Math.min(bounds.minY, original.minY),
          maxX: Math.max(bounds.maxX, original.maxX),
          maxY: Math.max(bounds.maxY, original.maxY),
        };
        assignToGrid(dynBins, combined, (bin, area) => {
          bin.bounds.push(area);
        });
      }
      for (const bnode of this.scene.boundaryNodes) {
        const bId = boundarySceneId(bnode.side);
        if (!dynamicIds.has(bId)) continue;
        const o = off(bId);
        const base = this.staticBoundaryNodePaintBounds(bnode);
        assignToGrid(
          dynBins,
          {
            minX: base.minX + o.dx,
            maxX: base.maxX + o.dx,
            minY: base.minY + o.dy,
            maxY: base.maxY + o.dy,
          },
          (bin, area) => {
            bin.bounds.push(area);
          },
        );
      }
    }

    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        const key = `${column}/${row}`;
        const tile = this.graphTiles.get(key) ?? null;
        const dynBin = dynBins?.get(key);
        if (!dynBin || dynBin.bounds.length === 0) {
          if (tile !== null)
            ctx.drawImage(
              tile,
              bleed,
              bleed,
              size,
              size,
              column * size + pixelX,
              row * size + pixelY,
              size,
              size,
            );
          continue;
        }
        const dynSurface = (this.dynamicTileSurface ??= new OffscreenCanvas(
          fullTileSize,
          fullTileSize,
        ));
        if (
          dynSurface.width !== fullTileSize ||
          dynSurface.height !== fullTileSize
        ) {
          dynSurface.width = fullTileSize;
          dynSurface.height = fullTileSize;
        }
        const target = dynSurface.getContext(
          "2d",
        )! as unknown as CanvasRenderingContext2D;
        target.setTransform(1, 0, 0, 1, 0, 0);
        if (typeof target.clearRect === "function")
          target.clearRect(0, 0, fullTileSize, fullTileSize);
        else dynSurface.width = dynSurface.height = fullTileSize;
        const originX = -column * size + bleed;
        const originY = -row * size + bleed;
        const tileView = {
          x: -originX / (densityX * scale),
          y: -originY / (densityY * scale),
          w: fullTileSize / (densityX * scale),
          h: fullTileSize / (densityY * scale),
        };
        const staticBin = this.graphTileBins.get(key);
        let composed: OffscreenCanvas = dynSurface;
        if (tile === null || !staticBin) {
          target.setTransform(
            densityX * scale,
            0,
            0,
            densityY * scale,
            originX,
            originY,
          );
          this.drawGraph(
            target,
            tileView,
            scale,
            { ...this.scene, nodes: dynBin.nodes, links: dynBin.links },
            "dynamic",
            dynamicIds,
          );
        } else {
          // Preserve exact scene z-order and alpha composition where moving items share a tile with static content.
          const nodeSet = new Set([
            ...staticBin.nodes,
            ...dynBin.nodes.map((node) => node.id),
          ]);
          const linkSet = new Set([
            ...staticBin.links,
            ...dynBin.links.map((link) => link.id),
          ]);
          const mergedNodes = this.scene.nodes.filter((node) =>
            nodeSet.has(node.id),
          );
          const mergedLinks = this.scene.links.filter((link) =>
            linkSet.has(link.id),
          );
          const areas = retainDrag
            ? dynBin.bounds
                .map((bounds) => ({
                  left: Math.max(
                    0,
                    Math.floor(bounds.minX * densityX * scale + originX) - 1,
                  ),
                  top: Math.max(
                    0,
                    Math.floor(bounds.minY * densityY * scale + originY) - 1,
                  ),
                  right: Math.min(
                    fullTileSize,
                    Math.ceil(bounds.maxX * densityX * scale + originX) + 1,
                  ),
                  bottom: Math.min(
                    fullTileSize,
                    Math.ceil(bounds.maxY * densityY * scale + originY) + 1,
                  ),
                }))
                .filter(
                  (area) => area.right > area.left && area.bottom > area.top,
                )
            : undefined;
          target.setTransform(
            densityX * scale,
            0,
            0,
            densityY * scale,
            originX,
            originY,
          );
          this.replayNodePaint = retainDrag;
          this.partialTilePaint = areas;
          try {
            this.drawGraph(
              target,
              tileView,
              scale,
              { ...this.scene, nodes: mergedNodes, links: mergedLinks },
              "tile-merged",
            );
          } finally {
            this.replayNodePaint = false;
            this.partialTilePaint = undefined;
          }
          if (areas !== undefined) {
            composed = this.graphPatchSurface ??= new OffscreenCanvas(
              fullTileSize,
              fullTileSize,
            );
            composed.width = composed.height = fullTileSize;
            const paint = composed.getContext("2d")!;
            paint.drawImage(tile, 0, 0);
            for (const area of areas) {
              const width = area.right - area.left,
                height = area.bottom - area.top;
              paint.clearRect(area.left, area.top, width, height);
              paint.drawImage(
                dynSurface,
                area.left,
                area.top,
                width,
                height,
                area.left,
                area.top,
                width,
                height,
              );
            }
          }
        }
        ctx.drawImage(
          composed,
          bleed,
          bleed,
          size,
          size,
          column * size + pixelX,
          row * size + pixelY,
          size,
          size,
        );
      }
    }

    // Retain only the visible working set, independent of total graph size or pan distance.
    for (const [key, tile] of this.graphTiles) {
      if (used.has(key)) continue;
      tile?.close();
      this.graphTiles.delete(key);
      this.graphTileBins.delete(key);
    }
    this.clearStaleGraphTiles();
    this.paintedTileScene = this.scene;
    this.paintedTileDynamicIds = dynamicIds;
  }

  private drawGraph(
    ctx: CanvasRenderingContext2D,
    view: Readonly<{ x: number; y: number; w: number; h: number }>,
    scale: number,
    scene: Scene = this.scene,
    layer: "all" | "tile-merged" | "static" | "dynamic" = "all",
    dynamicIds?: ReadonlySet<string>,
  ): void {
    const order = scenePaintOrder(this.scene);
    const held = new Set(
      layer === "static" ? [] : this.overlay.dragOffsets?.keys(),
    );
    if (!order.hasFrames && held.size === 0) {
      this.drawGraphContents(
        ctx,
        view,
        scale,
        scene,
        layer,
        dynamicIds,
        undefined,
        () => {},
      );
      if (layer === "all") this.drawTopGraphOverlays(ctx, scale);
      return;
    }
    if (held.size > 0) {
      for (const node of order.nodes) {
        if (node.source !== undefined && held.has(node.source.frameId))
          held.add(node.id);
      }
    }
    const nodes = new Map(scene.nodes.map((node) => [node.id, node]));
    const owners = new Map(
      this.scene.nodes.map((node) => [node.id, node.source?.frameId]),
    );
    const paint = (frameId?: string, holding = false): void => {
      const frameHeld = frameId !== undefined && held.has(frameId);
      const inLayer = (owner?: string): boolean =>
        holding && frameId === undefined
          ? owner === undefined || !held.has(owner)
          : owner === frameId;
      const contents: Scene = {
        ...scene,
        nodes: this.scene.nodes.filter(
          (node) =>
            held.has(node.id) === holding &&
            inLayer(node.source?.frameId) &&
            (nodes.has(node.id) || node.frame !== undefined),
        ),
        links: scene.links.filter(
          (link) => link.source?.frameId === frameId && frameHeld === holding,
        ),
        groups: scene.groups.filter(
          (group) => group.source?.frameId === frameId && frameHeld === holding,
        ),
        reroutes: scene.reroutes.filter(
          (reroute) =>
            reroute.source?.frameId === frameId && frameHeld === holding,
        ),
        netStubs: scene.netStubs.filter(
          (stub) =>
            held.has(stub.nodeId) === holding &&
            inLayer(owners.get(stub.nodeId)),
        ),
        boundaryNodes:
          frameId === undefined
            ? scene.boundaryNodes.filter(
                (node) => held.has(boundarySceneId(node.side)) === holding,
              )
            : [],
      };
      this.drawGraphContents(
        ctx,
        view,
        scale,
        contents,
        layer,
        dynamicIds,
        frameId === undefined ? undefined : nodes.get(frameId),
        (id) => paint(id, holding),
      );
    };
    paint();
    // A held child leaves its parent's paint layer; a held frame keeps its contents together.
    if (held.size > 0) paint(undefined, true);
    if (layer === "all") this.drawTopGraphOverlays(ctx, scale);
  }

  private drawGraphContents(
    ctx: CanvasRenderingContext2D,
    view: Readonly<{ x: number; y: number; w: number; h: number }>,
    scale: number,
    scene: Scene,
    layer: "all" | "tile-merged" | "static" | "dynamic",
    dynamicIds: ReadonlySet<string> | undefined,
    frame: SceneNode | undefined,
    paintFrame: (frameId: string) => void,
  ): void {
    const t = this.tokens;
    const detailLevel = this.getDetailLevel();
    const contentDetail = detailLevel !== "overview";
    const paintPad = linkCullPad(scale);
    const rerouteRadius = detailRadius(REROUTE_RADIUS, scale, detailLevel);
    const structurePad = structureCullPad(scale, t.pinRadius, detailLevel);
    const offsets = layer === "static" ? undefined : this.overlay.dragOffsets;
    const off = (nodeId: string) => offsets?.get(nodeId) ?? ZERO_OFFSET;
    const isDynamic = (id: string): boolean => dynamicIds?.has(id) === true;
    const linkIsDynamic = (link: Scene["links"][number]): boolean =>
      isDynamic(sceneEndId(link.from)) ||
      isDynamic(sceneEndId(link.to)) ||
      (link.source?.frameId !== undefined && isDynamic(link.source.frameId));
    const dynamicPass = layer === "dynamic";

    // A frame and its contents occupy its ordinary node position in the parent.
    for (const sceneNode of frame === undefined ? [] : [frame]) {
      const moving = isDynamic(sceneNode.id);
      if (layer === "static" && moving) continue;
      if (dynamicPass && !moving) continue;
      const node = this.nodeForPaint(sceneNode);
      this.drawNode(ctx, node, detailLevel, view, 0, 0);
      this.drawCarryLines(ctx, node, 0, 0);
    }

    // Groups draw first: rectangles UNDER links and nodes.
    for (const group of scene.groups) {
      const gOff =
        layer === "static" ? undefined : this.overlay.groupDragOffset;
      const groupMoving =
        isDynamic(group.id) ||
        this.overlay.groupDragOffset?.groupId === group.id;
      const receiving = this.overlay.receivingGroups?.has(group.id) === true;
      if (layer === "static" && groupMoving) continue;
      if (dynamicPass && !groupMoving && !receiving) continue;
      const selectedOff = off(group.id);
      const gx =
        group.x + selectedOff.dx + (gOff?.groupId === group.id ? gOff.dx : 0);
      const gy =
        group.y + selectedOff.dy + (gOff?.groupId === group.id ? gOff.dy : 0);
      const selected = this.overlay.groupSelection?.has(group.id) === true;
      const paint = canvasPaintTokens.group;
      const stroke = selected ? paint.selectedStroke : paint.stroke;
      const groupStroke = screenAwareStroke(stroke, scale, stroke);
      const groupPad =
        (selected ? paint.selectionOutset : 0) +
        groupStroke / 2 +
        paint.cullScreenPadding / finiteScale(scale);
      if (
        gx + group.width + groupPad < view.x ||
        gx - groupPad > view.x + view.w ||
        gy + group.height + groupPad < view.y ||
        gy - groupPad > view.y + view.h
      ) {
        continue;
      }
      if (dynamicPass && !groupMoving) {
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.roundRect(gx, gy, group.width, group.height, t.cornerRadius);
        ctx.strokeStyle = t.colors.label;
        ctx.lineWidth = screenAwareStroke(paint.stroke, scale, paint.stroke);
        ctx.stroke();
        ctx.restore();
        continue;
      }
      this.drawGroup(
        ctx,
        group,
        gx,
        gy,
        detailLevel,
        layer === "static" ? false : receiving,
      );
      if (selected) {
        ctx.save();
        ctx.strokeStyle = this.tokens.colors.nodeSelectedBorder;
        ctx.lineWidth = groupStroke;
        ctx.setLineDash(
          screenAwareDash(
            canvasPaintTokens.dash.groupSelection.world,
            canvasPaintTokens.dash.groupSelection.screen,
            scale,
          ),
        );
        ctx.strokeRect(
          gx - paint.selectionOutset,
          gy - paint.selectionOutset,
          group.width + paint.selectionOutset * 2,
          group.height + paint.selectionOutset * 2,
        );
        ctx.restore();
      }
    }

    const batchedOverviewLinks = new Set<string>();
    if (
      !dynamicPass &&
      detailLevel === "overview" &&
      this.scene.links.length >= 256 &&
      !this.folds.size &&
      !this.wirePlacements.size &&
      this.overlay.dragOffsets === undefined &&
      this.overlay.resizePreview === undefined &&
      this.scopeHighlight === undefined &&
      this.inactiveNodes === undefined
    ) {
      const batches = new Map<
        string | undefined,
        Array<readonly [number, number, number, number]>
      >();
      for (const link of scene.links) {
        if (layer === "static" && linkIsDynamic(link)) continue;
        if (
          link.hidden === true ||
          this.overlay.hiddenLinkIds?.has(link.id) === true ||
          this.overlay.linkSelection?.has(link.id) === true ||
          link.maybeAbsent === true ||
          this.nothingLinks.has(link.id) ||
          link.dimmed === true ||
          link.sourceMuted === true ||
          link.mismatch === true
        )
          continue;
        const bounds = linkBounds(link.x1, link.y1, link.x2, link.y2);
        if (
          bounds.maxX + paintPad < view.x ||
          bounds.minX - paintPad > view.x + view.w ||
          bounds.maxY + paintPad < view.y ||
          bounds.minY - paintPad > view.y + view.h
        )
          continue;
        const batch = batches.get(link.typeName) ?? [];
        batch.push([link.x1, link.y1, link.x2, link.y2]);
        batches.set(link.typeName, batch);
        batchedOverviewLinks.add(link.id);
      }
      ctx.lineWidth = screenAwareStroke(
        canvasPaintTokens.link.stroke,
        scale,
        canvasPaintTokens.link.minScreenStroke,
      );
      for (const [typeName, batch] of batches) {
        ctx.strokeStyle =
          typeName === undefined
            ? t.colors.linkDefault
            : presentedType(t, { kind: "concrete", name: typeName }).color;
        ctx.beginPath();
        for (const [x1, y1, x2, y2] of batch)
          this.appendLinkPath(ctx, x1, y1, x2, y2);
        ctx.stroke();
      }
    }

    for (const link of scene.links) {
      if (batchedOverviewLinks.has(link.id)) continue;
      const moving = linkIsDynamic(link);
      if (layer === "static" && moving) continue;
      if (dynamicPass && !moving) continue;
      // Collapsed-net noodles exist for connectivity only; endpoint tags
      // are their visual form.
      if (link.hidden === true) continue;
      // A link being rewired hides: the ghost noodle IS that connection,
      // visually moving with the cursor - the stale segment would read as
      // "still connected".
      if (this.overlay.hiddenLinkIds?.has(link.id)) continue;
      const placedAt = this.wirePlacements.get(link.id);
      const wireProgress =
        placedAt === undefined
          ? 1
          : productMotionProgress(
              (this.paintTime - placedAt - productMotion.wireDelay) /
                productMotion.wireDraw,
              productMotion.easeOutCurve,
            );
      if (wireProgress === 0) continue;
      const from = this.linkEndForPaint(
        link.from,
        "out",
        link.x1,
        link.y1,
        link.source?.frameId,
      );
      const to = this.linkEndForPaint(
        link.to,
        "in",
        link.x2,
        link.y2,
        link.source?.frameId,
      );
      const x1 = from.x;
      const y1 = from.y;
      const x2 = to.x;
      const y2 = to.y;
      // Include the name backing and the curve's control hull: both can
      // extend beyond the endpoints.
      // Pad by paint thickness so a selected stroke or the midpoint dot
      // does not pop at the viewport edge.
      const bounds = linkVisualBounds(link, x1, y1, x2, y2);
      if (
        bounds.maxX + paintPad < view.x ||
        bounds.minX - paintPad > view.x + view.w ||
        bounds.maxY + paintPad < view.y ||
        bounds.minY - paintPad > view.y + view.h
      ) {
        continue;
      }
      // Scope dimming keys off BOTH ends' own membership: node ends by node,
      // reroute ends by reroute. Boundary pseudo-ends never dim a segment on
      // their own.
      const outOfScope =
        (this.scopeHighlight !== undefined ||
          this.inactiveNodes !== undefined) &&
        (this.endOutOfScope(link.from) || this.endOutOfScope(link.to));
      if (outOfScope) ctx.globalAlpha = SCOPE_DIM;
      if (link.dimmed === true)
        ctx.globalAlpha *= canvasPaintTokens.widget.inactiveOpacity;
      // A wire out of a muted node fades with it; the mute adds no dashes.
      if (link.sourceMuted === true)
        ctx.globalAlpha *= canvasPaintTokens.node.modeOpacity;
      if (this.overlay.linkSelection?.has(link.id)) {
        this.drawLink(
          ctx,
          x1,
          y1,
          x2,
          y2,
          link.typeName,
          {
            color: this.tokens.colors.nodeSelectedBorder,
            width: canvasPaintTokens.link.selectedStroke,
            minScreenWidth: canvasPaintTokens.link.selectedMinScreenStroke,
          },
          wireProgress,
        );
      }
      // A wire a finished run proved empty keeps its route and color and
      // takes the skipped node's dots, distinct from the maybe-absent dash
      // that only says a value might not exist.
      const nothing = this.nothingLinks.has(link.id);
      if (nothing)
        ctx.setLineDash(
          screenAwareDash(
            canvasPaintTokens.stateDash.skipped.world,
            canvasPaintTokens.stateDash.skipped.screen,
            scale,
          ),
        );
      else if (link.maybeAbsent === true || link.dimmed === true)
        ctx.setLineDash(
          screenAwareDash(
            canvasPaintTokens.dash.maybeAbsentLink.world,
            canvasPaintTokens.dash.maybeAbsentLink.screen,
            scale,
          ),
        );
      // A proven conflict takes its strongest problem's color at the
      // wider mismatch stroke, without changing absence or mute hints.
      if (link.mismatch === true) {
        this.drawLink(
          ctx,
          x1,
          y1,
          x2,
          y2,
          link.typeName,
          {
            color:
              link.mismatchKind === "warning"
                ? PROBLEM_WARNING_BADGE.color
                : t.colors.error,
            width: canvasPaintTokens.link.mismatchStroke,
            minScreenWidth: canvasPaintTokens.link.mismatchMinScreenStroke,
          },
          wireProgress,
        );
      } else {
        this.drawLink(
          ctx,
          x1,
          y1,
          x2,
          y2,
          link.typeName,
          undefined,
          wireProgress,
        );
      }
      if (nothing || link.maybeAbsent === true || link.dimmed === true)
        ctx.setLineDash([]);
      // Midpoint grab dot: a visible handle for clicking the noodle (and
      // double-click reroute insertion). Boundary noodles carry it too -
      // they select and delete like any noodle (delete lowers to
      // boundary.unbind); only reroute insertion is gated at dblclick.
      // Net delivery noodles carry NO dot: splicing between a Set and a
      // Get has no defined semantics, and their midpoint is the name label.
      if (contentDetail && link.netId === undefined && wireProgress === 1) {
        // Bezier t=0.5 with symmetric horizontal control offsets: the
        // offsets cancel, so the handle sits at the plain segment midpoint.
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        ctx.beginPath();
        const midpointHovered = this.overlay.hoveredLinkMidpoint === link.id;
        ctx.arc(
          mx,
          my,
          midpointHovered
            ? canvasPaintTokens.link.hoveredMidpointRadius
            : canvasPaintTokens.link.midpointRadius,
          0,
          Math.PI * 2,
        );
        // The grab dot follows the noodle's problem color.
        ctx.fillStyle =
          link.mismatch === true
            ? link.mismatchKind === "warning"
              ? PROBLEM_WARNING_BADGE.color
              : t.colors.error
            : link.typeName
              ? presentedType(t, { kind: "concrete", name: link.typeName })
                  .color
              : t.colors.linkDefault;
        ctx.fill();
        ctx.strokeStyle = midpointHovered
          ? t.colors.dropTarget
          : t.colors.canvasBackground;
        ctx.lineWidth = midpointHovered
          ? canvasPaintTokens.link.hoveredMidpointStroke
          : canvasPaintTokens.link.midpointStroke;
        ctx.stroke();
      }
      // The canvas-colour backing keeps steep wires out of the name.
      if (
        link.netName !== undefined &&
        link.id !== this.renamingNetLabel &&
        contentDetail &&
        wireProgress === 1
      ) {
        ctx.font = `${t.fontSize}px ${t.fontFamily}`;
        const rect = netNameRect(
          { ...link, x1, y1, x2, y2 },
          link.netNameSize ?? {
            width: ctx.measureText(link.netName).width,
            height: t.fontSize,
          },
        )!;
        ctx.fillStyle = t.colors.canvasBackground;
        ctx.beginPath();
        ctx.roundRect(
          rect.x,
          rect.y,
          rect.width,
          rect.height,
          canvasPaintTokens.link.nameRadius,
        );
        ctx.fill();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = t.colors.label;
        ctx.fillText(link.netName, (x1 + x2) / 2, (y1 + y2) / 2);
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
      }
      ctx.globalAlpha = 1;
    }

    const batchedOverviewReroutes = new Set<string>();
    if (
      !dynamicPass &&
      detailLevel === "overview" &&
      this.scene.reroutes.length >= 256 &&
      this.overlay.dragOffsets === undefined &&
      this.scopeHighlight === undefined
    ) {
      const batches = new Map<
        string | undefined,
        Array<readonly [number, number]>
      >();
      for (const reroute of this.scene.reroutes) {
        if (layer === "static" && isDynamic(reroute.id)) continue;
        if (
          reroute.dimmed === true ||
          reroute.sourceMuted === true ||
          this.overlay.rerouteSelection?.has(reroute.id) === true ||
          this.overlay.dropTargets?.has(rerouteTargetKey(reroute.id)) ===
            true ||
          this.overlay.hoveredReroute === reroute.id
        )
          continue;
        const pad = Math.max(
          rerouteRadius + canvasPaintTokens.reroute.cullPadding,
          statusRingCullPad(rerouteRadius, scale),
        );
        if (
          reroute.x + pad < view.x ||
          reroute.x - pad > view.x + view.w ||
          reroute.y + pad < view.y ||
          reroute.y - pad > view.y + view.h
        )
          continue;
        const batch = batches.get(reroute.typeName) ?? [];
        batch.push([reroute.x, reroute.y]);
        batches.set(reroute.typeName, batch);
        batchedOverviewReroutes.add(reroute.id);
      }
      ctx.lineWidth = screenAwareStroke(
        canvasPaintTokens.reroute.stroke,
        scale,
        canvasPaintTokens.reroute.stroke,
      );
      ctx.strokeStyle = t.colors.canvasBackground;
      for (const [typeName, batch] of batches) {
        ctx.fillStyle =
          typeName === undefined
            ? t.colors.linkDefault
            : presentedType(t, { kind: "concrete", name: typeName }).color;
        ctx.beginPath();
        for (const [x, y] of batch) {
          ctx.moveTo(x + rerouteRadius, y);
          ctx.arc(x, y, rerouteRadius, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();
      }
    }

    // Reroute dots: over their noodles, under nodes. Colored by the traced
    // effective type so a whole chain reads as one wire.
    for (const r of scene.reroutes) {
      if (batchedOverviewReroutes.has(r.id)) continue;
      const moving = isDynamic(r.id);
      if (layer === "static" && moving) continue;
      if (dynamicPass && !moving) continue;
      const o = off(r.id);
      const rx = r.x + o.dx;
      const ry = r.y + o.dy;
      // Revealed ghost sockets extend the cull pad; the hover can only be on
      // an on-screen dot, but the sockets themselves must not clip mid-reveal.
      const pad =
        contentDetail && this.overlay.hoveredReroute === r.id
          ? REROUTE_SOCKET_OFFSET +
            REROUTE_SOCKET_RADIUS +
            canvasPaintTokens.reroute.cullPadding
          : Math.max(
              rerouteRadius + canvasPaintTokens.reroute.cullPadding,
              statusRingCullPad(rerouteRadius, scale),
            );
      if (
        rx + pad < view.x ||
        rx - pad > view.x + view.w ||
        ry + pad < view.y ||
        ry - pad > view.y + view.h
      )
        continue;
      if (this.scopeHighlight && !this.scopeHighlight.reroutes.has(r.id))
        ctx.globalAlpha = SCOPE_DIM;
      if (r.dimmed) ctx.globalAlpha *= canvasPaintTokens.widget.inactiveOpacity;
      if (r.sourceMuted) ctx.globalAlpha *= canvasPaintTokens.node.modeOpacity;
      if (this.overlay.dropTargets?.has(rerouteTargetKey(r.id))) {
        ctx.beginPath();
        ctx.arc(rx, ry, rerouteRadius + STATUS_RING_GAP, 0, Math.PI * 2);
        ctx.strokeStyle = t.colors.dropTarget;
        ctx.lineWidth = screenAwareStroke(
          STATUS_RING_STROKE_WIDTH,
          scale,
          STATUS_RING_STROKE_WIDTH,
        );
        ctx.stroke();
      }
      if (this.overlay.rerouteSelection?.has(r.id)) {
        ctx.beginPath();
        ctx.arc(
          rx,
          ry,
          rerouteRadius + canvasPaintTokens.reroute.selectionOutset,
          0,
          Math.PI * 2,
        );
        ctx.fillStyle = t.colors.nodeSelectedBorder;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(rx, ry, rerouteRadius, 0, Math.PI * 2);
      const dotColor = r.typeName
        ? presentedType(t, { kind: "concrete", name: r.typeName }).color
        : t.colors.linkDefault;
      ctx.fillStyle = dotColor;
      ctx.fill();
      ctx.strokeStyle = t.colors.canvasBackground;
      ctx.lineWidth = screenAwareStroke(
        canvasPaintTokens.reroute.stroke,
        scale,
        canvasPaintTokens.reroute.stroke,
      );
      ctx.stroke();
      // Hover reveals ghost sockets: a hollow input socket left of the dot
      // and output socket right of it, each on a short stem. They advertise
      // the drag-a-link affordance ComfyUI users expect, replacing the
      // undiscoverable Alt+drag as the visible path to new connections.
      if (contentDetail && this.overlay.hoveredReroute === r.id) {
        for (const dir of [-1, 1]) {
          const sx = rx + dir * REROUTE_SOCKET_OFFSET;
          ctx.strokeStyle = dotColor;
          ctx.lineWidth = canvasPaintTokens.reroute.socketStroke;
          ctx.beginPath();
          ctx.moveTo(rx + dir * REROUTE_RADIUS, ry);
          ctx.lineTo(sx - dir * REROUTE_SOCKET_RADIUS, ry);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(sx, ry, REROUTE_SOCKET_RADIUS, 0, Math.PI * 2);
          ctx.fillStyle = t.colors.canvasBackground;
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }

    // Collapsed-net endpoint tags: a short lead from the pin plus a rounded
    // name tag. Same band as links (under nodes never matters: tags sit
    // outside node bounds by construction).
    for (const stub of scene.netStubs) {
      const moving = isDynamic(stub.id) || isDynamic(stub.nodeId);
      if (layer === "static" && moving) continue;
      if (dynamicPass && !moving) continue;
      const viewOffset = off(stub.id);
      const pinOffset = off(stub.nodeId);
      // Tags ride along with a dragged owning node (offset geometry follows
      // it on commit too); only retired absolute geometry stays put.
      const bodyOffset = this.overlay.netViewSelection?.has(stub.id)
        ? viewOffset
        : stub.authoredAbsolute === true
          ? ZERO_OFFSET
          : pinOffset;
      const sx = stub.x + bodyOffset.dx;
      const sy = stub.y + bodyOffset.dy;
      // Cull against the tag rect UNION the lead line (pin -> tag edge): near
      // a viewport border the lead is visible while the tag is not.
      const px = stub.pinX + pinOffset.dx;
      const py = stub.pinY + pinOffset.dy;
      const minX = Math.min(sx, px);
      const maxX = Math.max(sx + stub.width, px);
      const paint = canvasPaintTokens.net;
      const minY = Math.min(sy, py - paint.leadCullPadding);
      const maxY = Math.max(sy + stub.height, py + paint.leadCullPadding);
      if (
        maxX < view.x ||
        minX > view.x + view.w ||
        maxY < view.y ||
        minY > view.y + view.h
      ) {
        continue;
      }
      if (this.scopeHighlight && !this.scopeHighlight.nodes.has(stub.nodeId))
        ctx.globalAlpha = SCOPE_DIM;
      const color =
        stub.mismatch === true
          ? stub.mismatchKind === "warning"
            ? PROBLEM_WARNING_BADGE.color
            : t.colors.error
          : stub.typeName
            ? typeColor(t, stub.typeName)
            : t.colors.linkDefault;
      // Lead line pin -> tag edge.
      ctx.strokeStyle = color;
      ctx.lineWidth =
        stub.mismatch === true
          ? screenAwareStroke(
              paint.mismatchLeadStroke,
              scale,
              paint.mismatchMinScreenStroke,
            )
          : screenAwareStroke(
              paint.leadStroke,
              scale,
              paint.leadMinScreenStroke,
            );
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(
        stub.role === "source" ? sx : sx + stub.width,
        sy + stub.height / 2,
      );
      ctx.stroke();
      if (stub.id === this.renamingNetLabel) {
        ctx.globalAlpha = 1;
        continue;
      }
      // Tag body.
      ctx.fillStyle = t.colors.widgetBackground;
      ctx.strokeStyle = color;
      ctx.lineWidth =
        stub.mismatch === true
          ? screenAwareStroke(
              paint.mismatchStroke,
              scale,
              paint.mismatchMinScreenStroke,
            )
          : screenAwareStroke(paint.stroke, scale, paint.stroke);
      ctx.beginPath();
      ctx.roundRect(sx, sy, stub.width, stub.height, stub.height / 2);
      ctx.fill();
      ctx.stroke();
      if (this.overlay.netViewSelection?.has(stub.id)) {
        ctx.beginPath();
        ctx.roundRect(
          sx - paint.selectionOutset,
          sy - paint.selectionOutset,
          stub.width + paint.selectionOutset * 2,
          stub.height + paint.selectionOutset * 2,
          stub.height / 2 + paint.selectionOutset,
        );
        ctx.strokeStyle = t.colors.nodeSelectedBorder;
        ctx.lineWidth = paint.selectionStroke / this.viewport.scale;
        ctx.stroke();
      }
      ctx.font = `${t.fontSize}px ${t.fontFamily}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = t.colors.label;
      if (contentDetail) {
        ctx.fillText(
          stub.name,
          sx + stub.width / 2,
          sy + stub.height / 2 + paint.baselineOffset,
        );
      }
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.globalAlpha = 1;
    }

    // Wall sockets cover their internal wires, below the frame's child nodes.
    for (const sceneNode of frame === undefined ? [] : [frame]) {
      const moving = isDynamic(sceneNode.id);
      if (layer === "static" && moving) continue;
      if (dynamicPass && !moving) continue;
      const node = this.nodeForPaint(sceneNode);
      ctx.save();
      ctx.font = `${t.fontSize}px ${t.fontFamily}`;
      ctx.textBaseline = "middle";
      for (const pin of node.layout.pins) {
        const x =
          node.x + (pin.x ?? (pin.direction === "in" ? 0 : node.layout.width));
        const y = node.y + pin.y;
        const count =
          pin.direction === "in" && pin.portId === node.node.region?.countPort;
        const connected = this.connectedInputPins.has(
          `${node.id}\u0000${pin.portId}`,
        );
        const target =
          this.overlay.dropTargets?.has(
            dropTargetKey(node.id, pin.portId, pin.direction, false),
          ) ?? false;
        if (
          count &&
          !connected &&
          !target &&
          this.overlay.hoveredNode !== node.id
        )
          continue;
        ctx.save();
        if (pin.ghost) ctx.globalAlpha *= GHOST_ALPHA;
        // The wire through the wall runs under both of its pins.
        if (
          !pin.ghost &&
          pin.innerX !== undefined &&
          (pin.repeatChoice === undefined ||
            pin.repeatChoice.choices.length < 2)
        ) {
          ctx.beginPath();
          ctx.strokeStyle = pinColorOf(
            t,
            pin.wallType ?? pin.innerType ?? pin.type,
          );
          ctx.lineWidth = canvasPaintTokens.link.stroke;
          ctx.moveTo(x, y);
          ctx.lineTo(node.x + pin.innerX, y);
          ctx.stroke();
        }
        if (pin.ghost) {
          const shape = pinShapeOf(
            pin.type,
            pin.direction,
            Boolean(pin.acceptsList),
          );
          const sockets =
            pin.innerX === undefined ? [x] : [x, node.x + pin.innerX];
          ctx.strokeStyle = pinColorOf(t, pin.type);
          ctx.lineWidth = screenAwareStroke(
            canvasPaintTokens.pin.ghostStroke,
            scale,
            canvasPaintTokens.pin.ghostMinScreenStroke,
          );
          for (const socket of sockets) {
            pinOutlinePath(
              ctx,
              shape,
              socket,
              y,
              pinShapeRadius(shape, t.pinRadius),
            );
            ctx.stroke();
          }
        } else {
          paintTypedPin(
            ctx,
            t,
            pin.type,
            x,
            y,
            scale,
            pin.repeatControl !== undefined ? false : count ? !connected : true,
            pin.direction,
            t.pinRadius,
            Boolean(pin.acceptsList),
          );
          if (pin.innerX !== undefined) {
            const innerX = node.x + pin.innerX;
            paintTypedPin(
              ctx,
              t,
              pin.innerType ?? pin.type,
              innerX,
              y,
              scale,
              true,
              pin.direction === "in" ? "out" : "in",
            );
          }
        }
        if (pin.repeatControl !== undefined && contentDetail) {
          this.drawRepeatControlIcon(
            ctx,
            pin.repeatControl,
            node.x +
              (pin.repeatControl === "round"
                ? canvasPaintTokens.region.wallWidth / 2
                : node.layout.width - canvasPaintTokens.region.wallWidth / 2),
            y,
          );
        }
        if (!contentDetail || pin.label === undefined || count) {
          ctx.restore();
          continue;
        }
        ctx.fillStyle =
          this.rowProblemColor(
            node.id,
            pin.direction === "out" ? outputRowKey(pin.portId) : pin.portId,
          ) ?? t.colors.label;
        const left =
          pin.repeatControl === "round" ||
          (pin.repeatControl === undefined && pin.direction === "in");
        ctx.textAlign = left ? "left" : "right";
        const label = fitText(ctx, pin.label, t.nodeMinWidth);
        const labelX =
          node.x +
          (pin.innerX ??
            pin.x ??
            (pin.direction === "in" ? 0 : node.layout.width)) +
          (left ? t.padX : -t.padX);
        // Keep crossing wires from reading as strokes through wall names.
        ctx.save();
        ctx.strokeStyle = tintHex(
          t.colors.canvasBackground,
          t.colors.nodeBody,
          Math.min(1, (node.frame!.depth + 1) / 3),
        );
        ctx.lineWidth = canvasPaintTokens.region.wallLabelCasingStroke;
        ctx.lineJoin = "round";
        ctx.strokeText(label, labelX, y - t.fontSize);
        ctx.restore();
        ctx.fillText(label, labelX, y - t.fontSize);
        ctx.restore();
      }
      if (contentDetail) {
        for (const row of node.layout.rows) {
          if (row.kind === "widget") this.drawFieldRow(ctx, node, node, row);
        }
      }
      ctx.restore();
    }

    for (const sceneNode of scene.nodes) {
      if (sceneNode.frame !== undefined) {
        paintFrame(sceneNode.id);
        continue;
      }
      const moving = isDynamic(sceneNode.id);
      if (layer === "static" && moving) continue;
      if (dynamicPass && !moving) continue;
      // A retained base includes the moving node at its authored position.
      const node =
        layer === "static" && this.overlay.dragOffsets?.has(sceneNode.id)
          ? sceneNode
          : this.nodeForPaint(sceneNode);
      const badges = contentDetail ? this.badgedNodeBounds(node) : undefined;
      // External tabs can remain visible after the body leaves the viewport.
      if (
        (badges
          ? Math.max(
              node.x + node.layout.width + structurePad,
              badges.x + badges.width,
            )
          : node.x + node.layout.width + structurePad) < view.x ||
        (badges
          ? Math.min(node.x - structurePad, badges.x)
          : node.x - structurePad) >
          view.x + view.w ||
        (badges
          ? Math.max(
              node.y + node.layout.height + structurePad,
              badges.y + badges.height,
            )
          : node.y + node.layout.height + structurePad) < view.y ||
        (badges
          ? Math.min(node.y - structurePad, badges.y)
          : node.y - structurePad) >
          view.y + view.h
      ) {
        continue;
      }
      const size = this.nodePresentationForPaint(node.id).scale;
      if (size === 1) {
        const draw = (target: CanvasRenderingContext2D): void =>
          this.drawNode(target, node, detailLevel, view, 0, 0);
        // A partial paint can omit a picture; its program is not valid for a later dirty area.
        if (
          this.replayNodePaint &&
          !this.overlay.dragOffsets?.has(node.id) &&
          (this.partialTilePaint === undefined ||
            this.previews[node.id] === undefined)
        ) {
          this.nodePaintCache.paint(ctx, node.id, ctx.getTransform(), draw);
        } else draw(ctx);
        continue;
      }
      ctx.save();
      ctx.translate(
        node.x + node.layout.width / 2,
        node.y + node.layout.height / 2,
      );
      ctx.scale(size, size);
      ctx.translate(
        -node.x - node.layout.width / 2,
        -node.y - node.layout.height / 2,
      );
      this.drawNode(ctx, node, detailLevel, view, 0, 0);
      ctx.restore();
    }

    // Boundary pseudo-nodes: drawn after regular nodes (they sit at the
    // periphery and must never be buried under a dragged-over node).
    for (const bnode of scene.boundaryNodes) {
      const bId = boundarySceneId(bnode.side);
      const moving = isDynamic(bId);
      if (layer === "static" && moving) continue;
      if (dynamicPass && !moving) continue;
      const o = off(bId);
      if (
        bnode.x + o.dx + bnode.layout.width + structurePad < view.x ||
        bnode.x + o.dx - structurePad > view.x + view.w ||
        bnode.y + o.dy + bnode.layout.height + structurePad < view.y ||
        bnode.y + o.dy - structurePad > view.y + view.h
      ) {
        continue;
      }
      this.drawBoundaryNode(ctx, bnode, detailLevel, o.dx, o.dy);
      const face = boundaryBadgeNode(bnode);
      ctx.save();
      ctx.translate(o.dx, o.dy);
      this.drawBadgeTabs(ctx, face, this.getNodeBadgeLayout(face));
      ctx.restore();
    }
  }

  private drawTopGraphOverlays(
    ctx: CanvasRenderingContext2D,
    scale: number,
  ): void {
    const t = this.tokens;
    // One enclosure makes a heterogeneous selection read as a group before
    // the drag begins; individual halos still preserve exact membership.
    const union = this.selectionUnionOutlineRect();
    if (union) {
      ctx.beginPath();
      ctx.setLineDash(
        screenAwareDash(
          canvasPaintTokens.dash.selectionUnion.world,
          canvasPaintTokens.dash.selectionUnion.screen,
          scale,
        ),
      );
      ctx.strokeStyle = t.colors.nodeSelectedBorder;
      ctx.lineWidth =
        MULTI_SELECTION_OUTLINE_STROKE_WIDTH / this.viewport.scale;
      ctx.strokeRect(union.x, union.y, union.width, union.height);
      ctx.setLineDash([]);
    }

    if (this.overlay.ghostLink) {
      const g = this.overlay.ghostLink;
      ctx.save();
      this.drawLink(ctx, g.x1, g.y1, g.x2, g.y2, g.typeName);
      ctx.restore();
    }

    for (const { wire } of this.placementWires.values()) {
      if ("linkId" in wire) continue;
      ctx.save();
      this.drawLink(ctx, wire.x1, wire.y1, wire.x2, wire.y2, wire.typeName);
      ctx.restore();
    }

    this.drawLineList(ctx);

    if (this.overlay.ghostLinks) {
      ctx.save();
      for (const g of this.overlay.ghostLinks) {
        this.drawLink(ctx, g.x1, g.y1, g.x2, g.y2, g.typeName);
      }
      ctx.restore();
    }

    if (this.overlay.marquee) {
      const m = this.overlay.marquee;
      ctx.save();
      ctx.fillStyle = this.tokens.colors.selection;
      ctx.globalAlpha = canvasPaintTokens.overlay.marqueeOpacity;
      ctx.fillRect(m.x1, m.y1, m.x2 - m.x1, m.y2 - m.y1);
      ctx.globalAlpha = 1;
      ctx.setLineDash(
        screenAwareDash(
          canvasPaintTokens.dash.marquee.world,
          canvasPaintTokens.dash.marquee.screen,
          scale,
        ),
      );
      ctx.strokeStyle = this.tokens.colors.selection;
      ctx.lineWidth = screenAwareStroke(
        canvasPaintTokens.overlay.marqueeStroke,
        scale,
        canvasPaintTokens.overlay.marqueeStroke,
      );
      ctx.strokeRect(m.x1, m.y1, m.x2 - m.x1, m.y2 - m.y1);
      ctx.restore();
    }

    if (this.overlay.groupResizeGhost) {
      const g = this.overlay.groupResizeGhost;
      const group = this.scene.groups.find((sg) => sg.id === g.groupId);
      if (group) {
        ctx.save();
        ctx.setLineDash(
          screenAwareDash(
            canvasPaintTokens.dash.ghost.world,
            canvasPaintTokens.dash.ghost.screen,
            scale,
          ),
        );
        ctx.strokeStyle = this.tokens.colors.selection;
        ctx.lineWidth = screenAwareStroke(
          canvasPaintTokens.overlay.ghostStroke,
          scale,
          canvasPaintTokens.overlay.ghostStroke,
        );
        ctx.beginPath();
        ctx.roundRect(g.x, g.y, g.width, g.height, this.tokens.cornerRadius);
        ctx.stroke();
        ctx.restore();
      }
    }

    const placementGhosts = [...this.placementWires.values()].flatMap(
      ({ ghost }) => (ghost === undefined ? [] : [ghost]),
    );
    if (this.overlay.placementGhost)
      placementGhosts.push(this.overlay.placementGhost);
    for (const g of placementGhosts) {
      ctx.save();
      ctx.globalAlpha = canvasPaintTokens.overlay.placementOpacity;
      ctx.fillStyle = this.tokens.colors.nodeBody;
      ctx.strokeStyle = this.tokens.colors.selection;
      ctx.lineWidth = screenAwareStroke(
        canvasPaintTokens.overlay.ghostStroke,
        scale,
        canvasPaintTokens.overlay.ghostStroke,
      );
      ctx.beginPath();
      ctx.roundRect(g.x, g.y, g.width, g.height, this.tokens.cornerRadius);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = this.tokens.colors.nodeHeader;
      ctx.beginPath();
      ctx.roundRect(g.x, g.y, g.width, this.tokens.headerHeight, [
        this.tokens.cornerRadius,
        this.tokens.cornerRadius,
        0,
        0,
      ]);
      ctx.fill();
      ctx.fillStyle = this.tokens.colors.title;
      ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${this.tokens.titleFontSize}px ${this.tokens.fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        g.x + this.tokens.padX,
        g.y,
        g.width - this.tokens.padX * 2,
        this.tokens.headerHeight,
      );
      ctx.clip();
      paintCenteredText(
        ctx,
        g.title,
        g.x + this.tokens.padX,
        g.y + this.tokens.headerHeight / 2,
        this.tokens.titleFontSize,
      );
      ctx.restore();
      ctx.restore();
    }
  }

  private drawCanvasLayers(
    position: CanvasLayerContribution["position"],
    context: CanvasRenderingContext2D,
    viewport: Readonly<{ x: number; y: number; w: number; h: number }>,
    scale: number,
  ): void {
    const layers = this.canvasLayers.filter(
      (layer) =>
        layer.position === position &&
        (layer.id !== "core.canvas.grid" || this.gridVisible),
    );
    if (layers.length === 0) return;
    const input = Object.freeze({
      context,
      colors: this.tokens.colors,
      viewport: Object.freeze({
        x: viewport.x,
        y: viewport.y,
        width: viewport.w,
        height: viewport.h,
        scale,
      }),
      nodes: this.canvasLayerNodes,
    });
    for (const layer of layers) {
      context.save();
      try {
        layer.draw(input);
      } catch (error) {
        if (!this.failedCanvasLayers.has(layer.id)) {
          this.failedCanvasLayers.add(layer.id);
          this.canvasLayerError(layer.id, error);
        }
      } finally {
        context.restore();
      }
    }
  }

  private drawKeyboardFocus(
    ctx: CanvasRenderingContext2D,
    scale: number,
  ): void {
    const target = this.overlay.focusedTarget;
    if (target === undefined) return;
    const node =
      this.scene.nodes.find((node) => node.id === target.nodeId) ??
      this.scene.boundaryNodes.find(
        (node) => boundarySceneId(node.side) === target.nodeId,
      );
    if (node === undefined) return;
    const paint = canvasPaintTokens.keyboardFocus;
    const offset = this.overlay.dragOffsets?.get(target.nodeId) ?? ZERO_OFFSET;
    const x = node.x + offset.dx;
    const y = node.y + offset.dy;
    const outset = paint.outset / scale;
    const densityX = this.canvas.width / this.canvas.clientWidth;
    const densityY = this.canvas.height / this.canvas.clientHeight;
    const originX = Math.round(this.viewport.x * densityX);
    const originY = Math.round(this.viewport.y * densityY);
    // Align the stroke's edges, not its center, to backing pixels.
    const snapX = (value: number): number =>
      (Math.round(
        value * scale * densityX + originX - (paint.stroke * densityX) / 2,
      ) +
        (paint.stroke * densityX) / 2 -
        originX) /
      (scale * densityX);
    const snapY = (value: number): number =>
      (Math.round(
        value * scale * densityY + originY - (paint.stroke * densityY) / 2,
      ) +
        (paint.stroke * densityY) / 2 -
        originY) /
      (scale * densityY);
    ctx.save();
    ctx.strokeStyle = this.tokens.colors.keyboardFocus;
    ctx.lineWidth = paint.stroke / scale;
    ctx.beginPath();
    if (target.pin === undefined) {
      const left = snapX(x - outset);
      const top = snapY(y - outset);
      ctx.roundRect(
        left,
        top,
        snapX(x + node.layout.width + outset) - left,
        snapY(y + node.layout.height + outset) - top,
        this.tokens.cornerRadius + outset,
      );
    } else {
      const pin = node.layout.pins.find(
        (pin) =>
          pin.portId === target.pin!.portId &&
          pin.direction === target.pin!.direction &&
          (pin.widgetTap === true) === (target.pin!.widgetTap === true),
      );
      if (pin === undefined) {
        ctx.restore();
        return;
      }
      const point = edgePinPoint(
        this.tokens,
        pin.direction,
        pin.direction === "in" ? x : x + node.layout.width,
        y + pin.y,
      );
      const radius =
        detailRadius(this.tokens.pinRadius, scale, this.getDetailLevel()) +
        outset;
      ctx.ellipse(
        snapX(point.x),
        snapY(point.y),
        Math.round(radius * scale * densityX) / (scale * densityX),
        Math.round(radius * scale * densityY) / (scale * densityY),
        0,
        0,
        Math.PI * 2,
      );
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Remote participants: selection tints, then cursors on the very top.
   * Selection rings sit OUTSIDE the local halo (-3/+6) and the scope ring
   * (-5/+10) so all three read at once; cursors and labels divide by scale
   * so they keep a constant screen size at any zoom.
   */
  private drawPresence(ctx: CanvasRenderingContext2D, scale: number): void {
    if (this.presence.length === 0) return;
    const t = this.tokens;
    const paint = canvasPaintTokens.presence;
    const rerouteSelectors = new Map<string, PresenceActor[]>();
    for (const actor of this.presence) {
      for (const id of actor.rerouteSelection ?? []) {
        const selectors = rerouteSelectors.get(id) ?? [];
        selectors.push(actor);
        rerouteSelectors.set(id, selectors);
      }
    }
    const rerouteHaloRanks = new Map<string, ReadonlyMap<string, number>>();
    for (const [id, selectors] of rerouteSelectors) {
      selectors.sort((a, b) => a.id.localeCompare(b.id));
      rerouteHaloRanks.set(
        id,
        new Map(selectors.map((actor, rank) => [actor.id, rank])),
      );
    }
    for (const actor of this.presence) {
      if (actor.link !== undefined) {
        const origin = actor.link.origin;
        const start =
          origin.kind === "port"
            ? (() => {
                const node = this.scene.nodes.find(
                  (candidate) => candidate.id === origin.node,
                );
                const pin = node?.layout.pins.find(
                  (candidate) =>
                    candidate.portId === origin.port &&
                    candidate.direction === origin.side &&
                    candidate.widgetTap !== true,
                );
                return node !== undefined && pin !== undefined
                  ? {
                      x:
                        origin.side === "out"
                          ? node.x + node.layout.width
                          : node.x,
                      y: node.y + pin.y,
                    }
                  : undefined;
              })()
            : origin.kind === "widgetTap"
              ? (() => {
                  const node = this.scene.nodes.find(
                    (candidate) => candidate.id === origin.node,
                  );
                  const pin = node?.layout.pins.find(
                    (candidate) =>
                      candidate.widgetTap === true &&
                      candidate.address.port === origin.input,
                  );
                  return node !== undefined && pin !== undefined
                    ? { x: node.x + node.layout.width, y: node.y + pin.y }
                    : undefined;
                })()
              : (() => {
                  const reroute = this.scene.reroutes.find(
                    (candidate) => candidate.id === origin.reroute,
                  );
                  return reroute !== undefined
                    ? { x: reroute.x, y: reroute.y }
                    : undefined;
                })();
        if (start !== undefined) {
          ctx.save();
          ctx.strokeStyle = actor.color;
          ctx.lineWidth = paint.linkStroke;
          ctx.globalAlpha = paint.ghostOpacity;
          const inputOrigin =
            origin.kind !== "widgetTap" && origin.side === "in";
          this.drawLink(
            ctx,
            inputOrigin ? actor.link.cursor.x : start.x,
            inputOrigin ? actor.link.cursor.y : start.y,
            inputOrigin ? start.x : actor.link.cursor.x,
            inputOrigin ? start.y : actor.link.cursor.y,
            undefined,
            {
              color: actor.color,
              width: paint.linkStroke,
            },
          );
          ctx.restore();
        }
      }
      // Remote drag ghosts first (underneath rings): a dashed outline at the
      // dragged position while the REAL entity stays put - presence paints
      // where the peer is taking it, never scene layout itself.
      if (actor.drag !== undefined && actor.drag.size > 0) {
        ctx.save();
        ctx.strokeStyle = actor.color;
        ctx.lineWidth = paint.dragStroke;
        ctx.globalAlpha = paint.ghostOpacity;
        ctx.setLineDash([...canvasPaintTokens.dash.remote]);
        for (const node of this.scene.nodes) {
          const o = actor.drag.get(node.id);
          if (o === undefined || (o.dx === 0 && o.dy === 0)) continue;
          ctx.beginPath();
          ctx.roundRect(
            node.x + o.dx,
            node.y + o.dy,
            node.layout.width,
            node.layout.height,
            t.cornerRadius,
          );
          ctx.stroke();
        }
        for (const reroute of this.scene.reroutes) {
          const o = actor.drag.get(reroute.id);
          if (o === undefined || (o.dx === 0 && o.dy === 0)) continue;
          ctx.beginPath();
          ctx.arc(
            reroute.x + o.dx,
            reroute.y + o.dy,
            REROUTE_RADIUS,
            0,
            Math.PI * 2,
          );
          ctx.stroke();
        }
        ctx.restore();
      }
      // Hover: a thin faint outline, deliberately weaker than the selection
      // ring so glance-attention and held-selection never read the same.
      if (actor.hover !== undefined && !actor.selection.has(actor.hover)) {
        const node = this.scene.nodes.find((n) => n.id === actor.hover);
        if (node !== undefined) {
          const o =
            actor.drag?.get(node.id) ?? this.overlay.dragOffsets?.get(node.id);
          ctx.save();
          ctx.strokeStyle = actor.color;
          ctx.lineWidth = paint.hoverStroke;
          ctx.globalAlpha = paint.hoverOpacity;
          ctx.beginPath();
          ctx.roundRect(
            node.x + (o?.dx ?? 0) - paint.hoverOutset,
            node.y + (o?.dy ?? 0) - paint.hoverOutset,
            node.layout.width + paint.hoverOutset * 2,
            node.layout.height + paint.hoverOutset * 2,
            t.cornerRadius + paint.hoverOutset,
          );
          ctx.stroke();
          ctx.restore();
        }
      }
      if (
        actor.selection.size === 0 &&
        (actor.rerouteSelection?.size ?? 0) === 0
      )
        continue;
      ctx.save();
      ctx.strokeStyle = actor.color;
      ctx.lineWidth = paint.selectionStroke;
      ctx.globalAlpha = paint.selectionOpacity;
      for (const node of this.scene.nodes) {
        if (!actor.selection.has(node.id)) continue;
        // Ride the actor's OWN drag offsets when it is mid-drag (peers see
        // the ring travel with the ghost), else local drag offsets so the
        // ring tracks a node WE are dragging.
        const o =
          actor.drag?.get(node.id) ?? this.overlay.dragOffsets?.get(node.id);
        const nx = node.x + (o?.dx ?? 0);
        const ny = node.y + (o?.dy ?? 0);
        ctx.beginPath();
        ctx.roundRect(
          nx - paint.selectionOutset,
          ny - paint.selectionOutset,
          node.layout.width + paint.selectionOutset * 2,
          node.layout.height + paint.selectionOutset * 2,
          t.cornerRadius + paint.selectionOutset,
        );
        ctx.stroke();
      }
      for (const reroute of this.scene.reroutes) {
        if (!actor.rerouteSelection?.has(reroute.id)) continue;
        const o =
          actor.drag?.get(reroute.id) ??
          this.overlay.dragOffsets?.get(reroute.id);
        const rank = rerouteHaloRanks.get(reroute.id)?.get(actor.id) ?? 0;
        ctx.beginPath();
        ctx.arc(
          reroute.x + (o?.dx ?? 0),
          reroute.y + (o?.dy ?? 0),
          REROUTE_RADIUS + paint.rerouteOutset + rank * paint.rerouteRankGap,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
      }
      ctx.restore();
    }
    for (const actor of this.presence) {
      const c = actor.cursor;
      if (c === undefined) continue;
      const s = 1 / scale;
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.scale(s, s);
      // Pointer triangle with a dark seam so it reads on any node color.
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, paint.cursor.tailY);
      ctx.lineTo(paint.cursor.notchX, paint.cursor.notchY);
      ctx.lineTo(paint.cursor.tip, paint.cursor.tip);
      ctx.closePath();
      ctx.fillStyle = actor.color;
      ctx.strokeStyle = t.colors.canvasBackground;
      ctx.lineWidth = paint.cursor.stroke;
      ctx.fill();
      ctx.stroke();
      // Label pill anchored to the pointer tail.
      ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${t.fontSize}px ${t.fontFamily}`;
      const label = actor.label;
      const tw = ctx.measureText(label).width;
      const px = paint.label.x;
      const py = paint.label.y;
      const padX = paint.label.paddingX;
      const h = t.fontSize + paint.label.heightPadding;
      ctx.beginPath();
      ctx.roundRect(px, py, tw + padX * 2, h, h / 2);
      ctx.fillStyle = actor.color;
      ctx.fill();
      ctx.fillStyle = paint.label.color;
      ctx.textBaseline = "middle";
      ctx.fillText(label, px + padX, py + h / 2 + paint.label.baselineOffset);
      ctx.restore();
    }
  }

  /** Floating strip of selection actions above the selection bbox. */
  private drawToolbox(ctx: CanvasRenderingContext2D, tl: ToolboxLayout): void {
    const t = this.tokens;
    const scale = this.viewport.scale;
    ctx.save();
    const selected = this.overlay.selection;
    if (selected?.size)
      ctx.globalAlpha *= [...selected]
        .map((id) => this.nodePresentationForPaint(id).opacity)
        .reduce((a, b) => Math.max(a, b));
    ctx.beginPath();
    const top = tl.rows[0]?.panel;
    const bottom = tl.rows[1]?.panel;
    const paint = canvasPaintTokens.toolbox;
    const radius = paint.panelRadius / scale;
    const inner =
      top && bottom
        ? Math.min(paint.innerRadius / scale, (bottom.y - top.y) / 2)
        : 0;
    const joined =
      top && bottom && bottom.width - top.width >= 2 * (radius + inner);
    if (joined) {
      ctx.moveTo(top.x + radius, top.y);
      ctx.lineTo(top.x + top.width - radius, top.y);
      ctx.quadraticCurveTo(
        top.x + top.width,
        top.y,
        top.x + top.width,
        top.y + radius,
      );
      ctx.lineTo(top.x + top.width, bottom.y - inner);
      ctx.quadraticCurveTo(
        top.x + top.width,
        bottom.y,
        top.x + top.width + inner,
        bottom.y,
      );
      ctx.lineTo(bottom.x + bottom.width - radius, bottom.y);
      ctx.quadraticCurveTo(
        bottom.x + bottom.width,
        bottom.y,
        bottom.x + bottom.width,
        bottom.y + radius,
      );
      ctx.lineTo(bottom.x + bottom.width, bottom.y + bottom.height - radius);
      ctx.quadraticCurveTo(
        bottom.x + bottom.width,
        bottom.y + bottom.height,
        bottom.x + bottom.width - radius,
        bottom.y + bottom.height,
      );
      ctx.lineTo(bottom.x + radius, bottom.y + bottom.height);
      ctx.quadraticCurveTo(
        bottom.x,
        bottom.y + bottom.height,
        bottom.x,
        bottom.y + bottom.height - radius,
      );
      ctx.lineTo(bottom.x, bottom.y + radius);
      ctx.quadraticCurveTo(bottom.x, bottom.y, bottom.x + radius, bottom.y);
      ctx.lineTo(top.x - inner, bottom.y);
      ctx.quadraticCurveTo(top.x, bottom.y, top.x, bottom.y - inner);
      ctx.lineTo(top.x, top.y + radius);
      ctx.quadraticCurveTo(top.x, top.y, top.x + radius, top.y);
      ctx.closePath();
      for (const row of tl.rows.slice(2)) {
        ctx.roundRect(
          row.panel.x,
          row.panel.y,
          row.panel.width,
          row.panel.height,
          radius,
        );
      }
    } else {
      for (const row of tl.rows) {
        ctx.roundRect(
          row.panel.x,
          row.panel.y,
          row.panel.width,
          row.panel.height,
          radius,
        );
      }
    }
    ctx.fillStyle = t.colors.nodeHeader;
    ctx.fill();
    ctx.strokeStyle = t.colors.nodeBorder;
    ctx.lineWidth = paint.borderStroke / scale;
    ctx.stroke();
    // The context is camera-scaled, so font size must return to world units
    // just like the toolbox geometry to remain stable in screen pixels.
    ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${t.fontSize / scale}px ${t.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const row of tl.rows)
      for (const entry of row.entries) {
        if (entry.kind === "separator") {
          ctx.beginPath();
          ctx.moveTo(entry.x + entry.width / 2, entry.y);
          ctx.lineTo(entry.x + entry.width / 2, entry.y + entry.height);
          ctx.strokeStyle = t.colors.nodeBorder;
          ctx.lineWidth = entry.width;
          ctx.stroke();
          continue;
        }
        const r = entry;
        const active = r.button.active === true;
        ctx.save();
        if (r.button.disabled === true)
          ctx.globalAlpha *= paint.disabledOpacity;
        ctx.beginPath();
        ctx.roundRect(r.x, r.y, r.size, r.size, paint.buttonRadius / scale);
        ctx.fillStyle = active ? t.colors.selection : t.colors.widgetBackground;
        ctx.fill();
        const glyphColor =
          r.button.iconColor ??
          (active ? t.colors.canvasBackground : t.colors.label);
        if (r.button.icon) {
          const icon = (r.size * paint.iconSize) / paint.buttonSize;
          paintToolboxIcon(
            ctx,
            r.button.icon,
            r.x + (r.size - icon) / 2,
            r.y + (r.size - icon) / 2,
            icon,
            glyphColor,
          );
        } else if (r.button.glyph) {
          ctx.fillStyle = glyphColor;
          ctx.fillText(
            r.button.glyph,
            r.x + r.size / 2,
            r.y + r.size / 2 + paint.glyphBaselineOffset,
          );
        }
        ctx.restore();
      }
    ctx.restore();
  }

  /** Group rectangle: translucent fill, title band, border, and title. */
  private drawGroup(
    ctx: CanvasRenderingContext2D,
    group: SceneGroup,
    x: number,
    y: number,
    detailLevel: CanvasDetailLevel,
    receiving: boolean = this.overlay.receivingGroups?.has(group.id) === true,
  ): void {
    const t = this.tokens;
    const color = group.color ?? t.colors.groupDefault;
    ctx.save();
    // Body: barely-there tint so noodles/nodes stay legible on top.
    ctx.beginPath();
    ctx.roundRect(x, y, group.width, group.height, t.cornerRadius);
    ctx.globalAlpha = canvasPaintTokens.group.fillOpacity;
    ctx.fillStyle = color;
    ctx.fill();
    // Title band (the drag handle).
    ctx.beginPath();
    ctx.roundRect(x, y, group.width, GROUP_HEADER_HEIGHT, [
      t.cornerRadius,
      t.cornerRadius,
      0,
      0,
    ]);
    ctx.globalAlpha = canvasPaintTokens.group.headerOpacity;
    ctx.fill();
    // Border.
    ctx.globalAlpha = receiving ? 1 : canvasPaintTokens.group.borderOpacity;
    ctx.beginPath();
    ctx.roundRect(x, y, group.width, group.height, t.cornerRadius);
    ctx.strokeStyle = receiving ? t.colors.label : color;
    ctx.lineWidth = screenAwareStroke(
      canvasPaintTokens.group.stroke,
      this.viewport.scale,
      canvasPaintTokens.group.stroke,
    );
    ctx.stroke();
    // Title.
    if (detailLevel !== "overview") {
      ctx.globalAlpha = 1;
      ctx.fillStyle = t.colors.title;
      ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${t.titleFontSize}px ${t.fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      paintCenteredText(
        ctx,
        group.title,
        x + t.padX,
        y + GROUP_HEADER_HEIGHT / 2,
        t.titleFontSize,
        group.width - t.padX * 2,
      );
    }
    ctx.restore();
  }

  private drawLink(
    ctx: CanvasRenderingContext2D,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    typeName?: string,
    style?: {
      readonly color: string;
      readonly width: number;
      readonly minScreenWidth?: number;
    },
    progress?: number,
  ): void {
    const t = this.tokens;
    ctx.strokeStyle =
      style?.color ??
      (typeName
        ? presentedType(t, { kind: "concrete", name: typeName }).color
        : t.colors.linkDefault);
    ctx.lineWidth = screenAwareStroke(
      style?.width ?? canvasPaintTokens.link.stroke,
      this.viewport.scale,
      style?.minScreenWidth ?? canvasPaintTokens.link.minScreenStroke,
    );
    ctx.beginPath();
    this.appendLinkPath(ctx, x1, y1, x2, y2, progress);
    ctx.stroke();
  }

  private appendLinkPath(
    ctx: CanvasRenderingContext2D,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    progress?: number,
  ): void {
    ctx.moveTo(x1, y1);
    // Shared with hit testing and culling (hit.ts linkControlOffset).
    const dx = linkControlOffset(x1, x2);
    if (progress === undefined || progress === 1) {
      ctx.bezierCurveTo(x1 + dx, y1, x2 - dx, y2, x2, y2);
      return;
    }
    // De Casteljau's left subcurve grows along the real output-to-input route.
    const mix = (a: number, b: number) => a + (b - a) * progress;
    const ax = mix(x1, x1 + dx);
    const bx = mix(x1 + dx, x2 - dx);
    const cx = mix(x2 - dx, x2);
    const ay = y1;
    const by = mix(y1, y2);
    const cy = y2;
    const abx = mix(ax, bx);
    const aby = mix(ay, by);
    const bcx = mix(bx, cx);
    const bcy = mix(by, cy);
    ctx.bezierCurveTo(ax, ay, abx, aby, mix(abx, bcx), mix(aby, bcy));
  }

  /** Keep attached noodle endpoints on the live geometry of their painted pins. */
  private linkEndForPaint(
    end: SceneLinkEnd,
    direction: "in" | "out",
    fallbackX: number,
    fallbackY: number,
    frameId?: string,
  ): { readonly x: number; readonly y: number } {
    const offset =
      this.overlay.dragOffsets?.get(sceneEndId(end)) ?? ZERO_OFFSET;
    const fallback = { x: fallbackX + offset.dx, y: fallbackY + offset.dy };
    if (
      (end.kind !== "port" && end.kind !== "widgetTap") ||
      (end.node !== this.overlay.resizePreview?.nodeId &&
        end.node !== this.overlay.textBoxLines?.nodeId &&
        end.node !== this.overlay.pictureHeight?.nodeId &&
        !this.folds.has(end.node) &&
        !this.placements.has(end.node))
    ) {
      return fallback;
    }
    const sceneNode = this.scene.nodes.find(
      (candidate) => candidate.id === end.node,
    );
    const node =
      sceneNode === undefined ? undefined : this.nodeForPaint(sceneNode);
    // Inside a frame an input supplies the body, and an output receives it.
    const pinDirection =
      node?.frame !== undefined && node.id === frameId
        ? direction === "out"
          ? "in"
          : "out"
        : direction;
    const pin =
      end.kind === "widgetTap"
        ? node?.layout.pins.find(
            (candidate) =>
              candidate.widgetTap === true &&
              candidate.address.port === end.input,
          )
        : node?.layout.pins.find(
            (candidate) =>
              (candidate.direction === pinDirection ||
                (candidate.repeatControl !== undefined &&
                  candidate.direction === direction)) &&
              candidate.portId === end.port &&
              candidate.widgetTap !== true,
          );
    if (node === undefined || pin === undefined) return fallback;
    const scale = this.nodePresentationForPaint(node.id).scale;
    return {
      x:
        node.x +
        node.layout.width / 2 +
        (((node.id === frameId ? (pin.innerX ?? pin.x) : pin.x) ??
          (pin.direction === "out" ? node.layout.width : 0)) -
          node.layout.width / 2) *
          scale,
      y:
        node.y +
        node.layout.height / 2 +
        (pin.y - node.layout.height / 2) * scale,
    };
  }

  /** Live geometry shared by canvas paint and host overlays; scene and hit geometry stay committed. */
  nodeForPaint(node: SceneNode): SceneNode {
    const offset = this.overlay.dragOffsets?.get(node.id);
    if (offset !== undefined)
      node = { ...node, x: node.x + offset.dx, y: node.y + offset.dy };
    const preview = this.overlay.resizePreview;
    const frameBounds =
      node.frame !== undefined && preview?.nodeId === node.id
        ? preview
        : undefined;
    if (frameBounds !== undefined) {
      const dx = node.x - frameBounds.x;
      const dy = node.y - frameBounds.y;
      const pins = node.layout.pins.map((pin) => {
        const control =
          pin.repeatControl !== undefined ||
          (pin.direction === "in" &&
            pin.portId === node.node.region?.countPort);
        let y = control ? pin.y : pin.y + dy;
        if (!control) {
          // Shared inputs anchor to their uppermost visible binding, as in scene projection.
          let bindingY: number | undefined;
          for (const link of this.scene.links) {
            if (link.hidden || link.source?.frameId !== node.id) continue;
            const entering = pin.direction === "in";
            const edge = entering ? link.from : link.to;
            if (
              edge.kind !== "port" ||
              edge.node !== node.id ||
              edge.port !== pin.portId
            )
              continue;
            const end = entering ? link.to : link.from;
            const point = this.linkEndForPaint(
              end,
              entering ? "in" : "out",
              entering ? link.x2 : link.x1,
              entering ? link.y2 : link.y1,
              link.source.frameId,
            );
            const next = point.y - frameBounds.y;
            bindingY = entering ? Math.min(bindingY ?? Infinity, next) : next;
          }
          y = bindingY ?? y;
        }
        return {
          ...pin,
          y,
          ...(pin.x === undefined
            ? {}
            : {
                x:
                  node.regionKind === "repeat"
                    ? pin.repeatControl === "round"
                      ? canvasPaintTokens.region.wallWidth
                      : pin.repeatControl === "until"
                        ? frameBounds.width - canvasPaintTokens.region.wallWidth
                        : pin.direction === "in"
                          ? 0
                          : frameBounds.width
                    : pin.x + dx,
              }),
          ...(pin.innerX === undefined
            ? {}
            : {
                innerX:
                  pin.direction === "in"
                    ? canvasPaintTokens.region.wallWidth
                    : frameBounds.width - canvasPaintTokens.region.wallWidth,
              }),
        };
      });
      node = {
        ...node,
        x: frameBounds.x,
        y: frameBounds.y,
        layout: {
          ...node.layout,
          width: frameBounds.width,
          height: frameBounds.height,
          pins,
          rows: node.layout.rows.map((row) => {
            if (row.kind !== "widget" || row.repeatPin === undefined)
              return row;
            const index = pins.findIndex(
              (pin) =>
                pin.direction === row.repeatPin!.side &&
                pin.portId === row.repeatPin!.port,
            );
            return index < 0
              ? row
              : {
                  ...row,
                  y: row.y + pins[index]!.y - node.layout.pins[index]!.y,
                  inset:
                    row.inset +
                    (row.repeatPin.side === "out"
                      ? frameBounds.width - node.layout.width
                      : 0),
                };
          }),
        },
      };
    }
    const fold = this.foldPaint.get(node.id);
    if (fold !== undefined) node = { ...node, layout: fold.layout };
    const lines = this.overlay.textBoxLines;
    if (lines?.nodeId === node.id) {
      return {
        ...node,
        layout: projectTextBoxLines(
          node.layout,
          lines.valueKey,
          lines.lines,
          this.tokens,
        ),
      };
    }
    const picture = this.overlay.pictureHeight;
    if (picture?.nodeId === node.id)
      return {
        ...node,
        layout: projectPictureHeight(
          node.layout,
          picture.valueKey,
          picture.height,
        ),
      };
    if (preview?.nodeId !== node.id || node.frame !== undefined) return node;
    const layout = projectNodeLayoutHeight(
      node.layout,
      preview.height,
      this.tokens,
    );
    const resized = projectNodeLayoutWidth(layout, preview.width);
    return {
      ...node,
      x: preview.x,
      y: preview.y,
      layout: resized,
    };
  }

  /** Let the canvas clip the outline without adding a false edge through the node. */
  private drawSelectionOutline(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    outset: number,
    radius: number,
    strokeWidth: number,
  ): void {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.roundRect(
      x - outset,
      y - outset,
      width + outset * 2,
      height + outset * 2,
      radius + outset,
    );
    ctx.strokeStyle = this.tokens.colors.nodeSelectedBorder;
    ctx.lineWidth = strokeWidth;
    ctx.stroke();
    ctx.restore();
  }

  /** Core mode tabs follow the theme; other badges carry their own color. */
  private badgeColor(badge: NodeBadge): string {
    const t = this.tokens;
    return badge.id === BYPASSED_BADGE.id
      ? t.colors.bypassedBadge
      : badge.id === MUTED_BADGE.id || badge.id === LAST_RUN_BADGE.id
        ? t.colors.label
        : badge.color;
  }

  /** The title bar's minimize arrow: down on an open node, right on a minimized one. */
  private drawMinimizeArrow(
    ctx: CanvasRenderingContext2D,
    node: SceneNode,
  ): void {
    const rect = minimizeArrowRect(node);
    const hovered = this.overlay.hoveredMinimize === node.id;
    if (hovered) {
      ctx.fillStyle = this.tokens.colors.widgetRaised;
      ctx.beginPath();
      ctx.roundRect(
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        canvasPaintTokens.node.minimizeArrow.hoverRadius,
      );
      ctx.fill();
    }
    ctx.fillStyle = hovered
      ? this.tokens.colors.title
      : this.tokens.colors.label;
    const open = this.foldPaint.get(node.id)?.arrows.get("node");
    if (open === undefined) {
      paintDisclosureArrow(
        ctx,
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
        node.layout.minimized !== true,
      );
      return;
    }
    ctx.save();
    ctx.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
    ctx.rotate((open * Math.PI) / 2);
    paintDisclosureArrow(ctx, 0, 0, false);
    ctx.restore();
  }

  /**
   * A tab: a tint of its color as fill, a 1 px line and the icon and words in
   * that color; a neutral-ground tab is a neutral gray fill with no line, and
   * hovering lightens that fill. The title mark is the same look over the
   * title bar.
   */
  private drawBadgeTabs(
    ctx: CanvasRenderingContext2D,
    node: SceneNode,
    entries: readonly BadgePlacement[],
  ): void {
    const t = this.tokens;
    const paint = { ...canvasPaintTokens.badge.tab, ...t.badgeTab };
    const mark = canvasPaintTokens.badge.mark;
    const hovered = this.overlay.hoveredBadge;
    for (const entry of entries) {
      const { badge, x, y, width, height } = entry;
      const hover = hovered?.nodeId === node.id && hovered.badgeId === badge.id;
      const title = badge.placement === "title";
      const color = this.badgeColor(badge);
      // Muted arrives through the node decoration contract, which carries no neutralGround.
      const neutral =
        badge.neutralGround === true || badge.id === MUTED_BADGE.id;
      const frame = neutral ? t.colors.label : color;
      const ground = title ? t.colors.nodeHeader : t.colors.canvasBackground;
      const neutralWords = tintHex(t.colors.title, color, paint.textMix);
      const words = badge.pressed ? t.colors.pressedIcon : neutralWords;
      ctx.save();
      ctx.globalAlpha = 1;
      if (title && badge.bare === true) {
        ctx.fillStyle = color;
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${paint.fontSize}px ${t.fontFamily}`;
        const iconX = x + width - mark.padding - mark.iconSize;
        if (badge.count !== undefined)
          ctx.fillText(
            `x${badge.count}`,
            x + mark.padding,
            y + height / 2 + canvasPaintTokens.badge.baselineOffset,
          );
        if (badge.icon !== undefined)
          paintToolboxIcon(
            ctx,
            badge.icon,
            iconX,
            y + (height - mark.iconSize) / 2,
            mark.iconSize,
            color,
          );
        ctx.restore();
        continue;
      }
      ctx.beginPath();
      ctx.roundRect(
        x + paint.stroke / 2,
        y + paint.stroke / 2,
        width - paint.stroke,
        height - paint.stroke,
        canvasPaintTokens.badge.radius,
      );
      ctx.fillStyle = tintHex(
        ground,
        frame,
        hover ? paint.hoverFillMix : paint.fillMix,
      );
      ctx.fill();
      if (!neutral) {
        ctx.lineWidth = paint.stroke;
        ctx.strokeStyle = hover
          ? neutralWords
          : tintHex(ground, color, paint.lineMix);
        ctx.stroke();
      }
      ctx.clip();
      ctx.fillStyle = words;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${paint.fontSize}px ${t.fontFamily}`;
      const textY = y + height / 2 + canvasPaintTokens.badge.baselineOffset;
      if (title) {
        if (badge.icon !== undefined)
          paintToolboxIcon(
            ctx,
            badge.icon,
            x + mark.padding,
            y + (height - mark.iconSize) / 2,
            mark.iconSize,
            words,
          );
        if (badge.count !== undefined)
          ctx.fillText(
            String(badge.count),
            x + mark.padding + mark.iconSize + mark.gap,
            textY,
          );
      } else if (entry.overflow) {
        ctx.textAlign = "center";
        ctx.fillText(this.getBadgeText(entry), x + width / 2, textY);
      } else {
        let textX = x + paint.padding;
        if (badge.iterationArrows === true && !entry.compact) {
          ctx.save();
          if (badge.interactive === false || badge.iteration?.index === 0)
            ctx.globalAlpha = canvasPaintTokens.node.modeOpacity;
          ctx.translate(
            textX + paint.iconSize,
            y + (height - paint.iconSize) / 2,
          );
          ctx.scale(-1, 1);
          paintToolboxIcon(ctx, "chevron-right", 0, 0, paint.iconSize, words);
          ctx.restore();
          textX += paint.iconSize + paint.iconGap;
          ctx.save();
          if (
            badge.interactive === false ||
            (badge.iteration !== undefined &&
              badge.iteration.index >= badge.iteration.count - 1)
          )
            ctx.globalAlpha = canvasPaintTokens.node.modeOpacity;
          paintToolboxIcon(
            ctx,
            "chevron-right",
            x + width - paint.padding - paint.iconSize,
            y + (height - paint.iconSize) / 2,
            paint.iconSize,
            words,
          );
          ctx.restore();
        }
        if (badge.iterationArrows === "hidden" && !entry.compact)
          textX += paint.iconSize + paint.iconGap;
        if (badge.icon !== undefined) {
          paintToolboxIcon(
            ctx,
            badge.icon,
            textX,
            y + (height - paint.iconSize) / 2,
            paint.iconSize,
            words,
          );
          textX += paint.iconSize + paint.iconGap;
        }
        if (!entry.compact || badge.icon === undefined) {
          ctx.fillText(this.getBadgeText(entry), textX, textY);
        }
      }
      ctx.restore();
    }
  }

  /** The node whose title is being renamed, which draws no title suffix meanwhile. */
  private renamingNode: string | undefined;

  setRenamingNode(nodeId: string | undefined): void {
    if (this.renamingNode === nodeId) return;
    this.renamingNode = nodeId;
    this.requestRender();
  }

  private renamingNetLabel: string | undefined;

  setRenamingNetLabel(sceneId: string | undefined): void {
    if (this.renamingNetLabel === sceneId) return;
    this.renamingNetLabel = sceneId;
    this.invalidate();
  }

  /**
   * A title suffix one space after the title, in the row names' dim regular
   * type. It gives way before the title: cut with an ellipsis when `cut`,
   * dropped whole when it does not fit or fewer than three characters would
   * show.
   */
  private drawTitleSuffix(
    ctx: CanvasRenderingContext2D,
    suffix: string | undefined,
    left: number,
    right: number,
    y: number,
    cut: boolean,
  ): void {
    if (suffix === undefined) return;
    const t = this.tokens;
    ctx.save();
    ctx.font = `${t.titleFontSize}px ${t.fontFamily}`;
    const x = left + measureWidth(ctx, " ");
    const room = right - x;
    let text: string | undefined = suffix;
    if (measureWidth(ctx, suffix) > room) {
      const fitted = cut ? fitText(ctx, suffix, room) : "";
      text = fitted.length - "...".length >= 3 ? fitted : undefined;
    }
    if (text !== undefined) {
      ctx.fillStyle = t.colors.label;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      paintCenteredText(ctx, text, x, y, t.titleFontSize);
    }
    ctx.restore();
  }

  private dataPanelOf(
    sceneNode: SceneNode,
    l: NodeLayout,
    contentDetail: boolean,
  ): ReturnType<typeof dataPanelPlacement> | undefined {
    const rows =
      contentDetail && !l.minimized
        ? this.lensCapabilities.nodeBodyContent?.(sceneNode)
        : undefined;
    return rows == null ? undefined : dataPanelPlacement(l, rows);
  }

  /**
   * The words of a bare title mark, right-aligned before the marks in the
   * row names' small dim type, painted only when they fit after the whole
   * title. Returns the width drawn, 0 when they do not show.
   */
  private drawTitleMarkWords(
    ctx: CanvasRenderingContext2D,
    badges: readonly BadgePlacement[],
    titleWidth: number,
    right: number,
    y: number,
    room: number,
  ): number {
    const words = badges.find(
      (entry) => entry.badge.placement === "title" && entry.badge.bare === true,
    )?.badge.glyph;
    if (words === undefined || words === "") return 0;
    const t = this.tokens;
    const size = t.fontSize - canvasPaintTokens.type.smallReduction;
    ctx.save();
    ctx.font = `${size}px ${t.fontFamily}`;
    const width = measureWidth(ctx, words);
    const fits =
      titleWidth + canvasPaintTokens.dataPanel.valueGap + width <= room;
    if (fits) {
      ctx.fillStyle = t.colors.label;
      ctx.textBaseline = "middle";
      ctx.textAlign = "right";
      paintCenteredText(ctx, words, right, y, size);
    }
    ctx.restore();
    return fits ? width : 0;
  }

  private hasAnimatedCarryLines(): boolean {
    return (
      !this.reducedMotion &&
      this.scene.nodes.some(
        (node) =>
          node.frame !== undefined &&
          node.regionKind === "repeat" &&
          Object.values(node.node.region?.outputRoles ?? {}).some(
            (role) => role.kind === "state",
          ) &&
          this.carryLineActive(node),
      )
    );
  }

  private carryLineActive(node: SceneNode): boolean {
    return (
      this.overlay.selection?.has(node.id) === true ||
      this.overlay.hoveredNode === node.id ||
      this.nodeStates[node.id]?.state === "running"
    );
  }

  private drawCarryLines(
    ctx: CanvasRenderingContext2D,
    node: SceneNode,
    dx: number,
    dy: number,
  ): void {
    if (node.regionKind !== "repeat") return;
    const paint = canvasPaintTokens.region.returnLine;
    const roles = Object.entries(node.node.region?.outputRoles ?? {}).filter(
      ([, role]) => role.kind === "state",
    );
    ctx.save();
    ctx.translate(node.x + dx, node.y + dy);
    ctx.lineWidth = paint.stroke;
    ctx.lineCap = "round";
    roles.forEach(([outputId, role], index) => {
      if (role.kind !== "state") return;
      const input = node.layout.pins.find(
        (pin) => pin.direction === "in" && pin.portId === role.statePort,
      );
      const output = node.layout.pins.find(
        (pin) => pin.direction === "out" && pin.portId === outputId,
      );
      if (input?.innerX === undefined || output?.innerX === undefined) return;
      const inset = paint.inset + index * paint.trackGap;
      const sideInset =
        Math.min(
          paint.trackGap,
          (canvasPaintTokens.region.wallWidth - paint.inset) / roles.length,
        ) *
        (index + 1);
      const left = input.innerX - sideInset;
      const right = output.innerX + sideInset;
      const bottom =
        node.layout.height - canvasPaintTokens.region.footHeight - inset;
      const radius = Math.min(
        paint.radius,
        sideInset,
        (bottom - Math.max(input.y, output.y)) / 2,
      );
      if (radius <= 0) return;
      ctx.strokeStyle = presentedType(
        this.tokens,
        output.innerType ?? output.type,
      ).color;
      ctx.setLineDash([paint.dot, paint.gap]);
      ctx.lineDashOffset =
        this.reducedMotion || !this.carryLineActive(node)
          ? 0
          : -this.animationTimeMs * paint.speed;
      ctx.beginPath();
      ctx.moveTo(output.innerX, output.y);
      ctx.arcTo(right, output.y, right, bottom, radius);
      ctx.arcTo(right, bottom, left, bottom, radius);
      ctx.arcTo(left, bottom, left, input.y, radius);
      ctx.arcTo(left, input.y, input.innerX, input.y, radius);
      ctx.lineTo(input.innerX, input.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      for (const fraction of [0.3, 0.7]) {
        const x = right - (right - left) * fraction;
        ctx.beginPath();
        ctx.moveTo(x + paint.arrowSize, bottom - paint.arrowSize);
        ctx.lineTo(x, bottom);
        ctx.lineTo(x + paint.arrowSize, bottom + paint.arrowSize);
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  private drawNode(
    ctx: CanvasRenderingContext2D,
    sceneNode: SceneNode,
    detailLevel: CanvasDetailLevel,
    view: Readonly<{ y: number; h: number }>,
    dx = 0,
    dy = 0,
  ): void {
    const t = this.tokens;
    const l: NodeLayout = sceneNode.layout;
    const decoration = this.nodeDecorations[sceneNode.id];
    const nodeColor = decoration?.color ?? sceneNode.color;
    const title = this.paintedTitle(sceneNode);
    const preview = this.previews[sceneNode.id];
    // The declared suffix first, then an extension's; neither while the title is being renamed.
    const suffix =
      this.renamingNode === sceneNode.id
        ? undefined
        : [
            CanvasRenderer.previewTitleSuffix(sceneNode, preview, t),
            decoration?.titleSuffix,
          ]
            .filter((part) => part !== undefined && part !== "")
            .join(" ") || undefined;
    const progress = this.nodeStates[sceneNode.id];
    // Local alias with the drag offset applied; everything below reads node.x/y.
    const node =
      dx === 0 && dy === 0
        ? sceneNode
        : { ...sceneNode, x: sceneNode.x + dx, y: sceneNode.y + dy };
    const selected = this.overlay.selection?.has(node.id) ?? false;
    const unrecognized =
      node.unrecognized === true || node.missingSchema === true;
    const scale = this.viewport.scale;
    const contentDetail = detailLevel !== "overview";
    const selectionStrokeWidth = screenAwareStroke(
      SELECTION_OUTLINE_STROKE_WIDTH,
      scale,
      canvasPaintTokens.toolbox.selectionMinScreenStroke,
    );
    const pinRadius = detailRadius(t.pinRadius, scale, detailLevel);

    if (this.overlay.bodyDropNode === node.id) {
      const paint = canvasPaintTokens.node.drop;
      ctx.beginPath();
      ctx.roundRect(
        node.x - paint.outset,
        node.y - paint.outset,
        l.width + paint.outset * 2,
        l.height + paint.outset * 2,
        t.cornerRadius + paint.outset,
      );
      ctx.strokeStyle = t.colors.dropTarget;
      ctx.globalAlpha = paint.opacity;
      ctx.lineWidth = screenAwareStroke(paint.stroke, scale, paint.stroke);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Partial-queue preview uses the live-affordance accent, deliberately
    // distinct from both the white selection halo and muted-node dimming.
    if (this.scopeHighlight?.nodes.has(node.id)) {
      const paint = canvasPaintTokens.node.scope;
      ctx.beginPath();
      ctx.roundRect(
        node.x - paint.outset,
        node.y - paint.outset,
        l.width + paint.outset * 2,
        l.height + paint.outset * 2,
        t.cornerRadius + paint.outset,
      );
      ctx.strokeStyle = t.colors.selection;
      ctx.lineWidth = screenAwareStroke(
        paint.stroke,
        scale,
        paint.minScreenStroke,
      );
      ctx.stroke();
    }

    // Semantic mode, view concern here only: MUTE and BYPASS both dim the
    // node; BYPASS additionally gets a purple wash (ComfyUI's convention),
    // so the two modes remain distinguishable.
    // Out-of-scope nodes dim during a partial-execution preview.
    const mode = node.node.mode ?? "active";
    let alpha =
      mode === "muted" || mode === "bypassed"
        ? canvasPaintTokens.node.modeOpacity
        : 1;
    const presentationOpacity = this.nodePresentationForPaint(node.id).opacity;
    alpha *= presentationOpacity;
    const scopeDimmed =
      (this.scopeHighlight !== undefined &&
        !this.scopeHighlight.nodes.has(node.id)) ||
      this.inactiveNodes?.has(node.id) === true;
    if (scopeDimmed) alpha *= SCOPE_DIM;
    ctx.globalAlpha = alpha;

    // Body/header colors are pre-mixed into one opaque color so mode alpha is
    // applied exactly once. Unrecognized paint outranks identity color.
    const headerColor = selected
      ? t.colors.nodeSelectedHeader
      : t.colors.nodeHeader;
    const repeatFrame =
      node.frame !== undefined && node.regionKind === "repeat";
    ctx.beginPath();
    ctx.roundRect(node.x, node.y, l.width, l.height, t.cornerRadius);
    if (scopeDimmed) {
      // Dim against a solid canvas ground, not the wires behind the node.
      ctx.globalAlpha = presentationOpacity;
      ctx.fillStyle = t.colors.canvasBackground;
      ctx.fill();
      ctx.globalAlpha = alpha;
    }
    ctx.fillStyle =
      unrecognized || node.frame === undefined
        ? this.nodeBodyFill(sceneNode)
        : repeatFrame
          ? nodeColor === undefined
            ? headerColor
            : tintHex(
                headerColor,
                nodeColor,
                canvasPaintTokens.node.identityHeaderTint,
              )
          : tintHex(
              t.colors.canvasBackground,
              t.colors.nodeBody,
              Math.min(1, (node.frame.depth + 1) / 3),
            );
    ctx.fill();
    if (node.frame !== undefined) {
      const stripHeight = node.frame.stripHeight;
      ctx.save();
      ctx.clip();
      if (repeatFrame) {
        const wall = canvasPaintTokens.region.wallWidth;
        const top = node.y + l.headerHeight + stripHeight;
        ctx.beginPath();
        ctx.rect(
          node.x + wall,
          top,
          l.width - wall * 2,
          l.height -
            l.headerHeight -
            stripHeight -
            canvasPaintTokens.region.footHeight,
        );
        ctx.fillStyle = tintHex(
          t.colors.canvasBackground,
          t.colors.nodeBody,
          Math.min(1, (node.frame.depth + 1) / 3),
        );
        ctx.fill();
        ctx.strokeStyle = t.colors.nodeIdleOutline;
        ctx.lineWidth = canvasPaintTokens.region.stroke;
        ctx.stroke();
        ctx.clip();
      } else if (stripHeight > 0) {
        ctx.fillStyle = t.colors.nodeBody;
        ctx.fillRect(node.x, node.y + l.headerHeight, l.width, stripHeight);
      }
      ctx.translate(node.x, node.y + l.headerHeight + stripHeight);
      this.frameGrid.draw({
        context: ctx,
        colors: t.colors,
        nodes: [],
        viewport: {
          x: 0,
          y: 0,
          width: l.width,
          height: l.height - l.headerHeight - stripHeight,
          scale,
        },
      });
      ctx.restore();
    }
    // Header.
    ctx.beginPath();
    ctx.roundRect(node.x, node.y, l.width, l.headerHeight, [
      t.cornerRadius,
      t.cornerRadius,
      0,
      0,
    ]);
    ctx.fillStyle = unrecognized
      ? tintHex(
          headerColor,
          t.colors.error,
          canvasPaintTokens.node.errorHeaderTint,
        )
      : nodeColor === undefined
        ? headerColor
        : tintHex(
            headerColor,
            nodeColor,
            canvasPaintTokens.node.identityHeaderTint,
          );
    ctx.fill();
    if (!repeatFrame)
      paintHeaderRule(
        ctx,
        t,
        node.x,
        node.y,
        l.width,
        l.headerHeight,
        l.height,
      );
    // Bypass wash: over body+header, under text, so content stays legible.
    if (mode === "bypassed") {
      ctx.beginPath();
      ctx.roundRect(node.x, node.y, l.width, l.height, t.cornerRadius);
      ctx.fillStyle = t.colors.bypassWash;
      ctx.fill();
    }
    // State border. A node with a document Error keeps an emphasized red
    // outline, the one sign that still reads zoomed out or on a minimized
    // node; a Warning adds nothing to the outline. It is solid, since a
    // dashed red node reads as one whose type is not installed. Document
    // errors and runtime errors win over running because they stop execution.
    const hasDocumentError = (this.badges[node.id] ?? []).some(
      (badge) => badge.id === PROBLEM_ERROR_BADGE.id,
    );
    const runtimeError = progress?.state === "error";
    const running = progress?.state === "running";
    const outlineColor = unrecognized
      ? t.colors.error
      : runtimeError
        ? t.stateColors.error
        : hasDocumentError
          ? t.colors.error
          : running
            ? t.stateColors.running
            : progress?.state === "cached"
              ? t.colors.nodeOutline
              : progress
                ? t.stateColors[progress.state]
                : this.overlay.receivingFrame === node.id
                  ? t.colors.label
                  : selected
                    ? t.colors.nodeSelectedEdge
                    : t.colors.nodeIdleOutline;
    // Running and, in the frozen view, done and cached draw quieter than an
    // error: 2 px, the running colour at 90%, done at half strength, cached
    // dashed in the neutral outline.
    const errorOutline = unrecognized || runtimeError || hasDocumentError;
    const ran =
      !errorOutline &&
      (running || progress?.state === "done" || progress?.state === "cached");
    const strongOutline = errorOutline || ran;
    const outline = canvasPaintTokens.node.outline;
    const ranOutline = canvasPaintTokens.node.ranOutline;
    const outlineWidth = unrecognized
      ? outline.idle * outline.unrecognizedFactor
      : ran
        ? running
          ? canvasPaintTokens.running.outlineStroke
          : ranOutline.stroke
        : strongOutline
          ? outline.strong
          : selected || t.crispEdges
            ? outline.crisp
            : outline.idle;
    const outlineOpacity = !ran
      ? 1
      : running
        ? canvasPaintTokens.running.outlineOpacity
        : progress?.state === "done"
          ? ranOutline.opacity
          : 1;
    const outlineDash =
      unrecognized || runtimeError
        ? nodeStateDash("error", scale)
        : running
          ? undefined
          : nodeStateDash(progress?.state, scale);
    const outlineOwnsDash =
      unrecognized ||
      runtimeError ||
      hasDocumentError ||
      running ||
      progress !== undefined;
    const dash = outlineOwnsDash ? outlineDash : modeDash(mode, scale);
    if (running) this.drawRunningGlow(ctx, node.x, node.y, l.width, l.height);
    if (dash !== undefined) ctx.setLineDash(dash);
    const outlineStroke = screenAwareStroke(
      outlineWidth,
      scale,
      strongOutline || unrecognized ? outline.strongScreen : outline.screen,
    );
    // Crisp edges draw the outline inside the node's box, so a 1 px outline
    // covers whole pixels instead of straddling the box's edge.
    const outlineInset = selected || t.crispEdges ? outlineStroke / 2 : 0;
    ctx.beginPath();
    ctx.roundRect(
      node.x + outlineInset,
      node.y + outlineInset,
      l.width - outlineInset * 2,
      l.height - outlineInset * 2,
      Math.max(0, t.cornerRadius - outlineInset),
    );
    ctx.strokeStyle = outlineColor;
    ctx.lineWidth = outlineStroke;
    const restingAlpha = ctx.globalAlpha;
    ctx.globalAlpha = restingAlpha * outlineOpacity;
    ctx.stroke();
    ctx.globalAlpha = restingAlpha;
    if (dash !== undefined) ctx.setLineDash([]);
    if (node.frame !== undefined && selected && contentDetail) {
      const grip = canvasPaintTokens.frameResizeGrip;
      const right = node.x + l.width - grip.inset;
      const bottom = node.y + l.height - grip.inset;
      ctx.beginPath();
      for (const length of [grip.length, grip.shortLength]) {
        ctx.moveTo(right - length, bottom);
        ctx.lineTo(right, bottom - length);
      }
      ctx.strokeStyle = t.colors.nodeSelectedEdge;
      ctx.stroke();
    }
    if (running && !this.reducedMotion)
      this.drawRunningAccent(ctx, node.x, node.y, l.width, l.height);
    // A Repeat node is drawn with the ordinary border, closed or open; its
    // title bar's Repeat icon says it repeats.
    if (node.regionKind !== undefined && node.regionKind !== "repeat") {
      const paint = canvasPaintTokens.region;
      ctx.beginPath();
      ctx.roundRect(
        node.x + paint.inset,
        node.y + paint.inset,
        l.width - paint.inset * 2,
        l.height - paint.inset * 2,
        Math.max(0, t.cornerRadius - paint.inset),
      );
      ctx.strokeStyle = outlineColor;
      ctx.lineWidth = screenAwareStroke(paint.stroke, scale, paint.stroke);
      ctx.stroke();
    }

    this.drawMinimizeArrow(ctx, node);
    if (!contentDetail) {
      const headerX = node.x + (node.frame?.header?.x ?? 0);
      const headerWidth = node.frame?.header?.width ?? l.width;
      ctx.font = `${l.titleRenamed ? "italic " : ""}${canvasPaintTokens.type.semiboldWeight} ${t.titleFontSize}px ${t.fontFamily}`;
      ctx.fillStyle = t.colors.title;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      paintCenteredText(
        ctx,
        fitText(ctx, title, headerWidth - TITLE_START - t.padX),
        headerX + TITLE_START,
        node.y + l.headerHeight / 2,
        t.titleFontSize,
      );
      if (measureWidth(ctx, title) <= headerWidth - TITLE_START - t.padX) {
        this.drawTitleSuffix(
          ctx,
          suffix,
          headerX + TITLE_START + measureWidth(ctx, title),
          headerX + headerWidth - t.padX,
          node.y + l.headerHeight / 2,
          false,
        );
      }
    }

    // Detailed text and chips are omitted in the overview tier; structural
    // state, fitted titles, and typed connectivity remain visible.
    if (contentDetail) {
      // Title fitting respects the space left by header marks.
      ctx.fillStyle = t.colors.title;
      ctx.font = `${l.titleRenamed ? "italic " : ""}${canvasPaintTokens.type.semiboldWeight} ${t.titleFontSize}px ${t.fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      const badgeLayout = this.getNodeBadgeLayout(node);
      let titleX = node.x + (node.frame?.header?.x ?? 0) + TITLE_START;
      if (node.regionKind !== undefined && node.regionKind !== "repeat") {
        const paint = canvasPaintTokens.region;
        const glyphX = titleX + paint.glyphInset;
        const glyphY = node.y + l.headerHeight / 2;
        ctx.beginPath();
        ctx.arc(
          glyphX,
          glyphY,
          paint.glyphRadius,
          Math.PI * paint.glyphStartAngle,
          Math.PI * paint.glyphEndAngle,
        );
        ctx.strokeStyle = t.colors.title;
        ctx.lineWidth = paint.glyphStroke;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(glyphX + paint.arrow.startX, glyphY + paint.arrow.startY);
        ctx.lineTo(glyphX + paint.arrow.tipX, glyphY + paint.arrow.tipY);
        ctx.lineTo(glyphX + paint.arrow.endX, glyphY + paint.arrow.endY);
        ctx.fillStyle = t.colors.title;
        ctx.fill();
        ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${Math.max(paint.fontMinSize, t.titleFontSize - paint.fontReduction)}px ${t.fontFamily}`;
        paintCenteredText(
          ctx,
          node.regionKind,
          titleX + paint.labelInset,
          glyphY,
          Math.max(paint.fontMinSize, t.titleFontSize - paint.fontReduction),
        );
        ctx.font = `${l.titleRenamed ? "italic " : ""}${canvasPaintTokens.type.semiboldWeight} ${t.titleFontSize}px ${t.fontFamily}`;
      }
      const titleRect = this.getNodeTitleRect(node, badgeLayout);
      titleX = titleRect.x;
      const titleWidth = measureWidth(ctx, title);
      // The title gets its room first; a bare mark's words follow only when they fit after the whole title.
      const words = this.drawTitleMarkWords(
        ctx,
        badgeLayout,
        titleWidth,
        titleX + titleRect.width,
        node.y + l.headerHeight / 2,
        titleRect.width,
      );
      const titleRoom =
        titleRect.width -
        (words === 0 ? 0 : words + canvasPaintTokens.dataPanel.valueGap);
      if (t.titleOverflow === "ellipsis") {
        paintCenteredText(
          ctx,
          fitText(ctx, title, titleRoom),
          titleX,
          node.y + l.headerHeight / 2,
          t.titleFontSize,
        );
      } else {
        paintCenteredText(
          ctx,
          title,
          titleX,
          node.y + l.headerHeight / 2,
          t.titleFontSize,
          titleRoom,
        );
      }
      if (titleWidth <= titleRoom) {
        this.drawTitleSuffix(
          ctx,
          suffix,
          titleX + titleWidth,
          titleX + titleRoom,
          node.y + l.headerHeight / 2,
          true,
        );
      }

      this.drawBadgeTabs(ctx, node, badgeLayout);
    }

    // Progress bar just under the header while running. Injected values are
    // external data: a non-finite or negative value must not mint a NaN or
    // reverse-width fill.
    if (
      progress?.state === "running" &&
      progress.value !== undefined &&
      Number.isFinite(progress.value)
    ) {
      const paint = canvasPaintTokens.node.progress;
      const progressHeight =
        detailLevel === "overview"
          ? Math.min(
              l.headerHeight,
              screenAwareStroke(paint.height, scale, paint.minScreenHeight),
            )
          : paint.height;
      ctx.fillStyle = t.progressBar;
      ctx.fillRect(
        node.x,
        node.y + l.headerHeight - progressHeight,
        l.width * Math.min(1, Math.max(0, progress.value)),
        progressHeight,
      );
    }

    // The node's fade is set unscoped above; leaving it set would make the
    // next frame's background translucent.
    if (node.frame !== undefined) {
      ctx.globalAlpha = 1;
      return;
    }
    this.drawNodeContent(ctx, sceneNode, node, detailLevel, undefined, view);
    // Whole constructs have no data socket, but a drawn binding still
    // ends visibly at the node edge, like an ordinary promoted field.
    for (const row of l.rows) {
      const port =
        row.kind === "section" && row.box === "group"
          ? row.sectionId.slice("group:".length)
          : row.kind === "widget" && row.lead === true
            ? row.inputId
            : undefined;
      if (
        port === undefined ||
        !this.connectedInputPins.has(`${node.id}\u0000${port}`) ||
        this.wirelessBoundaryInputPins.has(`${node.id}\u0000${port}`) ||
        l.pins.some(
          (pin) =>
            pin.direction === "in" &&
            pin.widgetTap !== true &&
            pin.portId === port,
        )
      )
        continue;
      paintTypedPin(
        ctx,
        t,
        { kind: "wildcard" },
        node.x,
        node.y + row.y + row.height / 2,
        scale,
        false,
        "in",
        detailRadius(t.pinRadius, scale, detailLevel),
      );
    }
  }

  /** Node rows share their painter with the entered subgraph's Inputs panel. */
  private drawNodeContent(
    ctx: CanvasRenderingContext2D,
    sceneNode: SceneNode,
    node: SceneNode,
    detailLevel: CanvasDetailLevel,
    panel?: SceneBoundaryNode,
    view?: Readonly<{ y: number; h: number }>,
  ): void {
    const t = this.tokens;
    const l = node.layout;
    const fold = this.foldPaint.get(sceneNode.id);
    const scale = this.viewport.scale;
    const contentDetail = detailLevel !== "overview";
    const pinRadius = detailRadius(t.pinRadius, scale, detailLevel);
    const nodeColor =
      this.nodeDecorations[sceneNode.id]?.color ?? sceneNode.color;
    const progress = this.nodeStates[sceneNode.id];

    // Compact rows are content-tier detail; their pins paint independently.
    if (contentDetail) {
      if (fold !== undefined) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(
          node.x,
          node.y + l.headerHeight,
          l.width,
          Math.max(0, l.height - l.headerHeight),
        );
        ctx.clip();
      }
      ctx.font = `${t.fontSize}px ${t.fontFamily}`;
      ctx.textBaseline = "middle";
      const boxPaint = canvasPaintTokens.node.box;
      const closedHeight = t.rowHeight - t.rowGeometry.fieldInsetY * 2;
      const boxHovered = (id: string): boolean =>
        this.overlay.hoveredBox?.nodeId === sceneNode.id &&
        this.overlay.hoveredBox.boxId === id;
      // Enabled buttons share the DOM button's dim fill and stronger hover
      // and pressed steps. Disabled buttons keep their existing paint.
      // A declared button draws its own contents (an icon, or its work) on the face.
      const paintButton = (
        x: number,
        rowY: number,
        width: number,
        height: number,
        label: string,
        key: string,
        enabled: boolean,
        content?: (
          chrome: { x: number; y: number; width: number; height: number },
          color: string,
        ) => void,
      ): void => {
        const paint = canvasPaintTokens.widget.button;
        const chrome = widgetChromeRect(
          x,
          rowY,
          width,
          height,
          t.rowGeometry.fieldInsetY,
        );
        const at = (state: OverlayState["hoveredButton"]): boolean =>
          enabled && state?.nodeId === sceneNode.id && state.key === key;
        const pressed = at(this.overlay.pressedButton);
        const hovered = !pressed && at(this.overlay.hoveredButton);
        const rowAlpha = ctx.globalAlpha;
        if (!enabled) ctx.globalAlpha = rowAlpha * paint.disabledOpacity;
        const radius = chrome.radius;
        if (!enabled) {
          ctx.fillStyle = t.colors.buttonShade;
          ctx.beginPath();
          ctx.roundRect(
            chrome.x,
            chrome.y + paint.stroke,
            chrome.width,
            chrome.height,
            radius,
          );
          ctx.fill();
        }
        ctx.fillStyle = !enabled
          ? t.colors.buttonFace
          : pressed
            ? t.colors.buttonFillPressed
            : hovered
              ? t.colors.buttonFillHover
              : t.colors.buttonFill;
        ctx.beginPath();
        ctx.roundRect(chrome.x, chrome.y, chrome.width, chrome.height, radius);
        ctx.fill();
        if (!enabled) {
          const half = paint.stroke / 2;
          const left = chrome.x + half;
          const top = chrome.y + half;
          const right = chrome.x + chrome.width - half;
          const inner = Math.max(0, radius - half);
          ctx.strokeStyle = t.colors.boxOutline;
          ctx.lineWidth = paint.stroke;
          ctx.beginPath();
          ctx.roundRect(
            left,
            top,
            right - left,
            chrome.height - paint.stroke,
            inner,
          );
          ctx.stroke();
          // The top line and the upper half of both corners.
          ctx.strokeStyle = t.colors.buttonLitEdge;
          ctx.beginPath();
          ctx.moveTo(left, top + inner);
          ctx.arcTo(left, top, left + inner, top, inner);
          ctx.lineTo(right - inner, top);
          ctx.arcTo(right, top, right, top + inner, inner);
          ctx.stroke();
        }
        const color = t.colors.value;
        if (content !== undefined) content(chrome, color);
        else {
          ctx.fillStyle = color;
          ctx.textAlign = "center";
          ctx.fillText(
            label,
            chrome.x + chrome.width / 2,
            rowY + height / 2,
            chrome.width - paint.textPadding,
          );
          ctx.textAlign = "left";
        }
        ctx.globalAlpha = rowAlpha;
      };
      // Outlines first, outer boxes before the boxes inside them.
      for (const box of l.boxes ?? []) {
        const half = boxPaint.stroke / 2;
        const x = node.x + box.x + half;
        const y = node.y + box.y + half;
        const width = box.width - boxPaint.stroke;
        const height = box.height - boxPaint.stroke;
        const radius = boxPaint.radius;
        if (box.closed && boxHovered(box.id)) {
          ctx.fillStyle = t.colors.boxHover;
          ctx.beginPath();
          ctx.roundRect(x, y, width, height, radius);
          ctx.fill();
        }
        ctx.strokeStyle =
          box.depth === 1 ? t.colors.boxOutline : t.colors.boxInnerOutline;
        ctx.lineWidth = boxPaint.stroke;
        ctx.beginPath();
        if (box.kind === "option") {
          // Joined to the underside of the dropdown: no top line, square top corners.
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + height - radius);
          ctx.arcTo(x, y + height, x + radius, y + height, radius);
          ctx.lineTo(x + width - radius, y + height);
          ctx.arcTo(
            x + width,
            y + height,
            x + width,
            y + height - radius,
            radius,
          );
          ctx.lineTo(x + width, y);
        } else {
          ctx.roundRect(x, y, width, height, radius);
        }
        ctx.stroke();
      }
      const paintArrow = (
        cx: number,
        cy: number,
        open: boolean,
        color: string,
        sectionId?: string,
      ): void => {
        const arrow = boxPaint.arrow;
        ctx.fillStyle = color;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(
          ((sectionId === undefined
            ? open
              ? 1
              : 0
            : (this.foldPaint.get(node.id)?.arrows.get(sectionId) ??
              (open ? 1 : 0))) *
            Math.PI) /
            2,
        );
        ctx.beginPath();
        ctx.moveTo(-arrow.length / 2, -arrow.halfWidth);
        ctx.lineTo(arrow.length / 2, 0);
        ctx.lineTo(-arrow.length / 2, arrow.halfWidth);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };
      const linePaint = canvasPaintTokens.node.line;
      for (const line of l.lines ?? []) {
        if (line.folded || line.railInset === undefined) continue;
        const firstRow = l.rows[line.first]!;
        const lastRow = l.rows[line.last]!;
        const x = node.x + line.railInset;
        const top =
          node.y + firstRow.y + canvasPaintTokens.widget.verticalInset;
        const bottom =
          node.y +
          lastRow.y +
          lastRow.height -
          canvasPaintTokens.widget.verticalInset;
        const lit =
          this.overlay.hoveredLine?.nodeId === sceneNode.id &&
          this.overlay.hoveredLine.key === line.key;
        if (lit) {
          ctx.fillStyle = t.colors.boxHover;
          ctx.beginPath();
          ctx.roundRect(
            x,
            top,
            linePaint.railWidth,
            bottom - top,
            linePaint.railRadius,
          );
          ctx.fill();
        }
        const cx = x + linePaint.railWidth / 2;
        const chevron = linePaint.chevron;
        ctx.strokeStyle = lit ? t.colors.title : t.colors.label;
        ctx.lineWidth = chevron.stroke;
        ctx.beginPath();
        ctx.moveTo(cx - chevron.width / 2, top + chevron.top);
        ctx.lineTo(cx, top + chevron.top + chevron.height);
        ctx.lineTo(cx + chevron.width / 2, top + chevron.top);
        ctx.stroke();
        ctx.strokeStyle = lit ? t.colors.title : t.colors.nodeOutline;
        ctx.lineWidth = boxPaint.stroke;
        ctx.beginPath();
        ctx.moveTo(cx, top + linePaint.railLineTop);
        ctx.lineTo(cx, bottom - linePaint.railLineBottom);
        ctx.stroke();
      }
      /** A remove cross centered on `cy`, its right edge at `right`. */
      const paintCross = (right: number, cy: number): void => {
        const cross = boxPaint.cross;
        const cx = right - cross.size / 2;
        ctx.strokeStyle = t.colors.boxCount;
        ctx.lineWidth = cross.stroke;
        ctx.beginPath();
        ctx.moveTo(cx - cross.size / 2, cy - cross.size / 2);
        ctx.lineTo(cx + cross.size / 2, cy + cross.size / 2);
        ctx.moveTo(cx + cross.size / 2, cy - cross.size / 2);
        ctx.lineTo(cx - cross.size / 2, cy + cross.size / 2);
        ctx.stroke();
      };
      // A member's remove cross shows only while the pointer is over that member.
      const hoveredMember =
        this.overlay.hoveredMember?.nodeId === sceneNode.id
          ? this.overlay.hoveredMember
          : undefined;
      const crossShown = (
        remove: MemberRemoval | undefined,
      ): remove is MemberRemoval =>
        remove !== undefined &&
        hoveredMember?.construct === remove.construct &&
        hoveredMember.member === remove.member;
      /** The bar of the branch the pick names: against the group outline's inner side, before the grip, or else before the label or field. */
      const paintPickMark = (
        row: Extract<LayoutRow, { kind: "ports" | "widget" }>,
        rowY: number,
      ): void => {
        const mark = boxPaint.pickMark;
        const cx =
          node.x +
          (row.reorder !== undefined
            ? row.reorder.gripX -
              boxPaint.gripWidth / 2 -
              boxPaint.cross.fieldGap +
              mark.width / 2
            : row.kind === "ports"
              ? t.rowGeometry.portLabelInset +
                (row.nameInset ?? 0) -
                boxPaint.labelGap / 2
              : row.inset - boxPaint.fieldGap / 2);
        ctx.fillStyle = t.colors.pickedBranch;
        ctx.beginPath();
        const height = t.rowHeight - mark.inset;
        ctx.roundRect(
          cx - mark.width / 2,
          rowY + t.rowHeight / 2 - height / 2,
          mark.width,
          height,
          mark.radius,
        );
        ctx.fill();
      };
      /** Six dots in two columns: a member's grip, centered on (`cx`, `cy`). */
      const paintGrip = (grip: MemberGrip, cx: number, cy: number): void => {
        const paint = boxPaint.grip;
        const gripAlpha = ctx.globalAlpha;
        const hovered =
          this.overlay.hoveredGrip?.nodeId === sceneNode.id &&
          this.overlay.hoveredGrip.construct === grip.construct &&
          this.overlay.hoveredGrip.member === grip.member;
        if (grip.alone === true)
          ctx.globalAlpha =
            gripAlpha * canvasPaintTokens.widget.inactiveOpacity;
        ctx.fillStyle = hovered ? t.colors.title : t.colors.label;
        const dx = boxPaint.gripWidth / 2 - paint.dot;
        const dy = paint.height / 2 - paint.dot;
        ctx.beginPath();
        for (const x of [cx - dx, cx + dx]) {
          for (const y of [cy - dy, cy, cy + dy]) {
            ctx.moveTo(x + paint.dot, y);
            ctx.arc(x, y, paint.dot, 0, Math.PI * 2);
          }
        }
        ctx.fill();
        ctx.globalAlpha = gripAlpha;
      };
      // A member being dragged stays where it is, dimmed like an inactive row.
      const drag =
        this.overlay.memberDrag?.nodeId === sceneNode.id
          ? this.overlay.memberDrag
          : undefined;
      const dragged =
        drag === undefined
          ? undefined
          : memberSpans(l, drag.construct).find(
              (span) => span.member === drag.member,
            );
      const rowsAlpha = ctx.globalAlpha;
      // A skipped node's fields are quiet; its problem marks keep contrast.
      const skippedRows = progress?.state === "skipped";
      this.problemMarkAlpha = rowsAlpha;
      const cullFields =
        view !== undefined &&
        this.nodePresentationForPaint(sceneNode.id).scale === 1;
      const rowPad = structureCullPad(scale, t.pinRadius, detailLevel);
      for (const row of l.rows) {
        const rowY = node.y + row.y;
        // A field outside this tile cannot contribute pixels; its pins and
        // enclosing boxes still paint through their independent paths.
        if (
          cullFields &&
          view !== undefined &&
          row.kind === "widget" &&
          (rowY + row.height + rowPad < view.y ||
            rowY - rowPad > view.y + view.h)
        )
          continue;
        const clip = fold?.rowClip.get(row);
        if (clip !== undefined) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(node.x, node.y + clip.y, l.width, clip.height);
          ctx.clip();
        }
        // A member box's header starts where its outline does.
        const rowTop = row.kind === "member" ? row.top : row.y;
        ctx.globalAlpha =
          dragged !== undefined &&
          rowTop >= dragged.top &&
          rowTop < dragged.bottom
            ? rowsAlpha * canvasPaintTokens.widget.inactiveOpacity
            : rowsAlpha;
        if (skippedRows)
          ctx.globalAlpha *= canvasPaintTokens.node.skippedRowOpacity;
        ctx.globalAlpha *= fold?.rowOpacity.get(row) ?? 1;
        if (
          (row.kind === "widget" ||
            row.kind === "ports" ||
            row.kind === "button") &&
          row.crossInset !== undefined &&
          crossShown(row.remove)
        ) {
          paintCross(node.x + l.width - row.crossInset, rowY + t.rowHeight / 2);
        }
        if (
          (row.kind === "ports" && row.input?.picked) ||
          (row.kind === "widget" && row.picked)
        )
          paintPickMark(row, rowY);
        if (
          (row.kind === "widget" || row.kind === "ports") &&
          row.reorder !== undefined
        ) {
          paintGrip(
            row.reorder,
            node.x + row.reorder.gripX,
            rowY + t.rowHeight / 2,
          );
        }
        if (row.kind === "section") {
          // A box's header, closed row or tab: the whole row opens or closes it.
          const hovered = boxHovered(row.sectionId);
          const left = node.x + row.inset;
          const right = node.x + l.width - row.inset;
          const top = node.y + row.top;
          if (row.tab) {
            const tab = boxPaint.tab;
            const tabX = left + tab.inset;
            const tabY = top - tab.height / 2;
            ctx.fillStyle = t.colors.nodeBody;
            ctx.strokeStyle = hovered ? t.colors.label : t.colors.boxOutline;
            ctx.lineWidth = boxPaint.stroke;
            ctx.beginPath();
            ctx.roundRect(tabX, tabY, tab.width, tab.height, tab.radius);
            ctx.fill();
            ctx.stroke();
            paintArrow(
              tabX + tab.width / 2,
              tabY + tab.height / 2,
              true,
              t.colors.label,
            );
            if (clip !== undefined) ctx.restore();
            continue;
          }
          if (hovered && !row.collapsed) {
            const inner = boxPaint.radius - boxPaint.stroke;
            ctx.fillStyle = t.colors.boxHover;
            ctx.beginPath();
            ctx.roundRect(
              left + boxPaint.stroke,
              top + boxPaint.stroke,
              right - left - boxPaint.stroke * 2,
              closedHeight - boxPaint.headerShrink,
              [inner, inner, 0, 0],
            );
            ctx.fill();
          }
          const cy = top + closedHeight / 2;
          const textColor = hovered ? t.colors.title : t.colors.label;
          const arrowX = left + boxPaint.textInset + boxPaint.arrow.halfWidth;
          paintArrow(arrowX, cy, !row.collapsed, textColor, row.sectionId);
          // The count, and on a closed box the dot for a changed value.
          let textRight = right - boxPaint.textInset;
          // A wire held over a closed row names the field it would reach in
          // place of the count.
          const target =
            hovered && row.collapsed
              ? this.overlay.hoveredBox?.target
              : undefined;
          if (target !== undefined) {
            ctx.fillStyle = textColor;
            ctx.textAlign = "right";
            const text = fitText(ctx, target, (right - left) / 2);
            paintCenteredText(ctx, text, textRight, cy, t.fontSize);
            textRight -= ctx.measureText(text).width + boxPaint.dotGap;
          } else if (row.collapsed || row.box === "group") {
            ctx.font = `${boxPaint.countFontSize}px ${t.fontFamily}`;
            ctx.fillStyle = t.colors.boxCount;
            ctx.textAlign = "right";
            // A group that declares a maximum says how near it is: "3 of 16".
            const count =
              row.maxCount === undefined
                ? String(row.count)
                : translate("canvas.box.countOfMax", {
                    count: row.count,
                    max: row.maxCount,
                  });
            paintCenteredText(
              ctx,
              count,
              textRight,
              cy,
              boxPaint.countFontSize,
            );
            textRight -= ctx.measureText(count).width + boxPaint.dotGap;
            ctx.font = `${t.fontSize}px ${t.fontFamily}`;
          }
          if (row.collapsed && row.hiddenModified !== undefined) {
            ctx.fillStyle = t.colors.boxChanged;
            ctx.beginPath();
            ctx.arc(
              textRight - boxPaint.dotRadius,
              cy,
              boxPaint.dotRadius,
              0,
              Math.PI * 2,
            );
            ctx.fill();
            textRight -= boxPaint.dotRadius * 2 + boxPaint.dotGap;
          }
          const textX = arrowX + boxPaint.arrow.halfWidth + boxPaint.labelGap;
          if (row.subgraphMark !== undefined) {
            const rect = sectionSubgraphMarkRect(
              row,
              l.width,
              t,
              (text) => ctx.measureText(text).width,
            );
            paintToolboxIcon(
              ctx,
              "subgraph",
              node.x + rect.x,
              node.y + rect.y,
              rect.size,
              t.colors.subgraphMark,
            );
            textRight = Math.min(
              textRight,
              node.x + rect.x - canvasPaintTokens.widget.subgraphMark.gap,
            );
          }
          ctx.fillStyle = textColor;
          ctx.textAlign = "left";
          paintCenteredText(
            ctx,
            fitText(ctx, row.label, Math.max(0, textRight - textX)),
            textX,
            cy,
            t.fontSize,
          );
        } else if (row.kind === "member") {
          // A member's own box: its label and the remove cross.
          const rowAlpha = ctx.globalAlpha;
          if (row.ghost) ctx.globalAlpha = rowAlpha * GHOST_ALPHA;
          const left = node.x + row.inset;
          const right = node.x + l.width - row.inset;
          const cy = node.y + row.top + closedHeight / 2;
          // The grip stands as far from the outline as from the label, and
          // the cross as far from the outline as a one-row member's does.
          const textX =
            left +
            boxPaint.stroke +
            boxPaint.labelGap +
            boxPaint.gripWidth +
            boxPaint.labelGap;
          if (row.reorder !== undefined)
            paintGrip(row.reorder, node.x + row.reorder.gripX, cy);
          if (row.crossInset !== undefined && crossShown(row.remove))
            paintCross(node.x + l.width - row.crossInset, cy);
          ctx.fillStyle = t.colors.label;
          ctx.textAlign = "left";
          paintCenteredText(
            ctx,
            fitText(
              ctx,
              row.label,
              Math.max(0, right - boxPaint.cross.reserve - textX),
            ),
            textX,
            cy,
            t.fontSize,
          );
          ctx.globalAlpha = rowAlpha;
        } else if (row.kind === "growth") {
          // A group that grows by hand ends in an Add button, as wide as a member's box.
          paintButton(
            node.x + row.inset,
            rowY,
            l.width - row.inset * 2,
            row.height,
            `+ ${row.label}`,
            `growth:${row.construct}`,
            true,
          );
        } else if (row.kind === "editorSpace") {
          this.paintEditorSpace(ctx, node.x, rowY, row, l.width);
        } else if (row.kind === "note") {
          const width = row.width ?? l.width - row.inset * 2;
          const textX =
            node.x + row.inset + canvasPaintTokens.widget.labelInset;
          const room = width - canvasPaintTokens.widget.labelInset * 2;
          ctx.fillStyle = t.colors.label;
          ctx.textAlign = "left";
          const rows =
            row.lookup === undefined
              ? 1
              : noteLookupRows(row.lookup, row.unknown);
          const unit = row.height / rows;
          const showText = !(row.unknown && row.lookup?.tone === "warning");
          if (showText)
            ctx.fillText(
              fitText(
                ctx,
                row.text.replace(/[\r\n]+/g, " "),
                Math.max(0, room),
              ),
              textX,
              rowY + unit / 2,
            );
          if (row.lookup !== undefined) {
            const retry = noteLookupRetryRect(row, l.width);
            const statusRoom =
              room -
              (retry === undefined
                ? 0
                : retry.width + canvasPaintTokens.node.lookupNote.textGap);
            this.paintNoteLookup(
              ctx,
              row.lookup,
              textX,
              rowY + (showText ? unit : 0),
              unit,
              statusRoom,
            );
            if (retry !== undefined) {
              const inset = t.rowGeometry.fieldInsetY;
              paintButton(
                node.x + retry.x,
                node.y + retry.y - inset,
                retry.width,
                retry.height + inset * 2,
                "",
                `lookup:${row.noteId}`,
                true,
                (chrome, color) => {
                  const size = canvasPaintTokens.node.lookupNote.retryIconSize;
                  paintButtonIcon(
                    ctx,
                    "rotate-ccw",
                    chrome.x + (chrome.width - size) / 2,
                    chrome.y + (chrome.height - size) / 2,
                    size,
                    color,
                  );
                },
              );
            }
          }
        } else if (row.kind === "button") {
          {
            const paint = this.buttonPaint[sceneNode.id]?.[row.buttonId];
            paintButton(
              node.x + row.inset,
              rowY,
              row.width ?? l.width - row.inset * 2,
              row.height,
              row.label,
              `button:${row.buttonId}`,
              row.enabled !== false && paint?.kind !== "off",
              (chrome, color) =>
                this.drawButtonContent(
                  ctx,
                  chrome,
                  rowY + row.height / 2,
                  row,
                  paint,
                  color,
                ),
            );
          }
        } else if (row.kind === "fallback") {
          // Stored value on a schemaless node: read-only and dimmed, but
          // recognizable - the document's key and value survive the missing
          // schema even though no editor can be trusted to write them.
          const rowAlpha = ctx.globalAlpha;
          ctx.fillStyle = t.colors.widgetBackground;
          const paint = canvasPaintTokens.widget;
          const connected = this.connectedInputPins.has(
            `${sceneNode.id}\u0000${row.valueKey}`,
          );
          ctx.fillRect(
            node.x + t.padX,
            rowY + t.rowGeometry.fieldInsetY,
            l.width - t.padX * 2,
            row.height - t.rowGeometry.fieldInsetY * 2,
          );
          ctx.globalAlpha =
            rowAlpha *
            (connected ? paint.connectedOpacity : paint.fallback.opacity);
          const usable = Math.max(
            0,
            l.width - t.padX * 2 - paint.fallback.textInset * 2,
          );
          const valueWidth = rowValueWidth(
            ctx,
            row.label,
            row.text
              .split("\n")
              .reduce(
                (longest, line) =>
                  measureWidth(ctx, line) > measureWidth(ctx, longest)
                    ? line
                    : longest,
                "",
              ),
            usable - paint.labelValueGap,
          );
          const lines = row.text
            .split("\n")
            .map((line) => fitText(ctx, line, valueWidth));
          const labelWidth = Math.max(
            0,
            usable -
              Math.max(...lines.map((line) => measureWidth(ctx, line))) -
              paint.labelValueGap,
          );
          ctx.fillStyle = t.colors.label;
          ctx.textAlign = "left";
          ctx.fillText(
            fitText(ctx, row.label, labelWidth),
            node.x + t.padX + paint.fallback.textInset,
            rowY + row.height / 2,
          );
          ctx.fillStyle = t.colors.value;
          ctx.textAlign = "right";
          for (const [index, line] of lines.entries()) {
            const right = node.x + l.width - t.padX - paint.fallback.textInset;
            const center = rowY + t.rowHeight * (index + 0.5);
            ctx.fillText(line, right, center);
            if (connected) {
              paintStaleValueStrikethrough(
                ctx,
                line,
                right,
                center,
                "right",
                t.colors.value,
              );
            }
          }
          ctx.textAlign = "left";
          ctx.globalAlpha = rowAlpha;
          // A problem on this stored value outlines its row.
          this.paintRowProblem(ctx, sceneNode.id, row.valueKey, {
            x: node.x + t.padX,
            y: rowY + t.rowGeometry.fieldInsetY,
            width: l.width - t.padX * 2,
            height: row.height - t.rowGeometry.fieldInsetY * 2,
            radius: 0,
          });
        } else if (row.kind === "ports") {
          // Ghost (dynamic affordance) labels render dimmed: connect/edit
          // materializes them; until then they are an offer, not a member.
          const rowAlpha = ctx.globalAlpha;
          // An input drawn without a field, or an output, outlines its row;
          // when an input and an output share the line each outlines its half.
          const innerWidth = l.width - t.padX * 2;
          const halves = row.input !== undefined && row.output !== undefined;
          const outlineSide = (key: string, right: boolean): void => {
            const width = halves ? innerWidth / 2 : innerWidth;
            this.paintRowProblem(
              ctx,
              sceneNode.id,
              key,
              widgetChromeRect(
                node.x + t.padX + (right && halves ? width : 0),
                rowY,
                width,
                row.height,
                t.rowGeometry.fieldInsetY,
              ),
            );
          };
          // Boundary rows face inward; problem keys keep the containing node's direction.
          if (row.input !== undefined)
            outlineSide(
              panel?.side === "outputs"
                ? outputRowKey(row.input.portId)
                : row.input.portId,
              false,
            );
          if (row.output !== undefined)
            outlineSide(
              panel?.side === "inputs"
                ? row.output.portId
                : outputRowKey(row.output.portId),
              true,
            );
          if (row.input) {
            if (row.input.ghost) ctx.globalAlpha = rowAlpha * GHOST_ALPHA;
            if (row.input.inactive)
              ctx.globalAlpha =
                rowAlpha * canvasPaintTokens.widget.inactiveOpacity;
            ctx.fillStyle = t.colors.label;
            const mark =
              panel === undefined
                ? undefined
                : l.rows.find(
                    (candidate) =>
                      candidate.kind === "widget" &&
                      candidate.repeatPin?.port === row.input!.portId,
                  );
            const left =
              node.x + t.rowGeometry.portLabelInset + (row.nameInset ?? 0);
            const right =
              node.x +
              (halves ? l.width / 2 : l.width) -
              t.rowGeometry.portLabelInset;
            const labelWidth =
              mark?.kind === "widget"
                ? panel?.side === "inputs"
                  ? right - left
                  : mark.inset - t.rowGeometry.portLabelInset - t.padX
                : t.nodeMinWidth;
            const keptWidth =
              row.input.kept === undefined
                ? 0
                : measureWidth(ctx, INACTIVE_ROW_LABEL) +
                  canvasPaintTokens.widget.labelValueGap;
            paintPinLabel(
              ctx,
              t,
              keptWidth > 0
                ? fitText(
                    ctx,
                    row.input.label,
                    Math.max(0, right - left - keptWidth),
                  )
                : panel === undefined
                  ? row.input.label
                  : fitText(ctx, row.input.label, labelWidth),
              left,
              rowY + row.height / 2,
              "left",
            );
            if (row.input.kept !== undefined)
              paintPinLabel(
                ctx,
                t,
                INACTIVE_ROW_LABEL,
                right,
                rowY + row.height / 2,
                "right",
              );
            ctx.globalAlpha = rowAlpha;
          }
          if (row.output) {
            if (row.output.ghost) ctx.globalAlpha = rowAlpha * GHOST_ALPHA;
            if (row.output.inactive)
              ctx.globalAlpha =
                rowAlpha * canvasPaintTokens.widget.inactiveOpacity;
            ctx.fillStyle = t.colors.label;
            const mark =
              panel?.side !== "inputs"
                ? undefined
                : l.rows.find(
                    (candidate) =>
                      candidate.kind === "widget" &&
                      candidate.repeatPin?.port === row.output!.portId,
                  );
            const right =
              row.crossInset === undefined
                ? node.x +
                  l.width -
                  t.rowGeometry.portLabelInset -
                  (row.nameInset ?? 0)
                : node.x +
                  l.width -
                  row.crossInset -
                  boxPaint.cross.size -
                  boxPaint.cross.fieldGap;
            const labelWidth =
              mark?.kind === "widget"
                ? right - node.x - mark.inset - mark.width! - t.padX
                : t.nodeMinWidth;
            paintPinLabel(
              ctx,
              t,
              panel === undefined
                ? row.output.label
                : fitText(ctx, row.output.label, labelWidth),
              right,
              rowY + row.height / 2,
              "right",
            );
            ctx.globalAlpha = rowAlpha;
          }
        } else if (row.kind === "widget") {
          this.drawFieldRow(
            ctx,
            sceneNode,
            node,
            row,
            panel?.fields?.wired[row.valueKey],
          );
          const chain = shapeChainRect(l, row);
          if (chain !== undefined) {
            const color = row.shapeChain!.closed
              ? t.colors.widgetAffordanceActive
              : t.colors.label;
            const style = canvasPaintTokens.widget.shapeChain;
            const cx = node.x + chain.x + chain.size / 2;
            const cy = node.y + chain.y + chain.size / 2;
            const top = cy - chain.height / 2;
            const bottom = cy + chain.height / 2;
            ctx.strokeStyle = color;
            ctx.lineWidth = style.stroke;
            ctx.beginPath();
            if (chain.height > 0) {
              ctx.moveTo(cx - style.bracketWidth, top);
              ctx.arcTo(cx, top, cx, cy - style.gap / 2, style.cornerRadius);
              ctx.lineTo(cx, cy - style.gap / 2);
              ctx.moveTo(cx, cy + style.gap / 2);
              ctx.arcTo(
                cx,
                bottom,
                cx - style.bracketWidth,
                bottom,
                style.cornerRadius,
              );
              ctx.lineTo(cx - style.bracketWidth, bottom);
              ctx.stroke();
            }
            paintToolboxIcon(
              ctx,
              row.shapeChain!.closed ? "link" : "unlink",
              node.x + chain.x,
              node.y + chain.y,
              chain.size,
              color,
            );
          }
        }
        if (clip !== undefined) ctx.restore();
      }
      ctx.globalAlpha = rowsAlpha;
      if (drag?.line !== undefined) {
        // Where releasing the dragged member puts it.
        ctx.fillStyle = t.colors.selection;
        ctx.fillRect(
          node.x + drag.line.x,
          node.y + drag.line.y - boxPaint.dropLine / 2,
          drag.line.width,
          boxPaint.dropLine,
        );
      }
      if (fold !== undefined) ctx.restore();
    }

    if (panel !== undefined) return;

    const preview =
      this.previews[node.id] ??
      (node.audioPreview === true ? { kind: "audio" as const } : undefined);
    let previewType =
      preview?.typeId === undefined
        ? sceneNode.previewType
        : typeExprFromTypeId(preview.typeId);
    while (
      previewType?.kind === "list" ||
      previewType?.kind === "asset" ||
      previewType?.kind === "stream"
    )
      previewType = previewType.element;
    const previewKind =
      previewType === undefined || canonicalTypeIdOf(previewType) === undefined
        ? undefined
        : presentedType(t, previewType);
    const outputText = this.outputTexts[node.id];
    const captionHovered = this.overlay.hoveredPreviewCaption === sceneNode.id;
    const smallFont = `${Math.max(canvasPaintTokens.type.smallMinSize, t.fontSize - canvasPaintTokens.type.smallReduction)}px ${t.fontFamily}`;
    const regionRadius = Math.max(
      canvasPaintTokens.preview.minRadius,
      t.cornerRadius - canvasPaintTokens.preview.radiusInset,
    );
    const emptyMediaLabel = this.scenePending ? "loading..." : "no picture yet";
    if (preview !== undefined && l.preview !== undefined) {
      const rect = {
        x: node.x + l.preview.x,
        y: node.y + l.preview.y,
        width: l.preview.width,
        height: l.preview.height,
      };
      const panel =
        l.preview.compact === true
          ? undefined
          : splitPreviewRect(
              rect,
              t.previewCaptionHeight,
              preview.savedCaptionHeight,
            );
      const folded = l.preview.folded === true;
      const rowText = CanvasRenderer.valueRowText(preview, l, this.canvas, t);
      const statusLabel =
        (this.scenePending && preview.statusMessage === "nothing yet"
          ? "loading..."
          : preview.statusMessage) ??
        (preview.status === undefined
          ? node.audioPreview === true
            ? "no sound yet"
            : emptyMediaLabel
          : preview.status === "failed"
            ? "failed"
            : preview.status === "unavailable"
              ? "unavailable"
              : "loading...");
      if (panel !== undefined) {
        const mediaRect = panel.media;
        ctx.fillStyle = t.colors.widgetBackground;
        ctx.strokeStyle = t.colors.nodeBorder;
        ctx.lineWidth = canvasPaintTokens.preview.stroke;
        ctx.beginPath();
        ctx.roundRect(
          mediaRect.x,
          mediaRect.y,
          mediaRect.width,
          mediaRect.height,
          regionRadius,
        );
        ctx.fill();
        ctx.stroke();
        const farMedia =
          l.minimized !== true &&
          (preview.kind === "video" || preview.kind === "audio") &&
          detailLevel === "overview";
        if (farMedia) {
          ctx.fillStyle = t.colors.nodeBody;
          const label = `${preview.kind ?? "media"}${(preview.count ?? 0) > 1 ? ` ${(preview.index ?? 0) + 1}/${preview.count}` : ""}`;
          ctx.font = smallFont;
          const width = Math.max(
            canvasPaintTokens.preview.mediaBadgeMinWidth,
            ctx.measureText(label).width +
              canvasPaintTokens.preview.mediaBadgePadding,
          );
          const height = canvasPaintTokens.preview.mediaBadgeHeight;
          ctx.fillRect(
            mediaRect.x + (mediaRect.width - width) / 2,
            mediaRect.y + (mediaRect.height - height) / 2,
            width,
            height,
          );
          ctx.fillStyle = t.colors.label;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(
            label,
            mediaRect.x + mediaRect.width / 2,
            mediaRect.y + mediaRect.height / 2,
          );
        } else if (
          preview.image !== undefined &&
          (preview.kind !== "video" ||
            this.videoPreviewPlayers[node.id] !== true ||
            l.minimized === true)
        ) {
          // A poster underneath a mounted player leaks at fractional overlay edges.
          // Live animation cycles on the running-node frame loop; reduced
          // motion (which also stops that loop) keeps the newest still. A
          // model3d preview keeps its src for the orbit overlay but paints
          // its poster in-canvas like an image.
          const animated =
            preview.animation !== undefined && !this.reducedMotion
              ? animationFrameAt(preview.animation, this.animationTimeMs)
              : undefined;
          ctx.save();
          if (preview.dimmed === true)
            ctx.globalAlpha *= canvasPaintTokens.widget.inactiveOpacity;
          this.paintPreviewPicture(
            ctx,
            animated ?? preview.image,
            containRect(mediaRect, preview),
            node.frame === undefined && fold === undefined
              ? sceneNode
              : undefined,
          );
          ctx.restore();
        } else if (
          preview.status !== undefined &&
          preview.status !== "loading" &&
          contentDetail
        ) {
          // Loading uses the shared DOM indicator; failures stay readable without a player.
          ctx.fillStyle = t.colors.label;
          ctx.font = `${t.fontSize}px ${t.fontFamily}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const alpha = ctx.globalAlpha;
          ctx.globalAlpha =
            alpha * canvasPaintTokens.preview.placeholderOpacity;
          const width = Math.max(
            0,
            mediaRect.width - canvasPaintTokens.preview.labelPadding,
          );
          const lines =
            preview.statusCaption === undefined
              ? [fitText(ctx, statusLabel, width)]
              : wrapText(ctx, statusLabel, width);
          lines.forEach((line, index) =>
            ctx.fillText(
              line,
              mediaRect.x + mediaRect.width / 2,
              mediaRect.y +
                mediaRect.height / 2 +
                (index - (lines.length - 1) / 2) * t.rowHeight,
            ),
          );
          ctx.globalAlpha = alpha;
        }
        // A ready video or audio player is DOM the host mounts over the media area.
      }
      if (contentDetail) {
        const detailParts =
          (panel !== undefined || folded) && preview.statusCaption === undefined
            ? panel !== undefined &&
              this.previewHeadingControls[node.id] !== undefined
              ? []
              : previewCaptionParts(preview)
            : undefined;
        // Without a picture, App inputs' tick box sits at the caption's end, so the caption's words stop before it.
        const affordance =
          l.minimized || panel !== undefined
            ? undefined
            : this.lensCapabilities.previewSurfaceAffordance?.(sceneNode);
        const captionBox =
          affordance !== undefined && affordance.disabled !== true;
        const lens = canvasPaintTokens.lensAffordance;
        // Folding shrinks the surrounding area, not the heading's own row.
        const caption =
          panel?.caption ??
          (folded
            ? { ...rect, height: Math.min(rect.height, t.previewCaptionHeight) }
            : rect);
        this.paintPreviewCaption(
          ctx,
          captionBox
            ? {
                ...caption,
                width: caption.width - lens.previewSize - lens.previewInset,
              }
            : caption,
          {
            arrow: panel !== undefined ? "open" : folded ? "folded" : undefined,
            label:
              panel !== undefined &&
              this.previewHeadingControls[node.id] === false
                ? ""
                : "Preview",
            detail:
              preview.statusCaption !== undefined
                ? preview.statusCaption
                : panel !== undefined &&
                    this.previewHeadingControls[node.id] !== undefined
                  ? ""
                  : panel !== undefined || folded
                    ? detailParts!.join(" ") || statusLabel
                    : (rowText ?? statusLabel),
            detailColor:
              panel === undefined &&
              !folded &&
              preview.statusCaption === undefined &&
              ((rowText === undefined && preview.status === undefined) ||
                (preview.kind === "video" &&
                  preview.status === "unavailable" &&
                  preview.image === undefined &&
                  preview.statusMessage !== undefined))
                ? t.colors.label
                : preview.state === "estimate" &&
                    (panel !== undefined || folded)
                  ? t.colors.companionEstimate
                  : (previewKind?.color ?? t.colors.valueMark),
            detailParts: detailParts?.length ? detailParts : undefined,
            detailFont: smallFont,
            ...(folded && preview.image !== undefined
              ? { thumbnail: preview.image, thumbnailSize: preview }
              : {}),
            hovered: captionHovered && (panel !== undefined || folded),
            pixelOwner:
              node.frame === undefined && fold === undefined
                ? sceneNode
                : undefined,
          },
        );
      }
    } else if (
      outputText !== undefined &&
      l.preview?.compact === true &&
      contentDetail
    ) {
      this.paintPreviewCaption(
        ctx,
        {
          x: node.x + l.preview.x,
          y: node.y + l.preview.y,
          width: l.preview.width,
          height: l.preview.height,
        },
        {
          label: "Preview",
          detail:
            outputText.unknown === true || outputText.text === ""
              ? "nothing yet"
              : outputText.text,
          detailColor:
            outputText.stale === true
              ? t.colors.companionUnproven
              : t.colors.companionValue,
          detailFont: `${t.fontSize}px ${t.fontFamily}`,
          hovered: false,
        },
      );
    } else if (outputText !== undefined && l.textOutput !== undefined) {
      const rect = {
        x: node.x + l.textOutput.x,
        y: node.y + l.textOutput.y,
        width: l.textOutput.width,
        height: l.textOutput.height,
      };
      const { caption, media: body } = splitPreviewRect(
        rect,
        t.previewCaptionHeight,
      );
      const padding = canvasPaintTokens.preview.outputPadding;
      const maxWidth = Math.max(0, body.width - padding * 2);
      const folded = l.textOutput.folded === true;
      const lineHeight = t.rowHeight - padding;
      const visibleLines = Math.max(
        1,
        Math.floor((body.height - padding * 2) / lineHeight),
      );
      ctx.save();
      ctx.font = `italic ${t.fontSize}px ${t.fontFamily}`;
      const sourceLines = outputText.text.replace(/\r\n?/g, "\n").split("\n");
      const wrappedLines: string[][] = [];
      let remainingRows = folded ? 1 : visibleLines + 1;
      if (contentDetail) {
        for (const line of sourceLines) {
          if (folded && line.trim().length === 0) continue;
          let wrapped = wrapText(ctx, line, maxWidth, remainingRows);
          while (
            folded &&
            wrapped.length === remainingRows &&
            !wrapped.some((row) => row.trim().length > 0)
          ) {
            remainingRows *= 2;
            wrapped = wrapText(ctx, line, maxWidth, remainingRows);
          }
          wrappedLines.push(wrapped);
          remainingRows -= wrapped.length;
          if (folded || remainingRows <= 0) break;
        }
      }
      const lines = wrappedLines.flat();
      ctx.restore();
      const color =
        outputText.stale === true
          ? t.colors.companionUnproven
          : outputText.error === true
            ? t.colors.error
            : t.colors.companionValue;
      if (!folded) {
        ctx.save();
        ctx.fillStyle = t.colors.widgetBackground;
        ctx.strokeStyle = t.colors.nodeBorder;
        ctx.lineWidth = canvasPaintTokens.preview.stroke;
        ctx.beginPath();
        ctx.roundRect(body.x, body.y, body.width, body.height, regionRadius);
        ctx.fill();
        ctx.stroke();
        ctx.clip();
        if (contentDetail) {
          // Lines keep one rhythm, so a taller region only shows more of them.
          ctx.font = `italic ${t.fontSize}px ${t.fontFamily}`;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          const overflow = lines.length > visibleLines;
          const shown =
            overflow && visibleLines > 1
              ? lines.slice(0, visibleLines - 1)
              : lines.slice(0, visibleLines);
          ctx.fillStyle = color;
          let textY = body.y + padding + lineHeight / 2;
          for (const line of shown) {
            ctx.fillText(line, body.x + padding, textY);
            if (outputText.stale === true && line.length > 0) {
              ctx.save();
              ctx.strokeStyle = color;
              ctx.lineWidth = canvasPaintTokens.preview.staleStroke;
              ctx.setLineDash([...canvasPaintTokens.dash.companionUnderline]);
              ctx.beginPath();
              ctx.moveTo(
                body.x + padding,
                textY +
                  t.fontSize / 2 +
                  canvasPaintTokens.preview.staleUnderlineOffset,
              );
              ctx.lineTo(
                body.x + padding + measureWidth(ctx, line),
                textY +
                  t.fontSize / 2 +
                  canvasPaintTokens.preview.staleUnderlineOffset,
              );
              ctx.stroke();
              ctx.restore();
            }
            textY += lineHeight;
          }
          if (overflow && visibleLines > 1) {
            ctx.font = smallFont;
            ctx.fillStyle = t.colors.label;
            ctx.textAlign = "right";
            let rowsShown = 0;
            const lastShownLine = wrappedLines.findIndex((line) => {
              rowsShown += line.length;
              return rowsShown >= shown.length;
            });
            const remaining =
              sourceLines.length -
              lastShownLine -
              1 -
              (sourceLines.at(-1) === "" ? 1 : 0);
            const footer =
              rowsShown === shown.length && remaining > 0
                ? `+${remaining} more ${remaining === 1 ? "line" : "lines"}`
                : "Text continues";
            ctx.fillText(footer, body.x + body.width - padding, textY);
          }
        }
        ctx.restore();
      }
      if (contentDetail) {
        // Folded, the caption shows the start of the first line in place of a picture.
        this.paintPreviewCaption(ctx, caption, {
          arrow: folded ? "folded" : "open",
          label: "Preview",
          detail:
            outputText.unknown === true
              ? "no value yet"
              : folded
                ? (lines.find((line) => line.trim().length > 0) ?? "")
                : outputText.summary === true
                  ? ""
                  : textResultLineCount(outputText.text),
          detailColor: t.colors.valueMark,
          detailFont: folded ? `${t.fontSize}px ${t.fontFamily}` : smallFont,
          hovered: captionHovered,
        });
      }
    } else if (l.preview?.compact === true && contentDetail) {
      // A node that can show a preview always says so, before its first result too.
      this.paintPreviewCaption(
        ctx,
        {
          x: node.x + l.preview.x,
          y: node.y + l.preview.y,
          width: l.preview.width,
          height: l.preview.height,
        },
        {
          label: "Preview",
          detail:
            node.textPreview === true
              ? "no text yet"
              : node.audioPreview === true
                ? "no sound yet"
                : emptyMediaLabel,
          detailColor: t.colors.label,
          detailFont: smallFont,
          hovered: false,
        },
      );
    }
    if (previewEdgeShown(node) && contentDetail) {
      // The text box's bar, inside the node just above its bottom edge: it
      // sizes the open preview through the node's height.
      const edge = canvasPaintTokens.widget.textBoxEdge;
      const hot = this.overlay.previewEdge === sceneNode.id;
      const barWidth = hot ? edge.hotWidth : edge.width;
      ctx.fillStyle = hot ? t.colors.keyboardFocus : t.colors.widgetAffordance;
      ctx.beginPath();
      ctx.roundRect(
        node.x + (l.width - barWidth) / 2,
        node.y + l.height - canvasPaintTokens.node.previewEdge.barRise,
        barWidth,
        edge.height,
        edge.radius,
      );
      ctx.fill();
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const previewAffordance = l.minimized
      ? undefined
      : this.lensCapabilities.previewSurfaceAffordance?.(sceneNode);
    const previewAffordanceRect =
      previewAffordance === undefined || previewAffordance.disabled === true
        ? undefined
        : previewSurfaceAffordanceRect(node);
    if (
      previewAffordance !== undefined &&
      previewAffordanceRect !== undefined
    ) {
      const paint = canvasPaintTokens.lensAffordance;
      const region = l.preview ?? l.textOutput;
      if (previewAffordance.active && region !== undefined) {
        // A preview App view shows is outlined in the accent, as a chosen field gets its bar.
        ctx.strokeStyle = t.colors.widgetAffordanceActive;
        ctx.lineWidth = paint.stroke;
        ctx.beginPath();
        ctx.roundRect(
          node.x + region.x,
          node.y + region.y,
          region.width,
          region.height,
          regionRadius,
        );
        ctx.stroke();
      }
      this.drawAffordanceBox(
        ctx,
        node.x + previewAffordanceRect.x,
        node.y + previewAffordanceRect.y,
        previewAffordanceRect.width,
        previewAffordance.active,
      );
    }

    // Results lens: the body shows the pins' names and the results in place
    // of the rows just drawn (layout untouched). Pins draw after, so
    // connectivity stays readable in every lens.
    const dataPanel = this.dataPanelOf(sceneNode, l, contentDetail);
    if (dataPanel !== undefined)
      this.drawDataPanel(ctx, sceneNode, node, dataPanel);

    // Pins (over rows).
    // Hovering the node reveals its unwired widget-backed pins; selection
    // does not, so a selected node reads the same as an unselected one.
    const nodeHovered = this.overlay.hoveredNode === node.id;
    const matchVariableAt = (
      target: OverlayState["hoveredPin"],
    ): string | undefined => {
      if (target === undefined) return undefined;
      return l.pins.find(
        (pin) =>
          pin.portId === target.portId &&
          pin.direction === target.direction &&
          ("widgetTap" in target
            ? (pin.widgetTap === true) === (target.widgetTap === true)
            : true),
      )?.matchVariable;
    };
    const hoveredMatchVariable =
      this.overlay.hoveredPin?.nodeId === node.id
        ? matchVariableAt(this.overlay.hoveredPin)
        : undefined;
    if (l.minimized) {
      const isConnected = (pin: PinLayout): boolean => {
        const key =
          pin.widgetTap === true ? (pin.address.port as string) : pin.portId;
        return pin.direction === "in"
          ? this.connectedInputPins.has(`${node.id}\u0000${key}`)
          : this.connectedOutputPins.has(`${node.id}\u0000${key}`);
      };
      const paintAggregate = (direction: "in" | "out"): void => {
        const pins = l.pins.filter(
          (pin) =>
            pin.direction === direction &&
            (isConnected(pin) ||
              (direction === "in" && !pin.widgetBacked && !pin.optional)),
        );
        if (pins.length === 0) return;
        const first = JSON.stringify(pins[0]!.type);
        const type = pins.every((pin) => JSON.stringify(pin.type) === first)
          ? pins[0]!.type
          : ({ kind: "wildcard" } as const);
        // Keeps the one-value-or-list shape the open node draws when every pin it stands for has it.
        const acceptsList = pins.every(
          (pin) =>
            pin.direction === "in" &&
            Boolean(pin.acceptsList) &&
            pin.dynamicSlot === undefined,
        );
        const point = edgePinPoint(
          t,
          direction,
          direction === "in" ? node.x : node.x + l.width,
          node.y + l.headerHeight / 2,
        );
        paintTypedPin(
          ctx,
          t,
          type,
          point.x,
          point.y,
          this.viewport.scale,
          direction === "in" && !pins.some(isConnected),
          direction,
          pinRadius,
          acceptsList,
        );
      };
      paintAggregate("in");
      paintAggregate("out");
      ctx.globalAlpha = 1;
      return;
    }
    for (const pin of l.pins) {
      if (pin.stacked === true || pin.lineHidden === true) continue;
      if (
        !contentDetail &&
        l.rows.some(
          (row) =>
            row.kind === "editorSpace" &&
            pin.y >= row.y &&
            pin.y < row.y + row.height,
        )
      )
        continue;
      const { x: px, y: py } = edgePinPoint(
        t,
        pin.direction,
        pin.direction === "in" ? node.x : node.x + l.width,
        node.y + pin.y,
      );
      const targetKey = dropTargetKey(
        node.id,
        pin.portId,
        pin.direction,
        pin.widgetTap === true,
      );
      const isLegalTarget = this.overlay.dropTargets?.has(targetKey) ?? false;
      const isTarget = this.overlay.dropTargets?.has(targetKey) ?? false;
      const connected = this.connectedInputPins.has(
        `${node.id}\u0000${pin.portId}`,
      );
      const hovered =
        this.overlay.hoveredPin?.nodeId === node.id &&
        this.overlay.hoveredPin.portId === pin.portId &&
        this.overlay.hoveredPin.direction === pin.direction &&
        (pin.widgetTap === true) ===
          (this.overlay.hoveredPin.widgetTap === true);
      const associated =
        pin.matchVariable !== undefined &&
        pin.matchVariable === hoveredMatchVariable;
      const radius =
        hovered || associated ? pinRadius + PIN_HOVER_GROWTH : pinRadius;
      // A field's output pin shares its input's annotations but sends one value.
      // A type choice draws the displayed variant, not the set of choices.
      const acceptsList =
        pin.direction === "in" &&
        Boolean(pin.acceptsList) &&
        pin.dynamicSlot === undefined;
      const paintType = acceptsList
        ? (this.connectedInputPins.get(`${node.id}\u0000${pin.portId}`) ??
          pin.type)
        : pin.type;
      const shape = pinShapeOf(pin.type, pin.direction, acceptsList);
      const ringRadius = statusRingRadius(shape, pinRadius, radius);
      if (
        pin.widgetTap === true &&
        !this.connectedWidgetTaps.has(`${node.id}\u0000${pin.address.port}`) &&
        !isLegalTarget &&
        !nodeHovered
      )
        continue;
      // A field driven by an input drawn without its wire shows no pin, even
      // on a hovered or selected node, except as a drop target.
      if (
        pin.widgetBacked &&
        pin.direction === "in" &&
        !isLegalTarget &&
        this.wirelessBoundaryInputPins.has(`${node.id}\u0000${pin.portId}`)
      )
        continue;
      if (
        pin.widgetBacked &&
        pin.direction === "in" &&
        !connected &&
        !isLegalTarget &&
        !nodeHovered
      )
        continue;
      const boundaryFocused =
        pin.widgetTap !== true &&
        (pin.direction === "in"
          ? this.boundaryFocus?.inputs
          : this.boundaryFocus?.outputs)?.[node.id]?.has(pin.portId) === true;
      if (boundaryFocused && !isTarget) {
        ctx.beginPath();
        ctx.arc(px, py, ringRadius, 0, Math.PI * 2);
        ctx.strokeStyle = t.colors.selection;
        ctx.lineWidth = screenAwareStroke(
          STATUS_RING_STROKE_WIDTH,
          scale,
          STATUS_RING_STROKE_WIDTH,
        );
        ctx.stroke();
      }
      // A field row that takes the held wire shows its own outline, so the
      // field's pin, the node's only target then, gets no ring.
      if (isTarget && this.overlay.dropRow?.nodeId !== node.id) {
        ctx.beginPath();
        ctx.arc(px, py, ringRadius, 0, Math.PI * 2);
        ctx.strokeStyle = t.colors.dropTarget;
        ctx.lineWidth = screenAwareStroke(
          STATUS_RING_STROKE_WIDTH,
          scale,
          STATUS_RING_STROKE_WIDTH,
        );
        ctx.stroke();
      }
      const pinColor = pinColorOf(t, paintType);
      if (pin.ghost) {
        // Ghost pins are affordances: hollow, dimmed ring in the pin's shape.
        pinOutlinePath(ctx, shape, px, py, pinShapeRadius(shape, radius));
        const pinAlpha = ctx.globalAlpha;
        ctx.globalAlpha = pinAlpha * GHOST_ALPHA;
        ctx.strokeStyle = pinColor;
        ctx.lineWidth = screenAwareStroke(
          canvasPaintTokens.pin.ghostStroke,
          scale,
          canvasPaintTokens.pin.ghostMinScreenStroke,
        );
        ctx.stroke();
        ctx.globalAlpha = pinAlpha;
      } else {
        // A kept row's pin is dimmed with its row and wire; an input pin a
        // muted node's wire enters fades with that wire.
        const pinAlpha = ctx.globalAlpha;
        if (pin.kept !== undefined)
          ctx.globalAlpha = pinAlpha * canvasPaintTokens.widget.inactiveOpacity;
        else if (
          pin.direction === "in" &&
          this.mutedInputPins.has(`${node.id}\u0000${pin.portId}`)
        )
          ctx.globalAlpha = pinAlpha * canvasPaintTokens.node.modeOpacity;
        if (pin.collapsedSection !== undefined || pin.pressed === true) {
          // Each pin of a compact cluster cuts the one above it.
          ctx.fillStyle = t.colors.nodeBody;
          ctx.beginPath();
          ctx.arc(
            px,
            py,
            radius + canvasPaintTokens.node.box.clusterRing,
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
        paintTypedPin(
          ctx,
          t,
          paintType,
          px,
          py,
          this.viewport.scale,
          pin.maybeAbsent === true ||
            (pin.direction === "out"
              ? this.nothingOutputs
              : this.nothingInputs
            ).has(`${node.id}\u0000${pin.portId}`) ||
            (pin.direction === "in" &&
              (pin.optional === true ||
                pin.familyMember === true ||
                // An unwired input on a closed box's row is hollow.
                (pin.collapsedSection !== undefined && !connected))),
          pin.direction,
          radius,
          acceptsList && !connected ? pin.acceptsList : acceptsList,
        );
        ctx.globalAlpha = pinAlpha;
      }
    }

    if (contentDetail && node.virtual !== undefined) {
      const paint = canvasPaintTokens.virtualNote;
      const bodyX = node.x + t.padX;
      const bodyY = node.y + l.headerHeight + paint.verticalPadding;
      const bodyWidth = Math.max(0, l.width - t.padX * 2);
      const bodyHeight = Math.max(
        0,
        l.height - l.headerHeight - paint.verticalPadding * 2,
      );
      ctx.fillStyle =
        nodeColor === undefined
          ? t.colors.nodeBody
          : tintHex(t.colors.nodeBody, nodeColor, paint.bodyTint);
      ctx.fillRect(
        node.x + paint.bodyInset,
        node.y + l.headerHeight,
        l.width - paint.bodyInset * 2,
        l.height - l.headerHeight - paint.bodyInset,
      );
      ctx.fillStyle = t.colors.value;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      const lineHeight = Math.max(
        paint.minLineHeight,
        t.fontSize + paint.lineGap,
      );
      let y = bodyY;
      for (const sourceLine of node.virtual.text.split("\n")) {
        const heading =
          node.virtual.format === "markdown"
            ? /^(#{1,6})\s+(.+)$/.exec(sourceLine)
            : null;
        const listItem =
          node.virtual.format === "markdown"
            ? /^\s*[-*+]\s+(.+)$/.exec(sourceLine)
            : null;
        const paragraph = (heading?.[2] ?? listItem?.[1] ?? sourceLine)
          .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
          .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
          .replace(/\*\*([^*]+)\*\*/g, "$1")
          .replace(/__([^_]+)__/g, "$1")
          .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "$1")
          .replace(/`([^`]+)`/g, "$1")
          .replace(/^\s*>\s?/, "");
        const fontSize =
          heading === null
            ? t.fontSize
            : Math.max(
                t.fontSize,
                t.fontSize + paint.headingSizeOffset - heading[1]!.length,
              );
        const weight =
          heading !== null ||
          (node.virtual.format === "markdown" && /\*\*|__/.test(sourceLine))
            ? paint.boldWeight
            : paint.regularWeight;
        ctx.font = `${weight} ${fontSize}px ${t.fontFamily}`;
        if (listItem !== null) ctx.fillText("\u2022", bodyX, y, bodyWidth);
        const textX = listItem === null ? bodyX : bodyX + paint.listIndent;
        const textWidth = Math.max(0, bodyWidth - (textX - bodyX));
        const words = paragraph.split(/\s+/).filter(Boolean);
        let line = "";
        for (const word of words) {
          const candidate = line === "" ? word : `${line} ${word}`;
          if (line !== "" && ctx.measureText(candidate).width > textWidth) {
            if (y + lineHeight > bodyY + bodyHeight) break;
            ctx.fillText(line, textX, y, textWidth);
            y += lineHeight;
            line = word;
          } else line = candidate;
        }
        if (y + lineHeight > bodyY + bodyHeight) break;
        ctx.fillText(line, textX, y, textWidth);
        y += Math.max(lineHeight, fontSize + paint.lineGap);
      }
    }

    ctx.globalAlpha = 1;
  }

  /**
   * The value a field row shows in place of its own, or undefined when the
   * row is not wired. A finished run can prove nothing arrives; an unknown
   * arriving value leaves the stored value visible and struck through.
   */
  private rowCompanion(
    nodeId: string,
    row: Extract<LayoutRow, { kind: "widget" }>,
    driven?: { readonly value?: Json },
  ): CompanionDisplay | undefined {
    if (this.nothingInputs.has(`${nodeId}\u0000${row.inputId}`))
      return { value: null, state: "nothing" };
    const arriving =
      driven !== undefined
        ? driven.value
        : this.panelFieldValues.get(`${nodeId}\u0000${row.inputId}`);
    const known =
      driven !== undefined || arriving !== undefined
        ? arriving === undefined
          ? undefined
          : { value: arriving }
        : this.companions[nodeId]?.[row.valueKey];
    // Selector rows ignore boundary bindings for inertness: the bound row
    // remains the occurrence-local editor.
    const linkSet =
      row.selector !== undefined
        ? this.valueDrivenInputPins
        : this.connectedInputPins;
    const wired =
      driven !== undefined ||
      known !== undefined ||
      linkSet.has(`${nodeId}\u0000${row.inputId}`);
    return known ?? (wired ? { value: null, state: "unknown" } : undefined);
  }

  /** What a node's field row shows in place of its stored value, as it is painted; undefined when unwired. */
  fieldCompanion(
    nodeId: string,
    valueKey: string,
  ): CompanionDisplay | undefined {
    const row = this.scene.nodes
      .find((node) => node.id === nodeId)
      ?.layout.rows.find(
        (r): r is Extract<LayoutRow, { kind: "widget" }> =>
          r.kind === "widget" && r.valueKey === valueKey,
      );
    return row === undefined ? undefined : this.rowCompanion(nodeId, row);
  }

  /**
   * One field row, painted the same on a node and on a subgraph's Inputs
   * panel. `node` is `sceneNode` with any drag offset applied; `driven` is
   * set for a panel field wired outside the subgraph, with the value the
   * wire carries when the document fixes it.
   */
  private drawFieldRow(
    ctx: CanvasRenderingContext2D,
    sceneNode: SceneNode,
    node: SceneNode,
    row: Extract<LayoutRow, { kind: "widget" }>,
    driven?: { readonly value?: Json },
  ): void {
    const t = this.tokens;
    const l = node.layout;
    const rowY = node.y + row.y;
    if (row.repeatPin !== undefined) {
      const direction =
        sceneNode.id === boundarySceneId("inputs")
          ? "out"
          : sceneNode.id === boundarySceneId("outputs")
            ? "in"
            : row.repeatPin.side;
      const pin = node.layout.pins.find(
        (pin) =>
          (sceneNode.id === boundarySceneId("inputs")
            ? pin.address.port
            : pin.portId) === row.repeatPin!.port &&
          pin.direction === direction,
      )!;
      const x = node.x + row.inset;
      const width = row.width!;
      const y = rowY + row.height / 2;
      const hovered =
        this.overlay.hoveredWidget?.nodeId === sceneNode.id &&
        this.overlay.hoveredWidget.valueKey === row.valueKey;
      ctx.fillStyle =
        this.openRows[sceneNode.id] === row.valueKey
          ? t.colors.buttonFillPressed
          : hovered
            ? t.colors.buttonFillHover
            : t.colors.buttonFill;
      ctx.fillRect(x, rowY, width, row.height);
      paintRepeatChoice(
        ctx,
        pin.repeatChoice!.value,
        x,
        y,
        width,
        pinColorOf(t, pin.wallType ?? pin.innerType ?? pin.type),
      );
      return;
    }
    if (this.openRows[sceneNode.id] === row.valueKey) {
      this.drawWidgetRowAffordance(ctx, sceneNode, node, row);
      return;
    }
    const display = this.widgetPaintState(node, row, driven);
    const { companion, connected } = display;
    const widgetWidth = this.widgetContentWidth(sceneNode, row);
    const rowAlpha = ctx.globalAlpha;
    if (row.disabled)
      ctx.globalAlpha = rowAlpha * canvasPaintTokens.widget.inactiveOpacity;
    else {
      if (row.ghost) ctx.globalAlpha = rowAlpha * GHOST_ALPHA;
      if (row.inactive)
        ctx.globalAlpha *= canvasPaintTokens.widget.inactiveOpacity;
    }
    const companionAlpha = ctx.globalAlpha;
    if ((connected || row.boundaryOwned) && !row.disabled)
      ctx.globalAlpha *= canvasPaintTokens.widget.connectedOpacity;
    const hovered =
      !row.readOnly &&
      !row.disabled &&
      row.viewId !== "core.compositor" &&
      this.overlay.hoveredWidget?.nodeId === sceneNode.id &&
      this.overlay.hoveredWidget.valueKey === row.valueKey;
    const drag =
      this.rowDrags[sceneNode.id]?.valueKey === row.valueKey
        ? this.rowDrags[sceneNode.id]
        : undefined;
    // An empty field with a worked-out value shows it dimmed until edited.
    const automatic =
      drag === undefined &&
      row.spec.automatic === true &&
      node.node.values[row.valueKey] === undefined;
    if (automatic && !row.disabled)
      ctx.globalAlpha *= canvasPaintTokens.widget.connectedOpacity;
    this.paintWidget({
      ctx,
      row,
      facts: this.widgetFacts,
      paintThumbnail: (image, rect, radius) =>
        this.paintPreviewPicture(ctx, image, rect, sceneNode, radius),
      // Selector rows (DynamicCombo) carry their value on the row itself;
      // everything else persists under the row's value key.
      value: display.value,
      ...(drag !== undefined
        ? { dragging: true, labelFit: this.dragLabelFit }
        : {}),
      ...(companion !== undefined ? { companion } : {}),
      ...(companion !== undefined ? { companionAlpha } : {}),
      ...(this.editorSummaries[sceneNode.id]?.[row.valueKey] !== undefined
        ? { editorSummary: this.editorSummaries[sceneNode.id]![row.valueKey]! }
        : {}),
      ...(row.subgraphMark !== undefined
        ? { markAlpha: row.disabled ? rowAlpha : companionAlpha }
        : {}),
      x: node.x + row.inset,
      y: rowY,
      width: widgetWidth,
      rowHeight: t.rowHeight,
      connected,
      hovered,
      tokens: t,
    });
    const linePointed =
      this.overlay.hoveredLine?.nodeId === sceneNode.id &&
      l.lines?.some(
        (line) =>
          line.folded &&
          line.key === this.overlay.hoveredLine!.key &&
          line.fields.some((field) => field.portId === row.inputId),
      );
    if (
      (hovered || linePointed) &&
      !(
        t.widgetRowLook === "raised-editors" &&
        PARKED_EDITOR_VIEWS.has(row.viewId)
      )
    ) {
      // A neutral wash preserves the widget's own active/connected
      // styling without making value selection look like live blue data.
      const hoverAlpha = ctx.globalAlpha;
      const chrome = widgetChromeRect(
        node.x + row.inset,
        rowY,
        widgetWidth,
        row.height,
        t.rowGeometry.fieldInsetY,
      );
      ctx.globalAlpha = hoverAlpha * canvasPaintTokens.widget.hoverOpacity;
      ctx.fillStyle = t.colors.label;
      ctx.beginPath();
      ctx.roundRect(
        chrome.x,
        chrome.y,
        chrome.width,
        chrome.height,
        chrome.radius,
      );
      ctx.fill();
      ctx.globalAlpha = hoverAlpha;
    }
    // A panel field's box is sized on the subgraph node, so it has no bar.
    if (
      row.viewId === "core.text" &&
      !row.inactive &&
      !row.ghost &&
      sceneNode.id !== boundarySceneId("inputs")
    ) {
      // The short bar on the box's bottom edge sizes the box in lines.
      const edge = canvasPaintTokens.widget.textBoxEdge;
      const hot =
        this.overlay.textBoxEdge?.nodeId === sceneNode.id &&
        this.overlay.textBoxEdge.valueKey === row.valueKey;
      const barWidth = hot ? edge.hotWidth : edge.width;
      const edgeAlpha = ctx.globalAlpha;
      ctx.globalAlpha = rowAlpha;
      ctx.fillStyle = hot ? t.colors.keyboardFocus : t.colors.widgetAffordance;
      ctx.beginPath();
      ctx.roundRect(
        node.x + row.inset + (widgetWidth - barWidth) / 2,
        rowY + row.height - edge.bottomOffset,
        barWidth,
        edge.height,
        edge.radius,
      );
      ctx.fill();
      ctx.globalAlpha = edgeAlpha;
    }
    if (row.lead) {
      // A choice's dropdown has its own outline, joined to the box its
      // option rows hang in.
      const chrome = widgetChromeRect(
        node.x + row.inset,
        rowY,
        widgetWidth,
        row.height,
        t.rowGeometry.fieldInsetY,
      );
      const half = canvasPaintTokens.node.box.stroke / 2;
      ctx.strokeStyle = t.colors.boxOutline;
      ctx.lineWidth = canvasPaintTokens.node.box.stroke;
      ctx.beginPath();
      ctx.roundRect(
        chrome.x + half,
        chrome.y + half,
        chrome.width - half * 2,
        chrome.height - half * 2,
        chrome.radius,
      );
      ctx.stroke();
    }
    if (this.boundaryFocus?.inputs[sceneNode.id]?.has(row.valueKey) === true) {
      // The field the boundary item selected in the Boundary panel goes to.
      const chrome = widgetChromeRect(
        node.x + row.inset,
        rowY,
        widgetWidth,
        row.height,
        t.rowGeometry.fieldInsetY,
      );
      ctx.strokeStyle = t.colors.selection;
      ctx.lineWidth = canvasPaintTokens.widget.diagnosticStroke;
      ctx.beginPath();
      ctx.roundRect(
        chrome.x,
        chrome.y,
        chrome.width,
        chrome.height,
        chrome.radius,
      );
      ctx.stroke();
    }
    // A problem on this field (out-of-range number, unknown choice, ...)
    // outlines the field, so the row shows where the user acts without
    // changing the node's height.
    const problemAlpha = ctx.globalAlpha;
    ctx.globalAlpha =
      this.problemMarkAlpha ?? (row.disabled ? rowAlpha : problemAlpha);
    this.paintRowProblem(
      ctx,
      sceneNode.id,
      this.rowMarks[sceneNode.id]?.[row.valueKey] !== undefined
        ? row.valueKey
        : row.inputId,
      widgetChromeRect(
        node.x + row.inset,
        rowY,
        widgetWidth,
        row.height,
        t.rowGeometry.fieldInsetY,
      ),
    );
    ctx.globalAlpha = problemAlpha;
    if (
      this.overlay.dropRow?.nodeId === sceneNode.id &&
      this.overlay.dropRow.valueKey === row.valueKey
    ) {
      // A held wire takes this field when dropped: the drop-target
      // outline sits inside the chrome, at full strength even on a
      // wired (dimmed) row.
      const outlineAlpha = ctx.globalAlpha;
      ctx.globalAlpha = rowAlpha;
      const stroke = canvasPaintTokens.widget.dropStroke;
      const chrome = widgetChromeRect(
        node.x + row.inset,
        rowY,
        widgetWidth,
        row.height,
        t.rowGeometry.fieldInsetY,
      );
      ctx.strokeStyle = t.colors.dropTarget;
      ctx.lineWidth = stroke;
      ctx.beginPath();
      ctx.roundRect(
        chrome.x + stroke / 2,
        chrome.y + stroke / 2,
        chrome.width - stroke,
        chrome.height - stroke,
        Math.max(0, chrome.radius - stroke / 2),
      );
      ctx.stroke();
      ctx.globalAlpha = outlineAlpha;
    }
    const numberView =
      row.viewId === "core.number" || row.viewId === "core.slider";
    // In-row editing draws a number's mode as an icon before its value instead of the chip.
    if (
      !row.readOnly &&
      !row.disabled &&
      row.controllerMode !== undefined &&
      !(numberView && t.widgetEditing === "in-row")
    ) {
      const chip = controllerChipRect(widgetWidth, t.rowHeight, t.rowGeometry);
      const x = node.x + row.inset + chip.x;
      const y = rowY + chip.y;
      ctx.fillStyle = t.colors.widgetRaised;
      ctx.fillRect(x, y, chip.width, chip.height);
      ctx.strokeStyle = t.colors.selection;
      ctx.strokeRect(x, y, chip.width, chip.height);
      const icon = chip.width * canvasPaintTokens.controller.chipIconRatio;
      paintSeedControllerIcon(
        ctx,
        row.controllerMode,
        x + (chip.width - icon) / 2,
        y + (chip.height - icon) / 2,
        icon,
        t.colors.label,
        isComboWidgetInput({ widget: row.spec }),
      );
    }
    const numeric =
      (row.spec.widgetType === "INT" || row.spec.widgetType === "FLOAT") &&
      row.viewId !== "core.integerColor";
    if (
      numeric &&
      row.derivedValue === undefined &&
      !row.ghost &&
      !row.readOnly &&
      !row.disabled &&
      this.widgetRowStepperZone(sceneNode, row, driven) > 0
    ) {
      // Edge glyphs reserve only the small bump zones; the broad center
      // remains the familiar editor activation target.
      const cy =
        rowY +
        t.rowHeight / 2 +
        (t.crispEdges ? canvasPaintTokens.widget.pixelCenter : 0);
      const glyphAlpha = ctx.globalAlpha;
      const previousStrokeStyle: string | CanvasGradient | CanvasPattern =
        ctx.strokeStyle;
      const previousLineWidth = ctx.lineWidth;
      const previousLineCap = ctx.lineCap;
      if (connected)
        ctx.globalAlpha =
          glyphAlpha * canvasPaintTokens.widget.connectedGlyphOpacity;
      ctx.strokeStyle = t.colors.label;
      ctx.lineWidth = t.rowGeometry.stepperStroke;
      ctx.lineCap = "round";
      const rowLeft = node.x + row.inset;
      const rowWidth = widgetWidth;
      const minusX =
        rowLeft + edgeActionCenterX(rowWidth, "leading", t.rowGeometry);
      const plusX =
        rowLeft + edgeActionCenterX(rowWidth, "trailing", t.rowGeometry);
      ctx.beginPath();
      ctx.moveTo(minusX - EDGE_ACTION_GLYPH_HALF, cy);
      ctx.lineTo(minusX + EDGE_ACTION_GLYPH_HALF, cy);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(plusX - EDGE_ACTION_GLYPH_HALF, cy);
      ctx.lineTo(plusX + EDGE_ACTION_GLYPH_HALF, cy);
      ctx.moveTo(plusX, cy - EDGE_ACTION_GLYPH_HALF);
      ctx.lineTo(plusX, cy + EDGE_ACTION_GLYPH_HALF);
      ctx.stroke();
      ctx.strokeStyle = previousStrokeStyle;
      ctx.lineWidth = previousLineWidth;
      ctx.lineCap = previousLineCap;
      ctx.globalAlpha = glyphAlpha;
    }
    this.drawWidgetRowAffordance(ctx, sceneNode, node, row);
    ctx.globalAlpha = rowAlpha;
  }

  private drawWidgetRowAffordance(
    ctx: CanvasRenderingContext2D,
    sceneNode: SceneNode,
    node: SceneNode,
    row: Extract<LayoutRow, { kind: "widget" }>,
  ): void {
    const affordance = this.lensCapabilities.widgetRowAffordance?.(
      sceneNode,
      row,
    );
    // A field that cannot be shown in App view has no box at all.
    if (affordance === undefined || affordance.disabled === true) return;
    const t = this.tokens;
    const rowWidth = row.width ?? node.layout.width - row.inset * 2;
    const rect = widgetRowAffordanceRect(rowWidth, t.rowHeight);
    const paint = canvasPaintTokens.lensAffordance;
    ctx.save();
    if (affordance.active) {
      // A chosen field is marked at its left edge too, so the chosen ones are found at a glance.
      ctx.fillStyle = t.colors.widgetAffordanceActive;
      ctx.beginPath();
      ctx.roundRect(
        node.x + row.inset,
        node.y + row.y + t.rowGeometry.fieldInsetY,
        paint.bar,
        row.height - t.rowGeometry.fieldInsetY * 2,
        paint.bar / 2,
      );
      ctx.fill();
    }
    this.drawAffordanceBox(
      ctx,
      node.x + row.inset + rect.x,
      node.y + row.y + rect.y,
      rect.width,
      affordance.active,
    );
    ctx.restore();
  }

  /** App inputs' tick box: a filled accent box with a tick when chosen, an empty box when not. */
  private drawAffordanceBox(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    size: number,
    active: boolean,
  ): void {
    const t = this.tokens;
    const paint = canvasPaintTokens.lensAffordance;
    ctx.save();
    ctx.fillStyle = active
      ? t.colors.widgetAffordanceActive
      : t.colors.widgetBackground;
    ctx.strokeStyle = active
      ? t.colors.widgetAffordanceActive
      : t.colors.widgetAffordance;
    ctx.lineWidth = paint.stroke;
    ctx.beginPath();
    ctx.roundRect(x, y, size, size, paint.radius);
    ctx.fill();
    ctx.stroke();
    if (active) {
      ctx.strokeStyle = t.colors.canvasBackground;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(x + size * paint.check.startX, y + size * paint.check.startY);
      ctx.lineTo(
        x + size * paint.check.middleX,
        y + size * paint.check.middleY,
      );
      ctx.lineTo(x + size * paint.check.endX, y + size * paint.check.endY);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawRunningGlow(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    const paint = canvasPaintTokens.running;
    const pulse = this.reducedMotion
      ? paint.reducedMotionPulse
      : (Math.sin((this.animationTimeMs / paint.pulsePeriodMs) * Math.PI * 2) +
          1) /
        2;
    const scale = finiteScale(this.viewport.scale);
    const radius = this.tokens.cornerRadius;
    // As a CSS box-shadow draws it: the node's box grown by the spread and
    // blurred, painted only outside the node. Canvas blur is in device
    // pixels, so it is scaled to read as the same CSS pixels on any screen.
    const cssBlur = paint.glowBlur + pulse * paint.glowPulseBlur;
    const blur = cssBlur * (globalThis.devicePixelRatio ?? 1);
    const reach = (paint.glowSpread + cssBlur * 2) / scale;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - reach, y - reach, width + reach * 2, height + reach * 2);
    ctx.roundRect(x, y, width, height, radius);
    ctx.clip("evenodd");
    ctx.globalAlpha *= paint.glowOpacity + pulse * paint.glowPulseOpacity;
    ctx.beginPath();
    ctx.roundRect(
      x - paint.glowSpread,
      y - paint.glowSpread,
      width + paint.glowSpread * 2,
      height + paint.glowSpread * 2,
      radius + paint.glowSpread,
    );
    ctx.fillStyle = this.tokens.stateColors.running;
    ctx.shadowColor = this.tokens.stateColors.running;
    ctx.shadowBlur = blur;
    ctx.fill();
    ctx.restore();
  }

  /**
   * A declared button's contents on its raised face: its icon before its
   * centered words, or the icon alone when the words do not fit. Working,
   * a spinner, the words the step reports with three dots, and Cancel at
   * its right end.
   */
  private drawButtonContent(
    ctx: CanvasRenderingContext2D,
    chrome: { readonly x: number; readonly width: number },
    middle: number,
    row: Extract<LayoutRow, { kind: "button" }>,
    paint: ButtonPaint | undefined,
    color: string,
  ): void {
    const t = this.tokens;
    const button = canvasPaintTokens.widget.button;
    const { x, width } = chrome;
    const pad = button.textPadding / 2;
    if (paint?.kind === "busy") {
      const radius = button.spinnerRadius;
      const cx = x + pad + radius;
      const turn = this.reducedMotion
        ? 0
        : (this.animationTimeMs / 900) * Math.PI * 2;
      ctx.lineWidth = button.spinnerStroke;
      ctx.strokeStyle = t.colors.nodeIdleOutline;
      ctx.beginPath();
      ctx.arc(cx, middle, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = t.colors.selection;
      ctx.beginPath();
      ctx.arc(cx, middle, radius, turn, turn + Math.PI / 2);
      ctx.stroke();
      const cancelRight = x + width - pad;
      ctx.textAlign = "right";
      ctx.fillStyle = color;
      ctx.fillText("Cancel", cancelRight, middle);
      const cancelWidth = measureWidth(ctx, "Cancel");
      ctx.setLineDash([...button.cancelUnderlineDash]);
      ctx.strokeStyle = t.colors.widgetAffordance;
      ctx.lineWidth = button.cancelUnderlineStroke;
      ctx.beginPath();
      ctx.moveTo(
        cancelRight - cancelWidth,
        middle + button.cancelUnderlineOffset,
      );
      ctx.lineTo(cancelRight, middle + button.cancelUnderlineOffset);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = "left";
      ctx.fillStyle = t.colors.label;
      const textLeft = cx + radius + button.labelGap;
      ctx.fillText(
        fitText(
          ctx,
          `${paint.text}...`,
          Math.max(0, cancelRight - cancelWidth - button.labelGap - textLeft),
        ),
        textLeft,
        middle,
      );
      return;
    }
    const icon = isButtonIcon(row.icon) ? row.icon : undefined;
    const room = width - pad * 2;
    const labelWidth = measureWidth(ctx, row.label);
    const iconWidth = icon === undefined ? 0 : button.iconSize + button.iconGap;
    ctx.fillStyle = color;
    if (icon !== undefined && iconWidth + labelWidth > room) {
      // Too narrow for the words: the icon alone, the words in the tooltip.
      paintButtonIcon(
        ctx,
        icon,
        x + width / 2 - button.iconSize / 2,
        middle - button.iconSize / 2,
        button.iconSize,
        color,
      );
      return;
    }
    const shown = fitText(ctx, row.label, room - iconWidth);
    const left = x + width / 2 - (iconWidth + measureWidth(ctx, shown)) / 2;
    if (icon !== undefined)
      paintButtonIcon(
        ctx,
        icon,
        left,
        middle - button.iconSize / 2,
        button.iconSize,
        color,
      );
    ctx.textAlign = "left";
    ctx.fillText(shown, left + iconWidth, middle);
  }

  private drawRunningAccent(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    const scale = finiteScale(this.viewport.scale);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, this.tokens.cornerRadius);
    ctx.strokeStyle = this.tokens.progressBar;
    ctx.lineWidth = screenAwareStroke(
      canvasPaintTokens.running.accentStroke,
      scale,
      canvasPaintTokens.running.accentMinScreenStroke,
    );
    ctx.setLineDash(
      screenAwareDash(
        canvasPaintTokens.dash.running.world,
        canvasPaintTokens.dash.running.screen,
        scale,
      ),
    );
    ctx.lineDashOffset =
      -(this.animationTimeMs * canvasPaintTokens.running.dashSpeed) / scale;
    ctx.stroke();
    ctx.restore();
  }

  /**
   * The Results body: the node's own body fill below the header, each port
   * line's names where Standard paints them, and an output's result just
   * before its name, with a clock before a value from an earlier run.
   */
  private drawDataPanel(
    ctx: CanvasRenderingContext2D,
    sceneNode: SceneNode,
    node: SceneNode,
    rows: ReadonlyMap<string, DataPanelRow>,
  ): void {
    const t = this.tokens;
    const l = node.layout;
    const paint = canvasPaintTokens.dataPanel;
    const px = node.x + paint.borderInset;
    const py = node.y + l.headerHeight;
    const pw = l.width - paint.borderInset * 2;
    const ph = l.height - l.headerHeight - paint.borderInset;
    if (ph < paint.minHeight || pw < paint.minWidth) return;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, [
      0,
      0,
      t.cornerRadius - paint.borderInset,
      t.cornerRadius - paint.borderInset,
    ]);
    ctx.clip();
    ctx.fillStyle = this.nodeBodyFill(sceneNode);
    ctx.fillRect(px, py, pw, ph);
    if ((node.node.mode ?? "active") === "bypassed") {
      ctx.fillStyle = t.colors.bypassWash;
      ctx.fillRect(px, py, pw, ph);
    }
    const labelFont = `${t.fontSize}px ${t.fontFamily}`;
    const valueSize = t.fontSize - canvasPaintTokens.type.smallReduction;
    for (const row of l.rows) {
      if (row.kind !== "ports") continue;
      const y = node.y + row.y + row.height / 2;
      ctx.font = labelFont;
      ctx.fillStyle = t.colors.label;
      let left = node.x + t.padX;
      if (row.input !== undefined) {
        const x = node.x + t.rowGeometry.portLabelInset + (row.nameInset ?? 0);
        paintPinLabel(ctx, t, row.input.label, x, y, "left");
        left = x + measureWidth(ctx, row.input.label) + paint.valueGap;
      }
      if (row.output === undefined) continue;
      const right =
        node.x + l.width - t.rowGeometry.portLabelInset - (row.nameInset ?? 0);
      paintPinLabel(ctx, t, row.output.label, right, y, "right");
      const result = rows.get(row.output.portId);
      if (result === undefined) continue;
      const end = right - measureWidth(ctx, row.output.label) - paint.valueGap;
      const stale = result.tone === "stale";
      const clockRoom = stale ? paint.clockSize + paint.clockGap : 0;
      // Values italicize like companions ("derived, not stored").
      ctx.font = `${result.tone === "muted" ? "" : "italic "}${valueSize}px ${t.fontFamily}`;
      const room = Math.max(0, end - left - clockRoom);
      const text =
        result.shortText !== undefined && measureWidth(ctx, result.text) > room
          ? fitText(ctx, result.shortText, room)
          : fitText(ctx, result.text, room);
      if (text === "") continue;
      ctx.fillStyle =
        result.tone === "muted" ? t.colors.label : t.colors.companionValue;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      paintCenteredText(ctx, text, end, y, valueSize);
      if (stale) {
        paintToolboxIcon(
          ctx,
          "clock",
          end - measureWidth(ctx, text) - clockRoom,
          y - paint.clockSize / 2,
          paint.clockSize,
          t.colors.label,
        );
      }
    }
    // A wired field's name stays beside its pin; an unwired field shows nothing.
    ctx.font = labelFont;
    ctx.fillStyle = t.colors.label;
    for (const pin of l.pins) {
      if (
        pin.direction !== "in" ||
        pin.widgetBacked !== true ||
        pin.collapsedSection !== undefined ||
        !this.connectedInputPins.has(`${node.id}\u0000${pin.portId}`)
      )
        continue;
      paintPinLabel(
        ctx,
        t,
        pin.label ?? pin.portId,
        node.x + t.rowGeometry.portLabelInset,
        node.y + pin.y,
        "left",
      );
    }
    ctx.textAlign = "left";
    ctx.restore();
  }

  /** The body's opaque fill: identity color and an unrecognized type's error tint pre-mixed, so mode alpha applies once. */
  private nodeBodyFill(node: SceneNode): string {
    const t = this.tokens;
    const nodeColor = this.nodeDecorations[node.id]?.color ?? node.color;
    return node.unrecognized === true || node.missingSchema === true
      ? tintHex(
          t.colors.nodeBody,
          t.colors.error,
          canvasPaintTokens.node.errorBodyTint,
        )
      : nodeColor === undefined
        ? t.colors.nodeBody
        : tintHex(
            t.colors.nodeBody,
            nodeColor,
            canvasPaintTokens.node.identityBodyTint,
          );
  }

  /**
   * A boundary pseudo-node: same design language as drawNode (body, header
   * band, port rows, pins) but visually tagged as a derived construct with a
   * dashed border and no execution state, badges, widgets, or resize
   * affordance. dx/dy is the live drag offset.
   */
  /**
   * The unfolded editor and its row are one open box: one outline runs from
   * the row's top around the space, so the editor's own rows sit on the
   * body as the node's rows do. Its controls are the host's, laid over it;
   * the picture's place is drawn inset. `left` is the node's or panel's left
   * edge and `rowY` the space's top, in world coordinates.
   */
  /**
   * A lookup note's state line and its retry action. Stale answers warn at
   * full strength; other informational states keep their quiet appearance.
   */
  private paintNoteLookup(
    ctx: CanvasRenderingContext2D,
    line: NoteLookupLine,
    x: number,
    top: number,
    unit: number,
    room: number,
  ): void {
    const t = this.tokens;
    const alpha = ctx.globalAlpha;
    const paint = canvasPaintTokens.node.lookupNote;
    const cy = top + unit / 2;
    const r = Math.max(paint.markMinRadius, t.fontSize * paint.markRadiusScale);
    ctx.lineWidth = paint.markStroke;
    if (line.tone === "busy") {
      ctx.strokeStyle = t.colors.boxOutline;
      ctx.beginPath();
      ctx.arc(x + r, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = t.colors.rowLink;
      ctx.beginPath();
      ctx.arc(x + r, cy, r, -Math.PI / 2, 0);
      ctx.stroke();
    } else {
      ctx.strokeStyle =
        line.tone === "warning" ? t.colors.warningMark : t.colors.label;
      ctx.beginPath();
      ctx.arc(x + r, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle =
        line.tone === "warning" ? t.colors.warningMark : t.colors.label;
      ctx.textAlign = "center";
      const font = ctx.font;
      ctx.font = `${Math.round(r * paint.glyphScale)}px ${t.fontFamily}`;
      ctx.fillText(
        line.tone === "warning" ? "!" : "i",
        x + r,
        cy + paint.glyphNudge,
      );
      ctx.font = font;
    }
    const gap = r * 2 + paint.textGap;
    ctx.globalAlpha = line.tone === "warning" ? alpha : alpha * GHOST_ALPHA;
    ctx.fillStyle = line.tone === "warning" ? t.colors.value : t.colors.label;
    ctx.textAlign = "left";
    ctx.fillText(fitText(ctx, line.text, Math.max(0, room - gap)), x + gap, cy);
    ctx.globalAlpha = alpha;
  }

  private paintEditorSpace(
    ctx: CanvasRenderingContext2D,
    left: number,
    rowY: number,
    row: Extract<LayoutRow, { kind: "editorSpace" }>,
    layoutWidth: number,
  ): void {
    const t = this.tokens;
    const space = canvasPaintTokens.node.editorSpace;
    const x = left + row.inset;
    const width = row.width ?? layoutWidth - row.inset * 2;
    const stroke = canvasPaintTokens.node.box.stroke;
    const top = rowY - row.rowAbove + t.rowGeometry.fieldInsetY;
    ctx.strokeStyle = t.colors.boxOutline;
    ctx.lineWidth = stroke;
    ctx.beginPath();
    // The row's corners, so the outline meets the row's fill exactly.
    ctx.roundRect(
      x + stroke / 2,
      top + stroke / 2,
      width - stroke,
      rowY + row.height - t.rowGeometry.fieldInsetY - top - stroke,
      canvasPaintTokens.widget.radius,
    );
    ctx.stroke();
    if (row.picture) {
      ctx.fillStyle = t.colors.canvasBackground;
      ctx.beginPath();
      ctx.roundRect(
        x + space.pad,
        rowY + row.picture.top,
        width - space.pad * 2,
        row.picture.height,
        canvasPaintTokens.node.box.radius,
      );
      ctx.fill();
    }
  }

  private drawRepeatControlIcon(
    ctx: CanvasRenderingContext2D,
    control: "round" | "until",
    x: number,
    y: number,
  ): void {
    const t = this.tokens;
    ctx.save();
    ctx.globalAlpha *= canvasPaintTokens.widget.inactiveOpacity;
    if (control === "round") {
      paintToolboxIcon(
        ctx,
        "repeat",
        x - t.fontSize / 2,
        y - t.fontSize / 2,
        t.fontSize,
        t.colors.label,
      );
    } else {
      ctx.strokeStyle = t.colors.label;
      ctx.lineWidth = canvasPaintTokens.pin.outlineStroke;
      const size = t.fontSize / 2;
      ctx.strokeRect(x - size / 2, y - size / 2, size, size);
    }
    ctx.restore();
  }

  private drawBoundaryNode(
    ctx: CanvasRenderingContext2D,
    bnode: SceneBoundaryNode,
    detailLevel: CanvasDetailLevel,
    dx = 0,
    dy = 0,
  ): void {
    const t = this.tokens;
    const paint = canvasPaintTokens.boundary;
    const l = bnode.layout;
    const x = bnode.x + dx;
    const y = bnode.y + dy;
    const scale = this.viewport.scale;
    const contentDetail = detailLevel !== "overview";
    const pinRadius = detailRadius(t.pinRadius, scale, detailLevel);
    const selectionStrokeWidth = screenAwareStroke(
      SELECTION_OUTLINE_STROKE_WIDTH,
      scale,
      canvasPaintTokens.toolbox.selectionMinScreenStroke,
    );

    // Body.
    ctx.beginPath();
    ctx.roundRect(x, y, l.width, l.height, t.cornerRadius);
    ctx.fillStyle = t.colors.nodeBody;
    ctx.fill();
    // Header.
    ctx.beginPath();
    ctx.roundRect(x, y, l.width, l.headerHeight, [
      t.cornerRadius,
      t.cornerRadius,
      0,
      0,
    ]);
    ctx.fillStyle = t.colors.nodeHeader;
    ctx.fill();
    paintHeaderRule(ctx, t, x, y, l.width, l.headerHeight, l.height);
    // Dashed border: the "derived, not a real node" signal.
    ctx.save();
    ctx.setLineDash(
      screenAwareDash(
        canvasPaintTokens.dash.boundary.world,
        canvasPaintTokens.dash.boundary.screen,
        scale,
      ),
    );
    // Crisp edges draw the border like a node's: 1 px inside the box.
    const borderStroke = screenAwareStroke(
      t.crispEdges ? canvasPaintTokens.node.outline.crisp : paint.stroke,
      scale,
      paint.minScreenStroke,
    );
    const borderInset = t.crispEdges ? borderStroke / 2 : 0;
    ctx.beginPath();
    ctx.roundRect(
      x + borderInset,
      y + borderInset,
      l.width - borderInset * 2,
      l.height - borderInset * 2,
      Math.max(0, t.cornerRadius - borderInset),
    );
    ctx.strokeStyle = t.colors.nodeOutline;
    ctx.lineWidth = borderStroke;
    ctx.stroke();
    ctx.restore();
    if (this.overlay.bodyDropNode === boundarySceneId(bnode.side)) {
      ctx.beginPath();
      ctx.roundRect(
        x - paint.dropOutset,
        y - paint.dropOutset,
        l.width + paint.dropOutset * 2,
        l.height + paint.dropOutset * 2,
        t.cornerRadius + paint.dropOutset,
      );
      ctx.strokeStyle = t.colors.dropTarget;
      ctx.lineWidth = screenAwareStroke(
        paint.dropStroke,
        scale,
        paint.dropStroke,
      );
      ctx.stroke();
    }
    if (this.overlay.selection?.has(boundarySceneId(bnode.side))) {
      this.drawSelectionOutline(
        ctx,
        x,
        y,
        l.width,
        l.height,
        BOUNDARY_SELECTION_OUTLINE_OUTSET,
        t.cornerRadius,
        selectionStrokeWidth,
      );
    }

    if (contentDetail) {
      // Title.
      ctx.fillStyle = t.colors.title;
      ctx.font = `${canvasPaintTokens.type.semiboldWeight} ${t.titleFontSize}px ${t.fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      paintCenteredText(
        ctx,
        l.title,
        x + t.padX,
        y + l.headerHeight / 2,
        t.titleFontSize,
        l.width - t.padX * 2,
      );
      const subtitleX =
        x + t.padX + ctx.measureText(l.title).width + paint.subtitleGap;
      ctx.font = `${t.fontSize}px ${t.fontFamily}`;
      if (l.subtitle !== undefined) {
        ctx.fillStyle = t.colors.label;
        paintCenteredText(
          ctx,
          l.subtitle,
          subtitleX,
          y + l.headerHeight / 2,
          t.fontSize,
          Math.max(0, x + l.width - t.padX - subtitleX),
        );
      }

      // Pin rows, and on an Inputs panel the field rows of the subgraph
      // node outside. Ghost rows (the trailing "expose..." affordance)
      // render dimmed.
      const face = boundaryFieldNode(bnode);
      if (face !== undefined)
        this.drawNodeContent(ctx, face, { ...face, x, y }, detailLevel, bnode);
      this.problemMarkAlpha = ctx.globalAlpha;
      for (const row of l.rows) {
        if (row.kind !== "ports") continue;
        const rowY = y + row.y;
        const slot = row.input ?? row.output;
        if (
          slot !== undefined &&
          this.boundaryFocus?.side === bnode.side &&
          this.boundaryFocus.item === slot.portId
        ) {
          ctx.beginPath();
          ctx.roundRect(
            x + paint.focusInset,
            rowY + paint.focusInset,
            l.width - paint.focusInset * 2,
            row.height - paint.focusInset * 2,
            t.cornerRadius,
          );
          ctx.strokeStyle = t.colors.selection;
          ctx.lineWidth = screenAwareStroke(
            paint.focusStroke,
            scale,
            paint.focusStroke,
          );
          ctx.stroke();
        }
        if (
          slot?.regionUntil ||
          (slot?.regionIndex &&
            this.scene.boundaryNodes.some((node) =>
              node.layout.pins.some((pin) => pin.regionUntil),
            ))
        ) {
          this.drawRepeatControlIcon(
            ctx,
            slot.regionIndex ? "round" : "until",
            bnode.side === "inputs"
              ? x + t.padX + t.fontSize / 2
              : x + l.width - t.padX - t.fontSize / 2,
            rowY + row.height / 2,
          );
        }
        if (face !== undefined) continue;
        if (slot !== undefined)
          this.paintRowProblem(
            ctx,
            boundarySceneId(bnode.side),
            bnode.side === "inputs" ? slot.portId : outputRowKey(slot.portId),
            widgetChromeRect(
              x + t.padX,
              rowY,
              l.width - t.padX * 2,
              row.height,
              t.rowGeometry.fieldInsetY,
            ),
          );
        const dim = slot?.ghost === true;
        if (dim) ctx.globalAlpha = GHOST_ALPHA;
        if (row.input) {
          ctx.fillStyle = t.colors.label;
          paintPinLabel(
            ctx,
            t,
            fitText(ctx, row.input.label, t.nodeMinWidth),
            x + t.rowGeometry.portLabelInset,
            rowY + row.height / 2,
            "left",
          );
        }
        if (row.output) {
          ctx.fillStyle = t.colors.label;
          paintPinLabel(
            ctx,
            t,
            fitText(ctx, row.output.label, t.nodeMinWidth),
            x + l.width - t.rowGeometry.portLabelInset,
            rowY + row.height / 2,
            "right",
          );
        }
        if (dim) ctx.globalAlpha = 1;
      }
      ctx.textBaseline = "alphabetic";
    }

    // Pins. Ghost pins draw hollow; a legal boundary drop target gets the
    // same highlight ring as regular pins.
    for (const pin of l.pins) {
      if (
        !contentDetail &&
        l.rows.some(
          (row) =>
            row.kind === "editorSpace" &&
            pin.y >= row.y &&
            pin.y < row.y + row.height,
        )
      )
        continue;
      const { x: px, y: py } = edgePinPoint(
        t,
        pin.direction,
        pin.direction === "in" ? x : x + l.width,
        y + pin.y,
      );
      if (
        this.overlay.dropTargets?.has(boundaryTargetKey(bnode.side, pin.portId))
      ) {
        ctx.beginPath();
        ctx.arc(
          px,
          py,
          statusRingRadius(
            pinShapeOf(pin.type, pin.direction, Boolean(pin.acceptsList)),
            pinRadius,
            pinRadius,
          ),
          0,
          Math.PI * 2,
        );
        ctx.strokeStyle = t.colors.dropTarget;
        ctx.lineWidth = screenAwareStroke(
          STATUS_RING_STROKE_WIDTH,
          scale,
          STATUS_RING_STROKE_WIDTH,
        );
        ctx.stroke();
      }
      const pinColor = pinColorOf(t, pin.type);
      if (pin.ghost) {
        const shape = pinShapeOf(
          pin.type,
          pin.direction,
          Boolean(pin.acceptsList),
        );
        pinOutlinePath(ctx, shape, px, py, pinShapeRadius(shape, pinRadius));
        ctx.globalAlpha = GHOST_ALPHA;
        ctx.strokeStyle = pinColor;
        ctx.lineWidth = screenAwareStroke(
          canvasPaintTokens.pin.ghostStroke,
          scale,
          canvasPaintTokens.pin.ghostMinScreenStroke,
        );
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else {
        paintTypedPin(
          ctx,
          t,
          pin.type,
          px,
          py,
          scale,
          pin.maybeAbsent === true,
          pin.direction,
          pinRadius,
          Boolean(pin.acceptsList),
        );
      }
    }
  }
}

const hexRgb = (
  color: string,
): readonly [number, number, number] | undefined => {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (short)
    return [
      Number.parseInt(short[1]! + short[1]!, 16),
      Number.parseInt(short[2]! + short[2]!, 16),
      Number.parseInt(short[3]! + short[3]!, 16),
    ];
  const full = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  return full
    ? [
        Number.parseInt(full[1]!, 16),
        Number.parseInt(full[2]!, 16),
        Number.parseInt(full[3]!, 16),
      ]
    : undefined;
};

/** One opaque CSS color, so mode alpha applies exactly once to the region. */
const tintHex = (base: string, tint: string, amount: number): string => {
  const from = hexRgb(base);
  const to = hexRgb(tint);
  if (!from || !to) return amount >= 0.5 ? tint : base;
  const channel = (index: number) =>
    Math.round(from[index]! + (to[index]! - from[index]!) * amount)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`;
};

const ZERO_OFFSET = { dx: 0, dy: 0 } as const;

/** Culling slack for pins/rings that overhang an item's bounds (world units). */
const PIN_OVERHANG = canvasPaintTokens.node.pinOverhang;

/**
 * The flat-title look draws its title bar in the body's color, so a 1 px
 * rule in the title bar's last pixel row separates it from the rows. A
 * collapsed node has no rows below its title and gets no rule.
 */
function paintHeaderRule(
  ctx: CanvasRenderingContext2D,
  t: DesignTokens,
  x: number,
  y: number,
  width: number,
  headerHeight: number,
  height: number,
): void {
  if (t.nodeLook !== "flat-title" || height <= headerHeight) return;
  ctx.fillStyle = t.colors.nodeHeaderRule;
  const stroke = canvasPaintTokens.node.headerRuleStroke;
  ctx.fillRect(x, y + headerHeight - stroke, width, stroke);
}

/** Alpha applied to nodes/links outside a partial-execution scope preview. */
const SCOPE_DIM = canvasPaintTokens.opacity.scopeDim;

/** Fallback painter: the value takes priority over the name beyond three letters. */
export const defaultWidgetPainter: WidgetPainter = (args) => {
  const { ctx, row, value, x, y, width, rowHeight, tokens } = args;
  const paint = canvasPaintTokens.widget;
  ctx.fillStyle = tokens.colors.widgetBackground;
  ctx.beginPath();
  ctx.roundRect(
    x,
    y + tokens.rowGeometry.fieldInsetY,
    width,
    row.height - tokens.rowGeometry.fieldInsetY * 2,
    paint.radius,
  );
  ctx.fill();
  const lockReserve = row.readOnly
    ? paint.readOnlyMark.size + paint.readOnlyMark.gap
    : 0;
  const markReserve =
    lockReserve +
    (row.subgraphMark === undefined
      ? 0
      : paint.subgraphMark.size + paint.subgraphMark.gap);
  const marks = (left: number): void => {
    if (row.readOnly)
      paintToolboxIcon(
        ctx,
        "lock",
        left,
        y + (rowHeight - paint.readOnlyMark.size) / 2,
        paint.readOnlyMark.size,
        tokens.colors.label,
      );
    if (row.subgraphMark !== undefined)
      paintToolboxIcon(
        ctx,
        "subgraph",
        left + lockReserve,
        y + (rowHeight - paint.subgraphMark.size) / 2,
        paint.subgraphMark.size,
        tokens.colors.subgraphMark,
      );
  };
  if (args.companion !== undefined) {
    const words = companionWords(args.companion);
    const numeric =
      (row.spec.widgetType === "INT" || row.spec.widgetType === "FLOAT") &&
      row.viewId !== "core.integerColor";
    const field = widgetFieldBounds(
      width,
      rowHeight,
      numeric,
      words === undefined && row.controllerMode !== undefined,
      tokens.rowGeometry,
    );
    const valueLeft = paintCompanionValue(args) ?? x + field.right;
    ctx.fillStyle = tokens.colors.label;
    ctx.textAlign = "left";
    const labelLeft =
      x +
      (row.readOnly && numeric ? 0 : field.left) +
      (numeric && !row.readOnly
        ? tokens.rowGeometry.stepperLabelInset
        : paint.labelInset);
    paintCenteredText(
      ctx,
      fitWidgetLabel(
        args,
        valueLeft - paint.labelValueGap - labelLeft - markReserve,
      ),
      labelLeft + markReserve,
      y + rowHeight / 2,
      tokens.fontSize,
    );
    marks(labelLeft);
    return;
  }
  const text = formatWidgetDisplayValue(value, row.spec).split("\n")[0] ?? "";
  const controller =
    row.controllerMode !== undefined
      ? controllerChipRect(width, rowHeight, tokens.rowGeometry)
      : undefined;
  const valueRight =
    controller === undefined
      ? width - paint.labelInset
      : controllerChipTextRight(width, rowHeight, tokens.rowGeometry);
  const usable = Math.max(0, valueRight - paint.labelInset);
  const displayText = fitText(
    ctx,
    text,
    rowValueWidth(
      ctx,
      row.label,
      text,
      usable - markReserve - paint.labelValueGap,
    ),
  );
  const labelWidth = Math.max(
    0,
    usable - markReserve - measureWidth(ctx, displayText) - paint.labelValueGap,
  );
  ctx.fillStyle = tokens.colors.label;
  ctx.textAlign = "left";
  paintCenteredText(
    ctx,
    fitWidgetLabel(args, labelWidth),
    x + paint.labelInset + markReserve,
    y + rowHeight / 2,
    tokens.fontSize,
  );
  marks(x + paint.labelInset);
  ctx.fillStyle = tokens.colors.value;
  ctx.textAlign = "right";
  const textRight = x + valueRight;
  const textY = y + rowHeight / 2;
  paintCenteredText(ctx, displayText, textRight, textY, tokens.fontSize);
  if (args.connected)
    paintStaleValueStrikethrough(
      ctx,
      displayText,
      textRight,
      textY,
      "right",
      tokens.colors.value,
    );
  ctx.textAlign = "left";
};

/** Cross out a dormant stored value whose connected input has no preview. */
export function paintStaleValueStrikethrough(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  align: "left" | "right",
  color: string,
): void {
  if (text.length === 0) return;
  const width = measureWidth(ctx, text);
  const left = align === "right" ? x - width : x;
  const right = align === "right" ? x : x + width;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = canvasPaintTokens.widget.staleValueStroke;
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(right, y);
  ctx.stroke();
  ctx.restore();
}

/** A color with opacity: `#rgba` or `#rrggbbaa` short of fully opaque. */
function hasOpacity(color: string): boolean {
  const alpha = /^#(?:[\da-f]{3}([\da-f])|[\da-f]{6}([\da-f]{2}))$/i.exec(
    color,
  );
  return alpha !== null && !/^f+$/i.test(alpha[1] ?? alpha[2]!);
}

/** The square of a color directly before its code; opacity shows over a checker pattern, and an edge inside it keeps white and black squares visible. */
export function paintValueSwatch(
  ctx: CanvasRenderingContext2D,
  color: string,
  left: number,
  top: number,
  tokens: DesignTokens,
): void {
  const { size, radius, checkerCell, edge } =
    canvasPaintTokens.widget.valueSwatch;
  // Whole pixels keep the square's edges and checker cells sharp.
  left = Math.round(left);
  top = Math.round(top);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(left, top, size, size, radius);
  ctx.clip();
  if (hasOpacity(color)) {
    ctx.fillStyle = tokens.colors.swatchCheckerAlt;
    ctx.fillRect(left, top, size, size);
    ctx.fillStyle = tokens.colors.swatchChecker;
    let rowStartsDark = true;
    for (let cellTop = top; cellTop < top + size; cellTop += checkerCell) {
      let dark = rowStartsDark;
      for (
        let cellLeft = left;
        cellLeft < left + size;
        cellLeft += checkerCell
      ) {
        if (dark) ctx.fillRect(cellLeft, cellTop, checkerCell, checkerCell);
        dark = !dark;
      }
      rowStartsDark = !rowStartsDark;
    }
  }
  ctx.fillStyle = color;
  ctx.fillRect(left, top, size, size);
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = tokens.colors.swatchEdge;
  ctx.lineWidth = edge;
  ctx.beginPath();
  ctx.roundRect(
    left + edge / 2,
    top + edge / 2,
    size - edge,
    size - edge,
    Math.max(0, radius - edge / 2),
  );
  ctx.stroke();
  ctx.restore();
}

/**
 * Whether a cut text still says more than `count` would: the part of it
 * left before the ellipsis is at least as wide as the count.
 */
function cutSaysMore(
  ctx: CanvasRenderingContext2D,
  cut: string,
  whole: string,
  count: string,
): boolean {
  if (cut === whole) return true;
  const kept = cut.endsWith("...") ? cut.slice(0, -"...".length) : cut;
  return measureWidth(ctx, kept) >= measureWidth(ctx, count);
}

/**
 * As many of `items` as fit in `maxWidth`, separated by a comma and a space,
 * then "+N" for the rest. When none fits whole the first is cut, unless
 * what is left of it is narrower than `count`, which then stands alone.
 */
export function fitItems(
  ctx: CanvasRenderingContext2D,
  items: readonly string[],
  maxWidth: number,
  count?: string,
  fileNames = false,
): string {
  const more = (shown: number) =>
    shown < items.length ? ` +${items.length - shown}` : "";
  // Items past the row's width cannot fit, so the search starts below them.
  let candidate = 0;
  for (
    let used = 0;
    candidate < items.length && used <= maxWidth;
    candidate++
  ) {
    used +=
      measureWidth(ctx, items[candidate]!) +
      (candidate > 0 ? measureWidth(ctx, ", ") : 0);
  }
  for (let shown = candidate; shown >= 1; shown--) {
    const text = items.slice(0, shown).join(", ") + more(shown);
    if (measureWidth(ctx, text) <= maxWidth) return text;
  }
  const first = items[0] ?? "";
  const cut = (fileNames ? fitFileName : fitText)(
    ctx,
    first,
    Math.max(0, maxWidth - measureWidth(ctx, more(1))),
  );
  return count === undefined || cutSaysMore(ctx, cut, first, count)
    ? cut + more(1)
    : fitText(ctx, count, maxWidth);
}

/**
 * A row's value summary as its view draws it, with what the view allows the
 * painter to do when the whole text does not fit.
 */
export interface SummaryFit {
  readonly text: string;
  /** File names keep their beginning and extension instead of an end ellipsis. */
  readonly fileNames?: boolean;
  /** Shown as many as fit, then "+N" for the rest. */
  readonly items?: readonly string[];
  /** One picture per name, with null reserving its space while it loads. */
  readonly thumbnails?: readonly (CanvasImageSource | null | undefined)[];
  /** Kept whole at the end of `text` while the rest of it is cut. */
  readonly suffix?: string;
  /** Shown alone when too little of the text or of the first item would remain. */
  readonly count?: string;
  /** Shorter forms of `text`, tried in order; the last is cut if none fits. */
  readonly shorter?: readonly string[];
}

/** Choose a longer readout only when it fits beside the whole field name. */
export function rowSummary(
  ctx: CanvasRenderingContext2D,
  summary: SummaryFit,
  besideName: number,
): SummaryFit {
  if (
    measureWidth(ctx, summary.text) +
      summaryThumbnailReserve(ctx, summary.thumbnails) <=
    Math.floor(besideName)
  )
    return summary;
  if (summary.shorter !== undefined) {
    return {
      text:
        summary.shorter.find(
          (form) => measureWidth(ctx, form) <= Math.floor(besideName),
        ) ??
        summary.shorter.at(-1) ??
        summary.text,
    };
  }
  if (summary.count !== undefined) {
    const parts = fitSummaryParts(ctx, summary, besideName);
    if (
      parts.every((part) => !part.text.includes("...")) &&
      summaryPartsWidth(ctx, parts) <= besideName
    ) {
      // Whole list items followed by a remaining count are already a short form.
      const text = parts
        .map((part) => (part.separator ?? "") + part.text)
        .join("");
      if (parts.every((part) => part.thumbnail === undefined)) return { text };
      const items = parts.slice(0, -1);
      return {
        text,
        items: items.map(
          (part, index) =>
            part.text + (index === items.length - 1 ? parts.at(-1)!.text : ""),
        ),
        thumbnails: items.map((part) => part.thumbnail),
      };
    }
    return { text: summary.count };
  }
  return summary;
}

/** The text of `summary` that fits in `maxWidth`. */
export function fitSummary(
  ctx: CanvasRenderingContext2D,
  summary: SummaryFit,
  maxWidth: number,
): string {
  const { text, suffix, count } = summary;
  if (summary.items !== undefined)
    return fitItems(ctx, summary.items, maxWidth, count, summary.fileNames);
  if (summary.fileNames) return fitFileName(ctx, text, maxWidth);
  if (fitText(ctx, text, maxWidth) === text) return text;
  for (const form of summary.shorter ?? []) {
    if (fitText(ctx, form, maxWidth) === form) return form;
  }
  if (suffix !== undefined && suffix !== "" && text.endsWith(suffix)) {
    const lead = text.slice(0, -suffix.length);
    const cut = fitText(
      ctx,
      lead,
      Math.max(0, maxWidth - measureWidth(ctx, suffix)),
    );
    if (count === undefined || cutSaysMore(ctx, cut, lead, count))
      return cut + suffix;
  }
  if (count !== undefined && suffix !== undefined)
    return fitText(ctx, count, maxWidth);
  return fitText(ctx, summary.shorter?.at(-1) ?? text, maxWidth);
}

interface SummaryPart {
  readonly text: string;
  readonly separator?: string;
  readonly thumbnail?: CanvasImageSource | null;
}

/** Extra width pictures add to a summary whose names are joined with comma-space. */
export function summaryThumbnailReserve(
  ctx: CanvasRenderingContext2D,
  thumbnails: SummaryFit["thumbnails"],
): number {
  const { size, fileNameGap, entryGap } =
    canvasPaintTokens.widget.valueThumbnail;
  return (
    thumbnails?.reduce(
      (width, picture, index) =>
        width +
        (picture === undefined
          ? 0
          : size +
            fileNameGap +
            (index > 0 ? entryGap - measureWidth(ctx, " ") : 0)),
      0,
    ) ?? 0
  );
}

/** Fit names and their pictures together; a count stands alone without a picture. */
export function fitSummaryParts(
  ctx: CanvasRenderingContext2D,
  summary: SummaryFit,
  maxWidth: number,
): readonly SummaryPart[] {
  if (summary.thumbnails === undefined)
    return [{ text: fitSummary(ctx, summary, maxWidth) }];
  const items = summary.items ?? [summary.text];
  const { size, fileNameGap, entryGap } =
    canvasPaintTokens.widget.valueThumbnail;
  const reserve = size + fileNameGap;
  const more = (shown: number) =>
    shown < items.length ? ` +${items.length - shown}` : "";
  const parts = (shown: number, first?: string): SummaryPart[] => [
    ...items.slice(0, shown).map((name, index) => ({
      text: first ?? name,
      ...(index > 0 ? { separator: ", " } : {}),
      ...(summary.thumbnails![index] !== undefined
        ? { thumbnail: summary.thumbnails![index]! }
        : {}),
    })),
    { text: more(shown) },
  ];
  let width = 0;
  let shown = 0;
  for (let index = 0; index < items.length; index++) {
    const pictured = summary.thumbnails[index] !== undefined;
    width +=
      measureWidth(ctx, items[index]!) +
      (index > 0
        ? pictured
          ? measureWidth(ctx, ",") + entryGap
          : measureWidth(ctx, ", ")
        : 0) +
      (summary.thumbnails[index] !== undefined ? reserve : 0);
    if (width + measureWidth(ctx, more(index + 1)) <= maxWidth)
      shown = index + 1;
    if (width > maxWidth) break;
  }
  if (shown > 0) return parts(shown);
  const first = items[0] ?? "";
  const cut = (summary.fileNames ? fitFileName : fitText)(
    ctx,
    first,
    Math.max(
      0,
      maxWidth -
        measureWidth(ctx, more(1)) -
        (summary.thumbnails[0] !== undefined ? reserve : 0),
    ),
  );
  if (
    summary.count !== undefined &&
    !cutSaysMore(ctx, cut, first, summary.count)
  )
    return [{ text: fitText(ctx, summary.count, maxWidth) }];
  return cut === ""
    ? [{ text: fitText(ctx, summary.count ?? "", maxWidth) }]
    : parts(1, cut);
}

export function summaryPartsWidth(
  ctx: CanvasRenderingContext2D,
  parts: readonly SummaryPart[],
): number {
  return parts.reduce(
    (width, part) =>
      width +
      measureWidth(ctx, (part.separator ?? "") + part.text) +
      (part.thumbnail !== undefined
        ? canvasPaintTokens.widget.valueThumbnail.size +
          canvasPaintTokens.widget.valueThumbnail.fileNameGap +
          (part.separator !== undefined
            ? canvasPaintTokens.widget.valueThumbnail.entryGap -
              measureWidth(ctx, " ")
            : 0)
        : 0),
    0,
  );
}

/** Right-aligned value text, with a picture directly before each name that survived fitting. */
export function paintSummaryParts(
  ctx: CanvasRenderingContext2D,
  parts: readonly SummaryPart[],
  right: number,
  y: number,
  tokens: DesignTokens,
  paintThumbnail?: WidgetPaintArgs["paintThumbnail"],
): void {
  let left = right - summaryPartsWidth(ctx, parts);
  const align = ctx.textAlign;
  if (parts.every((part) => part.thumbnail === undefined)) {
    ctx.textAlign = "right";
    paintCenteredText(
      ctx,
      parts.map((part) => (part.separator ?? "") + part.text).join(""),
      right,
      y,
      tokens.fontSize,
    );
    ctx.textAlign = align;
    return;
  }
  ctx.textAlign = "left";
  for (const part of parts) {
    // The separator belongs before the next picture, not between that picture and its name.
    const separator = part.separator ?? "";
    if (separator !== "") {
      paintCenteredText(ctx, separator, left, y, tokens.fontSize);
      left += measureWidth(ctx, separator);
    }
    if (part.thumbnail !== undefined) {
      const { size, radius, fileNameGap, entryGap } =
        canvasPaintTokens.widget.valueThumbnail;
      if (part.separator !== undefined)
        left += entryGap - measureWidth(ctx, " ");
      const top = Math.round(y - size / 2);
      if (part.thumbnail !== null && paintThumbnail !== undefined) {
        paintThumbnail(
          part.thumbnail,
          { x: Math.round(left), y: top, width: size, height: size },
          radius,
        );
      } else {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(Math.round(left), top, size, size, radius);
        if (part.thumbnail === null) {
          ctx.strokeStyle = tokens.colors.nodeIdleOutline;
          ctx.stroke();
        } else {
          ctx.clip();
          paintContainedImage(ctx, part.thumbnail, {
            x: Math.round(left),
            y: top,
            width: size,
            height: size,
          });
        }
        ctx.restore();
      }
      left += size + fileNameGap;
    }
    if (part.text !== "")
      paintCenteredText(ctx, part.text, left, y, tokens.fontSize);
    left += measureWidth(ctx, part.text);
  }
  ctx.textAlign = align;
}

/**
 * The text a row's own view shows for a value, with the color square before
 * it or the list items it fits.
 */
export interface CompanionSummary extends SummaryFit {
  readonly swatch?: string;
}

/**
 * Draw a companion (propagated) value into a widget row whose chrome+label
 * are already painted: italic, companion color, right-aligned - the shared
 * "this is what flows in, not what you stored" style for every widget kind.
 * Stale/unproven companions use their own semantic color and dotted
 * underline. Full text opacity preserves AA contrast and the underline keeps
 * the state distinguishable without color. `summary`, when given, is the
 * text the row's own view shows for the value, used instead of its code.
 */
export function paintCompanionValue(
  {
    ctx,
    row,
    companion,
    companionAlpha,
    x,
    y,
    width,
    rowHeight,
    tokens,
    paintThumbnail,
  }: WidgetPaintArgs,
  summary?: CompanionSummary,
  bounds?: { readonly left: number; readonly right: number },
): number | undefined {
  if (companion === undefined) return;
  const prevFont = ctx.font;
  const prevAlpha = ctx.globalAlpha;
  const words = companionWords(companion);
  const numeric =
    (row.spec.widgetType === "INT" || row.spec.widgetType === "FLOAT") &&
    row.viewId !== "core.integerColor";
  const text =
    words ??
    (numeric
      ? formatWidgetDisplayValue(companion.value, row.spec)
      : (summary?.text ??
        formatReadOnlyWidgetValue(companion.value, row.spec).split("\n")[0] ??
        ""));
  const swatch = summary?.swatch;
  const swatchReserve =
    swatch === undefined
      ? 0
      : canvasPaintTokens.widget.valueSwatch.size +
        canvasPaintTokens.widget.valueSwatch.gap;
  const field =
    bounds ??
    widgetFieldBounds(
      width,
      rowHeight,
      numeric,
      words === undefined && row.controllerMode !== undefined,
      tokens.rowGeometry,
    );
  // The subgraph mark before the name widens the name's share, as the painter lays it out.
  const mark =
    (row.subgraphMark === undefined
      ? 0
      : canvasPaintTokens.widget.subgraphMark.size +
        canvasPaintTokens.widget.subgraphMark.gap) +
    (row.readOnly
      ? canvasPaintTokens.widget.readOnlyMark.size +
        canvasPaintTokens.widget.readOnlyMark.gap
      : 0);
  const nameWidth = Math.ceil(measureWidth(ctx, row.label));
  const labelFloor = rowLabelFloor(ctx, row.label);
  const valueFont =
    words === undefined &&
    summary !== undefined &&
    (row.viewId === "core.color" || swatch !== undefined)
      ? `${tokens.fontSize}px ${tokens.fontMono}`
      : prevFont;
  ctx.font = valueFont;
  const nameInset = numeric
    ? tokens.rowGeometry.stepperLabelInset
    : canvasPaintTokens.widget.labelInset;
  const available =
    field.right -
    field.left -
    mark -
    nameInset -
    canvasPaintTokens.widget.labelValueGap -
    swatchReserve;
  const unproven =
    companion.state === "stale" ||
    (companion.state === undefined && companion.stale === true);
  // No value arrives: quiet upright words, never the italic of a value.
  const color =
    words !== undefined
      ? tokens.colors.label
      : unproven
        ? tokens.colors.companionUnproven
        : tokens.colors.companionValue;
  if (words === undefined) ctx.font = `italic ${valueFont}`;
  const selected =
    summary === undefined
      ? undefined
      : rowSummary(ctx, summary, Math.max(0, available - nameWidth));
  const availableWidth =
    row.viewId === "core.asset"
      ? Math.max(0, available - nameWidth)
      : rowValueWidth(
          ctx,
          row.label,
          selected?.text ?? text,
          available,
          nameWidth,
          labelFloor,
        );
  ctx.globalAlpha = companionAlpha ?? prevAlpha;
  const textY = y + rowHeight / 2;
  const textRight = x + field.right;
  const parts =
    selected === undefined
      ? [{ text: fitText(ctx, text, availableWidth) }]
      : fitSummaryParts(ctx, selected, availableWidth);
  const displayWidth = summaryPartsWidth(ctx, parts);
  ctx.fillStyle = color;
  paintSummaryParts(ctx, parts, textRight, textY, tokens, paintThumbnail);
  if (swatch !== undefined) {
    const { size, gap } = canvasPaintTokens.widget.valueSwatch;
    paintValueSwatch(
      ctx,
      swatch,
      textRight - displayWidth - gap - size,
      textY - size / 2,
      tokens,
    );
  }
  if (unproven && displayWidth > 0) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = canvasPaintTokens.widget.companion.stroke;
    ctx.setLineDash([...canvasPaintTokens.dash.companionUnderline]);
    ctx.beginPath();
    ctx.moveTo(
      textRight - displayWidth,
      textY + canvasPaintTokens.widget.companion.underlineOffset,
    );
    ctx.lineTo(
      x + field.right,
      textY + canvasPaintTokens.widget.companion.underlineOffset,
    );
    ctx.stroke();
    ctx.restore();
  }
  ctx.textAlign = "left";
  ctx.font = prevFont;
  ctx.globalAlpha = prevAlpha;
  return textRight - displayWidth - swatchReserve;
}
