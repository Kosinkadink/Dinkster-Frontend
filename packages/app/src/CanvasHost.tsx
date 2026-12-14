/**
 * Canvas host: owns the framework-free CanvasRenderer + InteractionController.
 * Solid provides the mount point, change propagation, and the DOM widget
 * editor overlay; rendering and gesture handling never touch the framework.
 *
 * Data flow: gestures -> commands -> DocumentStore -> document signal ->
 * scene rebuild -> renderer. Ephemeral state (selection, drag offsets, ghost
 * links) lives in the controller/renderer overlay, never in the document.
 */

import {
  batch,
  createEffect,
  createMemo,
  createSignal as createSolidSignal,
  mapArray,
  on,
  onCleanup,
  onMount,
  Show,
  For,
  Index,
  Switch,
  Match,
  untrack,
  type JSX,
} from "solid-js";
import {
  classifyLibraryChange,
  fetchRequest,
  type ExecutionLogEntry,
  type ExecutionState,
  type LookupClient,
  type PreviewData,
} from "@dinkster/client";
import { engineMountSettingsRead } from "./engine-reads.js";
import {
  autoSpecialization,
  frameCrossing,
  buildScene,
  groupItemGeometry,
  GROUP_HEADER_HEIGHT,
  boundarySceneId,
  CanvasRenderer,
  canvasColorsForTheme,
  canvasTypePaintForTheme,
  canvasPaintTokens,
  createRegistryPainter,
  widgetValueText,
  defaultTokens,
  presentedType,
  sceneEndId,
  netNameRect,
  hitTest,
  hoveredNodeAt,
  InteractionController,
  commandForScene,
  linkDropDestination,
  placementDestination,
  frameInsertionGrowthCommands,
  frameShellInsertionCommand,
  boundaryFieldNode,
  nodesInGroup,
  partialExecutionButtons,
  splitPreviewRect,
  pictureCaptionControls,
  previewCaptionParts,
  toolboxButton,
  toolboxSeparator,
  updateSceneNodePositions,
  retainFrameSceneInput,
  memberAt,
  memberRemovalAt,
  rowSideEdges,
  IN_NODE_EDITORS,
  type Hit,
  type GhostLink,
  type PlacementGhost,
  type LinkDoubleClickContext,
  type LinkDropContext,
  type WireDropPin,
  type CompanionDisplay,
  type CompanionMap,
  type EditorSummaryMap,
  type PresenceActor,
  type StoredValueRow,
  type LayoutRow,
  layoutNode,
  withPreviewRegion,
  type NodeLayout,
  projectNodeLayoutWidth,
  type ReplacementSocket,
  type Scene,
  type SceneLinkEnd,
  type SceneNetStub,
  type SceneNode,
  type ScopeHighlight,
  type ToolboxRow,
  type ToolboxButtonRect,
  type TextMeasurer,
  type WheelNavigationMode,
  type WidgetMeasure,
  type NodePreview,
  type NodeValueContent,
  type NodeValueRegion,
  type OccurrenceLinkIntention,
  type OccurrenceMutationPlanner,
  type ButtonPaint,
  type ButtonPaintMap,
  type NodeBadge,
  BUTTON_CANCEL_ZONE,
  outputRowKey,
  problemBoxPlacement,
} from "@dinkster/canvas";
import { resultBadge } from "./data-lens.js";
import { executionAtIterations } from "./region-iteration.js";
import {
  buttonKey,
  createButtonPresses,
  type ButtonBox,
  type ButtonPlace,
  type ButtonState,
} from "./button-presses.js";
import {
  ButtonAskForm,
  ButtonBoxView,
  ButtonLinkConfirm,
  type ScreenRect,
} from "./ButtonOverlays.js";
import { canvasMeasures } from "./canvas-measures.js";
import { inspectBoardMediaMetadata } from "./board-media.js";
import { VideoPreview } from "./VideoPreview.js";
import {
  fileVideoInspection,
  videoInspectionOf,
  type VideoPlaybackState,
  type VideoPreferences,
} from "./video-preview.js";
import { AudioTransport } from "./AudioTransport.js";
import { PreviewDownload } from "./PreviewDownload.js";
import {
  ExecutedImageViewer,
  executionOutputProvenance,
  type ExecutionOutputProvenance,
} from "./ExecutedImageViewer.js";
import type { ExecutedImage } from "./executed-image-inventory.js";
import { placeFloatingSurface } from "@dinkster/core/floating-surface";
import {
  colorFieldHasOpacity,
  colorKind,
  isCurveValue,
  isProjectDefaultTarget,
  isSaveTarget,
  resolveColorText,
  saveTargetDraft,
  type CurveValue,
} from "@dinkster/widgets";
import {
  copyText,
  CanvasColorArriving,
  CanvasEditorNote,
  CanvasEditorSpace,
  CanvasFileCopy,
  CanvasItemStrip,
  CanvasRegionsPicture,
  CanvasRowAbsence,
  CanvasSeedModeIcon,
  canvasSideText,
  createProductMenuPresence,
  retainedPageValue,
  retainPageValue,
  ProductCanvasHint,
  ProductConfirmationDialog,
  ProductCopyButton,
  ProductDisclosure,
  ProductLoading,
  ProductPanelMessage,
  ProductPath,
  ProductPointerChoice,
  ProductRefusal,
  ProductSecretDialog,
  ProductScrollbar,
  ProductTooltip,
  type CanvasCropBox,
} from "@dinkster/ui";
import { secretNamesRead } from "./secret-names.js";
import {
  activeLocale,
  coreCommandRegistry,
  createTransactionBuilder,
  executeCommand,
  defaultValuesOf,
  initialValuesOf,
  formatByteProgress,
  formatByteSize,
  hasKnownLinkDropAnchorType,
  typeProblemWords,
  admittedInputType,
  catalogTypesCompatible,
  cardinalityOf,
  normalizedComboOptions,
  typesCompatible,
  initialGroupMembership,
  remapGroupMembership,
  buildRerouteIndex,
  portRefKey,
  initialDynamicStateOf,
  ruleProblemRefs,
  documentResolver,
  documentNodeResolver,
  elaborateInterface,
  primitiveForField,
  primitiveOf,
  valueKeyOf,
  elabOutputsOf,
  effectiveOccurrenceTopology,
  effectiveWidgetDefault,
  parseTypedLiteralWire,
  elabInputsOf,
  lookupAnswerFits,
  lookupSitesOf,
  formatReadOnlyWidgetValue,
  flattenShellRefusalDiagnostic,
  scopeClosure,
  parseOccurrenceKey,
  asPortId,
  asNodeId,
  subgraphDefIdOf,
  graphAtInstancePath,
  diag,
  occurrenceDynamicView,
  occurrencesForView,
  autoConnectTarget,
  canonicalJson,
  semanticDesignTokens,
  occurrenceKey,
  jsonSameValue,
  canonicalTypeIdOf,
  messageName,
  nodeSearchFields,
  searchVisibilityOf,
  isAssetWidgetInput,
  isComboWidgetInput,
  isPortEndpoint,
  planOccurrenceLinkMutation,
  samePortRef,
  sameEndpoint,
  serializeSelection,
  serializeSurfaceSelections,
  exposedParameters,
  exposedKey,
  exposedPreviews,
  exposedPreviewKey,
  type AskRequest,
  type AssetRef,
  type CommandInvocation,
  type CommandOutcome,
  type ControllerMode,
  type AutomaticState,
  type Diagnostic,
  type EditorSizing,
  type ElaboratedInterface,
  type EffectiveLink,
  type ExternalIncomingStub,
  type ExecutionScope,
  type GraphDef,
  type Json,
  type JsonObject,
  type MenuContext,
  type MenuActionItem,
  type MenuTarget,
  type ResolvedMenuGroup,
  type NodeSchema,
  type NodeData,
  type CompanionSourceMap,
  type ResolvedGeometryItem,
  type ViewBookmark,
  type WidgetSpec,
  type WidgetView,
  type WorkflowDocument,
  type TypeExpr,
  type TypeAcceptance,
  widgetRepresentationChoices,
} from "@dinkster/core";
import {
  ArrowDownToLine,
  ChevronLeft,
  ChevronRight,
  CopyPlus,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Images,
  Maximize2,
  Pause,
  Play,
  Plus,
  Rotate3d,
  Workflow,
} from "lucide-solid";
import Snowflake from "lucide-solid/icons/snowflake";
import TriangleAlert from "lucide-solid/icons/triangle-alert";
import X from "lucide-solid/icons/x";
import { ControllerModeMenu } from "./ControllerModeMenu.js";
import {
  executionProgress,
  executionStatusLabel,
} from "./ExecutionActivityCard.js";
import { runClock } from "./execution-activity.js";
import {
  controllerAdvancementPlan,
  currentGraphId,
  diagnosticFocusPlan,
  EMPTY_CANVAS_SELECTION,
  isReadOnlyTab,
  pushGraph,
  restoreNavigation,
  toggledSelectionCollapsed,
  toggledSelectionMode,
  truncateGraphStack,
  viewInstancePath,
  BLUEPRINT_LABEL,
  LIBRARY_SCOPE,
  type AppState,
  type Backend,
  type CanvasBridge,
  type CanvasSelectionSnapshot,
  type Tab,
} from "./app-state.js";
import {
  LookupDemand,
  lookupAnswersOf,
  rowListLookupOf,
} from "./lookup-demand.js";
import { provideRowListLookups } from "./editors/InRowListEditor.js";
import type { RowLookups } from "./WidgetEditorController.js";
import { panelDockZone, setPanelOpen } from "./panel-location.js";
import {
  actorColor,
  actorLabel,
  PresenceProjector,
  type PresenceChannel,
  type PresenceLinkDrag,
} from "./collab-presence.js";
import {
  lastRunListCountChoices,
  lastRunListCounts,
  liveExactnessFor,
} from "./companion-display.js";
import {
  drawnAnewInputs,
  RunStandingMemory,
  runStandingFor,
} from "./run-problem-standing.js";
import { createGlslMirrorRunner } from "./mirror-glsl-runner.js";
import { createMirrorImageEstimator } from "./mirror-image-previews.js";
import {
  assetRowThumbnails,
  createPreviewLoader,
  validateBrowserMediaRendition,
  watchInputPreviewAvailability,
  type NodePreviewStripItem,
  type PreviewSource,
} from "./node-previews.js";
import {
  anyKindPreviewOutput,
  copyTextOf,
  regionMaskPicture,
} from "./value-preview.js";
import { ProductSlider } from "@dinkster/ui";
import {
  inRowValueKept,
  tabDocumentUnchanged,
  widgetEditorAnchorAlive,
  widgetEditorTarget,
} from "./widget-editor-anchor.js";
import { createAssetFieldImports } from "./asset-field-imports.js";
import {
  RowFocusOverlay,
  type RowFocusState,
  type RowRepresentation,
} from "./editors/RowFocusOverlay.js";
import type { RowBox } from "./editors/row-placement.js";
import type {
  ExecutedImagePreview,
  SceneOverlayModel,
} from "./scene-overlays.js";
import {
  applyNodeDecorations,
  deriveSceneOverlays,
  lastRunAutomaticDiagnostics,
  retainProvenExecution,
  withRecordedAutomaticValues,
  type SelectedInputPreview,
} from "./scene-overlays.js";
import {
  WORKFLOW_PRIORITY_DISPLAYED_SCENE,
  WORKFLOW_PRIORITY_OTHER_SCENES,
  WORKFLOW_PRIORITY_READERS,
} from "./workflow-thread.js";
import {
  sameExecutionDocument,
  WorkflowViewWorker,
} from "./workflow-view-worker.js";
import {
  usedSchemasForDocument,
  usedSchemasForMap,
} from "./workflow-worker-snapshot.js";
import {
  workflowScenes as buildWorkflowScenes,
  type WorkflowScenesInput,
} from "./workflow-scenes.js";
import { receiveWorkflowScenes } from "./workflow-scene-transfer.js";
import {
  canRetainCompanionDisplay,
  displayCompanionSources,
} from "./display-companion-sources.js";
import {
  compilerProblemMessage,
  composeCanvasProblemDiagnostics,
  deriveProblemProjection,
  deriveProblemProjectionKept,
  type KeptProblemProjection,
  executionProblemDiagnostics,
  problemDisplay,
  type NodeProblemKind,
  type NodeProblemMap,
} from "./problem-display.js";
import {
  problemBoxLines,
  problemBoxRows,
  runtimeProblemBoxLines,
  type ProblemBoxLine,
} from "./problem-box.js";
import { NodeProblemBox } from "./NodeProblemBox.js";
import { wireDescription } from "./wire-description.js";
import {
  BlueprintBodyCache,
  blueprintFailureDiagnostic,
  fetchSavedBlueprintBody,
  insertBlueprintIntoTab,
  listSavedBlueprints,
  type SavedBlueprint,
} from "./blueprints.js";
import { pasteClipboardIntoTab } from "./clipboard-paste.js";
import { pastedImageName, readClipboardImage } from "./clipboard-image.js";
import { pendingClipboardText, writeClipboardText } from "./clipboard-text.js";
import { useAppMessage } from "./locale.js";
import {
  showInactiveKindNotices,
  showUnusedPinNotices,
} from "./unused-pin-notices.js";
import { useSignal } from "./solid-adapter.js";
import { catalogNodeKey, runSearchAction } from "./universal-search.js";
import { isNativeTextScopeTarget, shortcutSuppressed } from "./settings.js";
import {
  bookmarkJumpMode,
  bookmarkJumpPlan,
  bookmarkMarkerWorldPoint,
  bookmarkSaveMode,
  bookmarkViewFromViewport,
  bookmarkViewportForView,
  createCameraAnimator,
  viewportCenteredOnNode,
  type BookmarkJumpPlan,
} from "./bookmark-camera.js";
import { Icon } from "./Icon.js";
import {
  cornerMenuMaxHeight,
  setupMinimap,
  type MinimapMarker,
} from "./minimap.js";
import {
  CanvasCornerControls,
  CanvasGraphPath,
  MINIMAP_SWITCHES,
  type CanvasCornerMenu,
} from "./CanvasChrome.js";
import {
  NodePalette,
  type PaletteAnchor,
  type PaletteEntry,
} from "./NodePalette.js";
import {
  replacementSearchRequirements,
  replacementSelectionInvocation,
  replacementSlotMappings,
} from "./replacement-selection.js";
import { fileRowLiteralType } from "@dinkster/core";
import { NodeCatalogRecovery } from "./NodeCatalogRecovery.js";
import { ProductCascadingMenu } from "@dinkster/ui";
import {
  ancestorPromotionMenuGroup,
  canvasMenuContext,
  carriedPairMenuGroup,
  curveHistogramMenuGroup,
  memberRemovalInvocation,
  menuFlat,
  menuTargetOf,
  previewCapabilityOf,
  regionControlMenuGroup,
  resolveNodeMenuGroups,
  selectionGroupInvocation,
  selectionLifecycleMenuGroups,
  selectionOnSurface,
  selectionSurfaces,
  widgetMenuTarget,
  widgetRepresentationAddress,
  widgetRepresentationMenuGroup,
  type MenuAnchor,
} from "./menu-target.js";
import { BadgePopover, type BadgeAnchor } from "./BadgePopover.js";
import { NamePrompt } from "./NamePrompt.js";
import {
  nodeHeaderTooltipImmediate,
  type TooltipController,
} from "./tooltips.js";
import { deprecationBadgeInfo, subgraphBadgeInfo } from "./badge-info.js";
import {
  isInNodeTextEditor,
  unresolvedAssetBasename,
  WidgetEditor,
  withMaterializeFrames,
  type EditorTarget,
  type WidgetEditorState,
} from "./WidgetEditor.js";
import { widgetInputValueCommand } from "./widget-editor-command.js";
import { assetQuickListAllowed } from "./editors/AssetQuickList.js";
import { GLSL_EDITOR_KIND, type EditorHostContext } from "./editors.js";
import {
  commitExtract,
  extractInvocation,
  flattenInvocation,
  hasExtractSelection,
  isFlattenSelection,
  repeatExtractInvocation,
  type LifecycleSelectionSnapshot,
} from "./subgraph-lifecycle.js";
import {
  classifyDroppedFile,
  dropFolderLoader,
  dropLoader,
  dropLoaderInvocation,
  watchFileDropGraphOwner,
  type DropLoader,
} from "./file-drop.js";
import {
  ASSET_DRAG_TYPE,
  activeAssetDrag,
  readAssetDrag,
} from "./asset-browser/drag.js";
import { importAssetFile } from "./asset-browser/import-file.js";
import { failureMessage } from "./request-failure.js";
import {
  assetUploadPolicy,
  mediaAcceptsFile,
  mediaKindForAccept,
} from "./asset-browser/helpers.js";
import { firstAssetFile } from "./asset-browser/mountAssetSource.js";
import { firstModelFile } from "./asset-browser/model-inventory.js";
import { assetSort } from "./asset-browser/control-bar.js";
import {
  desktopFileBridge,
  FileImportError,
  resolveDroppedAsset,
} from "./desktop-bridge.js";
import { activeProjectId } from "./projects.js";
import {
  palettePreviewLayout,
  placementSchemaKey,
} from "./palette-node-preview.js";
import { ProductButton } from "./ProductControls.js";
import { ProductNumberInput } from "@dinkster/ui";
import { ProductEmptyState } from "./ProductSurfaces.js";
import {
  CanvasSemanticNavigator,
  buildCanvasSemanticItems,
  type CanvasSemanticItem,
  type CanvasSemanticSource,
  type CanvasSemanticTarget,
} from "./CanvasSemanticNavigator.js";
import {
  AudioRecordSpace,
  CAMERA_ANGLE_PARTS,
  CameraAngleSpace,
  createAudioRecorders,
  CurveSpace,
  editorSpaceItems,
  latestCurveHistogram,
  NodeEditorSpaceOverlay,
  SaveTargetSpace,
  WebcamSpace,
  wiredEditorSummaries,
  type EditorSpaceItem,
  type EditorWires,
} from "./InNodeEditorSpaces.js";
import { Load3dSpace } from "./InNodeLoad3dSpace.js";
import { ImageCompareSpace } from "./InNodeImageCompareSpace.js";
import { videoFramesEdit } from "./video-frames.js";
import {
  openVideoFramesPicture,
  VideoFramesSpace,
} from "./InNodeVideoFrames.js";
import {
  imageCompareFrames,
  IMAGE_COMPARE_SIDES,
  readImageCompareInput,
  type ImageCompareSide,
} from "./image-compare-frames.js";
import {
  CropSpace,
  TrimSpace,
  type MediaPictureSource,
} from "./InNodeMediaSpaces.js";
import { ShapeSpace } from "./InNodeShapeSpace.js";
import { RegionsSpace } from "./InNodeRegionsSpace.js";
import {
  mediaBeforeRun,
  applyMediaEdits,
  pointsBeforeRun,
} from "./media-before-run.js";
import {
  openEditorPicture,
  readEditorCurve,
  readEditorRegions,
} from "./in-node-editor-source.js";
import { openLoad3dSource } from "./load3d-source.js";
import {
  boundedVisibleOverlayKeys,
  mediaScreenRect,
  overlayClipStyle,
  retainActiveOverlayKeys,
  type EditorWorldRect,
} from "./widget-editor-position.js";
import { bindFocusedCanvasTestBridge } from "./test-bridge.js";
import { boundaryItems, isDisconnectedBoundaryItem } from "@dinkster/core";
import {
  fetchSavePlaces,
  savePlacesRead,
  placeLabel,
} from "./storage-places.js";
import Undo2 from "lucide-solid/icons/undo-2";

type WidgetLayoutRow = Extract<Hit, { kind: "widget" }>["row"];

const outputPreviewDocumentTokens = new WeakMap<object, number>();
const companionGraphTokens = new WeakMap<object, number>();
let nextCompanionGraphToken = 0;
/** A number that stands for one graph object, and for no other. */
function companionGraphToken(graph: object): number {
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
function automaticValuesOf(scene: Scene): ReturnType<typeof automaticValuesIn> {
  let made = automaticValuesByNodes.get(scene.nodes);
  if (made === undefined)
    automaticValuesByNodes.set(scene.nodes, (made = automaticValuesIn(scene)));
  return made;
}
let nextOutputPreviewDocumentToken = 1;

function outputPreviewDocumentToken(document: object): number {
  const existing = outputPreviewDocumentTokens.get(document);
  if (existing !== undefined) return existing;
  const token = nextOutputPreviewDocumentToken++;
  outputPreviewDocumentTokens.set(document, token);
  return token;
}

function widgetEditorSizing(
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
function usedWiredColor(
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
function companionsAsUsed(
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

interface CanvasPreviewA11yTarget {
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
  return (
    <Show when={props.targets.length > 0}>
      <div
        class="canvas-widget-a11y"
        role="group"
        aria-label="Selected input previews"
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

let clipboardFallback: string | undefined;
let clipboardScopeSeq = 0;
const clipboardScopes = new Map<
  string,
  {
    readonly tab: Tab;
    readonly graphId: string;
    readonly instancePath: readonly string[] | undefined;
    readonly sources: ReadonlyMap<string, GraphDef["nodes"][string]>;
    readonly endpointTypes: ReadonlyMap<string, string>;
  }
>();
const clipboardEndpointKey = (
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
    row.spec.widgetType === "ASSET" &&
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
        diag(
          "warning",
          "schema",
          `widget.${row.spec.widgetType}.badValue`,
          "The saved value does not fit this field.",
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
  return diag(
    "warning",
    "schema",
    "widget.ASSET.unresolvedImport",
    `${basename} could not be found. Click to choose a file.`,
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

function placedSceneItemId(
  frame: SceneNode | undefined,
  itemId: string,
  scene: Scene | undefined,
  kind = "node",
): string {
  let id = itemId;
  while (frame?.frame !== undefined) {
    id = JSON.stringify(["frame", frame.source?.nodeId ?? frame.id, kind, id]);
    frame = scene?.nodes.find((node) => node.id === frame!.source?.frameId);
  }
  return id;
}

function frameOwnerGuard(
  frame: SceneNode | undefined,
  scene: Scene,
): (document: WorkflowDocument) => boolean {
  const owners: { graphId: string; nodeId: string; type: string }[] = [];
  while (frame !== undefined) {
    owners.push({
      graphId: frame.source?.graphId ?? scene.graphId,
      nodeId: frame.source?.nodeId ?? frame.id,
      type: frame.node.type,
    });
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

/** Turn toolbar menu buttons into the same node target used by right-click. */
export function toolboxMenuRequest(
  hit: ToolboxButtonRect,
  selectedNodeIds: readonly string[],
):
  | {
      readonly target: MenuTarget;
      readonly worldX: number;
      readonly worldY: number;
      readonly submenuId?: string;
    }
  | undefined {
  const nodeId = selectedNodeIds[0];
  const menuButton =
    hit.button.id === "core.more" ||
    hit.button.id === "core.color" ||
    hit.button.id === "core.mode";
  if (!menuButton || nodeId === undefined) return undefined;
  return {
    target: { kind: "node", nodeId },
    worldX: hit.x + hit.size / 2,
    worldY: hit.y + hit.size / 2,
    ...(hit.button.id === "core.color"
      ? { submenuId: "core.node.color" }
      : hit.button.id === "core.mode"
        ? { submenuId: "core.node.mode" }
        : {}),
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
  diag(
    "error",
    "command",
    "subgraph.lifecycle.boundaryUnresolved",
    `subgraph.${action}: ${message}`,
    {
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
      diag(
        "error",
        "command",
        "subgraph.lifecycle.selectionUpdateFailed",
        `Flattened subgraph selection: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }
  return true;
}

const geometryOfLifecycleScene = (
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

function NodeMediaWorld(props: {
  readonly rect: EditorWorldRect;
  readonly scale: number;
  /** CSS variables for what is drawn inside, such as the heading row's place. */
  readonly vars?: Readonly<Record<`--${string}`, string>>;
  readonly children: JSX.Element;
}) {
  return (
    <div
      class="node-media-world"
      style={{
        width: `${props.rect.width / props.scale}px`,
        height: `${props.rect.height / props.scale}px`,
        transform: `scale(${props.scale})`,
        ...props.vars,
      }}
    >
      {props.children}
    </div>
  );
}

/** An overlay clipped to the canvas, over a node's preview. */
function NodeOverlayRoot(props: {
  readonly class: string;
  readonly ownerId?: string | undefined;
  readonly kind: { readonly media?: string; readonly value?: string };
  readonly rect: EditorWorldRect;
  readonly canvas: HTMLCanvasElement;
  readonly opacity?: number | undefined;
  /** Nodes drawn in front, whose boxes the overlay leaves uncovered. */
  readonly covers?: readonly EditorWorldRect[] | undefined;
  readonly children: JSX.Element;
}) {
  return (
    <div
      class={props.class}
      data-node-id={props.ownerId}
      data-media-kind={props.kind.media}
      data-value-kind={props.kind.value}
      style={{
        ...overlayClipStyle(props.rect, props.canvas, props.covers),
        opacity: props.opacity ?? 1,
      }}
    >
      {props.children}
    </div>
  );
}

export function NodeMediaOverlay(props: {
  readonly ownerId?: string;
  readonly media: NodePreview & { readonly kind: "video" | "audio" };
  readonly rect: EditorWorldRect;
  readonly scale: number;
  readonly opacity?: number;
  readonly canvas: HTMLCanvasElement;
  readonly covers?: readonly EditorWorldRect[];
  readonly onActiveChange?: (active: boolean) => void;
  readonly videoPlayback?: VideoPlaybackState | undefined;
  readonly videoPreferences?: VideoPreferences | undefined;
  readonly onVideoPreferences?: (preferences: VideoPreferences) => void;
  /** Whether a video starts by itself, from Settings. */
  readonly autoplay?: boolean;
  /**
   * The open preview's "Preview" heading row sits just above `rect`. It shows
   * the video's size and frame rate or the sound's length, and Download while
   * the pointer is over the preview or Download has keyboard focus.
   */
  readonly heading?:
    | {
        readonly state?: string | undefined;
        readonly count?: string | undefined;
      }
    | undefined;
  /** The pointer, in screen pixels, while it is over the canvas or a preview. */
  readonly pointer?: { readonly x: number; readonly y: number } | undefined;
  /** Opens the video or sound in the viewer, from Open in the heading. */
  readonly onOpen?: ((index: number) => void) | undefined;
  /** A list of videos shows a strip of them to choose from, as the Preview node shows a list. */
  readonly strip?: boolean;
}) {
  const message = useAppMessage();
  const caption = () =>
    props.heading === undefined ? 0 : defaultTokens.previewCaptionHeight;
  // The overlay spans the heading row and the player, in screen pixels.
  const area = (): EditorWorldRect => ({
    x: props.rect.x,
    y: props.rect.y - caption() * props.scale,
    width: props.rect.width,
    height: props.rect.height + caption() * props.scale,
  });
  const style = () => ({
    ...overlayClipStyle(area(), props.canvas, props.covers),
    opacity: props.opacity ?? 1,
    "--node-output-caption-height": `${defaultTokens.previewCaptionHeight}px`,
  });
  const [videoFacts, setVideoFacts] = createSolidSignal<string>();
  const [length, setLength] = createSolidSignal(0);
  const [videoIndex, setVideoIndex] = createSolidSignal(0);
  const [videoDownload, setVideoDownload] =
    createSolidSignal<NonNullable<NodePreview["download"]>>();
  const [actionFocused, setActionFocused] = createSolidSignal(false);
  const download = () =>
    props.media.kind === "video" ? videoDownload() : props.media.download;
  const facts = (): string | undefined => {
    if (props.media.kind === "audio")
      return length() > 0 || props.media.audio?.meta["duration"] === 0
        ? mediaClock(length())
        : undefined;
    // Preview names a list of videos as it names a list of pictures: "list of 2 videos, 128 x 120, 8 fps".
    const count =
      props.strip === true ? (videoInspectionOf(props.media)?.count ?? 1) : 1;
    const list =
      count > 1
        ? message("preview.value.listOf.video", {
            count,
            amount: String(count),
          })
        : undefined;
    return list === undefined
      ? videoFacts()
      : videoFacts() === undefined
        ? list
        : `${list}, ${videoFacts()}`;
  };
  const hovered = () => {
    const pointer = props.pointer;
    const rect = area();
    return (
      pointer !== undefined &&
      pointer.x >= rect.x &&
      pointer.x < rect.x + rect.width &&
      pointer.y >= rect.y &&
      pointer.y < rect.y + rect.height
    );
  };
  const actionsShown = () =>
    hovered() ||
    actionFocused() ||
    globalThis.matchMedia?.("(hover: hover)").matches !== true;
  const headingLeft = () =>
    pictureCaptionControls(
      defaultTokens.previewCaptionHeight,
      previewHeadingTextWidth("Preview", previewHeadingFonts().label),
      { download: false, open: false },
    ).start;
  const headingFacts = () =>
    [props.heading?.count, facts()].filter((text) => text !== undefined);
  const headingFit = () =>
    pictureHeadingFit(
      1,
      0,
      download() !== undefined,
      props.onOpen !== undefined,
      actionsShown(),
      headingFacts(),
      undefined,
      area().width / props.scale,
      actionFocused(),
      false,
      props.heading?.state,
    );
  const fittedFacts = () =>
    props.heading?.count === undefined
      ? headingFit().detail
      : headingFit().detail?.slice(props.heading.count.length + 1) || undefined;
  const forwardWheel = (event: WheelEvent): void => {
    event.preventDefault();
    props.canvas.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: event.clientX,
        clientY: event.clientY,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      }),
    );
  };
  return (
    <div
      class="node-media-overlay"
      data-node-id={props.ownerId}
      data-media-kind={props.media.kind}
      style={style()}
      onWheel={forwardWheel}
    >
      <NodeMediaWorld rect={area()} scale={props.scale}>
        <Show when={props.heading}>
          {(heading) => (
            <div
              class="node-output-heading"
              role="group"
              aria-label={message("mediaPlayer.heading")}
              data-actions-at-rest={actionsShown() ? undefined : ""}
              data-download-without-room={
                headingFit().hideDownload ? "" : undefined
              }
              data-open-without-room={headingFit().hideOpen ? "" : undefined}
              data-tooltip-label={[heading().state, ...headingFacts()]
                .filter(Boolean)
                .join(" ")}
              style={{
                left: `${headingLeft()}px`,
                height: `${caption()}px`,
                font: previewHeadingFonts().detail,
              }}
              onFocusIn={(event) =>
                setActionFocused(
                  (event.target as Element).matches(":focus-visible"),
                )
              }
              onFocusOut={() => setActionFocused(false)}
            >
              <Show when={heading().state}>
                {(state) => (
                  <span class="node-output-heading-state">{state()}</span>
                )}
              </Show>
              <Show when={headingFit().detail !== undefined && heading().count}>
                {(count) => <span class="node-output-count">{count()}</span>}
              </Show>
              <Show when={fittedFacts()}>
                {(text) => (
                  <span
                    class="node-output-heading-detail"
                    data-testid="media-heading-facts"
                  >
                    {text()}
                  </span>
                )}
              </Show>
              <Show when={download()}>
                {(target) => (
                  <PreviewDownload
                    class="node-output-heading-download"
                    download={target()}
                    label={message("appView.images.download")}
                    icon={Download}
                  />
                )}
              </Show>
              <Show when={props.onOpen}>
                {(open) => (
                  <ProductButton
                    icon={Maximize2}
                    size="compact"
                    type="button"
                    class="node-output-open"
                    data-tooltip-label={message(
                      props.media.kind === "video"
                        ? "mediaPlayer.openVideo"
                        : "mediaPlayer.openSound",
                    )}
                    aria-label={message(
                      props.media.kind === "video"
                        ? "mediaPlayer.openVideo"
                        : "mediaPlayer.openSound",
                    )}
                    onClick={() => open()(videoIndex())}
                  />
                )}
              </Show>
            </div>
          )}
        </Show>
        <div class="node-media-body">
          <Show
            when={props.media.kind === "video"}
            fallback={
              <AudioTransport
                media={props.media}
                row
                interactive
                decodeWaveform={props.media.audio === undefined}
                onDuration={setLength}
                onActiveChange={(active) => props.onActiveChange?.(active)}
              />
            }
          >
            <VideoPreview
              media={props.media}
              playback={props.videoPlayback}
              preferences={props.videoPreferences}
              onPreferences={props.onVideoPreferences}
              autoplay={props.autoplay}
              onFacts={setVideoFacts}
              onDownload={setVideoDownload}
              strip={props.strip}
              onIndexChange={setVideoIndex}
              onActiveChange={props.onActiveChange}
            />
          </Show>
        </div>
      </NodeMediaWorld>
    </div>
  );
}

/** One json member: a branch opens and closes, a leaf shows its value. */
function JsonTreeNode(props: {
  readonly name: string;
  readonly value: unknown;
  readonly open?: boolean;
}) {
  const message = useAppMessage();
  const branch = () => props.value !== null && typeof props.value === "object";
  const entries = (): readonly (readonly [string, unknown])[] =>
    Array.isArray(props.value)
      ? props.value.map((item, index) => [String(index + 1), item] as const)
      : Object.entries(props.value as Record<string, unknown>);
  const leafText = (value: unknown): string =>
    typeof value === "string" ? JSON.stringify(value) : String(value);
  // A closed branch states what it holds: a count for an array, its first
  // two plain values for an object.
  const summary = (): string =>
    Array.isArray(props.value)
      ? message("preview.value.items", {
          count: props.value.length,
          amount: String(props.value.length),
        })
      : entries()
          .map(([, value]) => value)
          .filter((value) => value === null || typeof value !== "object")
          .slice(0, 2)
          .map(leafText)
          .join(", ");
  return (
    <Show
      when={branch()}
      fallback={
        <div class="node-value-json-leaf">
          <span class="node-value-json-key">{props.name}</span>
          <span class="node-value-json-value">{leafText(props.value)}</span>
        </div>
      }
    >
      <ProductDisclosure
        surface="node-value-json"
        open={props.open === true}
        title={
          <>
            <span class="node-value-json-key">{props.name}</span>
            <span class="node-value-json-value">{summary()}</span>
          </>
        }
      >
        <For each={entries()}>
          {([name, value]) => <JsonTreeNode name={name} value={value} />}
        </For>
      </ProductDisclosure>
    </Show>
  );
}

/**
 * A value drawn by its kind in the preview area: selectable text, numbers, a
 * json tree, the facts of a kind with no picture, or a short message. Its
 * facts line sits on the "Preview" heading row, with "Copy as text" at its
 * right end for text and json.
 */
export function NodeValueOverlay(props: {
  readonly ownerId?: string;
  readonly content: NodeValueContent;
  readonly caption?: string | undefined;
  readonly state?: string | undefined;
  readonly rect: EditorWorldRect;
  readonly scale: number;
  readonly opacity?: number;
  readonly canvas: HTMLCanvasElement;
  readonly covers?: readonly EditorWorldRect[];
}) {
  const message = useAppMessage();
  const caption = defaultTokens.previewCaptionHeight;
  const area = (): EditorWorldRect => ({
    x: props.rect.x,
    y: props.rect.y - caption * props.scale,
    width: props.rect.width,
    height: props.rect.height + caption * props.scale,
  });
  const headingLeft = () =>
    pictureCaptionControls(
      caption,
      previewHeadingTextWidth("Preview", previewHeadingFonts().label),
      { download: false, open: false },
    ).start;
  const copy = () => copyTextOf(props.content);
  const content = () => props.content;
  return (
    <NodeOverlayRoot
      class="node-media-overlay node-value-overlay"
      ownerId={props.ownerId}
      kind={{ value: props.content.kind }}
      rect={area()}
      canvas={props.canvas}
      opacity={props.opacity}
      covers={props.covers}
    >
      <NodeMediaWorld
        rect={area()}
        scale={props.scale}
        vars={{
          "--node-output-caption-height": `${caption}px`,
          "--node-value-heading-left": `${headingLeft()}px`,
          "--node-value-heading-font": previewHeadingFonts().detail,
        }}
      >
        <div
          class="node-output-heading"
          role="group"
          aria-label={message("mediaPlayer.heading")}
        >
          <Show when={props.state}>
            {(state) => (
              <span class="node-output-heading-state">{state()}</span>
            )}
          </Show>
          <Show when={props.caption}>
            {(text) => (
              <span
                class="node-output-heading-detail"
                data-testid="value-heading-facts"
              >
                {text()}
              </span>
            )}
          </Show>
          <Show when={copy()}>
            {(text) => (
              <ProductCopyButton
                iconOnly
                label={message("preview.value.copy")}
                copy={() => copyText(text())}
              />
            )}
          </Show>
        </div>
        <div class="node-media-body node-value-body">
          <Switch>
            <Match
              when={
                content().kind === "text" &&
                (content() as Extract<NodeValueContent, { kind: "text" }>)
              }
            >
              {(text) => (
                <div class="node-value-text" data-testid="value-text">
                  {text().text}
                </div>
              )}
            </Match>
            <Match
              when={
                content().kind === "lines" &&
                (content() as Extract<NodeValueContent, { kind: "lines" }>)
              }
            >
              {(lines) => (
                <div class="node-value-lines" data-testid="value-lines">
                  <For each={lines().lines}>{(line) => <div>{line}</div>}</For>
                </div>
              )}
            </Match>
            <Match
              when={
                content().kind === "json" &&
                (content() as Extract<NodeValueContent, { kind: "json" }>)
              }
            >
              {(json) => (
                <div class="node-value-json" data-testid="value-json">
                  <Show
                    when={
                      json().json !== null && typeof json().json === "object"
                    }
                    fallback={<JsonTreeNode name="" value={json().json} />}
                  >
                    <For
                      each={
                        Array.isArray(json().json)
                          ? (json().json as unknown[]).map(
                              (item, index) =>
                                [String(index + 1), item] as const,
                            )
                          : Object.entries(
                              json().json as Record<string, unknown>,
                            )
                      }
                    >
                      {([name, value]) => (
                        <JsonTreeNode name={name} value={value} open />
                      )}
                    </For>
                  </Show>
                </div>
              )}
            </Match>
            <Match
              when={
                content().kind === "facts" &&
                (content() as Extract<NodeValueContent, { kind: "facts" }>)
              }
            >
              {(facts) => (
                <div class="node-value-facts" data-testid="value-facts">
                  <For each={facts().rows}>
                    {([label, value]) => (
                      <div class="node-value-fact">
                        <span class="node-value-fact-label">{label}</span>
                        <span>{value}</span>
                      </div>
                    )}
                  </For>
                  <div class="node-value-message">{facts().message}</div>
                </div>
              )}
            </Match>
            <Match
              when={
                (content().kind === "regions" || content().kind === "points") &&
                (content() as Extract<
                  NodeValueContent,
                  { kind: "regions" | "points" }
                >)
              }
            >
              {(drawn) => <NodeRegionsValue content={drawn()} />}
            </Match>
            <Match
              when={
                content().kind === "message" &&
                (content() as Extract<NodeValueContent, { kind: "message" }>)
              }
            >
              {(note) => (
                <Show
                  when={note().empty}
                  fallback={
                    <div class="node-value-message" data-testid="value-message">
                      {note().message}
                    </div>
                  }
                >
                  <ProductPanelMessage
                    tone="empty"
                    message={note().message}
                    testId="value-message"
                  />
                </Show>
              )}
            </Match>
          </Switch>
        </div>
      </NodeMediaWorld>
    </NodeOverlayRoot>
  );
}

/** The fastest a batch of pictures plays in Preview, in frames per second. */
const FRAME_RATE_MAX = 240;
/** The width of `.node-output-frame-rate` in canvas.css. */
const FRAME_RATE_FIELD_WIDTH = 60;

/** Regions on their picture, one frame at a time, with one line per region under them. */
function NodeRegionsValue(props: {
  readonly content: Extract<NodeValueContent, { kind: "regions" | "points" }>;
}) {
  const message = useAppMessage();
  const [index, setIndex] = createSolidSignal(0);
  const shown = () =>
    props.content.frames[Math.min(index(), props.content.frames.length - 1)] ??
    [];
  const regions = () =>
    props.content.kind === "regions"
      ? (shown() as readonly NodeValueRegion[])
      : [];
  const points = () =>
    props.content.kind === "points"
      ? (shown() as readonly ({ x: number; y: number } | undefined)[])
      : undefined;
  const kindName = () =>
    props.content.kind === "regions" ? "REGION" : "POINTS";
  // Masks become pictures only for the frame shown, so a long clip stays cheap.
  const drawnRegions = createMemo(() =>
    regions().map((region) => {
      const mask =
        region.mask === undefined ? undefined : regionMaskPicture(region.mask);
      return {
        box: region.box,
        label: region.label,
        ...(mask === undefined ? {} : { mask }),
      };
    }),
  );
  const [background, setBackground] = createSolidSignal<string>();
  createEffect(() => {
    const picture = props.content.background;
    const frame = index();
    if (picture === undefined) {
      setBackground(undefined);
      return;
    }
    const controller = new AbortController();
    let url: string | undefined;
    void picture(frame, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) {
          if (next !== undefined) URL.revokeObjectURL(next);
          return;
        }
        url = next;
        setBackground(next);
      },
      () => undefined,
    );
    // The previous frame's picture stays until the next one arrives.
    onCleanup(() => {
      controller.abort();
      if (url !== undefined) queueMicrotask(() => URL.revokeObjectURL(url!));
    });
  });
  return (
    <div class="node-value-regions" data-testid="value-regions">
      <div class="node-value-regions-picture">
        <CanvasRegionsPicture
          frame={props.content.frame}
          regions={drawnRegions()}
          points={points()}
          background={background()}
          color={
            presentedType(defaultTokens, { kind: "concrete", name: kindName() })
              .color
          }
          label={message(
            props.content.kind === "regions"
              ? "preview.value.regionsPicture"
              : "preview.value.pointsPicture",
          )}
        />
      </div>
      <Show when={props.content.frames.length > 1}>
        <div class="node-value-regions-frames">
          <ProductSlider
            ariaLabel={message("preview.value.regionsFrame")}
            min={0}
            max={props.content.frames.length - 1}
            step={1}
            value={index()}
            onInput={setIndex}
          />
          <span class="node-value-regions-frame">{`${index() + 1} / ${props.content.frames.length}`}</span>
        </div>
      </Show>
      <Show when={regions().length > 0}>
        <div class="node-value-region-rows">
          <For each={regions()}>
            {(region, number) => (
              <div class="node-value-region-row">
                <span class="node-value-region-number">{number() + 1}</span>
                <Show when={region.label}>
                  {(label) => <span>{label()}</span>}
                </Show>
                <Show when={region.score !== undefined}>
                  <span class="node-value-region-fact">
                    {message("preview.value.score", {
                      score: String(region.score),
                    })}
                  </span>
                </Show>
                <For each={region.properties}>
                  {([name, value]) => (
                    <span class="node-value-region-fact">
                      {name}{" "}
                      {typeof value === "string" ? (
                        value
                      ) : (
                        <For each={value.colors}>
                          {(color) => (
                            <svg
                              class="node-value-swatch"
                              viewBox="0 0 10 10"
                              role="img"
                              aria-label={color}
                            >
                              <rect
                                width="10"
                                height="10"
                                rx="2"
                                fill={color}
                              />
                            </svg>
                          )}
                        </For>
                      )}
                    </span>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

const mediaClock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * Unfolded 3D views in nodes that run a live WebGL view at once. The browser
 * keeps few WebGL contexts (16 in Chromium), so the rest show a still picture.
 */
const LIVE_MODEL_VIEWS = 8;
/** Space the frozen line keeps from the canvas controls beside it, in CSS pixels. */
const FROZEN_LINE_CLEARANCE = 8;

/**
 * Orbit viewport for a model3d node preview. The canvas paints the poster;
 * this overlay owns download and orbit actions. Opening the viewer mounts
 * three.js lazily over the poster. Camera state stays local to the viewer.
 */
export function NodeModel3dOverlay(props: {
  readonly ownerId?: string;
  readonly media: NodePreview & {
    readonly kind: "model3d";
    readonly src: string;
  };
  readonly rect: EditorWorldRect;
  readonly scale: number;
  readonly opacity?: number;
  readonly canvas: HTMLCanvasElement;
  readonly covers?: readonly EditorWorldRect[];
  readonly onActiveChange?: (active: boolean) => void;
}) {
  const [active, setActive] = createSolidSignal(false);
  const [failed, setFailed] = createSolidSignal(false);
  let container: HTMLDivElement | undefined;
  let viewer: { dispose(): void } | undefined;
  let mountToken = 0;
  const source = createMemo(() => props.media.src);
  const close = (): void => {
    mountToken += 1;
    viewer?.dispose();
    viewer = undefined;
    setActive(false);
    props.onActiveChange?.(false);
  };
  const open = async (): Promise<void> => {
    if (active()) return;
    setFailed(false);
    setActive(true);
    props.onActiveChange?.(true);
    const token = ++mountToken;
    const src = props.media.src;
    try {
      const { mountModel3dViewer } = await import("./model3d-viewer.js");
      if (token !== mountToken || container === undefined) return;
      const handle = await mountModel3dViewer(
        container,
        src,
        props.media.mime,
        props.media.model3d,
      );
      if (token !== mountToken) {
        handle.dispose();
        return;
      }
      viewer = handle;
    } catch {
      if (token === mountToken) setFailed(true);
    }
  };
  // A page change or new execution swaps the source without remounting the
  // overlay; an open viewer would keep showing the old model.
  createEffect(on(source, () => close(), { defer: true }));
  onCleanup(() => {
    mountToken += 1;
    viewer?.dispose();
    viewer = undefined;
    queueMicrotask(() => props.onActiveChange?.(false));
  });
  return (
    <NodeOverlayRoot
      class="node-media-overlay"
      ownerId={props.ownerId}
      kind={{ media: "model3d" }}
      rect={props.rect}
      canvas={props.canvas}
      opacity={props.opacity}
      covers={props.covers}
    >
      <NodeMediaWorld rect={props.rect} scale={props.scale}>
        <Show
          when={active()}
          fallback={
            <div class="node-model3d-actions">
              <Show when={props.media.download}>
                {(download) => (
                  <PreviewDownload
                    class="node-output-download"
                    download={download()}
                    label="Download"
                  />
                )}
              </Show>
              <ProductButton
                icon={Rotate3d}
                size="compact"
                type="button"
                class="node-model3d-open"
                aria-label="Open 3D orbit view"
                onClick={() => void open()}
              >
                Orbit
              </ProductButton>
            </div>
          }
        >
          <div
            class="node-model3d-viewport"
            ref={(value) => {
              container = value;
            }}
          >
            <Show when={failed()}>
              <div class="node-media-failed">3D viewer unavailable</div>
            </Show>
            <ProductButton
              icon={X}
              size="compact"
              type="button"
              class="node-model3d-close"
              aria-label="Close 3D orbit view"
              onClick={close}
            >
              Close
            </ProductButton>
            <Show when={props.media.download}>
              {(download) => (
                <PreviewDownload
                  class="node-output-download"
                  download={download()}
                  label="Download"
                />
              )}
            </Show>
          </div>
        </Show>
      </NodeMediaWorld>
    </NodeOverlayRoot>
  );
}

function forwardOverlayWheel(
  event: WheelEvent,
  canvas: HTMLCanvasElement,
): void {
  event.preventDefault();
  canvas.dispatchEvent(
    new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: event.clientX,
      clientY: event.clientY,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    }),
  );
}

/** An HTML space drawn over a node on the canvas: clipped to the canvas, with its contents in world units. */
function EditorSpaceOverlay(props: {
  readonly rect: EditorWorldRect;
  readonly canvas: HTMLCanvasElement;
  readonly covers?: readonly EditorWorldRect[];
  /** The contents' box in world units, relative to the overlay. */
  readonly world: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly scale: number;
  readonly class?: string;
  readonly worldClass?: "canvas-pending-drop-picture";
  readonly testId: string;
  readonly phase?: string;
  /** Drawn under the contents, filling the overlay. */
  readonly under?: JSX.Element;
  readonly children: JSX.Element;
}) {
  return (
    <div
      class={
        props.class === undefined
          ? "node-editor-space-overlay"
          : `node-editor-space-overlay ${props.class}`
      }
      data-testid={props.testId}
      data-phase={props.phase}
      style={overlayClipStyle(props.rect, props.canvas, props.covers)}
      onWheel={(event) => forwardOverlayWheel(event, props.canvas)}
    >
      {props.under}
      <div
        class={
          props.worldClass === undefined
            ? "node-editor-space-world"
            : `node-editor-space-world ${props.worldClass}`
        }
        style={{
          left: `${props.world.x * props.scale}px`,
          top: `${props.world.y * props.scale}px`,
          width: `${props.world.width}px`,
          height: `${props.world.height}px`,
          transform: `scale(${props.scale})`,
        }}
      >
        {props.children}
      </div>
    </div>
  );
}

/** Height of the strip of a list's items under its picture. */
const PREVIEW_STRIP_HEIGHT = defaultTokens.previewCaptionHeight * 2;

export function NodeOutputPager(props: {
  readonly title: string;
  readonly index: number;
  readonly count: number;
  readonly outputKey?: string;
  readonly mediaKind?: "image" | "video" | "audio" | "model3d";
  readonly refusal?: string | undefined;
  readonly download?: NonNullable<NodePreview["download"]> | undefined;
  readonly savedPaths?: readonly string[] | undefined;
  /** A list's items under the picture, to jump to one. */
  readonly strip?: readonly NodePreviewStripItem[] | undefined;
  readonly onPick?: ((index: number) => void) | undefined;
  /** A batch of pictures plays in order at this many frames per second, looping. */
  readonly play?:
    | {
        readonly frameRate: number;
        readonly onFrameRate?: (rate: number) => void;
      }
    | undefined;
  readonly onReveal?: (() => void) | undefined;
  readonly rect: EditorWorldRect;
  readonly scale: number;
  readonly opacity?: number;
  /**
   * A picture's controls sit in the "Preview" heading row at the top of
   * `rect`, which spans the whole preview, with this text beside them.
   */
  readonly heading?:
    | {
        readonly state?: string | undefined;
        readonly size?: string | undefined;
        readonly color?: string | undefined;
      }
    | undefined;
  readonly covers?: readonly EditorWorldRect[];
  /** The pointer is over `rect`, so a picture's heading draws Download and Open image. */
  readonly hovered?: boolean;
  readonly canvas: HTMLCanvasElement;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onOpen?: () => void;
  readonly onActiveChange?: (active: boolean) => void;
}) {
  const message = useAppMessage();
  const mediaKind = () => props.mediaKind ?? "image";
  const inHeading = () =>
    mediaKind() === "image" && props.refusal === undefined;
  const heading = () => props.heading ?? {};
  // Download and Open image are drawn while the pointer is over the preview or
  // one of them has keyboard focus, and always where nothing can hover. At
  // rest they stay focusable but take no room, so the size fits beside the count.
  const [actionFocused, setActionFocused] = createSolidSignal<
    "download" | "open" | undefined
  >(undefined);
  const actionsShown = () =>
    props.hovered === true ||
    actionFocused() !== undefined ||
    globalThis.matchMedia?.("(hover: hover)").matches !== true;
  const fit = () =>
    pictureHeadingFit(
      props.count,
      props.index,
      props.download !== undefined,
      props.onOpen !== undefined,
      actionsShown(),
      [heading().size],
      heading().color,
      props.rect.width / props.scale,
      actionFocused() === "download",
      props.count > 1 && props.play !== undefined,
      heading().state,
    );
  const savedPaths = () => props.savedPaths ?? [];
  const filename = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
  const style = () => ({
    ...overlayClipStyle(props.rect, props.canvas, props.covers),
    opacity: props.opacity ?? 1,
    "--node-output-caption-inset": `${canvasPaintTokens.preview.caption.padLeft}px`,
    "--node-output-caption-height": `${defaultTokens.previewCaptionHeight}px`,
    "--node-output-strip-height": `${PREVIEW_STRIP_HEIGHT}px`,
  });
  let root!: HTMLDivElement;
  const [playing, setPlaying] = createSolidSignal(false);
  const frameRate = createMemo(() => props.play?.frameRate);
  createEffect(() => {
    const rate = frameRate();
    if (!playing() || rate === undefined) return;
    const timer = setInterval(() => props.onNext(), 1000 / rate);
    onCleanup(() => clearInterval(timer));
  });
  // Stepping by hand stops playback.
  const step = (action: () => void): void => {
    setPlaying(false);
    page(action);
  };
  const page = (action: () => void): void => {
    const focusedLabel = root.contains(document.activeElement)
      ? document.activeElement?.getAttribute("aria-label")
      : undefined;
    action();
    if (focusedLabel === undefined || props.outputKey === undefined) return;
    queueMicrotask(() => {
      const replacement = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="node-output-pager"]',
        ),
      ].find((element) => element.dataset["outputKey"] === props.outputKey);
      const nextControl = [
        ...(replacement?.querySelectorAll<HTMLButtonElement>("button") ?? []),
      ].find((button) => button.getAttribute("aria-label") === focusedLabel);
      nextControl?.focus();
    });
  };
  onCleanup(() => {
    const focusedLabel = root.contains(document.activeElement)
      ? document.activeElement?.getAttribute("aria-label")
      : undefined;
    queueMicrotask(() => {
      const replacement =
        props.outputKey === undefined
          ? undefined
          : [
              ...document.querySelectorAll<HTMLElement>(
                '[data-testid="node-output-pager"]',
              ),
            ].find(
              (element) => element.dataset["outputKey"] === props.outputKey,
            );
      if (replacement !== undefined) {
        if (focusedLabel !== undefined) {
          [...replacement.querySelectorAll<HTMLButtonElement>("button")]
            .find(
              (button) => button.getAttribute("aria-label") === focusedLabel,
            )
            ?.focus();
        }
        return;
      }
      props.onActiveChange?.(false);
    });
  });
  return (
    <div
      ref={root}
      class="node-output-pager"
      data-testid="node-output-pager"
      data-output-key={props.outputKey}
      data-media-kind={mediaKind()}
      data-heading={inHeading() ? "" : undefined}
      data-saved={savedPaths().length > 0 ? "" : undefined}
      style={style()}
      onWheel={(event) => forwardOverlayWheel(event, props.canvas)}
      onKeyDown={(event) => {
        if (
          mediaKind() !== "image" ||
          (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "ArrowLeft") step(props.onPrevious);
        if (event.key === "ArrowRight") step(props.onNext);
      }}
      onFocusIn={() => props.onActiveChange?.(true)}
      onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          props.onActiveChange?.(false);
      }}
    >
      <NodeMediaWorld rect={props.rect} scale={props.scale}>
        {/* A refused output is only its caption row, which paints the reason. */}
        <Show when={props.refusal}>
          {(reason) => (
            <span class="visually-hidden" role="alert">
              {reason()}
            </span>
          )}
        </Show>
        <Show when={inHeading()}>
          <div
            class="node-output-heading"
            role="group"
            aria-label={`${props.title} execution images`}
            data-tooltip-label={[
              heading().state,
              props.count > 1 ? `${props.index + 1}/${props.count}` : undefined,
              heading().size,
              heading().color,
            ]
              .filter(Boolean)
              .join(" ")}
            data-actions-at-rest={actionsShown() ? undefined : ""}
            data-actions-after={fit().actionsAfter ? "" : undefined}
            data-download-without-room={fit().hideDownload ? "" : undefined}
            data-open-without-room={fit().hideOpen ? "" : undefined}
            data-rate-without-room={fit().hideRate ? "" : undefined}
            data-count-without-room={fit().hideCount ? "" : undefined}
            data-arrows-without-room={fit().hideArrows ? "" : undefined}
            style={{
              left: `${fit().left}px`,
              right: `${fit().padRight}px`,
              height: `${defaultTokens.previewCaptionHeight}px`,
              font: previewHeadingFonts().detail,
            }}
            onFocusIn={(event) => {
              const target = event.target as Element;
              setActionFocused(
                !target.matches(":focus-visible")
                  ? undefined
                  : target.matches(".node-output-heading-download")
                    ? "download"
                    : target.matches(".node-output-open")
                      ? "open"
                      : undefined,
              );
            }}
            onFocusOut={() => setActionFocused(undefined)}
          >
            <Show when={heading().state}>
              {(state) => (
                <span class="node-output-heading-state">{state()}</span>
              )}
            </Show>
            <Show when={props.download}>
              {(download) => (
                <PreviewDownload
                  class="node-output-heading-download"
                  download={download()}
                  label={message("appView.images.download")}
                  icon={Download}
                />
              )}
            </Show>
            <Show when={props.onOpen !== undefined}>
              <ProductButton
                icon={Images}
                size="compact"
                type="button"
                class="node-output-open"
                data-tooltip-label={message("appView.images.openImage")}
                aria-label={
                  props.count > 1
                    ? `Open image ${props.index + 1} of ${props.count} for ${props.title}`
                    : `Open image for ${props.title}`
                }
                onClick={() => props.onOpen?.()}
              />
            </Show>
            <Show when={props.count > 1 && props.play}>
              {(play) => (
                <ProductButton
                  icon={playing() ? Pause : Play}
                  size="compact"
                  type="button"
                  aria-label={message(
                    playing() ? "preview.value.pause" : "preview.value.play",
                  )}
                  data-tooltip-label={message(
                    playing() ? "preview.value.pause" : "preview.value.play",
                  )}
                  onClick={() => {
                    if (play().frameRate > 0) setPlaying(!playing());
                  }}
                />
              )}
            </Show>
            <Show when={props.count > 1}>
              <ProductButton
                icon={ChevronLeft}
                size="compact"
                type="button"
                class="node-output-page-previous"
                aria-label={`Previous image for ${props.title}`}
                onClick={() => step(props.onPrevious)}
              />
              <span
                class="node-output-count"
                aria-live="polite"
                aria-label={`Image ${props.index + 1} of ${props.count} for ${props.title}`}
              >
                {props.index + 1}/{props.count}
              </span>
              <ProductButton
                icon={ChevronRight}
                size="compact"
                type="button"
                class="node-output-page-next"
                aria-label={`Next image for ${props.title}`}
                onClick={() => step(props.onNext)}
              />
            </Show>
            <Show when={props.count > 1 && props.play}>
              {(play) => (
                <ProductNumberInput
                  ref={(element) =>
                    element.classList.add("node-output-frame-rate")
                  }
                  value={play().frameRate}
                  min={1}
                  max={FRAME_RATE_MAX}
                  unit="fps"
                  inputMode="decimal"
                  ariaLabel={message("preview.value.frameRate")}
                  disabled={play().onFrameRate === undefined}
                  onCommit={(raw) => {
                    const rate = Number(raw);
                    if (
                      Number.isFinite(rate) &&
                      rate > 0 &&
                      rate <= FRAME_RATE_MAX
                    )
                      play().onFrameRate?.(rate);
                  }}
                />
              )}
            </Show>
            <Show when={fit().detail}>
              {(detail) => (
                <span class="node-output-heading-detail">{detail()}</span>
              )}
            </Show>
          </div>
        </Show>
        <Show when={props.refusal === undefined && !inHeading()}>
          <div
            class="node-output-pager-controls"
            role="group"
            aria-label={`${props.title} execution ${mediaKind()}s`}
          >
            <Show when={props.count > 1}>
              <ProductButton
                icon={ChevronLeft}
                size="compact"
                type="button"
                class="node-output-page-previous"
                aria-label={`Previous ${mediaKind()} for ${props.title}`}
                disabled={props.index <= 0}
                onClick={() => page(props.onPrevious)}
              />
              <span
                class="node-output-position node-output-label"
                aria-label={`${mediaKind()} ${props.index + 1} of ${props.count} for ${props.title}`}
              >
                <span>
                  {props.index + 1}/{props.count}
                </span>
              </span>
              <ProductButton
                icon={ChevronRight}
                size="compact"
                type="button"
                class="node-output-page-next"
                aria-label={`Next ${mediaKind()} for ${props.title}`}
                disabled={props.index >= props.count - 1}
                onClick={() => page(props.onNext)}
              />
            </Show>
            <Show when={props.onReveal}>
              <ProductButton
                icon={ExternalLink}
                size="compact"
                type="button"
                class="node-output-reveal"
                onClick={() => props.onReveal?.()}
              >
                {message("outputFile.showInFolder")}
              </ProductButton>
            </Show>
          </div>
        </Show>
        <Show
          when={
            props.refusal === undefined &&
            props.strip !== undefined &&
            props.strip.length > 1 &&
            props.strip
          }
        >
          {(strip) => (
            <div class="node-output-strip">
              <CanvasItemStrip
                label={message("preview.value.strip")}
                items={strip()}
                index={props.index}
                itemLabel={(index) =>
                  message("preview.value.stripItem", {
                    index: index + 1,
                    count: props.count,
                  })
                }
                onPick={(index) => step(() => props.onPick?.(index))}
              />
            </div>
          )}
        </Show>
        <Show when={props.refusal === undefined}>
          <Show when={savedPaths().length > 0}>
            <div
              class="node-output-path"
              data-tooltip-label={
                savedPaths().length > 1
                  ? savedPaths().map(filename).join("\n")
                  : undefined
              }
              data-tooltip-path=""
            >
              <Show
                when={savedPaths().length === 1}
                fallback={message("outputFile.savedCount", {
                  count: savedPaths().length,
                })}
              >
                <span>{message("outputFile.saved")}</span>
                <ProductPath
                  value={filename(savedPaths()[0]!)}
                  tooltip={savedPaths()[0]!}
                />
              </Show>
            </div>
          </Show>
        </Show>
      </NodeMediaWorld>
    </div>
  );
}

let previewHeadingContext: CanvasRenderingContext2D | null | undefined;
const previewHeadingFonts = () => ({
  label: `${defaultTokens.fontSize}px ${defaultTokens.fontFamily}`,
  detail: `${Math.max(canvasPaintTokens.type.smallMinSize, defaultTokens.fontSize - canvasPaintTokens.type.smallReduction)}px ${defaultTokens.fontFamily}`,
});
const previewHeadingTextWidth = (text: string, font: string): number => {
  previewHeadingContext ??= document.createElement("canvas").getContext("2d");
  if (previewHeadingContext === null)
    return text.length * defaultTokens.fontSize * 0.6;
  previewHeadingContext.font = font;
  return previewHeadingContext.measureText(text).width;
};

/**
 * Where a picture's heading controls start, which size text fits in a heading
 * row `width` wide, and where Download and Open image go while `shown`. The
 * chevrons, count and size stay where they are at rest: the buttons go in
 * the free space to their left, or, when that is too small, the size is left
 * out and the buttons take its place, padded so the count does not move.
 * Buttons that still do not fit are left out as at rest, Download before
 * Open image unless Download has keyboard focus, so none is drawn cut off at
 * the heading's left edge.
 */
function pictureHeadingFit(
  count: number,
  index: number,
  download: boolean,
  open: boolean,
  shown: boolean,
  facts: readonly (string | undefined)[],
  color: string | undefined,
  width: number,
  downloadFocused = false,
  playable = false,
  state?: string,
): {
  readonly left: number;
  readonly detail: string | undefined;
  readonly actionsAfter: boolean;
  readonly padRight: number;
  readonly hideDownload: boolean;
  readonly hideOpen: boolean;
  readonly hideRate: boolean;
  readonly hideCount: boolean;
  readonly hideArrows: boolean;
} {
  const fonts = previewHeadingFonts();
  width -=
    state === undefined
      ? 0
      : previewHeadingTextWidth(state, fonts.detail) +
        canvasPaintTokens.preview.caption.controls.gap;
  const label = previewHeadingTextWidth("Preview", fonts.label);
  const countWidth =
    count > 1
      ? previewHeadingTextWidth(`${index + 1}/${count}`, fonts.detail)
      : undefined;
  const spacing = canvasPaintTokens.preview.caption.controls;
  const button = defaultTokens.previewCaptionHeight - spacing.buttonInset * 2;
  const hidden = { hideRate: false, hideCount: false, hideArrows: false };
  const controls = (actions: boolean) => {
    const measured = pictureCaptionControls(
      defaultTokens.previewCaptionHeight,
      label,
      { countWidth, download: actions && download, open: actions && open },
    );
    const items = [
      ...(playable ? [button] : []),
      ...(hidden.hideArrows || countWidth === undefined
        ? []
        : [button, button]),
      ...(hidden.hideCount || countWidth === undefined
        ? []
        : [countWidth + spacing.countPadding * 2]),
      ...(!playable || hidden.hideRate ? [] : [FRAME_RATE_FIELD_WIDTH]),
      ...(actions && download ? [button] : []),
      ...(actions && open ? [button] : []),
    ];
    return {
      start: measured.start,
      width:
        items.reduce((sum, width) => sum + width, 0) +
        Math.max(0, items.length - 1) * spacing.gap +
        spacing.buttonInset,
    };
  };
  // Keep the fixed heading and Play; changing facts give way without widening the node.
  if (playable) {
    for (const part of ["hideRate", "hideCount", "hideArrows"] as const) {
      const rest = controls(false);
      if (rest.start + rest.width <= width) break;
      hidden[part] = true;
    }
  } else {
    for (const part of ["hideCount", "hideArrows"] as const) {
      const rest = controls(false);
      if (rest.start + rest.width <= width) break;
      hidden[part] = true;
    }
  }
  const rest = controls(false);
  const withActions = controls(true);
  const room =
    width - rest.start - rest.width - spacing.gap - spacing.detailMargin * 2;
  const full = [
    ...facts,
    color === undefined ? undefined : `Preview color: ${color}`,
  ].filter((text) => text !== undefined);
  const fits = (space: number) => {
    const parts = [...full];
    while (
      parts.length > 0 &&
      previewHeadingTextWidth(parts.join(" "), fonts.detail) > space
    )
      parts.pop();
    return parts.join(" ") || undefined;
  };
  const detail = fits(room);
  const actions = withActions.width - rest.width;
  const all = { ...hidden, hideDownload: false, hideOpen: false };
  if (
    !shown ||
    actions === 0 ||
    (detail !== undefined && fits(room - actions) === detail)
  ) {
    return {
      left: rest.start,
      detail,
      actionsAfter: false,
      padRight: 0,
      ...all,
    };
  }
  // Without the size the buttons have the whole row left of the chevrons.
  const buttons = (download ? 1 : 0) + (open ? 1 : 0);
  const fitting = Math.max(
    0,
    Math.min(
      buttons,
      Math.floor((width - rest.start - rest.width) / (actions / buttons)),
    ),
  );
  // A focused button keeps its place, so keyboard focus is never on a hidden one.
  const dropOpenFirst = downloadFocused && download && open;
  const shownActions = {
    ...hidden,
    hideDownload:
      download && (dropOpenFirst ? fitting === 0 : fitting < buttons),
    hideOpen: open && (dropOpenFirst ? fitting < buttons : fitting === 0),
  };
  const kept = (actions / buttons) * fitting;
  if (detail === undefined)
    return {
      left: rest.start,
      detail,
      actionsAfter: false,
      padRight: 0,
      ...shownActions,
    };
  const sizeRoom =
    previewHeadingTextWidth(detail, fonts.detail) +
    spacing.detailMargin * 2 +
    spacing.gap;
  return {
    left: rest.start,
    detail: undefined,
    actionsAfter: true,
    padRight: Math.max(0, sizeRoom - kept),
    ...shownActions,
  };
}

export function visibleOutputPagerRect(
  rect: EditorWorldRect,
  canvas: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  scale = 1,
): EditorWorldRect | undefined {
  const left = Math.max(rect.x, canvas.left);
  const top = Math.max(rect.y, canvas.top);
  const right = Math.min(rect.x + rect.width, canvas.left + canvas.width);
  const bottom = Math.min(rect.y + rect.height, canvas.top + canvas.height);
  if (right - left < 150 * scale || bottom - top < 72 * scale) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Production occurrence mutation planner: the core trusted-plan pipeline
 * behind the canvas planner seam. Snapshot-backed planning keeps stale or
 * unresolvable intentions refusing by name instead of dispatching.
 */
export const coreOccurrencePlanner: OccurrenceMutationPlanner = {
  planOccurrenceLinkMutation,
};

export function occurrenceCompactionTarget(
  document: WorkflowDocument,
  link: EffectiveLink,
): { readonly graphId: string; readonly nodeId: string } | undefined {
  if (link.identity.kind === "parentLeg") {
    const delivery = link.identity.delivery;
    const graph = document.graphs[delivery.graph];
    const endpoint =
      delivery.kind === "link"
        ? graph?.links[delivery.linkId]?.to
        : delivery.to;
    if (!graph || !endpoint || !isPortEndpoint(endpoint)) return undefined;
    const node = graph.nodes[endpoint.node];
    return node?.dynamic !== undefined
      ? { graphId: graph.id, nodeId: node.id }
      : undefined;
  }
  const source = link.to.source;
  if (source.kind === "occurrence" && source.endpoint.kind === "boundary") {
    const endpoint = source.endpoint;
    let graph = document.graphs[document.root];
    for (const hop of endpoint.occurrence.instancePath) {
      const occurrence = graph?.nodes[hop];
      const bodyGraph = occurrence && subgraphDefIdOf(occurrence.type);
      graph = bodyGraph === undefined ? undefined : document.graphs[bodyGraph];
    }
    const node = graph?.nodes[endpoint.occurrence.node];
    return graph && node?.dynamic !== undefined
      ? { graphId: graph.id, nodeId: node.id }
      : undefined;
  }
  const endpoint = source.endpoint;
  if (!("node" in endpoint)) return undefined;
  const graphId =
    source.kind === "occurrence"
      ? link.to.graphId
      : "graphId" in link.identity
        ? link.identity.graphId
        : link.to.graphId;
  const node = document.graphs[graphId]?.nodes[endpoint.node];
  return node?.dynamic !== undefined ? { graphId, nodeId: node.id } : undefined;
}

function occurrenceMutationInvocation(args: {
  readonly document: WorkflowDocument;
  readonly resolver: Parameters<
    OccurrenceMutationPlanner["planOccurrenceLinkMutation"]
  >[1];
  readonly intention: OccurrenceLinkIntention;
  readonly invocation: CommandInvocation;
}): CommandInvocation {
  if (args.intention.kind !== "disconnect" && args.intention.kind !== "rewire")
    return args.invocation;
  const effective = effectiveOccurrenceTopology(
    args.document,
    args.resolver,
    args.intention.owner,
  );
  if (
    effective.diagnostics.some((diagnostic) => diagnostic.severity === "error")
  )
    return args.invocation;
  const identity = canonicalJson(args.intention.link);
  const link = [...effective.links, ...effective.projectedParentLinks].find(
    (candidate) => canonicalJson(candidate.identity) === identity,
  );
  const target = link && occurrenceCompactionTarget(args.document, link);
  if (target === undefined) return args.invocation;
  return {
    command: "batch",
    params: {
      invocations: [
        args.invocation,
        { command: "dynamic.compact", params: target },
      ],
    },
  } as CommandInvocation;
}

export async function dispatchOccurrenceIntention(args: {
  readonly document: WorkflowDocument;
  readonly resolver: Parameters<
    OccurrenceMutationPlanner["planOccurrenceLinkMutation"]
  >[1];
  readonly intention: OccurrenceLinkIntention;
  readonly planner: OccurrenceMutationPlanner | undefined;
  readonly scene?: Scene;
  readonly prepare?: Tab["store"]["prepareDispatch"];
  readonly dispatch: (
    invocation: CommandInvocation,
  ) => CommandOutcome | Promise<CommandOutcome>;
  readonly report: (diagnostics: readonly Diagnostic[]) => void;
}): Promise<CommandOutcome> {
  if (args.planner === undefined) {
    const diagnostics = [
      diag(
        "error",
        "command",
        "occurrence.link.plannerUnavailable",
        "Occurrence-local link editing is unavailable until its mutation planner is installed.",
      ),
    ];
    args.report(diagnostics);
    return { ok: false, diagnostics };
  }
  let document = args.document;
  let intention = args.intention;
  const before: CommandInvocation[] = [];
  let after: CommandInvocation[] = [];
  if (
    args.scene !== undefined &&
    args.prepare !== undefined &&
    intention.kind === "connect" &&
    intention.from.kind === "body" &&
    intention.to.kind === "body"
  ) {
    const endpoint = intention.to.endpoint;
    if (
      "node" in endpoint &&
      "port" in endpoint &&
      args.scene.nodes.some(
        (node) => node.id === endpoint.node && node.source !== undefined,
      )
    ) {
      const driver = args.scene.links.find(
        (link) =>
          link.drivesValue !== false &&
          link.to.kind === "port" &&
          link.to.node === endpoint.node &&
          link.to.port === endpoint.port &&
          link.effectiveIdentity?.kind === "occurrence",
      );
      const identity = driver?.effectiveIdentity;
      if (identity?.kind === "occurrence") {
        const topology = effectiveOccurrenceTopology(
          document,
          args.resolver,
          identity.owner,
        );
        const disconnect = args.planner.planOccurrenceLinkMutation(
          document,
          args.resolver,
          {
            kind: "disconnect",
            owner: identity.owner,
            bodyGraph: topology.bodyGraph.id,
            link: identity,
          },
        );
        if (!disconnect.ok) {
          args.report(disconnect.diagnostics);
          return { ok: false, diagnostics: disconnect.diagnostics };
        }
        before.push(disconnect.invocation);
      }
    }
    const routed = commandForScene(
      args.scene,
      {
        command: "link.connect",
        params: {
          graphId: intention.bodyGraph,
          from: intention.from.endpoint as unknown as Json,
          to: intention.to.endpoint as unknown as Json,
        },
      },
      document,
    );
    const commands =
      routed.command === "batch"
        ? ((routed.params as { invocations: unknown[] })
            .invocations as CommandInvocation[])
        : [routed];
    const index = commands.findIndex(
      (command) => command.command === "link.connect",
    );
    if (index !== -1) {
      before.push(...commands.slice(0, index));
      after = commands.slice(index + 1);
      if (before.length > 0) {
        // Plan against exposed wall ports, then publish the ports and local wire as one edit.
        const prepared = args.prepare({
          command: "batch",
          params: { invocations: before as unknown as Json[] },
        });
        if (!prepared.ok) {
          args.report(prepared.diagnostics);
          return prepared;
        }
        document = prepared.document;
      }
      const params = commands[index]!.params as { from: Json; to: Json };
      intention = {
        ...intention,
        from: {
          kind: "body",
          endpoint: params.from as unknown as typeof intention.from.endpoint,
        },
        to: {
          kind: "body",
          endpoint: params.to as unknown as typeof intention.to.endpoint,
        },
      };
    }
  }
  const resolver = documentResolver(document, args.resolver);
  const planned = args.planner.planOccurrenceLinkMutation(
    document,
    resolver,
    intention,
  );
  if (!planned.ok) {
    args.report(planned.diagnostics);
    return { ok: false, diagnostics: planned.diagnostics };
  }
  const invocation = occurrenceMutationInvocation({
    document,
    resolver,
    intention,
    invocation: planned.invocation,
  });
  return args.dispatch(
    before.length === 0 && after.length === 0
      ? invocation
      : {
          command: "batch",
          params: {
            invocations: [...before, invocation, ...after] as unknown as Json[],
          },
        },
  );
}

/** A Load node being added by a file drop, drawn where it will go until its file is added. */
interface PendingDropNode {
  readonly tab: Tab;
  readonly graphId: string;
  readonly signal: AbortSignal;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Where the node's picture will be, relative to the node. */
  readonly status: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly progress: () => number | undefined;
  readonly stop: () => void;
  readonly paint: (canvas: HTMLCanvasElement, scale: number) => void;
}

/** The graph with each node's values as the scene's occurrence shows them. */
function occurrenceValuesDef(
  def: GraphDef | undefined,
  scene: Scene,
): GraphDef | undefined {
  if (def === undefined) return undefined;
  let nodes: Record<string, GraphDef["nodes"][string]> | undefined;
  for (const sceneNode of scene.nodes) {
    const node = def.nodes[sceneNode.id];
    if (node === undefined || node.values === sceneNode.node.values) continue;
    nodes ??= { ...def.nodes };
    nodes[sceneNode.id] = { ...node, values: sceneNode.node.values };
  }
  return nodes === undefined
    ? def
    : { ...def, nodes: nodes as GraphDef["nodes"] };
}

export function CanvasHost(props: {
  app: AppState;
  host?: EditorHostContext;
  tooltips?: TooltipController;
  occurrencePlanner?: OccurrenceMutationPlanner;
  stoppedSession?: { readonly pending: boolean; readonly onCopy: () => void };
}) {
  const message = useAppMessage();
  const locale = useSignal(activeLocale);
  const tooltipOwner = Symbol("canvas-host");
  const [occurrencePlanner, setOccurrencePlanner] = createSolidSignal(
    props.occurrencePlanner,
  );
  const [gestureRefusal, setGestureRefusal] = createSolidSignal<{
    readonly id: number;
    readonly diagnostic: Diagnostic;
    readonly x: number;
    readonly y: number;
    readonly maxHeight: number;
    readonly contentMaxHeight: number;
    readonly input?: WireDropPin;
    readonly document?: WorkflowDocument;
    readonly read?: {
      readonly choices: readonly {
        readonly label: string;
        readonly invocation: CommandInvocation;
      }[];
      readonly valid: () => boolean;
      readonly commit: (invocation: CommandInvocation) => Promise<void>;
    };
  }>();
  const [readerMenu, setReaderMenu] = createSolidSignal<MenuAnchor>();
  let refusalElement: HTMLDivElement | undefined;
  let readerAction: HTMLButtonElement | undefined;
  let refusalFocus: HTMLElement | undefined;
  const dismissRefusal = (restoreFocus = false): void => {
    const hadFocus = refusalElement?.contains(document.activeElement) === true;
    setReaderMenu(undefined);
    setGestureRefusal(undefined);
    if (restoreFocus && hadFocus && refusalFocus?.isConnected)
      refusalFocus.focus();
  };
  const closeReaderMenu = (): void => {
    setReaderMenu(undefined);
    readerAction?.focus();
  };
  const [pendingDropNodes, setPendingDropNodes] = createSolidSignal<
    readonly PendingDropNode[]
  >([]);
  const [readingFirstFiles, setReadingFirstFiles] = createSolidSignal<
    readonly {
      readonly tab: Tab;
      readonly graphId: string;
      readonly nodeId: string;
      readonly keys: readonly string[];
      readonly previewKind?: NodePreview["kind"];
    }[]
  >([]);
  const [dropWorkflowChoice, setDropWorkflowChoice] = createSolidSignal<{
    readonly signal: AbortSignal;
    readonly name: string;
    readonly video: boolean;
    readonly x: number;
    readonly y: number;
    readonly open: () => void;
    readonly use?: () => void;
    readonly dismiss: () => void;
  }>();
  let gestureRefusalId = 0;
  let gestureRefusalTimer: ReturnType<typeof setTimeout> | undefined;
  let lastCanvasPointer: { readonly x: number; readonly y: number } | undefined;
  const [previewPointer, setPreviewPointer] = createSolidSignal<{
    readonly x: number;
    readonly y: number;
  }>();
  let canvasEl!: HTMLCanvasElement;
  let minimapEl!: HTMLCanvasElement;
  let canvasRenderer: CanvasRenderer | undefined;
  const tabs = useSignal(props.app.tabs);
  const globalActiveTabId = useSignal(props.app.activeTabId);
  // When hosted inside a split group, this editor shows the group's active
  // tab, which may differ from the app-global active tab.
  const activeTabId = (): string => props.host?.tabId() ?? globalActiveTabId();
  const hostFocused = (): boolean => props.host?.focused() ?? true;
  const executions = useSignal(props.app.store.executions);
  const iterationSelections = useSignal(props.app.iterationSelections);
  const overlayPins = useSignal(props.app.overlayPins);
  const lenses = useSignal(props.app.lenses);
  const backendsTick = useSignal(props.app.backendsTick);
  const tabTargets = useSignal(props.app.tabTargets);
  const pendingImports = useSignal(props.app.pendingImports);
  const settingsTick = useSignal(props.app.settings.changed);
  const problemFixesChanged = useSignal(props.app.problemFixes.changed);
  const adjustmentNotices = useSignal(props.app.adjustmentNotices);
  const conversionNotices = useSignal(props.app.conversionNotices);
  const [detailMinScale, setDetailMinScale] = createSolidSignal(
    defaultTokens.detailMinScale,
  );
  const extensionRevision = useSignal(props.app.extensionRevision);
  const selectionScopesChanged = useSignal(props.app.selectionScopesChanged);
  const comparisonCompilesChanged = useSignal(
    props.app.comparisonCompilesChanged,
  );
  const collabTabs = useSignal(props.app.collabTabs);
  const boardWorkflowJump = useSignal(props.app.boardWorkflowJump);
  const modalPanel = useSignal(props.app.modalPanel);
  const diagnosticFocus = useSignal(props.app.diagnosticFocus);
  const boundaryFocus = useSignal(props.app.boundaryFocus);
  const problems = useSignal(props.app.problems);
  const reviewReplacements = (): boolean => (
    settingsTick(),
    props.app.settings.get<boolean>("execution.reviewUpgrades")
  );
  // Scene/widget diagnostics for THIS editor instance. The app-level
  // solveDiagnostics signal mirrors the focused instance only, so an
  // unfocused split sibling keeps its own rail without clobbering the
  // Problems panel.
  const [instanceDiagnostics, setInstanceDiagnostics] = createSolidSignal<
    readonly Diagnostic[]
  >([]);
  const [diagnosticsKnown, setDiagnosticsKnown] = createSolidSignal(false);

  const activeTab = (): Tab | undefined =>
    tabs().find((t) => t.id === activeTabId());
  const diagnosticsKey = (tab: Tab) => {
    const backend = props.app.backendForTab(tab);
    return {
      owner: tab.store,
      key: JSON.stringify([
        "scene-diagnostics",
        backend.id,
        backend.protocol === "dinkster"
          ? backend.connection.principalGeneration.get()
          : 0,
      ]),
    };
  };
  let diagnosticsScope: ReturnType<typeof diagnosticsKey> | undefined;
  createEffect(() => {
    backendsTick();
    tabTargets();
    const tab = activeTab();
    const key = tab === undefined ? undefined : diagnosticsKey(tab);
    if (
      key?.owner === diagnosticsScope?.owner &&
      key?.key === diagnosticsScope?.key
    )
      return;
    diagnosticsScope = key;
    const held =
      key === undefined
        ? undefined
        : retainedPageValue<{
            readonly document: WorkflowDocument;
            readonly diagnostics: readonly Diagnostic[];
          }>({ retained: key });
    const current =
      held !== undefined &&
      tab !== undefined &&
      sameExecutionDocument(held.document, tab.store.doc);
    batch(() => {
      setInstanceDiagnostics(current ? held.diagnostics : []);
      setDiagnosticsKnown(current);
    });
  });

  const showGestureRefusal = (
    diagnostics: readonly Diagnostic[],
    wire?: {
      readonly input: NonNullable<ReturnType<typeof gestureRefusal>>["input"];
      readonly read?: NonNullable<ReturnType<typeof gestureRefusal>>["read"];
    },
  ): void => {
    const diagnostic = diagnostics[0];
    if (diagnostic === undefined) return;
    if (
      diagnostic.code !== "Frozen" &&
      diagnostic.code !== "subgraph.extract.mixedSurfaces" &&
      diagnostic.code !== "replacement.unstable" &&
      diagnostic.code !== "compile.region.bypassUnsupported" &&
      wire === undefined
    ) {
      props.app.showTransientStatus(
        (diagnostic?.code.startsWith("solve.") ||
          diagnostic?.code === "subgraph.flatten.repeatUnsupported" ||
          diagnostic?.code === "subgraph.flatten.modeUnsupported" ||
          diagnostic?.code === "boundary.tapUnsupported" ||
          diagnostic?.code === "boundary.choiceOptionsMismatch" ||
          diagnostic?.code === "clipboard.recursive" ||
          diagnostic?.code === "region.listNeedsEachItem") &&
          diagnostic.message
          ? diagnostic.message
          : message(
              diagnostic?.code === "dynamic.notReorderable"
                ? "canvas.members.cannotReorder"
                : "canvas.editRefused",
            ),
        { tone: "info" },
        "canvas-gesture-refusal",
      );
      return;
    }
    const canvas = canvasEl?.getBoundingClientRect();
    const point = lastCanvasPointer ?? {
      x:
        canvas === undefined
          ? window.innerWidth / 2
          : canvas.left + canvas.width / 2,
      y:
        canvas === undefined
          ? window.innerHeight / 2
          : canvas.top + canvas.height / 2,
    };
    const x = Math.max(12, Math.min(point.x + 12, window.innerWidth - 360));
    const y = Math.max(12, Math.min(point.y + 12, window.innerHeight - 120));
    setReaderMenu(undefined);
    refusalFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined;
    const tab = activeTab();
    setGestureRefusal({
      id: ++gestureRefusalId,
      diagnostic,
      x,
      y,
      maxHeight: Math.max(0, window.innerHeight - y - 12),
      contentMaxHeight: Math.max(0, window.innerHeight - y - 34),
      ...(wire?.input === undefined ? {} : { input: wire.input }),
      ...(wire === undefined || tab === undefined
        ? {}
        : { document: tab.store.doc }),
      ...(wire?.read === undefined ? {} : { read: wire.read }),
    });
    if (gestureRefusalTimer !== undefined) clearTimeout(gestureRefusalTimer);
    if (wire?.read === undefined)
      gestureRefusalTimer = setTimeout(() => dismissRefusal(), 4_000);
  };

  const wireTypeRefusalText = (
    from: TypeExpr,
    to: TypeExpr,
    pin: WireDropPin,
  ): string => {
    const tab = activeTab();
    const names =
      tab === undefined
        ? undefined
        : props.app.registryForTab(tab)?.typeDisplayNames;
    if (pin.receiverName === undefined || pin.sourceName === undefined)
      return `Expected ${typeProblemWords(to, "value", names)}; got ${typeProblemWords(from, "value", names)}.`;
    const fromList = cardinalityOf(from) === "list";
    const toList = cardinalityOf(to) === "list";
    return message("canvas.wire.typeRefused", {
      receiver:
        pin.inputName === undefined
          ? pin.receiverName
          : `${pin.receiverName} ${pin.inputName}`,
      sender: pin.sourceName,
      expected:
        fromList && !toList
          ? "one value"
          : typeProblemWords(to, "value", names),
      actual:
        fromList && !toList
          ? "a list"
          : !fromList && toList
            ? "one value"
            : typeProblemWords(from, "value", names),
    });
  };

  const showWireRefusal = (
    diagnostics: readonly Diagnostic[],
    pin: WireDropPin,
    types?: { readonly from: TypeExpr; readonly to: TypeExpr },
  ): void => {
    const diagnostic = diagnostics[0];
    if (diagnostic === undefined) return;
    if (diagnostic.code === "Frozen") {
      showGestureRefusal(diagnostics);
      return;
    }
    const text =
      diagnostic.code === "wire.typeRefused" && types !== undefined
        ? wireTypeRefusalText(types.from, types.to, pin)
        : diagnostic.code === "boundary.tapUnsupported"
          ? diagnostic.message
          : message(
              diagnostic.code === "wire.direction"
                ? "canvas.wire.direction"
                : diagnostic.code === "link.selfLoop"
                  ? "canvas.wire.selfLoop"
                  : diagnostic.code === "boundary.duplicateBind"
                    ? "canvas.wire.boundaryDriven"
                    : diagnostic.code ===
                        "occurrence.topology.definitionReferenced"
                      ? "canvas.wire.useDriven"
                      : diagnostic.code === "link.tapCycle"
                        ? "canvas.wire.fieldCycle"
                        : diagnostic.code === "wire.fieldThroughOutputs"
                          ? "canvas.wire.fieldThroughOutputs"
                          : diagnostic.code === "wire.rerouteUnfed"
                            ? "canvas.wire.rerouteUnfed"
                            : "canvas.wire.refused",
            );
    const rect = canvasEl.getBoundingClientRect();
    const viewport = editorViewport();
    showGestureRefusal([{ ...diagnostic, message: text }], {
      input: {
        ...pin,
        x: rect.left + viewport.x + pin.x * viewport.scale,
        y: rect.top + viewport.y + pin.y * viewport.scale,
        nodeTop: rect.top + viewport.y + pin.nodeTop * viewport.scale,
        nodeBottom: rect.top + viewport.y + pin.nodeBottom * viewport.scale,
      },
    });
  };

  createEffect(
    on(
      useSignal(props.app.frozenEditRefusal),
      (attempt) => {
        if (attempt?.tabId === activeTabId()) {
          showGestureRefusal([
            diag("info", "command", "Frozen", message("frozen.editHint")),
          ]);
        }
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      activeTabId,
      (next, previous) => {
        if (next !== previous) dismissRefusal();
      },
      { defer: true },
    ),
  );

  const refuseFrozenEdit = (): boolean => {
    const tab = activeTab();
    if (!tab || !isReadOnlyTab(tab)) return false;
    props.app.refuseFrozenEdit(tab);
    return true;
  };

  const logGestureRefusal = (diagnostics: readonly Diagnostic[]): void => {
    for (const diagnostic of diagnostics) {
      props.app.recordHostLog(
        diagnostic.severity === "warning" ? "warn" : diagnostic.severity,
        "canvas",
        `${diagnostic.code}: ${diagnostic.message}`,
      );
    }
  };

  const reportGestureRefusal = (
    diagnostics: readonly Diagnostic[],
    input?: WireDropPin,
  ): void => {
    logGestureRefusal(diagnostics);
    showGestureRefusal(
      diagnostics,
      input === undefined ? undefined : { input },
    );
  };

  onCleanup(() => {
    if (gestureRefusalTimer !== undefined) clearTimeout(gestureRefusalTimer);
  });

  // The ACTIVE tab's backend schema registry (backends are never merged; a
  // tab targeting backend B must render with B's schemas). A MEMO, not a
  // plain function: backendsTick bumps on every connection status change
  // (ws flaps, reconnects), but downstream effects - above all the scene
  // effect, which closes menus/editors on rerun - must only react when the
  // registry REFERENCE actually changes.
  const registry = createMemo((): ReturnType<AppState["registryForTab"]> => {
    backendsTick();
    tabTargets();
    const tab = activeTab();
    return tab ? props.app.registryForTab(tab) : props.app.registry.get();
  });
  // What the scene draws from until the active tab's backend answers.
  const keptRegistry = createMemo(
    (): ReturnType<AppState["keptRegistryForTab"]> => {
      backendsTick();
      tabTargets();
      const tab = activeTab();
      return tab ? props.app.keptRegistryForTab(tab) : undefined;
    },
  );
  const catalogPending = createMemo(() => {
    backendsTick();
    tabTargets();
    const tab = activeTab();
    // A saved table can draw the editable workflow while the live catalog loads.
    return (
      tab !== undefined &&
      !isReadOnlyTab(tab) &&
      ([...pendingImports()].some(
        (store) => props.app.liveTabContinuing(store) === tab,
      ) ||
        (registry() === undefined &&
          keptRegistry() === undefined &&
          !["error", "waiting"].includes(
            props.app.backendForTab(tab).schemaState.get().status,
          )))
    );
  });
  const widgetRegistry = createMemo(() => {
    registry();
    return props.app.widgetRegistryForTab(activeTab());
  });
  const widgetPainter = createMemo(() =>
    createRegistryPainter(widgetRegistry()),
  );

  // Bumped whenever the active tab's document or graph stack changes; the
  // scene effect depends on it. Subscriptions rebind on tab switch.
  const [docTick, setDocTick] = createSolidSignal(0);
  createEffect(() => {
    docTick();
    registry();
    tabTargets();
    const refusal = gestureRefusal();
    if (
      (refusal?.document !== undefined &&
        refusal.document !== activeTab()?.store.doc) ||
      (refusal?.read !== undefined && !refusal.read.valid())
    )
      dismissRefusal();
  });
  onMount(() => {
    const outside = (event: PointerEvent): void => {
      if (
        gestureRefusal()?.input === undefined ||
        refusalElement?.contains(event.target as Node)
      )
        return;
      if (readerMenu() !== undefined) {
        if ((event.target as Element)?.closest?.(".context-menu-cascade"))
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeReaderMenu();
      } else dismissRefusal();
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || gestureRefusal()?.input === undefined)
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (readerMenu() !== undefined) closeReaderMenu();
      else dismissRefusal(true);
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    onCleanup(() => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    });
  });
  const [widgetA11yTargets, setWidgetA11yTargets] = createSolidSignal<
    readonly {
      id: string;
      label: string;
      target?: unknown;
      pressed?: boolean;
      disabled?: boolean;
      activate?: () => void;
      focus?: () => void;
    }[]
  >([]);
  const widgetA11yById = createMemo(
    () => new Map(widgetA11yTargets().map((item) => [item.id, item])),
  );
  const [previewA11yTargets, setPreviewA11yTargets] = createSolidSignal<
    readonly CanvasPreviewA11yTarget[]
  >([]);
  const [semanticScene, setSemanticScene] = createSolidSignal<{
    readonly owner: string;
    readonly items: readonly CanvasSemanticItem[];
  }>({ owner: "empty", items: [] });
  const [semanticSource, setSemanticSource] = createSolidSignal<{
    readonly owner: string;
    readonly source: CanvasSemanticSource;
  }>();
  const [semanticFocused, setSemanticFocused] = createSolidSignal(false);
  createEffect(() => {
    const current = semanticSource();
    const focused = semanticFocused();
    if (
      focused &&
      current !== undefined &&
      window.__dinksterTest !== undefined
    ) {
      window.__dinksterTest.semanticDerivations += 1;
    }
    setSemanticScene({
      owner: current?.owner ?? "empty",
      items:
        focused && current !== undefined
          ? buildCanvasSemanticItems(current.source)
          : [],
    });
  });
  let semanticTargetSelected: (target: CanvasSemanticTarget) => boolean = () =>
    false;
  let activateSemanticTarget: (target: CanvasSemanticTarget) => void = () => {};
  let focusSemanticTarget: (
    item: CanvasSemanticItem | undefined,
  ) => void = () => {};
  let semanticPinPoint: (
    item: CanvasSemanticItem,
  ) => { x: number; y: number } | undefined = () => undefined;
  let focusCanvas = (): void => {};
  const [editorViewport, setEditorViewport] = createSolidSignal({
    x: 0,
    y: 0,
    scale: 1,
  });
  const [settledEditorViewport, setSettledEditorViewport] = createSolidSignal({
    x: 0,
    y: 0,
    scale: 1,
  });
  const [canvasClientRect, setCanvasClientRect] = createSolidSignal({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const [mediaPreviews, setMediaPreviews] = createSolidSignal<
    readonly {
      readonly id: string;
      readonly title: string;
      readonly node: EditorWorldRect;
      readonly preview: EditorWorldRect;
      readonly media: NodePreview;
      readonly sourceKey: string | undefined;
      readonly loading: boolean;
    }[]
  >([]);
  const [valuePreviews, setValuePreviews] = createSolidSignal<
    readonly {
      readonly id: string;
      readonly node: EditorWorldRect;
      readonly preview: EditorWorldRect;
      readonly value: NodePreview & { readonly value: NodeValueContent };
    }[]
  >([]);
  const [activeCanvasMedia, setActiveCanvasMedia] = createSolidSignal<
    ReadonlySet<string>
  >(new Set());
  const [editorSpaces, setEditorSpaces] = createSolidSignal<
    readonly EditorSpaceItem[]
  >([]);
  const [editorSummaries, setEditorSummaries] =
    createSolidSignal<EditorSummaryMap>({});
  const [editorDrafts, setEditorDrafts] = createSolidSignal<
    ReadonlyMap<
      string,
      {
        readonly nodeId: string;
        readonly values: Readonly<Record<string, Json>>;
      }
    >
  >(new Map());
  const [editorMeasurements, setEditorMeasurements] = createSolidSignal<{
    readonly scope: string;
    readonly controls: Readonly<
      Record<string, Readonly<Record<string, number>>>
    >;
  }>({ scope: "", controls: {} });
  const measureEditorControls = (
    item: EditorSpaceItem,
    height: number,
  ): void => {
    const tab = activeTab();
    if (tab === undefined) return;
    const scope = `${tab.id}:${currentGraphId(tab)}:${(viewInstancePath(tab) ?? []).join("/")}`;
    setEditorMeasurements((previous) => {
      const controls = previous.scope === scope ? previous.controls : {};
      if (controls[item.nodeId]?.[item.row.valueKey] === height)
        return previous;
      return {
        scope,
        controls: {
          ...controls,
          [item.nodeId]: {
            ...controls[item.nodeId],
            [item.row.valueKey]: height,
          },
        },
      };
    });
  };
  let editorPictureHeights:
    | Pick<
        InteractionController,
        "previewPictureHeight" | "commitPictureHeight"
      >
    | undefined;
  const presentationNodes = new Map<
    string,
    ReturnType<typeof createSolidSignal<SceneNode | undefined>>
  >();
  const paintedNodeFor = (nodeId: string): SceneNode | undefined =>
    presentationNodes.get(nodeId)?.[0]();
  let nodePresentationForPaint: CanvasRenderer["nodePresentationForPaint"] =
    () => ({ opacity: 1, scale: 1 });
  let rowPresentationForPaint: CanvasRenderer["rowPresentationForPaint"] =
    () => ({ opacity: 1, scale: 1 });
  const editorSpacePaint = mapArray(editorSpaces, (item) =>
    createMemo(() => {
      const node = paintedNodeFor(item.nodeId);
      if (node === undefined) return [];
      const row = node.layout.rows.find(
        (row) =>
          row.kind === "editorSpace" && row.valueKey === item.row.valueKey,
      );
      if (row?.kind !== "editorSpace") return [];
      const presentation = rowPresentationForPaint(node.id, row);
      const top = Math.max(
        node.layout.headerHeight,
        presentation.clip?.y ?? node.layout.headerHeight,
      );
      const bottom = Math.min(
        node.layout.height,
        presentation.clip === undefined
          ? node.layout.height
          : presentation.clip.y + presentation.clip.height,
      );
      return [
        {
          ...item,
          row,
          opacity: presentation.opacity,
          paintScale: presentation.scale,
          clip: {
            x: 0,
            y: top,
            width: node.layout.width,
            height: Math.max(0, bottom - top),
          },
          node: {
            x: node.x,
            y: node.y,
            width: node.layout.width,
            height: node.layout.height,
          },
          space: {
            x: row.inset,
            y: row.y,
            width: row.width ?? node.layout.width - row.inset * 2,
            height: row.height - defaultTokens.rowGeometry.fieldInsetY,
          },
        },
      ];
    }),
  );
  const liveEditorSpaces = createMemo(() =>
    editorSpacePaint().flatMap((item) => item()),
  );
  const editorSpaceByKey = createMemo(
    () => new Map(liveEditorSpaces().map((item) => [item.key, item])),
  );
  /** Later nodes cover earlier nodes' DOM contents. */
  const [paintedNodeOrder, setPaintedNodeOrder] = createSolidSignal<
    readonly string[]
  >([]);
  const sameWorldRects = (
    a: readonly EditorWorldRect[],
    b: readonly EditorWorldRect[],
  ): boolean =>
    a.length === b.length &&
    a.every(
      (r, i) =>
        r.x === b[i]!.x &&
        r.y === b[i]!.y &&
        r.width === b[i]!.width &&
        r.height === b[i]!.height,
    );
  const sameStringKeys = (
    a: readonly string[],
    b: readonly string[],
  ): boolean =>
    a.length === b.length && a.every((key, index) => key === b[index]);
  /** The screen rectangles of nodes drawn in front of a node's DOM contents. */
  const nodeCovers = (nodeId: string): readonly EditorWorldRect[] => {
    const nodes = paintedNodeOrder();
    const at = nodes.indexOf(nodeId);
    if (at < 0) return [];
    const viewport = editorViewport();
    const canvas = canvasClientRect();
    return nodes.slice(at + 1).flatMap((id) => {
      const node = paintedNodeFor(id);
      if (node === undefined || node.frame !== undefined) return [];
      const box = {
        x: node.x,
        y: node.y,
        width: node.layout.width,
        height: node.layout.height,
      };
      const screen = mediaScreenRect(
        { x: 0, y: 0, width: 0, height: 0 },
        box,
        viewport,
        canvas,
      );
      return screen === undefined ? [] : [screen];
    });
  };
  const editorCovers = (
    item: Pick<EditorSpaceItem, "nodeId" | "node" | "space">,
  ): readonly EditorWorldRect[] => {
    const space = mediaScreenRect(
      item.node,
      item.space,
      editorViewport(),
      canvasClientRect(),
    );
    return space === undefined
      ? []
      : nodeCovers(item.nodeId).filter(
          (box) =>
            box.x < space.x + space.width &&
            box.x + box.width > space.x &&
            box.y < space.y + space.height &&
            box.y + box.height > space.y,
        );
  };
  const audioRecorders = createAudioRecorders();
  const visibleEditorSpaceKeys = createMemo(
    (): readonly string[] => {
      const viewport = settledEditorViewport();
      if (viewport.scale < detailMinScale()) return [];
      const canvas = canvasClientRect();
      return boundedVisibleOverlayKeys(
        liveEditorSpaces(),
        (item) => item.key,
        (item) =>
          mediaScreenRect(item.node, item.space, viewport, canvas) !==
          undefined,
        (item) => selectedNodeIds().has(item.nodeId),
      );
    },
    [],
    { equals: sameStringKeys },
  );
  // 3D views pressed while still, most recent first: each takes a live place ahead of the views by distance.
  const [wokenModelViews, setWokenModelViews] = createSolidSignal<
    readonly string[]
  >([]);
  /**
   * The 3D views that run a live WebGL view: those on screen nearest the
   * view's centre, at most LIVE_MODEL_VIEWS; the others show a still picture.
   */
  const liveModelViews = createMemo((): ReadonlySet<string> => {
    const viewport = settledEditorViewport();
    const canvas = canvasClientRect();
    const centre = {
      x: (canvas.width / 2 - viewport.x) / viewport.scale,
      y: (canvas.height / 2 - viewport.y) / viewport.scale,
    };
    const woken = wokenModelViews();
    const distance = (item: EditorSpaceItem): number => {
      const node = item.node;
      return Math.hypot(
        node.x + item.space.x + item.space.width / 2 - centre.x,
        node.y + item.space.y + item.space.height / 2 - centre.y,
      );
    };
    const views = visibleEditorSpaceKeys().flatMap((key) => {
      const item = editorSpaceByKey().get(key);
      return item?.row.viewId === "core.load3d" ? [item] : [];
    });
    const rank = (item: EditorSpaceItem): number => {
      const at = woken.indexOf(item.key);
      return at < 0 ? woken.length : at;
    };
    return new Set(
      views
        .sort(
          (left, right) =>
            rank(left) - rank(right) || distance(left) - distance(right),
        )
        .slice(0, LIVE_MODEL_VIEWS)
        .map((item) => item.key),
    );
  });
  const [selectedNodeIds, setSelectedNodeIds] = createSolidSignal<
    ReadonlySet<string>
  >(new Set());
  const setCanvasMediaActive = (id: string, active: boolean): void => {
    setActiveCanvasMedia((current) => {
      if (current.has(id) === active) return current;
      const next = new Set(current);
      if (active) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  createEffect(() => {
    activeTabId();
    setActiveCanvasMedia(new Set<string>());
  });
  const livePreview = <
    T extends {
      readonly id: string;
      readonly node: EditorWorldRect;
      readonly preview: EditorWorldRect;
      readonly media?: NodePreview;
      readonly output?: ExecutedImagePreview;
    },
  >(
    item: T,
  ): T & { opacity: number; paintScale: number } => {
    const node = paintedNodeFor(item.id);
    const preview = node?.layout.preview;
    const paint = nodePresentationForPaint(item.id);
    return {
      ...item,
      opacity:
        paint.opacity *
        (item.media?.dimmed === true
          ? canvasPaintTokens.widget.inactiveOpacity
          : 1),
      paintScale: paint.scale,
      ...(node === undefined
        ? {}
        : {
            node: {
              x: node.x,
              y: node.y,
              width: node.layout.width,
              height: node.layout.height,
            },
          }),
      ...(preview === undefined
        ? {}
        : {
            preview:
              item.output !== undefined &&
              (preview.compact === true ||
                (item.output.refusal === undefined &&
                  (item.output.mediaKind === undefined ||
                    item.output.mediaKind === "image")))
                ? preview
                : splitPreviewRect(
                    preview,
                    defaultTokens.previewCaptionHeight,
                    item.media?.savedCaptionHeight,
                  ).media,
          }),
    };
  };
  const mediaPreviewById = createMemo(
    () => new Map(mediaPreviews().map((item) => [item.id, livePreview(item)])),
  );
  const [outputPages, setOutputPages] = createSolidSignal<
    ReadonlyMap<string, number>
  >(new Map());
  const [outputImagePreviews, setOutputImagePreviews] = createSolidSignal<
    readonly {
      readonly id: string;
      readonly title: string;
      readonly node: EditorWorldRect;
      readonly preview: EditorWorldRect;
      readonly output: ExecutedImagePreview;
      readonly play?: Parameters<typeof NodeOutputPager>[0]["play"];
      readonly download?: NodePreview["download"];
      readonly heading?: {
        readonly state: string | undefined;
        readonly size: string | undefined;
        readonly color: string | undefined;
      };
    }[]
  >([]);
  createEffect(() => {
    const live = new Set([
      ...mediaPreviews().map((item) => `media:${item.id}`),
      ...outputImagePreviews().map((item) => `pager:${item.output.key}`),
    ]);
    setActiveCanvasMedia((current) => retainActiveOverlayKeys(current, live));
  });
  const outputImagePreviewByKey = createMemo(
    () =>
      new Map(
        outputImagePreviews().map((item) => [
          item.output.key,
          livePreview(item),
        ]),
      ),
  );
  const outputImagePreviewFor = (key: string) =>
    outputImagePreviewByKey().get(key);
  const [outputViewerKey, setOutputViewerKey] = createSolidSignal<string>();
  const visibleMediaPreviewIds = createMemo(
    (): readonly string[] => {
      const viewport = settledEditorViewport();
      if (viewport.scale < detailMinScale()) return [];
      const canvas = canvasClientRect();
      const active = activeCanvasMedia();
      const selected = selectedNodeIds();
      return boundedVisibleOverlayKeys(
        [...mediaPreviewById().values()],
        (item) => item.id,
        (item) =>
          mediaScreenRect(item.node, item.preview, viewport, canvas) !==
          undefined,
        (item) => active.has(`media:${item.id}`) || selected.has(item.id),
      );
    },
    [],
    { equals: sameStringKeys },
  );
  const valuePreviewById = createMemo(
    () => new Map(valuePreviews().map((item) => [item.id, livePreview(item)])),
  );
  const visibleValuePreviewIds = createMemo(
    (): readonly string[] => {
      const viewport = settledEditorViewport();
      if (viewport.scale < detailMinScale()) return [];
      const canvas = canvasClientRect();
      const selected = selectedNodeIds();
      return boundedVisibleOverlayKeys(
        [...valuePreviewById().values()],
        (item) => item.id,
        (item) =>
          mediaScreenRect(item.node, item.preview, viewport, canvas) !==
          undefined,
        (item) => selected.has(item.id),
      );
    },
    [],
    { equals: sameStringKeys },
  );
  const visibleOutputPreviewKeys = createMemo(
    (): readonly string[] => {
      const viewport = settledEditorViewport();
      if (viewport.scale < detailMinScale()) return [];
      const canvas = canvasClientRect();
      const active = activeCanvasMedia();
      const selected = selectedNodeIds();
      const viewer = outputViewerKey();
      return boundedVisibleOverlayKeys(
        [...outputImagePreviewByKey().values()].filter(
          (item) =>
            item.output.count > 1 ||
            item.download !== undefined ||
            item.output.batch !== undefined ||
            item.output.refusal !== undefined ||
            item.output.images[item.output.index]?.virtualPath !== undefined,
        ),
        (item) => item.output.key,
        (item) => {
          const rect = mediaScreenRect(
            item.node,
            item.preview,
            viewport,
            canvas,
          );
          // A refusal's alert is not drawn, so it needs no room for controls;
          // heading controls are clipped to the canvas with their row.
          return (
            rect !== undefined &&
            (item.output.refusal !== undefined ||
              item.heading !== undefined ||
              visibleOutputPagerRect(rect, canvas, viewport.scale) !==
                undefined)
          );
        },
        (item) =>
          active.has(`pager:${item.output.key}`) ||
          selected.has(item.id) ||
          viewer === item.output.key,
      );
    },
    [],
    { equals: sameStringKeys },
  );
  const outputViewerPreview = createMemo(() => {
    const key = outputViewerKey();
    return key === undefined ? undefined : outputImagePreviewFor(key);
  });
  const outputViewerProvenance = (): ExecutionOutputProvenance | undefined => {
    executions();
    overlayPins();
    backendsTick();
    const tab = activeTab();
    const execution =
      tab === undefined ? undefined : props.app.executionForTab(tab);
    if (execution === undefined) return undefined;
    return executionOutputProvenance(
      execution,
      props.app.backendFor(execution.ref.connection),
      props.app.backends.get().length > 1,
    );
  };
  const outputViewer = createMemo(() => {
    const preview = outputViewerPreview();
    const provenance = outputViewerProvenance();
    return preview === undefined || provenance === undefined
      ? undefined
      : { preview, provenance };
  });
  const closeOutputViewer = (): void => {
    const key = outputViewerKey();
    setOutputViewerKey(undefined);
    if (key === undefined) return;
    queueMicrotask(() => {
      const pager = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="node-output-pager"]',
        ),
      ].find((element) => element.dataset["outputKey"] === key);
      pager?.querySelector<HTMLButtonElement>(".node-output-open")?.focus();
    });
  };
  createEffect(() => {
    if (outputViewerKey() !== undefined && outputViewerPreview() === undefined)
      setOutputViewerKey(undefined);
  });
  // Open on a node's video or sound shows the media the node plays now. The
  // item stays the same object while that media does, so a preview refresh
  // does not restart the viewer's player.
  const [mediaViewerId, setMediaViewerId] = createSolidSignal<string>();
  const [mediaViewerIndex, setMediaViewerIndex] = createSolidSignal(0);
  const mediaViewerItem = createMemo<
    { readonly item: ExecutedImage; readonly title: string } | undefined
  >((previous) => {
    const id = mediaViewerId();
    const current = id === undefined ? undefined : mediaPreviewById().get(id);
    const media = current?.media;
    if (
      id === undefined ||
      current === undefined ||
      media?.src === undefined ||
      (media.kind !== "video" && media.kind !== "audio")
    )
      return undefined;
    if (
      previous?.item.runtimeId === id &&
      previous.item.media?.src === media.src &&
      previous.item.media?.audio?.identity === media.audio?.identity &&
      previous.title === current.title
    )
      return previous;
    return {
      title: current.title,
      item: {
        key: `media:${id}:${media.audio?.identity ?? media.src}`,
        runtimeId: id,
        outputId: "preview",
        descriptorIndex: 0,
        url: media.src,
        kind: "asset",
        mediaType:
          media.mime?.startsWith(`${media.kind}/`) === true
            ? media.mime
            : `${media.kind}/${media.kind === "video" ? "mp4" : "wav"}`,
        media,
        ...(media.download === undefined ? {} : { name: media.download.name }),
      },
    };
  });
  const mediaViewerProvenance = (title: string): ExecutionOutputProvenance => {
    const base = outputViewerProvenance();
    return {
      backendId: base?.backendId ?? "",
      backendLabel: base?.backendLabel ?? "",
      backendAvailable: base?.backendAvailable ?? false,
      showBackend: base?.showBackend ?? false,
      workflowName: base?.workflowName ?? activeTab()?.title ?? "",
      nodeTitle: () => title,
    };
  };
  const closeMediaViewer = (): void => {
    const id = mediaViewerId();
    setMediaViewerId(undefined);
    if (id === undefined) return;
    queueMicrotask(() => {
      const overlay = [
        ...document.querySelectorAll<HTMLElement>(".node-media-overlay"),
      ].find((element) => element.dataset["nodeId"] === id);
      overlay?.querySelector<HTMLButtonElement>(".node-output-open")?.focus();
    });
  };
  createEffect(() => {
    if (mediaViewerId() !== undefined && mediaViewerItem() === undefined)
      setMediaViewerId(undefined);
  });
  createEffect(() => {
    const tab = activeTab();
    if (!tab) return;
    const bump = () => setDocTick((n) => n + 1);
    const unsubDoc = tab.store.document.subscribe(bump);
    const unsubStack = tab.graphStack.subscribe(bump);
    // The drilled scene derives occurrence topology from viewInstancePath,
    // so an instancePath write must rebuild even when the graph stack is
    // untouched (occurrence switch, or a write landing after the stack's).
    const unsubPath = tab.instancePath.subscribe(bump);
    // Extension gate flips add/remove widget kinds and menu contributions;
    // the scene must rebuild so gated widgets fall back (and return).
    const unsubExtensions = props.app.extensions.changed.subscribe(() => {
      setMenu(undefined);
      bump();
    });
    onCleanup(() => {
      unsubDoc();
      unsubStack();
      unsubPath();
      unsubExtensions();
    });
  });

  const [editor, setEditor] = createSolidSignal<WidgetEditorState | undefined>(
    undefined,
  );
  const [widgetDraft, setWidgetDraft] = createSolidSignal<{
    readonly editor: WidgetEditorState;
    readonly value: Json;
  }>();
  const [secretEditor, setSecretEditor] = createSolidSignal<{
    readonly tab: Tab;
    readonly backend: Backend;
    readonly principal: number;
    readonly name: string;
    readonly chooseName: (name: string) => Promise<void>;
  }>();
  const [secretRevision, setSecretRevision] = createSolidSignal(0);
  const [secretFacts, setSecretFacts] = createSolidSignal<Record<string, Json>>(
    {},
  );
  let secretOpenRequest = 0;
  let secretContextTab: Tab | undefined;
  let secretContextBackend: Backend | undefined;
  const secretContextIsCurrent = (
    tab: Tab,
    backend: Backend,
    principal: number,
  ): boolean => {
    const current = activeTab();
    return (
      current !== undefined &&
      props.app.liveTabContinuing(tab.store) === current &&
      props.app.backendForTab(current) === backend &&
      backend.connection.principalGeneration.get() === principal
    );
  };
  onCleanup(() => {
    secretOpenRequest++;
  });
  createEffect(() => {
    backendsTick();
    tabTargets();
    const tab = activeTab();
    const backend =
      tab === undefined ? undefined : props.app.backendForTab(tab);
    if (
      backend !== secretContextBackend ||
      (tab !== secretContextTab &&
        (secretContextTab === undefined ||
          props.app.liveTabContinuing(secretContextTab.store) !== tab))
    ) {
      secretOpenRequest++;
      secretContextTab = tab;
      secretContextBackend = backend;
      setSecretEditor(undefined);
      setSecretFacts({});
    }
  });
  createEffect(() => {
    backendsTick();
    tabTargets();
    const tab = activeTab();
    if (tab === undefined) return;
    const backend = props.app.backendForTab(tab);
    onCleanup(
      backend.connection.principalGeneration.subscribe(() => {
        secretOpenRequest++;
        setSecretEditor(undefined);
        setSecretFacts({});
        setSecretRevision((revision) => revision + 1);
      }),
    );
    onCleanup(
      backend.connection.secretRevision.subscribe(() =>
        setSecretRevision((revision) => revision + 1),
      ),
    );
  });
  // An in-row editor that handed its row to a popover, which leaves the row drawn.
  const [rowHandedOff, setRowHandedOff] = createSolidSignal<
    WidgetEditorState | undefined
  >(undefined);
  // The row the keyboard is on while nothing is open; only the keyboard sets it.
  const [rowFocus, setRowFocus] = createSolidSignal<RowFocusState | undefined>(
    undefined,
  );
  const editorRestoresCanvasFocus = (state: WidgetEditorState): boolean =>
    state.spec?.widgetType !== "ASSET" || state.inRow !== undefined;
  let editorDocumentRevision: number | undefined;
  let editorExtensionsGeneration: number | undefined;
  // Reduce the open widget editor to app-level focus facts for the Context
  // panel; value-source editors carry no node identity and publish nothing.
  // Only the focused instance publishes, and it retracts only the exact
  // facts it published, so an unfocused split sibling never clears or
  // overwrites the focused instance's publication.
  let publishedWidgetFocus:
    | { nodeId: string; valueKey: string; label: string }
    | undefined;
  const retractWidgetFocus = (): void => {
    if (
      publishedWidgetFocus !== undefined &&
      props.app.widgetFocus.get() === publishedWidgetFocus
    ) {
      props.app.widgetFocus.set(undefined);
    }
    publishedWidgetFocus = undefined;
  };
  createEffect(() => {
    const state = editor();
    const facts =
      hostFocused() && state !== undefined && state.target.kind === "input"
        ? {
            nodeId: state.target.nodeId,
            valueKey: state.target.valueKey,
            label: state.label,
          }
        : undefined;
    untrack(() => {
      if (facts !== undefined) {
        publishedWidgetFocus = facts;
        props.app.widgetFocus.set(facts);
      } else retractWidgetFocus();
    });
  });
  onCleanup(retractWidgetFocus);
  let editorClickAway: (() => unknown) | undefined;
  let openAssetWidgetAt = (_clientX: number, _clientY: number): void => {};

  // Declared buttons: their presses, the boxes they leave, and the list,
  // form, editor or address they open at the button.
  const [askForm, setAskForm] = createSolidSignal<{
    place: ButtonPlace;
    request: AskRequest;
    answer: (values: Readonly<Record<string, Json>> | undefined) => void;
  }>();
  const [linkConfirm, setLinkConfirm] = createSolidSignal<{
    place: ButtonPlace;
    url: string;
    answer: (open: boolean) => void;
  }>();
  const [buttonHover, setButtonHover] = createSolidSignal<{
    place: ButtonPlace;
    box: ButtonBox;
  }>();
  const [sceneVersion, setSceneVersion] = createSolidSignal(0);
  let assetFieldTargetCurrent = (_editor: WidgetEditorState): boolean => false;
  const assetFieldImports = createAssetFieldImports(props.app, (ed) =>
    assetFieldTargetCurrent(ed),
  );
  onCleanup(() => assetFieldImports.dispose());
  const shownAssetImports = createMemo(() => {
    docTick();
    const tab = activeTab();
    return [...assetFieldImports.states()].filter(
      ([, state]) =>
        tab === state.editor.tab &&
        currentGraphId(tab) === state.editor.graphId &&
        JSON.stringify(viewInstancePath(tab) ?? []) ===
          JSON.stringify(state.editor.instancePath ?? []),
    );
  });
  const assetFieldStatusHeights = createMemo(
    () => {
      const heights: Record<string, Record<string, number>> = {};
      for (const [, state] of shownAssetImports()) {
        const target = state.editor.target;
        if (target.kind === "input")
          (heights[target.nodeId] ??= {})[target.valueKey] =
            defaultTokens.rowHeight * (state.phase === "refused" ? 1 : 2) +
            canvasPaintTokens.node.editorSpace.pad * 2;
      }
      return heights;
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  let assetImportSpaceOf = (
    _editor: WidgetEditorState,
  ): Pick<EditorSpaceItem, "nodeId" | "node" | "space"> | undefined =>
    undefined;
  const assetImportSpaces = createMemo(() => {
    sceneVersion();
    return shownAssetImports().flatMap(([key, state]) => {
      const place = assetImportSpaceOf(state.editor);
      return place === undefined ? [] : [{ key, state, ...place }];
    });
  });
  let clientRectToWorld = (
    _rect: DOMRect,
  ): { x: number; y: number; width: number; height: number } | undefined =>
    undefined;
  /** A button's line in world space; a menu button's is its whole node. */
  let buttonWorldRect = (
    _place: ButtonPlace,
    _notice = false,
  ): { x: number; y: number; width: number; height: number } | undefined =>
    undefined;
  /**
   * The field a press's list or form opens on: the button's own cell inside
   * its row's insets, as a field sharing a line opens on its cell. A menu
   * button has no row, so its field is a row's height under its node, where
   * the menu's work shows.
   */
  let buttonFieldBox = (_place: ButtonPlace): RowBox | undefined => undefined;
  const buttonScreenRect = (
    place: ButtonPlace,
    notice = false,
  ): ScreenRect | undefined => {
    sceneVersion();
    const rect = buttonWorldRect(place, notice);
    if (rect === undefined) return undefined;
    const viewport = editorViewport();
    const canvas = canvasClientRect();
    return {
      x: canvas.left + rect.x * viewport.scale + viewport.x,
      y: canvas.top + rect.y * viewport.scale + viewport.y,
      width: rect.width * viewport.scale,
      height: rect.height * viewport.scale,
    };
  };
  /** Settles once: with the user's answer, or undefined when the press is cancelled. */
  const answerOnce = <T,>(
    signal: AbortSignal,
    open: (answer: (value: T | undefined) => void) => void,
    close: () => void,
  ): Promise<T | undefined> =>
    new Promise((resolve) => {
      let settled = false;
      const answer = (value: T | undefined): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        close();
        resolve(value);
      };
      const onAbort = (): void => answer(undefined);
      if (signal.aborted) {
        resolve(undefined);
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      open(answer);
    });
  /** The button each open press editor answers to, so it closes when its node goes. */
  const pressEditorPlaces = new WeakMap<EditorTarget, ButtonPlace>();
  /** The field editor an Ask form's row opened, which closes with the form. */
  let askRowTarget: EditorTarget | undefined;
  const buttonBodyRegions = new WeakMap<
    Tab,
    Map<string, (scene: Scene) => Scene>
  >();
  const buttonPresses = createButtonPresses(props.app, {
    projectScene: (place, scene) =>
      buttonBodyRegions
        .get(place.tab)
        ?.get(
          JSON.stringify([
            place.tab.store.doc.lineage,
            place.graphId,
            place.instancePath ?? [],
          ]),
        )?.(scene) ?? scene,
    edit: (request, signal) => {
      let target: Extract<EditorTarget, { kind: "local" }> | undefined;
      return answerOnce<Json>(
        signal,
        (answer) => {
          // A list opens in place, as a choice row's does: the button's row becomes its filter.
          const view = props.app
            .widgetRegistryForTab(request.place.tab)
            .kind(request.spec.widgetType)
            ?.defaultView(request.spec);
          const box =
            editsRowsInPlace() && view === "core.select"
              ? buttonFieldBox(request.place)
              : undefined;
          const rect = box?.rect ?? buttonWorldRect(request.place);
          if (rect === undefined) {
            answer(undefined);
            return;
          }
          target = {
            kind: "local",
            commit: answer,
            cancel: () => answer(undefined),
            ...(request.list ? { list: request.list } : {}),
          };
          pressEditorPlaces.set(target, request.place);
          setEditor({
            tab: request.place.tab,
            graphId: request.place.graphId,
            label: request.label,
            target,
            spec: request.spec,
            multiline: false,
            rect,
            ...(box === undefined
              ? {}
              : { inRow: { ...box, storedAtOpen: request.initial ?? null } }),
            initial: request.initial,
            ...(request.stagedFile ? { stagedFile: request.stagedFile } : {}),
          });
        },
        () => {
          if (target !== undefined && untrack(editor)?.target === target)
            setEditor(undefined);
        },
      );
    },
    // One form and one address question show at a time: a newer one closes the older as Cancel would.
    ask: (place, request, signal) => {
      let entry: ReturnType<typeof askForm>;
      return answerOnce<Readonly<Record<string, Json>>>(
        signal,
        (answer) => {
          untrack(askForm)?.answer(undefined);
          entry = { place, request, answer };
          setAskForm(entry);
        },
        () => {
          if (untrack(askForm) !== entry) return;
          setAskForm(undefined);
          if (
            askRowTarget !== undefined &&
            untrack(editor)?.target === askRowTarget
          )
            setEditor(undefined);
        },
      );
    },
    confirmLink: async (place, url, signal) => {
      let entry: ReturnType<typeof linkConfirm>;
      return (
        (await answerOnce<boolean>(
          signal,
          (answer) => {
            untrack(linkConfirm)?.answer(false);
            entry = { place, url, answer: (open: boolean) => answer(open) };
            setLinkConfirm(entry);
          },
          () => {
            if (untrack(linkConfirm) === entry) setLinkConfirm(undefined);
          },
        )) === true
      );
    },
  });
  // A list or editor a press opened closes, as Cancel would, when its node leaves the view.
  createEffect(() => {
    const current = editor();
    const place =
      current === undefined ? undefined : pressEditorPlaces.get(current.target);
    if (
      current !== undefined &&
      place !== undefined &&
      buttonScreenRect({ ...place, menu: true }) === undefined
    ) {
      untrack(() => current.target.kind === "local" && current.target.cancel());
    }
  });
  // An editor a press opened and something else replaced hands nothing back.
  let lastEditor: WidgetEditorState | undefined;
  createEffect(() => {
    const current = editor();
    if (
      lastEditor !== undefined &&
      lastEditor !== current &&
      lastEditor.target.kind === "local"
    )
      lastEditor.target.cancel();
    lastEditor = current;
  });
  let buttonSceneNodes = (): readonly SceneNode[] => [];
  const buttonPlaceOf = (
    tab: Tab,
    nodeId: string,
    button: string,
    menu = false,
    label?: string,
  ): ButtonPlace => {
    const source = buttonSceneNodes().find(
      (node) => node.id === nodeId,
    )?.source;
    const instancePath = source?.instancePath ?? viewInstancePath(tab);
    return {
      tab,
      graphId: source?.graphId ?? currentGraphId(tab),
      nodeId: source?.nodeId ?? nodeId,
      button,
      ...(label !== undefined ? { label } : {}),
      ...(menu ? { menu: true as const } : {}),
      ...(instancePath !== undefined && instancePath.length > 0
        ? { instancePath }
        : {}),
    };
  };
  const buttonAvailabilityOf = buttonPresses.availability;
  // A form or address whose node left the view is closed, as Cancel would.
  createEffect(() => {
    const form = askForm();
    if (
      form !== undefined &&
      buttonScreenRect({ ...form.place, menu: true }) === undefined
    )
      untrack(() => form.answer(undefined));
    const confirm = linkConfirm();
    if (confirm !== undefined && buttonScreenRect(confirm.place) === undefined)
      untrack(() => confirm.answer(false));
  });
  const buttonNodeOf = (place: ButtonPlace): SceneNode | undefined => {
    const tab = activeTab();
    if (
      tab === undefined ||
      (place.tab !== tab &&
        props.app.liveTabContinuing(place.tab.store) !== tab)
    )
      return undefined;
    return buttonSceneNodes().find(
      (node) =>
        (node.source?.graphId ?? currentGraphId(tab)) === place.graphId &&
        (node.source?.nodeId ?? node.id) === place.nodeId &&
        JSON.stringify(
          node.source?.instancePath ?? viewInstancePath(tab) ?? [],
        ) === JSON.stringify(place.instancePath ?? []),
    );
  };
  const shownOnThisGraph = (place: ButtonPlace): boolean =>
    buttonNodeOf(place) !== undefined;
  const buttonBoxHeights = new WeakMap<ButtonBox, number>();
  const [buttonBoxMeasureVersion, setButtonBoxMeasureVersion] =
    createSolidSignal(0);
  const buttonNoticeHeights = createMemo(
    () => {
      buttonBoxMeasureVersion();
      const heights: Record<string, Record<string, number>> = {};
      const scale = editorViewport().scale;
      for (const state of buttonPresses.states().values()) {
        const node = buttonNodeOf(state.place);
        if (state.box === undefined || state.place.menu || node === undefined)
          continue;
        const height = buttonBoxHeights.get(state.box);
        if (height !== undefined)
          (heights[node.id] ??= {})[state.place.button] = height / scale;
      }
      return heights;
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const measureButtonBox = (box: ButtonBox, height: number): void => {
    if (buttonBoxHeights.get(box) === height) return;
    buttonBoxHeights.set(box, height);
    setButtonBoxMeasureVersion((version) => version + 1);
  };
  let moveEditorRow = (
    _from: {
      readonly nodeId: string;
      readonly valueKey?: string;
      readonly buttonId?: string;
    },
    _direction: 1 | -1,
  ): boolean => false;
  let onRowFocusKey = (_event: KeyboardEvent): void => {};
  let openFocusedRow = (): void => {};
  let editsRowsInPlace = (): boolean => false;
  let focusEditorRow = (
    _from: { readonly nodeId: string; readonly valueKey: string },
    _options: {
      readonly markOnly?: boolean;
      readonly tooltipOnly?: boolean;
    } = {},
  ): void => {};
  let rowRepresentationOf = (
    _tab: Tab,
    _node: SceneNode,
    _row: WidgetLayoutRow,
  ): RowRepresentation | undefined => undefined;
  let showRowNote = (
    _from: { readonly nodeId: string; readonly valueKey: string },
    _note: JSX.Element,
  ): void => {};
  interface ControllerMenuState {
    readonly x: number;
    readonly y: number;
    /** The tab the menu opened over - dispatch targets it, never whoever is active at click time. */
    readonly tab: Tab;
    readonly graphId: string;
    readonly nodeId: string;
    readonly inputId: string;
    readonly mode: ControllerMode;
    readonly trigger: "after_generate" | "after_refresh";
    readonly choice: boolean;
    readonly lifetime: object;
    readonly refusal: Diagnostic | undefined;
  }
  const [controllerMenu, setControllerMenu] = createSolidSignal<
    ControllerMenuState | undefined
  >(undefined);
  const [pendingController, setPendingController] = createSolidSignal<
    object | undefined
  >(undefined);
  onCleanup(() => setControllerMenu(undefined));
  let controllerMenuEl!: HTMLDivElement;
  createEffect(() => {
    const menu = controllerMenu();
    if (menu === undefined) return;
    let resizeObserver: ResizeObserver | undefined;
    const place = (): void => {
      if (controllerMenu() !== menu || controllerMenuEl === undefined) return;
      const canvas = canvasEl.getBoundingClientRect();
      const placement = placeFloatingSurface({
        surface: {
          width: controllerMenuEl.offsetWidth,
          height: controllerMenuEl.scrollHeight,
        },
        anchor: { left: menu.x, top: menu.y, right: menu.x, bottom: menu.y },
        bounds: { left: 0, top: 0, right: canvas.width, bottom: canvas.height },
        direction: "point",
        margin: 4,
        gap: 0,
      });
      controllerMenuEl.style.left = `${placement.left}px`;
      controllerMenuEl.style.top = `${placement.top}px`;
      controllerMenuEl.style.maxHeight = `${placement.maxHeight}px`;
    };
    const onResize = (): void => place();
    onCleanup(() => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", onResize);
    });
    queueMicrotask(() => {
      if (controllerMenu() !== menu || controllerMenuEl === undefined) return;
      place();
      window.addEventListener("resize", onResize);
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(onResize);
        resizeObserver.observe(canvasEl);
      }
    });
  });
  const commitControllerMode = async (
    controller: ControllerMenuState,
    mode: ControllerMode,
  ): Promise<void> => {
    // Refuse when the tab object that opened the menu is gone.
    if (
      !props.app.tabs.get().includes(controller.tab) ||
      pendingController() === controller.lifetime
    )
      return;
    const store = controller.tab.store;
    const stack = controller.tab.graphStack.get();
    const path = controller.tab.instancePath.get();
    const isCurrent = () =>
      controllerMenu()?.lifetime === controller.lifetime &&
      activeTab() === controller.tab &&
      controller.tab.store === store &&
      controller.tab.graphStack.get() === stack &&
      controller.tab.instancePath.get() === path;
    setPendingController(controller.lifetime);
    setControllerMenu((current) =>
      current?.lifetime === controller.lifetime
        ? { ...current, refusal: undefined }
        : current,
    );
    try {
      const outcome = await props.app.dispatchTo(controller.tab, {
        command: "node.setController",
        params: {
          graphId: controller.graphId,
          nodeId: controller.nodeId,
          inputId: controller.inputId,
          mode,
        },
      });
      if (!isCurrent()) return;
      if (outcome.ok) setControllerMenu(undefined);
      else
        setControllerMenu((current) =>
          current === undefined
            ? current
            : { ...current, refusal: outcome.diagnostics[0] },
        );
    } finally {
      if (pendingController() === controller.lifetime)
        setPendingController(undefined);
    }
  };
  const [selectionSize, setSelectionSize] = createSolidSignal(0);
  const [linkSelectionSize, setLinkSelectionSize] = createSolidSignal(0);
  const [rerouteSelectionSize, setRerouteSelectionSize] = createSolidSignal(0);
  const [groupSelectionSize, setGroupSelectionSize] = createSolidSignal(0);
  // Bumped on EVERY selection change (size alone misses same-size swaps);
  // the partial-scope preview effect keys off it.
  const [selVersion, setSelVersion] = createSolidSignal(0);
  const [stack, setStack] = createSolidSignal<readonly string[]>([]);
  const [cornerMenu, setCornerMenu] = createSolidSignal<CanvasCornerMenu>();
  const [cornerMenuHeight, setCornerMenuHeight] = createSolidSignal<number>();
  let cornerControlsEl!: HTMLDivElement;
  const measureCornerMenu = (): void => {
    const stageEl = cornerControlsEl.offsetParent;
    const stage = stageEl?.getBoundingClientRect();
    // The popover may reach up to the stage top, but not into the floating
    // top toolbar row when one is present.
    const toolbar = stageEl
      ?.querySelector(".canvas-stage-toolbar")
      ?.getBoundingClientRect();
    const top = Math.max(stage?.top ?? 0, toolbar?.bottom ?? 0);
    const bar = cornerControlsEl
      .querySelector(".canvas-corner-bar")
      ?.getBoundingClientRect();
    setCornerMenuHeight(
      bar === undefined ? undefined : cornerMenuMaxHeight(bar.top, top),
    );
  };
  const openCornerMenu = (menu: CanvasCornerMenu): void => {
    measureCornerMenu();
    setCornerMenu(menu);
  };
  createEffect(() => {
    if (cornerMenu() === undefined) return;
    window.addEventListener("resize", measureCornerMenu);
    onCleanup(() => window.removeEventListener("resize", measureCornerMenu));
  });
  const closeCornerMenu = (): void => {
    setCornerMenu(undefined);
  };
  const minimapVisible = (): boolean => (
    settingsTick(),
    props.app.settings.get<boolean>("canvas.minimap.visible")
  );
  const namedWiresScope = createMemo(() => {
    const tab = activeTab();
    return { tab, store: tab?.store, stack: stack() };
  });
  const namedWires = createMemo(() => {
    settingsTick();
    docTick();
    if (!props.app.settings.get<boolean>("features.namedNets.enabled"))
      return undefined;
    const scope = namedWiresScope();
    const tab = scope.tab;
    const graphId = tab === undefined ? undefined : currentGraphId(tab);
    const nets =
      graphId === undefined
        ? []
        : Object.keys(tab!.store.doc.graphs[graphId]?.nets ?? {});
    const collapsed =
      graphId === undefined
        ? []
        : (tab!.store.doc.view.graphs[graphId]?.collapsedNets ?? []);
    const shown = nets.length > 0 && !nets.some((id) => collapsed.includes(id));
    return {
      scope,
      shown,
      disabled: tab === undefined || isReadOnlyTab(tab) || nets.length === 0,
      onToggle: async () => {
        if (tab === undefined || graphId === undefined) return;
        const outcome = await props.app.dispatchTo(tab, {
          command: "view.setAllNetsDisplay",
          params: { graphId, mode: shown ? "tags" : "noodle" },
        });
        if (namedWiresScope() === scope) return outcome;
      },
    };
  });
  const minimapSwitches = createMemo(() => {
    settingsTick();
    return Object.fromEntries(
      [...MINIMAP_SWITCHES.map((item) => item.id), "bookmarks"].map((id) => [
        id,
        props.app.settings.get<boolean>(`canvas.minimap.${id}`),
      ]),
    );
  });
  const toggleMinimap = (): void => {
    const next = !props.app.settings.get<boolean>("canvas.minimap.visible");
    props.app.settings.set("canvas.minimap.visible", next);
    if (next) repaintMinimap?.();
    else if (cornerMenu() === "minimap") setCornerMenu(undefined);
  };
  const [ancestorPromotion, setAncestorPromotion] = createSolidSignal<{
    readonly definitions: readonly {
      readonly name: string;
      readonly uses: number;
      readonly changed: boolean;
    }[];
    readonly description?: string;
    readonly consequence?: string;
    readonly row: string;
    readonly destination: string;
    readonly confirm: () => CommandOutcome | Promise<CommandOutcome>;
    readonly cancel: () => void;
    readonly valid: () => boolean;
  }>();
  const [promotionPending, setPromotionPending] = createSolidSignal(false);
  const [promotionError, setPromotionError] = createSolidSignal<string>();
  const confirmAncestorPromotion = async () => {
    const promotion = ancestorPromotion();
    if (promotion === undefined || promotionPending()) return;
    if (!promotion.valid()) {
      promotion.cancel();
      return;
    }
    setPromotionPending(true);
    setPromotionError(undefined);
    const failed = (reason: string) =>
      message("boundaryPanel.promotion.failed", {
        row: promotion.row,
        name: promotion.destination,
        reason,
      });
    try {
      const outcome = await promotion.confirm();
      if (ancestorPromotion() !== promotion) return;
      if (outcome.ok) promotion.cancel();
      else
        setPromotionError(
          failed(
            outcome.diagnostics
              .map((diagnostic) => diagnostic.message)
              .join(" "),
          ),
        );
    } catch (error) {
      if (ancestorPromotion() === promotion)
        setPromotionError(
          failed(error instanceof Error ? error.message : String(error)),
        );
    } finally {
      if (ancestorPromotion() === promotion) setPromotionPending(false);
    }
  };
  onCleanup(() => ancestorPromotion()?.cancel());
  /** Set in onMount; canvas chrome delegates to the mounted renderer. */
  let repaintMinimap: (() => void) | undefined;
  let zoomCanvas: ((factor: number) => void) | undefined;
  let zoomCanvasTo: ((scale: number) => void) | undefined;
  let fitCanvas: (() => void) | undefined;

  const frozen = (): boolean => isReadOnlyTab(activeTab());

  createEffect(() => {
    tabs();
    activeTabId();
    docTick();
    backendsTick();
    tabTargets();
    const promotion = ancestorPromotion();
    if (promotion !== undefined && !promotionPending() && !promotion.valid())
      promotion.cancel();
  });

  createEffect(() => {
    if (!controllerMenu()) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setControllerMenu(undefined);
    };
    window.addEventListener("keydown", close);
    onCleanup(() => window.removeEventListener("keydown", close));
  });
  const activeLens = () => {
    lenses();
    const tab = activeTab();
    return props.app.lensRegistry.resolve(
      tab ? props.app.lensFor(tab.id) : undefined,
    );
  };

  // -- badge popover ----------------------------------------------------------
  // Opened by clicking a node header badge (error chip, subgraph marker).
  // Anchored in canvas-pane CSS px; content resolves lazily at render.
  const [badgePopover, setBadgePopover] = createSolidSignal<
    | (BadgeAnchor & { readonly owner: string; readonly lifetime: object })
    | undefined
  >(undefined);
  let pendingReplacement: object | undefined;

  /** Current graph's document problem content, keyed independently of runtime errors. */
  let nodeProblems: NodeProblemMap = {};
  let problemProjection: KeptProblemProjection | undefined;
  /** Nodes whose run problems lost their color (scene-overlays lastRunNodes), and each node's last answer. */
  let lastRunNodes: ReadonlySet<string> = new Set();
  const runStanding = new RunStandingMemory();

  // -- node problem box -------------------------------------------------------
  // Opened by a node's Error or Warning tab, or by Show on canvas. It hangs
  // below the node; only one node's box is open at a time.
  const [problemBox, setProblemBox] = createSolidSignal<
    | {
        readonly owner: string;
        readonly nodeId: string;
        readonly nodeTitle: string;
        readonly runLevel?: "error" | "warning" | "info" | "blocked";
        readonly lines: readonly ProblemBoxLine[];
        readonly highlighted?: string | undefined;
      }
    | undefined
  >(undefined);
  // Bumped when the scene is rebuilt, so the box follows a moved node.
  const [problemBoxTick, setProblemBoxTick] = createSolidSignal(0);
  let problemBoxElement: HTMLDivElement | undefined;
  const [problemBoxHeight, setProblemBoxHeight] = createSolidSignal(0);
  /** The box a pointer press outside closed, so the same press on its tab does not reopen it. */
  let problemBoxPointerClose:
    | {
        readonly nodeId: string;
        readonly runLevel?: "error" | "warning" | "info" | "blocked";
        readonly at: number;
      }
    | undefined;
  let problemBoxHost:
    | {
        readonly place: (
          nodeId: string,
        ) => ReturnType<typeof problemBoxPlacement>;
        readonly lines: (
          nodeId: string,
          runLevel?: "error" | "warning" | "info" | "blocked",
        ) => readonly ProblemBoxLine[];
        readonly title: (nodeId: string) => string;
        readonly owner: () => string | undefined;
        readonly highlightRow: (
          highlight:
            | { readonly nodeId: string; readonly row: string }
            | undefined,
        ) => void;
        /** Shows the row and puts the cursor in it; with a digest, opens the missing asset's replacement. */
        readonly editField: (
          nodeId: string,
          row: string,
          missingAssetDigest?: string,
        ) => void;
      }
    | undefined;

  const lastRunCounts = createMemo(
    () => {
      executions();
      overlayPins();
      docTick();
      comparisonCompilesChanged();
      backendsTick();
      registry();
      const tab = activeTab();
      if (tab === undefined || tab.execution !== undefined) return undefined;
      const execution = props.app.executionForTab(tab);
      if (execution?.artifact === undefined) return undefined;
      const live = props.app.previewComparisonCompile(tab);
      return lastRunListCounts(live?.ok ? live.artifact : undefined, execution);
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const lastRunCountFallback = createMemo(() => {
    executions();
    overlayPins();
    docTick();
    comparisonCompilesChanged();
    backendsTick();
    registry();
    const tab = activeTab();
    if (tab === undefined || tab.execution !== undefined) return undefined;
    // Without a last run there is nothing to fall back to, so the workflow is not compiled to find that out.
    const execution = props.app.executionForTab(tab);
    if (execution?.artifact === undefined) return undefined;
    const live = props.app.previewComparisonCompile(tab);
    return lastRunListCountChoices(
      live?.ok ? live.artifact : undefined,
      execution,
    );
  });

  const closeProblemBox = (): void => {
    if (problemBox() === undefined) return;
    setProblemBox(undefined);
    problemBoxHost?.highlightRow(undefined);
  };

  const refreshProblemBox = (): void => {
    const open = problemBox();
    if (open === undefined) return;
    const lines =
      open.owner === problemBoxHost?.owner()
        ? problemBoxHost.lines(open.nodeId, open.runLevel)
        : [];
    if (lines.length === 0) {
      closeProblemBox();
      return;
    }
    setProblemBox({
      ...open,
      lines,
      ...(lines.some((line) => line.key === open.highlighted)
        ? {}
        : { highlighted: undefined }),
    });
  };

  /** Opens the node's box, optionally with one line highlighted; false when the node has no line to show. */
  const openProblemBox = (
    nodeId: string,
    pick?: (line: ProblemBoxLine) => boolean,
    runLevel?: "error" | "warning" | "info" | "blocked",
  ): boolean => {
    const host = problemBoxHost;
    const owner = host?.owner();
    if (!host || owner === undefined) return false;
    const lines = host.lines(nodeId, runLevel);
    const picked = pick === undefined ? undefined : lines.find(pick);
    if (lines.length === 0 || (pick !== undefined && picked === undefined))
      return false;
    setBadgePopover(undefined);
    setProblemBox({
      owner,
      nodeId,
      nodeTitle: host.title(nodeId),
      lines,
      ...(runLevel === undefined ? {} : { runLevel }),
      ...(picked === undefined ? {} : { highlighted: picked.key }),
    });
    host.highlightRow(
      picked?.row === undefined ? undefined : { nodeId, row: picked.row },
    );
    return true;
  };

  onMount(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") closeProblemBox();
    };
    const onPointer = (event: PointerEvent): void => {
      problemBoxPointerClose = undefined;
      const open = problemBox();
      if (
        open === undefined ||
        (problemBoxElement?.contains(event.target as Node | null) ?? false)
      )
        return;
      problemBoxPointerClose = {
        nodeId: open.nodeId,
        ...(open.runLevel === undefined ? {} : { runLevel: open.runLevel }),
        at: performance.now(),
      };
      closeProblemBox();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer, true);
    onCleanup(() => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer, true);
    });
  });

  // -- net name prompt --------------------------------------------------------
  // App-owned text popover for the two net actions that need a name (create,
  // rename). Everything else about nets is plain commands.
  interface NetPromptState {
    readonly x: number;
    readonly y: number;
    readonly tab: Tab;
    readonly graphId: string;
    readonly mode: "create" | "rename";
    readonly labelSceneId?: string;
    readonly title?: {
      readonly width: number;
      readonly height: number;
      readonly fontSize: number;
      readonly fitName: true;
      readonly nameAnchor?: "source" | "sink";
    };
    /** create: the output being promoted. */
    readonly source?: { readonly node: string; readonly port: string };
    /** rename: the net being renamed. */
    readonly netId?: string;
    readonly initial: string;
  }
  const [netPrompt, setNetPrompt] = createSolidSignal<
    NetPromptState | undefined
  >(undefined);

  const netPromptCommit = (
    name: string,
  ): CommandOutcome | Promise<CommandOutcome> | undefined => {
    const p = netPrompt();
    const tab = activeTab();
    if (
      !p ||
      !tab ||
      props.app.liveTabContinuing(p.tab.store) !== tab ||
      isReadOnlyTab(tab)
    )
      return;
    const trimmed = name.trim();
    if (trimmed.length === 0) return;
    const graphId = p.graphId;
    if (p.mode === "create" && p.source) {
      return props.app.dispatchTo(tab, {
        command: "net.create",
        params: {
          graphId,
          name: trimmed,
          source: {
            node: p.source.node,
            port: p.source.port,
          },
        },
      });
    } else if (p.mode === "rename" && p.netId !== undefined) {
      return props.app.dispatchTo(tab, {
        command: "net.rename",
        params: { graphId, netId: p.netId, name: trimmed },
      });
    }
  };

  // -- group rename prompt ----------------------------------------------------
  interface GroupPromptState {
    readonly x: number;
    readonly y: number;
    readonly tab: Tab;
    readonly graphId: string;
    readonly title: {
      readonly width: number;
      readonly height: number;
      readonly fontSize: number;
    };
    readonly groupId: string;
    readonly initial: string;
  }
  const [groupPrompt, setGroupPrompt] = createSolidSignal<
    GroupPromptState | undefined
  >(undefined);

  const groupPromptCommit = (
    title: string,
  ): CommandOutcome | Promise<CommandOutcome> | undefined => {
    const p = groupPrompt();
    const tab = activeTab();
    if (
      !p ||
      !tab ||
      props.app.liveTabContinuing(p.tab.store) !== tab ||
      isReadOnlyTab(tab)
    )
      return;
    const trimmed = title.trim();
    if (trimmed.length === 0) return;
    return props.app.dispatchTo(tab, {
      command: "view.setGroupTitle",
      params: { graphId: p.graphId, groupId: p.groupId, title: trimmed },
    });
  };

  // -- node rename prompt -----------------------------------------------------
  // Reuses the same anchored one-line prompt as group rename.
  interface NodePromptState {
    readonly x: number;
    readonly y: number;
    readonly title: GroupPromptState["title"];
    readonly nodeId: string;
    readonly initial: string;
    readonly originalTitle: string;
    readonly tab: Tab;
    readonly graphId: string;
    readonly viewGraphId: string;
  }
  const [nodePrompt, setNodePrompt] = createSolidSignal<
    NodePromptState | undefined
  >(undefined);

  const nodePromptCommit = (
    title: string,
  ): CommandOutcome | Promise<CommandOutcome> | undefined => {
    const p = nodePrompt();
    const tab = activeTab();
    if (
      !p ||
      !tab ||
      props.app.liveTabContinuing(p.tab.store) !== tab ||
      isReadOnlyTab(tab) ||
      currentGraphId(tab) !== p.viewGraphId
    )
      return;
    const invocation = nodeTitleInvocation(
      p.graphId,
      p.nodeId,
      title,
      p.originalTitle,
    );
    if (invocation) return props.app.dispatchTo(tab, invocation);
  };

  // -- boundary slot rename prompt --------------------------------------------
  // Same shape as the group prompt. Committing an empty string CLEARS the
  // display name (the slot falls back to its stable item id).
  interface BoundaryPromptState {
    readonly x: number;
    readonly y: number;
    readonly side: "inputs" | "outputs";
    readonly itemId: string;
    readonly initial: string;
  }
  const [boundaryPrompt, setBoundaryPrompt] = createSolidSignal<
    BoundaryPromptState | undefined
  >(undefined);
  let lifecycleSelectNodes:
    | ((
        ids: readonly string[],
        reroutes?: readonly string[],
        groups?: readonly string[],
      ) => void)
    | undefined;

  const boundaryPromptCommit = (
    name: string,
  ): CommandOutcome | Promise<CommandOutcome> | undefined => {
    const p = boundaryPrompt();
    const tab = activeTab();
    if (!p || !tab || isReadOnlyTab(tab)) return;
    return props.app.dispatchTo(tab, {
      command: "boundary.renameItem",
      params: {
        graphId: currentGraphId(tab),
        side: p.side,
        itemId: p.itemId,
        displayName: name.trim(),
      },
    });
  };

  // Tab or graph navigation dismisses any pending name editors: the prompts
  // are anchored to a menu position that no longer means anything.
  const promptActiveTab = createMemo(activeTab, undefined, {
    equals: (previous, next) =>
      previous === next ||
      (previous !== undefined &&
        next !== undefined &&
        props.app.liveTabContinuing(previous.store) === next),
  });
  createEffect(() => {
    promptActiveTab();
    stack();
    setNetPrompt(undefined);
    setGroupPrompt(undefined);
    setNodePrompt(undefined);
    setBoundaryPrompt(undefined);
  });

  /** Per-node run log slices from the latest overlay derivation (view-attributed). */
  const [runLogsByNode, setRunLogsByNode] = createSolidSignal<
    ReadonlyMap<string, readonly ExecutionLogEntry[]>
  >(new Map());
  /**
   * Per-node run error slices from the same derivation: the one per-view
   * projection of the job error report that also drives the bottom error
   * badge, so badge, tooltip, and popover can never disagree.
   */
  const [runErrorsByNode, setRunErrorsByNode] = createSolidSignal<
    ReadonlyMap<string, readonly Diagnostic[]>
  >(new Map());
  const [blockedByNode, setBlockedByNode] = createSolidSignal<
    ReadonlyMap<string, string>
  >(new Map());
  /** Node error badges the user dismissed, keyed by execution key (V9). */
  const [dismissedErrorNodes, setDismissedErrorNodes] = createSolidSignal<
    ReadonlyMap<string, ReadonlySet<string>>
  >(new Map());
  const [dismissedLogTabs, setDismissedLogTabs] = createSolidSignal<
    ReadonlyMap<string, ReadonlySet<string>>
  >(new Map());
  /** Hide this run's error badge on the node; the error report is untouched. */
  const dismissNodeError = (nodeId: string): void => {
    const tab = activeTab();
    const exec = tab ? props.app.executionForTab(tab) : undefined;
    setBadgePopover(undefined);
    closeProblemBox();
    if (!exec) return;
    setDismissedErrorNodes((current) => {
      const next = new Map(current);
      next.set(exec.key, new Set([...(next.get(exec.key) ?? []), nodeId]));
      return next;
    });
  };
  /**
   * Open the Execution log panel filtered to this node's rows. A scene node
   * can hold several runtime occurrences (nested subgraph nodes roll up to
   * their instance node), so the request carries every runtime id its badges
   * aggregate.
   */
  const openExecutionLogForNode = (nodeId: string): void => {
    setBadgePopover(undefined);
    closeProblemBox();
    const ids = new Set<string>();
    for (const entry of runLogsByNode().get(nodeId) ?? []) {
      if (entry.runtimeNodeId !== undefined) ids.add(entry.runtimeNodeId);
    }
    for (const d of nodeErrors(nodeId)) {
      const value = d.data?.["runtimeId"];
      if (typeof value === "string") ids.add(value);
    }
    props.app.requestExecutionLogFocus(ids.size > 0 ? [...ids] : [nodeId]);
  };

  /** Run error report entries anchored to a node of the CURRENT view. */
  const nodeErrors = (nodeId: string): readonly Diagnostic[] =>
    runErrorsByNode().get(nodeId) ?? [];

  // -- in-node previews -------------------------------------------------------
  // Execution imagery and selected image assets drawn inside node bodies.
  // Source picking, async decoding, the decode-once cache, and
  // the peek negative cache live in createPreviewLoader (framework-free);
  // the host re-assembles the preview map when a decode lands (previewTick).
  // Outputs win for finished nodes; live frames win while a node runs.
  // Native peeks (GET /api/values) render imagery the event stream never
  // carried: a node's own recorded outputs, or - for a node that never ran
  // (added/rewired after the run) - its producers' outputs; candidates come
  // from peekCandidatesFor (host state: companion sources + occurrences).
  const [previewTick, setPreviewTick] = createSolidSignal(0);
  const previewLoader = createPreviewLoader({
    assetUrlForExecution: (ref, digest) =>
      props.app.assetUrlForExecution(ref, digest),
    readFile3dAsset: (ref, asset, signal) =>
      props.app.readFile3dAssetForExecution(ref, asset, signal),
    assetUrlForInput: (digest) => {
      const tab = activeTab();
      if (tab === undefined) return undefined;
      const backend = props.app.backendForTab(tab);
      return backend.protocol === "dinkster"
        ? backend.connection.assetUrl(digest)
        : undefined;
    },
    inputVideoAvailable: async (digest, signal) => {
      const tab = activeTab();
      if (tab === undefined) return false;
      const backend = props.app.backendForTab(tab);
      return (
        backend.protocol === "dinkster" &&
        (
          await backend.connection.checkAssetAvailability([digest], {
            scope: "local",
            ...(signal === undefined ? {} : { signal }),
          })
        )[0]?.status === "available"
      );
    },
    inputFileFacts: async (digest) => {
      const tab = activeTab();
      if (tab === undefined) return undefined;
      const backend = props.app.backendForTab(tab);
      await backend.fileFacts.ensure(digest);
      return backend.fileFacts.displayRead(digest);
    },
    onDecoded: () => setPreviewTick((v) => v + 1),
    validateMediaRendition: validateBrowserMediaRendition,
  });

  const previewConnection = createMemo(() => {
    backendsTick();
    tabTargets();
    const tab = activeTab();
    if (tab === undefined) return;
    const backend = props.app.backendForTab(tab);
    return backend.protocol === "dinkster" ? backend.connection : undefined;
  });
  createEffect(() => {
    const connection = previewConnection();
    if (connection !== undefined)
      onCleanup(watchInputPreviewAvailability(previewLoader, connection));
  });

  // GPU image estimates for schema-declared glsl mirrors: one lazy WebGL2
  // context per host, one bounded bitmap cache; a finished compute
  // re-assembles the preview map exactly like a finished decode.
  const mirrorGlslRunner = createGlslMirrorRunner();
  const imageEstimator = createMirrorImageEstimator({
    render: (draw) => mirrorGlslRunner.renderDisplay(draw),
    onComputed: () => setPreviewTick((v) => v + 1),
  });

  // -- pack blueprint bodies (GET /api/packs/{packId}/blueprints/{id}) --------
  // Digest-keyed validate-once cache; descriptors are searchable without a
  // body fetch, so this loads only on insertion.
  const blueprintBodies = new BlueprintBodyCache();

  // -- saved blueprints (library records labelled 'blueprint' in this project)
  // Listed when the library backend or the saved set changes, so search
  // reads them synchronously; bodies share the digest-keyed cache and give
  // each entry its boundary-derived schema for port filters and previews.
  const savedBlueprintsTick = useSignal(props.app.savedBlueprintsTick);
  const [savedBlueprints, setSavedBlueprints] = createSolidSignal<
    readonly SavedBlueprint[]
  >([]);
  const blueprintBackend = createMemo(() => {
    tabs();
    globalActiveTabId();
    tabTargets();
    backendsTick();
    return props.app.libraryBackend();
  });
  const blueprintStatus = createMemo(() => {
    const backend = blueprintBackend();
    return backend === undefined
      ? () => "disconnected"
      : useSignal(backend.connection.status);
  });
  const [blueprintChanges, setBlueprintChanges] = createSolidSignal(0);
  createEffect(() => {
    const backend = blueprintBackend();
    if (backend === undefined) return;
    onCleanup(
      backend.connection.onLibraryChanged(() =>
        setBlueprintChanges((revision) => revision + 1),
      ),
    );
  });
  let savedBlueprintsGeneration = 0;
  createEffect(() => {
    savedBlueprintsTick();
    blueprintChanges();
    const backend = blueprintBackend();
    const status = blueprintStatus()();
    const generation = ++savedBlueprintsGeneration;
    if (backend === undefined || status !== "connected") {
      setSavedBlueprints([]);
      return;
    }
    useSignal(backend.connection.principalGeneration)();
    void listSavedBlueprints(
      backend.connection,
      blueprintBodies,
      LIBRARY_SCOPE,
      BLUEPRINT_LABEL,
      activeProjectId(),
    )
      .then((list) => {
        if (generation === savedBlueprintsGeneration) setSavedBlueprints(list);
      })
      .catch(() => {
        if (generation === savedBlueprintsGeneration) setSavedBlueprints([]);
      });
  });

  // -- add-node palette -------------------------------------------------------
  // Opened by double-click on empty canvas, or by dropping a fresh noodle
  // there (linkDrop set: the corpus narrows to compatible entries and the
  // pick also connects the dangling end). Anchored in canvas-pane CSS px;
  // the pick lands the node at the recorded world position. The host owns
  // only the anchor (open/close) and the corpus; every per-open ephemeral
  // (query, highlight, filters, clamping) lives in NodePalette and dies
  // with it when the anchor clears.
  const [palette, setPalette] = createSolidSignal<PaletteAnchor | undefined>(
    undefined,
  );
  const [replacement, setReplacement] = createSolidSignal<{
    readonly tab: Tab;
    readonly graphId: string;
    readonly document: WorkflowDocument;
    readonly nodeIds: ReadonlySet<string>;
    readonly scene: Scene;
    readonly anchor: PaletteAnchor;
    readonly pathKey: string;
    readonly plans: Map<NodeSchema, ReturnType<typeof replacementSlotMappings>>;
  }>();
  let commitReplacement: (entry: PaletteEntry) => void = () => {};
  const replacementPlan = (entry: PaletteEntry) => {
    const owner = replacement();
    if (owner === undefined || entry.schema === undefined) return undefined;
    let plan = owner.plans.get(entry.schema);
    if (plan === undefined) {
      const reg = props.app.registryForTab(owner.tab);
      plan = replacementSlotMappings(
        owner.scene,
        owner.nodeIds,
        entry.schema,
        owner.document.graphs[owner.graphId]!,
        reg ? documentResolver(owner.document, reg.resolve) : () => undefined,
        owner.document,
      );
      owner.plans.set(entry.schema, plan);
    }
    return plan;
  };
  const replacementLosses = (entry: PaletteEntry) => {
    const owner = replacement();
    const plan = replacementPlan(entry);
    if (owner === undefined || plan === undefined)
      return { wires: [], rows: [] };
    const remoteNames = (
      scene: Scene,
      end: SceneLinkEnd,
      incoming: boolean,
      visited = new Set<string>(),
    ): string[] => {
      if (end.kind === "reroute") {
        if (visited.has(end.reroute)) return [];
        const next = new Set([...visited, end.reroute]);
        return scene.links.flatMap((wire) => {
          const adjacent = incoming ? wire.to : wire.from;
          return adjacent.kind === "reroute" && adjacent.reroute === end.reroute
            ? remoteNames(scene, incoming ? wire.from : wire.to, incoming, next)
            : [];
        });
      }
      return [
        scene.nodes.find((node) => node.id === sceneEndId(end))?.layout.title ??
          (end.kind === "boundary"
            ? message(
                end.side === "inputs"
                  ? "palette.ports.inputs"
                  : "palette.ports.outputs",
              )
            : sceneEndId(end)),
      ];
    };
    const wires = [
      ...plan.losses.map((wire) => ({
        wire,
        scene: owner.scene,
        incoming: owner.nodeIds.has(sceneEndId(wire.to)),
      })),
      ...plan.callerLosses,
    ].map(({ wire, scene, incoming }) => {
      const local = incoming ? wire.to : wire.from;
      const remote = incoming ? wire.from : wire.to;
      const port =
        local.kind === "port"
          ? local.port
          : local.kind === "widgetTap"
            ? local.input
            : "";
      const item = scene.nodes
        .find((node) => node.id === sceneEndId(local))
        ?.elaborated?.items.find(
          (item) =>
            (item.kind === "input" || item.kind === "output") &&
            item.address.port === port,
        );
      const boundary =
        local.kind === "reroute" && remote.kind === "boundary"
          ? boundaryItems(
              owner.document.graphs[scene.graphId]?.boundary,
              remote.side,
            ).find((item) => item.id === remote.item)
          : undefined;
      const slot =
        item?.kind === "input" || item?.kind === "output"
          ? (item.spec.displayName ?? item.spec.id)
          : (boundary?.displayName ?? boundary?.id ?? port);
      const node =
        [...new Set(remoteNames(scene, remote, incoming))].join(", ") ||
        sceneEndId(remote);
      const type = incoming ? wire.fromType : (wire.toType ?? wire.fromType);
      const paint =
        type === undefined ? undefined : presentedType(defaultTokens, type);
      return {
        label: message(
          incoming ? "palette.replace.incoming" : "palette.replace.outgoing",
          { slot, node },
        ),
        ...(paint === undefined ? {} : { color: paint.color }),
        shape:
          type !== undefined && cardinalityOf(type) === "list"
            ? ("diamond" as const)
            : ("circle" as const),
      };
    });
    return {
      wires,
      rows: plan.rowLosses.map((row) =>
        message("palette.replace.row", {
          row: row.label,
          node: owner.document.graphs[row.graphId ?? owner.graphId]!.name,
        }),
      ),
    };
  };
  const searchCatalog = useSignal(props.app.searchCatalog);
  createEffect(
    on(
      () => palette() !== undefined,
      (open) => {
        if (open)
          props.app.searchCatalogRequests.set(
            props.app.searchCatalogRequests.get() + 1,
          );
      },
    ),
  );
  const [linkDoubleClickMenu, setLinkDoubleClickMenu] = createSolidSignal<
    | {
        x: number;
        y: number;
        context: LinkDoubleClickContext;
        valid: () => boolean;
      }
    | undefined
  >(undefined);
  /**
   * When the link menu opened. A midpoint single click opens it on release,
   * so the second press of a habitual double-click lands on the backdrop
   * milliseconds later; the backdrop ignores presses inside this window so
   * a double-click leaves the menu open instead of flashing it closed.
   */
  let linkMenuOpenedAt = 0;
  const LINK_MENU_DISMISS_GRACE_MS = 350;
  const [recentNodeTypes, setRecentNodeTypes] = createSolidSignal<
    readonly string[]
  >([]);
  /** Set in onMount; the palette pick needs controller selection access. */
  let paletteCommit: (
    entry: PaletteEntry,
    placement?: PaletteAnchor,
  ) => void = () => {};
  interface ArmedPlacement {
    readonly entry: PaletteEntry;
    readonly displayName: string;
    readonly tab: Tab;
    readonly graphId: string;
    readonly backendId: string;
    readonly frozenState: Tab["execution"];
    readonly geometry: PlacementGeometry;
    readonly anchor: PaletteAnchor | undefined;
    readonly connectionOffset:
      | { readonly x: number; readonly y: number }
      | undefined;
    readonly schemaKey: string;
    readonly graphRetired: () => boolean;
    readonly unsubscribe: () => void;
  }
  let armedPlacement: ArmedPlacement | undefined;
  let armPaletteEntry: (
    entry: PaletteEntry,
    anchor?: PaletteAnchor,
  ) => boolean = () => false;
  let commitArmedPlacement: (event: PointerEvent) => void = () => {};
  let openSplicePalette: (context: LinkDoubleClickContext) => void = () => {};
  let insertRerouteAt: (
    context: LinkDoubleClickContext,
  ) => Promise<CommandOutcome | undefined> = async () => undefined;
  /** Set in onMount; closing the palette clears its pending noodle ghost. */
  let clearPaletteGhost: () => void = () => {};

  // -- context menu -----------------------------------------------------------
  // Opened by right-click; items come from the app's MenuRegistry (core +
  // extensions through one API), resolved here at open time. Presentation
  // and keyboard nav live in ContextMenu (keyed mount below); invocation
  // stays here because host actions need controller/renderer closures.
  type OwnedMenuAnchor = MenuAnchor & {
    tab: Tab;
    readonly graphId: string;
    readonly editGraphId: string;
    readonly editPath: readonly string[];
    readonly nodeSceneId?: string;
    readonly groupSceneId?: string;
    readonly netStubSceneId?: string | undefined;
    readonly netLinkSceneId?: string | undefined;
    /** Drilled-occurrence identity: items resolved for one occurrence must not outlive a switch to another. */
    readonly pathKey: string;
  };
  const [menu, setMenu] = createSolidSignal<OwnedMenuAnchor | undefined>(
    undefined,
  );
  const menuPresence = createProductMenuPresence(menu);
  let refreshMenuScopes: (() => void) | undefined;
  createEffect(
    on(selectionScopesChanged, () => refreshMenuScopes?.(), { defer: true }),
  );
  const exposureEnabled = createMemo(
    () => (settingsTick(), props.app.exposureEnabled),
  );
  createEffect(() => {
    exposureEnabled();
    setMenu(undefined);
  });
  /** Set in onMount; invoking needs the controller + renderer closures. */
  let menuInvoke: (item: MenuActionItem) => void = () => {};
  let openEditorMenu: (
    target: MenuTarget,
    event: MouseEvent,
  ) => void = () => {};

  // Backend schemas + this document's subgraph definitions, one flat list.
  // Extensions add entries by registering schemas, not by patching the UI.
  const paletteEntries = (): PaletteEntry[] => {
    props.app.extensionRevision.get();
    const entries: PaletteEntry[] = [
      {
        type: "__dinkster.reroute",
        name: "Reroute",
        category: "utility",
        kind: "utility",
        acceptsAnyType: true,
        givesAnyType: true,
        fields: [
          { text: "Reroute", weight: 3 },
          { text: "utility junction dot", weight: 1 },
        ],
      },
    ];
    for (const kind of props.app.virtualNodeKinds.values()) {
      entries.push({
        type: kind.id,
        name: kind.title,
        category: "Notes",
        ...(kind.description !== undefined
          ? { description: kind.description }
          : {}),
        kind: "node",
        schema: kind.schema,
        fields: nodeSearchFields(kind.schema),
      });
    }
    const reg = registry() ?? keptRegistry();
    if (reg) {
      for (const s of reg.schemas.values()) {
        // Deprecated (structured, legacy, or explicit demotion) and hidden
        // schemas stay OUT of ordinary search; both remain valid on canvas.
        if (searchVisibilityOf(s) !== "normal") continue;
        entries.push({
          type: s.type,
          name: s.displayName,
          category: s.category,
          ...(s.description !== undefined
            ? { description: s.description }
            : {}),
          ...(s.pack !== undefined
            ? { pack: reg.packs?.get(s.pack)?.displayName ?? s.pack }
            : {}),
          kind: "node",
          schema: s,
          fields: nodeSearchFields(s),
        });
      }
    }
    const tab = activeTab();
    if (tab) {
      const here = currentGraphId(tab);
      const destination = palette()?.destinationGraphId;
      const excluded = new Set<string>(
        destination === undefined ? [] : [destination],
      );
      // Every containing definition would recurse, including other uses
      // outside the visible occurrence path.
      if (destination !== undefined) {
        let previousSize = -1;
        while (previousSize !== excluded.size) {
          previousSize = excluded.size;
          for (const def of Object.values(tab.store.doc.graphs)) {
            if (
              Object.values(def.nodes).some((node) =>
                excluded.has(subgraphDefIdOf(node.type) ?? ""),
              )
            )
              excluded.add(def.id);
          }
        }
      }
      // Boundary-derived schemas make subgraphs port-filterable exactly
      // like backend nodes - "anything that works on a node works on a
      // subgraph" extends to in:/out: search.
      const resolve = reg
        ? documentResolver(tab.store.doc, reg.resolve)
        : () => undefined;
      for (const def of Object.values(tab.store.doc.graphs)) {
        if (!def.boundary || def.id === here || excluded.has(def.id)) continue;
        const derived = resolve(`#${def.id}`);
        entries.push({
          type: `#${def.id}`,
          name: def.name,
          category: "subgraph",
          kind: "subgraph",
          ...(derived !== undefined ? { schema: derived } : {}),
          fields: [
            { text: def.name, weight: 3 },
            { text: `#${def.id}`, weight: 2 },
            { text: "subgraph", weight: 1 },
          ],
        });
      }
    }
    // Pack-shipped blueprints: descriptors are inline on the packs table,
    // so search costs zero fetches - the body rides only on insertion.
    if (reg?.packs) {
      for (const [packId, info] of reg.packs) {
        for (const bp of info.blueprints ?? []) {
          entries.push({
            type: `blueprint:${packId}/${bp.id}`,
            name: bp.name,
            category: info.displayName,
            ...(bp.description !== undefined
              ? { description: bp.description }
              : {}),
            pack: info.displayName,
            kind: "blueprint",
            blueprint: { packId, descriptor: bp },
            fields: [
              { text: bp.name, weight: 3 },
              { text: bp.id, weight: 2 },
              ...(bp.tags ?? []).map((t) => ({ text: t, weight: 2 })),
              ...(bp.description !== undefined
                ? [{ text: bp.description, weight: 1 }]
                : []),
              { text: info.displayName, weight: 1 },
            ],
          });
        }
      }
    }
    for (const saved of savedBlueprints()) {
      const body = saved.document;
      const schema =
        body !== undefined && reg
          ? documentResolver(body, reg.resolve)(`#${body.root}`)
          : undefined;
      entries.push({
        type: `blueprint:saved/${saved.record.id}`,
        name: saved.record.name,
        category: "This project",
        kind: "blueprint",
        ...(schema !== undefined ? { schema } : {}),
        blueprint: {
          recordId: saved.record.id,
          descriptor: {
            id: saved.record.id,
            name: saved.record.name,
            digest: saved.record.digest,
          },
        },
        fields: [
          { text: saved.record.name, weight: 3 },
          { text: "saved blueprint", weight: 1 },
        ],
      });
    }
    if (tab !== undefined && !isReadOnlyTab(tab)) {
      const installed = new Set(entries.map((entry) => entry.type));
      for (const entry of searchCatalog()) {
        const schema = entry.schema;
        if (
          installed.has(schema.type) ||
          reg?.packs?.has(entry.pack.name) ||
          searchVisibilityOf(schema) !== "normal"
        )
          continue;
        installed.add(schema.type);
        entries.push({
          type: schema.type,
          name: schema.displayName,
          category: schema.category,
          kind: "node",
          schema,
          ...(schema.description === undefined
            ? {}
            : { description: schema.description }),
          pack: entry.pack.displayName,
          fields: nodeSearchFields(schema),
          install: {
            kind: "host",
            action: "node.previewInstall",
            params: {
              type: schema.type,
              backendId: props.app.backendForTab(tab).id,
              schemaKey: catalogNodeKey(entry),
            },
          },
        });
      }
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  };

  const closePalette = (): void => {
    const restoreCanvasFocus = palette() !== undefined;
    setReplacement(undefined);
    setPalette(undefined); // NodePalette unmounts; its ephemerals die with it
    clearPaletteGhost(); // any pending noodle dies with its palette
    if (restoreCanvasFocus) queueMicrotask(() => canvasEl.focus());
  };

  const catalogSetupRequested = useSignal(props.app.nodeCatalogSetupRequested);
  createEffect(() => {
    if (catalogSetupRequested()) closePalette();
  });

  // Canvas overlays cannot rely on focus-scoped handlers: focus may move to
  // a rail control (or elsewhere). One capture-phase pair supplies dismissal
  // to every overlay; ordinary widget popovers close without consuming the
  // same pointerdown, while modal/locked surfaces retain interception.
  createEffect(() => {
    const paletteOpen = palette() !== undefined;
    const editorOpen = editor() !== undefined;
    const cornerOpen = cornerMenu() !== undefined;
    if (!paletteOpen && !editorOpen && !cornerOpen) return;

    const isInside = (event: Event, selector: string): boolean =>
      event
        .composedPath()
        .some((item) => item instanceof Element && item.matches(selector));
    const EDITOR_SURFACES =
      '.widget-editor, .widget-in-row-field, .color-editor, .asset-editor, .dinkster-select-list, .dinkster-canvas-side-representation-list, .suggestion-surface, .modal-surface[data-modal^="widget-"]';
    const AUDIO_SLIDER = ".node-media-overlay .product-slider";
    // An editor can refuse host dismissal while an effect is in flight (an
    // asset upload batch must not keep uploading into a closed overlay).
    // These handlers run window-capture, BEFORE any editor-local guard, so
    // the block must be consulted here - the editor advertises it via a
    // data attribute on its dialog body.
    const dismissBlocked = (): boolean =>
      document.querySelector(".widget-editor[data-dismiss-blocked]") !== null;
    const dismiss = (event: Event, close: () => void): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    const onWindowPointerDown = (event: PointerEvent): void => {
      if (paletteOpen) {
        if (!isInside(event, ".node-palette")) dismiss(event, closePalette);
        return;
      }
      if (editorOpen) {
        const active = editor()!;
        if (
          active.target.kind === "input" &&
          active.target.repeatPin !== undefined &&
          !dismissBlocked()
        ) {
          const viewport = editorViewport();
          const canvas = canvasEl.getBoundingClientRect();
          const x = (event.clientX - canvas.left - viewport.x) / viewport.scale;
          const y = (event.clientY - canvas.top - viewport.y) / viewport.scale;
          if (
            x >= active.rect.x &&
            x <= active.rect.x + active.rect.width &&
            y >= active.rect.y &&
            y <= active.rect.y + active.rect.height
          ) {
            dismiss(event, () => setEditor(undefined));
            return;
          }
        }
        const onNumberName = isInside(
          event,
          '.widget-in-row-field:is([data-editor-mode="INT"], [data-editor-mode="FLOAT"]) .dinkster-canvas-field-label',
        );
        const insideEditor = !onNumberName && isInside(event, EDITOR_SURFACES);
        // A dismiss-blocked editor is modal: an outside press must neither
        // dismiss it NOR activate anything underneath (a second widget
        // would replace the editor mid-upload; a lens switch would rebuild
        // the scene and close it). Editor-internal presses stay usable.
        if (!insideEditor && dismissBlocked()) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        if (!insideEditor && isInside(event, AUDIO_SLIDER)) return;
        if (!insideEditor) {
          if (isInNodeTextEditor(editor()!)) {
            // Canvas itself is not a sequential focus target, so an outside
            // press does not reliably move focus. Blur explicitly: the in-node
            // textarea commits, then this same press continues to
            // pan/select/activate its target.
            const field = document.querySelector<HTMLTextAreaElement>(
              '[data-editor-surface="in-node"] textarea',
            );
            if (field !== null && field === document.activeElement)
              field.blur();
            return;
          }
          // Non-modal popovers are pointer-transparent outside their card.
          // Commit a valid changed field and tear down synchronously in
          // capture, then let this exact pointerdown continue to its canvas
          // or control target: click, pan, and selection are not a two-gesture
          // interaction.
          if (editorClickAway === undefined) setEditor(undefined);
          else if (editorClickAway() === false) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        }
        return;
      }
      if (cornerOpen) {
        // Keep the bar inside dismissal so its click can toggle the open menu.
        const insideCorner = event
          .composedPath()
          .some(
            (item) =>
              item instanceof Element &&
              cornerControlsEl.contains(item) &&
              item.matches(
                ".minimap-menu, .canvas-zoom-menu, .canvas-corner-bar",
              ),
          );
        if (!insideCorner) dismiss(event, closeCornerMenu);
      }
    };
    // Consuming pointerdown does not stop the browser's synthesized click,
    // so DOM controls (lens switcher, toolbar buttons) would still activate
    // through the lock - suppress those too while an editor is blocked.
    const onWindowActivation = (event: MouseEvent): void => {
      if (!editorOpen || !dismissBlocked()) return;
      if (isInside(event, EDITOR_SURFACES)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onWindowKeyDown = (event: KeyboardEvent): void => {
      // Modal-lock keyboard firewall: while an editor refuses dismissal,
      // keys whose event path is OUTSIDE it must never reach application
      // shortcuts - an outside-focused Delete/undo/lens toggle changes the
      // document or scene and closes the blocked mount from behind. Keys
      // inside the editor stay usable (its own fields and controls).
      if (editorOpen && dismissBlocked() && !isInside(event, EDITOR_SURFACES)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        // Consuming Tab alone would strand a keyboard-only user: disabling
        // the file input when a batch starts can drop focus to the body,
        // and the recovery control (Cancel) lives inside the dialog. Pull
        // focus back into the blocked editor instead of eating the key.
        if (event.key === "Tab") {
          document
            .querySelector(".widget-editor[data-dismiss-blocked]")
            ?.querySelector<HTMLElement>(
              'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
            )
            ?.focus();
        }
        return;
      }
      if (event.key !== "Escape" || event.isComposing) return;
      // An expanded product listbox owns the first Escape. Its trigger keeps
      // DOM focus, so the capture-phase host must defer to the target handler.
      if (
        editorOpen &&
        isInside(event, '.product-select[aria-expanded="true"]')
      )
        return;
      if (
        editorOpen &&
        isInside(event, ".dinkster-canvas-side-representation-list")
      )
        return;
      if (
        editorOpen &&
        isInside(event, '[data-editor-surface="choice-options"]')
      )
        return;
      // So does the open mount list in a save target's box: it closes before the box.
      if (
        editorOpen &&
        isInside(event, '.dinkster-canvas-target-choice[aria-expanded="true"]')
      )
        return;
      // A shared menu, such as a type menu or a file list's place menu, owns
      // the first Escape and restores its trigger focus.
      if (
        (paletteOpen || editorOpen) &&
        isInside(event, ".dinkster-menu-popover")
      )
        return;
      // A suggestion surface is part of the live text editor, not a
      // request to close that editor. Let its target handler close only the
      // surface; the ordinary host-owned editor Escape path resumes once the
      // surface is gone.
      if (
        editorOpen &&
        document.querySelector(".suggestion-surface") &&
        isInside(event, ".widget-editor, .widget-in-row-field")
      )
        return;
      if (paletteOpen) dismiss(event, closePalette);
      else if (editorOpen) {
        // Let an unblocked native widget dialog own Escape so the browser
        // runs its cancel/close lifecycle and restores the real opener.
        // Uploading remains in the blocked branch below.
        if (
          document.querySelector('.modal-surface[data-modal^="widget-"]') &&
          !dismissBlocked()
        )
          return;
        // Consume Escape but refuse the close while the editor is blocked:
        // the overlay owns the key either way (nothing behind it should see
        // an Escape aimed at a visibly open editor).
        if (dismissBlocked()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        } else
          dismiss(event, () => {
            setEditor(undefined);
            queueMicrotask(() => canvasEl.focus());
          });
      } else if (cornerOpen) dismiss(event, closeCornerMenu);
    };
    window.addEventListener("pointerdown", onWindowPointerDown, true);
    // auxclick covers middle-click activation (tab close), dblclick covers
    // double-click-only surfaces - both synthesize independently of the
    // consumed pointerdown, so each needs its own capture guard.
    window.addEventListener("click", onWindowActivation, true);
    window.addEventListener("auxclick", onWindowActivation, true);
    window.addEventListener("dblclick", onWindowActivation, true);
    window.addEventListener("contextmenu", onWindowActivation, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    onCleanup(() => {
      window.removeEventListener("pointerdown", onWindowPointerDown, true);
      window.removeEventListener("click", onWindowActivation, true);
      window.removeEventListener("auxclick", onWindowActivation, true);
      window.removeEventListener("dblclick", onWindowActivation, true);
      window.removeEventListener("contextmenu", onWindowActivation, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    });
  });

  onMount(() => {
    const removeGestureGuards = installCanvasGestureGuards(canvasEl);
    const renderer = new CanvasRenderer(canvasEl, defaultTokens, (args) =>
      widgetPainter()(args),
    );
    canvasRenderer = renderer;
    const updateTheme = () => {
      const theme =
        document.documentElement.dataset["theme"] === "light"
          ? "light"
          : "dark";
      renderer.setColors(
        canvasColorsForTheme(theme),
        canvasTypePaintForTheme(theme),
      );
      repaintMinimap?.();
    };
    updateTheme();
    createEffect(() =>
      renderer.setTypeDisplayNames(
        (registry() ?? keptRegistry())?.typeDisplayNames,
      ),
    );
    createEffect(() => renderer.setRenamingNode(nodePrompt()?.nodeId));
    createEffect(() => renderer.setRenamingNetLabel(netPrompt()?.labelSceneId));
    createEffect(() =>
      renderer.setVideoPreviewPlayers(
        Object.fromEntries(
          visibleMediaPreviewIds().flatMap((id) => {
            const item = mediaPreviewById().get(id);
            return item?.media.kind === "video" &&
              !item.loading &&
              mediaScreenRect(
                item.node,
                item.preview,
                editorViewport(),
                canvasClientRect(),
                item.paintScale,
              ) !== undefined
              ? [[id, true as const]]
              : [];
          }),
        ),
      ),
    );
    // A picture whose heading controls are mounted shows its count and size there.
    // So does a video or a sound whose player is mounted, with its facts and Download.
    createEffect(() =>
      renderer.setPreviewHeadingControls(
        Object.fromEntries([
          ...visibleOutputPreviewKeys().flatMap((key) => {
            const item = outputImagePreviewFor(key);
            if (item?.heading === undefined) return [];
            return [[item.id, true as const]];
          }),
          ...visibleMediaPreviewIds().flatMap((id) => {
            const item = mediaPreviewById().get(id);
            return item?.media.kind === "model3d" || item?.loading === true
              ? []
              : [[id, true as const]];
          }),
          ...visibleValuePreviewIds().map((id) => [id, true as const]),
        ]),
      ),
    );
    createEffect(() => {
      const summaries = { ...editorSummaries() };
      const tab = activeTab();
      if (tab !== undefined) {
        const native = props.app.backendForTab(tab).protocol === "dinkster";
        const scene = renderer.getScene();
        const panel = scene.boundaryNodes.find(
          (node) => node.side === "inputs" && node.fields !== undefined,
        );
        const panelFace =
          panel === undefined ? undefined : boundaryFieldNode(panel);
        for (const node of [
          ...scene.nodes,
          ...(panelFace === undefined ? [] : [panelFace]),
        ]) {
          for (const row of node.layout.rows) {
            if (
              row.kind !== "widget" ||
              !["core.audioRecord", "core.webcam", "core.load3d"].includes(
                row.viewId,
              )
            )
              continue;
            const wired =
              node.id === panelFace?.id
                ? Object.hasOwn(panel!.fields!.wired, row.inputId)
                : renderer.fieldCompanion(node.id, row.valueKey) !== undefined;
            const recorder =
              row.viewId === "core.audioRecord"
                ? audioRecorders.find(
                    `${tab.id}:${currentGraphId(tab)}:${node.id}:${row.valueKey}`,
                  )
                : undefined;
            const failed = !wired && recorder?.hasProblem === true;
            const problem = failed
              ? ("error" as const)
              : !native && (!wired || row.viewId === "core.load3d")
                ? ("warning" as const)
                : undefined;
            if (problem !== undefined)
              summaries[node.id] = {
                ...summaries[node.id],
                [row.valueKey]: {
                  ...summaries[node.id]?.[row.valueKey],
                  problem,
                },
              };
          }
        }
      }
      for (const [key, draft] of editorDrafts()) {
        const item = editorSpaceByKey().get(key);
        if (
          item === undefined ||
          item.wired ||
          item.field.readOnly ||
          item.field.disabled
        )
          continue;
        summaries[draft.nodeId] = {
          ...summaries[draft.nodeId],
          ...Object.fromEntries(
            Object.entries(draft.values).map(([valueKey, value]) => [
              valueKey,
              { value },
            ]),
          ),
        };
      }
      for (const [, state] of shownAssetImports()) {
        const target = state.editor.target;
        if (target.kind !== "input" || state.phase === "refused") continue;
        // The pending name is presentation only; the stored asset stays authoritative.
        summaries[target.nodeId] = {
          ...summaries[target.nodeId],
          [target.valueKey]: { text: state.filename },
        };
      }
      for (const pending of readingFirstFiles()) {
        if (pending.tab !== tab || pending.graphId !== currentGraphId(tab))
          continue;
        for (const key of pending.keys)
          summaries[pending.nodeId] = {
            ...summaries[pending.nodeId],
            [key]: { text: message("assets.sourceReading") },
          };
      }
      renderer.setEditorSummaries(summaries);
    });
    const themeObserver = new MutationObserver(updateTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    onCleanup(() => themeObserver.disconnect());
    const reducedMotionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : undefined;
    const onReducedMotionChange = (event: MediaQueryListEvent) =>
      renderer.setReducedMotion(event.matches);
    renderer.setReducedMotion(reducedMotionQuery?.matches ?? false);
    reducedMotionQuery?.addEventListener("change", onReducedMotionChange);
    // Closed save target rows name this machine's mounts: the project's
    // default output mount and the ready writable ones.
    const factsBackend = createMemo(() => {
      backendsTick();
      tabTargets();
      const tab = activeTab();
      return tab === undefined ? undefined : props.app.backendForTab(tab);
    });
    const [mountFacts, setMountFacts] = createSolidSignal<Record<string, Json>>(
      {},
    );
    const [imagePlaceCounts, setImagePlaceCounts] = createSolidSignal<
      Record<string, Json>
    >({});
    const [recursiveImagePlaceCounts, setRecursiveImagePlaceCounts] =
      createSolidSignal<Record<string, Json>>({});
    const [mountsKnown, setMountsKnown] = createSolidSignal(false);
    const [mountReadFailed, setMountReadFailed] = createSolidSignal(false);
    createEffect(() =>
      renderer.setWidgetFacts({
        ...mountFacts(),
        IMAGE_PLACES: imagePlaceCounts(),
        SECRET: secretFacts(),
      }),
    );
    const imagePlaces = createMemo(
      () => {
        sceneVersion();
        return [
          ...new Set(
            renderer.getScene().nodes.flatMap((node) =>
              node.layout.rows.flatMap((row) => {
                if (row.kind !== "widget" || row.spec.place !== true) return [];
                const value = node.node.values[row.valueKey];
                return typeof value === "string" ? [value] : [];
              }),
            ),
          ),
        ].sort();
      },
      undefined,
      {
        equals: (before, after) =>
          before.length === after.length &&
          before.every((value, index) => value === after[index]),
      },
    );
    const recursiveImagePlaces = createMemo(
      () => {
        sceneVersion();
        return [
          ...new Set(
            renderer
              .getScene()
              .nodes.flatMap(({ node }) =>
                node.type === "dinkster.image.load_images" &&
                node.values.include_subfolders === true &&
                typeof node.values.place === "string"
                  ? [node.values.place]
                  : [],
              ),
          ),
        ].sort();
      },
      undefined,
      {
        equals: (before, after) =>
          before.length === after.length &&
          before.every((value, index) => value === after[index]),
      },
    );
    createEffect(() => {
      const backend = factsBackend();
      const places = imagePlaces();
      const recursivePlaces = recursiveImagePlaces();
      const abort = new AbortController();
      setImagePlaceCounts({});
      setRecursiveImagePlaceCounts({});
      if (backend?.protocol !== "dinkster") return;
      let request = 0;
      const read = (): void => {
        const current = ++request;
        setImagePlaceCounts({});
        setRecursiveImagePlaceCounts({});
        for (const [place, recursive] of [
          ...places.map((place) => [place, false] as const),
          ...recursivePlaces.map((place) => [place, true] as const),
        ]) {
          const match = /^mounts\/([^/]+)(?:\/(.*))?$/.exec(place);
          if (match === null) continue;
          void backend.connection
            .listMountEntries(match[1]!, {
              path: match[2] ?? "",
              kind: "media/image",
              recursive,
              limit: 1,
              signal: abort.signal,
            })
            .then((page) => {
              const count = page.total;
              if (
                !abort.signal.aborted &&
                current === request &&
                count !== undefined
              ) {
                const setCounts = recursive
                  ? setRecursiveImagePlaceCounts
                  : setImagePlaceCounts;
                setCounts((counts) => ({ ...counts, [place]: count }));
              }
            })
            .catch(() => {});
        }
      };
      read();
      const stop = backend.connection.onMountsChanged(read);
      const stopLibrary = backend.connection.onLibraryChanged((kinds) => {
        if (classifyLibraryChange(kinds) === "additions") read();
      });
      const stopPrincipal =
        backend.connection.principalGeneration.subscribe(read);
      onCleanup(() => {
        abort.abort();
        stop();
        stopLibrary();
        stopPrincipal();
      });
    });
    createEffect(() => {
      const backend = factsBackend();
      setMountFacts({});
      setMountsKnown(false);
      setMountReadFailed(false);
      if (backend?.protocol !== "dinkster") return;
      const connection = backend.connection;
      let live = true;
      let request = 0;
      const read = (): void => {
        const current = ++request;
        setMountsKnown(false);
        void fetchSavePlaces(connection)
          .then((settings) => {
            if (!live || current !== request) return;
            // A run saves to the project's output mount and never falls back to the machine's.
            const projectMount = settings.activeOutputMount;
            const ready = settings.mounts
              .filter(
                (mount) =>
                  mount.mode === "readwrite" &&
                  mount.state === "ready" &&
                  !mount.saveError,
              )
              .map((mount) => mount.id);
            setMountFacts({
              SAVE_TARGET: {
                ready,
                ...(projectMount === undefined ? {} : { projectMount }),
                names: Object.fromEntries(
                  settings.mounts.map((mount) => [
                    mount.id,
                    placeLabel(message, mount),
                  ]),
                ),
              },
            });
            setMountsKnown(true);
          })
          .catch(() => {
            if (live && current === request) setMountFacts({});
          });
      };
      setMountReadFailed(connection.mountError.get() !== undefined);
      read();
      const stop = connection.onMountsChanged(read);
      const stopPrincipal = connection.principalGeneration.subscribe(read);
      const stopStatus = connection.status.subscribe(read);
      const stopError = connection.mountError.subscribe((error) => {
        const recovered = mountReadFailed() && error === undefined;
        setMountReadFailed(error !== undefined);
        if (recovered) read();
      });
      onCleanup(() => {
        live = false;
        stop();
        stopPrincipal();
        stopStatus();
        stopError();
      });
    });
    const secretNames = createMemo(
      () => {
        sceneVersion();
        const current = renderer.getScene();
        const nodes = [
          ...current.nodes,
          ...current.boundaryNodes.flatMap((boundary) => {
            const node = boundaryFieldNode(boundary);
            return node === undefined ? [] : [node];
          }),
        ];
        return [
          ...new Set(
            nodes.flatMap((node) =>
              (node.fieldRows ?? node.layout.rows).flatMap((row) => {
                if (row.kind !== "widget" || row.secret !== true) return [];
                const value =
                  row.derivedValue ??
                  node.node.values[row.valueKey] ??
                  effectiveWidgetDefault(row.spec);
                return typeof value === "string" && value !== "" ? [value] : [];
              }),
            ),
          ),
        ].sort();
      },
      undefined,
      {
        equals: (before, after) =>
          before.length === after.length &&
          before.every((name, index) => name === after[index]),
      },
    );
    createEffect(() => {
      secretRevision();
      const names = secretNames();
      const backend = factsBackend();
      const tab = activeTab();
      const abort = new AbortController();
      setSecretFacts({});
      onCleanup(() => abort.abort());
      if (backend === undefined || isReadOnlyTab(tab)) return;
      const principal = backend.connection.principalGeneration.get();
      for (const name of names) {
        void backend.connection
          .fetchSecretPresence(name, abort.signal)
          .then((presence) => {
            if (
              !abort.signal.aborted &&
              backend.connection.principalGeneration.get() === principal
            ) {
              setSecretFacts((facts) => ({ ...facts, [name]: presence.set }));
            }
          })
          .catch(() => {});
      }
    });
    const zoomTo = (target: number) => {
      const vp = renderer.getViewport();
      const cx = canvasEl.clientWidth / 2;
      const cy = canvasEl.clientHeight / 2;
      const scale = Math.min(4, Math.max(0.05, target));
      renderer.setViewport({
        x: cx - ((cx - vp.x) / vp.scale) * scale,
        y: cy - ((cy - vp.y) / vp.scale) * scale,
        scale,
      });
    };
    const zoomBy = (factor: number) =>
      zoomTo(renderer.getViewport().scale * factor);
    zoomCanvas = zoomBy;
    // Setting the scale directly keeps a typed zoom and the reset exact;
    // scale * (1 / scale) does not round-trip to 1 in floating point.
    zoomCanvasTo = zoomTo;
    const fitView = () => renderer.fitToScene();
    fitCanvas = fitView;
    const endpointPin = (end: unknown, direction: "in" | "out") => {
      if (typeof end !== "object" || end === null || Array.isArray(end))
        return undefined;
      const e = end as JsonObject;
      if (typeof e["node"] !== "string" || typeof e["port"] !== "string")
        return undefined;
      const node = renderer
        .getScene()
        .nodes.find((node) => node.id === e["node"]);
      const pin = node?.layout.pins.find(
        (pin) =>
          pin.direction === direction &&
          pin.address.port === e["port"] &&
          pin.widgetTap !== true,
      );
      return pin === undefined ? undefined : { pin, nodeId: node!.id };
    };
    const selectConnectedKind = (
      invocation: CommandInvocation,
    ): CommandInvocation => {
      const params = invocation.params as JsonObject;
      const invocations =
        invocation.command === "batch" && Array.isArray(params["invocations"])
          ? (params["invocations"] as JsonObject[])
          : [invocation as unknown as JsonObject];
      const connectIndex = invocations.findIndex(
        (entry) =>
          entry["command"] === "link.connect" ||
          entry["command"] === "link.rewire",
      );
      if (connectIndex < 0) return invocation;
      const connect = invocations[connectIndex]!;
      const connectParams = connect["params"] as JsonObject;
      const to = connectParams["to"] as JsonObject;
      const oldLink =
        connect["command"] === "link.rewire"
          ? renderer
              .getScene()
              .links.find((link) => link.id === connectParams["linkId"])
          : undefined;
      const from =
        oldLink?.from.kind === "port" ? oldLink.from : connectParams["from"];
      const producer = endpointPin(from, "out");
      const target = endpointPin(to, "in");
      let slot = target?.pin.dynamicSlot;
      if (!producer || !target || !slot) return invocation;
      const releasesBinding = invocations
        .slice(0, connectIndex)
        .some((entry) => {
          const params = entry["params"] as JsonObject;
          return (
            entry["command"] === "boundary.unbind" &&
            params["side"] === "inputs" &&
            params["graphId"] === connectParams["graphId"] &&
            params["node"] === to["node"] &&
            params["port"] === to["port"]
          );
        });
      if (releasesBinding) {
        // The boundary no longer owns the slot after this batch unbinds it.
        const node = renderer
          .getScene()
          .nodes.find((node) => node.id === target.nodeId);
        const origin =
          node?.elaborated &&
          elabInputsOf(node.elaborated).find(
            (input) => input.address.port === target.pin.address.port,
          )?.origin;
        if (origin?.kind === "slot" && origin.variants !== undefined)
          slot = { construct: origin.construct, variants: origin.variants };
      }
      let type = frameCrossing(
        renderer.getScene(),
        { node: producer.nodeId, port: producer.pin.address.port },
        { node: target.nodeId, port: target.pin.address.port },
        oldLink?.fromType ?? producer.pin.type,
      ).type;
      const region = renderer
        .getScene()
        .nodes.find((node) => node.id === target.nodeId)?.node.region;
      const repeatInput =
        region?.kind === "repeat" &&
        region.countPort !== target.pin.portId &&
        target.pin.repeatControl === undefined &&
        !region.statePorts?.includes(target.pin.portId);
      if (repeatInput && type.kind === "list") type = type.element;
      const variants =
        repeatInput && region.elementPorts?.includes(target.pin.portId)
          ? slot.variants.map((variant) => ({
              ...variant,
              type:
                variant.type.kind === "list"
                  ? variant.type.element
                  : variant.type,
            }))
          : slot.variants;
      const variant = autoSpecialization(type, variants, undefined);
      if (variant === undefined) return invocation;
      const specialization = {
        command: "dynamic.specializeSlot",
        params: {
          graphId: slot.owner?.graphId ?? connectParams["graphId"],
          nodeId: slot.owner?.nodeId ?? to["node"],
          construct: slot.construct,
          variant,
        },
      };
      return {
        command: "batch",
        params: {
          invocations: [
            ...invocations.slice(0, connectIndex),
            specialization,
            ...invocations.slice(connectIndex),
          ],
        },
      } as CommandInvocation;
    };
    createEffect(() => {
      settingsTick();
      renderer.setGridVisible(props.app.settings.get("canvas.grid.visible"));
      renderer.setDetailMinScale(
        props.app.settings.get<number>("canvas.detailMinPercent") / 100,
      );
      renderer.setDetailMode(
        props.app.settings.get<"automatic" | "fixed">("canvas.detailMode"),
      );
      setDetailMinScale(renderer.getTokens().detailMinScale);
      if (!props.app.settings.get<boolean>("canvas.smoothWheelZoom"))
        renderer.cancelViewportAnimation();
      repaintMinimap?.();
    });
    createEffect(() => {
      extensionRevision();
      renderer.setCanvasLayers(props.app.canvasLayers.get(), (id, error) => {
        props.app.reportProblems(`canvas-layer:${id}`, [
          diag(
            "error",
            "extension",
            "extension.canvas-layer-failed",
            `canvas layer '${id}' failed to draw: ${String(error)}`,
          ),
        ]);
      });
    });

    // -- presence egress (shared sessions) ---------------------------------
    // Declared BEFORE the controller: its onSelectionChange callback can
    // fire during setup, and publishPresence reads both of these. The
    // channel owns throttling; this only assembles the local snapshot.
    let pointerWorld: { x: number; y: number } | undefined;
    let lastSelection: ReadonlySet<string> = new Set();
    // This instance's latest selection snapshot; mirrored into the
    // app-level canvasSelection signal only while this editor is focused.
    let instanceSelection: CanvasSelectionSnapshot = EMPTY_CANVAS_SELECTION;
    let lastRerouteSelection: ReadonlySet<string> = new Set();
    let hoverNode: string | undefined;
    let dragOffsets:
      | ReadonlyMap<string, { readonly dx: number; readonly dy: number }>
      | undefined;
    let linkOrigin: PresenceLinkDrag["origin"] | undefined;
    let refreshPresenceProjection = (): void => {};
    const linkPresence = (): PresenceLinkDrag | undefined => {
      const cursor = pointerWorld;
      return cursor !== undefined && linkOrigin !== undefined
        ? { origin: linkOrigin, cursor }
        : undefined;
    };
    const publishPresence = (): void => {
      const tab = activeTab();
      if (!tab) return;
      const channel = collabTabs().get(tab.id)?.presence;
      // Visible world rect from the live camera: omitted while the canvas
      // has no layout yet (zero CSS size would broadcast a degenerate rect).
      const vp = renderer.getViewport();
      const cw = canvasEl.clientWidth;
      const ch = canvasEl.clientHeight;
      const view =
        cw > 0 && ch > 0 && vp.scale > 0
          ? {
              x: -vp.x / vp.scale,
              y: -vp.y / vp.scale,
              w: cw / vp.scale,
              h: ch / vp.scale,
            }
          : undefined;
      if (view !== undefined) props.app.publishBoardWorkflowPresence(tab, view);
      if (channel === undefined) return;
      const link = linkPresence();
      channel.setLocal({
        graph: currentGraphId(tab),
        cursor: pointerWorld,
        identity: { kind: "human" },
        // Sorted so the channel's change detection sees set identity, not
        // whatever iteration order the controller's Set happens to hold.
        selection: [...lastSelection].sort(),
        ...(lastRerouteSelection.size > 0
          ? { reroutes: [...lastRerouteSelection].sort() }
          : {}),
        ...(view !== undefined ? { view } : {}),
        ...(hoverNode !== undefined ? { hover: hoverNode } : {}),
        ...(dragOffsets !== undefined && dragOffsets.size > 0
          ? { drag: dragOffsets }
          : {}),
        ...(link !== undefined ? { link } : {}),
      });
    };

    let controller!: InteractionController;
    let selectionIntentVersion = 0;
    let pruningSelection = false;
    const selectedSurface = () =>
      selectionOnSurface(scene, {
        nodes: controller.getSelection(),
        reroutes: controller.getRerouteSelection(),
        groups: controller.getGroupSelection(),
      });
    const lifecycleSelection = () => {
      const surface = selectedSurface();
      const tab = activeTab();
      const frameId =
        surface?.nodes[0]?.source?.frameId ??
        surface?.reroutes[0]?.source?.frameId ??
        surface?.groups[0]?.source?.frameId;
      const frame = scene.nodes.find((node) => node.id === frameId)?.frame;
      const graphId = frame?.graphId ?? scene.graphId;
      const groupMembership =
        tab?.store.doc.view.graphs[graphId]?.groupMembership ??
        (scene.groupMembership === undefined
          ? undefined
          : frameId === undefined
            ? scene.groupMembership
            : remapGroupMembership(scene.groupMembership, {
                nodes: new Map(
                  scene.nodes
                    .filter((node) => node.source?.frameId === frameId)
                    .map((node) => [node.id, node.source!.nodeId]),
                ),
                reroutes: new Map(
                  scene.reroutes
                    .filter((point) => point.source?.frameId === frameId)
                    .map((point) => [point.id, point.source!.id]),
                ),
                groups: new Map(
                  scene.groups
                    .filter((group) => group.source?.frameId === frameId)
                    .map((group) => [group.id, group.source!.id]),
                ),
                boundary: new Map(),
              }));
      const localScene = {
        ...scene,
        nodes: scene.nodes
          .filter((node) => node.source?.frameId === frameId)
          .map((node) => ({
            ...node,
            id: node.source?.nodeId ?? node.id,
            x: node.x - (node.source?.offsetX ?? 0),
            y: node.y - (node.source?.offsetY ?? 0),
          })),
        reroutes: scene.reroutes
          .filter((point) => point.source?.frameId === frameId)
          .map((point) => ({
            ...point,
            id: point.source?.id ?? point.id,
            x: point.x - (point.source?.offsetX ?? 0),
            y: point.y - (point.source?.offsetY ?? 0),
          })),
        groups: scene.groups
          .filter((group) => group.source?.frameId === frameId)
          .map((group) => ({
            ...group,
            id: group.source?.id ?? group.id,
            x: group.x - (group.source?.offsetX ?? 0),
            y: group.y - (group.source?.offsetY ?? 0),
          })),
      };
      return {
        graphId,
        frameId,
        scene: localScene,
        instancePath:
          frame?.instancePath ??
          (tab === undefined ? [] : (viewInstancePath(tab) ?? [])),
        nodeIds:
          surface?.nodes.map((node) => node.source?.nodeId ?? node.id) ??
          [...controller.getSelection()].filter((id) =>
            scene.nodes.some((node) => node.id === id),
          ),
        rerouteIds: surface?.reroutes.map(
          (point) => point.source?.id ?? point.id,
        ) ?? [...controller.getRerouteSelection()],
        groupIds: surface?.groups.map(
          (group) => group.source?.id ?? group.id,
        ) ?? [...controller.getGroupSelection()],
        geometry: geometryOfLifecycleScene(localScene, frameId),
        ...(groupMembership !== undefined ? { groupMembership } : {}),
      };
    };
    const canExtractSubgraph = (): boolean => {
      const selection = lifecycleSelection();
      return selectedSurface() === undefined
        ? selection.nodeIds.length +
            selection.rerouteIds.length +
            selection.groupIds.length >
            0
        : hasExtractSelection(selection);
    };
    const canFlattenSubgraph = (): boolean => {
      const tab = activeTab();
      const selection = lifecycleSelection();
      return (
        tab !== undefined &&
        controller.getSelection().size === 1 &&
        isFlattenSelection(
          tab.store.doc,
          selection.graphId,
          selection.nodeIds,
          lifecycleOtherSelectionCount(controller),
        )
      );
    };
    /** Why the one selected subgraph node cannot be flattened, when canFlattenSubgraph holds. */
    const flattenRefusalOfSelection = (tab: Tab) => {
      const { graphId, nodeIds, instancePath } = lifecycleSelection();
      const nodeId = nodeIds[0]!;
      return flattenShellRefusalDiagnostic(
        tab.store.doc.graphs[graphId]!.nodes[nodeId]!,
        graphId,
        instancePath,
        nodeId,
      );
    };
    const captureLifecycleTarget = (tab: Tab, graphId: string) => {
      const store = tab.store;
      const stack = tab.graphStack.get();
      const path = tab.instancePath.get();
      const select = lifecycleSelectNodes;
      let changedTab = false;
      const unsubscribe = props.app.activeTabId.subscribe(() => {
        changedTab = true;
      });
      const isCurrent = () =>
        !changedTab &&
        select !== undefined &&
        lifecycleSelectNodes === select &&
        activeTab() === tab &&
        tab.store === store &&
        tab.graphStack.get() === stack &&
        tab.instancePath.get() === path &&
        currentGraphId(tab) === graphId;
      return {
        isCurrent,
        selectNodes: (
          nodeIds: readonly string[],
          reroutes?: readonly string[],
          groups?: readonly string[],
        ) => {
          if (isCurrent()) select!(nodeIds, reroutes, groups);
        },
        dispose: unsubscribe,
      };
    };
    const presentationWaiters = new Set<{
      ready: () => boolean;
      resolve: () => void;
    }>();
    const flushPresentationWaiters = (disposed = false) => {
      for (const waiter of presentationWaiters) {
        if (!disposed && !waiter.ready()) continue;
        presentationWaiters.delete(waiter);
        waiter.resolve();
      }
    };
    onCleanup(() => flushPresentationWaiters(true));
    const waitForPresentation = (
      tab: Tab,
      isCurrent: () => boolean,
    ): Promise<void> => {
      const ready = () =>
        !isCurrent() || sceneBuildContext?.sourceDocument === tab.store.doc;
      if (ready()) return Promise.resolve();
      return new Promise((resolve) =>
        presentationWaiters.add({ ready, resolve }),
      );
    };
    let pointerDownPath: readonly string[] | undefined;
    const dispatchGesture = async (
      tab: Tab,
      invocation: CommandInvocation,
      path = pointerDownPath ?? tab.instancePath.get(),
      pin?: WireDropPin,
    ): Promise<CommandOutcome> => {
      const target = captureLifecycleTarget(tab, currentGraphId(tab));
      const gestureScene = renderer.getScene();
      const releasePresentation = renderer.retainGesturePresentation();
      try {
        const before = tab.store.doc;
        const command =
          invocation.command === "node.drop"
            ? invocation
            : commandForScene(gestureScene, invocation, before);
        const outcome = await props.app.dispatchEditInBackground(
          tab,
          command,
          logGestureRefusal,
        );
        if (outcome.ok) await waitForPresentation(tab, target.isCurrent);
        if (!outcome.ok && target.isCurrent()) {
          if (pin === undefined) showGestureRefusal(outcome.diagnostics);
          else showWireRefusal(outcome.diagnostics, pin);
        }
        if (outcome.ok && target.isCurrent()) {
          if (outcome.selection !== undefined)
            target.selectNodes(
              outcome.selection.nodeIds,
              outcome.selection.rerouteIds,
              outcome.selection.groupIds,
            );
          showUnusedPinNotices(props.app, tab, before, outcome.doc, path);
          const resolve = props.app.registryForTab(tab)?.resolve;
          if (resolve !== undefined && invocation.command !== "node.drop")
            showInactiveKindNotices(
              props.app,
              tab,
              before,
              outcome.doc,
              path,
              resolve,
            );
        }
        return outcome;
      } finally {
        releasePresentation();
        target.dispose();
      }
    };

    const dispatchInsertion = (
      tab: Tab,
      invocation: CommandInvocation,
      destination?: LinkDropContext["destination"],
      reportFailure?: (diagnostics: readonly Diagnostic[]) => void,
    ) => {
      const scene = renderer.getScene();
      if (
        activeTab() === tab &&
        sceneBuildInput !== undefined &&
        scene.nodes.some((node) => node.frame !== undefined)
      ) {
        const stage = () => {
          const prepared = tab.store.prepareDispatch?.(invocation);
          if (!prepared?.ok) return;
          const reg = props.app.registryForTab(tab);
          const resolve = documentResolver(
            prepared.document,
            (type) => props.app.virtualNodeSchema(type) ?? reg?.resolve(type),
          );
          return buildScene({
            ...sceneBuildInput!,
            document: prepared.document,
            resolve,
            occurrenceView: occurrenceDynamicView(
              prepared.document,
              resolve,
              viewInstancePath(tab) ?? [],
            ),
          });
        };
        const append = (commands: readonly CommandInvocation[]) => {
          const insertions =
            invocation.command === "batch"
              ? (invocation.params as { invocations: Json[] }).invocations
              : [invocation as unknown as Json];
          invocation = {
            ...invocation,
            command: "batch",
            params: {
              invocations: [...insertions, ...commands] as unknown as Json[],
            },
          };
        };
        let next = stage();
        if (next !== undefined) {
          const move = frameShellInsertionCommand(
            scene,
            next,
            destination,
            renderer.getTokens().padX * 2,
          );
          if (move !== undefined) {
            append([move]);
            next = stage();
          }
        }
        if (next !== undefined) {
          const growth = frameInsertionGrowthCommands(scene, next);
          if (growth.length > 0) append(growth);
        }
      }
      return props.app.dispatchEditTo(tab, invocation, reportFailure);
    };
    insertRerouteAt = async (context): Promise<CommandOutcome | undefined> => {
      const tab = activeTab();
      if (tab)
        return dispatchGesture(tab, {
          command: "reroute.insert",
          params: {
            graphId: currentGraphId(tab),
            linkId: context.linkId,
            position: context.position,
          },
        });
    };
    const enterSubgraph = (tab: Tab, node: SceneNode): void => {
      const defId = subgraphDefIdOf(node.node.type);
      if (defId === undefined || tab.store.doc.graphs[defId] === undefined)
        return;
      if (node.source !== undefined) {
        const plan = diagnosticFocusPlan(tab.store.doc, {
          occurrence: {
            instancePath: node.source.instancePath.map(asNodeId),
            node: asNodeId(node.source.nodeId),
          },
        });
        if (plan === undefined) return;
        restoreNavigation(tab, plan.graphStack, plan.instancePath);
      }
      pushGraph(tab, defId, node.source?.nodeId ?? node.node.id);
    };
    const repeatInvocation = (node: SceneNode): CommandInvocation => ({
      command: "region.setRepeat",
      params: {
        graphId: node.source?.graphId ?? renderer.getScene().graphId,
        nodeId: node.source?.nodeId ?? node.id,
        enabled: node.node.region?.kind !== "repeat",
        elementPorts: [
          ...new Set(
            renderer
              .getScene()
              .links.flatMap((link) =>
                link.drivesValue !== false &&
                link.fromType?.kind === "list" &&
                link.to.kind === "port" &&
                link.to.node === node.id
                  ? [link.to.port]
                  : [],
              )
              .filter(
                (port) =>
                  node.elaborated !== undefined &&
                  elabInputsOf(node.elaborated).some(
                    (input) => input.address.port === port,
                  ),
              ),
          ),
        ],
      },
    });
    const beginExtractSubgraph = async (repeat = false): Promise<boolean> => {
      const tab = activeTab();
      const reg = tab ? props.app.registryForTab(tab) : undefined;
      if (!tab || isReadOnlyTab(tab) || !reg || !canExtractSubgraph())
        return false;
      if (selectedSurface() === undefined) {
        showGestureRefusal([
          diag(
            "info",
            "command",
            "subgraph.extract.mixedSurfaces",
            message("canvas.subgraph.selectOneSurface"),
          ),
        ]);
        return false;
      }
      const selection = lifecycleSelection();
      const graphId = selection.graphId;
      let invocation = extractSubgraphInvocationThroughBridge({
        document: tab.store.doc,
        graphId,
        instancePath: selection.instancePath,
        selection,
        resolveSchema: reg.resolve,
        report: (diagnostic) => reportGestureRefusal([diagnostic]),
      });
      if (invocation === undefined) return false;
      if (repeat) {
        const scene = renderer.getScene();
        const repeatListInputs = scene.links.flatMap((link) => {
          if (link.fromType?.kind !== "list" || link.to.kind !== "port")
            return [];
          const to = link.to;
          const target = scene.nodes.find((node) => node.id === to.node);
          if ((target?.source?.graphId ?? scene.graphId) !== graphId) return [];
          return [{ node: target?.source?.nodeId ?? to.node, port: to.port }];
        });
        const planned = repeatExtractInvocation(
          tab.store.doc,
          graphId,
          invocation,
          repeatListInputs.map((input) => ({
            node: asNodeId(input.node),
            port: asPortId(input.port),
          })),
          reg.resolve,
          (document) =>
            buildScene({
              document,
              graphId,
              resolve: documentResolver(document, reg.resolve),
              tokens: defaultTokens,
              measure,
              widgetMeasure,
              seedControllerEnabled: props.app.settings.get<boolean>(
                "features.seedController.enabled",
              ),
            }),
          tab.store.allocationActor,
          props.app.settings.get<boolean>("canvas.moveNodesAsideForSubgraphs"),
        );
        if (planned.invocation === undefined) {
          showGestureRefusal(planned.diagnostics);
          return false;
        }
        invocation = planned.invocation;
      }
      const target = captureLifecycleTarget(tab, currentGraphId(tab));
      try {
        const result = await commitExtract({
          invocation,
          beforeNodeIds: new Set(
            Object.keys(tab.store.doc.graphs[graphId]?.nodes ?? {}),
          ),
          graphId,
          dispatch: async (command) => {
            const outcome = await props.app.dispatchTo(
              tab,
              command,
              logGestureRefusal,
            );
            if (outcome.ok && selection.frameId !== undefined)
              await waitForPresentation(tab, target.isCurrent);
            if (!outcome.ok && target.isCurrent())
              showGestureRefusal(outcome.diagnostics);
            return outcome;
          },
        });
        if (result.status === "committed")
          target.selectNodes(
            selection.frameId === undefined
              ? result.selectedNodeIds
              : renderer
                  .getScene()
                  .nodes.filter(
                    (node) =>
                      node.source !== undefined &&
                      node.source.frameId === selection.frameId &&
                      result.selectedNodeIds.includes(node.source.nodeId),
                  )
                  .map((node) => node.id),
          );
        return result.status === "committed";
      } finally {
        target.dispose();
      }
    };
    const flattenSelectedSubgraph = async (): Promise<boolean> => {
      const tab = activeTab();
      const reg = tab ? props.app.registryForTab(tab) : undefined;
      const selection = lifecycleSelection();
      const graphId = selection.graphId;
      const nodeId = selection.nodeIds[0];
      if (
        !tab ||
        isReadOnlyTab(tab) ||
        !reg ||
        !nodeId ||
        !canFlattenSubgraph()
      )
        return false;
      const occurrence = selection.geometry.find(
        (item) => item.kind === "node" && item.id === nodeId,
      );
      const drawn = scene.nodes.find((node) =>
        controller.getSelection().has(node.id),
      );
      const bodyOrigin =
        drawn?.frame === undefined
          ? undefined
          : {
              x: drawn.frame.offsetX - (drawn.source?.offsetX ?? 0),
              y: drawn.frame.offsetY - (drawn.source?.offsetY ?? 0),
            };
      const target = captureLifecycleTarget(tab, currentGraphId(tab));
      try {
        return await flattenSubgraphThroughBridge({
          document: tab.store.doc,
          graphId,
          instancePath: selection.instancePath,
          nodeId,
          occurrence,
          ...(bodyOrigin === undefined ? {} : { bodyOrigin }),
          resolveSchema: reg.resolve,
          seedControllerEnabled: props.app.settings.get<boolean>(
            "features.seedController.enabled",
          ),
          measure,
          widgetMeasure,
          report: (diagnostic) => {
            if (target.isCurrent()) reportGestureRefusal([diagnostic]);
          },
          dispatch: async (invocation) => {
            const outcome = await dispatchInsertion(
              tab,
              invocation,
              undefined,
              logGestureRefusal,
            );
            if (outcome.ok && selection.frameId !== undefined)
              await waitForPresentation(tab, target.isCurrent);
            return outcome;
          },
          selectNodes: (ids) =>
            target.selectNodes(
              selection.frameId === undefined
                ? ids
                : renderer
                    .getScene()
                    .nodes.filter(
                      (node) =>
                        node.source !== undefined &&
                        node.source.frameId === selection.frameId &&
                        ids.includes(node.source.nodeId),
                    )
                    .map((node) => node.id),
            ),
        });
      } finally {
        target.dispose();
      }
    };
    const widgetExposureItem = (
      tab: Tab,
      node: SceneNode,
      row: Extract<LayoutRow, { kind: "widget" }>,
      exposed = new Set(exposedParameters(tab.store.doc).map(exposedKey)),
    ): MenuActionItem | undefined => {
      const target = widgetMenuTarget(node.id, row);
      if (
        !props.app.exposureEnabled ||
        target.kind !== "widget" ||
        target.synthetic === true
      )
        return undefined;
      const home = target.owner ?? {
        graphId: currentGraphId(tab),
        nodeId: target.nodeId,
        inputId: target.inputId,
      };
      if (!tab.store.doc.graphs[home.graphId]?.nodes[home.nodeId])
        return undefined;
      const active = exposed.has(exposedKey(home));
      return {
        id: "core.widget.expose.toggle",
        label: active ? "Remove from app view" : "Add to app view",
        checked: active,
        action: {
          kind: "command",
          invocation: {
            command: active ? "params.unexpose" : "params.expose",
            params: home,
          },
        },
      };
    };
    const previewExposureItem = (
      tab: Tab,
      node: SceneNode,
      exposed = new Set(exposedPreviews(tab.store.doc).map(exposedPreviewKey)),
    ): MenuActionItem | undefined => {
      const home = { graphId: currentGraphId(tab), nodeId: node.id };
      if (
        !props.app.exposureEnabled ||
        !tab.store.doc.graphs[home.graphId]?.nodes[home.nodeId]
      )
        return undefined;
      const active = exposed.has(exposedPreviewKey(home));
      return {
        id: "core.node.preview.expose.toggle",
        label: active ? "Remove from app view" : "Add to app view",
        checked: active,
        action: {
          kind: "command",
          invocation: {
            command: active ? "previews.unexpose" : "previews.expose",
            params: home,
          },
        },
      };
    };
    lifecycleSelectNodes = (ids, reroutes, groups) =>
      controller.setSelection(ids, [], reroutes, groups);
    /** A node's own menu buttons share the body button availability rules. */
    const nodeMenuButtonGroups = (
      tab: Tab,
      target: MenuTarget,
      schema: NodeSchema | undefined,
    ): ResolvedMenuGroup[] => {
      if (target.kind !== "node" || schema?.menu === undefined) return [];
      const labels = renderer
        .getScene()
        .nodes.find((node) => node.id === target.nodeId)?.elaborated?.menu;
      const items = schema.menu
        .filter((button) => button.visible !== false)
        .map((button): MenuActionItem => {
          const availability = buttonAvailabilityOf(
            buttonPlaceOf(tab, target.nodeId, button.id, true),
          );
          return {
            id: `node.button.${button.id}`,
            label:
              labels?.find((item) => item.id === button.id)?.label ?? button.id,
            ...(availability.enabled
              ? {}
              : { disabled: true, hint: availability.reason }),
            action: {
              kind: "host",
              action: "pressNodeMenuButton",
              params: { nodeId: target.nodeId, button: button.id },
            },
          };
        });
      return items.length === 0 ? [] : [{ group: "00-node-buttons", items }];
    };

    const openCanvasMenu = (
      target: MenuTarget,
      worldX: number,
      worldY: number,
      additionalGroups: readonly ResolvedMenuGroup[] = [],
      submenuId?: string,
      refreshGroups?: (groups: readonly ResolvedMenuGroup[]) => void,
    ): void => {
      const tab = activeTab();
      if (!tab) return;
      if (target.kind === "node") {
        const nodeId = target.nodeId;
        const node = renderer
          .getScene()
          .nodes.find((candidate) => candidate.id === nodeId);
        const region = node?.layout.preview ?? node?.layout.textOutput;
        if (
          node !== undefined &&
          region !== undefined &&
          worldX >= node.x + region.x &&
          worldX <= node.x + region.x + region.width &&
          worldY >= node.y + region.y &&
          worldY <= node.y + region.y + region.height
        ) {
          target = { ...target, previewSurface: true };
        }
      }
      closePalette();
      setEditor(undefined);
      const menuScene = renderer.getScene();
      const targetSceneNode =
        "nodeId" in target
          ? menuScene.nodes.find((node) => node.id === target.nodeId)
          : undefined;
      const source = targetSceneNode?.source;
      const groupSource =
        target.kind === "group"
          ? menuScene.groups.find((group) => group.id === target.groupId)
              ?.source
          : undefined;
      const rerouteSource =
        target.kind === "reroute"
          ? menuScene.reroutes.find((dot) => dot.id === target.rerouteId)
              ?.source
          : undefined;
      const netLinkSource =
        target.kind === "link" && target.netId !== undefined
          ? menuScene.links.find((link) => link.id === target.linkId)?.source
          : undefined;
      const editGraphId =
        source?.graphId ??
        groupSource?.graphId ??
        rerouteSource?.graphId ??
        netLinkSource?.graphId ??
        currentGraphId(tab);
      let editTarget =
        source !== undefined && "nodeId" in target
          ? { ...target, nodeId: source.nodeId }
          : groupSource !== undefined && target.kind === "group"
            ? { ...target, groupId: groupSource.id }
            : rerouteSource !== undefined && target.kind === "reroute"
              ? { ...target, rerouteId: rerouteSource.id }
              : target;
      if (netLinkSource !== undefined && editTarget.kind === "link") {
        const to = editTarget.to;
        editTarget = {
          ...editTarget,
          linkId: netLinkSource.id,
          to:
            "node" in to
              ? {
                  ...to,
                  node:
                    menuScene.nodes.find((node) => node.id === to.node)?.source
                      ?.nodeId ?? to.node,
                }
              : to,
        };
      }
      // Schema display name of a node target: menu items (Reset Name) need it
      // to distinguish a real rename from an equal-to-original title.
      const targetNode =
        editTarget.kind === "node"
          ? tab.store.doc.graphs[editGraphId]?.nodes[editTarget.nodeId]
          : undefined;
      const menuRegistry = registry();
      const menuResolve = menuRegistry
        ? documentResolver(
            tab.store.doc,
            props.app.resolverWithVirtualNodes(menuRegistry.resolve),
          )
        : undefined;
      const targetSchema = targetNode
        ? menuResolve?.(targetNode.type)
        : undefined;
      const previewCapable = previewCapabilityOf(menuResolve);
      const ctx = canvasMenuContext({
        doc: tab.store.doc,
        namedNets: props.app.settings.get<boolean>(
          "features.namedNets.enabled",
        ),
        ...(targetNode
          ? { nodeDisplayName: targetSchema?.displayName ?? targetNode.type }
          : {}),
        ...(targetSchema?.hasDocs === true ? { nodeHasDocs: true } : {}),
        ...(previewCapable !== undefined ? { previewCapable } : {}),
        ...(menuResolve !== undefined ? { resolve: menuResolve } : {}),
        retainedOutputNodeIds: renderer
          .getScene()
          .nodes.filter(
            (node) =>
              node.elaborated !== undefined &&
              [...elabOutputsOf(node.elaborated)].some(
                (output) => output.kept !== undefined,
              ),
          )
          .map((node) => node.id),
        shortcuts: Object.fromEntries(
          [
            "edit.delete",
            "node.mute",
            "node.bypass",
            "node.minimize",
            "node.help",
          ].flatMap((command) => {
            const combo = props.app.keybindings.combo(command);
            return combo === undefined ? [] : [[command, combo]];
          }),
        ),
        graphId: editGraphId,
        target: editTarget,
        selection: {
          nodes: [
            ...new Set(
              [...controller.getSelection()].flatMap((id) => {
                const node = menuScene.nodes.find((node) => node.id === id);
                return (node?.source?.graphId ?? currentGraphId(tab)) ===
                  editGraphId
                  ? [node?.source?.nodeId ?? id]
                  : [];
              }),
            ),
          ],
          links: source === undefined ? [...controller.getLinkSelection()] : [],
          reroutes: [...controller.getRerouteSelection()].flatMap((id) => {
            const dot = menuScene.reroutes.find((dot) => dot.id === id);
            return dot?.source?.frameId === rerouteSource?.frameId
              ? [dot?.source?.id ?? id]
              : [];
          }),
        },
        worldX: worldX - (source?.offsetX ?? 0),
        worldY: worldY - (source?.offsetY ?? 0),
      });
      const menuNodeIds =
        editTarget.kind === "node"
          ? ctx.selection.nodes.includes(editTarget.nodeId)
            ? ctx.selection.nodes
            : [editTarget.nodeId]
          : [];
      const subgraphId =
        targetSceneNode && subgraphDefIdOf(targetSceneNode.node.type);
      const menuSubgraph =
        subgraphId === undefined ? undefined : tab.store.doc.graphs[subgraphId];
      const scopes =
        source === undefined && menuNodeIds.length > 0
          ? props.app.previewSelectionExecutionScopes(tab, menuNodeIds)
          : undefined;
      const engineOffReason = props.app.engineOffReason(tab, message);
      const modeNodes =
        targetSceneNode !== undefined &&
        controller.getSelection().has(targetSceneNode.id)
          ? menuScene.nodes.filter((node) =>
              controller.getSelection().has(node.id),
            )
          : targetSceneNode === undefined
            ? []
            : [targetSceneNode];
      const flattenRefusal = canFlattenSubgraph()
        ? flattenRefusalOfSelection(tab)
        : undefined;
      const deletedLink =
        target.kind === "link"
          ? menuScene.links.find((link) => link.id === target.linkId)
          : undefined;
      const deleteCommand =
        deletedLink &&
        commandForScene(
          menuScene,
          {
            command: "link.disconnect",
            params: { graphId: menuScene.graphId, linkId: deletedLink.id },
          },
          tab.store.doc,
        );
      const deletedOccurrence =
        deletedLink?.source === undefined
          ? menuScene.occurrence
          : menuScene.nodes.find(
              (node) => node.id === deletedLink.source?.frameId,
            )?.frame?.occurrence;
      const deletePlan =
        deleteCommand?.command === "boundary.unbind" ||
        deletedLink?.effectiveIdentity === undefined ||
        deletedOccurrence === undefined ||
        menuResolve === undefined
          ? undefined
          : occurrencePlanner()?.planOccurrenceLinkMutation(
              tab.store.doc,
              menuResolve,
              {
                kind: "disconnect",
                owner: deletedOccurrence.owner,
                bodyGraph: deletedOccurrence.bodyGraph,
                link: deletedLink.effectiveIdentity,
              },
            );
      const resolvedGroups = [
        ...additionalGroups.filter(
          (group) => group.group === "40-repeat-choice",
        ),
        // Keep the node's own buttons above its standard actions.
        ...nodeMenuButtonGroups(tab, target, targetSchema),
        ...resolveNodeMenuGroups(
          props.app.menuRegistry,
          ctx,
          engineOffReason === undefined && scopes?.upTo !== undefined,
          !isReadOnlyTab(tab),
          engineOffReason ??
            (scopes === undefined
              ? message("execution.scopes.checking")
              : (scopes.upToReason ?? message("canvas.hover.scope.noTargets"))),
          selectionGroupInvocation(menuScene, currentGraphId(tab), {
            nodes: controller.getSelection(),
            reroutes: controller.getRerouteSelection(),
            groups: controller.getGroupSelection(),
          }) !== undefined,
        ).map(
          (group): ResolvedMenuGroup => ({
            ...group,
            items: group.items.map((item) =>
              target.kind === "reroute" &&
              menuScene.reroutes.find((dot) => dot.id === target.rerouteId)
                ?.occurrenceOwner !== undefined &&
              item.id.startsWith("core.reroute.") &&
              item.children === undefined &&
              item.action.kind === "command"
                ? {
                    ...item,
                    action: {
                      kind: "command" as const,
                      invocation: commandForScene(
                        menuScene,
                        {
                          ...item.action.invocation,
                          params: {
                            ...(item.action.invocation.params as JsonObject),
                            graphId: menuScene.graphId,
                            rerouteIds: (
                              (item.action.invocation.params as JsonObject)
                                .rerouteIds as string[]
                            ).map(
                              (id) =>
                                menuScene.reroutes.find(
                                  (dot) =>
                                    (dot.source?.id ?? dot.id) === id &&
                                    dot.source?.frameId ===
                                      rerouteSource?.frameId,
                                )?.id ?? id,
                            ),
                          },
                        },
                        tab.store.doc,
                      ),
                    },
                  }
                : (item.id === "core.link.delete" ||
                      item.id === "core.link.addReroute") &&
                    item.children === undefined &&
                    item.action.kind === "command"
                  ? {
                      ...item,
                      ...(item.id === "core.link.delete" &&
                      deletedLink?.effectiveIdentities !== undefined &&
                      deleteCommand?.command !== "boundary.unbind" &&
                      deletePlan?.ok !== true
                        ? { disabled: true }
                        : {}),
                      action: {
                        kind: "command" as const,
                        invocation:
                          item.id === "core.link.delete" &&
                          deletePlan?.ok === true
                            ? deletePlan.invocation
                            : item.id === "core.link.delete" &&
                                deleteCommand?.command === "boundary.unbind"
                              ? deleteCommand
                              : commandForScene(
                                  menuScene,
                                  item.action.invocation,
                                  tab.store.doc,
                                ),
                      },
                    }
                  : item.id !== "core.node.mode" || item.children === undefined
                    ? item
                    : {
                        ...item,
                        children: item.children.map((child) => {
                          if (
                            child.children !== undefined ||
                            child.action.kind !== "command"
                          )
                            return child;
                          const params = child.action.invocation
                            .params as JsonObject;
                          return {
                            ...child,
                            checked: modeNodes.every(
                              (node) =>
                                (tab.store.doc.graphs[
                                  node.source?.graphId ?? currentGraphId(tab)
                                ]?.nodes[node.source?.nodeId ?? node.id]
                                  ?.mode ?? "active") === params.mode,
                            ),
                            action: {
                              kind: "command" as const,
                              invocation: commandForScene(menuScene, {
                                ...child.action.invocation,
                                params: {
                                  ...params,
                                  graphId: currentGraphId(tab),
                                  nodeIds: modeNodes.map((node) => node.id),
                                },
                              }),
                            },
                          };
                        }),
                      },
            ),
          }),
        ),
        ...((target.kind === "node"
          ? menuNodeIds
          : target.kind === "canvas"
            ? ctx.selection.nodes
            : []
        ).length === 0
          ? []
          : [
              {
                group: "14-replace",
                items: [
                  {
                    id: "core.node.replace",
                    label: message("palette.replace.menu"),
                    icon: "arrow-left-right",
                    disabled: tab.execution !== undefined,
                    action: {
                      kind: "host" as const,
                      action: "replaceSelection",
                      params: {
                        nodeIds:
                          target.kind === "node"
                            ? menuNodeIds
                            : ctx.selection.nodes,
                      },
                    },
                  },
                ],
              },
            ]),
        ...selectionLifecycleMenuGroups(target, {
          group: "15-subgraph-lifecycle",
          items: [
            ...(selectedSurface() !== undefined
              ? [
                  {
                    id: "core.subgraph.extract",
                    label: "Create subgraph",
                    icon: "subgraph",
                    ...(props.app.keybindings.combo("subgraph.extract")
                      ? {
                          shortcut:
                            props.app.keybindings.combo("subgraph.extract")!,
                        }
                      : {}),
                    action: {
                      kind: "host" as const,
                      action: "extractSubgraph" as const,
                    },
                    disabled: isReadOnlyTab(tab) || !canExtractSubgraph(),
                  },
                ]
              : []),
            ...(ctx.selection.nodes.length === 1 && targetSceneNode?.isSubgraph
              ? [
                  {
                    id: "core.repeat",
                    label: "Repeat",
                    icon: "repeat",
                    checked: targetSceneNode.node.region?.kind === "repeat",
                    action: {
                      kind: "command" as const,
                      invocation: repeatInvocation(targetSceneNode),
                    },
                    disabled: isReadOnlyTab(tab),
                  },
                ]
              : [
                  {
                    id: "core.repeatSelection",
                    label: "Repeat",
                    icon: "repeat",
                    action: {
                      kind: "host" as const,
                      action: "repeatSelection",
                    },
                    disabled: isReadOnlyTab(tab) || !canExtractSubgraph(),
                  },
                ]),
            ...(menuSubgraph === undefined
              ? []
              : [
                  {
                    id: "core.boundary.keepUnusedPins",
                    label: message("boundaryPanel.keepUnusedPins"),
                    checked: menuSubgraph.keepUnusedPins === true,
                    disabled: isReadOnlyTab(tab),
                    action: {
                      kind: "command" as const,
                      invocation: {
                        command: "boundary.setKeepUnusedPins",
                        params: {
                          graphId: menuSubgraph.id,
                          keep: !menuSubgraph.keepUnusedPins,
                        },
                      },
                    },
                  },
                ]),
            // Repeating subgraphs keep the action pressable so its refusal is shown.
            ...(canFlattenSubgraph()
              ? [
                  {
                    id: "core.subgraph.flatten",
                    label: "Flatten subgraph",
                    icon: "ungroup",
                    ...(props.app.keybindings.combo("subgraph.flatten")
                      ? {
                          shortcut:
                            props.app.keybindings.combo("subgraph.flatten")!,
                        }
                      : {}),
                    action: {
                      kind: "host" as const,
                      action: "flattenSubgraph",
                    },
                    disabled:
                      isReadOnlyTab(tab) || flattenRefusal !== undefined,
                  },
                ]
              : []),
            // Saving reads the document only, so a frozen run view may save too.
            ...(canFlattenSubgraph()
              ? [
                  {
                    id: "core.subgraph.saveBlueprint",
                    label: "Save as blueprint",
                    icon: "blueprint",
                    action: { kind: "host" as const, action: "saveBlueprint" },
                    disabled:
                      props.app.backendForTab(tab).protocol !== "dinkster",
                  },
                ]
              : []),
          ],
        }),
        ...additionalGroups.filter(
          (group) => group.group !== "40-repeat-choice",
        ),
      ];
      const ancestorGroup = ancestorPromotionMenuGroup(
        resolvedGroups,
        tab.store.doc,
        tab.graphStack.get(),
        viewInstancePath(tab),
        tab.execution !== undefined,
        target,
      );
      if (ancestorGroup !== undefined) resolvedGroups.push(ancestorGroup);
      const submenu =
        submenuId === undefined
          ? undefined
          : resolvedGroups
              .flatMap((group) => group.items)
              .find((item) => item.id === submenuId);
      const groups =
        submenuId === undefined
          ? resolvedGroups
          : submenu?.children !== undefined
            ? [{ group: `toolbox-${submenuId}`, items: submenu.children }]
            : [];
      if (menuFlat(groups).length === 0) {
        if (target.kind === "saveTarget") {
          openCanvasMenu(
            { kind: "node", nodeId: target.nodeId },
            worldX,
            worldY,
          );
          return;
        }
        setMenu(undefined);
        return;
      }
      if (refreshGroups !== undefined) {
        refreshGroups(groups);
        return;
      }
      const [menuGroups, setMenuGroups] = createSolidSignal(groups);
      const vp = renderer.getViewport();
      setMenu({
        x: worldX * vp.scale + vp.x,
        y: worldY * vp.scale + vp.y,
        worldX,
        worldY,
        get groups() {
          return menuGroups();
        },
        tab,
        graphId: currentGraphId(tab),
        editGraphId,
        editPath:
          menuSubgraph && targetSceneNode
            ? [
                ...(targetSceneNode.source?.instancePath ??
                  tab.instancePath.get()),
                targetSceneNode.source?.nodeId ?? targetSceneNode.id,
              ]
            : (menuScene.nodes.find(
                (node) => node.id === deletedLink?.source?.frameId,
              )?.frame?.instancePath ??
              targetSceneNode?.source?.instancePath ??
              tab.instancePath.get()),
        ...(targetSceneNode === undefined
          ? {}
          : { nodeSceneId: targetSceneNode.id }),
        ...(target.kind === "group" ? { groupSceneId: target.groupId } : {}),
        ...(target.kind === "net"
          ? {
              netStubSceneId: menuScene.netStubs.find(
                (stub) =>
                  stub.netId === target.netId &&
                  stub.nodeId === target.nodeId &&
                  stub.role === target.role &&
                  stub.portId === target.portId,
              )?.id,
            }
          : {}),
        ...(target.kind === "link" && target.netId !== undefined
          ? { netLinkSceneId: target.linkId }
          : {}),
        pathKey: (viewInstancePath(tab) ?? []).join("/"),
      });
      const opened = menu();
      const openedDocument = tab.store.doc;
      const openedSelection = selectionIntentVersion;
      refreshMenuScopes =
        menuNodeIds.length === 0
          ? undefined
          : () => {
              if (menu() !== opened || opened === undefined) return;
              const current = activeTab();
              if (
                current === undefined ||
                current.id !== tab.id ||
                currentGraphId(current) !== opened.graphId ||
                (viewInstancePath(current) ?? []).join("/") !==
                  opened.pathKey ||
                selectionIntentVersion !== openedSelection ||
                !props.app.isContinuingExecutionDocument(
                  tab.store,
                  openedDocument,
                  current,
                )
              ) {
                setMenu(undefined);
                return;
              }
              openCanvasMenu(
                target,
                worldX,
                worldY,
                additionalGroups,
                submenuId,
                setMenuGroups,
              );
            };
    };

    openEditorMenu = (target, event) => {
      const rect = canvasEl.getBoundingClientRect();
      const vp = renderer.getViewport();
      openCanvasMenu(
        target,
        (event.clientX - rect.left - vp.x) / vp.scale,
        (event.clientY - rect.top - vp.y) / vp.scale,
      );
    };

    let hoveredToolboxButtonId: string | undefined;
    let displayedSceneTypes:
      | ((
          sockets: readonly ReplacementSocket[],
        ) => Promise<readonly (TypeExpr | undefined)[] | undefined>)
      | undefined;
    function refreshToolboxScopeHighlight(): void {
      const hit = renderer
        .getToolboxLayout()
        ?.buttons.find((entry) => entry.button.id === hoveredToolboxButtonId);
      const tab = activeTab();
      const def = tab?.store.doc.graphs[tab.store.doc.root];
      const selected = def
        ? [...controller.getSelection()].filter((id) => def.nodes[id])
        : [];
      const scopes =
        hit && !hit.button.disabled && hit.button.reason === undefined && tab
          ? props.app.previewSelectionExecutionScopes(tab, selected)
          : undefined;
      const scope =
        hit?.button.id === "core.queueUpToHere"
          ? scopes?.upTo
          : hit?.button.id === "core.queueBetween"
            ? scopes?.between
            : hit?.button.id === "core.queueFromHere"
              ? scopes?.fromOnwards
              : undefined;
      renderer.setScopeHighlight(
        scope ? selectionScopeHighlight(scope) : undefined,
      );
    }
    // One demand per backend's lookup client: the nodes on screen ask, the
    // ones that leave the screen stop asking.
    const lookupDemands = new Map<LookupClient, LookupDemand>();
    const lookupDemandFor = (lookups: LookupClient): LookupDemand => {
      let demand = lookupDemands.get(lookups);
      if (demand === undefined) {
        demand = new LookupDemand(lookups);
        lookupDemands.set(lookups, demand);
      }
      return demand;
    };
    const lookupNodeKey = (tab: Tab, nodeId: string): string =>
      JSON.stringify([
        tab.id,
        currentGraphId(tab),
        viewInstancePath(tab) ?? [],
        nodeId,
      ]);
    /** The open row's lookup fields, read from the scene as it is rebuilt. */
    const rowLookupsOf = (
      tab: Tab,
      nodeId: string,
      inputId: string,
    ): RowLookups | undefined => {
      const itemOf = () => {
        const scene = renderer.getScene();
        const node =
          scene.nodes.find((candidate) => candidate.id === nodeId) ??
          scene.boundaryNodes
            .map(boundaryFieldNode)
            .find((candidate) => candidate?.id === nodeId);
        const item =
          node?.elaborated === undefined
            ? undefined
            : elabInputsOf(node.elaborated).find(
                (input) => input.spec.id === inputId,
              );
        return node === undefined ||
          item?.looked === undefined ||
          item.spec.widget === undefined
          ? undefined
          : { node, item, spec: item.spec.widget };
      };
      if (itemOf() === undefined) return undefined;
      return {
        current: () => {
          sceneVersion();
          const found = itemOf();
          if (found === undefined) return undefined;
          // A waiting field names the input it waits for by that row's label.
          const label = (port: string): string =>
            elabInputsOf(found.node.elaborated!).find(
              (input) => input.spec.id === port,
            )?.spec.displayName ?? port;
          const looked = Object.fromEntries(
            Object.entries(found.item.looked!).map(([field, state]) => [
              field,
              state.state === "waiting"
                ? { ...state, input: label(state.input) }
                : state,
            ]),
          );
          return { spec: found.spec, looked };
        },
        refresh: (field) => {
          const found = itemOf();
          const state = found?.item.looked![field];
          if (
            found === undefined ||
            state === undefined ||
            !("call" in state) ||
            state.call === undefined ||
            isReadOnlyTab(tab)
          )
            return;
          const site = lookupSitesOf([found.item]).find(
            (candidate) => candidate.call === state.call,
          );
          return lookupDemandFor(props.app.backendForTab(tab).lookups).refresh(
            found.node.node.type,
            lookupNodeKey(tab, nodeId),
            state.call,
            site === undefined
              ? undefined
              : (answer) => lookupAnswerFits(site, answer),
          );
        },
      };
    };
    const showLookups = (): void => {
      const tab = activeTab();
      const lookups =
        tab !== undefined && !isReadOnlyTab(tab)
          ? props.app.backendForTab(tab).lookups
          : undefined;
      for (const [client, demand] of lookupDemands) {
        if (client === lookups) continue;
        demand.dispose();
        lookupDemands.delete(client);
      }
      // Nodes drawn from a kept node table ask nothing until the backend answers.
      if (
        tab === undefined ||
        lookups === undefined ||
        props.app.registryForTab(tab) === undefined
      )
        return;
      const viewport = renderer.getViewport();
      const width = canvasEl.clientWidth;
      const height = canvasEl.clientHeight;
      if (width <= 0 || height <= 0 || viewport.scale <= 0) return;
      const left = -viewport.x / viewport.scale;
      const top = -viewport.y / viewport.scale;
      const right = left + width / viewport.scale;
      const bottom = top + height / viewport.scale;
      const open = untrack(editor);
      const openField =
        open?.inRow?.automatic === undefined ||
        open.tab.id !== tab.id ||
        open.target.kind !== "input"
          ? undefined
          : open.target;
      const scene = renderer.getScene();
      const lookupNodes = [
        ...scene.nodes,
        ...scene.boundaryNodes.flatMap(
          (panel) => boundaryFieldNode(panel) ?? [],
        ),
      ];
      lookupDemandFor(lookups).show(
        lookupNodes.flatMap((node) =>
          node.elaborated === undefined ||
          node.x > right ||
          node.y > bottom ||
          node.x + node.layout.width < left ||
          node.y + node.layout.height < top
            ? []
            : [
                {
                  nodeType: node.node.type,
                  node: lookupNodeKey(tab, node.id),
                  items: node.elaborated.items,
                  ...(node.elaborated.lookupDependencies !== undefined
                    ? { lookupDependencies: node.elaborated.lookupDependencies }
                    : {}),
                  ...(openField?.nodeId === node.id
                    ? { openField: openField.valueKey }
                    : {}),
                },
              ],
        ),
      );
    };
    // Opening or closing a field changes which fixed automatic field asks what emptying it would give.
    createEffect(on(editor, () => showLookups(), { defer: true }));
    // A choice row edited in its row lists the options its lookup gave.
    provideRowListLookups((editor) => {
      const lookups = editor.editor.ed.inRow?.lookups;
      return lookups === undefined ? undefined : rowListLookupOf(lookups);
    });
    onCleanup(() => {
      provideRowListLookups(undefined);
      for (const demand of lookupDemands.values()) demand.dispose();
      lookupDemands.clear();
    });

    const removeMember = (
      tab: Tab,
      graphId: string,
      nodeId: string,
      construct: string,
      member: string,
    ): void => {
      if (refuseFrozenEdit()) return;
      const reg =
        props.app.registryForTab(tab) ?? props.app.keptRegistryForTab(tab);
      const node = tab.store.doc.graphs[graphId]?.nodes[nodeId];
      const schema =
        node && reg && documentResolver(tab.store.doc, reg.resolve)(node.type);
      if (schema === undefined) return;
      const invocation = memberRemovalInvocation(
        tab.store.doc,
        schema,
        graphId,
        nodeId,
        construct,
        member,
      );
      if (invocation !== undefined) dispatchGesture(tab, invocation);
    };
    controller = editorPictureHeights = new InteractionController(
      canvasEl,
      renderer,
      {
        dispatch: (invocation, pin) => {
          const tab = activeTab();
          if (!tab) return { ok: false };
          return dispatchGesture(
            tab,
            selectConnectedKind(invocation),
            undefined,
            pin,
          );
        },
        onLinkDropRefused: (code, pin, types) => {
          if (refuseFrozenEdit()) return;
          const diagnostics = [diag("warning", "command", code, code)];
          logGestureRefusal(diagnostics);
          showWireRefusal(diagnostics, pin, types);
        },
        onLinkTypeRefused: (context) => {
          const tab = activeTab();
          const reg = tab && props.app.registryForTab(tab);
          if (!tab || tab.execution !== undefined || !reg) return;
          const graphId = currentGraphId(tab);
          const nodeId = tab.store.predictedNodeId(graphId);
          const document = tab.store.doc;
          const stack = tab.graphStack.get();
          const path = tab.instancePath.get();
          const current = renderer.getScene();
          const valid = (): boolean =>
            activeTab() === tab &&
            tab.execution === undefined &&
            tab.store.doc === document &&
            currentGraphId(tab) === graphId &&
            tab.graphStack.get() === stack &&
            tab.instancePath.get() === path &&
            props.app.registryForTab(tab) === reg;
          const choices =
            nodeId === undefined
              ? []
              : recordFieldInsertions({
                  schemas: reg.schemas.values(),
                  ...context,
                  graphId,
                  nodeId,
                  ...(current.typeAcceptance === undefined
                    ? {}
                    : { acceptance: current.typeAcceptance }),
                  position: {
                    x: Math.round(context.input.x - 240),
                    y: Math.round(context.input.nodeTop),
                  },
                });
          const rect = canvasEl.getBoundingClientRect();
          const viewport = renderer.getViewport();
          const input = {
            ...context.input,
            x: rect.left + viewport.x + context.input.x * viewport.scale,
            y: rect.top + viewport.y + context.input.y * viewport.scale,
            nodeTop:
              rect.top + viewport.y + context.input.nodeTop * viewport.scale,
            nodeBottom:
              rect.top + viewport.y + context.input.nodeBottom * viewport.scale,
          };
          let committing = false;
          showGestureRefusal(
            [
              diag(
                "warning",
                "command",
                "wire.typeRefused",
                wireTypeRefusalText(
                  context.fromType,
                  context.toType,
                  context.input,
                ),
              ),
            ],
            {
              input,
              ...(choices.length === 0
                ? {}
                : {
                    read: {
                      choices,
                      valid,
                      commit: async (
                        invocation: CommandInvocation,
                      ): Promise<void> => {
                        if (committing) return;
                        if (!valid()) {
                          dismissRefusal();
                          return;
                        }
                        committing = true;
                        try {
                          const outcome = await dispatchGesture(
                            tab,
                            invocation,
                          );
                          if (outcome.ok) dismissRefusal();
                        } finally {
                          committing = false;
                        }
                      },
                    },
                  }),
            },
          );
        },
        wheelNavigationMode: () =>
          props.app.settings.get<WheelNavigationMode>("canvas.scrollBehavior"),
        smoothWheelZoom: () =>
          props.app.settings.get<boolean>("canvas.smoothWheelZoom"),
        replacementInputTypes: (_scene, sockets) =>
          displayedSceneTypes?.(sockets) ?? Promise.resolve(undefined),
        retryLookup: (node, call) => {
          const tab = activeTab();
          if (tab === undefined || isReadOnlyTab(tab)) return;
          lookupDemandFor(props.app.backendForTab(tab).lookups).refresh(
            node.node.type,
            lookupNodeKey(tab, node.id),
            call,
            (answer) => typeof answer === "string",
          );
        },
        frozen,
        dispatchOccurrenceMutation: (intention, pin) => {
          const tab = activeTab();
          const reg = tab ? props.app.registryForTab(tab) : undefined;
          if (!tab || refuseFrozenEdit() || !reg) return { ok: false };
          return dispatchOccurrenceIntention({
            document: tab.store.doc,
            resolver: documentResolver(tab.store.doc, reg.resolve),
            intention,
            planner: occurrencePlanner(),
            scene: renderer.getScene(),
            prepare: tab.store.prepareDispatch?.bind(tab.store),
            dispatch: (invocation) =>
              dispatchGesture(tab, invocation, undefined, pin),
            report: (diagnostics) => {
              logGestureRefusal(diagnostics);
              if (pin === undefined) showGestureRefusal(diagnostics);
              else showWireRefusal(diagnostics, pin);
            },
          });
        },
        onOccurrenceMutationRefused: (code, message) => {
          const tab = activeTab();
          if (tab && !refuseFrozenEdit())
            reportGestureRefusal([diag("warning", "command", code, message)]);
        },
        resolveWidgetDefault: effectiveWidgetDefault,
        nodeView: (node) => {
          const tab = activeTab();
          return tab?.store.doc.view.graphs[
            node.source?.graphId ?? scene.graphId
          ]?.nodes[node.source?.nodeId ?? node.id];
        },
        sectionCollapsed: (hit) => {
          const tab = activeTab();
          if (tab === undefined) return undefined;
          const graph =
            tab.store.doc.view.graphs[
              hit.node.source?.graphId ?? scene.graphId
            ];
          const view =
            hit.bnode !== undefined
              ? graph?.inputsPanel
              : graph?.nodes[hit.node.source?.nodeId ?? hit.node.id];
          return (
            view?.sections?.[hit.row.sectionId]?.collapsed ??
            hit.row.collapsedByDefault === true
          );
        },
        lastEditedNumberField: (node, rows) => {
          const tab = activeTab();
          if (tab === undefined) return undefined;
          const order = (row: (typeof rows)[number]) =>
            props.app.numberEditOrder(
              tab,
              row.familyOwner?.graphId ?? node.source?.graphId ?? scene.graphId,
              row.familyOwner?.nodeId ?? node.source?.nodeId ?? node.id,
              row.familyOwner?.valueKey ?? row.valueKey,
            );
          return rows.reduce((last, row) =>
            order(row) > order(last) ? row : last,
          ).valueKey;
        },
        lastTypedNumberValue: (node, row) => {
          const tab = activeTab();
          return tab === undefined
            ? undefined
            : props.app.lastTypedNumberValue(
                tab,
                row.familyOwner?.graphId ??
                  node.source?.graphId ??
                  scene.graphId,
                row.familyOwner?.nodeId ?? node.source?.nodeId ?? node.id,
                row.familyOwner?.valueKey ?? row.valueKey,
              );
        },
        storedWidgetValue: (node, row) => {
          const tab = activeTab();
          if (tab === undefined || isReadOnlyTab(tab)) return undefined;
          const owner = row.familyOwner;
          const stored =
            tab.store.doc.graphs[
              owner?.graphId ?? node.source?.graphId ?? scene.graphId
            ]?.nodes[owner?.nodeId ?? node.source?.nodeId ?? node.id];
          return stored === undefined
            ? undefined
            : {
                value: props.app.pendingStoredValue(
                  tab,
                  owner?.graphId ?? node.source?.graphId ?? scene.graphId,
                  owner?.nodeId ?? node.source?.nodeId ?? node.id,
                  owner?.valueKey ?? row.valueKey,
                ),
              };
        },
        numberChainClosed: (node, row) => {
          const tab = activeTab();
          if (tab === undefined || isReadOnlyTab(tab)) return undefined;
          const owner = row.familyOwner;
          const stored = tab.store.doc.graphs[owner?.graphId ?? node.source?.graphId ?? scene.graphId]
            ?.nodes[owner?.nodeId ?? node.source?.nodeId ?? node.id];
          return stored === undefined ? undefined : stored.numberChains?.[owner?.valueKey ?? row.valueKey] !== undefined;
        },
        onSelectionChange: (nodes, links, reroutes, groups) => {
          if (!pruningSelection) {
            selectionIntentVersion++;
            props.app.boundaryFocus.set(undefined);
          }
          setSelectedNodeIds(new Set(nodes));
          setSelectionSize(nodes.size);
          setLinkSelectionSize(links.size);
          setRerouteSelectionSize(reroutes.size);
          setGroupSelectionSize(groups.size);
          setSelVersion((v) => v + 1);
          instanceSelection = {
            nodes: [...nodes],
            links: [...links],
            groups: [...groups],
          };
          if (hostFocused()) {
            props.app.canvasSelection.set(instanceSelection);
            props.app.selectionTick.update((v) => v + 1);
          }
          lastSelection = nodes;
          lastRerouteSelection = reroutes;
          publishPresence();
        },
        onNodeHover: (nodeId) => {
          hoverNode = nodeId;
          publishPresence();
        },
        onDragOffsets: (offsets) => {
          dragOffsets = offsets;
          publishPresence();
        },
        onLinkDragPresence: (origin) => {
          linkOrigin = origin;
          publishPresence();
        },
        onWidgetActivate: (hit, screenX, screenY) =>
          openWidgetEditor(hit, undefined, { x: screenX, y: screenY }),
        onButtonActivate: (hit) => {
          const tab = activeTab();
          if (!tab || refuseFrozenEdit()) return;
          const place = buttonPlaceOf(
            tab,
            hit.node.id,
            hit.row.buttonId,
            false,
            hit.row.label,
          );
          // A working button is not pressed again; its right end is Cancel.
          if (buttonPresses.isBusy(place)) {
            if (hit.localX >= hit.width - BUTTON_CANCEL_ZONE)
              buttonPresses.cancel(place);
            return;
          }
          const availability = buttonAvailabilityOf(place);
          if (!availability.enabled) {
            setButtonHover({
              place,
              box: { tone: "info", message: availability.reason },
            });
            return;
          }
          setButtonHover(undefined);
          void buttonPresses.press(place);
        },
        onMemberRemove: (hit) => {
          const tab = activeTab();
          if (tab)
            removeMember(
              tab,
              currentGraphId(tab),
              hit.node.id,
              hit.remove.construct,
              hit.remove.member,
            );
        },
        onWiredWidgetActivate: (hit) => {
          const color = usedWiredColor(
            hit.row,
            arrivingCompanions[hit.node.id]?.[hit.row.valueKey]?.value,
          );
          if (color !== undefined)
            showRowNote(
              { nodeId: hit.node.id, valueKey: hit.row.valueKey },
              <CanvasColorArriving
                arriving={color.arriving}
                used={color.used}
              />,
            );
          else if (
            renderer.fieldCompanion(hit.node.id, hit.row.valueKey)?.state ===
            "nothing"
          ) {
            const values = hit.node.node.values;
            const stored = Object.hasOwn(values, hit.row.valueKey)
              ? values[hit.row.valueKey]
              : effectiveWidgetDefault(hit.row.spec);
            showRowNote(
              { nodeId: hit.node.id, valueKey: hit.row.valueKey },
              <CanvasRowAbsence
                state="nothing"
                stored={formatReadOnlyWidgetValue(stored, hit.row.spec)}
              />,
            );
          } else
            focusEditorRow({ nodeId: hit.node.id, valueKey: hit.row.valueKey });
        },
        onWidgetRowAffordanceActivate: (hit) => {
          const tab = activeTab();
          if (!tab || refuseFrozenEdit()) return;
          const item = widgetExposureItem(tab, hit.node, hit.row);
          if (item?.action.kind === "command")
            props.app.dispatchTo(tab, item.action.invocation);
        },
        onPreviewSurfaceAffordanceActivate: (node) => {
          const tab = activeTab();
          if (!tab || refuseFrozenEdit()) return;
          const item = previewExposureItem(tab, node);
          if (item?.action.kind === "command")
            props.app.dispatchTo(tab, item.action.invocation);
        },
        onSubgraphMarkActivate: (item) => {
          const tab = activeTab();
          if (!tab) return;
          props.tooltips?.hide();
          props.app.boundaryFocus.set({
            tabId: tab.id,
            graphId: currentGraphId(tab),
            item,
          });
          const zone = panelDockZone(
            props.app.panels,
            props.app.dock,
            "boundary",
          );
          if (zone !== undefined)
            setPanelOpen(
              props.app.panels,
              props.app.dock,
              "boundary",
              zone,
              true,
            );
        },
        onControllerActivate: (hit, screenX, screenY) => {
          const tab = activeTab();
          if (
            !tab ||
            refuseFrozenEdit() ||
            hit.row.controllerMode === undefined ||
            hit.row.readOnly ||
            hit.row.disabled
          )
            return;
          if (rowIsDriven(hit.node.id, hit.row)) return;
          const rect = canvasEl.getBoundingClientRect();
          props.tooltips?.hide();
          setControllerMenu({
            lifetime: {},
            refusal: undefined,
            x: screenX - rect.left,
            y: screenY - rect.top + 8,
            tab,
            graphId: hit.row.familyOwner?.graphId ?? currentGraphId(tab),
            nodeId: hit.row.familyOwner?.nodeId ?? hit.node.id,
            inputId: hit.row.familyOwner?.valueKey ?? hit.row.valueKey,
            mode: hit.row.controllerMode,
            trigger: hit.row.spec.controller ?? "after_generate",
            choice: isComboWidgetInput({ widget: hit.row.spec }),
          });
        },
        onBadgeClick: (node, badge, rect, worldX) => {
          const tab = activeTab();
          if (!tab || badge.id === "core.result") return;
          if (badge.id === "core.region.iteration") {
            const iteration = badge.iteration;
            const execution = props.app.executionForTab(tab);
            if (
              iteration === undefined ||
              execution === undefined ||
              worldX === undefined
            )
              return;
            const edge =
              canvasPaintTokens.badge.tab.padding +
              canvasPaintTokens.badge.tab.iconSize +
              canvasPaintTokens.badge.tab.iconGap;
            const delta =
              worldX < rect.x + edge
                ? -1
                : worldX > rect.x + rect.width - edge
                  ? 1
                  : 0;
            const index = iteration.index + delta;
            if (delta !== 0 && index >= 0 && index < iteration.count)
              props.app.selectRegionIteration(
                execution,
                iteration.runtimeId,
                index,
              );
            return;
          }
          if (badge.id === "core.repeat") {
            if (!isReadOnlyTab(tab))
              void dispatchGesture(tab, repeatInvocation(node));
            return;
          }
          if (badge.id === "core.closeSubgraphFrame") {
            tab.store.dispatch({
              command: "view.setSubgraphFrame",
              params: {
                graphId: node.source?.graphId ?? currentGraphId(tab),
                nodeId: node.source?.nodeId ?? node.id,
                open: false,
              },
            });
            return;
          }
          closePalette();
          setEditor(undefined);
          setMenu(undefined);
          const runLevel =
            badge.id === "core.error" || badge.id === "core.error.lastRun"
              ? "error"
              : badge.id === "core.log.warning"
                ? "warning"
                : badge.id === "core.log.info"
                  ? "info"
                  : badge.id === "core.execution.blocked"
                    ? "blocked"
                    : undefined;
          if (badge.id.startsWith("core.problem.") || runLevel !== undefined) {
            // Either problem tab opens the node's one box; a second click on
            // it, which the press outside the box already closed, leaves it closed.
            const closedByThisPress =
              problemBoxPointerClose?.nodeId === node.id &&
              problemBoxPointerClose.runLevel === runLevel &&
              performance.now() - problemBoxPointerClose.at < 1000;
            problemBoxPointerClose = undefined;
            if (
              (problemBox()?.nodeId === node.id &&
                problemBox()?.runLevel === runLevel) ||
              closedByThisPress
            )
              closeProblemBox();
            else if (!openProblemBox(node.id, undefined, runLevel))
              closeProblemBox();
            return;
          }
          closeProblemBox();
          const vp = renderer.getViewport();
          setBadgePopover({
            lifetime: {},
            owner: JSON.stringify([
              tab.id,
              tab.store.doc.lineage,
              currentGraphId(tab),
              viewInstancePath(tab),
            ]),
            x: rect.x * vp.scale + vp.x,
            y: (rect.y + rect.height) * vp.scale + vp.y + 6,
            nodeId: node.id,
            badge,
          });
        },
        onOpenSubgraph: (node) => {
          const tab = activeTab();
          setBadgePopover(undefined);
          if (tab) enterSubgraph(tab, node);
        },
        onToolboxAction: (hit) => {
          const tab = activeTab();
          if (!tab || frozen() || hit.button.disabled === true) return;
          const b = hit.button;
          if (
            b.reason !== undefined &&
            (b.id === "core.queueUpToHere" ||
              b.id === "core.queueBetween" ||
              b.id === "core.queueFromHere")
          ) {
            props.app.showTransientStatus(
              b.reason,
              { tone: "info" },
              "canvas-run-refusal",
            );
            return;
          }
          if (b.id === "core.delete") return deleteSelection();
          if (b.id === "core.extractSubgraph")
            return void beginExtractSubgraph();
          if (b.id === "core.repeatSelection")
            return void beginExtractSubgraph(true);
          if (b.id === "core.flattenSubgraph")
            return void flattenSelectedSubgraph();
          const selected = renderer
            .getScene()
            .nodes.filter((node) => controller.getSelection().has(node.id));
          const graphId = selected[0]?.source?.graphId ?? currentGraphId(tab);
          const def = tab.store.doc.graphs[graphId];
          const nodeIds = selected
            .filter(
              (node) =>
                (node.source?.graphId ?? currentGraphId(tab)) === graphId,
            )
            .map((node) => node.source?.nodeId ?? node.id)
            .filter((id) => def?.nodes[id]);
          if (nodeIds.length === 0) return;
          const menuRequest = toolboxMenuRequest(
            hit,
            selected.map((node) => node.id),
          );
          if (menuRequest) {
            openCanvasMenu(
              menuRequest.target,
              menuRequest.worldX,
              menuRequest.worldY,
              [],
              menuRequest.submenuId,
            );
            return;
          }
          if (b.id === "core.openSubgraph") {
            enterSubgraph(tab, selected[0]!);
            return;
          }
          if (b.id === "core.toggleSubgraphFrame") {
            const nodeId = nodeIds[0]!;
            void props.app.dispatchTo(tab, {
              command: "view.setSubgraphFrame",
              params: {
                graphId,
                nodeId,
                open:
                  tab.store.doc.view.graphs[graphId]?.nodes[nodeId]?.frame
                    ?.open !== true,
              },
            });
            return;
          }
          if (b.id === "core.queueUpToHere") {
            void props.app.queueSelection(tab, nodeIds);
            return;
          }
          if (b.id === "core.queueBetween") {
            void props.app.queueSelectionBetween(tab, nodeIds);
            return;
          }
          if (b.id === "core.queueFromHere") {
            void props.app.queueSelectionOnwards(tab, nodeIds);
            return;
          }
        },
        onToolboxHover: (hit) => {
          hoveredToolboxButtonId = hit?.button.id;
          refreshToolboxScopeHighlight();
        },
        onHoverTarget: (target) => {
          if (linkDoubleClickMenu() !== undefined) return;
          const openBox = problemBox();
          if (openBox !== undefined) {
            // While the box is open, pointing at a row highlights its line.
            const row =
              target?.kind === "widget" && target.hit.node.id === openBox.nodeId
                ? target.hit.row.valueKey
                : target?.kind === "pin" &&
                    target.hit.node.id === openBox.nodeId
                  ? target.hit.pin.direction === "in"
                    ? target.hit.pin.portId
                    : outputRowKey(target.hit.pin.portId)
                  : undefined;
            const line =
              row === undefined
                ? undefined
                : openBox.lines.find((candidate) => candidate.row === row);
            if (line?.key !== openBox.highlighted)
              setProblemBox({ ...openBox, highlighted: line?.key });
            problemBoxHost?.highlightRow(
              line?.row === undefined
                ? undefined
                : { nodeId: openBox.nodeId, row: line.row },
            );
          }
          const hoverTab = activeTab();
          const hoveredButton =
            target?.kind === "button" && hoverTab !== undefined
              ? buttonPlaceOf(
                  hoverTab,
                  target.hit.node.id,
                  target.hit.row.buttonId,
                )
              : undefined;
          const hoveredOff =
            hoveredButton === undefined || buttonPresses.isBusy(hoveredButton)
              ? undefined
              : buttonAvailabilityOf(hoveredButton);
          if (
            hoveredButton !== undefined &&
            hoveredOff !== undefined &&
            !hoveredOff.enabled
          ) {
            // A turned-off button says why in the same box its results use.
            props.tooltips?.hideMatching(
              (candidate) =>
                (candidate as { kind?: string } | null | undefined)?.kind !==
                "dom",
              tooltipOwner,
            );
            setButtonHover({
              place: hoveredButton,
              box: { tone: "info", message: hoveredOff.reason },
            });
            return;
          }
          setButtonHover(undefined);
          if (!target) {
            props.tooltips?.hideMatching(
              (candidate) =>
                (candidate as { kind?: string } | null | undefined)?.kind !==
                "dom",
              tooltipOwner,
            );
            return;
          }
          if (target.kind !== "badge") {
            let tooltipTarget: unknown = target;
            if (target.kind === "header")
              tooltipTarget = {
                ...target,
                titleCut: renderer.isNodeTitleCut(target.hit.node),
              };
            if (target.kind === "preview-caption") {
              const preview = renderer.getNodePreviews()[target.hit.node.id];
              tooltipTarget = {
                ...target,
                message:
                  preview === undefined
                    ? undefined
                    : preview.statusCaption === undefined
                      ? previewCaptionParts(preview).join(" ") ||
                        preview.statusMessage
                      : preview.statusMessage,
              };
            }
            if (target.kind === "link") {
              const link = target.hit.link;
              const source =
                link.to.kind === "port"
                  ? companionInputs.get(link.to.node)?.get(link.to.port)
                  : undefined;
              const meta =
                source?.kind === "producer"
                  ? regionMetadataFor(
                      source.node,
                      source.output,
                      source.instancePath,
                    )
                  : link.from.kind === "port" && link.source === undefined
                    ? regionMetadataFor(link.from.node, link.from.port)
                    : undefined;
              tooltipTarget = { ...target, regionMetadata: meta };
            }
            if (target.kind === "widget" || target.kind === "controller") {
              const companion =
                target.kind === "widget"
                  ? renderer.fieldCompanion(
                      target.hit.node.id,
                      target.hit.row.valueKey,
                    )
                  : companionDisplays[target.hit.node.id]?.[
                      target.hit.row.valueKey
                    ];
              const linked =
                companionInputs
                  .get(target.hit.node.id)
                  ?.has(target.hit.row.inputId) ||
                scene.links.some(
                  (link) =>
                    link.drivesValue !== false &&
                    link.to.kind === "port" &&
                    link.to.node === target.hit.node.id &&
                    link.to.port === target.hit.row.inputId &&
                    (target.hit.row.selector === undefined ||
                      link.boundary !== true),
                );
              const summary =
                editorSummaries()[target.hit.node.id]?.[
                  target.hit.row.valueKey
                ];
              const facts = mountFacts()["SAVE_TARGET"] as
                | {
                    readonly projectMount?: string;
                    readonly names?: Readonly<Record<string, string>>;
                  }
                | undefined;
              const value =
                summary?.value ??
                target.hit.row.derivedValue ??
                target.hit.node.node.values[target.hit.row.valueKey] ??
                effectiveWidgetDefault(target.hit.row.spec) ??
                null;
              const destination =
                target.kind === "widget" &&
                target.hit.row.viewId === "core.saveTarget"
                  ? (summary?.text ??
                    saveTargetDraft({
                      stored: value,
                      mount: isSaveTarget(value) ? value.mount : null,
                      prefix:
                        isSaveTarget(value) || isProjectDefaultTarget(value)
                          ? value.prefix
                          : "",
                      ready: undefined,
                      projectMount:
                        facts?.projectMount === undefined
                          ? message(
                              facts === undefined
                                ? "mountWidget.loading"
                                : "saveTargetWidget.noOutputMount",
                            )
                          : (facts.names?.[facts.projectMount] ??
                            message("mountWidget.notAvailable")),
                      names: isSaveTarget(value)
                        ? {
                            [value.mount]:
                              facts?.names?.[value.mount] ??
                              message("mountWidget.notAvailable"),
                          }
                        : {},
                    }).rowText)
                  : undefined;
              tooltipTarget = {
                ...target,
                ...(target.kind === "widget" && companion ? { companion } : {}),
                ...(destination === undefined ? {} : { destination }),
                connected: companion !== undefined || linked,
                ...(target.kind === "widget" &&
                numberIsKept(target.hit.node.id, target.hit.row.valueKey)
                  ? { keptNumberNote: message("problemFix.keptUntilChanged") }
                  : {}),
              };
            }
            const tooltipTab = activeTab();
            const tooltipRegistry = registry();
            const tooltipResolve =
              tooltipTab && tooltipRegistry
                ? documentResolver(
                    tooltipTab.store.doc,
                    tooltipRegistry.resolve,
                  )
                : undefined;
            const immediateHeader = nodeHeaderTooltipImmediate(
              target,
              tooltipResolve ? { resolveSchema: tooltipResolve } : {},
            );
            props.tooltips?.show(
              tooltipTarget,
              { x: target.x + 12, y: target.y + 14, above: target.y - 14 },
              undefined,
              immediateHeader,
              tooltipOwner,
            );
            return;
          }
          const nodeId = target.hit.node.id;
          const badgeId = target.hit.badge.id;
          let tooltip:
            | { title?: string; summary: string; detail: readonly string[] }
            | undefined;
          if (badgeId === "core.error" || badgeId === "core.error.lastRun") {
            const errors = nodeErrors(nodeId);
            tooltip = {
              summary:
                badgeId === "core.error.lastRun"
                  ? message("problems.lastRun.changedSince")
                  : message("canvas.hover.badge.executionErrors", {
                      count: errors.length,
                      amount: String(errors.length),
                    }),
              detail: errors.map(
                (d) =>
                  `${d.runtime ? `${d.runtime.exceptionType}: ` : `${d.code}: `}${d.message}`,
              ),
            };
          } else if (badgeId === "core.subgraph") {
            const info = subgraphInfoFor(nodeId);
            if (info)
              tooltip = {
                title: message("canvas.hover.badge.subgraph", {
                  name: info.name,
                }),
                summary: message("canvas.hover.badge.open"),
                detail: [
                  message("canvas.hover.badge.nodes", {
                    count: info.nodeCount,
                    amount: String(info.nodeCount),
                  }),
                ],
              };
          } else if (badgeId === "core.result") {
            const runs = target.hit.badge.count;
            tooltip = {
              summary: target.hit.badge.glyph,
              detail:
                runs === undefined
                  ? []
                  : [
                      message("canvas.results.runs", {
                        count: runs,
                        amount: String(runs),
                      }),
                    ],
            };
          } else if (badgeId === "core.conversionReview") {
            const info = deprecationInfoFor(nodeId);
            if (info?.targetName)
              tooltip = {
                title: info.name,
                summary: message("conversion.target", {
                  name: info.targetName,
                }),
                detail: [],
              };
          } else if (badgeId === "core.deprecated") {
            const info = deprecationInfoFor(nodeId);
            if (info)
              tooltip = {
                summary:
                  info.deprecation?.message ??
                  message("canvas.hover.badge.deprecated", { type: info.type }),
                detail: [
                  ...(info.deprecation?.since
                    ? [
                        message("canvas.hover.badge.since", {
                          version: info.deprecation.since,
                        }),
                      ]
                    : []),
                  ...(info.pointer
                    ? [
                        message("canvas.hover.badge.successor", {
                          type: info.pointer.terminal,
                        }),
                      ]
                    : []),
                ],
              };
          } else if (badgeId.startsWith("core.problem.")) {
            const kind = badgeId.slice(
              "core.problem.".length,
            ) as NodeProblemKind;
            const details = problemMessages(nodeId, kind);
            tooltip = {
              summary:
                kind === "error"
                  ? message("canvas.hover.badge.errors", {
                      count: details.length,
                      amount: String(details.length),
                    })
                  : message("canvas.hover.badge.warnings", {
                      count: details.length,
                      amount: String(details.length),
                    }),
              detail: details,
            };
          }
          props.tooltips?.show(
            { ...target, ...(tooltip ? { tooltip } : {}) },
            { x: target.x + 12, y: target.y + 14, above: target.y - 14 },
            undefined,
            false,
            tooltipOwner,
          );
        },
        onBoundaryRowSelect: (_side, itemId) => {
          const tab = activeTab();
          if (tab)
            props.app.boundaryFocus.set({
              tabId: tab.id,
              graphId: currentGraphId(tab),
              item: itemId,
            });
        },
        onBoundaryRenameRequest: (side, itemId, screenX, screenY) => {
          const tab = activeTab();
          if (!tab || refuseFrozenEdit()) return;
          const item = boundaryItems(
            tab.store.doc.graphs[currentGraphId(tab)]?.boundary,
            side,
          ).find((i) => i.id === itemId);
          if (!item) return;
          closePalette();
          setEditor(undefined);
          setMenu(undefined);
          const rect = canvasEl.getBoundingClientRect();
          setBoundaryPrompt({
            x: screenX - rect.left,
            y: screenY - rect.top,
            side,
            itemId,
            initial: item.displayName ?? "",
          });
        },
        onOpenPalette: (worldX, worldY) => {
          if (refuseFrozenEdit()) return; // read-only view: no node adds
          openPaletteAt(worldX, worldY);
        },
        onLinkClick: (link, x, y) => {
          props.tooltips?.show(
            { kind: "link", hit: { link } },
            { x, y, above: y },
            false,
            true,
            tooltipOwner,
          );
        },
        onLinkDoubleClick: (context, screenX, screenY) => {
          if (refuseFrozenEdit()) return;
          const tab = activeTab();
          const link = renderer
            .getScene()
            .links.find((link) => link.id === context.linkId);
          if (!tab || !link) return;
          const graphId = currentGraphId(tab);
          const pathKey = JSON.stringify(viewInstancePath(tab));
          const targetGraphId = link.source?.graphId ?? graphId;
          const targetId = link.source?.id ?? link.id;
          const target =
            sceneBuildContext?.sourceDocument.graphs[targetGraphId]?.links[
              targetId
            ];
          const valid = (): boolean => {
            const currentTab = activeTab();
            if (
              currentTab?.id !== tab.id ||
              currentGraphId(currentTab) !== graphId ||
              JSON.stringify(viewInstancePath(currentTab)) !== pathKey
            )
              return false;
            if (target !== undefined) {
              const current =
                currentTab.store.doc.graphs[targetGraphId]?.links[targetId];
              return (
                current !== undefined &&
                sameEndpoint(current.from, target.from) &&
                sameEndpoint(current.to, target.to)
              );
            }
            const current = renderer
              .getScene()
              .links.find((item) => item.id === link.id);
            return (
              current !== undefined &&
              jsonSameValue(
                current.from as unknown as Json,
                link.from as unknown as Json,
              ) &&
              jsonSameValue(
                current.to as unknown as Json,
                link.to as unknown as Json,
              )
            );
          };
          if (!valid()) return;
          hideCanvasTooltips();
          closePalette();
          setMenu(undefined);
          linkMenuOpenedAt = performance.now();
          setLinkDoubleClickMenu({ x: screenX, y: screenY, context, valid });
        },
        onLinkDropOnEmpty: (context, worldX, worldY) => {
          if (refuseFrozenEdit()) return; // read-only view: no node adds
          openPaletteAt(worldX, worldY, context);
          // Keep the dropped noodle visible while the palette is browsed:
          // fixed anchor to drop point, oriented by what the drag was seeking.
          controller.setPaletteGhost(
            linkDropPaletteGhost(context, worldX, worldY),
          );
        },
        onContextMenu: (hit, worldX, worldY) => {
          const tab = activeTab();
          if (!tab) return;
          const additionalGroups: ResolvedMenuGroup[] = [];
          const wall =
            hit.kind === "boundary-pin" && !hit.regionIndex && !hit.regionUntil
              ? {
                  graphId: currentGraphId(tab),
                  side: hit.bnode.side,
                  item: hit.item,
                }
              : hit.kind === "pin" &&
                  subgraphDefIdOf(hit.node.node.type) !== undefined
                ? {
                    graphId: subgraphDefIdOf(hit.node.node.type)!,
                    side:
                      hit.pin.direction === "in"
                        ? ("inputs" as const)
                        : ("outputs" as const),
                    item: hit.portId,
                  }
                : undefined;
          if (
            wall &&
            boundaryItems(
              tab.store.doc.graphs[wall.graphId]?.boundary,
              wall.side,
            ).some((item) => item.id === wall.item)
          ) {
            additionalGroups.push({
              group: "45-boundary-remove",
              items: [
                {
                  id: "core.boundary.remove",
                  label: "Remove",
                  icon: "trash-2",
                  disabled: isReadOnlyTab(tab),
                  action: {
                    kind: "host",
                    action: "removeBoundaryItem",
                    params: { graphId: wall.graphId, item: wall.item },
                  },
                },
              ],
            });
          }
          const boundaryGraphId =
            hit.kind === "boundary-pin" ||
            hit.kind === "boundary-header" ||
            hit.kind === "boundary-body"
              ? currentGraphId(tab)
              : (wall?.graphId ??
                ("node" in hit && hit.node.frame !== undefined
                  ? subgraphDefIdOf(hit.node.node.type)
                  : undefined));
          const def =
            boundaryGraphId === undefined
              ? undefined
              : tab.store.doc.graphs[boundaryGraphId];
          if (def?.keepUnusedPins && def.id !== tab.store.doc.root) {
            additionalGroups.push({
              group: "46-boundary-cleanup",
              items: [
                {
                  id: "core.boundary.removeDisconnected",
                  label: message("boundaryPanel.removeDisconnected.menu"),
                  icon: "trash-2",
                  keepWhenDisabled: true,
                  disabled:
                    isReadOnlyTab(tab) ||
                    !(["inputs", "outputs"] as const).some((side) =>
                      boundaryItems(def.boundary, side).some((item) =>
                        isDisconnectedBoundaryItem(def, item),
                      ),
                    ),
                  action: {
                    kind: "host",
                    action: "removeDisconnectedBoundaryItems",
                    params: { graphId: def.id },
                  },
                },
              ],
            });
          }
          if (
            hit.kind === "boundary-pin" &&
            (hit.regionIndex || hit.regionUntil)
          ) {
            const reg = props.app.registryForTab(tab);
            if (reg !== undefined) {
              const group = regionControlMenuGroup({
                document: tab.store.doc,
                scene: renderer.getScene(),
                hit,
                resolve: documentResolver(tab.store.doc, reg.resolve),
                planner: occurrencePlanner(),
                disabled: isReadOnlyTab(tab),
              });
              if (group !== undefined) additionalGroups.push(group);
            }
          }
          const repeatPin =
            hit.kind === "pin"
              ? hit.pin
              : hit.kind === "boundary-pin"
                ? hit.bnode.layout.pins.find((pin) => pin.portId === hit.item)
                : hit.kind === "widget" && hit.row.repeatPin !== undefined
                  ? hit.node.layout.pins.find(
                      (pin) =>
                        pin.direction ===
                          (hit.bnode?.side === "inputs"
                            ? "out"
                            : hit.bnode?.side === "outputs"
                              ? "in"
                              : hit.row.repeatPin!.side) &&
                        (hit.bnode?.side === "inputs"
                          ? pin.address.port
                          : pin.portId) === hit.row.repeatPin!.port,
                    )
                  : undefined;
          const scene = renderer.getScene();
          const boundary = "bnode" in hit ? hit.bnode : undefined;
          const carryTarget =
            boundary !== undefined &&
            repeatPin !== undefined &&
            scene.occurrence !== undefined &&
            !repeatPin.regionIndex &&
            !repeatPin.regionUntil
              ? {
                  graphId: tab.graphStack.get().at(-2)!,
                  nodeId: scene.occurrence.owner.node,
                  instancePath: scene.occurrence.owner.instancePath,
                  side:
                    boundary.side === "inputs"
                      ? ("in" as const)
                      : ("out" as const),
                  port:
                    boundary.side === "inputs"
                      ? repeatPin.address.port
                      : repeatPin.portId,
                }
              : repeatPin !== undefined && "node" in hit
                ? {
                    graphId: hit.node.source?.graphId ?? currentGraphId(tab),
                    nodeId: hit.node.source?.nodeId ?? hit.node.id,
                    instancePath:
                      hit.node.source?.instancePath ?? tab.instancePath.get(),
                    side: repeatPin.direction,
                    port: repeatPin.portId,
                  }
                : undefined;
          const carryRegistry = props.app.registryForTab(tab);
          if (carryTarget !== undefined && carryRegistry !== undefined) {
            const group = carriedPairMenuGroup({
              ...carryTarget,
              document: tab.store.doc,
              scene,
              resolve: documentResolver(tab.store.doc, carryRegistry.resolve),
              disabled: isReadOnlyTab(tab),
            });
            if (group !== undefined) additionalGroups.push(group);
          }
          if (
            repeatPin?.repeatChoice !== undefined &&
            carryTarget !== undefined &&
            repeatPin.repeatChoice.choices.length > 1
          ) {
            additionalGroups.push({
              group: "40-repeat-choice",
              items: repeatPin.repeatChoice.choices.map((choice) => ({
                id: `core.repeat.${choice.value}`,
                label: choice.label,
                checked: choice.value === repeatPin.repeatChoice!.value,
                action: {
                  kind: "command" as const,
                  invocation: {
                    command:
                      carryTarget.side === "in"
                        ? "region.setPortRole"
                        : "region.setOutputRole",
                    params: {
                      graphId: carryTarget.graphId,
                      nodeId: carryTarget.nodeId,
                      ...(carryTarget.side === "in"
                        ? { side: "input", portId: carryTarget.port }
                        : { outputId: carryTarget.port }),
                      role: choice.value,
                    },
                  },
                },
              })),
            });
          }
          if (
            hit.kind === "pin" &&
            hit.direction === "in" &&
            hit.pin.dynamicSlot !== undefined
          ) {
            const slot = hit.pin.dynamicSlot;
            const selectKind = (variant: string): CommandInvocation => ({
              command: "dynamic.specializeSlot",
              params: {
                graphId:
                  slot.owner?.graphId ??
                  hit.node.source?.graphId ??
                  currentGraphId(tab),
                nodeId:
                  slot.owner?.nodeId ?? hit.node.source?.nodeId ?? hit.node.id,
                construct: slot.construct,
                variant,
              },
            });
            additionalGroups.push({
              group: "45-dynamic-slot",
              items: [
                ...slot.variants.map((variant) => ({
                  id: `core.slot.specialize.${variant.key}`,
                  label: `Set up for ${variant.key.toLowerCase()}`,
                  socketType: variant.type,
                  checked: slot.selected === variant.key,
                  action: {
                    kind: "command" as const,
                    invocation: selectKind(variant.key),
                  },
                })),
              ],
            });
          }
          // A member of a group that can be reordered moves one place up or
          // down, through the same command as dragging its grip.
          const memberNode =
            "node" in hit && !("bnode" in hit && hit.bnode !== undefined)
              ? hit.node
              : undefined;
          const member =
            memberNode === undefined
              ? undefined
              : memberAt(memberNode.layout, worldY - memberNode.y);
          const removal =
            memberNode === undefined
              ? undefined
              : memberRemovalAt(memberNode.layout, worldY - memberNode.y);
          if (memberNode !== undefined && removal !== undefined) {
            additionalGroups.push({
              group: "45-member-remove",
              items: [
                {
                  id: "core.member.remove",
                  label: "Remove",
                  action: {
                    kind: "host",
                    action: "removeMember",
                    params: {
                      nodeId: memberNode.id,
                      construct: removal.construct,
                      member: removal.member,
                    },
                  },
                },
              ],
            });
          }
          if (memberNode !== undefined && member !== undefined) {
            const move = (index: number): CommandInvocation => ({
              command: "dynamic.moveMember",
              params: {
                graphId: currentGraphId(tab),
                nodeId: memberNode.id,
                construct: member.construct,
                member: member.member,
                index,
              },
            });
            additionalGroups.push({
              group: "45-member-order",
              items: [
                {
                  id: "core.member.moveUp",
                  label: "Move up",
                  disabled: member.index === 0,
                  action: {
                    kind: "command" as const,
                    invocation: move(member.index - 1),
                  },
                },
                {
                  id: "core.member.moveDown",
                  label: "Move down",
                  disabled: member.index === member.count - 1,
                  action: {
                    kind: "command" as const,
                    invocation: move(member.index + 1),
                  },
                },
              ],
            });
          }
          // A field on a subgraph's Inputs panel opens the canvas menu: its view
          // and editors are chosen on the subgraph node itself.
          if (
            hit.kind === "widget" &&
            hit.bnode === undefined &&
            hit.row.repeatPin === undefined
          ) {
            const address = widgetRepresentationAddress(
              hit,
              currentGraphId(tab),
            );
            const representationGroup = widgetRepresentationMenuGroup({
              ...address,
              spec: hit.row.spec,
              ...(hit.row.representationId === undefined
                ? {}
                : { selected: hit.row.representationId }),
              disabled:
                hit.row.ghost === true || hit.row.materialize !== undefined,
            });
            if (representationGroup !== undefined)
              additionalGroups.push(representationGroup);
            const registry = props.app.registryForTab(tab);
            if (registry !== undefined) {
              const histogramGroup = curveHistogramMenuGroup({
                document: tab.store.doc,
                scene: renderer.getScene(),
                hit,
                resolve: documentResolver(tab.store.doc, registry.resolve),
                ...(occurrencePlanner() === undefined
                  ? {}
                  : { planner: occurrencePlanner()! }),
                disabled:
                  hit.row.ghost === true || hit.row.materialize !== undefined,
              });
              if (histogramGroup !== undefined)
                additionalGroups.push(histogramGroup);
            }
          }
          openCanvasMenu(menuTargetOf(hit), worldX, worldY, additionalGroups);
        },
      },
    );
    if (globalThis.localStorage?.getItem("dinkster.pointerTrace") === "1")
      controller.enablePointerTrace();
    const pointerTraceConsole = {
      enable: () => controller.enablePointerTrace(),
      disable: () => controller.disablePointerTrace(),
      dump: () => controller.dumpPointerTrace(),
      clear: () => controller.clearPointerTrace(),
    };
    const traceWindow = window as Window & {
      __dinksterPointerTrace?: typeof pointerTraceConsole;
    };
    traceWindow.__dinksterPointerTrace = pointerTraceConsole;

    // Minimap: painting, transform state, and pointer/wheel wiring live in
    // setupMinimap (framework-free). The host supplies the one reactive
    // piece it cannot know: bookmark markers - slot digits at each saved
    // camera's world center, filtered to bookmarks whose full navigation
    // context (definition stack + instance path) IS the current view; a
    // bookmark inside a different occurrence of this def stays hidden
    // rather than lying.
    const minimapMarkers = (): MinimapMarker[] => {
      const markers: MinimapMarker[] = [];
      const tab = activeTab();
      // untrack: paint runs inside effects that must not subscribe to the
      // presentation toggle (the toggle repaints explicitly).
      if (
        tab &&
        untrack(() =>
          props.app.settings.get<boolean>("canvas.minimap.bookmarks"),
        )
      ) {
        const stackNow = tab.graphStack.get();
        const pathNow = viewInstancePath(tab);
        for (const [slot, bm] of Object.entries(
          tab.store.doc.view.bookmarks ?? {},
        )) {
          if (
            bm.graphStack.length !== stackNow.length ||
            bm.graphStack.some((g, i) => g !== stackNow[i])
          )
            continue;
          if (
            pathNow === undefined ||
            bm.instancePath.some((n, i) => n !== pathNow[i])
          )
            continue;
          const point = bookmarkMarkerWorldPoint(bm, {
            width: canvasEl.clientWidth,
            height: canvasEl.clientHeight,
          });
          markers.push({
            ...point,
            label: slot === "10" ? "0" : slot,
          });
        }
      }
      return markers;
    };
    const minimap = setupMinimap({
      canvas: minimapEl,
      mainCanvas: canvasEl,
      renderer,
      settings: props.app.settings,
      markers: minimapMarkers,
    });
    repaintMinimap = minimap.paint;
    const initialViewport = { ...renderer.getViewport() };
    setEditorViewport(initialViewport);
    setSettledEditorViewport(initialViewport);
    setCanvasClientRect(canvasEl.getBoundingClientRect());
    let settledViewportTimer: ReturnType<typeof setTimeout> | undefined;
    let flushEditorViewportBeforePaint: (() => void) | undefined;
    const syncSettledViewport = (): void => {
      if (settledViewportTimer !== undefined) {
        clearTimeout(settledViewportTimer);
        settledViewportTimer = undefined;
      }
      if (flushEditorViewportBeforePaint !== undefined) {
        renderer.cancelBeforePaint(flushEditorViewportBeforePaint);
        flushEditorViewportBeforePaint = undefined;
      }
      const current = { ...renderer.getViewport() };
      setEditorViewport(current);
      setSettledEditorViewport(current);
    };
    const unsubscribeEditorViewport = renderer.onViewportChange(() => {
      const next = { ...renderer.getViewport() };
      if (!renderer.isScaleChanging()) {
        syncSettledViewport();
        return;
      }
      if (flushEditorViewportBeforePaint === undefined) {
        const flush = (): void => {
          flushEditorViewportBeforePaint = undefined;
          setEditorViewport({ ...renderer.getViewport() });
        };
        flushEditorViewportBeforePaint = flush;
        renderer.scheduleBeforePaint(flush);
      }
      if (
        !renderer.hasActiveZoomAnimation() &&
        settledViewportTimer === undefined
      ) {
        setSettledEditorViewport(next);
      }
      if (settledViewportTimer !== undefined)
        clearTimeout(settledViewportTimer);
      settledViewportTimer = setTimeout(() => {
        settledViewportTimer = undefined;
        const settled = { ...renderer.getViewport() };
        setEditorViewport(settled);
        setSettledEditorViewport(settled);
      }, canvasPaintTokens.graphCache.scaleSettleMs);
    });
    onCleanup(() => {
      if (flushEditorViewportBeforePaint !== undefined)
        renderer.cancelBeforePaint(flushEditorViewportBeforePaint);
      if (settledViewportTimer !== undefined)
        clearTimeout(settledViewportTimer);
    });
    nodePresentationForPaint = (nodeId) =>
      renderer.nodePresentationForPaint(nodeId);
    rowPresentationForPaint = (nodeId, row) =>
      renderer.rowPresentationForPaint(nodeId, row);
    const refreshPresentationNodes = () => {
      const scene = renderer.getScene();
      const panel = scene.boundaryNodes.find(
        (node) => node.side === "inputs" && node.fields !== undefined,
      );
      const panelFace =
        panel === undefined ? undefined : boundaryFieldNode(panel);
      const nodes = new Map(
        [
          ...scene.nodes.map((node) => renderer.nodeForPaint(node)),
          ...(panelFace === undefined
            ? []
            : [renderer.nodeForPaint(panelFace)]),
        ].map((node) => [node.id, node]),
      );
      batch(() => {
        for (const [id, node] of nodes) {
          const paint = renderer.nodePresentationForPaint(id);
          const current =
            paint.opacity === 1 && paint.scale === 1 ? node : { ...node };
          const entry = presentationNodes.get(id);
          if (entry === undefined)
            presentationNodes.set(
              id,
              createSolidSignal<SceneNode | undefined>(current),
            );
          else entry[1](current);
        }
        for (const [id, entry] of presentationNodes) {
          if (nodes.has(id)) continue;
          entry[1](undefined);
          presentationNodes.delete(id);
        }
      });
    };
    const unsubscribePresentation = renderer.onPresentationChange(
      refreshPresentationNodes,
    );
    const unsubscribeDetailScale =
      renderer.onDetailMinScaleChange(setDetailMinScale);
    // Fields draw open rows themselves; a Repeat mark keeps its pressed face.
    createEffect(() => {
      const ed = editor();
      renderer.setOpenRow(
        ed?.target.kind === "input" &&
          (ed.target.repeatPin !== undefined ||
            (ed.inRow !== undefined && ed !== rowHandedOff()))
          ? { nodeId: ed.target.nodeId, valueKey: ed.target.valueKey }
          : undefined,
      );
    });
    // Camera moves change the broadcast world-rect; the channel's throttle
    // coalesces the pan/zoom stream, so this can ride every change.
    const unsubscribePresenceViewport =
      renderer.onViewportChange(publishPresence);
    // Scene rebuilds and camera moves invalidate canvas-anchored tooltips
    // only; DOM chrome tooltips share the controller and must survive both
    // (a background docTick must never eat a pending toolbar tooltip).
    const hideCanvasTooltips = () =>
      props.tooltips?.hideMatching(
        (target) =>
          (target as { kind?: string } | null | undefined)?.kind !== "dom",
        tooltipOwner,
      );
    let focusedWireId: string | undefined;
    const showFocusedWireTooltip = (): void => {
      const link = renderer
        .getScene()
        .links.find((link) => link.id === focusedWireId);
      if (link === undefined || linkDoubleClickMenu() !== undefined) return;
      const viewport = renderer.getViewport();
      const bounds = canvasEl.getBoundingClientRect();
      const x =
        bounds.left + viewport.x + ((link.x1 + link.x2) / 2) * viewport.scale;
      const y =
        bounds.top + viewport.y + ((link.y1 + link.y2) / 2) * viewport.scale;
      props.tooltips?.show(
        { kind: "link", hit: { link } },
        { x, y, above: y },
        false,
        true,
        tooltipOwner,
      );
    };
    const unsubscribeTooltipViewport = renderer.onViewportChange(() => {
      hideCanvasTooltips();
      showFocusedWireTooltip();
    });
    const camera = createCameraAnimator({
      getViewport: () => {
        // Sampling the bookmark's starting view transfers ownership before the next wheel frame.
        renderer.cancelViewportAnimation();
        return renderer.getViewport();
      },
      setViewport: (vp) => renderer.setViewport(vp),
      onViewportChange: (cb) => renderer.onViewportChange(cb),
      viewSize: () => ({
        width: canvasEl.clientWidth,
        height: canvasEl.clientHeight,
      }),
    });
    // Wheel intent must win before either camera animation advances its next frame.
    canvasEl.addEventListener("wheel", camera.cancel, { capture: true });
    onCleanup(() =>
      canvasEl.removeEventListener("wheel", camera.cancel, { capture: true }),
    );
    focusCanvas = () => canvasEl.focus();
    focusSemanticTarget = (item): void => {
      const target = item?.target;
      props.tooltips?.hideMatching(
        (candidate) => (candidate as { kind?: string })?.kind === "link",
        tooltipOwner,
      );
      focusedWireId = target?.kind === "link" ? target.id : undefined;
      showFocusedWireTooltip();
      const focused =
        target?.kind === "port"
          ? {
              nodeId: target.nodeId,
              pin: {
                portId: target.id,
                direction: target.direction,
                ...(target.widgetTap === true
                  ? { widgetTap: true as const }
                  : {}),
              },
            }
          : target?.kind === "node" || target?.kind === "boundary"
            ? { nodeId: target.id }
            : undefined;
      controller.setFocusedTarget(focused);
      if (focused === undefined) return;
      const scene = renderer.getScene();
      const node =
        scene.nodes.find((node) => node.id === focused.nodeId) ??
        scene.boundaryNodes.find(
          (node) => boundarySceneId(node.side) === focused.nodeId,
        );
      if (node === undefined) return;
      let rect = {
        x: node.x,
        y: node.y,
        width: node.layout.width,
        height: node.layout.height,
      };
      if (focused.pin !== undefined) {
        const pin = node.layout.pins.find(
          (pin) =>
            pin.portId === focused.pin!.portId &&
            pin.direction === focused.pin!.direction &&
            (pin.widgetTap === true) === (focused.pin!.widgetTap === true),
        );
        if (pin === undefined) return;
        rect = {
          x: node.x + (pin.direction === "in" ? 0 : node.layout.width),
          y: node.y + pin.y,
          width: 0,
          height: 0,
        };
      }
      const viewport = renderer.getViewport();
      const left = viewport.x + rect.x * viewport.scale;
      const top = viewport.y + rect.y * viewport.scale;
      if (
        left < 0 ||
        top < 0 ||
        left + rect.width * viewport.scale > canvasEl.clientWidth ||
        top + rect.height * viewport.scale > canvasEl.clientHeight
      ) {
        camera.cancel();
        renderer.setViewport(
          viewportCenteredOnNode(viewport, rect, {
            width: canvasEl.clientWidth,
            height: canvasEl.clientHeight,
          }),
        );
      }
    };
    semanticPinPoint = (item) => {
      const target = item.target;
      if (target.kind !== "port") return undefined;
      const scene = renderer.getScene();
      const node =
        scene.nodes.find((entry) => entry.id === target.nodeId) ??
        scene.boundaryNodes.find(
          (entry) => boundarySceneId(entry.side) === target.nodeId,
        );
      const pin = node?.layout.pins.find(
        (entry) =>
          entry.portId === target.id &&
          entry.direction === target.direction &&
          (entry.widgetTap === true) === (target.widgetTap === true),
      );
      if (node === undefined || pin === undefined) return undefined;
      const viewport = renderer.getViewport();
      const canvas = canvasEl.getBoundingClientRect();
      return {
        x:
          canvas.left +
          viewport.x +
          (node.x + (pin.direction === "in" ? 0 : node.layout.width)) *
            viewport.scale,
        y: canvas.top + viewport.y + (node.y + pin.y) * viewport.scale,
      };
    };
    semanticTargetSelected = (target): boolean => {
      if (target.kind === "node" || target.kind === "boundary")
        return controller.getSelection().has(target.id);
      if (target.kind === "port" || target.kind === "widget") return false;
      if (target.kind === "minimize") return false;
      if (target.kind === "link")
        return controller.getLinkSelection().has(target.id);
      if (target.kind === "reroute")
        return controller.getRerouteSelection().has(target.id);
      if (target.kind === "net")
        return controller.getNetViewSelection().has(target.id);
      return controller.getGroupSelection().has(target.id);
    };
    activateSemanticTarget = (target): void => {
      if (target.kind === "minimize") {
        // A button, not a place: it acts on its node alone and keeps the selection.
        const tab = activeTab();
        if (tab && !frozen()) toggleSelectedNodes(tab, [target.nodeId]);
        return;
      }
      const source = renderer.getScene();
      let rect: EditorWorldRect | undefined;
      if (
        target.kind === "node" ||
        target.kind === "port" ||
        target.kind === "widget"
      ) {
        const nodeId = target.kind === "node" ? target.id : target.nodeId;
        const node = source.nodes.find((candidate) => candidate.id === nodeId);
        const boundary = source.boundaryNodes.find(
          (candidate) => boundarySceneId(candidate.side) === nodeId,
        );
        const citizen = node ?? boundary;
        if (citizen === undefined) return;
        controller.setSelection([nodeId]);
        rect = {
          x: citizen.x,
          y: citizen.y,
          width: citizen.layout.width,
          height: citizen.layout.height,
        };
      } else if (target.kind === "boundary") {
        const boundary = source.boundaryNodes.find(
          (candidate) => boundarySceneId(candidate.side) === target.id,
        );
        if (boundary === undefined) return;
        controller.setSelection([target.id]);
        rect = {
          x: boundary.x,
          y: boundary.y,
          width: boundary.layout.width,
          height: boundary.layout.height,
        };
      } else if (target.kind === "link") {
        const link = source.links.find(
          (candidate) => candidate.id === target.id,
        );
        if (link === undefined) return;
        controller.setSelection([], [target.id]);
        rect = {
          x: Math.min(link.x1, link.x2),
          y: Math.min(link.y1, link.y2),
          width: Math.max(1, Math.abs(link.x2 - link.x1)),
          height: Math.max(1, Math.abs(link.y2 - link.y1)),
        };
      } else if (target.kind === "reroute") {
        const reroute = source.reroutes.find(
          (candidate) => candidate.id === target.id,
        );
        if (reroute === undefined) return;
        controller.setSelection([], [], [target.id]);
        rect = { x: reroute.x - 1, y: reroute.y - 1, width: 2, height: 2 };
      } else if (target.kind === "group") {
        const group = source.groups.find(
          (candidate) => candidate.id === target.id,
        );
        if (group === undefined) return;
        controller.setSelection([], [], [], [target.id]);
        rect = {
          x: group.x,
          y: group.y,
          width: group.width,
          height: group.height,
        };
      } else {
        const stub = source.netStubs.find(
          (candidate) => candidate.id === target.id,
        );
        if (stub === undefined) return;
        controller.setSelection([], [], [], [], [target.id]);
        rect = { x: stub.x, y: stub.y, width: stub.width, height: stub.height };
      }
      camera.animateTo(
        viewportCenteredOnNode(renderer.getViewport(), rect, {
          width: canvasEl.clientWidth,
          height: canvasEl.clientHeight,
        }),
      );
    };
    let compensatingDockResize = false;
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            const previous = canvasClientRect();
            const bounds = canvasEl.getBoundingClientRect();
            if (
              previous.width > 0 &&
              bounds.width > 0 &&
              bounds.left !== previous.left
            ) {
              // Dock geometry moves the clipping edge, not the graph picture behind it.
              const viewport = renderer.getViewport();
              compensatingDockResize = true;
              renderer.setViewport({
                ...viewport,
                x: viewport.x + previous.left - bounds.left,
              });
              compensatingDockResize = false;
            }
            setCanvasClientRect(bounds);
            renderer.refreshDetailMinScale();
            // Synchronous: the callback runs before this frame paints, so a
            // same-frame backing-store resize + redraw never flashes the
            // stretched stale bitmap (rail/panel toggles resize the canvas).
            renderer.renderNow();
            minimap.paint();
            publishPresence(); // CSS size feeds the broadcast view rect
          })
        : undefined;
    resizeObserver?.observe(canvasEl);

    function openPaletteAt(
      worldX: number,
      worldY: number,
      linkDrop?: LinkDropContext,
    ): void {
      setReplacement(undefined);
      const vp = renderer.getViewport();
      const tab = activeTab();
      if (linkDrop !== undefined) {
        const endpoint = linkDrop.fixedFrom ?? linkDrop.fixedInto;
        const scene = renderer.getScene();
        const direction =
          endpoint?.["tap"] !== undefined || linkDrop.seeking === "in"
            ? "out"
            : "in";
        const pin = scene.nodes
          .find((node) => node.id === endpoint?.["node"])
          ?.layout.pins.find(
            (pin) =>
              pin.portId === (endpoint?.["tap"] ?? endpoint?.["port"]) &&
              (pin.widgetTap === true) === (endpoint?.["tap"] !== undefined) &&
              pin.direction === direction,
          );
        const rerouteWire =
          endpoint?.["reroute"] === undefined
            ? undefined
            : scene.links.find(
                (link) =>
                  link.to.kind === "reroute" &&
                  link.to.reroute === endpoint["reroute"],
              );
        const listCountFact = pin?.listCountFact ?? rerouteWire?.listCountFact;
        linkDrop = {
          ...linkDrop,
          ...(listCountFact === undefined ? {} : { listCountFact }),
        };
      }
      const suggestedNode =
        tab && linkDrop && fieldDropPrimitive(tab, linkDrop);
      const destination =
        linkDrop?.destination ??
        placementDestination(renderer.getScene(), { x: worldX, y: worldY });
      // A fresh anchor object every open: NodePalette resets its per-open
      // state (query, highlight, filters) on anchor identity change.
      setPalette({
        x: worldX * vp.scale + vp.x,
        y: worldY * vp.scale + vp.y,
        worldX,
        worldY,
        ...(destination?.frameId !== undefined
          ? { destinationGraphId: destination.graphId }
          : {}),
        ...(linkDrop !== undefined ? { linkDrop } : {}),
        ...(suggestedNode !== undefined ? { suggestedNode } : {}),
      });
    }
    openSplicePalette = (context): void => {
      setReplacement(undefined);
      const vp = renderer.getViewport();
      const inputType = canonicalTypeIdOf(context.fromType);
      const outputType = canonicalTypeIdOf(context.toType);
      setPalette({
        x: context.position.x * vp.scale + vp.x,
        y: context.position.y * vp.scale + vp.y,
        worldX: context.position.x,
        worldY: context.position.y,
        splice: context,
        ...(inputType !== undefined ? { initialInputTypes: [inputType] } : {}),
        ...(outputType !== undefined
          ? { initialOutputTypes: [outputType] }
          : {}),
      });
    };

    /** Delete the current selection; net noodles delete as SINK removals. */
    async function deleteSelection(): Promise<void> {
      const tab = activeTab();
      if (!tab) return;
      const selectedItems = [...controller.getSelection()];
      const boundaryIds = new Set(
        scene.boundaryNodes.map((node) => boundarySceneId(node.side)),
      );
      const nodeIds = selectedItems.filter((id) => !boundaryIds.has(id));
      const preservedBoundarySelection = selectedItems.filter((id) =>
        boundaryIds.has(id),
      );
      const selectedLinks = [...controller.getLinkSelection()];
      const rerouteIds = [...controller.getRerouteSelection()];
      const groupIds = [...controller.getGroupSelection()];
      const selectedNetViews = [...controller.getNetViewSelection()].flatMap(
        (id) => scene.netStubs.find((stub) => stub.id === id) ?? [],
      );
      if (
        nodeIds.length === 0 &&
        selectedLinks.length === 0 &&
        rerouteIds.length === 0 &&
        groupIds.length === 0 &&
        selectedNetViews.length === 0
      )
        return;
      if (
        selectedLinks.length === 1 &&
        !nodeIds.length &&
        !rerouteIds.length &&
        !groupIds.length &&
        !selectedNetViews.length
      ) {
        const linkId = selectedLinks[0]!;
        const unbind = commandForScene(
          scene,
          {
            command: "link.disconnect",
            params: { graphId: scene.graphId, linkId },
          },
          tab.store.doc,
        );
        if (unbind.command === "boundary.unbind") {
          const frameId = scene.links.find((link) => link.id === linkId)?.source
            ?.frameId;
          const path =
            scene.nodes.find((node) => node.id === frameId)?.frame
              ?.instancePath ?? tab.instancePath.get();
          await dispatchGesture(tab, unbind, path);
          return;
        }
      }
      const effectiveLinks = selectedLinks.map((id) => {
        const link = scene.links.find((candidate) => candidate.id === id);
        return (
          link?.effectiveIdentities ??
          (link?.effectiveIdentity === undefined
            ? undefined
            : [link.effectiveIdentity])
        );
      });
      if (effectiveLinks.some((identities) => identities !== undefined)) {
        const decision = occurrenceDeleteDecision({
          effectiveLinks,
          boundaryCount: preservedBoundarySelection.length,
          nodeCount: nodeIds.length,
          rerouteCount: rerouteIds.length,
          groupCount: groupIds.length,
          netViewCount: selectedNetViews.length,
          drilled: scene.occurrence !== undefined,
        });
        if (decision.kind === "mixed" || scene.occurrence === undefined) {
          reportGestureRefusal([
            diag(
              "warning",
              "command",
              "occurrence.link.mixedSelectionUnsupported",
              "Delete effective occurrence links separately from definition items.",
            ),
          ]);
          return;
        }
        if (decision.kind === "multi") {
          reportGestureRefusal([
            diag(
              "warning",
              "command",
              "occurrence.link.multiSelectionUnsupported",
              "Delete one effective occurrence delivery at a time.",
            ),
          ]);
          return;
        }
        const target = captureLifecycleTarget(tab, currentGraphId(tab));
        const selectionVersion = selVersion();
        try {
          const outcome = await dispatchOccurrenceIntention({
            document: tab.store.doc,
            resolver: documentResolver(
              tab.store.doc,
              props.app.registryForTab(tab)!.resolve,
            ),
            intention: {
              kind: "disconnect",
              owner: scene.occurrence.owner,
              bodyGraph: scene.occurrence.bodyGraph,
              link: decision.identity,
            },
            planner: occurrencePlanner(),
            dispatch: (invocation) => dispatchGesture(tab, invocation),
            report: reportGestureRefusal,
          });
          if (outcome.ok && selVersion() === selectionVersion)
            target.selectNodes(preservedBoundarySelection);
        } finally {
          target.dispose();
        }
        return;
      }
      const invocation = selectionDeleteInvocation({
        graphId: currentGraphId(tab),
        def: tab.store.doc.graphs[currentGraphId(tab)]!,
        scene,
        nodeIds,
        selectedLinks,
        rerouteIds,
        groupIds,
        selectedNetViews,
      });
      if (invocation === undefined) return;
      const target = captureLifecycleTarget(tab, currentGraphId(tab));
      const selectionVersion = selVersion();
      try {
        const outcome = await dispatchGesture(tab, invocation);
        if (outcome.ok && selVersion() === selectionVersion)
          target.selectNodes(preservedBoundarySelection);
      } finally {
        target.dispose();
      }
    }

    function toggleSelectedNodes(
      tab: Tab,
      selectedIds: readonly string[],
    ): void {
      const selected = scene.nodes.filter((node) =>
        selectedIds.includes(node.id),
      );
      if (selected.length === 0) return;
      props.app.dispatchTo(
        tab,
        commandForScene(scene, {
          command: "view.setNodeCollapsed",
          params: {
            graphId: currentGraphId(tab),
            nodeIds: selected.map((node) => node.id),
            collapsed: toggledSelectionCollapsed(
              selected.map(
                (node) =>
                  tab.store.doc.view.graphs[
                    node.source?.graphId ?? currentGraphId(tab)
                  ]?.nodes[node.source?.nodeId ?? node.id]?.collapsed === true,
              ),
            ),
          },
        }),
      );
    }

    // Shell-implemented menu actions (see the MenuRegistry contract for the
    // well-known names). Extensions add document behavior via commands; host
    // actions cover navigation/UI concerns only.
    const hostActions: Record<
      string,
      (params: Json | undefined, m: OwnedMenuAnchor) => void
    > = {
      showButtonOnSubgraph: (params, m) => {
        if (params === undefined || m.tab.execution !== undefined) return;
        const reg = props.app.registryForTab(m.tab);
        if (reg === undefined) return;
        const before = m.tab.store.doc;
        const command = coreCommandRegistry().get("boundary.showButton")!;
        const tx = createTransactionBuilder(before);
        const diagnostics = executeCommand(command, before, params, tx, {
          kind: "initial",
          schemaResolverFor: () => reg.resolve,
        });
        if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
          showGestureRefusal(diagnostics);
          return;
        }
        const p = params as JsonObject;
        const graphId = p.graphId as string;
        const definition = before.graphs[graphId]!;
        const added = boundaryItems(
          tx.current.graphs[graphId]!.boundary,
          "inputs",
        ).filter(
          (item) =>
            !boundaryItems(definition.boundary, "inputs").some(
              (old) => old.id === item.id,
            ),
        );
        ancestorPromotion()?.cancel();
        const target = captureLifecycleTarget(m.tab, m.graphId);
        const valid = () =>
          target.isCurrent() &&
          m.tab.execution === undefined &&
          m.tab.store.doc === before &&
          props.app.registryForTab(m.tab) === reg;
        const cancel = () => {
          setAncestorPromotion(undefined);
          target.dispose();
        };
        setPromotionPending(false);
        setPromotionError(undefined);
        setAncestorPromotion({
          row: p.button as string,
          destination: definition.name,
          definitions: [
            {
              name: definition.name,
              uses: Object.values(before.graphs).reduce(
                (count, graph) =>
                  count +
                  Object.values(graph.nodes).filter(
                    (node) => node.type === `#${graphId}`,
                  ).length,
                0,
              ),
              changed: true,
            },
          ],
          description:
            added.length === 0
              ? message("boundaryPanel.button.existingFields")
              : message("boundaryPanel.button.addFields", {
                  fields: added
                    .map((item) => item.displayName ?? item.id)
                    .join(", "),
                }),
          consequence: message("boundaryPanel.button.consequence"),
          valid,
          cancel,
          confirm: () =>
            props.app.dispatchTo(m.tab, {
              command: "boundary.showButton",
              params,
            }),
        });
      },
      showOnAncestor: (params, m) => {
        if (params === undefined || m.tab.execution !== undefined) return;
        const reg = props.app.registryForTab(m.tab);
        if (reg === undefined) return;
        const before = m.tab.store.doc;
        const command = coreCommandRegistry().get("boundary.showOnAncestor")!;
        const tx = createTransactionBuilder(before);
        const diagnostics = executeCommand(command, before, params, tx, {
          kind: "initial",
          schemaResolverFor: () => reg.resolve,
        });
        if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
          showGestureRefusal(diagnostics);
          return;
        }
        const p = params as JsonObject;
        const definitions = [
          p.graphId as string,
          ...(p.ancestors as { graphId: string }[]).map((hop) => hop.graphId),
        ].map((id) => ({
          name: before.graphs[id]!.name || id,
          uses: Object.values(before.graphs).reduce(
            (count, graph) =>
              count +
              Object.values(graph.nodes).filter(
                (node) => subgraphDefIdOf(node.type) === id,
              ).length,
            0,
          ),
          changed:
            before.graphs[id]!.boundary !== tx.current.graphs[id]!.boundary,
        }));
        if (!definitions.some((definition) => definition.changed)) return;
        ancestorPromotion()?.cancel();
        const target = captureLifecycleTarget(m.tab, m.graphId);
        const valid = () =>
          target.isCurrent() &&
          m.tab.execution === undefined &&
          m.tab.store.doc === before &&
          props.app.registryForTab(m.tab) === reg;
        const cancel = () => {
          setAncestorPromotion(undefined);
          target.dispose();
        };
        const node =
          before.graphs[p.graphId as string]!.nodes[p.node as string]!;
        const schema = documentResolver(before, reg.resolve)(node.type);
        const field =
          schema === undefined
            ? undefined
            : elabInputsOf(elaborateInterface(schema, node)).find(
                (input) => input.address.port === p.port,
              );
        setPromotionPending(false);
        setPromotionError(undefined);
        setAncestorPromotion({
          definitions,
          row: field?.spec.displayName ?? (p.port as string),
          destination: definitions.at(-1)!.name,
          valid,
          cancel,
          confirm: () =>
            props.app.dispatchTo(m.tab, {
              command: "boundary.showOnAncestor",
              params,
            }),
        });
      },
      openSubgraph: (params, m) => {
        const tab = m.tab;
        const nodeId =
          params && typeof params === "object" && !Array.isArray(params)
            ? (params as JsonObject)["nodeId"]
            : undefined;
        if (typeof nodeId !== "string") return;
        const node = renderer
          .getScene()
          .nodes.find((node) => node.id === (m.nodeSceneId ?? nodeId));
        if (node !== undefined) enterSubgraph(tab, node);
      },
      openNodeHelp: (params, m) => {
        const nodeId =
          params && typeof params === "object" && !Array.isArray(params)
            ? (params as JsonObject)["nodeId"]
            : undefined;
        if (typeof nodeId !== "string") return;
        const node = m.tab.store.doc.graphs[m.editGraphId]?.nodes[nodeId];
        if (node) props.app.openNodeHelp(m.tab, node.type);
      },
      createSubgraph: (_params, m) => {
        if (refuseFrozenEdit()) return;
        props.app.createEmptySubgraph(m.tab, m.graphId, {
          x: Math.round(m.worldX),
          y: Math.round(m.worldY),
        });
      },
      extractSubgraph: () => {
        beginExtractSubgraph();
      },
      repeatSelection: () => {
        beginExtractSubgraph(true);
      },
      removeBoundaryItem: (params, m) => {
        if (
          refuseFrozenEdit() ||
          !params ||
          typeof params !== "object" ||
          Array.isArray(params)
        )
          return;
        const { graphId, item } = params as JsonObject;
        if (typeof graphId !== "string" || typeof item !== "string") return;
        props.app.boundaryFocus.set({ tabId: m.tab.id, graphId, item });
        props.app.boundaryRemoval.set({ tabId: m.tab.id, graphId, item });
        const zone = panelDockZone(
          props.app.panels,
          props.app.dock,
          "boundary",
        );
        if (zone !== undefined)
          setPanelOpen(
            props.app.panels,
            props.app.dock,
            "boundary",
            zone,
            true,
          );
      },
      removeDisconnectedBoundaryItems: (params, m) => {
        if (
          refuseFrozenEdit() ||
          !params ||
          typeof params !== "object" ||
          Array.isArray(params)
        )
          return;
        const { graphId } = params as JsonObject;
        if (typeof graphId !== "string") return;
        props.app.boundaryRemoval.set({ tabId: m.tab.id, graphId });
        const zone = panelDockZone(
          props.app.panels,
          props.app.dock,
          "boundary",
        );
        if (zone !== undefined)
          setPanelOpen(
            props.app.panels,
            props.app.dock,
            "boundary",
            zone,
            true,
          );
      },
      removeMember: (params, m) => {
        if (!params || typeof params !== "object" || Array.isArray(params))
          return;
        const { nodeId, construct, member } = params as JsonObject;
        if (
          typeof nodeId === "string" &&
          typeof construct === "string" &&
          typeof member === "string"
        )
          removeMember(m.tab, m.editGraphId, nodeId, construct, member);
      },
      pressNodeMenuButton: (params, m) => {
        if (refuseFrozenEdit()) return;
        if (!params || typeof params !== "object" || Array.isArray(params))
          return;
        const { nodeId, button } = params as JsonObject;
        if (
          typeof nodeId !== "string" ||
          typeof button !== "string" ||
          m.tab !== activeTab()
        )
          return;
        const label = renderer
          .getScene()
          .nodes.find((node) => node.id === nodeId)
          ?.elaborated?.menu?.find((item) => item.id === button)?.label;
        void buttonPresses.press(
          buttonPlaceOf(m.tab, nodeId, button, true, label),
        );
      },
      flattenSubgraph: () => {
        flattenSelectedSubgraph();
      },
      saveBlueprint: (_params, m) => {
        const { graphId, nodeIds } = lifecycleSelection();
        const nodeId = nodeIds[0];
        if (nodeId !== undefined)
          void props.app.saveSubgraphAsBlueprint(m.tab.id, graphId, nodeId);
      },
      openPalette: (_params, m) => openPaletteAt(m.worldX, m.worldY),
      replaceSelection: (params, m) => {
        if (
          refuseFrozenEdit() ||
          !params ||
          typeof params !== "object" ||
          Array.isArray(params)
        )
          return;
        const selected = (params as JsonObject).nodeIds;
        if (!Array.isArray(selected)) return;
        const nodeIds = new Set(
          selected.filter(
            (id): id is string =>
              typeof id === "string" &&
              m.tab.store.doc.graphs[m.graphId]?.nodes[id] !== undefined,
          ),
        );
        if (nodeIds.size === 0) return;
        const scene = renderer.getScene();
        const nodes = scene.nodes.filter((node) => nodeIds.has(node.id));
        if (nodes.length !== nodeIds.size) return;
        const viewport = renderer.getViewport();
        const anchor = {
          x: m.worldX * viewport.scale + viewport.x,
          y: m.worldY * viewport.scale + viewport.y,
          worldX: Math.min(...nodes.map((node) => node.x)),
          worldY: Math.min(...nodes.map((node) => node.y)),
          ...replacementSearchRequirements(scene, nodeIds),
        };
        controller.setSelection([...nodeIds]);
        setReplacement({
          tab: m.tab,
          graphId: m.graphId,
          document: m.tab.store.doc,
          nodeIds,
          scene,
          anchor,
          pathKey: (viewInstancePath(m.tab) ?? []).join("/"),
          plans: new Map(),
        });
        setPalette(anchor);
      },
      deleteSelection: () => deleteSelection(),
      queueSelection: (params) => {
        const tab = activeTab();
        const nodeIds =
          params && typeof params === "object" && !Array.isArray(params)
            ? (params as JsonObject)["nodeIds"]
            : undefined;
        if (!tab || !Array.isArray(nodeIds)) return;
        void props.app.queueSelection(
          tab,
          nodeIds.filter((id): id is string => typeof id === "string"),
        );
      },
      promoteToNet: (params, m) => {
        if (
          refuseFrozenEdit() ||
          !props.app.settings.get<boolean>("features.namedNets.enabled")
        )
          return;
        const source =
          params && typeof params === "object" && !Array.isArray(params)
            ? (params as JsonObject)["source"]
            : undefined;
        if (!source || typeof source !== "object" || Array.isArray(source))
          return;
        const node = (source as JsonObject)["node"];
        const port = (source as JsonObject)["port"];
        if (typeof node !== "string" || typeof port !== "string") return;
        setNetPrompt({
          x: m.x,
          y: m.y,
          tab: m.tab,
          graphId: m.editGraphId,
          mode: "create",
          source: { node, port },
          initial: "",
        });
      },
      renameNet: (params, m) => {
        if (
          refuseFrozenEdit() ||
          !props.app.settings.get<boolean>("features.namedNets.enabled")
        )
          return;
        const tab = activeTab();
        const netId =
          params && typeof params === "object" && !Array.isArray(params)
            ? (params as JsonObject)["netId"]
            : undefined;
        if (!tab || tab !== m.tab || typeof netId !== "string") return;
        const net = tab.store.doc.graphs[m.editGraphId]?.nets[netId];
        if (!net) return;
        const scene = renderer.getScene();
        const stub = scene.netStubs.find(
          (candidate) => candidate.id === m.netStubSceneId,
        );
        const link =
          scene.links.find((candidate) => candidate.id === m.netLinkSceneId) ??
          scene.links.find(
            (candidate) =>
              candidate.netId === netId && candidate.hidden !== true,
          );
        const anchor =
          stub ??
          (link === undefined ? undefined : netNameRect(link)) ??
          scene.netStubs.find(
            (candidate) =>
              candidate.netId === netId && candidate.role === "source",
          );
        if (anchor === undefined) return;
        setNetPrompt({
          x: anchor.x,
          y: anchor.y,
          labelSceneId: "id" in anchor ? anchor.id : link!.id,
          title: {
            width: anchor.width,
            height: anchor.height,
            fontSize: renderer.getDesignTokens().fontSize,
            fitName: true,
            ...("role" in anchor ? { nameAnchor: anchor.role } : {}),
          },
          tab: m.tab,
          graphId: m.editGraphId,
          mode: "rename",
          netId,
          initial: net.name,
        });
      },
      groupSelection: () => {
        if (refuseFrozenEdit()) return;
        const tab = activeTab();
        if (!tab) return;
        const invocation = selectionGroupInvocation(
          renderer.getScene(),
          currentGraphId(tab),
          {
            nodes: controller.getSelection(),
            reroutes: controller.getRerouteSelection(),
            groups: controller.getGroupSelection(),
          },
        );
        if (invocation !== undefined) props.app.dispatchTo(tab, invocation);
      },
      renameGroup: (params, m) => {
        if (refuseFrozenEdit()) return;
        const tab = activeTab();
        const groupId =
          params && typeof params === "object" && !Array.isArray(params)
            ? (params as JsonObject)["groupId"]
            : undefined;
        if (!tab || typeof groupId !== "string") return;
        const group =
          tab.store.doc.view.graphs[m.editGraphId]?.groups?.[groupId];
        if (!group) return;
        const shown = renderer
          .getScene()
          .groups.find((candidate) => candidate.id === m.groupSceneId);
        if (!shown) return;
        const tokens = renderer.getDesignTokens();
        const height =
          tokens.titleFontSize * canvasPaintTokens.type.titleEditorLeading;
        setGroupPrompt({
          x: shown.x + tokens.padX,
          y: shown.y + (GROUP_HEADER_HEIGHT - height) / 2,
          title: {
            width: shown.width - tokens.padX * 2,
            height,
            fontSize: tokens.titleFontSize,
          },
          tab,
          graphId: m.editGraphId,
          groupId,
          initial: group.title,
        });
      },
      renameNode: (params, m) => {
        if (refuseFrozenEdit()) return;
        const nodeId =
          params && typeof params === "object" && !Array.isArray(params)
            ? (params as JsonObject)["nodeId"]
            : undefined;
        if (typeof nodeId !== "string") return;
        const node = m.tab.store.doc.graphs[m.editGraphId]?.nodes[nodeId];
        if (!node) return;
        const renameRegistry =
          props.app.registryForTab(m.tab) ??
          props.app.keptRegistryForTab(m.tab);
        const renameResolve = renameRegistry
          ? documentResolver(m.tab.store.doc, renameRegistry.resolve)
          : undefined;
        const originalTitle =
          renameResolve?.(node.type)?.displayName ?? node.type;
        const shown = renderer
          .getScene()
          .nodes.find(
            (candidate) => candidate.id === (m.nodeSceneId ?? nodeId),
          );
        if (!shown) return;
        const rect = renderer.getNodeTitleRect(shown);
        setNodePrompt({
          x: rect.x,
          y: rect.y,
          title: {
            width: rect.width,
            height: rect.height,
            fontSize: renderer.getDesignTokens().titleFontSize,
          },
          nodeId,
          initial:
            subgraphDefIdOf(node.type) !== undefined
              ? originalTitle
              : (node.title ?? originalTitle),
          originalTitle,
          tab: m.tab,
          graphId: m.editGraphId,
          viewGraphId: m.graphId,
        });
      },
      copySelection: () => {
        void copySelection();
      },
      pasteSelection: (_params, m) => {
        void pasteFromClipboard({ x: m.worldX, y: m.worldY });
      },
    };

    menuInvoke = (item: MenuActionItem): void => {
      const m = menu();
      setMenu(undefined);
      if (!m || item.disabled) return;
      if (activeTab() !== m.tab || currentGraphId(m.tab) !== m.graphId) return;
      canvasEl.focus();
      if (
        (item.id.startsWith("core.member.") ||
          item.id.startsWith("core.widget.representation.") ||
          item.id.startsWith("core.repeat.carry") ||
          item.id === "core.widget.histogramVisibility" ||
          item.id === "core.region.until.disconnect") &&
        refuseFrozenEdit()
      )
        return;
      if (item.action.kind === "command") {
        if (item.id === "core.node.compactDynamic") {
          if ((viewInstancePath(m.tab) ?? []).join("/") !== m.pathKey) return;
          const invocation = item.action.invocation;
          const invocations =
            invocation.command === "batch"
              ? (
                  invocation.params as unknown as {
                    invocations: readonly CommandInvocation[];
                  }
                ).invocations
              : [invocation];
          const nodeIds = invocations
            .map((command) => (command.params as JsonObject)["nodeId"])
            .filter((id): id is string => typeof id === "string");
          props.app.clearUnusedSlots(
            m.tab,
            m.graphId,
            nodeIds,
            viewInstancePath(m.tab),
          );
          return;
        }
        const before = m.tab.store.doc;
        void Promise.resolve(
          props.app.dispatchTo(
            m.tab,
            item.action.invocation,
            item.action.invocation.command === "region.setPortRole"
              ? reportGestureRefusal
              : undefined,
          ),
        ).then((outcome) => {
          if (outcome.ok && activeTab() === m.tab) {
            showUnusedPinNotices(
              props.app,
              m.tab,
              before,
              outcome.doc,
              m.editPath,
            );
            const resolve = props.app.registryForTab(m.tab)?.resolve;
            if (resolve !== undefined)
              showInactiveKindNotices(
                props.app,
                m.tab,
                before,
                outcome.doc,
                m.editPath,
                resolve,
              );
          }
        });
      } else {
        hostActions[item.action.action]?.(item.action.params, m);
      }
    };

    /**
     * Blueprint insertion: fetch the body (digest-cached), materialize
     * fresh definitions against the CURRENT document, then commit import +
     * instance as ONE batch (one undo step, atomic reject). COPY semantics:
     * the inserted subgraph has no link back to the blueprint. A link-drop
     * pick appends the connect to the SAME batch, resolved against the
     * boundary-derived schema (real interface, never descriptor hints;
     * boundary item ids survive the re-key).
     *
     * The exact invoking Tab and the gesture's graph are captured before the
     * fetch; every probe after
     * it is scoped to that owner (registryForTab, dispatchTo), never to
     * whatever tab or graph is active when the body arrives. Selection is
     * scene-level, so it only fires when the owner is still the active tab.
     */
    const insertBlueprint = async (
      tab: NonNullable<ReturnType<typeof activeTab>>,
      bp: NonNullable<PaletteEntry["blueprint"]>,
      p: {
        worldX: number;
        worldY: number;
        linkDrop?: LinkDropContext;
        destination?: LinkDropContext["destination"];
      },
      graphId = currentGraphId(tab),
      frame?: SceneNode,
    ): Promise<void> => {
      if (isReadOnlyTab(tab)) return;
      const backend = props.app.backendForTab(tab);
      const ownerRegistry = props.app.registryForTab(tab);
      const frozenState = tab.execution;
      const navigationGraphId = currentGraphId(tab);
      const target = captureLifecycleTarget(tab, navigationGraphId);
      const frameOwned = frameOwnerGuard(frame, renderer.getScene());
      // Graph INCARNATION latch: graph ids are reusable (an undo of an
      // import frees 'g<n>' for the next import to re-key onto), so the id
      // string matching again after the fetch does not prove the gesture's
      // graph survived. Watch the owner document while the fetch is in
      // flight: once the captured graph is absent, the incarnation is dead
      // for good - a later same-id recreation must not inherit the gesture.
      let graphRetired = false;
      const unsubscribe = tab.store.document.subscribe((document) => {
        if (document.graphs[graphId] === undefined || !frameOwned(document))
          graphRetired = true;
      });
      try {
        const outcome = await insertBlueprintIntoTab({
          loadBody: () =>
            "packId" in bp
              ? blueprintBodies.load(
                  backend.connection,
                  bp.packId,
                  bp.descriptor.id,
                  bp.descriptor.digest,
                )
              : blueprintBodies.loadWith(bp.descriptor.digest, () =>
                  fetchSavedBlueprintBody(
                    backend.connection,
                    bp.descriptor.digest,
                  ),
                ),
          graphId,
          navigationGraphId,
          position: { x: Math.round(p.worldX), y: Math.round(p.worldY) },
          tabStillOpen: () => props.app.tabs.get().includes(tab),
          currentGraphId: () => currentGraphId(tab),
          graphStillOwned: () =>
            !graphRetired &&
            (frame === undefined ||
              (target.isCurrent() &&
                renderer
                  .getScene()
                  .nodes.some(
                    (node) =>
                      node.id === frame.id && node.frame?.graphId === graphId,
                  ))),
          ownerStillCurrent: () =>
            props.app.backendForTab(tab) === backend &&
            props.app.registryForTab(tab) === ownerRegistry &&
            tab.execution === frozenState &&
            !isReadOnlyTab(tab),
          doc: () => tab.store.doc,
          predictedNodeId: () => tab.store.predictedNodeId(graphId),
          resolveType: () => ownerRegistry?.resolve,
          connect: (nodeId, schema) => {
            if (p.linkDrop === undefined) return [];
            const connect = linkDropInvocations(
              p.linkDrop,
              graphId,
              nodeId,
              schema,
            );
            return connect.length > 0 ? connect : undefined;
          },
          dispatch: async (invocation) =>
            (await dispatchInsertion(tab, invocation, p.destination)).ok,
          onInserted: (nodeId) => {
            target.selectNodes([
              placedSceneItemId(frame, nodeId, renderer.getScene()),
            ]);
            const type =
              "packId" in bp
                ? `blueprint:${bp.packId}/${bp.descriptor.id}`
                : `blueprint:saved/${bp.recordId}`;
            setRecentNodeTypes((items) =>
              [type, ...items.filter((item) => item !== type)].slice(0, 8),
            );
          },
        });
        // A live gesture that failed on payload is surfaced; stale-* refusals
        // (tab closed / navigated away during the fetch) stay silent.
        const failure = blueprintFailureDiagnostic(
          outcome,
          bp.descriptor.name,
          "packId" in bp ? bp.packId : undefined,
        );
        if (failure) props.app.reportProblems(tab.id, [failure]);
      } finally {
        unsubscribe();
        target.dispose();
      }
    };

    clearPaletteGhost = () => controller.setPaletteGhost(undefined);

    const fieldDropPrimitive = (
      tab: Tab,
      context: LinkDropContext,
    ): PaletteAnchor["suggestedNode"] => {
      const into = context.fixedInto;
      const reg = registry();
      if (
        context.seeking !== "out" ||
        reg === undefined ||
        into === undefined ||
        typeof into["node"] !== "string" ||
        typeof into["port"] !== "string"
      )
        return undefined;
      const graphId = currentGraphId(tab);
      const node = tab.store.doc.graphs[graphId]?.nodes[into["node"]];
      const schema =
        node && documentNodeResolver(tab.store.doc, reg.resolve)(graphId, node);
      const field =
        schema &&
        node &&
        elabInputsOf(elaborateInterface(schema, node)).find(
          (item) => item.address.port === into["port"],
        );
      if (!field || field.spec.widget === undefined) return undefined;
      const primitive = primitiveForField(reg.schemas.values(), field.spec);
      const shape = primitive && primitiveOf(primitive);
      if (!primitive || !shape) return undefined;
      const value =
        node.values[valueKeyOf(field)] ??
        effectiveWidgetDefault(field.spec.widget);
      return {
        type: primitive.type,
        values: value === undefined ? {} : { [shape.value.id]: value },
      };
    };

    const commitPaletteEntry = async (
      entry: PaletteEntry,
      p: PaletteAnchor & {
        readonly destination?: LinkDropContext["destination"];
      },
      owner?: { readonly tab: Tab; readonly graphId: string },
      startValues?: Readonly<Record<string, Json>>,
      wire?: GhostLink,
      ghost?: PlacementGhost,
    ): Promise<void> => {
      const tab = owner?.tab ?? activeTab();
      if (!tab) return;
      const visibleGraphId = owner?.graphId ?? currentGraphId(tab);
      const destination =
        p.linkDrop?.destination ??
        p.destination ??
        placementDestination(renderer.getScene(), { x: p.worldX, y: p.worldY });
      const frame =
        destination?.frameId === undefined
          ? undefined
          : renderer
              .getScene()
              .nodes.find((node) => node.id === destination.frameId);
      if (
        destination?.frameId !== undefined &&
        frame?.frame?.graphId !== destination.graphId
      )
        return;
      const graphId = destination?.graphId ?? visibleGraphId;
      const position = {
        x: Math.round(p.worldX - (frame?.frame?.offsetX ?? 0)),
        y: Math.round(p.worldY - (frame?.frame?.offsetY ?? 0)),
      };
      if (entry.type === "__dinkster.reroute") {
        let outcome;
        if (p.splice) {
          outcome = await insertRerouteAt(p.splice);
        } else if (p.linkDrop) {
          const expectedId = tab.store.predictedRerouteId(graphId);
          if (!expectedId) return;
          const invocations = rerouteDropInvocations(
            graphId,
            expectedId,
            { x: Math.round(p.worldX), y: Math.round(p.worldY) },
            p.linkDrop,
          );
          if (invocations.length > 0)
            outcome = await props.app.dispatchEditTo(tab, {
              command: "batch",
              params: { invocations } as unknown as Json,
            });
        } else {
          outcome = await dispatchInsertion(
            tab,
            { command: "reroute.add", params: { graphId, position } },
            destination,
          );
        }
        if (outcome?.ok)
          setRecentNodeTypes((items) =>
            [entry.type, ...items.filter((item) => item !== entry.type)].slice(
              0,
              8,
            ),
          );
        return;
      }
      if (entry?.blueprint !== undefined) {
        void insertBlueprint(
          tab,
          entry.blueprint,
          { ...p, destination, worldX: position.x, worldY: position.y },
          graphId,
          frame,
        );
        return;
      }
      const reg = registry() ?? keptRegistry();
      // Predict through the session so solo and actor-scoped allocation use
      // the same cursor and formatting rules as node.add.
      const expectedId = tab.store.predictedNodeId(graphId);
      if (expectedId === undefined) return;
      const resolve = reg
        ? documentResolver(tab.store.doc, reg.resolve)
        : () => undefined;
      const schema: NodeSchema | undefined =
        entry.schema ?? resolve(entry.type);
      const virtualKind = props.app.virtualNodeKinds.get(entry.type);
      // Registry state can change after the palette opens. Preserve the old
      // unresolved-node fallback rather than turning that narrow race into a
      // silent no-op; only known schemas can contribute defaults or state.
      const values = {
        ...(virtualKind?.defaultValues ??
          (schema ? (initialValuesOf(schema) as Record<string, Json>) : {})),
        ...startValues,
      };
      const dynamic = schema ? initialDynamicStateOf(schema) : {};
      const fileFields =
        schema === undefined ||
        schema.source === "subgraph" ||
        virtualKind !== undefined
          ? []
          : elabInputsOf(
              elaborateInterface(schema, { values, dynamic }),
            ).filter(
              (field) =>
                assetQuickListAllowed(field.spec.widget, field.spec.type) &&
                !Object.hasOwn(startValues ?? {}, valueKeyOf(field)) &&
                (values[valueKeyOf(field)] === undefined ||
                  values[valueKeyOf(field)] === null),
            );
      const historyGroup =
        fileFields.length === 0
          ? undefined
          : { id: `first-files:${graphId}:${expectedId}` };
      const addInvocation = {
        command: "node.add",
        params: {
          graphId,
          type: entry.type,
          ...(virtualKind !== undefined ? { virtual: true } : {}),
          position,
          values,
          ...(Object.keys(dynamic).length > 0 ? { dynamic } : {}),
        },
      };
      // Link-drop pick: insert + connect as ONE batch (one undo step; a
      // rejected connect rolls back the insert, never leaving half).
      const connect =
        p.splice !== undefined && schema !== undefined
          ? linkSpliceInvocations(graphId, expectedId, schema, p.splice)
          : p.linkDrop !== undefined
            ? linkDropInvocations(
                p.linkDrop,
                graphId,
                expectedId,
                schema,
                renderer.getScene(),
                tab.store.doc,
              )
            : [];
      if (p.linkDrop !== undefined && connect.length === 0) return;
      const target = captureLifecycleTarget(tab, visibleGraphId);
      const selectionVersion = selVersion();
      const placedId = placedSceneItemId(
        frame,
        expectedId,
        renderer.getScene(),
      );
      if (p.splice !== undefined && connect.length > 0)
        renderer.setPlacementWire(placedId, { linkId: p.splice.linkId });
      else if (wire !== undefined)
        renderer.setPlacementWire(placedId, wire, ghost);
      try {
        const insertion: CommandInvocation =
          connect.length === 0
            ? addInvocation
            : {
                command: "batch",
                params: {
                  invocations: [addInvocation, ...connect],
                } as unknown as Json,
              };
        const outcome = await dispatchInsertion(
          tab,
          {
            ...insertion,
            ...(historyGroup === undefined ? {} : { historyGroup }),
          },
          destination,
          logGestureRefusal,
        );
        if (outcome.ok)
          setRecentNodeTypes((items) =>
            [entry.type, ...items.filter((item) => item !== entry.type)].slice(
              0,
              8,
            ),
          );
        if (
          outcome.ok &&
          selVersion() === selectionVersion &&
          tab.store.doc.graphs[graphId]?.nodes[expectedId] !== undefined
        ) {
          target.selectNodes([placedId]);
        } else if (!outcome.ok && target.isCurrent()) {
          showGestureRefusal(outcome.diagnostics);
        }
        if (!outcome.ok) renderer.setPlacementWire(placedId, undefined);
        if (!outcome.ok || historyGroup === undefined || !target.isCurrent())
          return;
        const store = tab.store;
        const backend = props.app.backendForTab(tab);
        const principal = backend.connection.principalGeneration.get();
        const project = activeProjectId();
        const mediaKind = fileFields
          .map((field) => field.spec.widget?.kind)
          .find((kind) => kind?.startsWith("media/"));
        const previewKind: NodePreview["kind"] =
          mediaKind === "media/image"
            ? "image"
            : mediaKind === "media/audio"
              ? "audio"
              : mediaKind === "media/video"
                ? "video"
                : undefined;
        const pending = {
          tab,
          graphId,
          nodeId: expectedId,
          keys: fileFields.map(valueKeyOf),
          previewKind,
        };
        const touched = new Set<string>();
        let retired = false;
        const stop = store.document.subscribe((document) => {
          const node = document.graphs[graphId]?.nodes[expectedId];
          if (node === undefined) retired = true;
          for (const key of pending.keys)
            if (node?.values[key] !== values[key]) touched.add(key);
          setReadingFirstFiles((items) =>
            items.map((item) =>
              item.nodeId === expectedId && item.tab === tab
                ? {
                    ...item,
                    keys: item.keys.filter((key) => !touched.has(key)),
                  }
                : item,
            ),
          );
        });
        setReadingFirstFiles((items) => [...items, pending]);
        try {
          const refs = await Promise.all(
            fileFields.map((field) => {
              const spec = field.spec.widget!;
              const accept = Array.isArray(spec.options["accept"])
                ? spec.options["accept"].filter(
                    (item): item is string => typeof item === "string",
                  )
                : [];
              const kind = spec.kind ?? mediaKindForAccept(accept);
              return (
                kind?.startsWith("model/") === true
                  ? firstModelFile(backend.connection, kind)
                  : firstAssetFile(
                      backend.connection,
                      accept,
                      kind,
                      assetSort(),
                    )
              ).catch(() => undefined);
            }),
          );
          if (
            retired ||
            tab.store !== store ||
            !target.isCurrent() ||
            activeProjectId() !== project ||
            props.app.backendForTab(tab) !== backend ||
            backend.connection.principalGeneration.get() !== principal ||
            isReadOnlyTab(tab)
          )
            return;
          const filled = Object.fromEntries(
            fileFields.flatMap((field, index) => {
              const key = valueKeyOf(field),
                ref = refs[index];
              return touched.has(key) || ref === undefined ? [] : [[key, ref]];
            }),
          );
          if (Object.keys(filled).length > 0) {
            await props.app.dispatchEditTo(
              tab,
              {
                command: "node.setValues",
                params: {
                  graphId,
                  nodeId: expectedId,
                  values: filled,
                } as unknown as Json,
                historyGroup: { ...historyGroup, continuation: true },
              },
              () => {},
            );
          }
        } finally {
          stop();
          const hasFile = pending.keys.some((key) => {
            const value =
              store.doc.graphs[graphId]?.nodes[expectedId]?.values[key];
            return value !== undefined && value !== null;
          });
          setReadingFirstFiles((items) =>
            !retired && target.isCurrent() && hasFile
              ? items.map((item) =>
                  item.tab === tab && item.nodeId === expectedId
                    ? { ...item, keys: [] }
                    : item,
                )
              : items.filter(
                  (item) => item.tab !== tab || item.nodeId !== expectedId,
                ),
          );
        }
      } catch (error) {
        renderer.setPlacementWire(placedId, undefined);
        throw error;
      } finally {
        target.dispose();
      }
    };

    commitReplacement = (entry): void => {
      const owner = replacement();
      const plan = replacementPlan(entry);
      const schema = entry.schema;
      if (owner === undefined || plan === undefined || schema === undefined)
        return;
      const { graphId, nodeIds } = owner;
      const tab = props.app.liveTabContinuing(owner.tab.store);
      // Promotion preserves the document but replaces the session and Tab wrapper.
      const valid =
        tab !== undefined &&
        activeTab() === tab &&
        tab.execution === undefined &&
        currentGraphId(tab) === graphId &&
        (tab.store.doc === owner.document ||
          (tab.store !== owner.tab.store &&
            canonicalJson(tab.store.doc as unknown as Json) ===
              canonicalJson(owner.document as unknown as Json))) &&
        palette() === owner.anchor &&
        (viewInstancePath(tab) ?? []).join("/") === owner.pathKey &&
        paletteEntries().some(
          (candidate) =>
            candidate.type === entry.type &&
            candidate.schema !== undefined &&
            placementSchemaKey(candidate.schema) === placementSchemaKey(schema),
        );
      closePalette();
      if (!valid) return;
      const graph = tab.store.doc.graphs[graphId]!;
      const nodeId = tab.store.predictedNodeId(graphId);
      if (nodeId === undefined) return;
      const invocation = replacementSelectionInvocation(
        graph,
        nodeIds,
        schema,
        nodeId,
        { x: owner.anchor.worldX, y: owner.anchor.worldY },
        plan,
      );
      if (invocation === undefined) {
        showGestureRefusal([
          diag(
            "warning",
            "validation",
            "replacement.unstable",
            message("canvas.replacementUnstable"),
          ),
        ]);
        return;
      }
      const target = captureLifecycleTarget(tab, graphId);
      const store = tab.store;
      const selectionVersion = selectionIntentVersion;
      void Promise.resolve(
        props.app.dispatchEditTo(tab, invocation, logGestureRefusal),
      )
        .then((outcome) => {
          if (!outcome.ok) {
            if (target.isCurrent()) showGestureRefusal(outcome.diagnostics);
            return;
          }
          if (
            !target.isCurrent() ||
            tab.store !== store ||
            store.doc !== outcome.doc
          )
            return;
          if (selectionIntentVersion === selectionVersion)
            target.selectNodes([nodeId]);
          const revision = store.revision;
          const wireCount = plan.losses.length + plan.callerLosses.length;
          if (wireCount + plan.rowLosses.length > 0)
            props.app.showTransientStatus(
              message(
                plan.rowLosses.length === 0
                  ? "palette.replace.removed"
                  : wireCount === 0
                    ? "palette.replace.rowsRemoved"
                    : "palette.replace.mixedRemoved",
                {
                  count: wireCount,
                  rows: plan.rowLosses.length,
                },
              ),
              {
                tone: "info",
                action: {
                  label: message("command.edit.undo"),
                  icon: Undo2,
                  onSelect: () => {
                    if (
                      tab.execution === undefined &&
                      tab.store === store &&
                      store.revision === revision &&
                      activeTab() === tab &&
                      currentGraphId(tab) === graphId &&
                      (viewInstancePath(tab) ?? []).join("/") ===
                        owner.pathKey &&
                      store.undo()
                    )
                      controller.setSelection([...nodeIds]);
                  },
                },
              },
            );
        })
        .finally(target.dispose);
    };

    paletteCommit = (entry: PaletteEntry, placement?: PaletteAnchor): void => {
      const p = placement ?? palette();
      if (!p) {
        closePalette();
        return;
      }
      const type = entry.type;
      closePalette();
      // Splices keep their exact position on an existing link. Fresh wire
      // drops share ordinary placement, retaining the connection until click.
      if (!palettePickCommitsImmediately(type, p)) {
        armPaletteEntry(entry, p);
        return;
      }
      void commitPaletteEntry(
        entry,
        p,
        undefined,
        p.linkDrop !== undefined && p.suggestedNode?.type === entry.type
          ? p.suggestedNode.values
          : undefined,
      );
    };

    // Test bridge: perf/interaction specs drive the focused pane directly.
    if (window.__dinksterTest)
      bindFocusedCanvasTestBridge(
        window.__dinksterTest,
        { renderer, controller, setOccurrencePlanner },
        hostFocused,
      );

    const { measure, widgetMeasure } = canvasMeasures(widgetRegistry, () => {
      const tab = activeTab();
      return (
        tab !== undefined &&
        props.app.backendForTab(tab).protocol !== "dinkster"
      );
    });
    const placementGeometryForEntry = (
      entry: PaletteEntry,
    ): PlacementGeometry => {
      if (entry.schema === undefined) {
        return {
          ...canvasPaintTokens.preview.unknownPlacement,
          headerHeight: defaultTokens.headerHeight,
        };
      }
      const { layout } = palettePreviewLayout(
        entry.schema,
        defaultTokens,
        measure,
        widgetMeasure,
      );
      return {
        width: layout.width,
        height: layout.height,
        headerHeight: layout.headerHeight,
      };
    };

    let scene: Scene = {
      graphId: "",
      nodes: [],
      links: [],
      reroutes: [],
      netStubs: [],
      groups: [],
      boundaryNodes: [],
      diagnostics: [],
    };
    buttonSceneNodes = () => scene.nodes;
    clientRectToWorld = (rect) => {
      const canvas = canvasEl.getBoundingClientRect();
      const start = renderer.toWorld(
        rect.left - canvas.left,
        rect.top - canvas.top,
      );
      const end = renderer.toWorld(
        rect.right - canvas.left,
        rect.bottom - canvas.top,
      );
      return {
        x: start.x,
        y: start.y,
        width: end.x - start.x,
        height: end.y - start.y,
      };
    };
    buttonWorldRect = (place, notice) => {
      const node = buttonNodeOf(place);
      if (node === undefined) return undefined;
      if (place.menu)
        return {
          x: node.x,
          y: node.y,
          width: node.layout.width,
          height: node.layout.height,
        };
      const row = node.layout.rows.find(
        (item) => item.kind === "button" && item.buttonId === place.button,
      );
      if (row === undefined) return undefined;
      // A button can be a cell of a Row line; its list and box span the whole line.
      const line = node.layout.rows.filter(
        (item) => item.y === row.y && item.kind !== "ports",
      );
      const left = Math.min(
        ...line.map((item) => ("inset" in item ? item.inset : 0)),
      );
      const right = Math.max(
        ...line.map((item) =>
          "inset" in item
            ? item.inset +
              ("width" in item && item.width !== undefined
                ? item.width
                : node.layout.width - item.inset * 2)
            : node.layout.width,
        ),
      );
      const gap = defaultTokens.rowGeometry.fieldInsetY * 2;
      const notices = buttonNoticeHeights()[node.id];
      const before = !notice
        ? 0
        : line
            .slice(0, line.indexOf(row))
            .reduce(
              (sum, item) =>
                sum +
                (item.kind === "button" &&
                notices?.[item.buttonId] !== undefined
                  ? notices[item.buttonId]! + gap
                  : 0),
              0,
            );
      return {
        x: node.x + left,
        y: node.y + row.y + before,
        width: right - left,
        height: notice
          ? Math.max(...line.map((item) => item.height))
          : row.height,
      };
    };
    buttonFieldBox = (place) => {
      const node = buttonNodeOf(place);
      if (node === undefined) return undefined;
      const tokens = renderer.getDesignTokens();
      const { fieldInsetX, fieldInsetY, portRowHeight } = tokens.rowGeometry;
      const row = place.menu
        ? undefined
        : node.layout.rows.find(
            (item) => item.kind === "button" && item.buttonId === place.button,
          );
      if (!place.menu && row?.kind !== "button") return undefined;
      const line =
        row?.kind === "button"
          ? {
              x: node.x + row.inset,
              y: node.y + row.y,
              width: row.width ?? node.layout.width - row.inset * 2,
              height: row.height,
            }
          : {
              x: node.x + fieldInsetX,
              y: node.y + node.layout.height + 4,
              width: node.layout.width - fieldInsetX * 2,
              height: portRowHeight,
            };
      return {
        rect: {
          x: line.x,
          y: line.y + fieldInsetY,
          width: line.width,
          height: line.height - fieldInsetY * 2,
        },
        look: tokens.nodeLook,
        nodeTop: node.y,
        nodeBottom: node.y + node.layout.height,
        nodeLeft: node.x,
        nodeRight: node.x + node.layout.width,
        ...(row === undefined
          ? {}
          : { sideEdges: rowSideEdges(node.layout.rows, row) }),
      };
    };
    function refreshButtonPaint(tab: Tab | undefined): void {
      const paint: Record<string, Record<string, ButtonPaint>> = {};
      if (tab !== undefined) {
        const states = buttonPresses.states();
        for (const node of scene.nodes) {
          for (const row of node.layout.rows) {
            if (row.kind !== "button") continue;
            const place = buttonPlaceOf(tab, node.id, row.buttonId);
            const busy = states.get(buttonKey(place))?.busy;
            const item: ButtonPaint | undefined =
              busy !== undefined
                ? { kind: "busy", text: busy }
                : buttonAvailabilityOf(place).enabled
                  ? undefined
                  : { kind: "off" };
            if (item !== undefined)
              (paint[node.id] ??= {})[row.buttonId] = item;
          }
        }
      }
      renderer.setButtonPaint(paint satisfies ButtonPaintMap);
    }
    createEffect(() => {
      buttonPresses.states();
      const tab = activeTab();
      untrack(() => refreshButtonPaint(tab));
    });
    let pressedWithBoxes: readonly ButtonState[] = [];
    const rememberButtonBoxes = (event: PointerEvent): void => {
      pressedWithBoxes = [...buttonPresses.states().values()];
      const notices = (event.target as Element)?.closest?.(
        '[data-testid="edit-conversion-note"]',
      )
        ? []
        : props.app.conversionNotices.get().filter((notice) => {
            if (!notice.refused || notice.tab.id !== activeTab()?.id)
              return false;
            const rect = buttonScreenRect({
              ...notice,
              button: "",
              menu: true,
            });
            return (
              rect === undefined ||
              event.clientX < rect.x ||
              event.clientX > rect.x + rect.width ||
              event.clientY < rect.y ||
              event.clientY > rect.y + rect.height
            );
          });
      props.app.dismissConversionNotices(notices);
    };
    const dismissButtonBoxes = (): void => {
      // Keep the pressed rows still until the gesture has used its hit, and keep its new result.
      buttonPresses.dismissBoxes(pressedWithBoxes);
      pressedWithBoxes = [];
    };
    window.addEventListener("pointerdown", rememberButtonBoxes, {
      capture: true,
    });
    window.addEventListener("pointerup", dismissButtonBoxes);
    onCleanup(() => {
      window.removeEventListener("pointerdown", rememberButtonBoxes, {
        capture: true,
      });
      window.removeEventListener("pointerup", dismissButtonBoxes);
    });

    let cancelProblemFieldOpen: (() => void) | undefined;
    onCleanup(() => cancelProblemFieldOpen?.());
    problemBoxHost = {
      owner: () => {
        const tab = activeTab();
        return tab === undefined
          ? undefined
          : JSON.stringify([
              tab.id,
              tab.store.doc.lineage,
              currentGraphId(tab),
              viewInstancePath(tab),
            ]);
      },
      place: (nodeId) => {
        const node = renderer
          .getScene()
          .nodes.find((candidate) => candidate.id === nodeId);
        return node === undefined
          ? undefined
          : problemBoxPlacement(
              node,
              renderer.getNodeBadgeLayout(node),
              renderer.getViewport(),
              canvasEl.clientWidth,
              detailMinScale(),
            );
      },
      lines: (nodeId, runLevel) => {
        const node = renderer
          .getScene()
          .nodes.find((candidate) => candidate.id === nodeId);
        const tab = activeTab();
        if (node === undefined || tab === undefined) return [];
        if (runLevel === "blocked") {
          const reason = blockedByNode().get(nodeId);
          return reason === undefined
            ? []
            : [
                {
                  key: "blocked",
                  kind: "warning",
                  message: reason,
                  actions: [],
                },
              ];
        }
        if (runLevel !== undefined) {
          const exec = props.app.executionForTab(tab);
          if (
            exec === undefined ||
            (runLevel === "error"
              ? dismissedErrorNodes().get(exec.key)?.has(nodeId)
              : dismissedLogTabs()
                  .get(exec.key)
                  ?.has(`${nodeId}\u0000${runLevel}`))
          )
            return [];
          return runtimeProblemBoxLines(
            nodeErrors(nodeId),
            runLogsByNode().get(nodeId) ?? [],
            runLevel,
            node.isSubgraph ? [] : problemBoxRows(node),
          );
        }
        // A runtime cause belongs to the run's own Error tab, not this box.
        const problems = (nodeProblems[nodeId] ?? []).filter(
          (line) =>
            !(
              (runErrorsByNode().has(nodeId) || lastRunNodes.has(nodeId)) &&
              line.diagnostic.origin === "runtime"
            ),
        );
        return problemBoxLines(
          problems,
          problemBoxRows(node),
          (row) => {
            const port = row.startsWith(outputRowKey(""))
              ? row.slice(outputRowKey("").length)
              : row;
            return (
              node.layout.pins.find((pin) => pin.portId === port)?.label ?? port
            );
          },
          (line) => {
            const compilerMessage = compilerProblemMessage(
              line.diagnostic,
              tab.store.doc,
              props.app.registryForTab(tab),
            );
            if (compilerMessage !== undefined) return compilerMessage;
            // Field checks name their place for Problems; the box names the row itself.
            const place =
              line.row === undefined ? undefined : `${nodeId}.${line.row}: `;
            const text = line.diagnostic.message;
            return place !== undefined && text.startsWith(place)
              ? text.slice(place.length)
              : text;
          },
          {
            document: tab.store.doc,
            resolve:
              props.app.registryForTab(tab)?.resolve ?? (() => undefined),
            readOnly: isReadOnlyTab(tab),
            occurrence: {
              instancePath: (viewInstancePath(tab) ?? []).map(asNodeId),
              node: asNodeId(nodeId),
            },
          },
        ).map((line): ProblemBoxLine => {
          const fix =
            line.problem === undefined
              ? undefined
              : props.app.problemFixes.forProblem(tab, line.problem.diagnostic);
          return fix === undefined ? line : { ...line, key: fix.key, fix };
        });
      },
      title: (nodeId) =>
        renderer.getScene().nodes.find((candidate) => candidate.id === nodeId)
          ?.layout.title ?? nodeId,
      highlightRow: (highlight) => renderer.setProblemRowHighlight(highlight),
      editField: (nodeId, row, missingAssetDigest) => {
        cancelProblemFieldOpen?.();
        const tab = activeTab();
        const node = renderer
          .getScene()
          .nodes.find((candidate) => candidate.id === nodeId);
        if (!tab || !node || refuseFrozenEdit()) return;
        const graphId = currentGraphId(tab);
        const store = tab.store;
        const path = JSON.stringify(viewInstancePath(tab));
        let cancelled = false;
        let unsubscribe: (() => void) | undefined;
        const cancel = (): void => {
          cancelled = true;
          unsubscribe?.();
          if (cancelProblemFieldOpen === cancel)
            cancelProblemFieldOpen = undefined;
        };
        cancelProblemFieldOpen = cancel;
        void (async () => {
          // Edit field is the user asking for the row: a minimized node opens
          // and the folded section holding the row unfolds; the value is not changed.
          if (node.layout.minimized === true) {
            await props.app.dispatchTo(tab, {
              command: "view.setNodeCollapsed",
              params: { graphId, nodeIds: [nodeId], collapsed: false },
            });
          }
          const item = node.elaborated?.items.find(
            (item) =>
              (item.kind === "input" &&
                (item.spec.id === row || item.address.port === row)) ||
              (item.kind === "editor" && item.id === row),
          );
          const folded = renderer
            .getScene()
            .nodes.find((candidate) => candidate.id === nodeId)
            ?.layout.pins.find(
              (pin) => pin.portId === row && pin.collapsedSection !== undefined,
            )?.collapsedSection;
          const sections =
            item?.boxes ??
            (item?.kind === "input" && item.spec.section !== undefined
              ? [item.spec.section]
              : item?.kind === "editor" && item.section !== undefined
                ? [item.section]
                : folded === undefined
                  ? []
                  : [folded]);
          for (const sectionId of sections) {
            if (
              activeTab() !== tab ||
              tab.store !== store ||
              currentGraphId(tab) !== graphId
            )
              return;
            const closed = renderer
              .getScene()
              .nodes.find((candidate) => candidate.id === nodeId)
              ?.layout.boxes?.some((box) => box.id === sectionId && box.closed);
            if (closed)
              await props.app.dispatchTo(tab, {
                command: "view.setSectionCollapsed",
                params: { graphId, nodeId, sectionId, collapsed: false },
              });
          }
          const document = store.doc;
          const openShownField = (): void => {
            if (cancelled) return;
            if (
              activeTab() !== tab ||
              tab.store !== store ||
              store.doc !== document ||
              currentGraphId(tab) !== graphId ||
              JSON.stringify(viewInstancePath(tab)) !== path
            ) {
              cancel();
              return;
            }
            const shown = renderer
              .getScene()
              .nodes.find((candidate) => candidate.id === nodeId);
            const field = shown?.layout.rows.find(
              (candidate) =>
                candidate.kind === "widget" &&
                (candidate.valueKey === row || candidate.inputId === row),
            );
            if (!shown || field?.kind !== "widget") return;
            cancel();
            controller.setSelection([nodeId]);
            const inNode = IN_NODE_EDITORS[field.viewId] !== undefined;
            // An Edit field action reveals its editor; it never toggles the value or closes an open editor.
            if (field.viewId !== "core.toggle" && !(inNode && field.unfolded)) {
              openWidgetEditor(
                {
                  kind: "widget",
                  node: shown,
                  row: field,
                  x: shown.x + field.inset,
                  y: shown.y + field.y,
                  width: shown.layout.width - field.inset * 2,
                  height: field.height,
                  localX: 0,
                  localY: 0,
                },
                missingAssetDigest,
              );
            }
            if (inNode || field.viewId === "core.toggle")
              focusEditorRow({ nodeId, valueKey: field.valueKey });
          };
          // Unfolding updates the document before its worker-built scene arrives.
          if (cancelled) return;
          unsubscribe = renderer.onSceneReplaced(() =>
            queueMicrotask(openShownField),
          );
          queueMicrotask(openShownField);
        })();
      },
    };
    let sceneKey = "";
    const transferredFrozenViews = new Set<string>();
    let sceneBuildInput: Parameters<typeof buildScene>[0] | undefined;
    let sceneBuildContext:
      | {
          readonly document: WorkflowDocument;
          readonly sourceDocument: WorkflowDocument;
          readonly graphNodes: ReadonlyMap<
            string,
            NonNullable<WorkflowDocument["graphs"][string]>["nodes"][string]
          >;
          readonly key: string;
          readonly pathKey: string;
          readonly locale: string;
          readonly registry: ReturnType<AppState["registryForTab"]>;
          readonly extensionsGeneration: number;
          readonly extensionRevision: number;
          readonly seedControllerEnabled: boolean;
          readonly plannerAvailable: boolean;
          readonly recordedAutomatic: ExecutionState["automaticValues"];
          readonly countEstimates: ReturnType<typeof lastRunListCounts>;
          readonly countFallback: ReturnType<typeof lastRunListCountChoices>;
          readonly inputFactsExecution: ExecutionState | undefined;
          readonly lookups: LookupClient | undefined;
          readonly lookupGeneration: number;
          readonly keptNumberRows: ReadonlySet<string>;
          readonly buttonNoticeHeights: ReturnType<typeof buttonNoticeHeights>;
          readonly fieldStatus: ReturnType<typeof assetFieldStatusHeights>;
          readonly editorControls:
            | Readonly<Record<string, Readonly<Record<string, number>>>>
            | undefined;
        }
      | undefined;
    // A frozen tab's run records what its automatic fields used; the record
    // arrives with the finished job, after the snapshot's first scene.
    const frozenAutomatic = createMemo(() => {
      executions();
      const tab = activeTab();
      return tab?.execution === undefined
        ? undefined
        : props.app.executionForTab(tab)?.automaticValues;
    });
    let sceneViewportOwner:
      | { readonly tabId: string; readonly graphId: string }
      | undefined;
    let fitPendingScene = false;
    let pendingViewport:
      | {
          readonly tabId: string;
          readonly graphId: string;
          readonly viewport: ReturnType<CanvasRenderer["getViewport"]>;
        }
      | undefined;
    let viewportPause: ReturnType<typeof setTimeout> | undefined;
    const flushViewport = (): void => {
      if (viewportPause !== undefined) clearTimeout(viewportPause);
      viewportPause = undefined;
      const pending = pendingViewport;
      pendingViewport = undefined;
      if (pending)
        untrack(() =>
          props.app.setGraphViewport(
            pending.tabId,
            pending.graphId,
            pending.viewport,
          ),
        );
    };
    const unregisterViewportFlusher =
      props.app.registerTabViewFlusher(flushViewport);
    const unsubscribeTabViewport = renderer.onViewportChange((viewport) => {
      if (!sceneViewportOwner) return;
      if (!compensatingDockResize) fitPendingScene = false;
      pendingViewport = { ...sceneViewportOwner, viewport: { ...viewport } };
      if (viewportPause !== undefined) clearTimeout(viewportPause);
      viewportPause = setTimeout(() => {
        flushViewport();
        showLookups();
      }, 100);
    });

    // The scene rebuilds when the active backend's lookup client holds new answers.
    const [lookupTick, setLookupTick] = createSolidSignal(0);
    createEffect(() => {
      backendsTick();
      const tab = activeTab();
      if (tab === undefined) return;
      const unsubscribe = props.app
        .backendForTab(tab)
        .lookupGeneration.subscribe(() => setLookupTick((tick) => tick + 1));
      onCleanup(unsubscribe);
    });

    const keptNumberRows = createMemo(
      () => {
        docTick();
        lookupTick();
        registry();
        adjustmentNotices();
        const tab = activeTab();
        return new Set(
          tab === undefined
            ? []
            : props.app
                .scanTabProblemFixes(tab, tab.store.doc, { keptOnly: true })
                .flatMap((fix) =>
                  fix.kind === "number"
                    ? [
                        JSON.stringify([
                          fix.part.graphId,
                          fix.part.instancePath ?? [],
                          fix.part.nodeId,
                          fix.valueKey,
                        ]),
                      ]
                    : [],
                ),
        );
      },
      undefined,
      {
        equals: (a, b) =>
          a.size === b.size && [...a].every((key) => b.has(key)),
      },
    );
    const numberIsKept = (
      nodeId: string,
      valueKey: string,
      graphId = currentGraphId(activeTab()!),
      path = viewInstancePath(activeTab()!) ?? [],
    ): boolean =>
      keptNumberRows().has(JSON.stringify([graphId, path, nodeId, valueKey]));

    let workflowScenes: readonly { scene: Scene; path: readonly string[] }[] =
      [];
    let workflowSceneOwner: string | undefined;
    let workflowSceneGeneration = 0;
    let workflowSceneNonCurrent:
      | {
          readonly sources: readonly unknown[];
          readonly nonCurrentViews: ReadonlyMap<string, unknown>;
          readonly ready: boolean;
        }
      | undefined;
    const nonCurrentRequestsByTab = new WeakMap<
      Tab,
      {
        readonly sources: readonly unknown[];
        readonly nonCurrentViews: ReadonlyMap<string, unknown>;
        readonly input: WorkflowScenesInput;
        readonly signature: string;
      }
    >();
    let workflowSceneCurrent:
      | { readonly scene: Scene; readonly path: readonly string[] }
      | undefined;
    let publishWorkflowScenes: (() => void) | undefined;
    const workflowSceneWorker = new WorkflowViewWorker(
      () => {
        throw new Error("Off-screen pictures run on the workflow thread");
      },
      buildWorkflowScenes,
      () => untrack(() => publishWorkflowScenes?.()),
      {
        receiveResult: receiveWorkflowScenes,
        thread: {
          pool: props.app.workflowThreads,
          kind: "scenes",
          priority: WORKFLOW_PRIORITY_OTHER_SCENES,
        },
      },
    );
    const [displayedSceneTick, setDisplayedSceneTick] = createSolidSignal(0);
    const displayedSceneWorker = new WorkflowViewWorker(
      () => {
        throw new Error("Displayed pictures run on the workflow thread");
      },
      buildWorkflowScenes,
      () => setDisplayedSceneTick((tick) => tick + 1),
      {
        immediate: true,
        receiveResult: receiveWorkflowScenes,
        thread: {
          pool: props.app.workflowThreads,
          kind: "scenes",
          priority: WORKFLOW_PRIORITY_DISPLAYED_SCENE,
        },
      },
    );
    const displayedRequestsByTab = new WeakMap<
      Tab,
      {
        readonly sources: readonly unknown[];
        readonly input: WorkflowScenesInput;
        readonly signature: string;
      }
    >();
    let recordedScene:
      | {
          readonly source: Scene;
          readonly records: ExecutionState["automaticValues"];
          readonly artifact: ExecutionState["artifact"];
          readonly pathKey: string;
          readonly result: Scene;
        }
      | undefined;
    let displayedScenePending = false;
    displayedSceneTypes = (sockets) =>
      displayedSceneWorker.ask(
        "displayed",
        { sockets },
        activeTab()?.store.doc.lineage,
      ) as ReturnType<NonNullable<typeof displayedSceneTypes>>;
    onCleanup(() => {
      workflowSceneWorker.dispose();
      displayedSceneWorker.dispose();
    });

    // Scene: rebuilt when the tab, graph stack, document, or schemas change.
    createEffect(() => {
      displayedSceneTick();
      docTick(); // track document + graph-stack changes
      const currentLocale = locale().tag;
      const focusRequest = diagnosticFocus();
      const reg = registry();
      const shown = reg ?? keptRegistry();
      const waitingForCatalog = catalogPending();
      const tab = activeTab();
      flushPresentationWaiters();
      if (!tab) return;
      const doc = tab.store.doc;
      const focusPlan =
        focusRequest?.tab === tab
          ? diagnosticFocusPlan(
              doc,
              focusRequest.anchor,
              focusRequest.portInstancePath,
            )
          : undefined;
      if (focusRequest?.tab === tab && !focusPlan)
        props.app.diagnosticFocus.set(undefined);
      if (
        focusPlan &&
        (tab.graphStack.get().length !== focusPlan.graphStack.length ||
          tab.graphStack
            .get()
            .some((id, index) => id !== focusPlan.graphStack[index]) ||
          tab.instancePath.get().length !== focusPlan.instancePath.length ||
          tab.instancePath
            .get()
            .some((id, index) => id !== focusPlan.instancePath[index]))
      )
        restoreNavigation(tab, focusPlan.graphStack, focusPlan.instancePath);
      const graphId = currentGraphId(tab);
      setStack(tab.graphStack.get());
      const path = viewInstancePath(tab) ?? [];
      const key = `${tab.id}:${graphId}`;
      const pathKey = path.join("/");
      const continuesFrozenView =
        tab.replacesFrozenTabId !== undefined &&
        !transferredFrozenViews.has(tab.id) &&
        sceneKey === `${tab.replacesFrozenTabId}:${graphId}`;
      if (
        sceneViewportOwner?.tabId !== tab.id ||
        sceneViewportOwner.graphId !== graphId
      ) {
        // Only the first visit inherits the frozen view, even if its scene is still pending when it is left.
        const previousTab = tabs().find(
          (candidate) => candidate.id === sceneViewportOwner?.tabId,
        );
        if (previousTab?.replacesFrozenTabId !== undefined)
          transferredFrozenViews.add(previousTab.id);
        flushViewport();
        sceneViewportOwner = { tabId: tab.id, graphId };
        const saved = props.app.graphViewport(tab.id, graphId);
        fitPendingScene = !continuesFrozenView && saved === undefined;
        if (!continuesFrozenView && saved !== undefined)
          renderer.setViewport(saved);
      }
      const measurements = editorMeasurements();
      const editorControls =
        measurements.scope === `${key}:${pathKey}`
          ? measurements.controls
          : undefined;
      const extensionsGeneration = props.app.extensions.changed.get();
      const seedControllerEnabled = props.app.settings.get<boolean>(
        "features.seedController.enabled",
      );
      const occurrenceOwner =
        path.length === 0
          ? undefined
          : {
              instancePath: path.slice(0, -1).map(asNodeId),
              node: asNodeId(path[path.length - 1]!),
            };
      const plannerAvailable =
        occurrenceOwner !== undefined && occurrencePlanner() !== undefined;
      const recordedAutomatic = frozenAutomatic();
      const countEstimates = lastRunCounts();
      const countFallback = lastRunCountFallback();
      executions();
      const execution = isReadOnlyTab(tab)
        ? undefined
        : props.app.executionForTab(tab);
      const inputFactsExecution =
        execution?.status === "completed" ? execution : undefined;
      // A read-only view calls no lookups.
      const lookupBackend = !isReadOnlyTab(tab)
        ? props.app.backendForTab(tab)
        : undefined;
      const lookups = lookupBackend?.lookups;
      lookupTick();
      const lookupGeneration = lookupBackend?.lookupGeneration.get() ?? 0;
      const lookupAnswers =
        lookups === undefined ? undefined : lookupAnswersOf(lookups);
      const fileFacts = lookupBackend?.fileFacts.displayRead;
      const currentExtensionRevision = props.app.extensionRevision.get();
      const previousBuild = sceneBuildContext;
      const keptRows = keptNumberRows();
      const noticeHeights = buttonNoticeHeights();
      const fieldStatus = assetFieldStatusHeights();
      const graphNodes = new Map(
        Object.entries(doc.graphs[graphId]?.nodes ?? {}),
      );
      const canReuseScene =
        previousBuild !== undefined &&
        previousBuild.key === key &&
        previousBuild.pathKey === pathKey &&
        previousBuild.locale === currentLocale &&
        previousBuild.registry === shown &&
        previousBuild.extensionsGeneration === extensionsGeneration &&
        previousBuild.extensionRevision === currentExtensionRevision &&
        previousBuild.seedControllerEnabled === seedControllerEnabled &&
        previousBuild.plannerAvailable === plannerAvailable &&
        previousBuild.recordedAutomatic === recordedAutomatic &&
        previousBuild.countEstimates === countEstimates &&
        previousBuild.countFallback === countFallback &&
        previousBuild.inputFactsExecution === inputFactsExecution &&
        previousBuild.lookups === lookups &&
        previousBuild.lookupGeneration === lookupGeneration &&
        previousBuild.keptNumberRows === keptRows &&
        previousBuild.buttonNoticeHeights === noticeHeights &&
        previousBuild.fieldStatus === fieldStatus &&
        previousBuild.editorControls === editorControls;
      const canReusePositions =
        canReuseScene &&
        previousBuild.graphNodes.size === graphNodes.size &&
        [...previousBuild.graphNodes].every(
          ([id, node]) => graphNodes.get(id) === node,
        );
      const repositioned = canReusePositions
        ? updateSceneNodePositions(scene, previousBuild.document, doc, graphId)
        : undefined;
      const values = widgetRegistry();
      const read = ({
        method,
        args,
      }: import("./workflow-view-worker.js").ViewRead): unknown => {
        if (method === "measure")
          return measure(...(args as Parameters<typeof measure>));
        if (method === "widgetMeasure")
          return widgetMeasure(...(args as Parameters<typeof widgetMeasure>));
        if (method === "representations")
          return widgetMeasure.representations?.(
            ...(args as Parameters<
              NonNullable<WidgetMeasure["representations"]>
            >),
          );
        if (method === "unavailable")
          return widgetMeasure.unavailable?.(
            ...(args as Parameters<NonNullable<WidgetMeasure["unavailable"]>>),
          );
        if (method === "lookup")
          return lookupAnswers?.(
            ...(args as Parameters<NonNullable<typeof lookupAnswers>>),
          );
        if (method === "file") return fileFacts?.(args[0] as string);
        if (method === "listCount") {
          const [instancePath, node, port] = args as [
            readonly import("@dinkster/core").NodeId[],
            import("@dinkster/core").NodeId,
            string,
          ];
          return countEstimates?.[occurrenceKey({ instancePath, node })]?.[
            port
          ];
        }
        if (method === "input")
          return props.app.recordedInputFactsForTab(
            tab,
            ...(args as [
              string,
              string,
              string,
              ReturnType<AppState["inputFactsForTab"]>,
            ]),
          );
        if (method === "virtual") {
          const [node] = args as [NodeData];
          return props.app.virtualNodeKinds.get(node.type)?.render(node);
        }
        if (method === "problem") {
          const [id, into, row, value] = args as [
            string,
            readonly string[],
            StoredValueRow,
            Json | undefined,
          ];
          return (
            !keptRows.has(
              JSON.stringify([id, into, row.nodeId, row.valueKey]),
            ) &&
            storedValueProblems(values, id, row, value).some(
              (d) => d.severity !== "info",
            )
          );
        }
      };
      const schemas = usedSchemasForDocument(
        doc,
        (type) => props.app.virtualNodeSchema(type) ?? shown?.schemas.get(type),
      );
      // What widget sizes depend on. While it is the same, a worker may keep pictures it built, which ask for no sizes.
      const widgetMeasureKey = `${extensionsGeneration}:${currentExtensionRevision}:${currentLocale}:${props.app.backendForTab(tab).protocol !== "dinkster"}`;
      const built =
        repositioned ??
        (() => {
          props.app.extensionRevision.get();
          const resolve = documentResolver(
            doc,
            Object.assign(
              (type: string) =>
                props.app.virtualNodeSchema(type) ?? shown?.resolve(type),
              {
                typeDisplayNames: shown?.typeDisplayNames,
                typeAcceptance: () => shown?.resolve.typeAcceptance?.(),
              },
            ),
          );
          const valueRegistry = widgetRegistry();
          sceneBuildInput = {
            document: doc,
            seedControllerEnabled,
            buttonNoticeHeights: noticeHeights,
            fieldStatus,
            ...(lookupAnswers === undefined ? {} : { lookupAnswers }),
            ...(fileFacts === undefined ? {} : { fileFacts }),
            ...(tab.execution === undefined
              ? {}
              : {
                  listCountChoices:
                    props.app.executionForTab(tab)?.artifact
                      ?.listCountChoices ?? {},
                }),
            ...(countFallback === undefined
              ? {}
              : { listCountFallback: countFallback }),
            ...(countEstimates === undefined
              ? {}
              : {
                  listCountEstimateOf: (instancePath, node, port) =>
                    countEstimates[occurrenceKey({ instancePath, node })]?.[
                      port
                    ],
                }),
            ...(lookupBackend === undefined
              ? {}
              : {
                  inputFacts: (
                    graphId: string,
                    nodeId: string,
                    inputId: string,
                  ) =>
                    props.app.inputFactsForTab(
                      tab,
                      graphId,
                      nodeId,
                      inputId,
                      true,
                    ),
                }),
            graphId,
            resolve,
            schemasPending: reg === undefined,
            ...(shown?.unreadableNodes === undefined
              ? {}
              : {
                  missingNodeTitles: new Map(
                    [...shown.unreadableNodes].map(([type, node]) => [
                      type,
                      node.displayName ?? message("executionLog.field.node"),
                    ]),
                  ),
                }),
            // A hidden row shows while its stored value has a problem, as Problems lists it.
            storedValueProblem: (row, value) =>
              !numberIsKept(row.nodeId, row.valueKey) &&
              storedValueProblems(valueRegistry, graphId, row, value).some(
                (d) => d.severity !== "info",
              ),
            renderVirtualNode: (node) =>
              props.app.virtualNodeKinds.get(node.type)?.render(node),
            tokens: {
              ...defaultTokens,
              typeDisplayNames: shown?.typeDisplayNames,
            },
            measure,
            widgetMeasure,
            ...(editorControls === undefined ? {} : { editorControls }),
            ...(occurrenceOwner !== undefined
              ? {
                  occurrence: { owner: occurrenceOwner, plannerAvailable },
                }
              : {}),
          };
          const sources = [
            tab.store,
            doc,
            key,
            pathKey,
            currentLocale,
            shown,
            extensionsGeneration,
            currentExtensionRevision,
            seedControllerEnabled,
            plannerAvailable,
            recordedAutomatic,
            countEstimates,
            countFallback,
            inputFactsExecution,
            lookups,
            lookupGeneration,
            keptRows,
            noticeHeights,
            fieldStatus,
            editorControls,
            reg === undefined,
            widgetMeasureKey,
            waitingForCatalog,
          ];
          let displayedRequest = displayedRequestsByTab.get(tab);
          // Session promotion can replace the store with an identical document.
          // Its pending picture remains valid only when every rendering input agrees.
          if (
            displayedRequest !== undefined &&
            tab.store !== displayedRequest.sources[0] &&
            sources.every(
              (source, index) =>
                index < 2 || source === displayedRequest!.sources[index],
            ) &&
            jsonSameValue(
              doc as unknown as Json,
              displayedRequest.input.document as unknown as Json,
            )
          ) {
            displayedRequest = { ...displayedRequest, sources };
            displayedRequestsByTab.set(tab, displayedRequest);
          }
          if (
            displayedRequest === undefined ||
            sources.some(
              (source, index) => source !== displayedRequest!.sources[index],
            )
          ) {
            displayedRequest = {
              sources,
              signature: String(++workflowSceneGeneration),
              input: {
                document: doc,
                schemas,
                typeDisplayNames: shown?.typeDisplayNames,
                typeAcceptance: shown?.resolve.typeAcceptance?.(),
                locale: currentLocale,
                seedControllerEnabled,
                schemasPending: reg === undefined,
                live: lookupBackend !== undefined,
                recordedInputFacts: inputFactsExecution?.artifact !== undefined,
                recordedOutputs: inputFactsExecution?.outputs,
                lookupGeneration,
                catalogPending: waitingForCatalog,
                widgetMeasureKey,
                ...(tab.execution === undefined
                  ? {}
                  : {
                      listCountChoices:
                        props.app.executionForTab(tab)?.artifact
                          ?.listCountChoices ?? {},
                    }),
                ...(countFallback === undefined
                  ? {}
                  : { listCountFallback: countFallback }),
                onlyCurrent: true,
                current: {
                  graphId,
                  path,
                  presentation: {
                    buttonNoticeHeights: noticeHeights,
                    fieldStatus,
                    ...(editorControls === undefined ? {} : { editorControls }),
                    ...(sceneBuildInput.missingNodeTitles === undefined
                      ? {}
                      : {
                          missingNodeTitles: sceneBuildInput.missingNodeTitles,
                        }),
                    ...(sceneBuildInput.occurrence === undefined
                      ? {}
                      : { occurrence: sceneBuildInput.occurrence }),
                  },
                },
              },
            };
            displayedRequestsByTab.set(tab, displayedRequest);
          }
          const snapshot = displayedSceneWorker.snapshot(
            "displayed",
            displayedRequest.input,
            displayedRequest.signature,
            read,
          );
          if (snapshot.pending) return undefined;
          const fresh = snapshot.result?.[0]?.scene;
          if (fresh === undefined) return undefined;
          if (recordedAutomatic === undefined) {
            recordedScene = undefined;
            return fresh;
          }
          const execution = untrack(() => props.app.executionForTab(tab));
          if (
            recordedScene?.source !== fresh ||
            recordedScene.records !== recordedAutomatic ||
            recordedScene.artifact !== execution?.artifact ||
            recordedScene.pathKey !== pathKey
          ) {
            recordedScene = {
              source: fresh,
              records: recordedAutomatic,
              artifact: execution?.artifact,
              pathKey,
              result: withRecordedAutomaticValues(fresh, execution, path),
            };
          }
          return recordedScene.result;
        })();
      if (built === undefined) {
        if (previousBuild?.key === key && previousBuild.pathKey === pathKey) {
          displayedScenePending = true;
        } else if (
          !continuesFrozenView &&
          (scene.graphId !== graphId ||
            scene.nodes.length > 0 ||
            scene.boundaryNodes.length > 0)
        ) {
          displayedScenePending = false;
          scene = {
            graphId,
            nodes: [],
            links: [],
            reroutes: [],
            netStubs: [],
            groups: [],
            boundaryNodes: [],
            diagnostics: [],
          };
          renderer.setScene(scene);
          controller.setSelectionOwner(key);
          setEditor(undefined);
          setMenu(undefined);
          setControllerMenu(undefined);
          setRowFocus(undefined);
          hideCanvasTooltips();
          setSceneVersion((version) => version + 1);
        }
        renderer.setScenePending(displayedScenePending);
        return;
      }
      displayedScenePending = false;
      renderer.setScenePending(false);
      if (sceneBuildInput !== undefined) {
        const captured = sceneBuildInput;
        retainFrameSceneInput(built, () => ({
          ...captured,
          occurrenceView: occurrenceDynamicView(
            doc,
            captured.resolve,
            path,
            path.length === 0 ? graphId : doc.root,
          ),
        }));
      }
      workflowSceneCurrent = { scene: built, path };
      workflowScenes = [
        workflowSceneCurrent,
        ...(workflowSceneOwner === tab.id
          ? workflowScenes.filter(
              (old) =>
                old.scene.graphId !== graphId ||
                JSON.stringify(old.path) !== JSON.stringify(path),
            )
          : []),
      ];
      workflowSceneOwner = tab.id;
      const nonCurrentSources = [
        tab.id,
        doc.root,
        doc.graphs,
        graphId,
        JSON.stringify(path),
        shown,
        currentLocale,
        seedControllerEnabled,
        reg === undefined,
        lookupBackend,
        lookupGeneration,
        keptRows,
        waitingForCatalog,
        inputFactsExecution,
        widgetMeasureKey,
      ];
      const nonCurrentViews = new Map(
        Object.entries(doc.view.graphs).filter(([id]) => id !== graphId),
      );
      const sameNonCurrent =
        workflowSceneNonCurrent !== undefined &&
        nonCurrentSources.every(
          (source, index) => source === workflowSceneNonCurrent!.sources[index],
        ) &&
        nonCurrentViews.size === workflowSceneNonCurrent.nonCurrentViews.size &&
        [...nonCurrentViews].every(
          ([id, view]) =>
            workflowSceneNonCurrent!.nonCurrentViews.get(id) === view,
        );
      const hasNonCurrentGraphs =
        Object.keys(doc.graphs).some((id) => id !== graphId) || path.length > 0;
      if (!hasNonCurrentGraphs) {
        workflowSceneNonCurrent = {
          sources: nonCurrentSources,
          nonCurrentViews,
          ready: true,
        };
        publishWorkflowScenes = undefined;
        if (workflowScenes.length > 1) {
          workflowSceneGeneration += 1;
          workflowScenes = [workflowSceneCurrent];
          if (!refreshSceneDiagnostics(tab)) refreshOverlaysForOtherScenes(tab);
        }
      } else if (!sameNonCurrent) {
        const state = {
          sources: nonCurrentSources,
          nonCurrentViews,
          ready: false,
        };
        workflowSceneNonCurrent = state;
        let remembered = nonCurrentRequestsByTab.get(tab);
        const matchesRemembered =
          remembered !== undefined &&
          nonCurrentSources.every(
            (source, index) => source === remembered!.sources[index],
          ) &&
          nonCurrentViews.size === remembered.nonCurrentViews.size &&
          [...nonCurrentViews].every(
            ([id, view]) => remembered!.nonCurrentViews.get(id) === view,
          );
        if (!matchesRemembered) {
          remembered = {
            sources: nonCurrentSources,
            nonCurrentViews,
            input: {
              document: doc,
              schemas,
              typeDisplayNames: shown?.typeDisplayNames,
              typeAcceptance: shown?.resolve.typeAcceptance?.(),
              locale: currentLocale,
              seedControllerEnabled,
              schemasPending: reg === undefined,
              catalogPending: waitingForCatalog,
              recordedInputFacts: inputFactsExecution?.artifact !== undefined,
              recordedOutputs: inputFactsExecution?.outputs,
              lookupGeneration,
              widgetMeasureKey,
              current: { graphId, path },
              live: lookupBackend !== undefined,
            },
            signature: String(++workflowSceneGeneration),
          };
          nonCurrentRequestsByTab.set(tab, remembered);
        }
        const { input, signature } = remembered!;
        const initial = workflowSceneWorker.snapshot(
          "workflow",
          input,
          signature,
          read,
        );
        if (!initial.pending && initial.result !== undefined) {
          state.ready = true;
          publishWorkflowScenes = undefined;
          workflowScenes = [
            workflowSceneCurrent,
            ...initial.result.filter(
              (entry) =>
                entry.scene.graphId !== workflowSceneCurrent!.scene.graphId ||
                JSON.stringify(entry.path) !==
                  JSON.stringify(workflowSceneCurrent!.path),
            ),
          ];
          if (!refreshSceneDiagnostics(tab)) refreshOverlaysForOtherScenes(tab);
        } else {
          publishWorkflowScenes = () => {
            if (workflowSceneNonCurrent !== state) return;
            const snapshot = workflowSceneWorker.snapshot(
              "workflow",
              input,
              signature,
              read,
            );
            const currentTab = activeTab();
            // Tab metadata can change while its store and scene inputs stay current.
            if (
              snapshot.pending ||
              snapshot.result === undefined ||
              currentTab?.store !== tab.store ||
              !sameExecutionDocument(currentTab.store.doc, doc)
            )
              return;
            state.ready = true;
            const current = workflowSceneCurrent ?? { scene: built, path };
            workflowScenes = [
              current,
              ...snapshot.result.filter(
                (entry) =>
                  entry.scene.graphId !== current.scene.graphId ||
                  JSON.stringify(entry.path) !== JSON.stringify(current.path),
              ),
            ];
            if (!refreshSceneDiagnostics(currentTab))
              refreshOverlaysForOtherScenes(currentTab);
          };
        }
      }
      const graphView = doc.view.graphs[graphId];
      sceneBuildContext = {
        sourceDocument: doc,
        document: {
          ...doc,
          view: {
            ...doc.view,
            graphs: {
              ...doc.view.graphs,
              ...(graphView === undefined
                ? {}
                : {
                    [graphId]: {
                      ...graphView,
                      nodes: Object.fromEntries(
                        Object.entries(graphView.nodes).map(([id, node]) => [
                          id,
                          { ...node },
                        ]),
                      ),
                    },
                  }),
            },
          },
        },
        graphNodes,
        key,
        pathKey,
        locale: currentLocale,
        registry: shown,
        extensionsGeneration,
        extensionRevision: currentExtensionRevision,
        seedControllerEnabled,
        plannerAvailable,
        recordedAutomatic,
        countEstimates,
        countFallback,
        inputFactsExecution,
        lookups,
        lookupGeneration,
        keptNumberRows: keptRows,
        buttonNoticeHeights: noticeHeights,
        fieldStatus,
        editorControls,
      };
      // The worker decoder preserves unchanged scene objects. Keep them
      // installed without walking their fields or firing replacement listeners.
      if (tab.replacesFrozenTabId !== undefined)
        transferredFrozenViews.add(tab.id);
      const keptSelection = continuesFrozenView
        ? ([
            controller.getSelection(),
            controller.getLinkSelection(),
            controller.getRerouteSelection(),
            controller.getGroupSelection(),
            controller.getNetViewSelection(),
          ] as const)
        : undefined;
      const replaced = key !== sceneKey || scene !== built;
      if (replaced) {
        scene = built;
        renderer.setScene(
          scene,
          previousBuild?.key === key &&
            previousBuild.pathKey === pathKey &&
            previousBuild.registry === shown,
        );
        setSceneVersion((version) => version + 1);
        controller.setSelectionOwner(key);
        if (keptSelection) controller.setSelection(...keptSelection);
        // A document op replaces the scene but not remote gesture state.
        // Re-project the current actors directly, without an empty teardown.
        untrack(refreshPresenceProjection);
        hideCanvasTooltips();
        // A background rebuild (an execution tick, a collaboration patch)
        // produces no pointer event, so re-resolve hover at the stationary
        // pointer: whatever it still rests on gets its hover state and
        // tooltip back instead of waiting for the next real move.
        // Untracked: hover announcement reads reactive app state.
        untrack(() => controller.refreshHover());
        untrack(showFocusedWireTooltip);
      }
      untrack(showLookups);
      // Overlays anchor to scene nodes, so they must be reassembled against
      // the scene that was JUST installed. Sibling-effect ordering is not
      // something Solid guarantees, so the rebuild calls the helper directly
      // (untracked: the scene effect must not subscribe to overlay signals).
      untrack(() => refreshSceneOverlays(tab));
      untrack(() => assetFieldImports.reconcile());
      untrack(() => refreshButtonPaint(tab));
      if (replaced) setSceneVersion((version) => version + 1);
      // Solver + widget-value diagnostics are derived per-build; replace
      // (never append) so the Problems panel reflects the CURRENT graph
      // state and clears when the condition (a stale DynamicSlot
      // specialization, an out-of-range stored value) goes away. Widget
      // validation runs AFTER refreshSceneOverlays so companion-driven rows
      // are excluded against this build's sources, not the previous one's.
      untrack(() => refreshSceneDiagnostics(tab));
      // Undo/redo/delete may have removed selected items - but only a scene
      // replacement can. An unchanged scene invalidates nothing, and pruning
      // republishes the whole interaction overlay, which would drop an
      // in-flight drag's ghost noodle.
      if (replaced) {
        // Removing replaced nodes is not a new selection by the user.
        pruningSelection = true;
        try {
          controller.pruneSelection();
        } finally {
          pruningSelection = false;
        }
      }
      // Keep an editor through a non-document rebuild or equivalent workspace
      // session swap while its input row still has the same write contract.
      // ASSET staging may also survive document changes. Untracked: the scene
      // effect must not subscribe to the editor signal.
      const ed = untrack(editor);
      // An extension gate flip can remove or reshape the editor's widget kind
      // without touching the document, so a non-ASSET draft must not outlive
      // one; ASSET is a built-in kind whose anchor check compares the row
      // contract directly, so registry churn cannot invalidate it.
      const documentUnchanged =
        ed !== undefined &&
        tabDocumentUnchanged(ed.tab, editorDocumentRevision, tab) &&
        editorExtensionsGeneration === extensionsGeneration;
      // A subgraph's Inputs panel carries field rows too, edited like a node's.
      const fieldNodes = [
        ...scene.nodes,
        ...scene.boundaryNodes.flatMap(
          (bnode) => boundaryFieldNode(bnode) ?? [],
        ),
      ];
      const editorTarget = ed?.target.kind === "input" ? ed.target : undefined;
      const editorNode =
        editorTarget?.kind === "input"
          ? fieldNodes.find((node) => node.id === editorTarget.nodeId)
          : undefined;
      const editorRow = editorNode?.layout.rows.find(
        (row) =>
          row.kind === "widget" && row.valueKey === editorTarget?.valueKey,
      );
      const editorDriven =
        editorNode !== undefined &&
        editorRow?.kind === "widget" &&
        rowIsDriven(editorNode.id, editorRow);
      if (
        widgetEditorAnchorAlive(
          ed,
          fieldNodes,
          tab.id,
          graphId,
          reg?.mergeableTypes,
          documentUnchanged,
        ) &&
        !editorDriven &&
        inRowValueKept(ed, tab.store.doc) &&
        (ed?.viewId !== "core.multiSelect" || ed.tab.store === tab.store)
      ) {
        // A workspace promotion replaces the Tab wrapper. Rebind in place so
        // the keyed editor keeps its draft and commits to the live store.
        ed!.tab = tab;
        editorDocumentRevision = tab.store.revision;
        editorExtensionsGeneration = extensionsGeneration;
      } else {
        // A successful commit can invalidate its own draft before dispatch
        // returns. Restore focus here without reviving the disposed editor.
        const restoreFocus =
          ed !== undefined &&
          ed.tab.id === tab.id &&
          ed.graphId === graphId &&
          untrack(hostFocused) &&
          editorRestoresCanvasFocus(ed) &&
          (document.activeElement === document.body ||
            Boolean(
              canvasEl.parentElement
                ?.querySelector(".widget-popover-layer")
                ?.contains(document.activeElement),
            ));
        setEditor(undefined);
        if (
          ed?.target.kind === "input" &&
          ed.tab.id === tab.id &&
          ed.graphId === graphId
        ) {
          const target = ed.target;
          const node = fieldNodes.find((item) => item.id === target.nodeId);
          const row = node?.layout.rows.find(
            (item) =>
              item.kind === "widget" && item.valueKey === target.valueKey,
          );
          if (
            node !== undefined &&
            row?.kind === "widget" &&
            !row.inert &&
            (row.readOnly || row.disabled || editorDriven)
          ) {
            setRowFocus({
              ...rowFocusAt(tab, node, row),
              ...(editorDriven
                ? {
                    cancellation: message("fieldSide.wiredEdit"),
                  }
                : {}),
            });
          }
        }
        if (restoreFocus)
          queueMicrotask(() => {
            if (
              untrack(editor) === undefined &&
              document.activeElement === document.body
            )
              canvasEl.focus();
          });
      }
      // The focused row follows the rebuilt scene, and goes when its row does.
      const focus = untrack(rowFocus);
      if (focus !== undefined) {
        const node = fieldNodes.find((item) => item.id === focus.nodeId);
        if (focus.button !== undefined) {
          const row = node?.layout.rows.find(
            (item) =>
              item.kind === "button" && item.buttonId === focus.button!.id,
          );
          setRowFocus(
            node === undefined ||
              row?.kind !== "button" ||
              focus.tabId !== tab.id ||
              focus.graphId !== graphId
              ? undefined
              : buttonFocusAt(tab, node, row),
          );
        } else {
          const row = node?.layout.rows.find(
            (item) =>
              item.kind === "widget" && item.valueKey === focus.valueKey,
          );
          setRowFocus(
            node === undefined ||
              row?.kind !== "widget" ||
              row.inert ||
              focus.tabId !== tab.id ||
              focus.graphId !== graphId
              ? undefined
              : {
                  ...rowFocusAt(tab, node, row),
                  ...(focus.markOnly ? { markOnly: true } : {}),
                  ...(focus.tooltipOnly ? { tooltipOnly: true } : {}),
                  ...(focus.note === undefined ? {} : { note: focus.note }),
                  ...(focus.cancellation === undefined ||
                  !rowIsDriven(node.id, row)
                    ? {}
                    : { cancellation: focus.cancellation }),
                },
          );
        }
      }
      const openMenu = untrack(menu);
      // Navigation owns menu lifetime; accepted edits do not dismiss a later menu.
      // Invoked commands validate their targets against the current document.
      if (
        openMenu !== undefined &&
        openMenu.tab.id === tab.id &&
        openMenu.graphId === graphId &&
        openMenu.pathKey === path.join("/")
      ) {
        if (openMenu.tab !== tab) {
          // The keyed menu must not remount: its retiring focusout would close
          // the equivalent replacement before the user can invoke it.
          openMenu.tab = tab;
        }
      } else setMenu(undefined);
      const linkMenu = untrack(linkDoubleClickMenu);
      if (
        previousBuild?.key !== key ||
        previousBuild.pathKey !== pathKey ||
        (linkMenu !== undefined && !linkMenu.valid())
      )
        setLinkDoubleClickMenu(undefined);
      const openController = untrack(controllerMenu);
      if (openController !== undefined) {
        const anchorAlive =
          openController.tab.id === tab.id &&
          fieldNodes.some((node) =>
            node.layout.rows.some(
              (row) =>
                row.kind === "widget" &&
                row.controllerMode !== undefined &&
                !row.readOnly &&
                !row.disabled &&
                (row.familyOwner?.graphId ?? graphId) ===
                  openController.graphId &&
                (row.familyOwner?.nodeId ?? node.id) ===
                  openController.nodeId &&
                (row.familyOwner?.valueKey ?? row.valueKey) ===
                  openController.inputId,
            ),
          );
        if (!anchorAlive) setControllerMenu(undefined);
        else if (openController.tab !== tab)
          setControllerMenu({ ...openController, tab });
      }

      if (key !== sceneKey) {
        sceneKey = key;
        if (continuesFrozenView)
          props.app.setGraphViewport(tab.id, graphId, renderer.getViewport());
        // A camera change made while the scene was building belongs to the person, not the worker.
        else if (fitPendingScene) renderer.fitToScene();
        fitPendingScene = false;
      }
      if (
        focusPlan &&
        graphId === focusPlan.graphStack[focusPlan.graphStack.length - 1]
      ) {
        const node = scene.nodes.find(
          (candidate) => candidate.id === focusPlan.nodeId,
        );
        const link = scene.links.find(
          (candidate) => candidate.id === focusPlan.linkId,
        );
        if (node) {
          controller.setSelection([node.id]);
          setRowFocus(undefined);
          if (focusRequest?.focusRow !== undefined) {
            focusEditorRow(
              { nodeId: node.id, valueKey: focusRequest.focusRow },
              { markOnly: true },
            );
          }
          const field = focusRequest?.openField;
          if (field !== undefined && hostFocused()) {
            const snapshot = tab.store.doc;
            queueMicrotask(() => {
              if (
                canvasEl.isConnected &&
                activeTab() === tab &&
                tab.store.doc === snapshot &&
                currentGraphId(tab) === graphId &&
                props.app.diagnosticFocus.get() === undefined
              )
                problemBoxHost?.editField(node.id, field);
            });
          }
          const input = focusRequest?.openAssetInput;
          const row =
            input === undefined
              ? undefined
              : node.layout.rows.find(
                  (candidate) =>
                    candidate.kind === "widget" && candidate.valueKey === input,
                );
          if (input !== undefined && hostFocused()) {
            const snapshot = tab.store.doc;
            queueMicrotask(() => {
              if (
                !canvasEl.isConnected ||
                activeTab() !== tab ||
                tab.store.doc !== snapshot ||
                currentGraphId(tab) !== graphId ||
                props.app.diagnosticFocus.get() !== undefined
              )
                return;
              if (
                row?.kind !== "widget" ||
                (!isAssetWidgetInput({ widget: row.spec }) &&
                  row.secret !== true) ||
                isReadOnlyTab(tab) ||
                rowIsDriven(node.id, row)
              ) {
                reportGestureRefusal([
                  diag(
                    "warning",
                    "validation",
                    "asset.replacement.unavailable",
                    message("problems.assetReplacementUnavailable"),
                  ),
                ]);
                return;
              }
              openWidgetEditor(
                {
                  kind: "widget",
                  node,
                  row,
                  x: node.x + row.inset,
                  y: node.y + row.y,
                  width: node.layout.width - row.inset * 2,
                  height: row.height,
                  localX: 0,
                  localY: 0,
                },
                focusRequest?.missingAssetDigest,
              );
            });
          }
          const focusedViewport = viewportCenteredOnNode(
            renderer.getViewport(),
            {
              x: node.x,
              y: node.y,
              width: node.layout.width,
              height: node.layout.height,
            },
            { width: canvasEl.clientWidth, height: canvasEl.clientHeight },
          );
          if (focusRequest?.openConversionReview) {
            camera.cancel();
            renderer.setViewport(focusedViewport);
            const snapshot = tab.store.doc;
            queueMicrotask(() => {
              if (
                !canvasEl.isConnected ||
                activeTab() !== tab ||
                tab.store.doc !== snapshot ||
                currentGraphId(tab) !== graphId ||
                props.app.diagnosticFocus.get() !== undefined
              )
                return;
              const painted = paintedNodeFor(node.id);
              const rect =
                painted &&
                renderer
                  .getNodeBadgeLayout(painted)
                  .find((entry) => entry.badge.id === "core.conversionReview");
              if (rect === undefined) return;
              closeProblemBox();
              const vp = renderer.getViewport();
              setBadgePopover({
                lifetime: {},
                owner: JSON.stringify([
                  tab.id,
                  tab.store.doc.lineage,
                  graphId,
                  viewInstancePath(tab),
                ]),
                x: rect.x * vp.scale + vp.x,
                y: (rect.y + rect.height) * vp.scale + vp.y + 6,
                nodeId: node.id,
                badge: rect.badge,
              });
            });
          } else camera.animateTo(focusedViewport);
          // Show on canvas opens the node's box with the picked problem's
          // line highlighted, once this rebuild has projected its problems.
          const picked = focusRequest?.diagnostic;
          if (
            picked !== undefined &&
            input === undefined &&
            field === undefined &&
            !focusRequest?.openConversionReview
          ) {
            queueMicrotask(() => {
              if (activeTab() !== tab || currentGraphId(tab) !== graphId)
                return;
              openProblemBox(
                node.id,
                (line) =>
                  line.problem?.diagnostic === picked ||
                  (line.problem?.diagnostic.code === picked.code &&
                    line.problem.diagnostic.message === picked.message),
                picked.origin === "runtime" ? "error" : undefined,
              );
            });
          }
        } else if (link) {
          controller.setSelection([], [link.id]);
          camera.animateTo(
            viewportCenteredOnNode(
              renderer.getViewport(),
              {
                x: (link.x1 + link.x2) / 2,
                y: (link.y1 + link.y2) / 2,
                width: 0,
                height: 0,
              },
              { width: canvasEl.clientWidth, height: canvasEl.clientHeight },
            ),
          );
        }
        if (props.app.diagnosticFocus.get() === focusRequest)
          props.app.diagnosticFocus.set(undefined);
      }
      flushPresentationWaiters();
    });

    // Link/net-driven static inputs of the CURRENT graph (source of the
    // renderer's companion display). Also consulted by openWidgetEditor:
    // a driven input's widget is read-only - the wire decides its value,
    // and the dormant stored value must survive untouched underneath.
    let companionInputs: CompanionSourceMap = new Map();
    let previewOwner: string | undefined;
    const executedPreviews = new Map<
      string,
      { type: string; source: PreviewSource; preview: NodePreview }
    >();
    const emptyCompanionSchemas = new Map<string, NodeSchema>();
    let companionDisplays: CompanionMap = {};
    let regionMetadataFor: SceneOverlayModel["regionMetadataFor"] = () =>
      undefined;
    // The last run's automatic fields that used their default, derived with
    // the overlays from the tab's latest run against the installed scene.
    let lastRunAutomatic: readonly Diagnostic[] = [];
    let lastRunAutomaticKey = "[]";
    // What the wires bring, before a row's own rules, such as dropping a
    // color's opacity, decide what it shows.
    let arrivingCompanions: CompanionMap = {};

    /**
     * Widget-value diagnostics: stored values validated through the SAME
     * WidgetKind contract the editors use, so a document that arrives with
     * an out-of-range INT, an unknown COMBO option, or an invalid save
     * target surfaces in Problems without anyone opening an editor. Scope
     * rules: only STORED values are checked (schema defaults are the schema
     * author's contract, not the document's), selector rows carry dynamic
     * state instead of node.values, and link/net-driven rows display a
     * derived value that never executes from the stored one.
     */
    // Each diagnostic refers to its field's value key, so the shared problem
    // projection outlines that row.
    const widgetValueDiagnostics = (
      scene: Scene,
      path: readonly string[],
      companionInputs: CompanionSourceMap,
      managed: readonly Diagnostic[],
    ): Diagnostic[] => {
      const out: Diagnostic[] = [];
      const numberProblems = managed.filter(
        (problem) =>
          problem.code === "automatic.numberOutsideLimits" &&
          problem.refs?.[0]?.graphId === scene.graphId &&
          JSON.stringify(problem.anchor?.occurrence?.instancePath ?? []) ===
            JSON.stringify(path),
      );
      for (const node of scene.nodes) {
        out.push(
          ...unavailableFieldProblems(widgetRegistry(), scene.graphId, node),
        );
        for (const row of node.fieldRows ?? node.layout.rows) {
          if (row.kind !== "widget" || row.selector !== undefined) continue;
          if (
            companionInputs.get(node.id)?.has(row.valueKey) ||
            numberIsKept(node.id, row.valueKey, scene.graphId, path)
          )
            continue;
          const problem = numberProblems.find(
            (candidate) =>
              candidate.refs?.[0]?.nodeId === node.id &&
              candidate.refs[0].valueKey === row.valueKey,
          );
          if (problem !== undefined) {
            out.push(problem);
          } else {
            out.push(
              ...storedValueProblems(
                widgetRegistry(),
                scene.graphId,
                {
                  nodeId: node.id,
                  nodeTitle: node.layout.title,
                  label: row.label,
                  inputId: row.inputId,
                  valueKey: row.valueKey,
                  spec: row.spec,
                  ...(row.derivedValue === undefined
                    ? {}
                    : { derivedValue: row.derivedValue }),
                },
                node.node.values[row.valueKey],
              ),
            );
          }
        }
      }
      return out;
    };

    // What the last refresh of the diagnostics and of the overlays read from the comparison compile and the would-run
    // projection. Both answer more than once after an edit; a refresh for an answer that changed none of these is skipped.
    const NOT_READ = Symbol("not read");
    let availabilityRead: unknown = NOT_READ;
    let closureRead: unknown = NOT_READ;
    let liveRead: unknown = NOT_READ;
    let compileReadsTab: Tab | undefined;
    let residentMetadata:
      | {
          readonly scenes: typeof workflowScenes;
          readonly registry: unknown;
          readonly has: boolean;
        }
      | undefined;
    const noAvailabilityDiagnostics: readonly Diagnostic[] = [];
    const availabilityDiagnosticsFor = (
      tab: Tab,
    ): readonly Diagnostic[] | undefined => {
      if (isReadOnlyTab(tab)) return noAvailabilityDiagnostics;
      const reg = props.app.registryForTab(tab);
      if (
        residentMetadata?.scenes !== workflowScenes ||
        residentMetadata.registry !== reg
      ) {
        residentMetadata = {
          scenes: workflowScenes,
          registry: reg,
          has: workflowScenes.some(({ scene }) =>
            scene.nodes.some(({ node }) => {
              const schema = reg?.resolve(node.type);
              return (
                node.type.startsWith("#") ||
                schema?.residentAffinity !== undefined ||
                schema?.unavailableReason !== undefined
              );
            }),
          ),
        };
      }
      return residentMetadata.has
        ? props.app.previewAvailabilityDiagnostics(tab)
        : noAvailabilityDiagnostics;
    };
    const wouldRunFor = (
      tab: Tab,
    ): ReturnType<AppState["scopeClosureCached"]> =>
      isReadOnlyTab(tab) ? undefined : props.app.scopeClosureCached(tab);
    const liveCompileFor = (
      tab: Tab,
    ): ReturnType<AppState["previewComparisonCompile"]> =>
      isReadOnlyTab(tab) ||
      props.app.executionForTab(tab)?.artifact === undefined
        ? undefined
        : props.app.previewComparisonCompile(tab);
    const compileReadsUnchanged = (tab: Tab): boolean =>
      compileReadsTab === tab &&
      availabilityRead === availabilityDiagnosticsFor(tab) &&
      closureRead === wouldRunFor(tab) &&
      liveRead === liveCompileFor(tab);

    function refreshSceneDiagnostics(tab: Tab): boolean {
      availabilityRead = NOT_READ;
      if (
        workflowSceneOwner !== tab.id ||
        displayedScenePending ||
        workflowSceneNonCurrent?.ready === false ||
        props.app.workflowCatalogPending(tab)
      )
        return false;
      const availabilityDiags = availabilityDiagnosticsFor(tab);
      availabilityRead = availabilityDiags;
      if (availabilityDiags === undefined) return false;
      const managed = isReadOnlyTab(tab)
        ? []
        : props.app.problemFixes.diagnostics(tab);
      const diagnostics = [
        ...workflowScenes.flatMap(({ scene, path }) =>
          diagnosticsForScene(tab, scene, path, managed),
        ),
        ...availabilityDiags,
        ...lastRunAutomatic,
      ];
      retainPageValue(diagnosticsKey(tab), {
        document: tab.store.doc,
        diagnostics,
      });
      const changed =
        canonicalJson(untrack(instanceDiagnostics)) !==
        canonicalJson(diagnostics);
      batch(() => {
        if (changed) setInstanceDiagnostics(diagnostics);
        setDiagnosticsKnown(true);
      });
      return changed;
    }

    function diagnosticsForScene(
      tab: Tab,
      scene: Scene,
      instancePath: readonly string[],
      managed: readonly Diagnostic[],
    ): readonly Diagnostic[] {
      // Projected children are checked in their own occurrence scenes.
      scene = {
        ...scene,
        nodes: scene.nodes.filter((node) => node.source === undefined),
      };
      const reg = props.app.registryForTab(tab);
      const companionInputs = props.app.problemFixes.companionInputs(
        tab,
        scene.graphId,
        instancePath,
      );
      const widgetDiags = widgetValueDiagnostics(
        scene,
        instancePath,
        companionInputs,
        managed,
      );
      // A node's declared rules are checked as the user edits, so a failed
      // one is listed before the run is queued, under the same workflow
      // origin compile gives it. A rule whose check reads exactly one field
      // is that field's problem: its ref names the field, so the problem
      // projection outlines that row.
      const managedRules = managed.filter(
        (problem) =>
          problem.code === "node.rule.failed" &&
          problem.refs?.[0]?.graphId === scene.graphId &&
          JSON.stringify(problem.anchor?.occurrence?.instancePath ?? []) ===
            JSON.stringify(instancePath),
      );
      const ruleDiags = scene.nodes.flatMap(({ node, elaborated }) =>
        (elaborated?.diagnostics ?? [])
          .filter((d) => d.code === "node.rule.failed")
          .map(
            (d): Diagnostic =>
              managedRules.find(
                (problem) =>
                  problem.refs?.[0]?.nodeId === node.id &&
                  problem.data?.["rule"] === d.data?.["rule"],
              ) ?? {
                ...d,
                origin: "compile",
                message: `${node.title || reg?.resolve(node.type)?.displayName || node.type}: ${d.message}`,
                refs: ruleProblemRefs(d, scene.graphId, node.id),
                data: { ...d.data, nodeMessage: d.message },
              },
          ),
      );
      const folders = mountFacts()["SAVE_TARGET"];
      const readyFolders =
        folders !== null && typeof folders === "object" && "ready" in folders
          ? folders.ready
          : undefined;
      const mountDiags =
        isReadOnlyTab(tab) ||
        !mountsKnown() ||
        mountReadFailed() ||
        !Array.isArray(readyFolders)
          ? []
          : scene.nodes.flatMap((node) =>
              node.layout.rows.flatMap((row): Diagnostic[] => {
                if (
                  row.kind !== "widget" ||
                  row.viewId !== "core.mount" ||
                  companionInputs.get(node.id)?.has(row.valueKey)
                )
                  return [];
                const name =
                  row.derivedValue ??
                  node.node.values[row.valueKey] ??
                  effectiveWidgetDefault(row.spec);
                if (
                  typeof name !== "string" ||
                  name === "" ||
                  readyFolders.includes(name)
                )
                  return [];
                const text = message("mountWidget.missingWarning", {
                  name,
                  engine: props.app.backendForTab(tab).label,
                });
                return [
                  diag(
                    "warning",
                    "validation",
                    "mount.unavailable",
                    `${node.layout.title}: ${text}`,
                    {
                      refs: [
                        {
                          graphId: scene.graphId,
                          nodeId: node.id,
                          portId: row.inputId,
                          valueKey: row.valueKey,
                          direction: "input",
                        },
                      ],
                      anchor: {
                        occurrence: {
                          instancePath: instancePath.map(asNodeId),
                          node: asNodeId(node.id),
                        },
                      },
                      data: { input: row.valueKey, nodeMessage: text },
                    },
                  ),
                ];
              }),
            );
      const secretDiags = isReadOnlyTab(tab)
        ? []
        : scene.nodes.flatMap((node) =>
            (node.fieldRows ?? node.layout.rows).flatMap(
              (row): Diagnostic[] => {
                if (
                  row.kind !== "widget" ||
                  row.secret !== true ||
                  row.optional === true
                )
                  return [];
                const name =
                  row.derivedValue ??
                  node.node.values[row.valueKey] ??
                  effectiveWidgetDefault(row.spec);
                if (typeof name === "string" && secretFacts()[name] === true)
                  return [];
                return [
                  diag(
                    "error",
                    "validation",
                    "secret.required.missing",
                    typeof name === "string" && name !== ""
                      ? message("secretWidget.required", { name })
                      : message("secretWidget.unnamedMissing"),
                    {
                      refs: [
                        {
                          graphId: scene.graphId,
                          nodeId: node.id,
                          portId: row.inputId,
                          valueKey: row.valueKey,
                          direction: "input",
                        },
                      ],
                      anchor: {
                        occurrence: {
                          instancePath: instancePath.map(asNodeId),
                          node: asNodeId(node.id),
                        },
                      },
                      data: { input: row.valueKey },
                    },
                  ),
                ];
              },
            ),
          );
      const emptyFolderDiags = isReadOnlyTab(tab)
        ? []
        : scene.nodes.flatMap(({ node, layout }): Diagnostic[] => {
            if (
              node.type !== "dinkster.image.load_images" ||
              node.dynamic?.load_as?.selected !== "batch"
            )
              return [];
            if (
              companionInputs.get(node.id)?.has("place") ||
              companionInputs.get(node.id)?.has("start") ||
              companionInputs.get(node.id)?.has("include_subfolders")
            )
              return [];
            const place = node.values.place;
            if (typeof place !== "string") return [];
            const count = (
              node.values.include_subfolders === true
                ? recursiveImagePlaceCounts()
                : imagePlaceCounts()
            )[place];
            const start = node.values.start ?? 0;
            if (
              typeof count !== "number" ||
              typeof start !== "number" ||
              count > start
            )
              return [];
            const text = message("assets.place.emptyBatch");
            return [
              diag(
                "error",
                "validation",
                "image.folder.empty",
                `${layout.title}: ${text}`,
                {
                  refs: [
                    {
                      graphId: scene.graphId,
                      nodeId: node.id,
                      portId: "place",
                      valueKey: "place",
                      direction: "input",
                    },
                  ],
                  data: { input: "place", nodeMessage: text },
                },
              ),
            ];
          });
      const batchCountDiags = isReadOnlyTab(tab)
        ? []
        : scene.nodes.flatMap(({ node, layout }): Diagnostic[] => {
            if (
              node.type !== "dinkster.image.pick_from_batch" ||
              node.dynamic?.pick?.selected !== "random"
            )
              return [];
            const incoming = companionInputs.get(node.id);
            const held = (key: string): unknown => {
              const source = incoming?.get(key);
              return source === undefined
                ? node.values[key]
                : source.kind === "literal"
                  ? (parseTypedLiteralWire(source.value)?.value ?? source.value)
                  : undefined;
            };
            if (
              held("skip_missing") === true ||
              (incoming?.has("skip_missing") &&
                held("skip_missing") === undefined)
            )
              return [];
            const count =
              held("pick.count") ??
              (incoming?.has("pick.count") ? undefined : 1);
            const size = props.app.inputFactsForTab(
              tab,
              scene.graphId,
              node.id,
              "batch",
              true,
            )?.frames;
            if (
              typeof count !== "number" ||
              size === undefined ||
              count <= size
            )
              return [];
            const text = message("assets.batch.tooManyItems", { count, size });
            return [
              diag(
                "error",
                "validation",
                "image.batch.count",
                `${layout.title}: ${text}`,
                {
                  refs: [
                    {
                      graphId: scene.graphId,
                      nodeId: node.id,
                      portId: "pick.count",
                      valueKey: "pick.count",
                      direction: "input",
                    },
                  ],
                  data: { input: "pick.count", nodeMessage: text },
                },
              ),
            ];
          });
      return [
        ...scene.diagnostics,
        ...widgetDiags,
        ...ruleDiags,
        ...mountDiags,
        ...secretDiags,
        ...emptyFolderDiags,
        ...batchCountDiags,
      ].map((diagnostic) => {
        const node =
          diagnostic.anchor?.port?.node ?? diagnostic.refs?.[0]?.nodeId;
        return node !== undefined && diagnostic.anchor?.occurrence === undefined
          ? {
              ...diagnostic,
              anchor: {
                ...diagnostic.anchor,
                occurrence: {
                  instancePath: instancePath.map(asNodeId),
                  node: asNodeId(node),
                },
              },
            }
          : diagnostic;
      });
    }

    createEffect(
      on(
        comparisonCompilesChanged,
        () => {
          const tab = activeTab();
          if (tab)
            untrack(() => {
              if (!compileReadsUnchanged(tab) && !refreshSceneDiagnostics(tab))
                refreshSceneOverlays(tab);
            });
        },
        { defer: true },
      ),
    );
    createEffect(
      on(
        backendsTick,
        () => {
          const tab = activeTab();
          if (tab)
            untrack(() => {
              if (!refreshSceneDiagnostics(tab)) refreshSceneOverlays(tab);
            });
        },
        { defer: true },
      ),
    );
    createEffect(
      on(
        secretFacts,
        () => {
          const tab = activeTab();
          if (tab) untrack(() => refreshSceneDiagnostics(tab));
        },
        { defer: true },
      ),
    );

    createEffect(
      on(
        () => [
          mountFacts(),
          mountsKnown(),
          mountReadFailed(),
          imagePlaceCounts(),
          recursiveImagePlaceCounts(),
        ],
        () => {
          const tab = activeTab();
          if (tab) untrack(() => refreshSceneDiagnostics(tab));
        },
        { defer: true },
      ),
    );

    createEffect(
      on(
        problemFixesChanged,
        () => {
          const tab = activeTab();
          if (tab)
            untrack(() => {
              if (!refreshSceneDiagnostics(tab)) refreshSceneOverlays(tab);
            });
        },
        { defer: true },
      ),
    );

    // Execution state + badges: frozen tabs pin their execution, live tabs
    // track the lineage's latest. Derivation lives in scene-overlays.ts
    // (framework-free); this helper gathers the inputs, derives one model,
    // and installs it. A plain (non-reactive) function so it can be invoked
    // from two places: the reactive effect below (execution/preview/backend
    // changes) and directly after a scene rebuild - the model anchors
    // states/badges/previews to scene nodes, so it must always see the scene
    // that is actually installed in the renderer.
    const displayCompanionWorker = new WorkflowViewWorker(
      () => {
        throw new Error("Display companions run on the workflow thread");
      },
      displayCompanionSources,
      () => untrack(() => refreshSceneOverlays(activeTab())),
      {
        executionOnly: true,
        thread: {
          pool: props.app.workflowThreads,
          kind: "displayCompanion",
          priority: WORKFLOW_PRIORITY_READERS,
        },
      },
    );
    onCleanup(() => displayCompanionWorker.dispose());
    /** The fields of every picture that the last run could not work out and gave their default. */
    const lastRunAutomaticNow = (
      tab: Tab,
    ): {
      readonly lastRun: readonly Diagnostic[];
      readonly lastRunKey: string;
    } => {
      const execution = props.app.executionForTab(tab);
      const lastRun = isReadOnlyTab(tab)
        ? []
        : workflowScenes.flatMap(({ scene, path }) =>
            lastRunAutomaticDiagnostics({
              scene,
              execution,
              instancePath: path,
            }).map((diagnostic) => {
              const port = diagnostic.anchor?.port;
              return port === undefined
                ? diagnostic
                : {
                    ...diagnostic,
                    anchor: {
                      ...diagnostic.anchor,
                      occurrence: {
                        instancePath: path.map(asNodeId),
                        node: port.node,
                      },
                    },
                    refs: [
                      {
                        graphId: scene.graphId,
                        nodeId: port.node,
                        portId: port.port,
                      },
                    ],
                  };
            }),
          );
      return { lastRun, lastRunKey: canonicalJson(lastRun) };
    };
    /**
     * After the pictures of the graphs not on screen are replaced: the overlays read those pictures only for what the
     * last run could not work out, so while that is the same and the overlays stand for this tab, they stand.
     */
    const refreshOverlaysForOtherScenes = (tab: Tab): void => {
      if (
        compileReadsTab === tab &&
        closureRead !== NOT_READ &&
        lastRunAutomaticNow(tab).lastRunKey === lastRunAutomaticKey
      )
        return;
      refreshSceneOverlays(tab);
    };
    function refreshSceneOverlays(tab: Tab | undefined): void {
      closureRead = liveRead = NOT_READ;
      compileReadsTab = tab;
      if (
        tab !== undefined &&
        displayedScenePending &&
        sceneBuildContext?.key === `${tab.id}:${currentGraphId(tab)}`
      )
        return;
      if (!tab) {
        displayCompanionWorker.dispose();
        executedPreviews.clear();
        previewOwner = undefined;
        setBadgePopover(undefined);
        renderer.setInactiveNodes(undefined);
        companionInputs = new Map();
        companionDisplays = {};
        regionMetadataFor = () => undefined;
        arrivingCompanions = {};
        setWidgetA11yTargets([]);
        setPreviewA11yTargets([]);
        setSemanticSource(undefined);
        setMediaPreviews([]);
        setValuePreviews([]);
        setEditorSpaces([]);
        setPaintedNodeOrder([]);
        setOutputImagePreviews([]);
        setOutputPages((current) => (current.size === 0 ? current : new Map()));
        setOutputViewerKey(undefined);
        renderer.setCompanions({});
        setEditorSummaries({});
        renderer.setBadges({});
        renderer.setNodeDecorations({});
        minimap.setStates({});
        minimap.paint();
        return;
      }
      const boundExec = props.app.executionForTab(tab);
      const gid = currentGraphId(tab);
      const { lastRun, lastRunKey } = lastRunAutomaticNow(tab);
      if (lastRunKey !== lastRunAutomaticKey) {
        lastRunAutomatic = lastRun;
        lastRunAutomaticKey = lastRunKey;
        // Replaces the scene diagnostics, which reruns these overlays once.
        refreshSceneDiagnostics(tab);
      }

      // On live tabs, a producer value sheds its stale mark only when a
      // cached comparison compile of the CURRENT document proves the
      // producer's upstream recipe unchanged since the run (liveExactnessFor
      // gates + prompt-space comparison).
      const frozen = isReadOnlyTab(tab);
      const viewedPath = viewInstancePath(tab);
      const wouldRun = wouldRunFor(tab);
      closureRead = wouldRun;
      if (frozen && boundExec?.artifact && viewedPath) {
        const included = occurrencesForView({
          instancePath: viewedPath,
          runtimeIds: Object.keys(boundExec.artifact.prompt),
          toSource: boundExec.artifact.provenance.toSource,
        });
        renderer.setInactiveNodes(
          new Set(
            scene.nodes
              .filter(
                (node) =>
                  !included.own.has(node.id) && !included.inner.has(node.id),
              )
              .map((node) => node.id),
          ),
        );
      } else {
        renderer.setInactiveNodes(
          lazyInactiveSceneNodes({
            frozen,
            closure: wouldRun,
            instancePath: viewedPath,
          }),
        );
      }
      let exactProducer: ((rid: string) => boolean) | undefined;
      const reg = props.app.registryForTab(tab);
      const live = liveCompileFor(tab);
      liveRead = live;
      const liveArtifact = live?.ok ? live.artifact : undefined;
      const retained =
        !frozen && boundExec && props.app.overlayModeForTab(tab) === "latest"
          ? retainProvenExecution(
              boundExec,
              props.app.executionList(),
              liveArtifact,
              viewedPath,
              reg?.resolve,
            )
          : undefined;
      const selectedIterations =
        boundExec === undefined
          ? {}
          : (iterationSelections()[boundExec.key] ?? {});
      const unfilteredExecution = retained?.execution ?? boundExec;
      const exec =
        unfilteredExecution === undefined
          ? undefined
          : executionAtIterations(unfilteredExecution, selectedIterations);
      if (
        !frozen &&
        exec?.artifact &&
        liveArtifact?.connection === exec.ref.connection &&
        exec.artifact.connection === exec.ref.connection
      )
        exactProducer = liveExactnessFor(liveArtifact, exec.artifact);
      let runChanged:
        | ((sceneNodeId: string, runtimeIds: readonly string[]) => boolean)
        | undefined;
      if (!frozen && exec?.artifact) {
        const comparable =
          liveArtifact?.connection === exec.ref.connection &&
          exec.artifact.connection === exec.ref.connection;
        const standing = runStandingFor({
          live: comparable ? live : undefined,
          ran: exec.artifact,
          drawnAnew:
            liveArtifact &&
            props.app.settings.get<boolean>("features.seedController.enabled")
              ? drawnAnewInputs(
                  liveArtifact,
                  controllerAdvancementPlan(
                    liveArtifact.snapshot,
                    liveArtifact,
                  ),
                )
              : new Map(),
        });
        const runKey = exec.key;
        const viewKey = `${gid}\u0000${JSON.stringify(viewedPath ?? [])}\u0000`;
        runChanged = (id, runtimeIds) =>
          runStanding.changedSince(runKey, viewKey + id, standing(runtimeIds));
      }
      // Terminal NATIVE runs can peek recorded values via GET /api/values.
      const values =
        exec && exec.status !== "queued" && exec.status !== "running"
          ? props.app.valuesForExecution(exec.ref)
          : undefined;
      const currentDiagnostics = composeCanvasProblemDiagnostics({
        owned: problems().filter(
          (diagnostic) =>
            diagnostic.owner === tab.id &&
            (diagnostic.origin === "compile" ||
              diagnostic.origin === "validation" ||
              diagnostic.origin === "import" ||
              diagnostic.code === "schema.unreadableNode" ||
              diagnostic.data?.["conversionDecline"] !== undefined),
        ),
        scene: instanceDiagnostics(),
        ...(tab.execution && exec?.artifact !== undefined
          ? { artifact: exec.artifact.diagnostics }
          : {}),
        ...(exec === undefined
          ? {}
          : { execution: executionProblemDiagnostics(exec) }),
      });
      // Several background answers refresh these overlays after one edit; unchanged nodes reuse their kept markers.
      let sceneNodes: Map<string, SceneNode> | undefined;
      const projected = deriveProblemProjectionKept(
        {
          diagnostics: currentDiagnostics,
          document: tab.store.doc,
          graphId: gid,
          instancePath: viewInstancePath(tab),
          visibleNodes: scene.nodes,
          locale: activeLocale.get().tag,
          portSideOf: (nodeId, port) => {
            sceneNodes ??= new Map(
              [...scene.nodes].reverse().map((node) => [node.id, node]),
            );
            const pins = sceneNodes.get(nodeId)?.layout.pins ?? [];
            if (
              pins.some(
                (pin) => pin.direction === "in" && pin.address.port === port,
              )
            )
              return "input";
            return pins.some(
              (pin) => pin.direction === "out" && pin.address.port === port,
            )
              ? "output"
              : undefined;
          },
        },
        problemProjection,
      );
      problemProjection = projected.keep;
      const projectedProblems = projected.projection;
      nodeProblems = projectedProblems.nodes;

      let previewDef = occurrenceValuesDef(tab.store.doc.graphs[gid], scene);
      const draft = widgetDraft();
      const draftNodes = new Set<string>();
      if (
        draft !== undefined &&
        draft.editor.tab.id === tab.id &&
        draft.editor.graphId === gid &&
        draft.editor.target.kind === "input" &&
        previewDef !== undefined &&
        !frozen
      ) {
        const target = draft.editor.target;
        const node = previewDef.nodes[target.nodeId];
        if (node !== undefined) {
          draftNodes.add(target.nodeId);
          previewDef = {
            ...previewDef,
            nodes: {
              ...previewDef.nodes,
              [target.nodeId]: {
                ...node,
                values: { ...node.values, [target.valueKey]: draft.value },
              },
            },
          };
        }
      }
      const mirrorsOn =
        !frozen &&
        props.app.settings.get<boolean>("execution.mirrorPreviews") === true;
      const displayBackend = props.app.backendForTab(tab);
      const fileFacts = frozen ? undefined : displayBackend.fileFacts;
      const model = deriveSceneOverlays({
        scene,
        companionSources: (def, path, defaults, producerValue) => {
          const input = {
            document: tab.store.doc,
            def,
            instancePath: path,
            schemas: usedSchemasForMap(
              tab.store.doc,
              reg?.schemas ?? emptyCompanionSchemas,
              props.app.virtualNodeSchemas(),
            ),
            authoritativeSchemas: reg !== undefined,
            automaticValues: defaults
              ? automaticValuesOf(scene).values
              : undefined,
            mirrorPreviews: mirrorsOn,
            hasExecution: exec !== undefined,
          };
          const snapshot = displayCompanionWorker.snapshot(
            JSON.stringify([
              tab.id,
              gid,
              path,
              defaults,
              displayBackend.id,
              displayBackend.protocol === "dinkster"
                ? displayBackend.connection.principalGeneration.get()
                : null,
            ]),
            input,
            // A graph of the document is named by which object it is: writing all of it out for every refresh grows with it.
            JSON.stringify([
              path,
              def !== undefined && def === tab.store.doc.graphs[def.id]
                ? ["graph", companionGraphToken(def)]
                : def,
              mirrorsOn,
              fileFacts?.generation.get(),
              exec?.key ?? null,
              exec?.status ?? null,
              exec === undefined ? null : Object.keys(exec.nodes),
              input.automaticValues === undefined
                ? null
                : automaticValuesOf(scene).text,
            ]),
            ({ method, args: callArgs }) =>
              method === "file"
                ? fileFacts?.displayRead(callArgs[0] as string)
                : method === "producer"
                  ? producerValue?.(
                      ...(callArgs as [string, string, (readonly string[])?]),
                    )
                  : undefined,
          );
          return {
            sources: snapshot.result?.sources ?? new Map(),
            ...(snapshot.result?.estimates === undefined
              ? {}
              : { estimates: snapshot.result.estimates }),
            // No media until the first answer: a waiting node can then tell "no answer yet" from "the last answer".
            ...(snapshot.result === undefined
              ? {}
              : { media: snapshot.result.media ?? new Map() }),
            pending:
              snapshot.pending &&
              !canRetainCompanionDisplay(snapshot.resultInput, input),
          };
        },
        exec,
        graphId: gid,
        iterationSelections: selectedIterations,
        ...(() => {
          if (
            exec === undefined ||
            viewedPath === undefined ||
            viewedPath.length === 0
          )
            return {};
          const regions = occurrencesForView({
            instancePath: viewedPath.slice(0, -1),
            runtimeIds: Object.keys(exec.regions),
            toSource: exec.artifact?.provenance.toSource,
          });
          const id = regions.own.get(viewedPath.at(-1)!)?.[0];
          return id === undefined ? {} : { enteredRegionRuntimeId: id };
        })(),
        doc: tab.store.doc,
        // Inside an entered subgraph node a field fed by a primitive shows
        // the value that node's occurrence gives the primitive.
        def: previewDef,
        draftNodes,
        instancePath: viewInstancePath(tab),
        frozen,
        exactProducer,
        ...(runChanged === undefined ? {} : { runChanged }),
        reviewReplacements: !frozen && reviewReplacements(),
        replacementNodes: reviewReplacements()
          ? new Set(
              props.app
                .scanTabReplacements(tab)
                .filter((item) => item.graphId === gid && item.hops.length > 0)
                .map((item) => item.nodeId),
            )
          : undefined,
        retainedRuntimeIds: retained?.retainedRuntimeIds,
        nodeProblems,
        ...(() => {
          const dismissed =
            exec === undefined
              ? undefined
              : dismissedErrorNodes().get(exec.key);
          return dismissed === undefined
            ? {}
            : { dismissedErrorNodes: dismissed };
        })(),
        dismissedLogTabs:
          exec === undefined ? undefined : dismissedLogTabs().get(exec.key),
        rowProblems: projectedProblems.rows,
        resolveSchema: reg?.resolve,
        mirrorPreviews: props.app.settings.get<boolean>(
          "execution.mirrorPreviews",
        ),
        imageEstimator,
        previewRendererFor: (channel) =>
          widgetRegistry().previewRendererFor(channel),
        loader: previewLoader,
        // Navigation identity survives promotion from a local to a shared session.
        outputPreviewKeyPrefix: `${tab.id}\u0000${outputPreviewDocumentToken(tab.graphStack)}`,
        outputPreviewIndex: (key) => outputPages().get(key) ?? 0,
        values,
        typeDisplayNames: reg?.typeDisplayNames,
      });

      nodeProblems = model.nodeProblems;
      renderer.setNodeStates(model.states);
      setRunLogsByNode(model.runLogsByNode);
      setRunErrorsByNode(model.runErrorsByNode);
      setBlockedByNode(model.blockedByNode);
      lastRunNodes = model.lastRunNodes;
      minimap.setStates(model.states);
      companionInputs = model.companionSources;
      regionMetadataFor = model.regionMetadataFor;
      arrivingCompanions = model.companions;
      companionDisplays = companionsAsUsed(scene, model.companions);
      renderer.setCompanions(companionDisplays);
      const focus = untrack(rowFocus);
      if (
        focus?.valueKey !== undefined &&
        focus.tabId === tab.id &&
        focus.graphId === gid
      ) {
        const node = rowNodeOf(focus.nodeId)?.node;
        const row = node?.layout.rows.find(
          (item) => item.kind === "widget" && item.valueKey === focus.valueKey,
        );
        if (node !== undefined && row?.kind === "widget") {
          const next = rowFocusAt(tab, node, row);
          setRowFocus({
            ...focus,
            arriving: next.arriving,
            sideFullWidth: next.sideFullWidth === true,
          });
        }
      }
      const linkedWidgetInputs = new Map<string, Map<string, boolean>>();
      for (const link of scene.links) {
        if (link.drivesValue === false || link.to.kind !== "port") continue;
        let ports = linkedWidgetInputs.get(link.to.node);
        if (!ports) linkedWidgetInputs.set(link.to.node, (ports = new Map()));
        ports.set(
          link.to.port,
          ports.get(link.to.port) === true || link.boundary !== true,
        );
      }
      const widgetValueA11yTargets = scene.nodes.flatMap((node) =>
        node.layout.rows.flatMap((row) => {
          if (row.kind !== "widget") return [];
          const companion = model.companions[node.id]?.[row.valueKey];
          const connection = linkedWidgetInputs.get(node.id)?.get(row.inputId);
          const linked =
            model.companionSources.get(node.id)?.has(row.inputId) ||
            (row.selector === undefined
              ? connection !== undefined
              : connection === true);
          if (!companion && !linked) return [];
          return [
            {
              id: `${node.id}:${row.valueKey}`,
              label: `${node.layout.title}, ${row.name ?? row.label}`,
              target: {
                kind: "widget",
                hit: { node, row },
                ...(companion ? { companion } : {}),
                connected: true,
              },
            },
          ];
        }),
      );

      // Resolve capabilities once; the renderer receives functions, never a
      // lens id. Runtime data is bound here without making the renderer know
      // about executions or the Results lens.
      const lens = props.app.lensRegistry.resolve(props.app.lensFor(tab.id));
      const context = {
        execNodes: exec?.nodes,
        runtimeIdsOf: model.ownRuntimeIds,
        frozen,
        exactProducer,
      };
      const exposed = lens.widgetRowAffordance
        ? new Set(exposedParameters(tab.store.doc).map(exposedKey))
        : undefined;
      const previewExposed = lens.previewSurfaceAffordance
        ? new Set(exposedPreviews(tab.store.doc).map(exposedPreviewKey))
        : undefined;
      const exposureAffordances = lens.widgetRowAffordance
        ? new Map(
            scene.nodes.flatMap((node) => {
              const rows = new Map(
                node.layout.rows.flatMap((row) => {
                  if (row.kind !== "widget") return [];
                  const item = widgetExposureItem(tab, node, row, exposed);
                  return item === undefined
                    ? []
                    : [
                        [
                          row.inputId,
                          {
                            active: item.checked === true,
                            label: item.label,
                            disabled: item.disabled === true,
                          },
                        ] as const,
                      ];
                }),
              );
              return rows.size === 0 ? [] : [[node.id, rows] as const];
            }),
          )
        : undefined;
      const exposureA11yTargets = lens.widgetRowAffordance
        ? scene.nodes.flatMap((node) =>
            node.layout.rows.flatMap((row) => {
              if (row.kind !== "widget") return [];
              const item = widgetExposureItem(tab, node, row, exposed);
              return item === undefined
                ? []
                : [
                    {
                      id: `exposure:${node.id}:${row.inputId}`,
                      label: `${node.layout.title}, ${row.name ?? row.label}: ${item.label}`,
                      pressed: item.checked === true,
                      disabled: item.disabled === true,
                      activate: () => {
                        const current = activeTab();
                        if (!current || refuseFrozenEdit()) return;
                        const fresh = widgetExposureItem(current, node, row);
                        if (
                          fresh?.disabled !== true &&
                          fresh?.action.kind === "command"
                        )
                          props.app.dispatchTo(
                            current,
                            fresh.action.invocation,
                          );
                      },
                    },
                  ];
            }),
          )
        : [];
      const previewExposureAffordances = lens.previewSurfaceAffordance
        ? new Map(
            scene.nodes.flatMap((node) => {
              if (
                node.previewCapable !== true &&
                model.previews[node.id] === undefined &&
                model.outputTexts[node.id] === undefined
              )
                return [];
              const item = previewExposureItem(tab, node, previewExposed);
              return item === undefined
                ? []
                : [
                    [
                      node.id,
                      {
                        active: item.checked === true,
                        label: item.label,
                        disabled: item.disabled === true,
                      },
                    ] as const,
                  ];
            }),
          )
        : undefined;
      const previewExposureA11yTargets = lens.previewSurfaceAffordance
        ? scene.nodes.flatMap((node) => {
            if (
              node.previewCapable !== true &&
              model.previews[node.id] === undefined &&
              model.outputTexts[node.id] === undefined
            )
              return [];
            const item = previewExposureItem(tab, node, previewExposed);
            return item === undefined
              ? []
              : [
                  {
                    id: `preview-exposure:${node.id}`,
                    label: `${node.layout.title}, preview: ${item.label}`,
                    pressed: item.checked === true,
                    disabled: item.disabled === true,
                    activate: () => {
                      const current = activeTab();
                      if (!current || refuseFrozenEdit()) return;
                      const fresh = previewExposureItem(current, node);
                      if (
                        fresh?.disabled !== true &&
                        fresh?.action.kind === "command"
                      )
                        props.app.dispatchTo(current, fresh.action.invocation);
                    },
                  },
                ];
          })
        : [];
      setWidgetA11yTargets(
        [
          ...widgetValueA11yTargets,
          ...scene.nodes.flatMap((node) =>
            node.layout.rows.flatMap((row) => {
              if (row.kind !== "widget" || row.shapeChain === undefined)
                return [];
              const disabled = node.layout.rows.some(
                (other) =>
                  other.kind === "widget" &&
                  row.spec.chain?.members.includes(other.inputId) &&
                  (row.shapeChain!.unwired === undefined ||
                    other.inputId === row.shapeChain!.unwired) &&
                  (other.readOnly || other.disabled || other.inert),
              );
              return [
                {
                  id: `shape:${node.id}:${row.inputId}`,
                  label: `${node.layout.title}: ${message(
                    row.spec.chain?.behavior === "keep_ratio"
                      ? "numberWidget.keepRatio"
                      : row.spec.chain?.behavior === "share_number"
                        ? "numberWidget.shareNumber"
                        : "numberWidget.keepShape",
                  )}`,
                  pressed: row.shapeChain.closed,
                  disabled: disabled || frozen,
                  activate: () => {
                    if (!refuseFrozenEdit())
                      controller.toggleShapePair(node.id, row.inputId);
                  },
                },
              ];
            }),
          ),
          ...scene.nodes.flatMap((node) =>
            node.layout.rows.flatMap((row) => {
              if (row.kind !== "button") return [];
              const place = buttonPlaceOf(
                tab,
                node.id,
                row.buttonId,
                false,
                row.label,
              );
              return [
                {
                  id: `button:${node.id}:${row.buttonId}`,
                  label: `${node.layout.title}: ${row.label}`,
                  disabled: !buttonAvailabilityOf(place).enabled,
                  focus: () => setRowFocus(buttonFocusAt(tab, node, row)),
                  activate: () => {
                    if (!refuseFrozenEdit()) void buttonPresses.press(place);
                  },
                },
              ];
            }),
          ),
          ...exposureA11yTargets,
          ...previewExposureA11yTargets,
        ].map((item) => ({
          ...item,
          id: JSON.stringify([
            tab.id,
            tab.store.doc.lineage,
            gid,
            viewedPath,
            item.id,
          ]),
        })),
      );
      renderer.setLensCapabilities({
        ...(lens.nodeBodyContent
          ? { nodeBodyContent: (node) => lens.nodeBodyContent!(node, context) }
          : {}),
        ...(lens.widgetRowAffordance
          ? {
              widgetRowAffordance: (node, row) =>
                exposureAffordances?.get(node.id)?.get(row.inputId),
            }
          : {}),
        ...(lens.previewSurfaceAffordance
          ? {
              previewSurfaceAffordance: (node) =>
                previewExposureAffordances?.get(node.id),
            }
          : {}),
      });

      const decorations = applyNodeDecorations({
        scene,
        documentId: String(tab.store.doc.lineage),
        graphId: gid,
        contributions: props.app.nodeDecorations.get(),
        badges: model.badges,
        onResult: (id, error) =>
          props.app.reportNodeDecorationResult(id, error),
      });
      const badges: Record<string, readonly NodeBadge[]> = {
        ...decorations.badges,
        ...Object.fromEntries(
          scene.nodes
            .filter(
              (node) =>
                node.isSubgraph &&
                (node.frame !== undefined || node.regionKind === "repeat"),
            )
            .map((node) => [
              node.id,
              [
                ...(decorations.badges[node.id] ?? []),
                ...(node.frame !== undefined
                  ? [
                      {
                        id: "core.closeSubgraphFrame",
                        glyph: "Close",
                        icon: "panel-top-close" as const,
                        placement: "title" as const,
                        color: defaultTokens.colors.label,
                      },
                    ]
                  : []),
                {
                  id: "core.repeat",
                  glyph: "Repeat",
                  icon: "repeat" as const,
                  placement: "title" as const,
                  color: defaultTokens.colors.label,
                  ...(node.frame !== undefined
                    ? { pressed: node.regionKind === "repeat" }
                    : { interactive: false as const }),
                },
              ],
            ]),
        ),
      };
      if (lens.nodeResult !== undefined) {
        for (const node of scene.nodes) {
          const result = lens.nodeResult(node, context);
          if (result !== undefined)
            badges[node.id] = [
              ...(badges[node.id] ?? []),
              resultBadge(result, renderer.getDesignTokens()),
            ];
        }
      }
      renderer.setBadges(badges);
      renderer.setNodeDecorations(decorations.presentation);
      renderer.setRowMarks(model.rowProblems);
      const nodeOutputTexts = lens.id === "standard" ? model.outputTexts : {};
      renderer.setNodeOutputTexts(nodeOutputTexts);
      const previews: Record<string, NodePreview> = Object.fromEntries(
        Object.entries(model.previews).map(([id, preview]) => {
          const output = model.executedImages[id];
          return [
            id,
            {
              ...preview,
              ...(output?.images.some(
                (image) => image.virtualPath !== undefined,
              ) || (output?.strip?.length ?? 0) > 1
                ? {
                    savedCaptionHeight:
                      (output!.images.some(
                        (image) => image.virtualPath !== undefined,
                      )
                        ? defaultTokens.previewCaptionHeight
                        : 0) +
                      ((output!.strip?.length ?? 0) > 1
                        ? PREVIEW_STRIP_HEIGHT
                        : 0),
                  }
                : {}),
              ...(output !== undefined &&
              output.refusal === undefined &&
              (output.mediaKind === undefined || output.mediaKind === "image")
                ? { captionControls: true as const }
                : {}),
            },
          ];
        }),
      );
      const owner = JSON.stringify([
        tab.id,
        tab.store.doc.lineage,
        gid,
        viewedPath,
        lens.id,
        props.app.backendForTab(tab).id,
      ]);
      const previewSources = { ...model.previewSources };
      if (previewOwner !== owner || exec === undefined)
        executedPreviews.clear();
      const previewNodes = new Set(scene.nodes.map((node) => node.id));
      for (const id of executedPreviews.keys())
        if (!previewNodes.has(id)) executedPreviews.delete(id);
      for (const node of scene.nodes) {
        const next = previews[node.id];
        const source = model.previewSources[node.id];
        if (
          executedPreviews.get(node.id)?.type !== node.node.type ||
          next?.kind === "audio" ||
          next?.kind === "model3d" ||
          next?.kind === "value"
        )
          executedPreviews.delete(node.id);
        const picture =
          next?.status === undefined &&
          (next?.image !== undefined || next?.src !== undefined);
        if (
          picture &&
          next?.state !== "estimate" &&
          source?.runtimeId !== undefined
        ) {
          executedPreviews.set(node.id, {
            type: node.node.type,
            source,
            preview: next!,
          });
          continue;
        }
        const last = executedPreviews.get(node.id);
        if (
          last === undefined ||
          (picture && next?.state !== "estimate") ||
          next?.status === "failed" ||
          next?.status === "unavailable" ||
          next?.value !== undefined
        )
          continue;
        if (exec?.status !== "queued" && exec?.status !== "running") {
          if (next?.status === "loading")
            previews[node.id] = { ...next, reservePanel: true };
          continue;
        }
        // A file edit can replace the painted picture with loading before
        // submission. Keep its executed source, not that intermediate row.
        // Resolve again because the loader owns and may evict decoded media.
        const decoded = previewLoader.resolve({
          ...last.source,
          cancellationKey: last.source.key,
        });
        if (decoded === undefined || decoded.status !== undefined) continue;
        const {
          animation: _animation,
          captionControls: _controls,
          savedCaptionHeight: _caption,
          ...content
        } = last.preview;
        previews[node.id] = {
          ...content,
          ...decoded,
          state: "cached",
          dimmed: true,
        };
        previewSources[node.id] = last.source;
      }
      previewOwner = owner;
      const regions =
        buttonBodyRegions.get(tab) ??
        new Map<string, (scene: Scene) => Scene>();
      buttonBodyRegions.set(tab, regions);
      regions.set(
        JSON.stringify([tab.store.doc.lineage, gid, viewedPath]),
        (scene) =>
          renderer.sceneWithBodyRegions(scene, previews, nodeOutputTexts),
      );
      const finishedFirstFiles = new Set<string>();
      for (const pending of readingFirstFiles()) {
        if (pending.tab !== tab || pending.graphId !== gid) continue;
        const node = scene.nodes.find((node) => node.id === pending.nodeId);
        const preview = previews[pending.nodeId];
        if (
          node === undefined ||
          (pending.keys.length === 0 &&
            preview?.status === undefined &&
            (preview?.image !== undefined || preview?.src !== undefined))
        ) {
          finishedFirstFiles.add(pending.nodeId);
          continue;
        }
        if (node.previewCapable !== true && pending.previewKind === undefined)
          continue;
        previews[pending.nodeId] = {
          ...(preview ?? {
            ...(pending.keys.length > 0
              ? ({
                  status: "loading",
                  statusMessage: message("assets.sourceReading"),
                } as const)
              : {}),
            kind:
              pending.previewKind ??
              (node.audioPreview === true
                ? "audio"
                : node.videoPreview === true
                  ? "video"
                  : "image"),
          }),
          reservePanel: true,
        };
      }
      if (finishedFirstFiles.size > 0)
        setReadingFirstFiles((items) =>
          items.filter(
            (item) => item.tab !== tab || !finishedFirstFiles.has(item.nodeId),
          ),
        );
      renderer.setNodePreviews(previews);
      for (const node of scene.nodes) {
        const preview = previews[node.id];
        if (
          node.frame !== undefined ||
          node.layout.minimized === true ||
          node.layout.previewHeight !== undefined ||
          preview?.status !== undefined ||
          (preview?.width ?? 0) <= 0 ||
          (preview?.height ?? 0) <= 0 ||
          !(
            preview?.image !== undefined ||
            (preview?.kind === "video" && preview.src !== undefined)
          )
        )
          continue;
        const { previewFolded: _folded, ...open } = node;
        const measured = renderer.sceneWithBodyRegions(
          { ...scene, nodes: [open] },
          previews,
          nodeOutputTexts,
        ).nodes[0]!;
        if (measured.layout.preview === undefined) continue;
        const graphId = node.source?.graphId ?? gid;
        const nodeId = node.source?.nodeId ?? node.id;
        const position =
          tab.store.doc.view.graphs[graphId]?.nodes[nodeId]?.position;
        props.app.dispatchTo(
          tab,
          {
            command: "view.initializePreviewSize",
            params: {
              graphId,
              nodeId,
              size: {
                width: measured.layout.width,
                height: measured.layout.height,
              },
              ...(position === undefined
                ? {
                    position: {
                      x: node.x - (node.source?.offsetX ?? 0),
                      y: node.y - (node.source?.offsetY ?? 0),
                    },
                  }
                : {}),
              previewHeight: measured.layout.preview.height,
            },
          },
          undefined,
          "automatic",
        );
      }
      // Background overlay updates must not dismiss a still-valid user decision.
      refreshProblemBox();
      setProblemBoxTick((tick) => tick + 1);
      setBadgePopover((anchor) => {
        if (
          !anchor ||
          anchor.owner !==
            JSON.stringify([tab.id, tab.store.doc.lineage, gid, viewedPath])
        )
          return undefined;
        const node = renderer
          .getScene()
          .nodes.find((candidate) => candidate.id === anchor.nodeId);
        const rect =
          node &&
          renderer
            .getNodeBadgeLayout(node)
            .find((entry) => entry.badge.id === anchor.badge.id);
        if (!rect) return undefined;
        const vp = renderer.getViewport();
        if (
          anchor.x !== rect.x * vp.scale + vp.x ||
          anchor.y !== (rect.y + rect.height) * vp.scale + vp.y + 6
        )
          return undefined;
        return { ...anchor, badge: rect.badge };
      });
      setSemanticSource({
        owner: `${tab.id}:${gid}`,
        source: {
          scene,
          states: model.states,
          badges: decorations.badges,
          rowProblems: model.rowProblems,
          outputTexts: nodeOutputTexts,
          ...(lens.nodeBodyContent
            ? {
                dataPanels: Object.fromEntries(
                  scene.nodes.flatMap((node) => {
                    const rows = lens.nodeBodyContent!(node, context);
                    return rows === null ? [] : [[node.id, rows]];
                  }),
                ),
              }
            : {}),
          typeDisplayNames: (registry() ?? keptRegistry())?.typeDisplayNames,
        },
      });
      setPreviewA11yTargets(
        selectedInputPreviewA11yTargets(scene, model.selectedInputPreviews),
      );
      // The Inputs panel's fields fold out on the panel; one wired outside the subgraph keeps its wired look.
      const panel = renderer
        .getScene()
        .boundaryNodes.find(
          (bnode) => bnode.side === "inputs" && bnode.fields !== undefined,
        );
      const panelFace =
        panel === undefined ? undefined : boundaryFieldNode(panel);
      const drivenInputs = new Set(
        scene.links.flatMap((link) =>
          link.drivesValue !== false && link.to.kind === "port"
            ? [JSON.stringify([link.to.node, link.to.port])]
            : [],
        ),
      );
      const editorWires: EditorWires = {
        wired: (nodeId, inputId) =>
          nodeId === panelFace?.id
            ? Object.hasOwn(panel!.fields!.wired, inputId)
            : companionInputs.get(nodeId)?.has(inputId) === true ||
              drivenInputs.has(JSON.stringify([nodeId, inputId])),
        carried: (nodeId, valueKey) =>
          nodeId === panelFace?.id
            ? panel!.fields!.wired[valueKey]?.value
            : companionDisplays[nodeId]?.[valueKey]?.value,
      };
      refreshPresentationNodes();
      setEditorSpaces((previous) => {
        const scope = `${tab.id}:${currentGraphId(tab)}:${(viewInstancePath(tab) ?? []).join("/")}:`;
        // Controls report their height on mount, so their lifetime must match the measurement scope.
        const next = editorSpaceItems(
          [
            ...renderer.getScene().nodes,
            ...(panelFace === undefined ? [] : [panelFace]),
          ],
          editorWires,
        ).map((item) => ({ ...item, key: `${scope}${item.key}` }));
        const keys = new Set(next.map((item) => item.key));
        return [
          ...next,
          ...previous
            .filter(
              (item) =>
                item.key.startsWith(scope) &&
                !keys.has(item.key) &&
                paintedNodeFor(item.nodeId)?.layout.rows.some(
                  (row) =>
                    row.kind === "editorSpace" &&
                    row.valueKey === item.row.valueKey,
                ),
            )
            .map((item) => ({ ...item, departing: true })),
        ];
      });
      setPaintedNodeOrder(renderer.getScene().nodes.map((node) => node.id));
      setEditorSummaries(
        wiredEditorSummaries(
          renderer.getScene().nodes,
          editorWires,
          message("inNodeEditor.notKnown"),
          (value, width) =>
            assetRowThumbnails(value, previewLoader, widgetRegistry(), width),
        ),
      );
      setValuePreviews(
        renderer.getScene().nodes.flatMap((node) => {
          const value = previews[node.id];
          const preview = node.layout.preview;
          if (
            node.layout.minimized ||
            value?.value === undefined ||
            preview === undefined ||
            preview.compact === true
          )
            return [];
          return [
            {
              id: node.id,
              node: {
                x: node.x,
                y: node.y,
                width: node.layout.width,
                height: node.layout.height,
              },
              preview: splitPreviewRect(
                preview,
                defaultTokens.previewCaptionHeight,
              ).media,
              value: value as NodePreview & {
                readonly value: NodeValueContent;
              },
            },
          ];
        }),
      );
      setMediaPreviews(
        renderer.getScene().nodes.flatMap((node) => {
          if (node.layout.minimized) return [];
          const content = previews[node.id];
          const media =
            node.audioPreview === true &&
            (content?.status === undefined || content.status === "loading") &&
            content?.src === undefined &&
            content?.audio === undefined
              ? { ...content, kind: "audio" as const }
              : content;
          const loading =
            media?.status === "loading" &&
            media.image === undefined &&
            media.src === undefined &&
            media.audio === undefined;
          const preview = node.layout.preview;
          // A folded or pending preview is only its caption row.
          const mediaRect =
            preview === undefined || preview.compact === true
              ? undefined
              : splitPreviewRect(
                  preview,
                  defaultTokens.previewCaptionHeight,
                  previews[node.id]?.savedCaptionHeight,
                ).media;
          return media !== undefined &&
            (loading ||
              ((media.src !== undefined || media.kind === "audio") &&
                (media.kind === "video" ||
                  media.kind === "audio" ||
                  media.kind === "model3d"))) &&
            mediaRect !== undefined
            ? [
                {
                  id: node.id,
                  title: node.layout.title,
                  node: {
                    x: node.x,
                    y: node.y,
                    width: node.layout.width,
                    height: node.layout.height,
                  },
                  preview: mediaRect,
                  media,
                  sourceKey: previewSources[node.id]?.key,
                  loading,
                },
              ]
            : [];
        }),
      );
      const outputItems = renderer.getScene().nodes.flatMap((node) => {
        if (node.layout.minimized) return [];
        const output = model.executedImages[node.id];
        const content = model.previews[node.id];
        const preview = node.layout.preview;
        // A folded or pending preview is only its caption row. A refused
        // output keeps its pager there for the accessible reason alone. A
        // picture's controls sit in its heading row, so its pager spans the
        // whole preview and draws nothing over the picture.
        const heading =
          output?.refusal === undefined &&
          (output?.mediaKind === undefined || output.mediaKind === "image");
        const mediaRect =
          preview === undefined
            ? undefined
            : preview.compact === true
              ? output?.refusal === undefined
                ? undefined
                : preview
              : heading
                ? preview
                : splitPreviewRect(preview, defaultTokens.previewCaptionHeight)
                    .media;
        const size =
          content?.caption !== undefined && content.status === undefined
            ? content.caption
            : content !== undefined &&
                content.status === undefined &&
                Number.isFinite(content.width) &&
                (content.width ?? 0) > 0 &&
                Number.isFinite(content.height) &&
                (content.height ?? 0) > 0
              ? `${Math.round(content.width!)} x ${Math.round(content.height!)}`
              : undefined;
        const state =
          content?.state === "cached"
            ? "from earlier"
            : content?.state === "estimate"
              ? "\u2248 before running"
              : undefined;
        // Saving outputs use their declared fps; Preview keeps its non-run frame_rate.
        const rateInput =
          output?.playable !== true ||
          node.elaborated === undefined ||
          reg?.resolve(node.node.type)?.isOutputNode !== true
            ? undefined
            : elabInputsOf(node.elaborated).find(
                (input) => valueKeyOf(input).split(".").at(-1) === "fps",
              );
        const rateKey =
          rateInput === undefined ? "frame_rate" : valueKeyOf(rateInput);
        const rate =
          companionDisplays[node.id]?.[rateKey]?.value ??
          node.node.values[rateKey] ??
          (rateInput?.spec.widget === undefined
            ? undefined
            : effectiveWidgetDefault(rateInput.spec.widget));
        return output !== undefined && mediaRect !== undefined
          ? [
              {
                id: node.id,
                title: node.layout.title,
                node: {
                  x: node.x,
                  y: node.y,
                  width: node.layout.width,
                  height: node.layout.height,
                },
                preview: mediaRect,
                ...(heading && preview?.compact !== true
                  ? { heading: { state, size, color: content?.colorTransform } }
                  : {}),
                output,
                ...(output.playable === true
                  ? {
                      play: {
                        frameRate:
                          typeof rate === "number" && rate > 0 ? rate : 24,
                        ...(companionInputs.get(node.id)?.has(rateKey) === true
                          ? {}
                          : {
                              onFrameRate: (frameRate: number) => {
                                void props.app.dispatchEditTo(tab, {
                                  command: "node.setValue",
                                  params: {
                                    graphId: node.source?.graphId ?? gid,
                                    nodeId: node.source?.nodeId ?? node.id,
                                    inputId: rateKey,
                                    value: frameRate,
                                  },
                                });
                              },
                            }),
                      },
                    }
                  : {}),
                ...(content?.download === undefined ||
                (output.mediaKind !== undefined && output.mediaKind !== "image")
                  ? {}
                  : { download: content.download }),
              },
            ]
          : [];
      });
      setOutputImagePreviews(outputItems);
      // Overlays (or the scene they anchor to) changed: refresh the overview.
      minimap.paint();
    }

    // Reactive driver for the overlay helper: execution progress, overlay
    // pinning, finished preview decodes, and registry (rule) arrival. Scene
    // rebuilds are NOT a dependency - the scene effect invokes the helper
    // directly, untracked, right after renderer.setScene.
    createEffect(() => {
      executions(); // track execution state changes
      iterationSelections();
      overlayPins(); // pin switches which execution overlays this tab
      lenses(); // switching the canvas lens re-derives node body overlays
      previewTick(); // a finished async decode re-assembles the preview map
      outputPages();
      registry(); // registry arrival/refresh changes rule availability
      problems(); // each compile/submit sweep replaces the active tab's diagnostics
      instanceDiagnostics(); // scene/widget diagnostics replace and clear per build
      dismissedErrorNodes(); // dismissing a node's error badge removes it now
      dismissedLogTabs();
      settingsTick(); // overlay-affecting settings (execution.mirrorPreviews)
      widgetDraft();
      readingFirstFiles();
      const tab = activeTab();
      untrack(() => refreshSceneOverlays(tab));
    });

    /** Build the exact partial-queue preview for one derived execution scope. */
    function selectionScopeHighlight(
      scope: ExecutionScope,
    ): ScopeHighlight | undefined {
      const reg = registry();
      const tab = activeTab();
      if (!tab || isReadOnlyTab(tab) || !reg) return undefined;
      const graphId = currentGraphId(tab);
      if (graphId !== tab.store.doc.root) return undefined;
      const def = tab.store.doc.graphs[graphId];
      // The SHARED input builder compileTab uses: target-backend identity,
      // registry, and capability-negotiated graph features (e.g. $typed)
      // all come from one place, so the preview closure can never disagree
      // with the real queue compile on capabilities.
      const input = props.app.compileInputForTab(tab, scope);
      const closure = input && scopeClosure(input);
      if (!closure) return undefined;
      // Occurrence keys -> root-graph node ids (a subgraph instance is "in
      // scope" when ANY of its inner occurrences is).
      const rootIds = new Set<string>();
      for (const k of closure.included) {
        const occ = parseOccurrenceKey(k);
        rootIds.add(occ.instancePath[0] ?? occ.node);
      }
      // Reroutes on in-closure wires of the displayed (root) graph.
      return {
        nodes: rootIds,
        reroutes: closure.structural.get(graphId)?.reroutes ?? new Set(),
      };
    }

    // Selection toolbox: mode toggles + actions floating above the selected
    // nodes (the Nodes 2.0 above-node control strip). Host-derived like
    // badges: recomputed on selection/document/scene changes, placed by the canvas.
    // Read-only views grow no toolbox.
    // The row selected in the Boundary panel, marked where it is on screen:
    // its boundary row and every inner pin or field it goes to.
    createEffect(() => {
      docTick();
      const focus = boundaryFocus();
      const tab = activeTab();
      const def =
        tab && focus?.tabId === tab.id && focus.graphId === currentGraphId(tab)
          ? tab.store.doc.graphs[focus.graphId]
          : undefined;
      const find = (side: "inputs" | "outputs") =>
        boundaryItems(def?.boundary, side).find(
          (candidate) => candidate.id === focus?.item,
        );
      const side =
        find("inputs") !== undefined
          ? ("inputs" as const)
          : find("outputs") !== undefined
            ? ("outputs" as const)
            : undefined;
      const item = side === undefined ? undefined : find(side);
      if (!item || !side) {
        renderer.setBoundaryFocus(undefined);
        return;
      }
      const inputs: Record<string, Set<string>> = {};
      const outputs: Record<string, Set<string>> = {};
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (binding.kind === "widgetTap")
          (inputs[binding.node] ??= new Set()).add(binding.tap);
        else if (binding.kind !== "unbound") {
          ((side === "inputs" ? inputs : outputs)[binding.node] ??=
            new Set()).add(binding.port);
        }
      }
      renderer.setBoundaryFocus({ side, item: item.id, inputs, outputs });
    });
    createEffect(
      on([selVersion, docTick], () => {
        // A hover belongs to this selection/document, not the next one.
        hoveredToolboxButtonId = undefined;
        renderer.setScopeHighlight(undefined);
      }),
    );
    createEffect(() => {
      selVersion();
      docTick();
      sceneVersion();
      selectionScopesChanged();
      const tab = activeTab();
      const selected = renderer
        .getScene()
        .nodes.filter((node) => controller.getSelection().has(node.id));
      const graphId =
        selected[0]?.source?.graphId ?? (tab ? currentGraphId(tab) : undefined);
      const def =
        tab && graphId !== undefined
          ? tab.store.doc.graphs[graphId]
          : undefined;
      const sel = def
        ? selected
            .filter(
              (node) =>
                (node.source?.graphId ?? currentGraphId(tab!)) === graphId,
            )
            .map((node) => node.source?.nodeId ?? node.id)
            .filter((id) => def.nodes[id])
        : [];
      if (!tab || isReadOnlyTab(tab) || !def || sel.length === 0) {
        renderer.setToolbox([]);
        return;
      }
      const selectedColors = sel.map(
        (id) => tab.store.doc.view.graphs[graphId!]?.nodes[id]?.color ?? null,
      );
      const sharedColor = selectedColors.every(
        (color) => color === selectedColors[0],
      )
        ? selectedColors[0]
        : undefined;
      const modifications = [
        toolboxButton({
          id: "core.mode",
          icon: "sliders-horizontal",
          label: message("canvas.hover.toolbox.mode"),
        }),
      ];
      const rows: ToolboxRow[] = [];
      if (graphId === tab.store.doc.root) {
        backendsTick();
        const blockedReason = props.app.engineOffReason(tab, message);
        const scopes =
          blockedReason === undefined
            ? props.app.previewSelectionExecutionScopes(tab, sel)
            : undefined;
        rows.push(
          partialExecutionButtons(
            blockedReason !== undefined
              ? {
                  upTo: blockedReason,
                  between: blockedReason,
                  fromOnwards: blockedReason,
                }
              : scopes === undefined
                ? {
                    upTo: message("execution.scopes.checking"),
                    between: message("execution.scopes.checking"),
                    fromOnwards: message("execution.scopes.checking"),
                  }
                : {
                    ...(scopes.upToReason ? { upTo: scopes.upToReason } : {}),
                    ...(scopes.betweenReason
                      ? { between: scopes.betweenReason }
                      : {}),
                    ...(scopes.fromOnwardsReason
                      ? { fromOnwards: scopes.fromOnwardsReason }
                      : {}),
                  },
          ).map(toolboxButton),
        );
      }
      if (sel.length === 1) {
        const defId = subgraphDefIdOf(def.nodes[sel[0]!]!.type);
        if (defId !== undefined && tab.store.doc.graphs[defId]) {
          modifications.push(
            toolboxButton({
              id: "core.openSubgraph",
              icon: "group",
              label: message("canvas.hover.toolbox.open"),
            }),
          );
          const open =
            tab.store.doc.view.graphs[graphId!]?.nodes[sel[0]!]?.frame?.open ===
            true;
          modifications.push(
            toolboxButton({
              id: "core.toggleSubgraphFrame",
              icon: open ? "panel-top-close" : "panel-top-open",
              label: open ? "Close" : "Open in place",
            }),
          );
        }
      }
      if (
        (sel.length > 1 ||
          subgraphDefIdOf(def.nodes[sel[0]!]!.type) === undefined) &&
        selectedSurface() !== undefined
      ) {
        modifications.push(
          toolboxButton({
            id: "core.extractSubgraph",
            icon: "subgraph",
            label: message("canvas.hover.toolbox.create"),
            disabled: !canExtractSubgraph(),
          }),
        );
      }
      if (!canFlattenSubgraph()) {
        modifications.push(
          toolboxButton({
            id: "core.repeatSelection",
            icon: "repeat",
            label: "Repeat",
            disabled: !canExtractSubgraph(),
          }),
        );
      }
      if (canFlattenSubgraph()) {
        const flattenRefusal = flattenRefusalOfSelection(tab);
        modifications.push(
          toolboxButton({
            id: "core.flattenSubgraph",
            icon: "ungroup",
            label: message("canvas.hover.toolbox.flatten"),
            ...(flattenRefusal !== undefined
              ? {
                  disabled:
                    flattenRefusal.code !==
                    "subgraph.flatten.repeatUnsupported",
                  reason: flattenRefusal.message,
                }
              : {}),
          }),
        );
      }
      rows.push([
        toolboxButton({
          id: "core.delete",
          icon: "trash-2",
          label: message("canvas.hover.toolbox.delete"),
        }),
        toolboxSeparator(),
        ...modifications,
        toolboxSeparator(),
        toolboxButton({
          id: "core.color",
          icon: "circle",
          label: message("canvas.hover.toolbox.color"),
          ...(typeof sharedColor === "string"
            ? { iconColor: sharedColor }
            : {}),
        }),
        toolboxSeparator(),
        toolboxButton({
          id: "core.more",
          icon: "ellipsis-vertical",
          label: message("canvas.hover.toolbox.more"),
        }),
      ]);
      renderer.setToolbox(rows);
      refreshToolboxScopeHighlight();
      if (hoveredToolboxButtonId !== undefined)
        untrack(() => controller.refreshHover());
    });

    // -- widget editor overlay ----------------------------------------------

    /**
     * Opens a row's editor. `caret` is the click that opened it, in client
     * coordinates; a text row opened by a click puts its cursor there, and
     * one opened without it (by Tab) selects its text.
     */
    function openWidgetEditor(
      hit: Extract<Hit, { kind: "widget" }>,
      missingAssetDigest?: string,
      caret?: { x: number; y: number },
    ): void {
      const tab = activeTab();
      if (!tab) return;
      if (hit.row.inert) return;
      if (hit.row.readOnly || hit.row.disabled) {
        focusEditorRow({ nodeId: hit.node.id, valueKey: hit.row.valueKey });
        return;
      }
      // An editor shown in the node folds out under its row and back, as a
      // section opens and closes, also while a run holds the workflow. A
      // field on the Inputs panel folds out on the panel, which keeps its
      // own folds apart from the subgraph node outside. Such an editor has
      // no other place to open.
      if (IN_NODE_EDITORS[hit.row.viewId] !== undefined) {
        const graphId = hit.node.source?.graphId ?? currentGraphId(tab);
        const nodeId = hit.node.source?.nodeId ?? hit.node.id;
        const owner =
          hit.bnode !== undefined
            ? { inputsPanel: true }
            : tab.store.doc.graphs[graphId]?.nodes[nodeId] !== undefined
              ? { nodeId }
              : undefined;
        if (owner !== undefined) {
          const graph = tab.store.doc.view.graphs[graphId];
          const view =
            hit.bnode !== undefined ? graph?.inputsPanel : graph?.nodes[nodeId];
          const unfolded =
            view?.editors?.[hit.row.valueKey]?.unfolded ??
            (hit.bnode === undefined &&
              hit.row.familyMember !== true &&
              hit.row.spec.options["unfolded"] === true);
          void props.app.dispatchTo(tab, {
            command: "view.setEditorUnfolded",
            params: {
              graphId,
              ...owner,
              valueKey: hit.row.valueKey,
              unfolded: !unfolded,
            },
          });
        }
        return;
      }
      if (refuseFrozenEdit()) return;
      const graphId = currentGraphId(tab);
      const nodeId = hit.node.id;
      const valueGraphId =
        hit.row.familyOwner?.graphId ?? hit.node.source?.graphId ?? graphId;
      const valueNodeId =
        hit.row.familyOwner?.nodeId ?? hit.node.source?.nodeId ?? nodeId;
      const valueKey = hit.row.familyOwner?.valueKey ?? hit.row.valueKey;
      const spec = hit.row.spec;
      if (hit.row.secret === true) {
        const backend = props.app.backendForTab(tab);
        const name =
          hit.row.derivedValue ??
          tab.store.doc.graphs[valueGraphId]?.nodes[valueNodeId]?.values[
            valueKey
          ] ??
          effectiveWidgetDefault(spec);
        const request = ++secretOpenRequest;
        const principal = backend.connection.principalGeneration.get();
        const isCurrent = () =>
          request === secretOpenRequest &&
          secretContextIsCurrent(tab, backend, principal);
        const initialName = typeof name === "string" ? name : "";
        const execution = props.app.executionForTab(tab);
        const refusedInputs = nodeErrors(nodeId).flatMap((error) => {
          const runtimeId = error.data?.["runtimeId"];
          return typeof runtimeId !== "string"
            ? []
            : (error.runtime?.hints ?? []).flatMap((hint) =>
                hint.code === "secret-rejected" &&
                (hint.inputId === hit.row.inputId || hint.inputId === valueKey)
                  ? [{ runtimeId, inputId: hint.inputId }]
                  : [],
              );
        });
        setSecretEditor({
          tab,
          backend,
          principal,
          name: initialName,
          chooseName: async (chosen) => {
            const current = props.app.liveTabContinuing(tab.store);
            if (!isCurrent() || current === undefined)
              throw new Error("Secret context changed");
            if (chosen === initialName) return;
            const outcome = await props.app.dispatchEditTo(
              current,
              withMaterializeFrames(
                valueGraphId,
                valueNodeId,
                hit.row.materialize,
                {
                  command: "node.setValue",
                  params: {
                    graphId: valueGraphId,
                    nodeId: valueNodeId,
                    inputId: valueKey,
                    value: chosen,
                  },
                },
              ),
            );
            if (!outcome.ok) throw new Error("Cannot choose this secret");
            if (execution !== undefined && isCurrent()) {
              for (const input of refusedInputs)
                props.app.store.resolveSecretErrors(backend.id, initialName, {
                  execution: execution.ref,
                  ...input,
                });
            }
          },
        });
        return;
      }
      if (spec.widgetType === "COMPOSITOR") return;
      // A link/net-driven input is read-only: the wire decides its value
      // (companion display), and editing would silently mutate the dormant
      // stored value underneath. Selector rows keep their own value channel
      // and are never driven.
      if (rowIsDriven(nodeId, hit.row)) {
        focusEditorRow({ nodeId, valueKey: hit.row.valueKey });
        return;
      }
      const editorRole = (
        registry()?.resolve(hit.node.node.type) as
          | { readonly editorRole?: string }
          | undefined
      )?.editorRole;
      const valueType = canonicalTypeIdOf(hit.row.type);
      if (
        props.app.openEditorForBinding(tab.id, {
          ...(editorRole === undefined ? {} : { editorRole }),
          nodeId: hit.node.node.type,
          widgetType: spec.widgetType,
          ...(valueType === undefined ? {} : { valueType }),
        })
      )
        return;
      const mergeableTypes = registry()?.mergeableTypes;
      const widgetKind = widgetRegistry().kind(spec.widgetType);
      const widgetView =
        widgetKind === undefined
          ? undefined
          : widgetRegistry()
              .viewsFor(spec.widgetType)
              .find((view) => view.id === hit.row.viewId);
      const widgetEditorSize =
        widgetView?.editorUi === undefined
          ? undefined
          : widgetEditorSizing(widgetView, spec);
      // Selector rows (DynamicCombo) carry their value on the row; everything
      // else persists under the row's value key.
      const stored = props.app.pendingStoredValue(
        tab,
        valueGraphId,
        valueNodeId,
        valueKey,
      );
      const value =
        hit.row.derivedValue !== undefined
          ? hit.row.derivedValue
          : stored !== undefined
            ? stored
            : (hit.row.automatic?.value ??
              (hit.row.optional === true &&
              spec.default === undefined &&
              (hit.row.viewId === "core.number" ||
                hit.row.viewId === "core.slider")
                ? undefined
                : effectiveWidgetDefault(spec)));
      const reg = registry();
      const resolve = reg
        ? documentResolver(tab.store.doc, reg.resolve)
        : () => undefined;
      const schema = resolve(hit.node.node.type);
      const roleEditor =
        schema?.editorRole === undefined
          ? undefined
          : props.app.editors.forRole(schema.editorRole);
      if (
        roleEditor?.id === GLSL_EDITOR_KIND &&
        valueKey === "fragment_shader"
      ) {
        const target = props.app.glslTargetForInput(
          tab,
          valueGraphId,
          valueNodeId,
          valueKey,
          viewInstancePath(tab) ?? [],
        );
        if (target) {
          props.app.openGlslEditor(target);
          return;
        }
      }

      // The built-in Boolean view toggles in place. A registered declarative
      // editor takes the ordinary expanded path instead. A ghost widget's
      // first toggle materializes its member in the SAME batch (one undo step).
      // An off/on choice's switch picks the other option.
      if (spec.widgetType === "BOOLEAN" && widgetView?.editorUi === undefined) {
        dispatchGesture(
          tab,
          hit.row.selector !== undefined
            ? widgetInputValueCommand(
                graphId,
                {
                  kind: "input",
                  nodeId,
                  valueKey: hit.row.valueKey,
                  selector: hit.row.selector,
                  ...(hit.row.materialize !== undefined
                    ? { materialize: hit.row.materialize }
                    : {}),
                  ...(hit.row.familyOwner !== undefined
                    ? { familyOwner: hit.row.familyOwner }
                    : {}),
                },
                value !== true,
              )
            : withMaterializeFrames(
                valueGraphId,
                valueNodeId,
                hit.row.materialize,
                {
                  command: "node.setValue",
                  params: {
                    graphId: valueGraphId,
                    nodeId: valueNodeId,
                    inputId: valueKey,
                    value: value !== true,
                  },
                },
              ),
        );
        return;
      }

      const tokens = renderer.getDesignTokens();
      const inRow =
        hit.row.repeatPin === undefined && editsInRow(tab, hit.node, hit.row);
      const repeatPin = hit.row.repeatPin;
      const wallType =
        repeatPin === undefined
          ? undefined
          : (() => {
              const pin = hit.node.layout.pins.find(
                (pin) =>
                  (hit.bnode?.side === "inputs"
                    ? pin.address.port
                    : pin.portId) === repeatPin.port &&
                  pin.direction ===
                    (hit.bnode?.side === "inputs"
                      ? "out"
                      : hit.bnode?.side === "outputs"
                        ? "in"
                        : repeatPin.side),
              );
              return pin?.wallType ?? pin?.innerType ?? pin?.type;
            })();
      const rowLookups = inRow
        ? rowLookupsOf(tab, hit.node.id, hit.row.inputId)
        : undefined;
      const fieldInsetY = tokens.rowGeometry.fieldInsetY;
      const inputItem = schema?.body.find(
        (item) => item.kind === "input" && item.id === hit.row.inputId,
      );
      const help = inputItem?.kind === "input" ? inputItem.tooltip : undefined;
      const automaticAtOpen = hit.row.automatic ?? hit.row.automaticIfEmptied;
      const rowValueKey = hit.row.valueKey;
      const automatic =
        automaticAtOpen === undefined
          ? undefined
          : (): AutomaticState => {
              sceneVersion();
              const row = renderer
                .getScene()
                .nodes.find((candidate) => candidate.id === nodeId)
                ?.layout.rows.find(
                  (candidate) =>
                    candidate.kind === "widget" &&
                    candidate.valueKey === rowValueKey,
                );
              return (
                (row?.kind === "widget"
                  ? (row.automatic ?? row.automaticIfEmptied)
                  : undefined) ?? automaticAtOpen
              );
            };

      // Keep the graph as the focus origin before an optional editor takes
      // focus. ASSET uses native modal restoration; other families open an
      // anchored, non-modal popover near this compact row.
      canvasEl.focus();
      editorDocumentRevision = tab.store.revision;
      editorExtensionsGeneration = props.app.extensions.changed.get();
      setEditor({
        tab,
        graphId,
        // An editor row has no label of its own; its editor is titled by its node.
        label:
          hit.row.editor === true
            ? hit.node.layout.title
            : (hit.row.name ?? hit.row.label),
        target: {
          kind: "input",
          nodeId,
          // An editor row's value is the one row it writes, when it writes exactly one.
          valueKey:
            hit.row.editor === true &&
            hit.row.parts !== undefined &&
            Object.keys(hit.row.parts.writes).length === 1
              ? Object.values(hit.row.parts.writes)[0]!
              : hit.row.valueKey,
          ...(hit.row.parts !== undefined ? { parts: hit.row.parts } : {}),
          ...(hit.row.repeatPin !== undefined
            ? {
                repeatPin: {
                  ...hit.row.repeatPin,
                  ...(wallType === undefined ? {} : { type: wallType }),
                },
              }
            : {}),
          ...(hit.row.repeatBinding === true
            ? { repeatBinding: true as const }
            : {}),
          ...(hit.row.familyOwner !== undefined
            ? { familyOwner: hit.row.familyOwner }
            : {}),
          ...(hit.row.optionsTarget !== undefined
            ? { optionsTarget: hit.row.optionsTarget }
            : {}),
          ...(hit.row.materialize !== undefined
            ? { materialize: hit.row.materialize }
            : {}),
          ...(hit.row.selector !== undefined
            ? { selector: hit.row.selector }
            : {}),
        },
        spec: widgetKind === undefined ? undefined : spec,
        viewId: hit.row.viewId,
        ...(widgetKind === undefined ? { anchorSpec: spec } : {}),
        // A file row is drawn as its content but stores a file reference.
        declaredType: fileRowLiteralType(hit.row),
        ...(hit.row.sourceFilename !== undefined
          ? { sourceFilename: hit.row.sourceFilename }
          : {}),
        // Captured at open time like declaredType: the merge arm gates on
        // the OWNER backend's advertised batch-merge providers.
        ...(mergeableTypes !== undefined ? { mergeableTypes } : {}),
        multiline:
          widgetKind === undefined ||
          hit.row.viewId === "core.text" ||
          (!inRow &&
            hit.row.viewId === "core.line" &&
            typeof value === "string" &&
            /[\r\n]/u.test(value)),
        // An in-row field and a text box open exactly over the box the canvas
        // paints, so clicking into them moves no pixel of the label or text.
        get rect() {
          sceneVersion();
          const node = paintedNodeFor(nodeId) ?? rowNodeOf(nodeId)?.node;
          const row = node?.layout.rows.find(
            (row) => row.kind === "widget" && row.valueKey === rowValueKey,
          );
          const current =
            node !== undefined && row?.kind === "widget"
              ? rowHit(node, row)
              : hit;
          return inRow || hit.row.viewId === "core.text"
            ? {
                x: current.x,
                y: current.y + fieldInsetY,
                width: current.width,
                height: current.height - fieldInsetY * 2,
              }
            : {
                x: current.x,
                y: current.y,
                width: current.width,
                height: current.height,
              };
        },
        ...(caret === undefined || inRow || hit.row.viewId !== "core.text"
          ? {}
          : { caret }),
        ...(hit.row.viewId === "core.text" && !inRow
          ? { rowInsetY: fieldInsetY }
          : {}),
        ...(inRow
          ? {
              inRow: {
                look: tokens.nodeLook,
                get nodeTop() {
                  sceneVersion();
                  return (
                    paintedNodeFor(nodeId) ??
                    rowNodeOf(nodeId)?.node ??
                    hit.node
                  ).y;
                },
                get nodeBottom() {
                  sceneVersion();
                  const node =
                    paintedNodeFor(nodeId) ??
                    rowNodeOf(nodeId)?.node ??
                    hit.node;
                  return node.y + node.layout.height;
                },
                get nodeLeft() {
                  sceneVersion();
                  return (
                    paintedNodeFor(nodeId) ??
                    rowNodeOf(nodeId)?.node ??
                    hit.node
                  ).x;
                },
                get nodeRight() {
                  sceneVersion();
                  const node =
                    paintedNodeFor(nodeId) ??
                    rowNodeOf(nodeId)?.node ??
                    hit.node;
                  return node.x + node.layout.width;
                },
                sideEdges: {
                  ...rowSideEdges(hit.node.layout.rows, hit.row),
                  ...(renderer
                    .getLensCapabilities()
                    .widgetRowAffordance?.(hit.node, hit.row) === undefined
                    ? {}
                    : { right: false }),
                },
                storedAtOpen: stored ?? null,
                ...(hit.row.subgraphMark === undefined
                  ? {}
                  : { subgraphMark: true }),
                ...(hit.row.optional === true
                  ? { optional: true as const }
                  : {}),
                ...(hit.row.recordSelection === undefined
                  ? {}
                  : { recordSelectionDepth: hit.row.recordSelection.depth }),
                handOff: (popover = true) =>
                  setRowHandedOff(popover ? untrack(editor) : undefined),
                ...(help === undefined ? {} : { help }),
                ...(caret === undefined || hit.row.viewId !== "core.line"
                  ? {}
                  : { caret }),
                ...(hit.row.controllerMode === undefined
                  ? {}
                  : { controllerMode: hit.row.controllerMode }),
                ...(rowRepresentationOf(tab, hit.node, hit.row) === undefined
                  ? {}
                  : {
                      representation: rowRepresentationOf(
                        tab,
                        hit.node,
                        hit.row,
                      )!,
                    }),
                ...(automatic === undefined
                  ? {}
                  : {
                      automatic,
                      retryAutomatic: () => {
                        const call = automatic().call;
                        if (call === undefined || isReadOnlyTab(tab)) return;
                        return lookupDemandFor(
                          props.app.backendForTab(tab).lookups,
                        ).refresh(
                          hit.node.node.type,
                          lookupNodeKey(tab, nodeId),
                          call,
                          () => true,
                        );
                      },
                    }),
                ...(rowLookups === undefined ? {} : { lookups: rowLookups }),
              },
            }
          : {}),
        initial:
          widgetKind === undefined ? JSON.stringify(value, null, 2) : value,
        ...(missingAssetDigest === undefined ? {} : { missingAssetDigest }),
        ...(viewInstancePath(tab) === undefined
          ? {}
          : { instancePath: viewInstancePath(tab)! }),
        ...(widgetView?.editorUi === undefined
          ? {}
          : {
              hostUi: {
                provider: widgetView.editorUi,
                data: {
                  value: value ?? null,
                  widget: {
                    type: spec.widgetType,
                    options: spec.options as Json,
                  },
                  target: {
                    kind: "input",
                    graphId: valueGraphId,
                    nodeId: valueNodeId,
                    inputId: valueKey,
                  },
                },
                ...(widgetEditorSize === undefined
                  ? {}
                  : { sizing: widgetEditorSize }),
              },
            }),
      });
    }

    /**
     * Number, slider, seed and single-line text rows, and choices, are edited
     * in their own row when the canvas edits in the row; every other kind
     * keeps its card.
     */
    function editsInRow(
      tab: Tab,
      node: SceneNode,
      row: Extract<Hit, { kind: "widget" }>["row"],
    ): boolean {
      if (renderer.getDesignTokens().widgetEditing !== "in-row") return false;
      const choice =
        row.viewId === "core.select" || row.viewId === "core.multiSelect";
      const file =
        row.viewId === "core.asset" &&
        assetQuickListAllowed(
          row.spec,
          fileRowLiteralType(row),
          registry()?.mergeableTypes,
        );
      if (
        ![
          "core.number",
          "core.slider",
          "core.line",
          "core.color",
          "core.integerColor",
          "core.saveTarget",
          "core.mount",
        ].includes(row.viewId) &&
        !choice &&
        !file
      )
        return false;
      if (widgetRegistry().kind(row.spec.widgetType) === undefined)
        return false;
      if (
        widgetRegistry()
          .viewsFor(row.spec.widgetType)
          .find((view) => view.id === row.viewId)?.editorUi !== undefined
      )
        return false;
      const reg = registry();
      const schema = reg
        ? documentResolver(tab.store.doc, reg.resolve)(node.node.type)
        : undefined;
      return !(
        schema?.body.some(
          (item) => item.kind === "described" && item.id === row.valueKey,
        ) ?? false
      );
    }

    // A node by id, or the Inputs panel's field face, whose rows take the
    // keyboard like a node's; `wired` holds the panel rows wired outside.
    const rowNodeOf = (
      id: string,
    ):
      | {
          node: SceneNode;
          wired?: Readonly<Record<string, { readonly value?: Json }>>;
        }
      | undefined => {
      const scene = renderer.getScene();
      const node = scene.nodes.find((item) => item.id === id);
      if (node !== undefined) return { node };
      for (const bnode of scene.boundaryNodes) {
        const face = boundaryFieldNode(bnode);
        if (face?.id === id) return { node: face, wired: bnode.fields!.wired };
      }
      return undefined;
    };

    function rowIsDriven(nodeId: string, row: WidgetLayoutRow): boolean {
      // Selectors and Repeat modes control the wire rather than editing its value.
      return (
        row.selector === undefined &&
        row.repeatPin === undefined &&
        (companionInputs.get(nodeId)?.has(row.address.port) === true ||
          scene.links.some(
            (link) =>
              link.drivesValue !== false &&
              link.to.kind === "port" &&
              link.to.node === nodeId &&
              link.to.port === row.address.port,
          ) ||
          Object.hasOwn(rowNodeOf(nodeId)?.wired ?? {}, row.valueKey))
      );
    }

    assetFieldTargetCurrent = (ed) => {
      // Core subscribers can validate before Solid has mirrored a tab replacement.
      const tab = props.app.tabs
        .get()
        .find(
          (item) =>
            item.id === (props.host?.tabId() ?? props.app.activeTabId.get()),
        );
      if (
        ed.target.kind !== "input" ||
        tab === undefined ||
        tab !== ed.tab ||
        currentGraphId(tab) !== ed.graphId ||
        JSON.stringify(viewInstancePath(tab) ?? []) !==
          JSON.stringify(ed.instancePath ?? [])
      )
        return false;
      const node = rowNodeOf(ed.target.nodeId)?.node;
      const match =
        node === undefined ? undefined : widgetEditorTarget(ed, [node]);
      return match !== undefined && !rowIsDriven(match.node.id, match.row);
    };

    assetImportSpaceOf = (ed) => {
      const target = ed.target;
      if (target.kind !== "input") return undefined;
      const node = paintedNodeFor(target.nodeId);
      if (node === undefined || node.layout.minimized) return undefined;
      const row = node.layout.rows.find(
        (row) => row.kind === "fieldStatus" && row.valueKey === target.valueKey,
      );
      if (row?.kind !== "fieldStatus") return undefined;
      const pad = canvasPaintTokens.node.editorSpace.pad;
      return {
        nodeId: node.id,
        node: {
          x: node.x,
          y: node.y,
          width: node.layout.width,
          height: node.layout.height,
        },
        space: {
          x: row.inset - pad,
          y: row.y,
          width: node.layout.width - row.inset * 2 + pad * 2,
          height: row.height,
        },
      };
    };

    // Tab never leaves the node: past its last stop it goes to the first. A
    // row that a wire drives is skipped, and a closed section's rows are not
    // laid out.
    editsRowsInPlace = () =>
      renderer.getDesignTokens().widgetEditing === "in-row";
    moveEditorRow = (from, direction) => {
      const tab = activeTab();
      const found = rowNodeOf(from.nodeId);
      const node = found?.node;
      // Zoomed out to the overview, rows cannot be clicked and Tab does nothing.
      if (
        tab === undefined ||
        node === undefined ||
        renderer.getDetailLevel() === "overview"
      )
        return false;
      // Buttons keep their place even while disabled or working. A field or
      // text edited in place opens; other rows only take the focus.
      const opensInPlace = (row: WidgetLayoutRow): boolean =>
        (row.viewId === "core.text" || row.viewId === "core.line") &&
        widgetRegistry()
          .viewsFor(row.spec.widgetType)
          .find((view) => view.id === row.viewId)?.editorUi === undefined;
      const stops = node.layout.rows.filter(
        (
          row,
        ): row is WidgetLayoutRow | Extract<LayoutRow, { kind: "button" }> =>
          row.kind === "button" ||
          (!isReadOnlyTab(tab) &&
            row.kind === "widget" &&
            !row.inert &&
            !rowIsDriven(node.id, row)),
      );
      const index = stops.findIndex((row) =>
        row.kind === "button"
          ? "buttonId" in from && row.buttonId === from.buttonId
          : "valueKey" in from && row.valueKey === from.valueKey,
      );
      if (
        stops.length === 0 ||
        (index < 0 && ("valueKey" in from || "buttonId" in from))
      )
        return false;
      const start = index < 0 ? (direction === 1 ? -1 : 0) : index;
      const row = stops[(start + direction + stops.length) % stops.length]!;
      const width = row.width ?? node.layout.width - row.inset * 2;
      // A row partly outside the canvas moves into view by the least needed.
      const viewport = renderer.getViewport();
      const left = (node.x + row.inset) * viewport.scale + viewport.x;
      const top = (node.y + row.y) * viewport.scale + viewport.y;
      const right = left + width * viewport.scale;
      const bottom = top + row.height * viewport.scale;
      const dx =
        left < 0
          ? -left
          : right > canvasEl.clientWidth
            ? canvasEl.clientWidth - right
            : 0;
      const dy =
        top < 0
          ? -top
          : bottom > canvasEl.clientHeight
            ? canvasEl.clientHeight - bottom
            : 0;
      if (dx !== 0 || dy !== 0)
        renderer.setViewport({
          ...viewport,
          x: viewport.x + dx,
          y: viewport.y + dy,
        });
      if (row.kind === "button") {
        setRowFocus(buttonFocusAt(tab, node, row));
      } else if (editsInRow(tab, node, row) || opensInPlace(row)) {
        setRowFocus(undefined);
        openWidgetEditor(rowHit(node, row));
      } else {
        canvasEl.focus();
        focusEditorRow({ nodeId: node.id, valueKey: row.valueKey });
      }
      return true;
    };

    const rowHit = (
      node: SceneNode,
      row: WidgetLayoutRow,
    ): Extract<Hit, { kind: "widget" }> => {
      const width = renderer.widgetContentWidth(node, row);
      return {
        kind: "widget",
        node,
        row,
        x: node.x + row.inset,
        y: node.y + row.y,
        width,
        height: row.height,
        localX: width / 2,
        localY: row.height / 2,
      };
    };

    // A field's switchable looks for the side part, unless the view is
    // read-only or the row is only offered.
    rowRepresentationOf = (
      tab: Tab,
      node: SceneNode,
      row: WidgetLayoutRow,
    ): RowRepresentation | undefined => {
      if (
        isReadOnlyTab(tab) ||
        row.ghost === true ||
        row.materialize !== undefined
      )
        return undefined;
      const choices = widgetRepresentationChoices(
        row.spec,
        row.representationId,
      );
      if (choices === undefined) return undefined;
      return {
        ...widgetRepresentationAddress(rowHit(node, row), currentGraphId(tab)),
        ...choices,
      };
    };

    const buttonFocusAt = (
      tab: Tab,
      node: SceneNode,
      row: Extract<LayoutRow, { kind: "button" }>,
    ): RowFocusState => {
      const place = buttonPlaceOf(tab, node.id, row.buttonId, false, row.label);
      const box = buttonFieldBox(place)!;
      const busy = buttonPresses.isBusy(place);
      const availability = buttonAvailabilityOf(place);
      const disabled = !busy && !availability.enabled;
      const help =
        disabled && !availability.enabled ? availability.reason : row.tooltip;
      return {
        ...box,
        tabId: tab.id,
        graphId: currentGraphId(tab),
        nodeId: node.id,
        button: { id: row.buttonId, label: row.label, disabled, busy },
        ...(help === undefined ? {} : { help }),
      };
    };
    createEffect(() => {
      buttonPresses.states();
      untrack(() => {
        const focus = rowFocus();
        const tab = activeTab();
        const node =
          focus === undefined ? undefined : rowNodeOf(focus.nodeId)?.node;
        const row = node?.layout.rows.find(
          (item) =>
            item.kind === "button" && item.buttonId === focus?.button?.id,
        );
        if (
          focus?.button !== undefined &&
          tab !== undefined &&
          node !== undefined &&
          row?.kind === "button"
        )
          setRowFocus(buttonFocusAt(tab, node, row));
      });
    });

    const rowFocusAt = (
      tab: Tab,
      node: SceneNode,
      row: WidgetLayoutRow,
    ): Extract<RowFocusState, { valueKey: string }> => {
      const tokens = renderer.getDesignTokens();
      const inset = tokens.rowGeometry.fieldInsetY;
      const reg = registry();
      const schema = reg
        ? documentResolver(tab.store.doc, reg.resolve)(node.node.type)
        : undefined;
      const item = schema?.body.find(
        (candidate) =>
          candidate.kind === "input" && candidate.id === row.inputId,
      );
      const driven = rowIsDriven(node.id, row);
      const help =
        [
          ...(row.readOnly ? [message("fieldSide.readOnly")] : []),
          ...(row.disabled
            ? [row.disabledReason || message("fieldSide.disabled")]
            : []),
          ...(!driven && item?.kind === "input" && item.tooltip
            ? [item.tooltip]
            : []),
        ].join(". ") || undefined;
      const declared =
        row.recordSelection !== undefined && row.recordSelection.depth > 0
          ? undefined
          : effectiveWidgetDefault(row.spec);
      const panelWire = rowNodeOf(node.id)?.wired?.[row.valueKey];
      const companion =
        renderer.fieldCompanion(node.id, row.valueKey) ??
        (panelWire === undefined
          ? undefined
          : panelWire.value === undefined
            ? { value: null, state: "unknown" as const }
            : { value: panelWire.value });
      const storedValue = Object.hasOwn(node.node.values, row.valueKey)
        ? node.node.values[row.valueKey]
        : declared;
      const stored = formatReadOnlyWidgetValue(storedValue, row.spec);
      const optionsState =
        node.elaborated === undefined
          ? undefined
          : elabInputsOf(node.elaborated).find(
              (input) => input.spec.id === row.inputId,
            )?.looked?.["options"];
      const missingChoice =
        !driven &&
        row.viewId === "core.select" &&
        row.spec.remote === undefined &&
        storedValue !== undefined &&
        storedValue !== null &&
        (optionsState === undefined ||
          ["ready", "stale", "paused"].includes(optionsState.state)) &&
        !normalizedComboOptions(row.spec).some(
          (option) => option.value === storedValue,
        );
      const unknown =
        companion === undefined ||
        companion.state === "nothing" ||
        companion.state === "unknown";
      const unbounded =
        row.spec.element !== undefined ||
        !["INT", "FLOAT", "COLOR", "BOOLEAN"].includes(row.spec.widgetType);
      const arriving = !driven ? undefined : unknown ? (
        <CanvasRowAbsence
          state={companion?.state === "nothing" ? "nothing" : "unknown"}
          stored={stored}
        />
      ) : (
        <>
          <p class="dinkster-canvas-side-result">
            {canvasSideText(
              message("fieldSide.wireBrings", {
                value: formatReadOnlyWidgetValue(companion.value, row.spec),
              }),
            )}
          </p>
          <p class="dinkster-canvas-side-result">
            {canvasSideText(
              message("fieldSide.fieldStored", { value: stored }),
            )}
          </p>
        </>
      );
      // The default reads as the closed row would read it, in full.
      let defaultText =
        declared === undefined
          ? undefined
          : widgetValueText(widgetRegistry(), row.viewId, declared, row.spec);
      if (defaultText === undefined && declared !== undefined)
        defaultText = formatReadOnlyWidgetValue(declared, row.spec);
      return {
        tabId: tab.id,
        graphId: currentGraphId(tab),
        nodeId: node.id,
        valueKey: row.valueKey,
        ...(!driven &&
        (row.viewId === "core.select" || row.viewId === "core.multiSelect")
          ? {
              readout: {
                label: row.name ?? row.label,
                value:
                  storedValue === undefined
                    ? stored
                    : (widgetValueText(
                        widgetRegistry(),
                        row.viewId,
                        storedValue,
                        row.spec,
                      ) ?? stored),
                choice: true,
              },
            }
          : {}),
        rect: {
          x: node.x + row.inset,
          y: node.y + row.y + inset,
          width: renderer.widgetContentWidth(node, row),
          height: row.height - inset * 2,
        },
        look: tokens.nodeLook,
        nodeTop: node.y,
        nodeBottom: node.y + node.layout.height,
        nodeLeft: node.x,
        nodeRight: node.x + node.layout.width,
        sideEdges: {
          ...rowSideEdges(node.layout.rows, row),
          ...(renderer
            .getLensCapabilities()
            .widgetRowAffordance?.(node, row) === undefined
            ? {}
            : { right: false }),
        },
        ...(defaultText == null ? {} : { defaultText }),
        ...(missingChoice ? { keptValue: String(storedValue) } : {}),
        ...(help === undefined ? {} : { help }),
        ...(arriving === undefined ? {} : { arriving }),
        sideFullWidth: driven && unknown && unbounded,
        unboundedValue: unbounded,
        ...(rowRepresentationOf(tab, node, row) === undefined
          ? {}
          : { representation: rowRepresentationOf(tab, node, row)! }),
      };
    };

    // A row that cannot be edited explains itself: a click shows these lines
    // beside it in a neutral side part, with no outline and no field. The
    // next press anywhere or Escape closes them; Tab moves on as from the row.
    let closedNote:
      | { readonly nodeId: string; readonly valueKey: string }
      | undefined;
    showRowNote = (from, note) => {
      const tab = activeTab();
      const node = rowNodeOf(from.nodeId)?.node;
      const row = node?.layout.rows.find(
        (item) => item.kind === "widget" && item.valueKey === from.valueKey,
      );
      if (
        tab === undefined ||
        node === undefined ||
        row?.kind !== "widget" ||
        !editsRowsInPlace()
      )
        return;
      // The press that closed this row's note does not open it again.
      const closed = closedNote;
      closedNote = undefined;
      if (closed?.nodeId === from.nodeId && closed.valueKey === from.valueKey)
        return;
      setRowFocus({ ...rowFocusAt(tab, node, row), note });
      canvasEl.focus();
    };

    focusEditorRow = (from, options = {}) => {
      const tab = activeTab();
      const node = rowNodeOf(from.nodeId)?.node;
      const row = node?.layout.rows.find(
        (item) => item.kind === "widget" && item.valueKey === from.valueKey,
      );
      if (
        tab === undefined ||
        node === undefined ||
        row?.kind !== "widget" ||
        row.inert ||
        !editsRowsInPlace()
      ) {
        setRowFocus(undefined);
        return;
      }
      setRowFocus({ ...rowFocusAt(tab, node, row), ...options });
      if (!options.tooltipOnly) canvasEl.focus();
    };

    openFocusedRow = (): void => {
      const focus = rowFocus();
      if (focus === undefined || focus.note !== undefined) return;
      const node = rowNodeOf(focus.nodeId)?.node;
      if (focus.button !== undefined) {
        if (node === undefined || refuseFrozenEdit()) return;
        const place = buttonPlaceOf(
          activeTab()!,
          node.id,
          focus.button.id,
          false,
          focus.button.label,
        );
        if (buttonPresses.isBusy(place)) buttonPresses.cancel(place);
        else if (buttonAvailabilityOf(place).enabled)
          void buttonPresses.press(place);
        return;
      }
      const row = node?.layout.rows.find(
        (item) => item.kind === "widget" && item.valueKey === focus.valueKey,
      );
      if (node === undefined || row?.kind !== "widget") {
        setRowFocus(undefined);
        return;
      }
      // A toggle and an editor's fold keep the focus, so another press turns them back.
      if (
        row.viewId !== "core.toggle" &&
        IN_NODE_EDITORS[row.viewId] === undefined
      )
        setRowFocus(undefined);
      openWidgetEditor(rowHit(node, row));
    };

    // While a row has the focus, Tab moves on, Space and Enter act on the
    // row (a toggle flips, anything else opens), and Escape gives the focus
    // back to the canvas. Every other key does what it does on the canvas.
    onRowFocusKey = (event: KeyboardEvent): void => {
      const focus = rowFocus();
      if (focus?.markOnly) {
        setRowFocus(undefined);
        return;
      }
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey)
        return;
      if (focus === undefined) {
        const selected = controller.getSelection();
        if (
          event.key === "Tab" &&
          editsRowsInPlace() &&
          selected.size === 1 &&
          moveEditorRow({ nodeId: [...selected][0]! }, event.shiftKey ? -1 : 1)
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      const from =
        focus.button === undefined
          ? { nodeId: focus.nodeId, valueKey: focus.valueKey }
          : { nodeId: focus.nodeId, buttonId: focus.button.id };
      if (event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        moveEditorRow(from, event.shiftKey ? -1 : 1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setRowFocus(undefined);
        canvasEl.focus();
      } else if (
        (event.key === "Enter" || event.key === " ") &&
        focus.note === undefined
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (focus.button === undefined || !event.repeat) openFocusedRow();
      }
    };
    canvasEl.addEventListener("keydown", onRowFocusKey, true);
    // The outline shows only while the keyboard put the focus there.
    const clearRowFocus = (): void => {
      const focus = untrack(rowFocus);
      closedNote =
        focus?.note === undefined || focus.button !== undefined
          ? undefined
          : { nodeId: focus.nodeId, valueKey: focus.valueKey };
      setRowFocus(undefined);
    };
    const onRowFocusBlur = (event: FocusEvent): void => {
      // Inspection's Representation control takes focus without leaving the row.
      if (
        event.relatedTarget instanceof Element &&
        event.relatedTarget.closest('[data-testid="row-focus"]')
      )
        return;
      clearRowFocus();
    };
    canvasEl.addEventListener("pointerdown", clearRowFocus, true);
    canvasEl.addEventListener("blur", onRowFocusBlur);
    onCleanup(() => {
      canvasEl.removeEventListener("keydown", onRowFocusKey, true);
      canvasEl.removeEventListener("pointerdown", clearRowFocus, true);
      canvasEl.removeEventListener("blur", onRowFocusBlur);
    });

    // A native modal owns the trusted backdrop pointerdown. After it closes,
    // hit-test the scene directly instead of replaying an untrusted event.
    openAssetWidgetAt = (clientX, clientY) => {
      const rect = canvasEl.getBoundingClientRect();
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      )
        return;
      if (document.elementFromPoint(clientX, clientY) !== canvasEl) return;
      const world = renderer.toWorld(clientX - rect.left, clientY - rect.top);
      const hit = hitTest(renderer.getScene(), world.x, world.y, {
        scale: renderer.getViewport().scale,
        detailLevel: renderer.getDetailLevel(),
        widgetContentWidth: (node, row) =>
          renderer.widgetContentWidth(node, row),
      });
      if (
        hit.kind === "widget" &&
        hit.localX <= hit.width &&
        hit.row.spec.widgetType === "ASSET"
      )
        openWidgetEditor(hit);
    };

    // -- camera bookmarks ------------------------------------------------------
    // Animation (rAF loop, manual-input-wins cancellation) and jump-plan
    // validation live in bookmark-camera.ts (framework-free); the host keeps
    // press-gesture timing state and plan application below.

    // Press memory carries the owning Tab OBJECT (identity, not id - live
    // tab ids are document lineages, and opening another document with the
    // same lineage replaces the Tab while reusing its id): a double-press
    // gesture only exists within ONE tab session - a quick Shift+1 on tab A
    // then tab B (or A's replacement) must save two bookmarks, not delete
    // the second one's.
    let lastSavePress: { tab: Tab; slot: number; at: number } | undefined;
    let savePressTimer: ReturnType<typeof setTimeout> | undefined;
    let lastJumpPress: { tab: Tab; slot: number; at: number } | undefined;

    /**
     * Apply a validated bookmark jump: seed the viewport memory, restore
     * navigation, move the camera. Same-canvas jumps may animate; cross-canvas
     * jumps set the viewport immediately so both a different definition and a
     * different occurrence of one definition land without animation.
     */
    function jumpToBookmark(
      tab: Tab,
      bm: ViewBookmark,
      plan: BookmarkJumpPlan,
      mode: "animate" | "instant",
    ): void {
      props.app.setGraphViewport(tab.id, plan.target, plan.viewport);
      restoreNavigation(tab, bm.graphStack, bm.instancePath);
      if (plan.sameCanvas) {
        if (mode === "animate") {
          camera.animateTo(
            "view" in bm && bm.view !== undefined
              ? () =>
                  bookmarkViewportForView(bm.view, {
                    width: canvasEl.clientWidth,
                    height: canvasEl.clientHeight,
                  })
              : plan.viewport,
          );
        } else {
          camera.cancel();
          renderer.setViewport(plan.viewport);
        }
      } else renderer.setViewport(plan.viewport);
    }

    createEffect(() => {
      const request = boardWorkflowJump();
      const tab = activeTab();
      canvasClientRect();
      if (
        !request ||
        request.tab !== tab ||
        !hostFocused() ||
        canvasEl.clientWidth <= 0 ||
        canvasEl.clientHeight <= 0
      )
        return;
      untrack(() => {
        const plan = bookmarkJumpPlan(
          tab.store.doc,
          {
            graphStack: tab.graphStack.get(),
            instancePath: viewInstancePath(tab),
          },
          request.view,
          { width: canvasEl.clientWidth, height: canvasEl.clientHeight },
        );
        props.app.boardWorkflowJump.set(undefined);
        if (plan) jumpToBookmark(tab, request.view, plan, "instant");
      });
    });

    // -- keyboard: undo/redo/delete/bookmarks/clipboard -------------------------

    // The canvas only hears pointermove while it is the hit target, so an
    // overlay (Search Dinkster, the palette) hides the cursor exactly when a
    // placement gets armed. The window listeners store coordinates only (no
    // DOM reads); armPaletteEntry converts them to world space on demand.
    let lastClientPointer: { x: number; y: number } | undefined;
    const rememberWindowPointer = (e: PointerEvent): void => {
      lastClientPointer = { x: e.clientX, y: e.clientY };
      if (e.type === "pointerdown" && e.target === canvasEl) {
        const rect = canvasEl.getBoundingClientRect();
        const world = renderer.toWorld(
          e.clientX - rect.left,
          e.clientY - rect.top,
        );
        const node = hoveredNodeAt(renderer.getScene(), world.x, world.y);
        pointerDownPath =
          node?.frame?.instancePath ??
          node?.source?.instancePath ??
          activeTab()?.instancePath.get();
      }
      // Over the canvas or a preview's own controls, the pointer can be over a preview.
      setPreviewPointer(
        e.target === canvasEl ||
          (e.target instanceof Element &&
            e.target.closest(".node-output-pager, .node-media-overlay"))
          ? lastClientPointer
          : undefined,
      );
    };
    const forgetPreviewPointer = (e: PointerEvent): void => {
      if (e.relatedTarget === null) setPreviewPointer(undefined);
    };
    window.addEventListener("pointermove", rememberWindowPointer, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointerdown", rememberWindowPointer, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointerout", forgetPreviewPointer, {
      passive: true,
    });

    const showArmedPlacement = (
      placement: ArmedPlacement,
      pointer: { x: number; y: number },
    ): void => {
      const ghost = armedPlacementGhost(
        placement.displayName,
        pointer,
        placement.geometry,
      );
      controller.setPlacementGhost(ghost);
      if (placement.anchor?.linkDrop && placement.connectionOffset) {
        controller.setPaletteGhost(
          linkDropPaletteGhost(
            placement.anchor.linkDrop,
            ghost.x + placement.connectionOffset.x,
            ghost.y + placement.connectionOffset.y,
          ),
        );
      }
      canvasEl.dataset.placementGhost = "visible";
      props.app.placementStatus.set(undefined);
    };

    // pointerWorld is declared with the presence egress block above (the
    // controller's selection callback and these handlers share it).
    const rememberPointer = (e: PointerEvent): void => {
      const rect = canvasEl.getBoundingClientRect();
      if (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      ) {
        pointerWorld = undefined;
      } else {
        pointerWorld = renderer.toWorld(
          e.clientX - rect.left,
          e.clientY - rect.top,
        );
      }
      if (armedPlacement && pointerWorld) {
        showArmedPlacement(armedPlacement, pointerWorld);
      }
      publishPresence();
    };
    const forgetPointer = (): void => {
      pointerWorld = undefined;
      controller.setPlacementGhost(undefined);
      if (armedPlacement) controller.setPaletteGhost(undefined);
      delete canvasEl.dataset.placementGhost;
      if (armedPlacement)
        props.app.placementStatus.set(
          armedPlacementStatus(armedPlacement.displayName),
        );
      publishPresence();
    };
    const clearArmedPlacement = (): void => {
      armedPlacement?.unsubscribe();
      armedPlacement = undefined;
      pointerWorld = undefined;
      controller.setPlacementGhost(undefined);
      controller.setPaletteGhost(undefined);
      delete canvasEl.dataset.placementGhost;
      props.app.placementStatus.set(undefined);
      publishPresence();
    };
    // Group focus loss cancels the pointer-attached placement: committing
    // it later would insert into a pane the user has visibly left. Arming
    // only happens in the focused instance, so clearing the app-level
    // placement status here cannot clobber a sibling's.
    createEffect(() => {
      if (!hostFocused() && armedPlacement !== undefined) clearArmedPlacement();
    });
    const entrySchemaKey = (entry: PaletteEntry): string =>
      JSON.stringify({
        schema:
          entry.schema === undefined
            ? undefined
            : placementSchemaKey(entry.schema),
        blueprint: entry.blueprint,
      });
    const armedPlacementIsCurrent = (placement: ArmedPlacement): boolean => {
      const tab = activeTab();
      if (
        tab !== placement.tab ||
        currentGraphId(tab) !== placement.graphId ||
        props.app.backendForTab(tab).id !== placement.backendId ||
        tab.execution !== placement.frozenState ||
        isReadOnlyTab(tab) ||
        placement.graphRetired()
      )
        return false;
      return paletteEntries().some(
        (entry) =>
          entry.type === placement.entry.type &&
          entry.kind === placement.entry.kind &&
          entrySchemaKey(entry) === placement.schemaKey,
      );
    };
    armPaletteEntry = (entry, anchor): boolean => {
      const tab = activeTab();
      if (
        !tab ||
        frozen() ||
        entry.install !== undefined ||
        entry.type === "__dinkster.reroute"
      ) {
        clearArmedPlacement();
        return false;
      }
      armedPlacement?.unsubscribe();
      armedPlacement = undefined;
      controller.setPlacementGhost(undefined);
      controller.setPaletteGhost(undefined);
      delete canvasEl.dataset.placementGhost;
      props.app.placementStatus.set(undefined);
      const graphId = currentGraphId(tab);
      const [graphRetired, setGraphRetired] = createSolidSignal(
        tab.store.doc.graphs[graphId] === undefined,
      );
      const unsubscribe = tab.store.document.subscribe((document) => {
        if (document.graphs[graphId] === undefined) setGraphRetired(true);
      });
      const geometry = placementGeometryForEntry(entry);
      const drop = anchor?.linkDrop;
      const target =
        drop &&
        entry.schema &&
        autoConnectTarget(entry.schema, drop.anchorType, drop.seeking);
      const pin =
        target &&
        entry.schema &&
        palettePreviewLayout(
          entry.schema,
          defaultTokens,
          measure,
          widgetMeasure,
        ).layout.pins.find(
          (pin) =>
            pin.direction === drop!.seeking && pin.portId === target.port,
        );
      armedPlacement = {
        entry,
        displayName: entry.name,
        tab,
        graphId,
        backendId: props.app.backendForTab(tab).id,
        frozenState: tab.execution,
        geometry,
        anchor,
        connectionOffset: drop
          ? {
              x: drop.seeking === "in" ? 0 : geometry.width,
              y: pin ? pin.y : geometry.headerHeight,
            }
          : undefined,
        schemaKey: entrySchemaKey(entry),
        graphRetired,
        unsubscribe,
      };
      // Zero mouse movement required: seed the ghost from the last
      // window-level pointer position when the canvas has not heard a
      // pointermove (the pointer sat on an overlay when arming happened).
      if (pointerWorld === undefined)
        pointerWorld = seededPointerWorld(
          lastClientPointer,
          canvasEl.getBoundingClientRect(),
          (x, y) => renderer.toWorld(x, y),
        );
      if (pointerWorld) {
        showArmedPlacement(armedPlacement, pointerWorld);
      } else props.app.placementStatus.set(armedPlacementStatus(entry.name));
      return true;
    };
    canvasEl.addEventListener("pointermove", rememberPointer);
    canvasEl.addEventListener("pointerleave", forgetPointer);

    let fileDragDepth = 0;
    const acceptedFileTransfer = (
      transfer: DataTransfer | null,
    ): transfer is DataTransfer =>
      transfer !== null &&
      (transfer.types.includes(ASSET_DRAG_TYPE) ||
        transfer.types.includes("Files"));

    const externallyModalLocked = (): boolean =>
      modalPanel() !== "" ||
      document.querySelector('[aria-modal="true"]') !== null ||
      document.querySelector(".widget-editor[data-dismiss-blocked]") !== null;

    const fileDropDisabledReason = (): string | undefined => {
      if (externallyModalLocked()) return message("fileDrop.closeDialog");
      const tab = activeTab();
      if (tab === undefined) return message("fileDrop.noWorkflow");
      if (isReadOnlyTab(tab)) return message("fileDrop.returnToWorkflow");
      return undefined;
    };

    const dropRefused = (name: string, reason: string): void => {
      props.app.showTransientStatus(message("fileDrop.notAdded", { name }), {
        tone: "error",
        detail: reason,
        detailBelow: true,
      });
    };

    const tooLarge = (
      file: File,
      kind: string,
      tab: Tab,
    ): string | undefined => {
      if (desktopFileBridge()?.importFile) return undefined;
      const policy = assetUploadPolicy(
        kind,
        props.app.registryForTab(tab)?.uploadLimits,
      );
      return policy.maxBytes === undefined || file.size <= policy.maxBytes
        ? undefined
        : message("fileDrop.tooLarge", {
            size: formatByteSize(file.size),
            limit: policy.label ?? formatByteSize(policy.maxBytes),
          });
    };

    const fileKind = (
      mediaType: string,
    ): "media/image" | "media/audio" | "media/video" | "data/latent" =>
      mediaType.startsWith("video/")
        ? "media/video"
        : mediaType.startsWith("audio/")
          ? "media/audio"
          : mediaType === "application/x-comfy-latent"
            ? "data/latent"
            : "media/image";

    const fileDropNodeAt = (event: DragEvent) => {
      const element =
        event.target instanceof Element ? event.target : undefined;
      const target = element?.closest("[data-editor-target]")
        ? editor()?.target
        : undefined;
      const ownerId =
        element?.closest<HTMLElement>("[data-node-id]")?.dataset["nodeId"] ??
        (target?.kind === "input" ? target.nodeId : undefined);
      if (ownerId !== undefined) return paintedNodeFor(ownerId);
      const rect = canvasEl.getBoundingClientRect();
      const world = renderer.toWorld(
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
      return [...renderer.getScene().nodes]
        .reverse()
        .map((node) => paintedNodeFor(node.id) ?? node)
        .find(
          (item) =>
            item.frame === undefined &&
            world.x >= item.x &&
            world.x <= item.x + item.layout.width &&
            world.y >= item.y &&
            world.y <= item.y + item.layout.height,
        );
    };

    // DOM editors and players belong to their node even when another node
    // overlaps them. Canvas drops use the topmost painted node instead.
    const fileDropFieldAt = (
      event: DragEvent,
      mediaType: string,
      name: string,
    ) => {
      const tab = activeTab();
      if (tab === undefined || isReadOnlyTab(tab) || mediaType === "")
        return undefined;
      const node = fileDropNodeAt(event);
      if (
        node === undefined ||
        node.source !== undefined ||
        node.layout.minimized
      )
        return undefined;
      const rows = node.layout.rows.flatMap((row) => {
        if (
          row.kind !== "widget" ||
          row.readOnly ||
          row.disabled ||
          row.ghost === true ||
          row.spec === undefined ||
          !assetQuickListAllowed(
            row.spec,
            fileRowLiteralType(row),
            props.app.registryForTab(tab)?.mergeableTypes,
          ) ||
          rowIsDriven(node.id, row)
        )
          return [];
        const accept = row.spec.options["accept"];
        return Array.isArray(accept) &&
          mediaAcceptsFile(
            accept.filter((item): item is string => typeof item === "string"),
            mediaType,
            name,
          )
          ? [row]
          : [];
      });
      return rows.length === 1 ? { tab, node, row: rows[0]! } : undefined;
    };

    const draggedFileType = (transfer: DataTransfer): string => {
      if (transfer.types.includes(ASSET_DRAG_TYPE))
        return activeAssetDrag()?.asset.mediaType ?? "";
      const files = [...transfer.items].filter((item) => item.kind === "file");
      return files.length === 1 ? files[0]!.type : "";
    };

    const onFileDragEnter = (event: DragEvent): void => {
      if (!acceptedFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      fileDragDepth += 1;
    };

    const onFileDragOver = (event: DragEvent): void => {
      if (!acceptedFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      const field = fileDropFieldAt(
        event,
        draggedFileType(event.dataTransfer),
        "",
      );
      controller.setFileDropTarget(
        field === undefined
          ? undefined
          : { nodeId: field.node.id, valueKey: field.row.valueKey },
      );
    };

    const onFileDragLeave = (event: DragEvent): void => {
      if (!acceptedFileTransfer(event.dataTransfer)) return;
      fileDragDepth = Math.max(0, fileDragDepth - 1);
      if (fileDragDepth === 0) controller.setFileDropTarget(undefined);
    };

    const activeFileDrops = new Set<() => void>();
    // One drop or paste: the guards that keep its files with the tab, graph
    // and project they were dropped on, and the Load nodes it is adding.
    const startCanvasFileDrop = (frame?: SceneNode) => {
      let tab = activeTab()!;
      const navigationGraphId = currentGraphId(tab);
      const graphId = frame?.frame?.graphId ?? navigationGraphId;
      const frameOwned = frameOwnerGuard(frame, renderer.getScene());
      const instancePath = viewInstancePath(tab);
      const backend = props.app.backendForTab(tab);
      const project = activeProjectId();
      const abort = new AbortController();
      let graphRetired = false;
      let settled = false;
      let stopGraphOwnerWatch: (() => void) | undefined;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        activeFileDrops.delete(finish);
        abort.abort();
        stopWatches();
        stopGraphOwnerWatch?.();
        setPendingDropNodes((items) =>
          items.filter((item) => item.signal !== abort.signal),
        );
        setDropWorkflowChoice((choice) =>
          choice?.signal === abort.signal ? undefined : choice,
        );
      };
      const live = (): boolean => {
        const continuing = props.app.liveTabContinuing(tab.store);
        const current =
          !settled &&
          continuing !== undefined &&
          continuing.id ===
            (props.host?.tabId() ?? props.app.activeTabId.get()) &&
          activeProjectId() === project &&
          props.app.backendForTab(continuing) === backend &&
          !graphRetired &&
          currentGraphId(continuing) === navigationGraphId &&
          frameOwned(continuing.store.doc) &&
          !isReadOnlyTab(continuing) &&
          JSON.stringify(viewInstancePath(continuing)) ===
            JSON.stringify(instancePath) &&
          !externallyModalLocked();
        if (
          current &&
          (continuing !== tab || stopGraphOwnerWatch === undefined)
        ) {
          stopGraphOwnerWatch?.();
          tab = continuing;
          stopGraphOwnerWatch = watchFileDropGraphOwner({
            graphId,
            navigationGraphId,
            graphStillOwned: frameOwned,
            instancePath,
            instancePathSignal: tab.instancePath,
            document: tab.store.document,
            graphStack: tab.graphStack,
            cancel: finish,
            onRetired: () => {
              graphRetired = true;
            },
          });
        }
        if (!current) finish();
        return current;
      };
      const check = (): void => {
        live();
      };
      const watches = [
        props.app.activeTabId.subscribe(check),
        props.app.tabs.subscribe(check),
        props.app.tabTargets.subscribe(check),
        // Split layout changes can retarget this editor to another tab
        // without the app-global active tab moving.
        props.app.editorSplits.layout.subscribe(check),
      ];
      const stopWatches = (): void => {
        for (const stop of watches.splice(0)) stop();
      };
      activeFileDrops.add(finish);
      let running = 0;
      return {
        get tab() {
          return tab;
        },
        backend,
        graphId,
        navigationGraphId,
        frame,
        signal: abort.signal,
        live,
        finish,
        /** Ends the drop once its last node is added or refused. */
        hold: () => {
          running += 1;
        },
        release: () => {
          running -= 1;
          if (running === 0) finish();
        },
      };
    };
    type CanvasFileDrop = ReturnType<typeof startCanvasFileDrop>;

    // A loader that shows the file's picture shows "Adding" where the picture
    // will be, at the size the renderer gives that kind's preview. One that
    // names a folder shows it under its outputs, so removing it moves nothing.
    const pendingDropLayout = (
      loader: DropLoader,
      node: NodeData,
      mediaType: string,
      typeDisplayNames?: ReadonlyMap<string, string>,
    ) => {
      const base = layoutNode(
        loader.schema,
        node,
        { ...defaultTokens, typeDisplayNames },
        measure,
        widgetMeasure,
      );
      if (loader.input.widget?.place === true) {
        const height =
          defaultTokens.rowHeight * 2 +
          canvasPaintTokens.node.editorSpace.pad * 2;
        return {
          ...base,
          height: base.height + height,
          minHeight: base.minHeight + height,
          status: {
            x: defaultTokens.padX,
            y: base.height - defaultTokens.padBottom,
            width: base.width - defaultTokens.padX * 2,
            height,
          },
        };
      }
      const audio = mediaType.startsWith("audio/")
        ? canvasPaintTokens.node.audioPreview
        : undefined;
      const tokens =
        audio === undefined
          ? defaultTokens
          : {
              ...defaultTokens,
              previewMinHeight: audio.minHeight,
              previewDefaultHeight: audio.minHeight,
            };
      const widen = (layout: NodeLayout, minWidth: number): NodeLayout => ({
        ...projectNodeLayoutWidth(layout, Math.max(layout.width, minWidth)),
        minWidth: Math.max(layout.minWidth, minWidth),
      });
      let layout = withPreviewRegion(
        mediaType.startsWith("video/")
          ? widen(base, canvasPaintTokens.node.videoPreview.minWidth)
          : base,
        tokens,
      );
      if (audio !== undefined) layout = widen(layout, audio.minWidth);
      const picture = layout.preview!;
      return {
        ...layout,
        status: {
          x: picture.x,
          y: picture.y + tokens.previewCaptionHeight,
          width: picture.width,
          height: picture.height - tokens.previewCaptionHeight,
        },
      };
    };

    // The Load node is drawn where it will go, with the file named in its
    // field and "Adding" in place of its picture. The workflow changes once,
    // when the file is added; a refused file leaves no node and no undo step.
    const addLoadNode = async (
      drop: CanvasFileDrop,
      p: {
        readonly files: readonly File[];
        readonly mediaType: string;
        readonly loader: DropLoader;
        readonly position: { readonly x: number; readonly y: number };
        readonly placement?: LinkDropContext["destination"];
      },
    ): Promise<void> => {
      drop.hold();
      const own = new AbortController();
      const stop = (): void => own.abort();
      drop.signal.addEventListener("abort", stop);
      let unshow = (): void => {};
      try {
        const tab = drop.tab;
        const name = p.files[0]!.name;
        if (drop.backend.protocol !== "dinkster") {
          dropRefused(name, message("fileDrop.needsEngine"));
          return;
        }
        const connection = drop.backend.connection;
        const kind = fileKind(p.mediaType);
        const valueKey = p.loader.input.id;
        let folder:
          | { readonly mount: string; readonly name: string }
          | undefined;
        if (p.loader.input.widget?.place === true) {
          const mount = (await engineMountSettingsRead(connection)())
            .importMount;
          if (!drop.live()) return;
          if (mount === undefined) {
            dropRefused(name, message("fileDrop.noImportFolder"));
            return;
          }
          const now = new Date();
          const two = (value: number) => String(value).padStart(2, "0");
          folder = {
            mount,
            name: `dropped-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`,
          };
        }
        const shown: Json =
          folder !== undefined
            ? `mounts/${folder.mount}/${folder.name}`
            : {
                digest: `blake3:${"0".repeat(64)}`,
                name,
                size: p.files[0]!.size,
                mediaType: p.mediaType,
                virtualPath: "",
              };
        const node: NodeData = {
          id: asNodeId("__file_drop__"),
          type: p.loader.schema.type,
          title: p.loader.schema.displayName,
          values: {
            ...(defaultValuesOf(p.loader.schema) as Record<string, Json>),
            [valueKey]: shown,
          },
        };
        const layout = pendingDropLayout(
          p.loader,
          node,
          p.mediaType,
          props.app.registryForTab(tab)?.typeDisplayNames,
        );
        const total = p.files.reduce((sum, file) => sum + file.size, 0);
        const received = p.files.map(() => 0);
        const [progress, setProgress] = createSolidSignal<number | undefined>(
          0,
        );
        const pending: PendingDropNode = {
          tab,
          graphId: drop.navigationGraphId,
          signal: drop.signal,
          name,
          x: p.position.x,
          y: p.position.y,
          width: layout.width,
          height: layout.height,
          status: layout.status,
          progress,
          stop,
          paint: (canvas, scale) => {
            canvas.style.width = `${layout.width * scale}px`;
            canvas.style.height = `${layout.height * scale}px`;
            const painter = new CanvasRenderer(
              canvas,
              renderer.getDesignTokens(),
              widgetPainter(),
            );
            try {
              painter.setGridVisible(false);
              painter.setScene({
                graphId: "__file_drop__",
                nodes: [
                  { id: node.id, x: 0, y: 0, node, layout, isSubgraph: false },
                ],
                links: [],
                reroutes: [],
                netStubs: [],
                groups: [],
                boundaryNodes: [],
                diagnostics: [],
              });
              painter.setViewport({ x: 0, y: 0, scale });
              painter.renderNow();
            } finally {
              painter.dispose();
            }
          },
        };
        setPendingDropNodes((items) => [...items, pending]);
        unshow = () =>
          setPendingDropNodes((items) =>
            items.filter((item) => item !== pending),
          );
        const acceptValue = p.loader.input.widget?.options["accept"];
        const accept = Array.isArray(acceptValue)
          ? acceptValue.filter(
              (item): item is string => typeof item === "string",
            )
          : [];
        const assets: AssetRef[] = [];
        for (const [index, file] of p.files.entries()) {
          const body =
            file.type === p.mediaType || desktopFileBridge()?.importFile
              ? file
              : new File([file], file.name, { type: p.mediaType });
          const result = await importAssetFile(body, {
            baseUrl: drop.backend.baseUrl,
            connection,
            accept,
            kind,
            policy: assetUploadPolicy(
              kind,
              props.app.registryForTab(tab)?.uploadLimits,
            ),
            destination:
              folder === undefined
                ? {}
                : { mount: folder.mount, folder: folder.name },
            current: () => !own.signal.aborted && drop.live(),
            signal: own.signal,
            onProgress: (value) => {
              received[index] =
                value.phase === "copying" && value.total !== null
                  ? value.received
                  : file.size;
              setProgress(
                total > 0
                  ? Math.min(
                      1,
                      received.reduce((sum, item) => sum + item, 0) / total,
                    )
                  : undefined,
              );
            },
          });
          if (result === undefined || own.signal.aborted || !drop.live())
            return;
          assets.push(result.asset as AssetRef);
        }
        const value: Json =
          folder !== undefined
            ? assets[0]!.virtualPath.split("/").slice(0, -1).join("/")
            : (assets[0]! as unknown as Json);
        const local = {
          x: p.position.x - (drop.frame?.frame?.offsetX ?? 0),
          y: p.position.y - (drop.frame?.frame?.offsetY ?? 0),
        };
        const nodeId = drop.tab.store.predictedNodeId(drop.graphId);
        const outcome = await dispatchInsertion(
          drop.tab,
          dropLoaderInvocation(drop.graphId, local, p.loader, value),
          p.placement,
          () => {},
        );
        if (!outcome.ok) {
          dropRefused(
            name,
            outcome.diagnostics.map((item) => item.message).join(" "),
          );
          return;
        }
        if (nodeId !== undefined && activeTab() === drop.tab)
          controller.setSelection([
            placedSceneItemId(drop.frame, nodeId, renderer.getScene()),
          ]);
      } catch (error) {
        if (!own.signal.aborted && drop.live())
          dropRefused(
            p.files[0]!.name,
            error instanceof FileImportError
              ? error.message
              : failureMessage(error),
          );
      } finally {
        drop.signal.removeEventListener("abort", stop);
        unshow();
        drop.release();
      }
    };

    // A dropped workflow opens as it always has; a latent holding one opens
    // that workflow, or becomes Load Latent when it cannot open.
    const openDroppedWorkflow = async (
      drop: CanvasFileDrop,
      document: unknown,
      name: string,
      prompt?: JsonObject,
      origin: "open" | "drop" = "drop",
    ): Promise<boolean> => {
      drop.hold();
      try {
        return await props.app.importWorkflowFile(
          { name, text: async () => JSON.stringify(document) },
          drop.live,
          prompt,
          origin,
        );
      } finally {
        drop.release();
      }
    };

    // Shared ingress for local files entering the canvas, whether dropped or
    // pasted: the same guards, the same nodes, the same refusals.
    const ingestCanvasFiles = (
      files: readonly File[],
      position: { x: number; y: number },
      pointer: { x: number; y: number } | undefined,
      frame?: SceneNode,
      placement?: LinkDropContext["destination"],
    ): void => {
      const origin = pointer === undefined ? "open" : "drop";
      const disabled = fileDropDisabledReason();
      if (disabled !== undefined) {
        dropRefused(files[0]!.name, disabled);
        return;
      }
      const drop = startCanvasFileDrop(frame);
      drop.hold();
      void (async () => {
        const classified: {
          readonly file: File;
          readonly mediaType: string;
          readonly embedded?: {
            readonly workflow: unknown;
            readonly prompt?: JsonObject;
          };
        }[] = [];
        for (const file of files) {
          let existing: AssetRef | undefined;
          if (drop.backend.protocol === "dinkster") {
            try {
              existing = await resolveDroppedAsset(
                drop.backend.baseUrl,
                file,
                drop.live,
              );
            } catch (error) {
              if (drop.live()) dropRefused(file.name, (error as Error).message);
              continue;
            }
          }
          if (!drop.live()) return;
          if (existing !== undefined) {
            classified.push({ file, mediaType: existing.mediaType });
            continue;
          }
          const classification = await classifyDroppedFile(file);
          if (!drop.live()) return;
          if (classification.kind === "rejected")
            dropRefused(
              file.name,
              classification.code === "fileDrop.unsupported"
                ? message("fileDrop.noLoader")
                : classification.message,
            );
          else if (classification.kind === "workflow") {
            if (files.length === 1)
              await openDroppedWorkflow(
                drop,
                classification.document,
                file.name,
                undefined,
                origin,
              );
            else dropRefused(file.name, message("fileDrop.workflowAlone"));
          } else if (classification.kind === "latent") {
            if (
              classification.metadata.workflow !== undefined &&
              (await openDroppedWorkflow(
                drop,
                classification.metadata.workflow,
                "dropped-latent-workflow.json",
                undefined,
                origin,
              ))
            )
              continue;
            if (!drop.live()) return;
            classified.push({ file, mediaType: "application/x-comfy-latent" });
          } else
            classified.push({
              file,
              mediaType: classification.mediaType,
              ...("embeddedWorkflow" in classification &&
              classification.embeddedWorkflow !== undefined
                ? {
                    embedded: {
                      workflow: classification.embeddedWorkflow,
                      ...(classification.embeddedPrompt === undefined
                        ? {}
                        : { prompt: classification.embeddedPrompt }),
                    },
                  }
                : {}),
            });
        }
        const schemas = [
          ...(props.app.registryForTab(drop.tab)?.schemas.values() ?? []),
        ];
        const loaderFor = (
          item: (typeof classified)[number],
        ): DropLoader | undefined => {
          const loader = dropLoader(schemas, item.mediaType, item.file.name);
          if (loader === undefined)
            dropRefused(item.file.name, message("fileDrop.noLoader"));
          return loader;
        };
        const admitted = classified.filter((item) => {
          const problem = tooLarge(
            item.file,
            fileKind(item.mediaType),
            drop.tab,
          );
          if (problem !== undefined) dropRefused(item.file.name, problem);
          return problem === undefined;
        });
        // A picture or video that holds its workflow asks which one is meant.
        const only =
          admitted.length === 1 && files.length === 1
            ? admitted[0]!
            : undefined;
        if (only?.embedded !== undefined) {
          const loader = loaderFor(only);
          drop.hold();
          setDropWorkflowChoice({
            signal: drop.signal,
            name: only.file.name,
            video: only.mediaType.startsWith("video/"),
            x:
              pointer?.x ??
              canvasEl.getBoundingClientRect().left + canvasEl.clientWidth / 2,
            y:
              pointer?.y ??
              canvasEl.getBoundingClientRect().top + canvasEl.clientHeight / 2,
            open: () => {
              setDropWorkflowChoice(undefined);
              void openDroppedWorkflow(
                drop,
                only.embedded!.workflow,
                only.file.name,
                only.embedded!.prompt,
                only.mediaType.startsWith("video/") ? "open" : origin,
              ).finally(drop.release);
            },
            ...(loader === undefined
              ? {}
              : {
                  use: () => {
                    setDropWorkflowChoice(undefined);
                    void addLoadNode(drop, {
                      files: [only.file],
                      mediaType: only.mediaType,
                      loader,
                      position,
                      ...(placement === undefined ? {} : { placement }),
                    }).finally(drop.release);
                  },
                }),
            dismiss: () => {
              setDropWorkflowChoice(undefined);
              drop.release();
            },
          });
          return;
        }
        // Several pictures become one node reading them as a folder; every
        // other file becomes its own node, set out in a column.
        const pictures = admitted.filter((item) =>
          item.mediaType.startsWith("image/"),
        );
        const folderLoader =
          pictures.length > 1
            ? dropFolderLoader(schemas, pictures[0]!.mediaType)
            : undefined;
        const groups = [
          ...(folderLoader !== undefined
            ? [
                {
                  files: pictures.map((item) => item.file),
                  mediaType: pictures[0]!.mediaType,
                  loader: folderLoader,
                },
              ]
            : []),
          ...admitted
            .filter(
              (item) =>
                folderLoader === undefined ||
                !item.mediaType.startsWith("image/"),
            )
            .flatMap((item) => {
              const loader = loaderFor(item);
              return loader === undefined
                ? []
                : [{ files: [item.file], mediaType: item.mediaType, loader }];
            }),
        ];
        let y = position.y;
        for (const group of groups) {
          void addLoadNode(drop, {
            ...group,
            position: { x: position.x, y },
            ...(placement === undefined ? {} : { placement }),
          });
          // The next node goes under this one as it is drawn while adding.
          y +=
            pendingDropLayout(
              group.loader,
              {
                id: asNodeId("__file_drop__"),
                type: group.loader.schema.type,
                values: defaultValuesOf(group.loader.schema) as Record<
                  string,
                  Json
                >,
              },
              group.mediaType,
            ).height + defaultTokens.rowHeight;
        }
      })()
        .catch(() => {
          if (drop.live())
            dropRefused(files[0]!.name, message("fileDrop.readFailed"));
        })
        .finally(drop.release);
    };

    const onFileDrop = (event: DragEvent): void => {
      const transfer = event.dataTransfer;
      if (!acceptedFileTransfer(transfer)) return;
      event.preventDefault();
      event.stopPropagation();
      fileDragDepth = 0;
      controller.setFileDropTarget(undefined);
      if (transfer.types.includes(ASSET_DRAG_TYPE)) {
        try {
          const data = readAssetDrag(transfer.getData(ASSET_DRAG_TYPE));
          const disabled = fileDropDisabledReason();
          if (disabled !== undefined) {
            dropRefused(data.asset.name, disabled);
            return;
          }
          const tab = activeTab()!;
          const backend = props.app.backendForTab(tab);
          if (
            data.project !== activeProjectId() ||
            data.baseUrl !== backend.baseUrl
          ) {
            dropRefused(
              data.asset.name,
              "The file must come from this workflow's project and engine.",
            );
            return;
          }
          const asset = data.asset as unknown as Json;
          const field = fileDropFieldAt(
            event,
            data.asset.mediaType,
            data.asset.name,
          );
          if (field !== undefined) {
            const row = field.row;
            void props.app.dispatchEditTo(
              tab,
              widgetInputValueCommand(
                currentGraphId(tab),
                {
                  kind: "input",
                  nodeId: field.node.id,
                  valueKey: row.valueKey,
                  ...(row.familyOwner !== undefined
                    ? { familyOwner: row.familyOwner }
                    : {}),
                  ...(row.materialize !== undefined
                    ? { materialize: row.materialize }
                    : {}),
                  ...(row.selector !== undefined
                    ? { selector: row.selector }
                    : {}),
                },
                asset,
              ),
            );
            return;
          }
          if (fileDropNodeAt(event) !== undefined) return;
          const loader = dropLoader(
            [...(props.app.registryForTab(tab)?.schemas.values() ?? [])],
            data.asset.mediaType,
            data.asset.name,
          );
          if (!loader) {
            dropRefused(data.asset.name, message("fileDrop.noLoader"));
            return;
          }
          const rect = canvasEl.getBoundingClientRect();
          const world = renderer.toWorld(
            event.clientX - rect.left,
            event.clientY - rect.top,
          );
          void dispatchInsertion(
            tab,
            dropLoaderInvocation(
              currentGraphId(tab),
              { x: Math.round(world.x), y: Math.round(world.y) },
              loader,
              asset,
            ),
          );
        } catch (error) {
          dropRefused("Asset", failureMessage(error));
        }
        return;
      }
      const files = [...transfer.files];
      if (files.length === 0) return;
      // A file dropped onto a node's matching field fills that field; the
      // field changes only once the file is added, so a refusal loses nothing.
      const field =
        files.length === 1
          ? fileDropFieldAt(event, files[0]!.type, files[0]!.name)
          : undefined;
      if (field !== undefined && fileDropDisabledReason() === undefined) {
        const problem = tooLarge(
          files[0]!,
          fileKind(files[0]!.type),
          field.tab,
        );
        if (problem !== undefined) {
          dropRefused(files[0]!.name, problem);
          return;
        }
        const row = field.row;
        void assetFieldImports.start(
          {
            tab: field.tab,
            graphId: currentGraphId(field.tab),
            label: row.name ?? row.label,
            target: {
              kind: "input",
              nodeId: field.node.id,
              valueKey: row.valueKey,
              ...(row.familyOwner !== undefined
                ? { familyOwner: row.familyOwner }
                : {}),
              ...(row.materialize !== undefined
                ? { materialize: row.materialize }
                : {}),
              ...(row.selector !== undefined ? { selector: row.selector } : {}),
            },
            spec: row.spec,
            viewId: row.viewId,
            declaredType: fileRowLiteralType(row),
            ...(row.sourceFilename !== undefined
              ? { sourceFilename: row.sourceFilename }
              : {}),
            ...(props.app.registryForTab(field.tab)?.mergeableTypes !==
            undefined
              ? {
                  mergeableTypes: props.app.registryForTab(field.tab)!
                    .mergeableTypes!,
                }
              : {}),
            multiline: false,
            rect: {
              x: field.node.x,
              y: field.node.y + row.y,
              width: field.node.layout.width,
              height: row.height,
            },
            initial: field.node.node.values[row.valueKey] ?? null,
          },
          files[0]!,
          { remember: false },
          (reason) => dropRefused(files[0]!.name, reason),
        );
        return;
      }
      if (fileDropNodeAt(event) !== undefined) return;
      const rect = canvasEl.getBoundingClientRect();
      const world = renderer.toWorld(
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
      ingestCanvasFiles(
        files,
        { x: Math.round(world.x), y: Math.round(world.y) },
        { x: event.clientX, y: event.clientY },
      );
    };
    // Preview players and in-node editors are siblings of the canvas. Capture
    // their file drops before a native control can insert or open the file.
    const fileDropSurface = canvasEl.parentElement!;
    fileDropSurface.addEventListener("dragenter", onFileDragEnter, true);
    fileDropSurface.addEventListener("dragover", onFileDragOver, true);
    fileDropSurface.addEventListener("dragleave", onFileDragLeave, true);
    fileDropSurface.addEventListener("drop", onFileDrop, true);

    // -- presence ingress: remote cursors/selection into the renderer ------
    // Rebinds on tab switch, membership change, and graph navigation;
    // non-shared tabs paint no presence. The
    // projection filters to the CURRENT graph - a remote actor drilled into
    // a different subgraph has no world coordinates here.
    // Rebinding hygiene: a channel this canvas stops feeding must not keep
    // heartbeating its last on-canvas cursor (peers would see us frozen
    // mid-graph forever), and world coordinates never survive a tab or
    // graph change - a different camera means a different space.
    let boundChannel: PresenceChannel | undefined;
    let boundTabId: string | undefined;
    let boundGraph: string | undefined;
    const presenceProjector = new PresenceProjector((remotes, graph) => {
      const actors: PresenceActor[] = [];
      if (graph !== undefined) {
        for (const r of remotes.values()) {
          if (r.graph !== graph) continue;
          actors.push({
            id: r.actorId,
            label: actorLabel(r.actorId, r.identity, message),
            color: actorColor(r.actorId),
            selection: new Set(r.selection),
            rerouteSelection: new Set(r.reroutes),
            ...(r.cursor !== undefined ? { cursor: r.cursor } : {}),
            ...(r.hover !== undefined ? { hover: r.hover } : {}),
            ...(r.drag !== undefined ? { drag: r.drag } : {}),
            ...(r.link !== undefined ? { link: r.link } : {}),
            ...(r.view !== undefined ? { view: r.view } : {}),
          });
        }
      }
      renderer.setPresence(actors);
      // The minimap paints remote view rects from this same set; it has no
      // subscription of its own (its only trigger besides host calls is
      // the local viewport), so presence changes repaint it here.
      minimap.paint();
    });
    refreshPresenceProjection = () => presenceProjector.refresh();
    createEffect(() => {
      locale();
      presenceProjector.refresh();
    });
    createEffect(() => {
      // `stack` changes only for graph navigation, unlike docTick (which
      // changes for every local or remote document op). A node drop must not
      // tear down another actor's still-live drag projection.
      stack();
      docTick();
      registry();
      tabTargets();
      const tab = activeTab();
      const entry = tab !== undefined ? collabTabs().get(tab.id) : undefined;
      const channel = entry?.presence;
      const graph = tab !== undefined ? currentGraphId(tab) : undefined;
      if (armedPlacement && !armedPlacementIsCurrent(armedPlacement)) {
        clearArmedPlacement();
      }
      if (boundChannel !== undefined && boundChannel !== channel)
        boundChannel.blur();
      if (
        tab?.id !== boundTabId ||
        graph !== boundGraph ||
        channel !== boundChannel
      ) {
        // ALL positional egress state dies with the space it was measured
        // in; hover/drag ids may even name another graph's entities.
        pointerWorld = undefined;
        hoverNode = undefined;
        dragOffsets = undefined;
      }
      boundChannel = channel;
      boundTabId = tab?.id;
      boundGraph = graph;
      presenceProjector.bind(channel, graph);
      if (tab !== undefined) publishPresence();
    });

    const copySelection = async (): Promise<void> => {
      const tab = activeTab();
      if (!tab) return;
      const selection = lifecycleSelection();
      const instancePath =
        selection.frameId === undefined
          ? viewInstancePath(tab)
          : selection.instancePath;
      const graphId = selection.graphId;
      const scopeToken = `clipboard-${++clipboardScopeSeq}`;
      const membership =
        selection.groupMembership ??
        (selection.scene.groups.length === 0
          ? initialGroupMembership([])
          : initialGroupMembership(groupItemGeometry(selection.scene)));
      const surfaces = selectionSurfaces(scene, {
        nodes: controller.getSelection(),
        reroutes: controller.getRerouteSelection(),
        groups: controller.getGroupSelection(),
      });
      const envelope =
        surfaces.length > 1
          ? serializeSurfaceSelections(
              tab.store.doc,
              surfaces.map((surface) => {
                const source =
                  surface.nodes[0]?.source ??
                  surface.reroutes[0]?.source ??
                  surface.groups[0]?.source;
                const surfaceGraphId = source?.graphId ?? scene.graphId;
                const surfaceInstancePath =
                  scene.nodes.find((node) => node.id === source?.frameId)?.frame
                    ?.instancePath ?? viewInstancePath(tab);
                const nodes = scene.nodes.filter(
                  (node) => node.source?.frameId === source?.frameId,
                );
                const reroutes = scene.reroutes.filter(
                  (point) => point.source?.frameId === source?.frameId,
                );
                const groups = scene.groups.filter(
                  (group) => group.source?.frameId === source?.frameId,
                );
                const path =
                  scene.nodes.find((node) => node.id === source?.frameId)?.frame
                    ?.instancePath ??
                  viewInstancePath(tab) ??
                  [];
                return {
                  graphId: surfaceGraphId,
                  ...(path.length > 0
                    ? {
                        occurrenceOwner: {
                          instancePath: path.slice(0, -1) as never,
                          node: path.at(-1)! as never,
                        },
                      }
                    : {}),
                  ...(surfaceInstancePath === undefined
                    ? {}
                    : { instancePath: surfaceInstancePath }),
                  nodes: surface.nodes.map(
                    (node) => node.source?.nodeId ?? node.id,
                  ),
                  reroutes: surface.reroutes.map(
                    (point) => point.source?.id ?? point.id,
                  ),
                  groups: surface.groups.map(
                    (group) => group.source?.id ?? group.id,
                  ),
                  offset: { x: source?.offsetX ?? 0, y: source?.offsetY ?? 0 },
                  membership:
                    tab.store.doc.view.graphs[surfaceGraphId]
                      ?.groupMembership ??
                    remapGroupMembership(
                      groups.length === 0
                        ? initialGroupMembership([])
                        : initialGroupMembership(
                            groupItemGeometry({
                              ...scene,
                              nodes,
                              reroutes,
                              groups,
                            }),
                          ),
                      {
                        nodes: new Map(
                          nodes.map((node) => [
                            node.id,
                            node.source?.nodeId ?? node.id,
                          ]),
                        ),
                        reroutes: new Map(
                          reroutes.map((point) => [
                            point.id,
                            point.source?.id ?? point.id,
                          ]),
                        ),
                        groups: new Map(
                          groups.map((group) => [
                            group.id,
                            group.source?.id ?? group.id,
                          ]),
                        ),
                        boundary: new Map(),
                      },
                    ),
                };
              }),
            )
          : serializeSelection(
              tab.store.doc,
              graphId,
              {
                nodes: selection.nodeIds,
                reroutes: selection.rerouteIds,
                groups: selection.groupIds,
                ...(selection.instancePath.length > 0
                  ? {
                      occurrenceOwner: {
                        instancePath: selection.instancePath.slice(
                          0,
                          -1,
                        ) as never,
                        node: selection.instancePath.at(-1)! as never,
                      },
                    }
                  : {}),
              },
              scopeToken,
              membership,
              instancePath,
            );
      if (!envelope) return;
      const graph = tab.store.doc.graphs[graphId]!;
      const endpointTypes = clipboardSceneEndpointTypes(selection.scene);
      clipboardScopes.clear();
      clipboardScopes.set(scopeToken, {
        tab,
        graphId,
        instancePath,
        sources: new Map(
          (envelope.externalIncoming ?? []).flatMap((stub) => {
            const node = graph.nodes[stub.source.node];
            return node === undefined
              ? []
              : [[stub.source.node, node] as const];
          }),
        ),
        endpointTypes,
      });
      const text = JSON.stringify(envelope);
      clipboardFallback = text;
      await writeClipboardText(copyText, text);
    };

    const pasteSelection = async (
      anchor = pointerWorld,
      connectInputs = false,
      internalText?: string,
    ): Promise<void> => {
      // Owner capture BEFORE the clipboard await; the helper refuses to
      // commit if the tab closed, navigated, or froze during the read.
      // Selection is a view concern of the CURRENT canvas, so it only
      // updates when the invoking tab is still the active one.
      const tab = activeTab();
      if (!tab || refuseFrozenEdit()) return;
      const navigationInstancePath = viewInstancePath(tab);
      const navigationGraphId = currentGraphId(tab);
      const destination =
        anchor === undefined
          ? { graphId: navigationGraphId }
          : placementDestination(renderer.getScene(), anchor);
      const graphId = destination.graphId;
      const frame =
        destination.frameId === undefined
          ? undefined
          : renderer
              .getScene()
              .nodes.find((node) => node.id === destination.frameId);
      const instancePath = frame?.frame?.instancePath ?? navigationInstancePath;
      const localAnchor =
        anchor === undefined
          ? undefined
          : {
              x: anchor.x - (frame?.frame?.offsetX ?? 0),
              y: anchor.y - (frame?.frame?.offsetY ?? 0),
            };
      const target = captureLifecycleTarget(tab, navigationGraphId);
      const frameOwned = frameOwnerGuard(frame, renderer.getScene());
      // Graph INCARNATION latch (the AP7 blueprint contract): graph ids are
      // reusable after an undo-of-import, so the id matching again after
      // the read does not prove the gesture's graph survived. Watch the
      // owner document while the read is in flight: once the captured
      // graph is absent, the incarnation is dead for good.
      let graphRetired = false;
      const unsubscribe = tab.store.document.subscribe((document) => {
        if (
          document.graphs[graphId] === undefined ||
          !frameOwned(document) ||
          (navigationInstancePath !== undefined &&
            graphAtInstancePath(document, navigationInstancePath)?.id !==
              navigationGraphId)
        )
          graphRetired = true;
      });
      try {
        if (internalText === undefined) {
          const image = await readClipboardImage(() =>
            navigator.clipboard.read(),
          );
          if (!target.isCurrent() || graphRetired || isReadOnlyTab(tab)) return;
          if (image !== undefined) {
            const file = new File(
              [image.blob],
              pastedImageName(image.mediaType),
              { type: image.mediaType },
            );
            const rect = canvasEl.getBoundingClientRect();
            const position =
              anchor ?? renderer.toWorld(rect.width / 2, rect.height / 2);
            ingestCanvasFiles(
              [file],
              { x: Math.round(position.x), y: Math.round(position.y) },
              undefined,
              frame,
              destination,
            );
            return;
          }
        }
        await pasteClipboardIntoTab({
          readText: async () => {
            if (internalText !== undefined) return internalText;
            try {
              return await navigator.clipboard.readText();
            } catch {
              return clipboardFallback;
            }
          },
          graphId,
          ...(instancePath !== undefined ? { instancePath } : {}),
          navigationGraphId,
          ...(navigationInstancePath !== undefined
            ? { navigationInstancePath }
            : {}),
          currentNavigationInstancePath: () => viewInstancePath(tab),
          anchor: localAnchor,
          connectInputs,
          // The session's own allocation scope, not the collab UI map: a
          // workspace-promoted tab is a shared session (actor-scoped id
          // cursors) without ever appearing in collabTabs.
          ...(tab.store.allocationActor !== undefined
            ? { actor: tab.store.allocationActor }
            : {}),
          acceptExternal: (envelope, stub: ExternalIncomingStub) => {
            const token = envelope.scope?.token;
            const scope =
              token === undefined ? undefined : clipboardScopes.get(token);
            const sourceKey = clipboardEndpointKey(
              "tap" in stub.source ? "tap" : "output",
              stub.source.node,
              "tap" in stub.source ? stub.source.tap : stub.source.port,
            );
            const targetKey = clipboardEndpointKey(
              "input",
              stub.target.node,
              stub.target.port,
            );
            const currentTypes = clipboardSceneEndpointTypes(scene);
            const source = scope?.sources.get(stub.source.node);
            return (
              scope !== undefined &&
              source !== undefined &&
              props.app.liveTabContinuing(scope.tab.store) === tab &&
              scope.graphId === graphId &&
              JSON.stringify(scope.instancePath) ===
                JSON.stringify(instancePath) &&
              props.app.isContinuingNode(
                scope.tab.store,
                graphId,
                source,
                tab.store.doc.graphs[graphId]?.nodes[stub.source.node],
              ) &&
              scope.endpointTypes.has(targetKey) &&
              scope.endpointTypes.get(sourceKey) !== undefined &&
              scope.endpointTypes.get(sourceKey) === currentTypes.get(sourceKey)
            );
          },
          tabStillOpen: () => props.app.tabs.get().includes(tab),
          frozen: () => isReadOnlyTab(tab),
          currentGraphId: () => currentGraphId(tab),
          graphStillOwned: () =>
            !graphRetired &&
            (frame === undefined ||
              (target.isCurrent() &&
                renderer
                  .getScene()
                  .nodes.some(
                    (node) =>
                      node.id === frame.id && node.frame?.graphId === graphId,
                  ))),
          doc: () => tab.store.doc,
          dispatch: async (invocation) =>
            (
              await dispatchInsertion(
                tab,
                invocation,
                destination,
                (diagnostics) => {
                  if (
                    diagnostics.some(
                      (diagnostic) => diagnostic.code === "clipboard.recursive",
                    )
                  ) {
                    if (target.isCurrent()) reportGestureRefusal(diagnostics);
                  } else props.app.reportProblems(tab.id, diagnostics);
                },
              )
            ).ok,
          onPasted: (nodeIds, rerouteIds, groupIds) => {
            if (target.isCurrent())
              controller.setSelection(
                nodeIds.map((id) =>
                  placedSceneItemId(frame, id, renderer.getScene()),
                ),
                [],
                rerouteIds.map((id) =>
                  placedSceneItemId(frame, id, renderer.getScene(), "reroute"),
                ),
                groupIds.map((id) =>
                  placedSceneItemId(frame, id, renderer.getScene(), "group"),
                ),
              );
          },
        });
      } finally {
        unsubscribe();
        target.dispose();
      }
    };

    const pasteFromClipboard = async (
      anchor = pointerWorld,
      connectInputs = false,
    ): Promise<void> => {
      await pasteSelection(anchor, connectInputs, pendingClipboardText());
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      // Only the focused split group's canvas responds to window-level
      // canvas shortcuts; unfocused sibling editors stay passive.
      if (!hostFocused()) return;
      // Native text surfaces own Escape too; armed canvas placement must not
      // consume or stop keys originating in selectable shell content.
      if (isNativeTextScopeTarget(e.target)) return;
      if (armedPlacement !== undefined && e.key === "Escape") {
        clearArmedPlacement();
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      // The shell command dispatcher (App.tsx) registered its window
      // listener first, so it runs before this one: a key it consumed as a
      // registry command must never ALSO fire a canvas action.
      if (e.defaultPrevented) return;
      // Canvas shortcuts are suspended while typing in a field or while a
      // modal/popover surface owns the keyboard; the shell's command
      // dispatcher (App.tsx) shares the exact same guard.
      if (shortcutSuppressed(e)) return;
      const tab = activeTab();
      if (!tab) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        void copySelection();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        void pasteFromClipboard();
        return;
      }
      if (mod && !e.altKey && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        void pasteFromClipboard(undefined, true);
        return;
      }
      // Lens toggle: plain D (works on frozen tabs too - inspecting a past
      // run's data is the lens's best use). Field focus already returned.
      if (!mod && !e.altKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        props.app.toggleLens(tab.id, "data");
        return;
      }
      // Camera bookmarks (RTS control groups): Shift+1..0 saves the current
      // view into a numbered slot, plain 1..0 jumps back. e.code keeps digit
      // detection keyboard-layout independent; Shift (not Ctrl) is the save
      // chord because browsers reserve Ctrl+digit for their own tabs.
      const digit = /^Digit(\d)$/.exec(e.code);
      if (digit && !mod && !e.altKey) {
        if (e.repeat) return;
        camera.cancel();
        const slot = digit[1] === "0" ? 10 : Number(digit[1]);
        if (e.shiftKey) {
          const path = viewInstancePath(tab);
          if (path === undefined) return; // desynced navigation: abstain
          e.preventDefault();
          const now = performance.now();
          const saveMode = bookmarkSaveMode(
            lastSavePress?.tab === tab ? lastSavePress : undefined,
            slot,
            now,
          );
          if (savePressTimer !== undefined) clearTimeout(savePressTimer);
          if (saveMode === "delete") {
            lastSavePress = undefined;
            props.app.dispatchTo(tab, {
              command: "view.clearBookmark",
              params: { slot },
            });
            return;
          }
          const view = bookmarkViewFromViewport(renderer.getViewport(), {
            width: canvasEl.clientWidth,
            height: canvasEl.clientHeight,
          });
          if (!view) return;
          lastSavePress = { tab, slot, at: now };
          savePressTimer = setTimeout(() => {
            lastSavePress = undefined;
            savePressTimer = undefined;
          }, 500);
          props.app.dispatchTo(tab, {
            command: "view.setBookmark",
            params: {
              slot,
              graphStack: [...tab.graphStack.get()],
              instancePath: [...path],
              view,
            },
          });
        } else {
          const bm = tab.store.doc.view.bookmarks?.[String(slot)];
          if (!bm) return;
          e.preventDefault();
          const now = performance.now();
          // Orphaned bookmarks (undefined plan) never target the current
          // canvas, so the press-mode question collapses to instant/no-op.
          const plan = bookmarkJumpPlan(
            tab.store.doc,
            {
              graphStack: tab.graphStack.get(),
              instancePath: viewInstancePath(tab),
            },
            bm,
            { width: canvasEl.clientWidth, height: canvasEl.clientHeight },
          );
          const transitions = props.app.settings.get<boolean>(
            "canvas.bookmarkTransitions",
          );
          const mode = bookmarkJumpMode(
            lastJumpPress?.tab === tab ? lastJumpPress : undefined,
            slot,
            now,
            (plan?.sameCanvas ?? false) && transitions,
          );
          lastJumpPress = { tab, slot, at: now };
          if (plan) jumpToBookmark(tab, bm, plan, mode);
        }
        return;
      }
      // Registry-bound command shortcuts (undo, queue, view toggles, ...)
      // dispatch at the SHELL level (App.tsx), not here: they must keep
      // working when a non-graph editor kind owns the center region.
    };
    window.addEventListener("keydown", onKeyDown);

    // Publish the typed bridge other panels consume (surface bindings need
    // the selection and invocation-time group membership). Answers are
    // scoped to the graph currently rendered; anything else is unknowable
    // geometry and stays undefined. Only the focused split group's canvas
    // owns the app-level bridge; an unfocused sibling never publishes.
    const acceptedScene = (
      document: WorkflowDocument,
      graphId: string,
    ): Scene | undefined => {
      const tab = activeTab();
      if (
        tab === undefined ||
        displayedScenePending ||
        sceneBuildContext?.sourceDocument !== document ||
        scene.graphId !== graphId ||
        sceneBuildContext.key !== `${tab.id}:${graphId}` ||
        sceneBuildContext.pathKey !== (viewInstancePath(tab) ?? []).join("/") ||
        sceneBuildContext.registry !== (registry() ?? keptRegistry()) ||
        sceneBuildContext.locale !== locale().tag ||
        sceneBuildContext.extensionRevision !==
          props.app.extensionRevision.get()
      )
        return undefined;
      return scene;
    };
    const bridge: CanvasBridge = {
      selectedNodes: () => [...controller.getSelection()],
      onFrame: (listener) => renderer.onFrame(listener),
      groupMembers: (graphId, groupId) => {
        if (scene.graphId !== graphId) return undefined;
        const group = scene.groups.find((g) => g.id === groupId);
        return group ? nodesInGroup(scene, group) : undefined;
      },
      groupGeometry: (document, graphId) => {
        const current = acceptedScene(document, graphId);
        return current === undefined ? undefined : groupItemGeometry(current);
      },
      acceptedScene,
      deleteSelection,
      selectAll: () => controller.selectAll(),
      setSelectedMode: (mode) => {
        const tab = activeTab();
        const selected = scene.nodes.filter((node) =>
          controller.getSelection().has(node.id),
        );
        if (!tab || selected.length === 0) return;
        const nextMode =
          mode === "active"
            ? "active"
            : toggledSelectionMode(
                selected.map(
                  (node) =>
                    tab.store.doc.graphs[
                      node.source?.graphId ?? currentGraphId(tab)
                    ]?.nodes[node.source?.nodeId ?? node.id]?.mode ?? "active",
                ),
                mode,
              );
        props.app.dispatchTo(
          tab,
          commandForScene(scene, {
            command: "node.setMode",
            params: {
              graphId: currentGraphId(tab),
              nodeIds: selected.map((node) => node.id),
              mode: nextMode,
            },
          }),
          (diagnostics) => {
            if (diagnostics[0]?.code === "compile.region.bypassUnsupported") {
              const node = selected.find(
                (node) => node.node.region?.kind === "repeat",
              )!;
              const rect = canvasEl.getBoundingClientRect();
              const viewport = editorViewport();
              const bottom =
                rect.top +
                viewport.y +
                (node.y + node.layout.height) * viewport.scale;
              reportGestureRefusal(diagnostics, {
                x: rect.left + viewport.x + node.x * viewport.scale,
                y: bottom,
                nodeTop: rect.top + viewport.y + node.y * viewport.scale,
                nodeBottom: bottom,
              });
            } else props.app.reportProblems(tab.id, diagnostics);
          },
        );
      },
      toggleSelectedCollapsed: () => {
        const tab = activeTab();
        const nodeIds = [...controller.getSelection()];
        if (!tab || nodeIds.length === 0) return;
        toggleSelectedNodes(tab, nodeIds);
      },
      zoomBy,
      // CanvasRenderer currently exposes whole-scene fit only. Selection fit
      // uses that safe fallback until a public rectangle-fit primitive lands.
      fitSelection: fitView,
      armNodePlacement: (type, expected) => {
        const tab = activeTab();
        const entry = paletteEntries().find(
          (candidate) =>
            candidate.type === type &&
            candidate.kind === "node" &&
            candidate.install === undefined &&
            candidate.schema !== undefined &&
            (expected === undefined ||
              placementSchemaKey(candidate.schema) === expected.schemaKey),
        );
        if (
          !entry ||
          !tab ||
          entry.schema === undefined ||
          searchVisibilityOf(entry.schema) !== "normal" ||
          (expected !== undefined &&
            props.app.backendForTab(tab).id !== expected.backendId)
        ) {
          clearArmedPlacement();
          return false;
        }
        const armed = armPaletteEntry(entry);
        // The Search Dinkster dialog that invoked this is still open; closing
        // it restores focus to whatever opened the search. Re-focus the
        // canvas afterwards so the armed placement answers Escape and rides
        // the cursor without a first canvas click.
        if (armed) queueMicrotask(() => canvasEl.focus());
        return armed;
      },
      blueprintEntries: () =>
        paletteEntries().filter((entry) => entry.kind === "blueprint"),
      armBlueprintPlacement: (type, backendId) => {
        const tab = activeTab();
        const entry = paletteEntries().find(
          (candidate) =>
            candidate.kind === "blueprint" && candidate.type === type,
        );
        if (!entry || !tab || props.app.backendForTab(tab).id !== backendId) {
          clearArmedPlacement();
          return false;
        }
        const armed = armPaletteEntry(entry);
        if (armed) queueMicrotask(() => canvasEl.focus());
        return armed;
      },
      createEmptySubgraph: async (position) => {
        const tab = activeTab();
        if (!tab || refuseFrozenEdit()) return false;
        const vp = renderer.getViewport();
        const center = position ?? {
          x: (canvasEl.clientWidth / 2 - vp.x) / vp.scale,
          y: (canvasEl.clientHeight / 2 - vp.y) / vp.scale,
        };
        return (
          await props.app.createEmptySubgraph(tab, currentGraphId(tab), center)
        ).ok;
      },
      extractSubgraph: beginExtractSubgraph,
      flattenSubgraph: flattenSelectedSubgraph,
      canExtractSubgraph,
      canFlattenSubgraph,
    };
    createEffect(() => {
      if (hostFocused()) {
        untrack(() => {
          props.app.canvasBridge.set(bridge);
          props.app.canvasSelection.set(instanceSelection);
          props.app.selectionTick.update((v) => v + 1);
          props.app.solveDiagnostics.set(instanceDiagnostics());
          props.app.solveDiagnosticsLoading.set(!diagnosticsKnown());
        });
      } else if (props.app.canvasBridge.get() === bridge) {
        untrack(() => {
          props.app.canvasBridge.set(undefined);
          props.app.canvasSelection.set(EMPTY_CANVAS_SELECTION);
          props.app.selectionTick.update((v) => v + 1);
          // A graph sibling gaining focus republishes its own diagnostics;
          // this clear covers focus moving to a non-graph editor, whose
          // Problems view must not show another pane's canvas diagnostics.
          props.app.solveDiagnostics.set([]);
          props.app.solveDiagnosticsLoading.set(false);
        });
      }
    });
    createEffect(() => {
      const diagnostics = instanceDiagnostics();
      const loading = !diagnosticsKnown();
      if (hostFocused())
        untrack(() => {
          props.app.solveDiagnostics.set(diagnostics);
          props.app.solveDiagnosticsLoading.set(loading);
        });
    });
    commitArmedPlacement = (event) => {
      const placement = armedPlacement;
      if (!placement || event.button !== 0) return;
      if (!armedPlacementIsCurrent(placement)) {
        clearArmedPlacement();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const rect = canvasEl.getBoundingClientRect();
      const vp = renderer.getViewport();
      const pointer = {
        x: (event.clientX - rect.left - vp.x) / vp.scale,
        y: (event.clientY - rect.top - vp.y) / vp.scale,
      };
      const topLeft = titleCenteredPlacement(pointer, placement.geometry);
      const wire =
        placement.anchor?.linkDrop === undefined
          ? undefined
          : renderer.getOverlay().ghostLink;
      const ghost =
        wire === undefined
          ? undefined
          : armedPlacementGhost(
              placement.displayName,
              pointer,
              placement.geometry,
            );
      const drop = placement.anchor?.linkDrop;
      clearArmedPlacement();
      void commitPaletteEntry(
        placement.entry,
        {
          ...placement.anchor,
          destination: placementDestination(renderer.getScene(), pointer),
          ...(drop === undefined
            ? {}
            : {
                linkDrop: {
                  ...drop,
                  destination: linkDropDestination(
                    renderer.getScene(),
                    pointer,
                    drop.seeking === "in" ? drop.fixedFrom : drop.fixedInto,
                  ),
                },
              }),
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
          worldX: topLeft.x,
          worldY: topLeft.y,
        },
        { tab: placement.tab, graphId: placement.graphId },
        placement.anchor?.suggestedNode?.type === placement.entry.type
          ? placement.anchor.suggestedNode.values
          : undefined,
        wire,
        ghost,
      );
    };
    canvasEl.addEventListener("pointerdown", commitArmedPlacement, true);

    onCleanup(() => {
      zoomCanvas = undefined;
      zoomCanvasTo = undefined;
      fitCanvas = undefined;
      boundChannel?.blur(); // host unmount: peers see us leave
      presenceProjector.dispose();
      if (props.app.canvasBridge.get() === bridge) {
        props.app.clearBoardWorkflowPresence();
        props.app.canvasBridge.set(undefined);
        props.app.canvasSelection.set(EMPTY_CANVAS_SELECTION);
        props.app.solveDiagnostics.set([]);
        props.app.solveDiagnosticsLoading.set(false);
      }
      lifecycleSelectNodes = undefined;
      clearArmedPlacement();
      canvasEl.removeEventListener("pointerdown", commitArmedPlacement, true);
      window.removeEventListener("keydown", onKeyDown);
      canvasEl.removeEventListener("pointermove", rememberPointer);
      canvasEl.removeEventListener("pointerleave", forgetPointer);
      window.removeEventListener("pointermove", rememberWindowPointer, {
        capture: true,
      });
      window.removeEventListener("pointerdown", rememberWindowPointer, {
        capture: true,
      });
      window.removeEventListener("pointerout", forgetPreviewPointer);
      fileDropSurface.removeEventListener("dragenter", onFileDragEnter, true);
      fileDropSurface.removeEventListener("dragover", onFileDragOver, true);
      fileDropSurface.removeEventListener("dragleave", onFileDragLeave, true);
      fileDropSurface.removeEventListener("drop", onFileDrop, true);
      for (const finish of [...activeFileDrops]) finish();
      if (savePressTimer !== undefined) clearTimeout(savePressTimer);
      camera.dispose();
      minimap.dispose();
      unsubscribeEditorViewport();
      unsubscribePresentation();
      unsubscribeDetailScale();
      unsubscribeTabViewport();
      flushViewport();
      unregisterViewportFlusher();
      unsubscribePresenceViewport();
      hideCanvasTooltips();
      unsubscribeTooltipViewport();
      resizeObserver?.disconnect();
      removeGestureGuards();
      reducedMotionQuery?.removeEventListener("change", onReducedMotionChange);
      if (traceWindow.__dinksterPointerTrace === pointerTraceConsole)
        delete traceWindow.__dinksterPointerTrace;
      controller.dispose();
      editorPictureHeights = undefined;
      renderer.dispose();
      previewLoader.dispose();
      imageEstimator.dispose();
      mirrorGlslRunner.dispose();
      setPreviewA11yTargets([]);
      setSemanticSource(undefined);
      setSemanticFocused(false);
      setMediaPreviews([]);
      setValuePreviews([]);
      setEditorSpaces([]);
      setPaintedNodeOrder([]);
      setActiveCanvasMedia(new Set<string>());
      setOutputImagePreviews([]);
      setOutputPages(new Map());
      setOutputViewerKey(undefined);
      semanticTargetSelected = () => false;
      activateSemanticTarget = () => {};
      focusSemanticTarget = () => {};
      semanticPinPoint = () => undefined;
      focusCanvas = () => {};
    });
  });

  const breadcrumbName = (graphId: string): string => {
    docTick();
    const tab = activeTab();
    if (graphId === tab?.store.doc.root) return tab.title;
    return (
      tab?.store.doc.graphs[graphId]?.name?.trim() ||
      message("canvas.path.unnamed")
    );
  };

  /**
   * The frozen line sits centred on the row of the view and lens controls,
   * and drops to the next row, still centred, only when it would touch a
   * control on that row.
   */
  const placeFrozenLine = (line: HTMLDivElement): void => {
    onMount(() => {
      const stage = line.closest<HTMLElement>(".canvas-stage");
      const toolbar = stage?.querySelector<HTMLElement>(
        ".canvas-stage-toolbar",
      );
      if (!stage || !toolbar) return;
      const place = (): void => {
        const area = stage.getBoundingClientRect();
        const first = line.firstElementChild as HTMLElement | null;
        const width = first?.offsetWidth ?? 0;
        const half = width / 2 + FROZEN_LINE_CLEARANCE;
        const centre = area.left + area.width / 2;
        const path = stage.querySelector<HTMLElement>(
          '.breadcrumb[data-row="top"]',
        );
        const controls = [
          ...toolbar.children,
          ...toolbar.querySelectorAll("button"),
          ...(path ? [path] : []),
        ]
          .map((child) => child.getBoundingClientRect())
          .filter((box) => box.width > 0);
        const firstRow = Math.min(...controls.map((box) => box.top));
        const touches = controls.some(
          (box) =>
            box.top === firstRow &&
            box.left < centre + half &&
            box.right > centre - half,
        );
        line.dataset["row"] =
          touches || width > area.width - 2 * FROZEN_LINE_CLEARANCE
            ? "below"
            : "top";
        line.style.setProperty(
          "--canvas-notice-controls-bottom",
          `${Math.max(...controls.map((box) => box.bottom)) - area.top}px`,
        );
      };
      const observer = new ResizeObserver(place);
      for (const element of [
        stage,
        toolbar,
        line,
        ...line.children,
        ...toolbar.children,
      ])
        observer.observe(element);
      const children = new MutationObserver(() => {
        for (const child of [...toolbar.children, ...line.children])
          observer.observe(child);
        place();
      });
      children.observe(toolbar, { childList: true, subtree: true });
      children.observe(line, { childList: true });
      stage.addEventListener("canvas-chrome-layout", place);
      place();
      onCleanup(() => {
        observer.disconnect();
        children.disconnect();
        stage.removeEventListener("canvas-chrome-layout", place);
      });
    });
  };

  /** Frozen-tab banner data: execution identity, status, live-sync verdict. */
  const frozenInfo = () => {
    executions();
    tabs();
    backendsTick(); // registry availability moves with backend/schema changes
    const tab = activeTab();
    if (!tab?.execution) return undefined;
    const state = props.app.store.get(tab.execution);
    return {
      tab,
      status: state?.status ?? "unknown",
      progress:
        state?.status === "running" ? executionProgress(state) : undefined,
      queuedAt: state?.queuedAt,
      sync: props.app.frozenSyncStatus(tab),
      boardRun:
        state?.artifact?.snapshot.ext?.["dinkster.boardCard"] !== undefined,
      tooltip: message("frozen.runTooltip", {
        state:
          state === undefined
            ? ""
            : executionStatusLabel(state.status).toLocaleLowerCase(),
      }),
      live: props.app.liveTabFor(tab.store.doc.lineage),
      // The compile-time registry is gone (e.g. app restarted, backend
      // removed before it was retained): the snapshot renders without node
      // definitions. Say so - never silently resolve with other schemas.
      schemasUnavailable: !registry(),
    };
  };

  // Badge popover content: reactive wrappers binding the framework-free
  // badge-info resolvers to document and registry state.
  // Presentation lives in BadgePopover.tsx.
  const subgraphInfoFor = (nodeId: string) => {
    const tab = activeTab();
    return tab
      ? subgraphBadgeInfo(tab.store.doc, currentGraphId(tab), nodeId)
      : undefined;
  };

  const openSubgraphFromPopover = (nodeId: string): void => {
    const info = subgraphInfoFor(nodeId);
    setBadgePopover(undefined);
    const tab = activeTab();
    if (info && tab) pushGraph(tab, info.defId, nodeId);
  };

  /** Deprecation messages and name-only successor guidance. */
  const deprecationInfoFor = (nodeId: string) => {
    const tab = activeTab();
    if (!tab) return undefined;
    const item = reviewReplacements()
      ? props.app
          .scanTabReplacements(tab)
          .find(
            (candidate) =>
              candidate.graphId === currentGraphId(tab) &&
              candidate.nodeId === nodeId,
          )
      : undefined;
    return deprecationBadgeInfo({
      doc: tab.store.doc,
      graphId: currentGraphId(tab),
      nodeId,
      resolve: props.app.registryForTab(tab)?.resolve,
      ...(item === undefined ? {} : { item }),
    });
  };

  const problemMessages = (
    nodeId: string,
    kind: NodeProblemKind,
  ): readonly string[] => {
    const tab = activeTab();
    const lines = (nodeProblems[nodeId] ?? []).filter(
      (line) => line.kind === kind,
    );
    if (!tab) return [];
    const reg = props.app.registryForTab(tab);
    return lines.map((line) =>
      problemDisplay(line.diagnostic, tab.store.doc, reg),
    );
  };

  createEffect(() => {
    if (
      editor() ||
      controllerMenu() ||
      linkDoubleClickMenu() ||
      menu() ||
      modalPanel()
    )
      props.tooltips?.hide();
  });

  // The canvas keyboard list and the buttons for wired rows go while a menu,
  // a panel or an editor card is open, and stay while a row is edited in place.
  const canvasListsShown = (): boolean =>
    (editor() === undefined || editor()!.inRow !== undefined) &&
    !controllerMenu() &&
    !linkDoubleClickMenu() &&
    !menu() &&
    !modalPanel();

  return (
    <>
      <canvas
        ref={canvasEl}
        class="graph-canvas"
        tabIndex={-1}
        data-testid="graph-canvas"
        onPointerMove={(event) => {
          lastCanvasPointer = { x: event.clientX, y: event.clientY };
        }}
        data-lens={activeLens().id}
        data-selection={
          selectionSize() + rerouteSelectionSize() + groupSelectionSize()
        }
        data-link-selection={linkSelectionSize()}
        data-reroute-selection={rerouteSelectionSize()}
        data-group-selection={groupSelectionSize()}
      />
      <Show when={canvasListsShown()}>
        <CanvasSemanticNavigator
          owner={semanticScene().owner}
          items={semanticScene().items}
          selectionVersion={selVersion()}
          isSelected={(target) => semanticTargetSelected(target)}
          onActivate={(item) => activateSemanticTarget(item.target)}
          onExit={() => focusCanvas()}
          onFocusChange={(focused) => setSemanticFocused(focused)}
          onActiveChange={(item) => focusSemanticTarget(item)}
          activePoint={(item) => {
            void editorViewport();
            return semanticPinPoint(item);
          }}
        />
      </Show>
      <For each={pendingDropNodes()}>
        {(item) => {
          const rect = () => {
            const tab = activeTab();
            if (tab !== item.tab || currentGraphId(tab) !== item.graphId)
              return undefined;
            const box = {
              x: item.x,
              y: item.y,
              width: item.width,
              height: item.height,
            };
            return mediaScreenRect(
              box,
              { ...box, x: 0, y: 0 },
              editorViewport(),
              canvasClientRect(),
            );
          };
          const copy = () => {
            const progress = item.progress();
            const percent =
              progress === undefined
                ? undefined
                : `${Math.round(progress * 100)}%`;
            return {
              phase: "copying" as const,
              label: message("fileDrop.adding"),
              amount: percent,
              description:
                percent === undefined
                  ? message("fileDrop.addingFile", { name: item.name })
                  : message("fileDrop.addingFileAmount", {
                      name: item.name,
                      percent,
                    }),
              value: progress,
              stopLabel: message("assets.import.stop"),
              onStop: item.stop,
            };
          };
          return (
            <Show when={rect()}>
              {(screen) => (
                <EditorSpaceOverlay
                  rect={screen()}
                  canvas={canvasEl}
                  world={item.status}
                  scale={editorViewport().scale}
                  class="canvas-pending-drop"
                  worldClass="canvas-pending-drop-picture"
                  testId="canvas-pending-drop"
                  under={
                    <canvas
                      class="canvas-pending-drop-node"
                      role="img"
                      aria-label={item.name}
                      ref={(canvas) => {
                        createEffect(() =>
                          item.paint(canvas, editorViewport().scale),
                        );
                      }}
                    />
                  }
                >
                  <CanvasFileCopy state={copy()} />
                </EditorSpaceOverlay>
              )}
            </Show>
          );
        }}
      </For>
      <Show when={dropWorkflowChoice()} keyed>
        {(choice) => (
          <ProductPointerChoice
            data-testid="drop-workflow-choice"
            ref={(element) =>
              queueMicrotask(() => {
                const box = element.getBoundingClientRect();
                element.style.left = `${Math.max(12, Math.min(choice.x, window.innerWidth - box.width - 12))}px`;
                element.style.top = `${Math.max(12, Math.min(choice.y, window.innerHeight - box.height - 12))}px`;
              })
            }
            message={message("fileDrop.holdsWorkflow", { name: choice.name })}
            onDismiss={choice.dismiss}
            actions={[
              {
                label: message("fileDrop.openItsWorkflow"),
                icon: Workflow,
                onSelect: choice.open,
              },
              ...(choice.use === undefined
                ? []
                : [
                    {
                      label: message(
                        choice.video
                          ? "fileDrop.useAsVideo"
                          : "fileDrop.useAsImage",
                      ),
                      icon: choice.video ? Film : ImageIcon,
                      onSelect: choice.use,
                    },
                  ]),
            ]}
          />
        )}
      </Show>
      <Show when={gestureRefusal()} keyed>
        {(refusal) => (
          <ProductRefusal
            data-testid="gesture-refusal-toast"
            data-refusal-id={refusal.id}
            compact={refusal.diagnostic.code === "Frozen"}
            balanced={refusal.input !== undefined}
            role={refusal.diagnostic.code === "Frozen" ? "status" : "alert"}
            aria-description={refusal.diagnostic.accessibleDescription}
            messageMaxHeight={refusal.contentMaxHeight}
            onDismiss={() => dismissRefusal(true)}
            action={
              refusal.read === undefined ? undefined : (
                <Show when={refusal.read}>
                  {(read) => (
                    <ProductButton
                      size="compact"
                      ref={(element) => {
                        readerAction = element;
                      }}
                      onPointerDown={(event) => {
                        // Keep menu focus until click decides whether to toggle it closed.
                        if (readerMenu() !== undefined) event.preventDefault();
                      }}
                      onClick={(event) => {
                        if (!read().valid()) {
                          dismissRefusal();
                          return;
                        }
                        const choices = read().choices;
                        if (choices.length === 1) {
                          void read().commit(choices[0]!.invocation);
                          return;
                        }
                        if (readerMenu() !== undefined) {
                          closeReaderMenu();
                          return;
                        }
                        const anchor =
                          event.currentTarget.getBoundingClientRect();
                        const canvas = canvasEl.getBoundingClientRect();
                        setReaderMenu({
                          x: anchor.left - canvas.left,
                          y:
                            anchor.bottom -
                            canvas.top +
                            semanticDesignTokens.space[4],
                          worldX: 0,
                          worldY: 0,
                          groups: [
                            {
                              group: "record-fields",
                              items: choices.map(
                                (choice, index): MenuActionItem => ({
                                  id: `record-field-${index}`,
                                  label: choice.label,
                                  action: {
                                    kind: "command",
                                    invocation: choice.invocation,
                                  },
                                }),
                              ),
                            },
                          ],
                        });
                      }}
                    >
                      {message("canvas.record.readField")}
                    </ProductButton>
                  )}
                </Show>
              )
            }
            style={{
              left: `${refusal.x}px`,
              top: `${refusal.y}px`,
              "max-height": `${refusal.maxHeight}px`,
            }}
            ref={(element) => {
              refusalElement = element;
              if (refusal.input === undefined) return;
              const input = refusal.input;
              const place = (): void => {
                const canvas = canvasEl.getBoundingClientRect();
                element.style.width = "";
                element.style.maxWidth = `${Math.max(0, Math.min(340, canvas.width - 24))}px`;
                if (refusal.read === undefined) {
                  const text = element.querySelector("span")!;
                  const range = document.createRange();
                  range.selectNodeContents(text);
                  const longestLine = Math.max(
                    ...[...range.getClientRects()].map((line) => line.width),
                  );
                  const textStyle = getComputedStyle(text);
                  const unusedWidth =
                    text.clientWidth -
                    parseFloat(textStyle.paddingLeft) -
                    parseFloat(textStyle.paddingRight) -
                    Math.ceil(longestLine);
                  // Balanced lines do not shrink their container's intrinsic width.
                  element.style.width = `${element.getBoundingClientRect().width - Math.max(0, unusedWidth)}px`;
                }
                const size = element.getBoundingClientRect();
                const node = canvasRenderer
                  ?.getScene()
                  .nodes.find((node) => node.id === input.nodeId);
                const bounds =
                  node === undefined
                    ? undefined
                    : canvasRenderer?.getNodeBadgeBounds(node);
                const viewport = editorViewport();
                const nodeTop =
                  bounds === undefined
                    ? input.nodeTop
                    : canvas.top + viewport.y + bounds.y * viewport.scale;
                const nodeBottom =
                  bounds === undefined
                    ? input.nodeBottom
                    : canvas.top +
                      viewport.y +
                      (bounds.y + bounds.height) * viewport.scale;
                const placement = placeFloatingSurface({
                  surface: size,
                  anchor: {
                    left: input.x,
                    right: input.x,
                    top: nodeTop,
                    bottom: nodeBottom,
                  },
                  bounds: canvas,
                  direction: "block",
                  margin: 12,
                  gap: 6,
                });
                const controls = [
                  ...(canvasEl
                    .closest(".canvas-stage")
                    ?.querySelectorAll<HTMLElement>(
                      ".canvas-stage-toolbar > *, .minimap:not(.hidden), .canvas-corner-bar",
                    ) ?? []),
                ]
                  .map((control) => control.getBoundingClientRect())
                  .filter(
                    (box) =>
                      box.width > 0 &&
                      box.height > 0 &&
                      placement.left < box.right &&
                      placement.left + placement.width > box.left,
                  );
                let top = placement.top;
                for (const box of controls.sort((a, b) => b.top - a.top)) {
                  if (top < box.bottom && top + size.height > box.top)
                    top = Math.min(nodeTop, box.top) - size.height - 6;
                }
                element.style.left = `${placement.left}px`;
                element.style.top = `${Math.max(canvas.top + 12, top)}px`;
                element.style.width = `${placement.width}px`;
                element.style.maxHeight = `${placement.maxHeight}px`;
              };
              queueMicrotask(place);
              window.addEventListener("resize", place);
              onCleanup(() => window.removeEventListener("resize", place));
            }}
          >
            <Show
              when={refusal.diagnostic.code === "Frozen"}
              fallback={refusal.diagnostic.message}
            >
              <Icon icon={Snowflake} />{" "}
              {message("frozen.refusal", { hint: refusal.diagnostic.message })}
            </Show>
          </ProductRefusal>
        )}
      </Show>
      <Show when={readerMenu()} keyed>
        {(menu) => (
          <ProductCascadingMenu
            anchor={menu}
            entries={menuFlat(menu.groups)}
            onClose={closeReaderMenu}
            onInvoke={(item) => {
              const read = gestureRefusal()?.read;
              setReaderMenu(undefined);
              if (read !== undefined && item.action.kind === "command")
                void read.commit(item.action.invocation);
            }}
          />
        )}
      </Show>
      <For each={visibleMediaPreviewIds()}>
        {(id) => {
          const item = () => mediaPreviewById().get(id);
          let retainedItem = item()!;
          const currentItem = () => {
            const current = item();
            if (current !== undefined) retainedItem = current;
            return retainedItem;
          };
          const projected = () => {
            const current = item();
            return current === undefined
              ? undefined
              : mediaScreenRect(
                  current.node,
                  current.preview,
                  editorViewport(),
                  canvasClientRect(),
                  current.paintScale,
                );
          };
          const covers = createMemo(() => nodeCovers(id), [], {
            equals: sameWorldRects,
          });
          return (
            <Show when={item() !== undefined && projected() !== undefined}>
              <Show
                when={!currentItem().loading}
                fallback={
                  <NodeOverlayRoot
                    class="node-media-overlay"
                    ownerId={id}
                    kind={{}}
                    rect={projected()!}
                    canvas={canvasEl}
                    opacity={currentItem().opacity}
                    covers={covers()}
                  >
                    <NodeMediaWorld
                      rect={projected()!}
                      scale={editorViewport().scale * currentItem().paintScale}
                    >
                      <ProductLoading
                        label={
                          currentItem().media.statusMessage ??
                          "Loading preview..."
                        }
                      />
                    </NodeMediaWorld>
                  </NodeOverlayRoot>
                }
              >
                <Show
                  when={currentItem().media.kind === "model3d"}
                  fallback={
                    <NodeMediaOverlay
                      ownerId={id}
                      media={
                        currentItem().media as NodePreview & {
                          readonly kind: "video" | "audio";
                        }
                      }
                      rect={projected()!}
                      scale={editorViewport().scale * currentItem().paintScale}
                      opacity={currentItem().opacity}
                      canvas={canvasEl}
                      covers={covers()}
                      videoPlayback={props.app.videoPlayback.for(
                        JSON.stringify([
                          "node",
                          activeTabId(),
                          activeTab() && currentGraphId(activeTab()!),
                          id,
                          currentItem().sourceKey,
                        ]),
                      )}
                      videoPreferences={(() => {
                        docTick();
                        const tab = activeTab();
                        return tab?.store.doc.view.graphs[currentGraphId(tab)]
                          ?.nodes[id]?.video;
                      })()}
                      autoplay={(() => {
                        settingsTick();
                        return props.app.settings.get<boolean>(
                          "execution.videoAutoplay",
                        );
                      })()}
                      heading={{
                        state:
                          currentItem().media.state === "cached"
                            ? "from earlier"
                            : currentItem().media.state === "estimate"
                              ? "\u2248 before running"
                              : undefined,
                        count:
                          (currentItem().media.count ?? 0) > 1
                            ? `${(currentItem().media.index ?? 0) + 1}/${currentItem().media.count}`
                            : undefined,
                      }}
                      pointer={previewPointer()}
                      strip={(() => {
                        const tab = activeTab();
                        const type =
                          tab?.store.doc.graphs[currentGraphId(tab)]?.nodes[id]
                            ?.type;
                        return (
                          type !== undefined &&
                          anyKindPreviewOutput(registry()?.resolve(type)) !==
                            undefined
                        );
                      })()}
                      onOpen={
                        currentItem().media.src === undefined
                          ? undefined
                          : (index) => {
                              setMediaViewerIndex(index);
                              setMediaViewerId(id);
                            }
                      }
                      onVideoPreferences={(video) => {
                        const tab = activeTab();
                        if (tab)
                          props.app.dispatchTo(tab, {
                            command: "view.setNodeVideo",
                            params: {
                              graphId: currentGraphId(tab),
                              nodeId: id,
                              video,
                            },
                          });
                      }}
                      onActiveChange={(active) =>
                        setCanvasMediaActive(`media:${id}`, active)
                      }
                    />
                  }
                >
                  <NodeModel3dOverlay
                    ownerId={id}
                    media={
                      currentItem().media as NodePreview & {
                        readonly kind: "model3d";
                        readonly src: string;
                      }
                    }
                    rect={projected()!}
                    scale={editorViewport().scale * currentItem().paintScale}
                    opacity={currentItem().opacity}
                    canvas={canvasEl}
                    covers={covers()}
                    onActiveChange={(active) =>
                      setCanvasMediaActive(`media:${id}`, active)
                    }
                  />
                </Show>
              </Show>
            </Show>
          );
        }}
      </For>
      <For each={visibleValuePreviewIds()}>
        {(id) => {
          const item = () => valuePreviewById().get(id);
          const projected = () => {
            const current = item();
            return current === undefined
              ? undefined
              : mediaScreenRect(
                  current.node,
                  current.preview,
                  editorViewport(),
                  canvasClientRect(),
                  current.paintScale,
                );
          };
          return (
            <Show when={item() !== undefined && projected() !== undefined}>
              <NodeValueOverlay
                ownerId={id}
                content={item()!.value.value}
                caption={item()!.value.caption}
                state={
                  item()!.value.state === "cached"
                    ? "from earlier"
                    : item()!.value.state === "estimate"
                      ? "\u2248 before running"
                      : undefined
                }
                rect={projected()!}
                scale={editorViewport().scale * item()!.paintScale}
                opacity={item()!.opacity}
                canvas={canvasEl}
                covers={nodeCovers(id)}
              />
            </Show>
          );
        }}
      </For>
      <For each={assetImportSpaces().map((item) => item.key)}>
        {(key) => {
          const item = () =>
            assetImportSpaces().find((item) => item.key === key);
          const projected = () => {
            const current = item();
            return current === undefined
              ? undefined
              : mediaScreenRect(
                  current.node,
                  current.space,
                  editorViewport(),
                  canvasClientRect(),
                );
          };
          const refusal = () => {
            const state = item()?.state;
            return state?.phase === "refused" ? state : undefined;
          };
          const copyState = () => {
            const state = item()!.state;
            if (state.phase === "checking")
              return {
                phase: "checking" as const,
                label: message("assets.import.checking"),
                shortLabel: message("assets.import.checkingShort"),
              };
            const stop = {
              stopLabel: message("assets.import.stop"),
              onStop: () => assetFieldImports.stop(state.editor),
            };
            if (state.phase === "waiting")
              return {
                phase: "waiting" as const,
                label: message("assets.import.waiting"),
                shortLabel: message("assets.import.waitingShort"),
                ...stop,
              };
            const amount =
              state.phase === "copying" &&
              state.total !== null &&
              state.total > 0
                ? { received: state.received, total: state.total }
                : undefined;
            const formatted =
              amount === undefined
                ? undefined
                : formatByteProgress(amount.received, amount.total);
            return {
              phase: "copying" as const,
              label:
                state.mount === undefined
                  ? message("assets.import.copying")
                  : message("assets.import.copyingTo", { mount: "" }).trimEnd(),
              mount: state.mount,
              amount:
                formatted === undefined
                  ? undefined
                  : message("assets.import.amount", formatted),
              description:
                formatted === undefined
                  ? state.mount === undefined
                    ? message("assets.import.copying")
                    : message("assets.import.copyingTo", { mount: state.mount })
                  : message(
                      state.mount === undefined
                        ? "assets.import.copyingAmount"
                        : "assets.import.copyingToAmount",
                      {
                        mount: state.mount ?? "",
                        ...formatted,
                      },
                    ),
              value:
                amount === undefined
                  ? undefined
                  : Math.min(1, amount.received / amount.total),
              ...stop,
            };
          };
          const importCovers = createMemo(
            () => {
              const current = item();
              return current === undefined ? [] : editorCovers(current);
            },
            [],
            { equals: sameWorldRects },
          );
          return (
            <Show when={projected()}>
              {(rect) => (
                <EditorSpaceOverlay
                  rect={rect()}
                  canvas={canvasEl}
                  covers={importCovers()}
                  world={{
                    x: 0,
                    y: 0,
                    width: item()!.space.width,
                    height: item()!.space.height,
                  }}
                  scale={editorViewport().scale}
                  testId="asset-field-import-status"
                  phase={item()!.state.phase}
                >
                  <CanvasEditorSpace
                    ref={(element) => {
                      element.style.inset = "0";
                    }}
                  >
                    <Show
                      when={refusal()}
                      fallback={<CanvasFileCopy state={copyState()} />}
                    >
                      {(state) => (
                        <CanvasEditorNote
                          tone="problem"
                          details={{
                            label: message("runs.details"),
                            title: message("assets.import.refused"),
                            body: state().message,
                          }}
                        >
                          {message("assets.import.refused")}
                        </CanvasEditorNote>
                      )}
                    </Show>
                  </CanvasEditorSpace>
                </EditorSpaceOverlay>
              )}
            </Show>
          );
        }}
      </For>
      <For each={visibleEditorSpaceKeys()}>
        {(key) => {
          const item = () => editorSpaceByKey().get(key);
          const readOnly = () =>
            item()?.field.readOnly === true || item()?.field.disabled === true;
          const projected = () => {
            const current = item();
            return current === undefined
              ? undefined
              : mediaScreenRect(
                  current.node,
                  current.space,
                  editorViewport(),
                  canvasClientRect(),
                  current.paintScale,
                );
          };
          const covers = createMemo(
            () => {
              const current = item();
              return current === undefined ? [] : editorCovers(current);
            },
            [],
            { equals: sameWorldRects },
          );
          // While anything in front overlaps the editor, a live view shows its still picture.
          const covered = () => covers().length > 0;
          /** Where the editor's value is written: a group member's goes to its family's owner. */
          const valueTarget = () => {
            const current = editorSpaces().find((item) => item.key === key);
            const tab = activeTab();
            if (current === undefined || tab === undefined) return undefined;
            const graphId = currentGraphId(tab);
            const owner = current.field.familyOwner;
            const target = {
              graphId: owner?.graphId ?? graphId,
              nodeId: owner?.nodeId ?? current.nodeId,
              inputId: owner?.valueKey ?? current.valueKey,
            };
            const commit = async (value: Json): Promise<boolean> => {
              const live = item();
              if (
                live === undefined ||
                live.field.readOnly ||
                live.field.disabled
              )
                return false;
              // A capture started before wiring must not write the now-dormant value.
              const graph = tab.store.doc.graphs[target.graphId];
              if (graph === undefined) return false;
              const index = buildRerouteIndex(graph);
              const port = portRefKey({
                node: asNodeId(target.nodeId),
                port: asPortId(target.inputId),
              });
              if (
                live.wired ||
                index.inputDriverOf.has(port) ||
                index.netSourceOf.has(port)
              )
                return false;
              const outcome = await props.app.dispatchEditInBackground(
                tab,
                withMaterializeFrames(
                  target.graphId,
                  target.nodeId,
                  live.field.materialize,
                  { command: "node.setValue", params: { ...target, value } },
                ),
              );
              return outcome.ok;
            };
            return { tab, graphId, current, target, commit };
          };
          const [arrivingCurve, setArrivingCurve] = createSolidSignal<Json>();
          const [arrivingImages, setArrivingImages] = createSolidSignal<
            Readonly<Record<ImageCompareSide, readonly PreviewData[]>>
          >({ image_a: [], image_b: [] });
          const arrivalKey = createMemo(() => {
            docTick();
            executions();
            const at = valueTarget();
            if (at === undefined) return "";
            const execution = props.app.executionForTab(at.tab);
            return JSON.stringify([
              at.tab.id,
              at.tab.store.doc.lineage,
              at.tab.store.revision,
              at.target,
              viewInstancePath(at.tab),
              props.app.backendForTab(at.tab).id,
              at.current.key,
              at.current.wired,
              [...at.current.wiredParts],
              execution?.key,
              execution?.status,
              execution?.nodes,
            ]);
          });
          createEffect(
            on(arrivalKey, () => {
              const at = valueTarget();
              setArrivingCurve(undefined);
              setArrivingImages({ image_a: [], image_b: [] });
              if (at === undefined) return;
              const abort = new AbortController();
              onCleanup(() => abort.abort());
              if (at.current.row.viewId === "core.curve" && at.current.wired) {
                void readEditorCurve(props.app, at.tab, at.target, abort.signal)
                  .then((value) => {
                    if (!abort.signal.aborted) setArrivingCurve(value);
                  })
                  .catch(() => undefined);
              } else if (
                at.current.row.viewId === "core.imageCompare" &&
                at.current.field.spec.options["fromInputs"] === true
              ) {
                const parts = at.current.field.parts;
                for (const side of IMAGE_COMPARE_SIDES) {
                  const inputId = parts?.reads[side] ?? parts?.writes[side];
                  if (inputId === undefined) continue;
                  void readImageCompareInput(
                    props.app,
                    at.tab,
                    { ...at.target, inputId },
                    abort.signal,
                  )
                    .then((frames) => {
                      if (!abort.signal.aborted)
                        setArrivingImages((previous) => ({
                          ...previous,
                          [side]: frames,
                        }));
                    })
                    .catch(() => undefined);
                }
              }
            }),
          );
          const recorder = () => {
            const at = valueTarget();
            if (
              at === undefined ||
              at.current.row.viewId !== "core.audioRecord"
            )
              return undefined;
            const backend = props.app.backendForTab(at.tab);
            const native =
              backend.protocol === "dinkster" ? backend.connection : undefined;
            return audioRecorders.get(
              `${at.tab.id}:${at.graphId}:${at.current.key}`,
              {
                upload:
                  native === undefined
                    ? undefined
                    : (file, signal) =>
                        native.uploadMediaAsset(file, {
                          scope: "local",
                          kind: "media/audio",
                          name: file.name,
                          signal,
                        }),
                fetchBytes:
                  native === undefined
                    ? undefined
                    : (clip, signal) =>
                        native.fetchAssetBytes(clip.digest, signal),
                commit: at.commit,
              },
            );
          };
          const curve = () => {
            const at = valueTarget();
            if (at === undefined || at.current.row.viewId !== "core.curve")
              return undefined;
            const fallback = effectiveWidgetDefault(at.current.field.spec);
            const carried = at.current.value ?? arrivingCurve();
            const value = isCurveValue(carried)
              ? carried
              : !at.current.wired && isCurveValue(fallback)
                ? fallback
                : undefined;
            if (value === undefined && !at.current.wired) return undefined;
            executions();
            return {
              value,
              commit: (next: CurveValue) => at.commit(next as unknown as Json),
              histogram: latestCurveHistogram(
                props.app.executionForTab(at.tab),
                viewInstancePath(at.tab) ?? [],
                at.target.nodeId,
                at.current.row.inputId,
              ),
            };
          };
          const saveTargetMounts = createMemo(() => {
            const at = valueTarget();
            if (at === undefined || at.current.row.viewId !== "core.saveTarget")
              return undefined;
            const backend = props.app.backendForTab(at.tab);
            return backend.protocol === "dinkster"
              ? backend.connection
              : undefined;
          });
          const [saveTargetMountVersion, setSaveTargetMountVersion] =
            createSolidSignal(0);
          createEffect(() => {
            const connection = saveTargetMounts();
            if (connection === undefined) return;
            onCleanup(
              connection.onMountsChanged(() =>
                setSaveTargetMountVersion((value) => value + 1),
              ),
            );
            onCleanup(
              connection.principalGeneration.subscribe(() =>
                setSaveTargetMountVersion((value) => value + 1),
              ),
            );
          });
          const fetchSaveTargetMounts = createMemo(() => {
            saveTargetMountVersion();
            const connection = saveTargetMounts();
            return connection === undefined
              ? undefined
              : savePlacesRead(connection);
          });
          const saveTarget = createMemo(() => {
            const at = valueTarget();
            if (at === undefined || at.current.row.viewId !== "core.saveTarget")
              return undefined;
            const node =
              at.tab.store.doc.graphs[at.target.graphId]?.nodes[
                at.target.nodeId
              ];
            const schema =
              node === undefined
                ? undefined
                : props.app.registryForTab(at.tab)?.resolve(node.type);
            const help =
              node === undefined || schema === undefined
                ? undefined
                : elabInputsOf(elaborateInterface(schema, node)).find(
                    (input) => input.spec.id === at.target.inputId,
                  )?.spec.tooltip;
            const suffix = at.current.field.spec.options["suffix"];
            const commit = async (value: Json): Promise<boolean> => {
              if (at.current.saveTargetParts === undefined)
                return at.commit(value);
              const live = item();
              const graph = at.tab.store.doc.graphs[at.target.graphId];
              const node = graph?.nodes[at.target.nodeId];
              const schema =
                node === undefined
                  ? undefined
                  : props.app.registryForTab(at.tab)?.resolve(node.type);
              if (
                live?.saveTargetParts === undefined ||
                live.field.readOnly ||
                live.field.disabled ||
                graph === undefined ||
                node === undefined ||
                schema === undefined ||
                typeof value !== "object" ||
                value === null ||
                Array.isArray(value)
              )
                return false;
              const index = buildRerouteIndex(graph);
              const inputs = elabInputsOf(elaborateInterface(schema, node));
              const values: Record<string, Json> = {};
              for (const [part, key] of [
                ["mount", "mount"],
                ["name", "prefix"],
              ] as const) {
                if (!Object.hasOwn(value, key)) continue;
                const inputId = live.field.parts?.writes[part];
                const input = inputs.find((input) => input.spec.id === inputId);
                const access = live.saveTargetParts[part];
                if (
                  inputId === undefined ||
                  input === undefined ||
                  access.wired ||
                  access.readOnly ||
                  access.disabled ||
                  input.readOnly ||
                  input.disabled ||
                  input.kept !== undefined
                )
                  return false;
                const port = portRefKey({
                  node: asNodeId(at.target.nodeId),
                  port: asPortId(inputId),
                });
                if (
                  index.inputDriverOf.has(port) ||
                  index.netSourceOf.has(port)
                )
                  return false;
                values[inputId] = (value as JsonObject)[key]!;
              }
              if (Object.keys(values).length === 0) return true;
              const outcome = await props.app.dispatchEditInBackground(
                at.tab,
                withMaterializeFrames(
                  at.target.graphId,
                  at.target.nodeId,
                  live.field.materialize,
                  {
                    command: "node.setValues",
                    params: {
                      graphId: at.target.graphId,
                      nodeId: at.target.nodeId,
                      values,
                    },
                  },
                ),
              );
              return outcome.ok;
            };
            return {
              commit,
              fetchMounts: fetchSaveTargetMounts(),
              owner: JSON.stringify([
                at.tab.id,
                at.target.graphId,
                viewInstancePath(at.tab),
              ]),
              help: [
                help,
                typeof suffix === "string" && suffix.trim() !== ""
                  ? message("saveTargetWidget.namingWithSuffix", {
                      suffix: suffix.trim(),
                    })
                  : message("saveTargetWidget.naming"),
              ]
                .filter(Boolean)
                .join("\n\n"),
            };
          });
          const webcam = () => {
            const at = valueTarget();
            if (at === undefined || at.current.row.viewId !== "core.webcam")
              return undefined;
            const backend = props.app.backendForTab(at.tab);
            const native =
              backend.protocol === "dinkster" ? backend.connection : undefined;
            const parts = at.current.field.parts;
            const dimension = (part: "width" | "height"): number => {
              const row =
                parts === undefined
                  ? undefined
                  : Object.hasOwn(parts.writes, part)
                    ? parts.writes[part]
                    : parts.reads[part];
              const value =
                row === undefined
                  ? undefined
                  : at.tab.store.doc.graphs[at.target.graphId]?.nodes[
                      at.target.nodeId
                    ]?.values[row];
              return typeof value === "number" ? value : 0;
            };
            return {
              upload:
                native === undefined
                  ? undefined
                  : (file: File, signal: AbortSignal) =>
                      native.uploadMediaAsset(file, {
                        scope: "local",
                        kind: "media/image",
                        name: file.name,
                        signal,
                      }),
              fetchBytes:
                native === undefined
                  ? undefined
                  : (frame: AssetRef, signal: AbortSignal) =>
                      native.fetchAssetBytes(frame.digest, signal),
              size: () => ({
                width: dimension("width"),
                height: dimension("height"),
              }),
              commit: (value: Json) => at.commit(value),
            };
          };
          const load3d = () => {
            const at = valueTarget();
            if (at === undefined || at.current.row.viewId !== "core.load3d")
              return undefined;
            const backend = props.app.backendForTab(at.tab);
            const native =
              backend.protocol === "dinkster" ? backend.connection : undefined;
            const parts = at.current.field.parts;
            const node =
              at.tab.store.doc.graphs[at.target.graphId]?.nodes[
                at.target.nodeId
              ];
            const row = (part: string): string | undefined =>
              parts === undefined
                ? undefined
                : Object.hasOwn(parts.writes, part)
                  ? parts.writes[part]
                  : parts.reads[part];
            executions();
            // The model is read again when its file changes, or when a wire's run brings another one.
            const sourceKey = JSON.stringify([
              backend.id,
              ["model_file", "model_3d"].map((part) => {
                const at = row(part);
                return at === undefined ? null : (node?.values[at] ?? null);
              }),
              at.current.carriedParts,
              at.current.value,
              at.current.wired,
              at.current.wiredParts.size > 0
                ? (props.app.executionForTab(at.tab)?.key ?? null)
                : null,
            ]);
            return {
              sourceKey,
              captures:
                parts === undefined || !Object.hasOwn(parts.writes, "state"),
              ports: {
                open: (signal: AbortSignal) =>
                  openLoad3dSource(
                    props.app,
                    at.tab,
                    {
                      graphId: at.target.graphId,
                      nodeId: at.target.nodeId,
                      parts,
                    },
                    signal,
                  ),
                upload:
                  native === undefined
                    ? undefined
                    : (file: File, signal: AbortSignal) =>
                        native.uploadMediaAsset(file, {
                          scope: "local",
                          kind: "media/video",
                          name: file.name,
                          signal,
                        }),
                commit: at.commit,
                setSection: (id: string, open: boolean) =>
                  void props.app.dispatchTo(at.tab, {
                    command: "view.setSectionCollapsed",
                    params: {
                      graphId: at.graphId,
                      nodeId: at.current.nodeId,
                      sectionId: `${at.current.row.valueKey}.${id}`,
                      collapsed: open ? false : null,
                    },
                  }),
              },
            };
          };
          const [framesPicture, setFramesPicture] =
            createSolidSignal<
              Awaited<ReturnType<typeof openVideoFramesPicture>>
            >();
          createEffect(() => {
            docTick();
            executions();
            const at = valueTarget();
            setFramesPicture(undefined);
            if (
              !at ||
              at.current.row.viewId !== "core.videoFrames" ||
              !at.current.field.parts
            )
              return;
            const parts = at.current.field.parts;
            const node =
              at.tab.store.doc.graphs[at.target.graphId]?.nodes[
                at.target.nodeId
              ];
            const schema =
              node && props.app.registryForTab(at.tab)?.resolve(node.type);
            const inputs =
              schema && node
                ? elabInputsOf(
                    elaborateInterface(schema, node, undefined, {
                      fileFacts: props.app.backendForTab(at.tab).fileFacts
                        .displayRead,
                      inputFacts: (path) =>
                        props.app.inputFactsForTab(
                          at.tab,
                          at.target.graphId,
                          at.target.nodeId,
                          path,
                          true,
                        ),
                    }),
                  )
                : [];
            const edit = videoFramesEdit({
              params: at.current.field.spec.options,
              field: (part) => {
                const id = parts.reads[part];
                if (!id) return undefined;
                if (at.current.wiredParts.has(part))
                  return at.current.carriedParts[part];
                const input = inputs.find((entry) => valueKeyOf(entry) === id);
                return (node?.values[id] ??
                  input?.automatic?.value ??
                  input?.derivedValue ??
                  (input?.spec.widget &&
                    effectiveWidgetDefault(input.spec.widget))) as
                  | Json
                  | undefined;
              },
              choice: (id) => node?.dynamic?.[id]?.selected,
            });
            if (!edit) return;
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            void openVideoFramesPicture(
              props.app,
              at.tab,
              {
                graphId: at.target.graphId,
                nodeId: at.target.nodeId,
                parts,
                edit,
              },
              controller.signal,
            )
              .then((picture) => {
                if (!controller.signal.aborted) setFramesPicture(picture);
              })
              .catch(() => {
                /* Unknown or expired sources leave the picture unavailable. */
              });
          });
          const compare = () => {
            const at = valueTarget();
            if (
              at === undefined ||
              at.current.row.viewId !== "core.imageCompare"
            )
              return undefined;
            executions();
            const streamed = imageCompareFrames(props.app, at.tab, {
              graphId: at.target.graphId,
              nodeId: at.target.nodeId,
              parts: at.current.field.parts,
            });
            return {
              owner: JSON.stringify([
                at.tab.id,
                at.tab.store.doc.lineage,
                viewInstancePath(at.tab),
                at.target,
              ]),
              image_a:
                streamed.image_a.length > 0
                  ? streamed.image_a
                  : arrivingImages().image_a,
              image_b:
                streamed.image_b.length > 0
                  ? streamed.image_b
                  : arrivingImages().image_b,
            };
          };
          const [pictureSource, setPictureSource] = createSolidSignal<
            MediaPictureSource & { owner: string }
          >();
          const pictureOwner = () => {
            const at = valueTarget();
            return (
              at &&
              JSON.stringify([
                at.tab.id,
                at.tab.store.doc.lineage,
                at.target.graphId,
                at.target.nodeId,
              ])
            );
          };
          const editorPlayback = () =>
            props.app.videoPlayback.for(
              JSON.stringify([
                "editor",
                pictureOwner(),
                pictureSource()?.src,
                pictureSource()?.media,
              ]),
            );
          let pictureKey: string | undefined;
          let pictureIdentity: string | undefined;
          let pictureRequest = 0;
          let pictureAbort: AbortController | undefined;
          onCleanup(() => {
            pictureRequest++;
            pictureAbort?.abort();
          });
          const [cropRegions, setCropRegions] =
            createSolidSignal<readonly CanvasCropBox[]>();
          createEffect(() => {
            docTick();
            executions();
            setCropRegions(undefined);
            const at = valueTarget();
            if (!at || at.current.row.viewId !== "core.crop") return;
            const backend = props.app.backendForTab(at.tab);
            const execution = props.app.executionForTab(at.tab);
            const compiled =
              execution?.artifact &&
              props.app.compileTab(at.tab, execution.artifact.scope);
            const path = viewInstancePath(at.tab);
            const depth = at.tab.graphStack
              .get()
              .lastIndexOf(at.target.graphId);
            if (
              backend.protocol !== "dinkster" ||
              execution?.status !== "completed" ||
              !execution.artifact ||
              !compiled?.ok ||
              !path ||
              depth < 0 ||
              execution.ref.connection !== backend.id ||
              compiled.artifact.connection !== backend.id ||
              execution.artifact.snapshot.lineage !== at.tab.store.doc.lineage
            )
              return;
            const ids =
              occurrencesForView({
                instancePath: path.slice(0, depth),
                runtimeIds: Object.keys(execution.outputs),
                toSource: execution.artifact.provenance.toSource,
              }).own.get(at.target.nodeId) ?? [];
            const runtimeId = ids.length === 1 ? ids[0] : undefined;
            if (
              !runtimeId ||
              liveExactnessFor(
                compiled.artifact,
                execution.artifact,
              )?.(runtimeId) !== true
            )
              return;
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            const values = backend.connection.values();
            const query = {
              jobId: execution.ref.prompt,
              nodeId: runtimeId,
              outputId:
                execution.artifact.provenance.outputAliases?.[runtimeId]?.[
                  "regions"
                ] ?? "regions",
            };
            void (async () => {
              const peek = await values.peek(query, {
                signal: controller.signal,
              });
              if (
                controller.signal.aborted ||
                !peek.available ||
                peek.descriptor.typeId !== "REGION"
              )
                return;
              const info = peek.renditions.find(
                (info) =>
                  info.kind === "boxes" && info.mime === "application/json",
              );
              if (!info) return;
              const regions = await values.read(
                query,
                peek.descriptor,
                async () => {
                  const result = await values.rendition(query, info.kind, {
                    signal: controller.signal,
                    descriptor: peek.descriptor,
                    ...(info.version === undefined
                      ? {}
                      : { rendererVersion: info.version }),
                  });
                  if (
                    controller.signal.aborted ||
                    !result.available ||
                    result.mime !== info.mime ||
                    result.fingerprint !== peek.descriptor.fingerprint ||
                    result.bytes.byteLength > 16 * 1024 * 1024
                  )
                    return undefined;
                  const data: unknown = JSON.parse(
                    new TextDecoder().decode(result.bytes),
                  );
                  const box = (value: unknown): CanvasCropBox | undefined => {
                    if (
                      !value ||
                      typeof value !== "object" ||
                      Array.isArray(value)
                    )
                      return undefined;
                    const fields = value as Record<string, unknown>;
                    return ["x", "y", "width", "height"].every(
                      (key) =>
                        typeof fields[key] === "number" &&
                        Number.isFinite(fields[key]),
                    )
                      ? {
                          x: fields["x"] as number,
                          y: fields["y"] as number,
                          width: fields["width"] as number,
                          height: fields["height"] as number,
                        }
                      : undefined;
                  };
                  const frames = Array.isArray(data)
                    ? data.map((frame) =>
                        Array.isArray(frame) && frame.length === 1
                          ? frame[0]
                          : frame,
                      )
                    : [data];
                  const boxes = frames.map(box);
                  return boxes.length &&
                    boxes.every(
                      (box): box is CanvasCropBox => box !== undefined,
                    )
                    ? boxes
                    : undefined;
                },
              );
              if (!controller.signal.aborted) setCropRegions(regions);
            })().catch(() => {
              /* An expired result leaves the picture explicitly unknown. */
            });
          });
          const [incomingRegions, setIncomingRegions] =
            createSolidSignal<Json>();
          createEffect(() => {
            docTick();
            executions();
            const at = valueTarget();
            if (!at || at.current.row.viewId !== "core.regions") return;
            const inputId = at.current.field.parts?.reads["incoming"];
            if (!inputId || !at.current.wiredParts.has("incoming")) {
              setIncomingRegions(undefined);
              return;
            }
            const abort = new AbortController();
            onCleanup(() => abort.abort());
            void readEditorRegions(
              props.app,
              at.tab,
              { ...at.target, inputId },
              abort.signal,
            )
              .then((value) => {
                if (!abort.signal.aborted) setIncomingRegions(value);
              })
              .catch(() => undefined);
          });
          // Points wired into the shape picture: placed in a Points node's picture
          // before a run, or read from the node that gives them once a run holds them.
          const [shapeWired, setShapeWired] = createSolidSignal<
            Readonly<Record<string, Json>>
          >({});
          createEffect(() => {
            docTick();
            executions();
            const at = valueTarget();
            if (!at || at.current.row.viewId !== "core.shape") {
              setShapeWired({});
              return;
            }
            const graph = at.tab.store.doc.graphs[at.target.graphId];
            const resolve = props.app.registryForTab(at.tab)?.resolve;
            const backend = props.app.backendForTab(at.tab);
            const known: Record<string, Json> = {};
            const later: [
              string,
              { readonly producer: string; readonly output: string },
            ][] = [];
            for (const part of ["points", "position"]) {
              const inputId =
                at.current.field.parts?.writes[part] ??
                at.current.field.parts?.reads[part];
              if (
                !graph ||
                !resolve ||
                !inputId ||
                !at.current.wiredParts.has(part)
              )
                continue;
              const source = pointsBeforeRun(graph, resolve, {
                nodeId: at.target.nodeId,
                inputId,
              });
              if (source && "value" in source) known[part] = source.value;
              else if (source) later.push([part, source]);
            }
            if (JSON.stringify(untrack(shapeWired)) !== JSON.stringify(known))
              setShapeWired(known);
            const execution = props.app.executionForTab(at.tab);
            const compiled = props.app.compileTabCached(at.tab);
            const path = viewInstancePath(at.tab);
            const depth = at.tab.graphStack
              .get()
              .lastIndexOf(at.target.graphId);
            if (
              !later.length ||
              backend.protocol !== "dinkster" ||
              execution?.status !== "completed" ||
              !execution.artifact ||
              !compiled?.ok ||
              !path ||
              depth < 0 ||
              execution.ref.connection !== backend.id ||
              compiled.artifact.connection !== backend.id ||
              execution.artifact.snapshot.lineage !== at.tab.store.doc.lineage
            )
              return;
            const own = occurrencesForView({
              instancePath: path.slice(0, depth),
              runtimeIds: Object.keys(execution.outputs),
              toSource: execution.artifact.provenance.toSource,
            }).own;
            const exact = liveExactnessFor(
              compiled.artifact,
              execution.artifact,
            );
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            const values = backend.connection.values();
            for (const [part, source] of later) {
              const ids = own.get(source.producer) ?? [];
              const runtimeId = ids.length === 1 ? ids[0] : undefined;
              if (!runtimeId || exact?.(runtimeId) !== true) continue;
              const query = {
                jobId: execution.ref.prompt,
                nodeId: runtimeId,
                outputId:
                  execution.artifact.provenance.outputAliases?.[runtimeId]?.[
                    source.output
                  ] ?? source.output,
              };
              void (async () => {
                const peek = await values.peek(query, {
                  signal: controller.signal,
                });
                if (
                  controller.signal.aborted ||
                  !peek.available ||
                  peek.descriptor.typeId !== "POINTS"
                )
                  return;
                const info = peek.renditions.find(
                  (info) =>
                    info.kind === "points" && info.mime === "application/json",
                );
                if (!info) return;
                const value = await values.read(
                  query,
                  peek.descriptor,
                  async () => {
                    const result = await values.rendition(query, info.kind, {
                      signal: controller.signal,
                      descriptor: peek.descriptor,
                      ...(info.version === undefined
                        ? {}
                        : { rendererVersion: info.version }),
                    });
                    if (
                      controller.signal.aborted ||
                      !result.available ||
                      result.mime !== info.mime ||
                      result.fingerprint !== peek.descriptor.fingerprint ||
                      result.bytes.byteLength > 16 * 1024 * 1024
                    )
                      return undefined;
                    return JSON.parse(
                      new TextDecoder().decode(result.bytes),
                    ) as Json;
                  },
                );
                if (!controller.signal.aborted && value !== undefined)
                  setShapeWired((previous) => ({ ...previous, [part]: value }));
              })().catch(() => {
                /* An expired result leaves the wired points unknown. */
              });
            }
          });
          createEffect(() => {
            docTick();
            executions();
            const at = valueTarget();
            if (
              at === undefined ||
              ![
                "core.crop",
                "core.trim",
                "core.shape",
                "core.regions",
              ].includes(at.current.row.viewId)
            )
              return;
            const graph = at.tab.store.doc.graphs[at.target.graphId];
            const resolve = props.app.registryForTab(at.tab)?.resolve;
            const inputId =
              at.current.field.parts?.reads[
                {
                  "core.crop": "input",
                  "core.shape": "image",
                  "core.regions": "image",
                }[at.current.row.viewId] ?? "video"
              ];
            const backend = props.app.backendForTab(at.tab);
            if (
              !graph ||
              !resolve ||
              !inputId ||
              backend.protocol !== "dinkster"
            )
              return;
            const source = mediaBeforeRun(graph, resolve, {
              nodeId: at.target.nodeId,
              inputId,
            });
            const owner = pictureOwner()!;
            const runtime = !source
              ? props.app.executionForTab(at.tab)
              : undefined;
            const identity = JSON.stringify([
              owner,
              backend.id,
              source,
              runtime?.key,
              runtime?.status,
              runtime ? at.tab.store.revision : undefined,
            ]);
            const key = JSON.stringify([
              identity,
              backend.fileFacts.generation.get(),
            ]);
            if (key === pictureKey) return;
            pictureKey = key;
            const request = ++pictureRequest;
            pictureAbort?.abort();
            pictureAbort = new AbortController();
            if (identity !== pictureIdentity) setPictureSource(undefined);
            pictureIdentity = identity;
            if (!source) {
              void openEditorPicture(
                props.app,
                at.tab,
                { ...at.target, inputId },
                pictureAbort.signal,
              )
                .then((picture) => {
                  if (request === pictureRequest && picture)
                    setPictureSource({ ...picture, owner });
                })
                .catch(() => {
                  /* An expired input leaves the picture unknown. */
                });
              return;
            }
            void backend.fileFacts.ensure(source.asset.digest).then(() => {
              if (request !== pictureRequest) return;
              const facts = backend.fileFacts.read(source.asset.digest);
              if (!facts?.width || !facts.height) return;
              const media = applyMediaEdits(
                {
                  ...facts,
                  width: facts.width,
                  height: facts.height,
                  ...(facts.frames === undefined
                    ? {}
                    : { frameCount: facts.frames }),
                },
                source.edits,
                source.rendition === "video",
              );
              if (typeof media === "string") return;
              const count = media.frames?.length ?? facts.frames;
              const duration =
                media.frames !== undefined && media.fps
                  ? media.frames.length / media.fps
                  : facts.duration;
              const url = backend.connection.assetUrl(source.asset.digest);
              const renditionUrl = `${url}/video?edits=${encodeURIComponent(JSON.stringify(media.videoEdits))}`;
              const picture: MediaPictureSource & { owner: string } = {
                owner,
                src: url,
                video: source.rendition === "video",
                media,
                ...(source.rendition === "video"
                  ? {
                      fallbackSrc: `${url}/video`,
                      inspection: fileVideoInspection(
                        {
                          ...facts,
                          width: media.width,
                          height: media.height,
                          ...(media.fps === undefined
                            ? {}
                            : { fps: media.fps }),
                          ...(count === undefined ? {} : { frames: count }),
                          ...(duration === undefined ? {} : { duration }),
                        },
                        {
                          url: renditionUrl,
                          onRefresh: (listener) => {
                            const principal =
                              backend.connection.principalGeneration.get();
                            const refresh = () => {
                              if (
                                !pictureAbort?.signal.aborted &&
                                identity === pictureIdentity &&
                                principal ===
                                  backend.connection.principalGeneration.get() &&
                                backend.connection.status.get() === "connected"
                              )
                                listener();
                            };
                            const stops = [
                              backend.connection.status.subscribe(refresh),
                              backend.connection.onMountsChanged(refresh),
                              backend.connection.onLibraryChanged(refresh),
                              backend.supervisor.subscribe((status) => {
                                if (
                                  status?.state === "ready" &&
                                  !status.progress &&
                                  !status.libraryPause
                                )
                                  refresh();
                              }),
                            ];
                            return () => {
                              for (const stop of stops) stop();
                            };
                          },
                        },
                      ),
                      resolvePlayback: async (signal: AbortSignal) => {
                        const response = await fetchRequest(renditionUrl, {
                          signal,
                        });
                        if (!response.ok)
                          throw new Error(
                            `Incoming video request failed (${response.status})`,
                          );
                        const blob = await response.blob();
                        signal.throwIfAborted();
                        if (blob.size > 32 * 1024 * 1024)
                          throw new Error(
                            "Incoming video exceeds the playback size limit",
                          );
                        const src = URL.createObjectURL(blob);
                        signal.addEventListener(
                          "abort",
                          () => URL.revokeObjectURL(src),
                          { once: true },
                        );
                        try {
                          const decoded = await inspectBoardMediaMetadata(
                            src,
                            "video/mp4",
                            signal,
                          );
                          if (!decoded.width || !decoded.height)
                            throw new Error(
                              "Incoming video picture is unavailable",
                            );
                          return {
                            src,
                            sourceBox: {
                              x: 0,
                              y: 0,
                              width: decoded.width,
                              height: decoded.height,
                            },
                          };
                        } catch (error) {
                          URL.revokeObjectURL(src);
                          throw error;
                        }
                      },
                    }
                  : {}),
                sourceFps: facts.fps,
                count,
                duration,
              };
              if (
                JSON.stringify(untrack(pictureSource)) !==
                JSON.stringify(picture)
              )
                setPictureSource(picture);
            });
          });
          const mediaPicture = () => {
            docTick();
            const at = valueTarget();
            if (
              !at ||
              ![
                "core.crop",
                "core.trim",
                "core.shape",
                "core.regions",
              ].includes(at.current.row.viewId)
            )
              return undefined;
            const node =
              at.tab.store.doc.graphs[at.target.graphId]?.nodes[
                at.target.nodeId
              ];
            const schema =
              node && props.app.registryForTab(at.tab)?.resolve(node.type);
            // A field with nothing stored holds what its row shows: an automatic
            // field's value in use, else its widget's default, in the scope the
            // node's choices make active.
            const inputs =
              schema && node
                ? elabInputsOf(elaborateInterface(schema, node))
                : [];
            const shown = (key: string): Json | undefined => {
              const input = inputs.find((item) => valueKeyOf(item) === key);
              // A field with no widget, such as Points, holds its declared default.
              return (input?.derivedValue ??
                input?.automatic?.value ??
                (input?.spec.widget === undefined
                  ? input?.spec.ext?.["default"]
                  : effectiveWidgetDefault(input.spec.widget))) as
                | Json
                | undefined;
            };
            const row = (part: string) =>
              at.current.field.parts?.writes[part] ??
              at.current.field.parts?.reads[part];
            const fixed = (part: string) => {
              const live = item();
              const graph = at.tab.store.doc.graphs[at.target.graphId];
              const node = graph?.nodes[at.target.nodeId];
              const schema =
                node && props.app.registryForTab(at.tab)?.resolve(node.type);
              const inputId = live?.field.parts?.writes[part];
              const input =
                schema && node
                  ? elabInputsOf(elaborateInterface(schema, node)).find(
                      (input) => input.spec.id === inputId,
                    )
                  : undefined;
              const state = schema?.body.some(
                (row) =>
                  row.kind === "state" && row.id === inputId && !row.partOfRun,
              );
              if (
                !live ||
                live.field.readOnly ||
                live.field.disabled ||
                (!input && !state) ||
                input?.readOnly ||
                input?.disabled ||
                input?.kept !== undefined ||
                live.wiredParts.has(part)
              )
                return true;
              if (!graph || !inputId) return true;
              const index = buildRerouteIndex(graph);
              const port = portRefKey({
                node: asNodeId(at.target.nodeId),
                port: asPortId(inputId),
              });
              return (
                index.inputDriverOf.has(port) || index.netSourceOf.has(port)
              );
            };
            return {
              field: (part: string): Json | undefined =>
                (at.current.wiredParts.has(part)
                  ? (at.current.carriedParts[part] ?? shapeWired()[part])
                  : row(part) === undefined
                    ? undefined
                    : node && Object.hasOwn(node.values, row(part)!)
                      ? node.values[row(part)!]
                      : shown(row(part)!)) as Json | undefined,
              choice: (id: string) => node?.dynamic?.[id]?.selected,
              fixed,
              wireColor: (part: string) => {
                if (!at.current.wiredParts.has(part) || !schema || !node)
                  return undefined;
                const input = elabInputsOf(
                  elaborateInterface(schema, node),
                ).find((input) => input.spec.id === row(part));
                return input
                  ? presentedType(defaultTokens, input.spec.type).color
                  : undefined;
              },
              preview: (
                values: Readonly<Record<string, number>> | undefined,
              ) => {
                const live = item();
                const shown =
                  values && live && !live.field.readOnly && !live.field.disabled
                    ? Object.fromEntries(
                        Object.entries(values).flatMap(([part, value]) => {
                          const inputId = live.field.parts?.writes[part];
                          return inputId === undefined || fixed(part)
                            ? []
                            : [[inputId, value]];
                        }),
                      )
                    : undefined;
                setEditorDrafts((previous) => {
                  if (
                    shown === undefined
                      ? !previous.has(key)
                      : jsonSameValue(previous.get(key)?.values, shown)
                  )
                    return previous;
                  const next = new Map(previous);
                  if (shown === undefined) next.delete(key);
                  else
                    next.set(key, { nodeId: at.target.nodeId, values: shown });
                  return next;
                });
              },
              commit: (values: Readonly<Record<string, Json>>) => {
                const live = item();
                if (!live || live.field.readOnly || live.field.disabled) return;
                const written = Object.fromEntries(
                  Object.entries(values).flatMap(([part, value]) => {
                    const inputId = live.field.parts?.writes[part];
                    return inputId === undefined || fixed(part)
                      ? []
                      : [[inputId, value]];
                  }),
                );
                if (Object.keys(written).length)
                  return props.app.dispatchEditInBackground(
                    at.tab,
                    withMaterializeFrames(
                      at.target.graphId,
                      at.target.nodeId,
                      live.field.materialize,
                      {
                        command: "node.setValues",
                        params: {
                          graphId: at.target.graphId,
                          nodeId: at.target.nodeId,
                          values: written,
                        },
                      },
                    ),
                  );
              },
            };
          };
          createEffect(() => {
            // The size the picture knows is stored only with the person's own
            // edit of this node, in the same undo step; opening never writes it.
            const source = pictureSource(),
              editor = mediaPicture(),
              at = valueTarget();
            if (
              !source ||
              !editor ||
              !at ||
              source.owner !== pictureOwner() ||
              ["core.shape", "core.regions"].includes(at.current.row.viewId)
            )
              return;
            const facts =
              at.current.row.viewId === "core.crop"
                ? {
                    last_width: source.media.width,
                    last_height: source.media.height,
                  }
                : {
                    last_fps: source.media.fps,
                    last_duration: source.duration,
                  };
            const { graphId, nodeId } = at.target;
            const edits = (invocation: CommandInvocation): boolean => {
              const params = invocation.params as JsonObject;
              return invocation.command === "batch" &&
                Array.isArray(params["invocations"])
                ? (
                    params[
                      "invocations"
                    ] as unknown as readonly CommandInvocation[]
                  ).some(edits)
                : [
                    "node.setValue",
                    "node.setValues",
                    "dynamic.selectOption",
                  ].includes(invocation.command) &&
                    params["graphId"] === graphId &&
                    params["nodeId"] === nodeId;
            };
            const companion = (
              tab: Tab,
              invocation: CommandInvocation,
              after: WorkflowDocument,
            ): CommandInvocation | undefined => {
              // A deleted node keeps nothing; writing to it would refuse the whole delete.
              if (
                tab !== at.tab ||
                after.graphs[graphId]?.nodes[nodeId] === undefined ||
                !edits(invocation)
              )
                return undefined;
              const writes = at.current.field.parts?.writes ?? {};
              const values = Object.fromEntries(
                Object.entries(facts).flatMap(([part, value]) =>
                  value !== undefined &&
                  writes[part] !== undefined &&
                  value !== editor.field(part) &&
                  !editor.fixed(part)
                    ? [[writes[part]!, value]]
                    : [],
                ),
              );
              return Object.keys(values).length
                ? {
                    command: "node.setValues",
                    params: { graphId, nodeId, values },
                  }
                : undefined;
            };
            props.app.editCompanions.add(companion);
            onCleanup(() => props.app.editCompanions.delete(companion));
          });
          const cameraAngle = () => {
            const at = valueTarget();
            if (
              at === undefined ||
              at.current.row.viewId !== "core.cameraAngle"
            )
              return undefined;
            const parts = at.current.field.parts;
            const node =
              at.tab.store.doc.graphs[at.target.graphId]?.nodes[
                at.target.nodeId
              ];
            const schema =
              node === undefined
                ? undefined
                : props.app.registryForTab(at.tab)?.resolve(node.type);
            const defaults =
              schema === undefined ? {} : defaultValuesOf(schema);
            // Each angle is the row the widget writes under that part; a wired one shows what its wire brought.
            const row = (part: string): string | undefined =>
              parts !== undefined && Object.hasOwn(parts.writes, part)
                ? parts.writes[part]
                : undefined;
            const fields = Object.fromEntries(
              CAMERA_ANGLE_PARTS.map((part) => {
                const wired = at.current.wiredParts.has(part);
                const written = row(part);
                const value = wired
                  ? at.current.carriedParts[part]
                  : written === undefined
                    ? undefined
                    : (node?.values[written] ?? defaults[written]);
                return [
                  part,
                  {
                    value: typeof value === "number" ? value : undefined,
                    wired,
                  },
                ];
              }),
            ) as Parameters<typeof CameraAngleSpace>[0]["fields"];
            return {
              fields,
              commit: (part: string, value: number) => {
                const live = item();
                if (
                  live === undefined ||
                  live.field.readOnly ||
                  live.field.disabled
                )
                  return;
                const inputId = row(part);
                if (inputId === undefined) return;
                void props.app.dispatchEditInBackground(
                  at.tab,
                  withMaterializeFrames(
                    at.target.graphId,
                    at.target.nodeId,
                    at.current.field.materialize,
                    {
                      command: "node.setValue",
                      params: {
                        graphId: at.target.graphId,
                        nodeId: at.target.nodeId,
                        inputId,
                        value,
                      },
                    },
                  ),
                );
              },
            };
          };
          return (
            <Show when={item() !== undefined && projected() !== undefined}>
              <NodeEditorSpaceOverlay
                item={item()!}
                rect={projected()!}
                scale={editorViewport().scale * (item()!.paintScale ?? 1)}
                canvas={canvasEl}
                covers={covers()}
                {...(item()!.field.viewId !== "core.saveTarget"
                  ? {}
                  : {
                      saveTargetMenu: (
                        event: MouseEvent,
                        part: "mount" | "name" | undefined,
                      ) =>
                        openEditorMenu(
                          {
                            kind: "saveTarget",
                            nodeId: item()!.nodeId,
                            inputId: item()!.field.inputId,
                            ...(part === undefined ? {} : { part }),
                          },
                          event,
                        ),
                    })}
                pictureHeight={
                  item()!.nodeId === boundarySceneId("inputs")
                    ? {
                        // The panel has no stored size: its picture's new height is stored when the drag ends.
                        preview: () => {},
                        commit: (height) => {
                          const tab = activeTab();
                          if (tab !== undefined)
                            void props.app.dispatchTo(tab, {
                              command: "view.setPictureHeight",
                              params: {
                                graphId: currentGraphId(tab),
                                inputsPanel: true,
                                valueKey: item()!.row.valueKey,
                                height,
                              },
                            });
                        },
                      }
                    : {
                        preview: (height) =>
                          editorPictureHeights?.previewPictureHeight(
                            height === undefined
                              ? undefined
                              : {
                                  nodeId: item()!.nodeId,
                                  valueKey: item()!.row.valueKey,
                                  height,
                                },
                          ),
                        commit: (height) =>
                          editorPictureHeights?.commitPictureHeight(
                            item()!.nodeId,
                            item()!.row.valueKey,
                            height,
                          ),
                      }
                }
              >
                <Show
                  when={`${item()?.field.readOnly === true}:${item()?.field.disabled === true}`}
                  keyed
                >
                  {(_access) => (
                    <>
                      <Show when={recorder()}>
                        {(controller) => (
                          <AudioRecordSpace
                            controller={controller()}
                            value={item()?.value}
                            wired={item()?.wired === true}
                            readOnly={readOnly()}
                          />
                        )}
                      </Show>
                      <Show when={webcam()}>
                        {(ports) => (
                          <WebcamSpace
                            value={item()?.value}
                            ports={ports()}
                            measured={(height) => {
                              const current = item();
                              if (current !== undefined)
                                measureEditorControls(current, height);
                            }}
                            wired={item()?.wired === true}
                            readOnly={readOnly()}
                            carried={item()?.carried}
                            covered={covered()}
                          />
                        )}
                      </Show>
                      <Show when={curve()}>
                        {(at) => (
                          <CurveSpace
                            value={at().value}
                            commit={at().commit}
                            histogram={at().histogram}
                            wired={item()?.wired === true}
                            readOnly={readOnly()}
                            histogramInput={
                              item()?.row.histogram === undefined
                                ? "none"
                                : item()!.row.histogram!.connected
                                  ? "wired"
                                  : "unwired"
                            }
                            options={item()?.field.spec.options ?? {}}
                          />
                        )}
                      </Show>
                      <Show when={saveTarget()}>
                        {(at) => (
                          <Show when={at().owner} keyed>
                            {(_owner) => (
                              <SaveTargetSpace
                                value={
                                  item()?.value ??
                                  (item()?.wired
                                    ? undefined
                                    : effectiveWidgetDefault(
                                        item()!.field.spec,
                                      ))
                                }
                                parts={item()?.saveTargetParts}
                                wired={item()?.wired === true}
                                readOnly={item()?.field.readOnly === true}
                                disabled={item()?.field.disabled === true}
                                fetchMounts={at().fetchMounts}
                                commit={at().commit}
                                openStorage={() =>
                                  props.app.commands.get("storage.open")?.run()
                                }
                                help={at().help}
                                measured={(height) => {
                                  const current = item();
                                  if (current !== undefined)
                                    measureEditorControls(current, height);
                                }}
                                preview={(value) => {
                                  const current = item();
                                  setEditorDrafts((previous) => {
                                    if (
                                      value === undefined
                                        ? !previous.has(key)
                                        : current !== undefined &&
                                          jsonSameValue(
                                            previous.get(key)?.values[
                                              current.row.valueKey
                                            ],
                                            value,
                                          )
                                    )
                                      return previous;
                                    const next = new Map(previous);
                                    if (value === undefined) next.delete(key);
                                    else if (current !== undefined)
                                      next.set(key, {
                                        nodeId: current.nodeId,
                                        values: {
                                          [current.row.valueKey]: value,
                                        },
                                      });
                                    return next;
                                  });
                                }}
                                queue={() => {
                                  const command =
                                    props.app.commands.get("workflow.queue");
                                  if (command?.enabled?.() !== false)
                                    command?.run();
                                }}
                              />
                            )}
                          </Show>
                        )}
                      </Show>
                      <Show when={load3d()}>
                        {(at) => (
                          <Load3dSpace
                            value={item()?.value}
                            wired={item()?.wired === true}
                            readOnly={readOnly()}
                            measured={(height) => {
                              const current = item();
                              if (current !== undefined)
                                measureEditorControls(current, height);
                            }}
                            sourceKey={at().sourceKey}
                            ports={at().ports}
                            captures={at().captures}
                            live={liveModelViews().has(key) && !covered()}
                            onWake={() =>
                              setWokenModelViews((woken) =>
                                [
                                  key,
                                  ...woken.filter((other) => other !== key),
                                ].slice(0, LIVE_MODEL_VIEWS),
                              )
                            }
                            openSections={item()?.row.openSections ?? []}
                            cameraWired={
                              item()?.wired === true ||
                              item()?.wiredParts.has("camera_info") === true
                            }
                            placementWired={
                              item()?.wired === true ||
                              item()?.wiredParts.has("model_3d_info") === true
                            }
                          />
                        )}
                      </Show>
                      <Show when={cameraAngle()}>
                        {(at) => (
                          <CameraAngleSpace
                            fields={at().fields}
                            readOnly={readOnly()}
                            commit={at().commit}
                          />
                        )}
                      </Show>
                      <Show when={mediaPicture()}>
                        {(at) => (
                          <Switch>
                            <Match when={item()?.row.viewId === "core.regions"}>
                              <RegionsSpace
                                source={pictureSource()}
                                field={at().field}
                                choice={at().choice}
                                fixed={at().fixed}
                                commit={at().commit}
                                incoming={incomingRegions()}
                                wired={
                                  item()?.wiredParts.has("incoming") === true
                                }
                                runKey={(() => {
                                  executions();
                                  const target = valueTarget();
                                  return (
                                    target &&
                                    props.app.executionForTab(target.tab)?.key
                                  );
                                })()}
                                color={
                                  presentedType(defaultTokens, {
                                    kind: "concrete",
                                    name: "REGION",
                                  }).color
                                }
                                openSections={["text", "position"].filter(
                                  (section) => {
                                    const target = valueTarget();
                                    return (
                                      target &&
                                      target.tab.store.doc.view.graphs[
                                        target.target.graphId
                                      ]?.nodes[target.target.nodeId]
                                        ?.sections?.[
                                        `${target.current.row.valueKey}.${section}`
                                      ]?.collapsed === false
                                    );
                                  },
                                )}
                                setSection={(section, open) => {
                                  const target = valueTarget();
                                  if (target)
                                    void props.app.dispatchTo(target.tab, {
                                      command: "view.setSectionCollapsed",
                                      params: {
                                        ...target.target,
                                        sectionId: `${target.current.row.valueKey}.${section}`,
                                        collapsed: open ? false : null,
                                      },
                                    });
                                }}
                                measured={(height) => {
                                  const current = item();
                                  if (current)
                                    measureEditorControls(current, height);
                                }}
                              />
                            </Match>
                            <Match when={item()?.row.viewId === "core.shape"}>
                              <ShapeSpace
                                source={pictureSource()}
                                field={at().field}
                                choice={at().choice}
                                fixed={at().fixed}
                                wireColor={at().wireColor}
                                commit={at().commit}
                                points={
                                  item()?.field.spec.options?.["points"] ===
                                  true
                                }
                                color={
                                  presentedType(defaultTokens, {
                                    kind: "concrete",
                                    name: "MASK",
                                  }).color
                                }
                                measured={(height) => {
                                  const current = item();
                                  if (current)
                                    measureEditorControls(current, height);
                                }}
                              />
                            </Match>
                            <Match when={true}>
                              <Show
                                when={item()?.row.viewId === "core.crop"}
                                fallback={
                                  <TrimSpace
                                    source={pictureSource()}
                                    playback={editorPlayback()}
                                    field={at().field}
                                    choice={at().choice}
                                    fixed={at().fixed}
                                    wireColor={at().wireColor}
                                    commit={at().commit}
                                    preview={at().preview}
                                    measured={(height) => {
                                      const current = item();
                                      if (current)
                                        measureEditorControls(current, height);
                                    }}
                                  />
                                }
                              >
                                <CropSpace
                                  source={pictureSource()}
                                  playback={editorPlayback()}
                                  regions={cropRegions()}
                                  field={at().field}
                                  choice={at().choice}
                                  fixed={at().fixed}
                                  commit={at().commit}
                                  preview={at().preview}
                                  measured={(height) => {
                                    const current = item();
                                    if (current)
                                      measureEditorControls(current, height);
                                  }}
                                />
                              </Show>
                            </Match>
                          </Switch>
                        )}
                      </Show>
                      <Show when={compare()?.owner} keyed>
                        {(_owner) => (
                          <ImageCompareSpace
                            frames={compare() ?? { image_a: [], image_b: [] }}
                            pictureHeight={item()?.row.picture?.height ?? 0}
                            measured={(height) => {
                              const current = item();
                              if (current !== undefined)
                                measureEditorControls(current, height);
                            }}
                          />
                        )}
                      </Show>
                      <Show when={item()?.row.viewId === "core.videoFrames"}>
                        <VideoFramesSpace
                          picture={framesPicture()}
                          measured={(height) => {
                            const current = item();
                            if (current !== undefined)
                              measureEditorControls(current, height);
                          }}
                        />
                      </Show>
                    </>
                  )}
                </Show>
              </NodeEditorSpaceOverlay>
            </Show>
          );
        }}
      </For>
      <For each={visibleOutputPreviewKeys()}>
        {(key) => {
          const item = () => outputImagePreviewFor(key);
          const projected = () => {
            const current = item();
            if (current === undefined) return undefined;
            const rect = mediaScreenRect(
              current.node,
              current.preview,
              editorViewport(),
              canvasClientRect(),
              current.paintScale,
            );
            return rect === undefined ||
              current.output.refusal !== undefined ||
              current.heading !== undefined
              ? rect
              : visibleOutputPagerRect(
                  rect,
                  canvasClientRect(),
                  editorViewport().scale * current.paintScale,
                );
          };
          const outputCovers = createMemo(
            () => {
              const current = item();
              return current === undefined ? [] : nodeCovers(current.id);
            },
            [],
            { equals: sameWorldRects },
          );
          const page = (index: number): void => {
            const currentItem = item();
            if (currentItem === undefined) return;
            setOutputPages((current) => {
              const next = new Map(current);
              if (next.size >= 128 && !next.has(key))
                next.delete(next.keys().next().value!);
              const count = currentItem.output.count;
              next.set(
                key,
                currentItem.output.mediaKind === undefined ||
                  currentItem.output.mediaKind === "image"
                  ? (index + count) % count
                  : Math.max(0, Math.min(index, count - 1)),
              );
              return next;
            });
          };
          return (
            <Show when={item()}>
              {(current) => (
                <Show when={projected()}>
                  {(rect) => (
                    <NodeOutputPager
                      title={current().title}
                      index={current().output.index}
                      count={current().output.count}
                      outputKey={key}
                      refusal={current().output.refusal}
                      {...(current().output.mediaKind === undefined
                        ? {}
                        : { mediaKind: current().output.mediaKind })}
                      {...(current().download === undefined
                        ? {}
                        : { download: current().download })}
                      savedPaths={[
                        ...new Set(
                          current().output.images.flatMap((image) =>
                            image.virtualPath === undefined
                              ? []
                              : [image.virtualPath],
                          ),
                        ),
                      ]}
                      strip={current().output.strip}
                      onPick={page}
                      play={current().play}
                      rect={rect()}
                      scale={editorViewport().scale * current().paintScale}
                      opacity={current().opacity}
                      heading={current().heading}
                      covers={outputCovers()}
                      hovered={(() => {
                        const pointer = previewPointer();
                        const area = rect();
                        return (
                          pointer !== undefined &&
                          pointer.x >= area.x &&
                          pointer.x < area.x + area.width &&
                          pointer.y >= area.y &&
                          pointer.y < area.y + area.height
                        );
                      })()}
                      canvas={canvasEl}
                      onPrevious={() => page(current().output.index - 1)}
                      onNext={() => page(current().output.index + 1)}
                      onActiveChange={(active) =>
                        setCanvasMediaActive(`pager:${key}`, active)
                      }
                      {...((current().output.mediaKind !== undefined &&
                        current().output.mediaKind !== "image") ||
                      (current().output.images.length === 0 &&
                        current().output.batch === undefined)
                        ? {}
                        : { onOpen: () => setOutputViewerKey(key) })}
                    />
                  )}
                </Show>
              )}
            </Show>
          );
        }}
      </For>
      <Show when={mediaViewerItem()}>
        {(viewer) => (
          <ExecutedImageViewer
            images={[viewer().item]}
            videoPlayback={props.app.videoPlayback}
            initialIndex={0}
            initialVideoIndex={mediaViewerIndex()}
            provenance={mediaViewerProvenance(viewer().title)}
            tabs={props.app.pages}
            backendUrl={
              props.app.backends
                .get()
                .find(
                  (backend) =>
                    backend.id === outputViewerProvenance()?.backendId,
                )?.baseUrl
            }
            onRequestClose={closeMediaViewer}
          />
        )}
      </Show>
      <Show when={outputViewerKey()} keyed>
        {(_outputKey) => (
          <Show when={outputViewer()}>
            {(viewer) => (
              <ExecutedImageViewer
                images={viewer().preview.output.images}
                videoPlayback={props.app.videoPlayback}
                batch={viewer().preview.output.batch}
                initialIndex={viewer().preview.output.index}
                provenance={viewer().provenance}
                tabs={props.app.pages}
                backendUrl={
                  props.app.backends
                    .get()
                    .find(
                      (backend) => backend.id === viewer().provenance.backendId,
                    )?.baseUrl
                }
                onRequestClose={closeOutputViewer}
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={canvasListsShown()}>
        <div
          class="canvas-widget-a11y"
          role="group"
          aria-label="Canvas widget controls"
        >
          <For each={widgetA11yTargets().map((item) => item.id)}>
            {(id) => {
              const widgetTooltipOwner = Symbol("canvas-widget-focus");
              onCleanup(() =>
                props.tooltips?.hideMatching(() => true, widgetTooltipOwner),
              );
              let retainedItem = widgetA11yById().get(id)!;
              const item = () => {
                const current = widgetA11yById().get(id);
                if (current !== undefined) retainedItem = current;
                return retainedItem;
              };
              let previousTarget = item().target;
              createEffect(() => {
                const target = item().target;
                if (previousTarget !== undefined && target !== undefined) {
                  props.tooltips?.refreshTarget(
                    previousTarget,
                    target,
                    widgetTooltipOwner,
                  );
                }
                previousTarget = target;
              });
              return (
                <ProductButton
                  size="compact"
                  type="button"
                  data-testid={
                    item().activate
                      ? "canvas-exposure-a11y"
                      : "canvas-widget-a11y"
                  }
                  aria-label={item().label}
                  aria-pressed={item().pressed}
                  disabled={item().disabled}
                  onClick={() => item().activate?.()}
                  onFocus={() => {
                    item().focus?.();
                    const target = item().target as
                      | {
                          readonly kind: "widget";
                          readonly hit: {
                            readonly node: SceneNode;
                            readonly row: WidgetLayoutRow;
                          };
                        }
                      | undefined;
                    if (target === undefined) return;
                    focusEditorRow(
                      {
                        nodeId: target.hit.node.id,
                        valueKey: target.hit.row.valueKey,
                      },
                      { tooltipOnly: true },
                    );
                    props.tooltips?.show(
                      target,
                      {
                        x: 0,
                        y: 0,
                        boundary: canvasEl,
                        paintedRect: () => {
                          const viewport = editorViewport();
                          const canvas = canvasEl.getBoundingClientRect();
                          const hit = (item().target as typeof target)!.hit;
                          const { node, row } = hit;
                          return new DOMRect(
                            canvas.left + node.x * viewport.scale + viewport.x,
                            canvas.top +
                              (node.y + row.y) * viewport.scale +
                              viewport.y,
                            node.layout.width * viewport.scale,
                            row.height * viewport.scale,
                          );
                        },
                      },
                      undefined,
                      true,
                      widgetTooltipOwner,
                    );
                  }}
                  onBlur={() => {
                    if (item().focus !== undefined || rowFocus()?.tooltipOnly)
                      setRowFocus(undefined);
                    props.tooltips?.hide();
                  }}
                >
                  {item().label}
                </ProductButton>
              );
            }}
          </For>
        </div>
      </Show>
      <CanvasPreviewA11y targets={previewA11yTargets()} />
      <Show when={ancestorPromotion()} keyed>
        {(promotion) => (
          <ProductConfirmationDialog
            title={message("boundaryPanel.promotion.title", {
              row: promotion.row,
              name: promotion.destination,
            })}
            testId="boundary-ancestor-dialog"
            intent="add"
            consequence={`${promotion.description ?? message("boundaryPanel.promotion.description")} ${promotion.consequence ?? message("boundaryPanel.promotion.consequence")}`}
            items={promotion.definitions.map((definition) => ({
              name: definition.name,
              detail: message("boundaryPanel.usedIn", {
                count: definition.uses,
              }),
              outcome: message(
                definition.changed
                  ? "boundaryPanel.promotion.added"
                  : "boundaryPanel.promotion.existing",
              ),
            }))}
            actionLabel={message("boundaryPanel.promotion.action", {
              name: promotion.destination,
            })}
            pending={promotionPending()}
            error={promotionError()}
            onConfirm={() => void confirmAncestorPromotion()}
            onCancel={promotion.cancel}
          />
        )}
      </Show>
      <Show when={controllerMenu()}>
        {(menu) => (
          <div
            class="palette-layer controller-menu-layer"
            data-testid="seed-controller-catcher"
            onPointerDown={(event) => {
              if (event.target === event.currentTarget)
                setControllerMenu(undefined);
            }}
          >
            <ControllerModeMenu
              ref={(element) => {
                controllerMenuEl = element;
                element.style.left = `${menu().x}px`;
                element.style.top = `${menu().y}px`;
              }}
              mode={menu().mode}
              trigger={menu().trigger}
              choice={menu().choice}
              pending={pendingController() === menu().lifetime}
              refusal={menu().refusal}
              onMode={(mode) => {
                void commitControllerMode(menu(), mode);
              }}
            />
          </div>
        )}
      </Show>
      <Show when={cornerMenu() !== undefined}>
        <div
          class="canvas-popover-backdrop"
          data-testid="canvas-popover-backdrop"
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            closeCornerMenu();
          }}
        />
      </Show>
      <CanvasCornerControls
        ref={(element) => {
          cornerControlsEl = element;
          onMount(() => {
            const stage = element.closest<HTMLElement>(".canvas-stage")!;
            const measure = (): void => {
              const inset =
                stage.getBoundingClientRect().bottom -
                element.getBoundingClientRect().top;
              stage.style.setProperty("--canvas-corner-inset", `${inset}px`);
            };
            const observer = new ResizeObserver(measure);
            observer.observe(element);
            observer.observe(stage);
            measure();
            onCleanup(() => {
              observer.disconnect();
              stage.style.removeProperty("--canvas-corner-inset");
            });
          });
        }}
        minimapRef={(element) => {
          minimapEl = element;
        }}
        size={
          (settingsTick(),
          props.app.settings.get<string>("canvas.minimap.size"))
        }
        minimapVisible={minimapVisible()}
        namedWires={namedWires()}
        settings={minimapSwitches()}
        zoom={editorViewport().scale}
        menu={cornerMenu()}
        menuMaxHeight={cornerMenuHeight()}
        shortcuts={
          (settingsTick(),
          {
            zoomIn: props.app.keybindings.combo("view.zoomIn"),
            zoomOut: props.app.keybindings.combo("view.zoomOut"),
          })
        }
        onToggleMinimap={toggleMinimap}
        onToggleSetting={(id) => {
          const setting = `canvas.minimap.${id}`;
          props.app.settings.set(
            setting,
            !props.app.settings.get<boolean>(setting),
          );
          repaintMinimap?.();
        }}
        onOpenMenu={openCornerMenu}
        onCloseMenu={closeCornerMenu}
        onFit={() => fitCanvas?.()}
        onZoomBy={(factor) => zoomCanvas?.(factor)}
        onZoomTo={(scale) => zoomCanvasTo?.(scale)}
      />

      <div ref={placeFrozenLine} class="frozen-banners">
        <Show when={props.stoppedSession}>
          {(stopped) => (
            <div
              class="frozen-banner"
              data-testid="workflow-session-recovery"
              role="status"
            >
              <span class="frozen-words" data-tone="warning">
                <Icon icon={TriangleAlert} />
                <strong class="frozen-label">
                  {message("shell.workflow.recovery.failed")}
                </strong>
                <span class="frozen-sync">
                  {message("shell.workflow.recovery.description")}
                </span>
              </span>
              <ProductButton
                icon={CopyPlus}
                size="compact"
                type="button"
                class="frozen-action"
                loading={stopped().pending}
                data-tooltip-label={message("shell.workflow.recovery.tooltip")}
                onClick={() => stopped().onCopy()}
              >
                {message("frozen.openCopy")}
              </ProductButton>
            </div>
          )}
        </Show>
        <Show when={activeTab()?.readOnlyDocument && activeTab()}>
          {(tab) => (
            <div class="frozen-banner" data-testid="blueprint-readonly-banner">
              <span class="frozen-words">
                <Icon icon={Snowflake} />
                <span class="frozen-label">{message("frozen.label")}</span>
              </span>
              <ProductButton
                icon={CopyPlus}
                size="compact"
                type="button"
                class="frozen-action"
                data-testid="frozen-open-copy"
                onClick={() => {
                  void props.app.duplicateTab(tab().id, true);
                }}
              >
                {message("frozen.openCopy")}
              </ProductButton>
            </div>
          )}
        </Show>
        <Show when={frozenInfo()}>
          {(f) => (
            <div
              class="frozen-banner"
              data-testid="frozen-banner"
              data-sync={f().sync}
            >
              <span class="frozen-words" data-tooltip-label={f().tooltip}>
                <Icon icon={Snowflake} />
                <span class="frozen-label">{message("frozen.label")}</span>
                <span class="frozen-sync">
                  {f().status === "running"
                    ? message("frozen.running", {
                        percent: Math.round((f().progress?.value ?? 0) * 100),
                      })
                    : f().status === "queued"
                      ? message("frozen.queued")
                      : f().queuedAt === undefined
                        ? ""
                        : message("frozen.ran", {
                            time: runClock(f().queuedAt!),
                          })}
                  <Show when={!f().boardRun}>
                    {" "}
                    {message(
                      f().sync === "in-sync"
                        ? "frozen.sync.inSync"
                        : f().sync === "diverged"
                          ? "frozen.sync.diverged"
                          : "frozen.sync.noLive",
                    )}
                  </Show>
                </span>
                <Show when={f().schemasUnavailable}>
                  <span
                    class="frozen-schema-warning"
                    data-testid="frozen-schema-missing"
                  >
                    schemas from this run are unavailable - nodes render without
                    definitions
                  </span>
                </Show>
              </span>
              <ProductButton
                icon={CopyPlus}
                size="compact"
                type="button"
                class="frozen-action"
                data-testid="frozen-open-copy"
                onClick={() => {
                  void props.app.duplicateTab(f().tab.id, true);
                }}
              >
                {message("frozen.openCopy")}
              </ProductButton>
              <Show when={f().live}>
                {(live) => (
                  <ProductButton
                    icon={ArrowDownToLine}
                    size="compact"
                    type="button"
                    class="frozen-action"
                    data-testid="frozen-go-live"
                    onClick={() => props.app.activeTabId.set(live().id)}
                  >
                    {message("frozen.goLive")}
                  </ProductButton>
                )}
              </Show>
            </div>
          )}
        </Show>
      </div>

      <Show when={stack().length > 1}>
        <CanvasGraphPath
          levels={stack().map(breadcrumbName)}
          onNavigate={(depth) => {
            const tab = activeTab();
            if (tab) truncateGraphStack(tab, depth);
          }}
        />
      </Show>

      <Show when={palette()}>
        {(p) => (
          <NodePalette
            anchor={p()}
            replacement={
              replacement() === undefined
                ? undefined
                : {
                    count: replacement()!.nodeIds.size,
                    losses: replacementLosses,
                  }
            }
            entries={paletteEntries}
            recentTypes={recentNodeTypes}
            widgetRegistry={widgetRegistry()}
            typeDisplayNames={(registry() ?? keptRegistry())?.typeDisplayNames}
            catalogRecovery={
              registry()?.schemas.size === 0 && activeTab() !== undefined ? (
                <Show when={props.app.backendForTab(activeTab()!)} keyed>
                  {(backend) => (
                    <NodeCatalogRecovery app={props.app} backend={backend} />
                  )}
                </Show>
              ) : undefined
            }
            bounds={() => canvasClientRect()}
            onCommit={async (entry) => {
              if (replacement() !== undefined) commitReplacement(entry);
              else if (entry.install !== undefined) {
                const anchor = palette();
                if (
                  (await runSearchAction(props.app, entry.install)) &&
                  palette() === anchor
                )
                  closePalette();
              } else paletteCommit(entry);
            }}
            onRemoveLinkDrop={() => {
              const anchor = palette();
              if (anchor === undefined) return;
              const { linkDrop: _drop, ...ordinary } = anchor;
              clearPaletteGhost();
              setPalette(ordinary);
            }}
            onHelp={(entry) => {
              const tab = activeTab();
              if (tab && props.app.openNodeHelp(tab, entry.type))
                closePalette();
            }}
            onClose={closePalette}
          />
        )}
      </Show>

      <Show when={linkDoubleClickMenu()} keyed>
        {(linkMenu) => (
          <div
            class="link-menu-layer"
            data-testid="link-double-click-backdrop"
            tabIndex={-1}
            onPointerDown={(event) => {
              if (
                event.target === event.currentTarget &&
                performance.now() - linkMenuOpenedAt >
                  LINK_MENU_DISMISS_GRACE_MS
              )
                setLinkDoubleClickMenu(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setLinkDoubleClickMenu(undefined);
            }}
            ref={(element) => queueMicrotask(() => element.focus())}
          >
            <div
              class="link-double-click-menu"
              data-testid="link-double-click-menu"
              style={{ left: `${linkMenu.x}px`, top: `${linkMenu.y}px` }}
            >
              <div class="link-menu-heading">
                {wireDescription(
                  linkMenu.context,
                  (registry() ?? keptRegistry())?.typeDisplayNames,
                )}
              </div>
              <ProductButton
                icon={Plus}
                variant="ghost"
                size="compact"
                type="button"
                onClick={() => {
                  setLinkDoubleClickMenu(undefined);
                  if (linkMenu.valid()) void insertRerouteAt(linkMenu.context);
                }}
              >
                Add reroute
              </ProductButton>
              <Show when={linkMenu.context.boundary !== true}>
                <ProductButton
                  icon={Plus}
                  variant="ghost"
                  size="compact"
                  type="button"
                  onClick={() => {
                    setLinkDoubleClickMenu(undefined);
                    if (linkMenu.valid()) openSplicePalette(linkMenu.context);
                  }}
                >
                  Insert node...
                </ProductButton>
              </Show>
            </div>
          </div>
        )}
      </Show>

      <Show when={menuPresence.value()} keyed>
        {(m) => (
          <ProductCascadingMenu
            anchor={m}
            entries={menuFlat(m.groups)}
            closing={menuPresence.closing()}
            onInvoke={(item) => menuInvoke(item)}
            onClose={(reason) => {
              if (menu() !== m) return;
              setMenu(undefined);
              if (reason === "escape") canvasEl.focus();
            }}
          />
        )}
      </Show>

      <Show when={problemBox()}>
        {(box) => {
          const placement = () => {
            editorViewport();
            problemBoxTick();
            return problemBoxHost?.place(box().nodeId);
          };
          return (
            <Show when={placement()}>
              {(at) => (
                <NodeProblemBox
                  ref={(element) => {
                    problemBoxElement = element;
                    const observer = new ResizeObserver(() =>
                      setProblemBoxHeight(
                        element.getBoundingClientRect().height,
                      ),
                    );
                    observer.observe(element);
                    onCleanup(() => {
                      observer.disconnect();
                      setProblemBoxHeight(0);
                    });
                  }}
                  x={at().x}
                  y={at().y}
                  maxWidth={at().maxWidth}
                  minWidth={at().minWidth}
                  nodeId={box().nodeId}
                  nodeTitle={box().nodeTitle}
                  lines={box().lines}
                  lastRun={
                    box().runLevel === "error" && lastRunNodes.has(box().nodeId)
                  }
                  highlighted={box().highlighted}
                  onPointLine={(line) => {
                    const open = problemBox();
                    if (!open) return;
                    if (line?.key !== open.highlighted)
                      setProblemBox({ ...open, highlighted: line?.key });
                    problemBoxHost?.highlightRow(
                      line?.row === undefined
                        ? undefined
                        : { nodeId: open.nodeId, row: line.row },
                    );
                  }}
                  onAction={(line, action) => {
                    const open = problemBox();
                    if (!open) return;
                    if (action === "clear-unused-slots") {
                      const tab = activeTab();
                      if (
                        tab === undefined ||
                        open.owner !== problemBoxHost?.owner()
                      )
                        return;
                      props.app.clearUnusedSlots(
                        tab,
                        currentGraphId(tab),
                        [open.nodeId],
                        viewInstancePath(tab),
                      );
                    } else if (
                      action === "repeat-items" ||
                      action === "use-one-item" ||
                      action === "put-in-list"
                    ) {
                      const tab = activeTab();
                      if (
                        tab === undefined ||
                        open.owner !== problemBoxHost?.owner() ||
                        line.problem === undefined
                      )
                        return;
                      closeProblemBox();
                      props.app.repairListInput(
                        tab,
                        {
                          ...line.problem.diagnostic,
                          anchor: {
                            ...line.problem.diagnostic.anchor,
                            occurrence: {
                              instancePath: (viewInstancePath(tab) ?? []).map(
                                asNodeId,
                              ),
                              node: asNodeId(open.nodeId),
                            },
                          },
                        },
                        action,
                      );
                    } else if (action === "remove-wires") {
                      const tab = activeTab();
                      if (
                        tab === undefined ||
                        open.owner !== problemBoxHost?.owner() ||
                        line.problem === undefined
                      )
                        return;
                      closeProblemBox();
                      props.app.removeProblemWires(tab, {
                        ...line.problem.diagnostic,
                        anchor: {
                          ...line.problem.diagnostic.anchor,
                          occurrence: {
                            instancePath: (viewInstancePath(tab) ?? []).map(
                              asNodeId,
                            ),
                            node: asNodeId(open.nodeId),
                          },
                        },
                      });
                    } else if (
                      action === "check-problem-fix" ||
                      action === "apply-problem-fix"
                    ) {
                      const tab = activeTab();
                      if (
                        tab === undefined ||
                        open.owner !== problemBoxHost?.owner() ||
                        line.fix === undefined
                      )
                        return;
                      if (action === "check-problem-fix") {
                        props.app.problemFixes.recheck(tab, line.fix.key);
                        refreshProblemBox();
                      } else
                        void props.app.problemFixes
                          .apply(tab, [line.fix])
                          .then(refreshProblemBox);
                    } else if (action === "show-log") {
                      openExecutionLogForNode(open.nodeId);
                    } else if (action === "dismiss-run") {
                      if (open.runLevel === "error")
                        dismissNodeError(open.nodeId);
                      else {
                        const tab = activeTab();
                        const exec =
                          tab === undefined
                            ? undefined
                            : props.app.executionForTab(tab);
                        closeProblemBox();
                        if (exec !== undefined)
                          setDismissedLogTabs((current) => {
                            const next = new Map(current);
                            next.set(
                              exec.key,
                              new Set([
                                ...(next.get(exec.key) ?? []),
                                `${open.nodeId}\u0000${open.runLevel}`,
                              ]),
                            );
                            return next;
                          });
                      }
                    } else if (
                      (action === "edit-field" ||
                        action === "set-secret" ||
                        action === "replace-secret") &&
                      line.row !== undefined
                    ) {
                      closeProblemBox();
                      problemBoxHost?.editField(open.nodeId, line.row);
                    } else if (action === "trust-machine") {
                      closeProblemBox();
                      props.app.openMachineTrust(
                        line.problem!.diagnostic.data!["machine"] as string,
                      );
                    } else if (action === "locate-asset") {
                      const data = line.problem!.diagnostic.data;
                      closeProblemBox();
                      problemBoxHost?.editField(
                        open.nodeId,
                        data!["input"] as string,
                        typeof data?.["digest"] === "string"
                          ? data["digest"]
                          : undefined,
                      );
                    } else {
                      const tab = activeTab();
                      if (tab === undefined) return;
                      closeProblemBox();
                      if (action === "review-model")
                        props.app.reviewModelDownload(
                          tab,
                          line.problem!.diagnostic,
                        );
                      else
                        props.app.openModelStorage(
                          tab,
                          line.problem!.diagnostic,
                        );
                    }
                  }}
                />
              )}
            </Show>
          );
        }}
      </Show>

      <Show when={badgePopover()}>
        {(p) => (
          <BadgePopover
            anchor={p()}
            problems={problemMessages}
            subgraphInfo={subgraphInfoFor}
            deprecationInfo={deprecationInfoFor}
            onApplyReplacement={async (nodeId) => {
              const tab = activeTab();
              const anchor = badgePopover();
              if (
                !tab ||
                !anchor ||
                !reviewReplacements() ||
                pendingReplacement === anchor.lifetime
              )
                return;
              const item = props.app
                .scanTabReplacements(tab)
                .find(
                  (item) =>
                    item.graphId === currentGraphId(tab) &&
                    item.nodeId === nodeId,
                );
              if (!item) return;
              const store = tab.store;
              pendingReplacement = anchor.lifetime;
              try {
                if (
                  (await props.app.applyReplacements(tab, [item])) &&
                  activeTab() === tab &&
                  tab.store === store &&
                  badgePopover()?.lifetime === anchor.lifetime
                ) {
                  setBadgePopover(undefined);
                }
              } finally {
                if (pendingReplacement === anchor.lifetime)
                  pendingReplacement = undefined;
              }
            }}
            onOpenSubgraph={openSubgraphFromPopover}
            onClose={() => setBadgePopover(undefined)}
          />
        )}
      </Show>

      <Show when={netPrompt()} keyed>
        {(p) => (
          <NamePrompt
            x={
              p.mode === "rename"
                ? p.x * editorViewport().scale + editorViewport().x
                : p.x
            }
            y={
              p.mode === "rename"
                ? p.y * editorViewport().scale + editorViewport().y
                : p.y
            }
            {...(p.title === undefined
              ? {}
              : { title: { ...p.title, scale: editorViewport().scale } })}
            testid="net-prompt"
            placeholder={
              p.mode === "create" ? "Net name..." : "New net name..."
            }
            initial={p.initial}
            onCommit={netPromptCommit}
            onCancel={() => setNetPrompt(undefined)}
          />
        )}
      </Show>

      <Show when={groupPrompt()} keyed>
        {(p) => (
          <NamePrompt
            x={p.x * editorViewport().scale + editorViewport().x}
            y={p.y * editorViewport().scale + editorViewport().y}
            title={{ ...p.title, scale: editorViewport().scale }}
            testid="group-prompt"
            placeholder="Group title..."
            initial={p.initial}
            onCommit={groupPromptCommit}
            onCancel={() => setGroupPrompt(undefined)}
          />
        )}
      </Show>

      <Show when={nodePrompt()} keyed>
        {(p) => (
          <NamePrompt
            x={p.x * editorViewport().scale + editorViewport().x}
            y={p.y * editorViewport().scale + editorViewport().y}
            title={{ ...p.title, scale: editorViewport().scale }}
            testid="node-prompt"
            placeholder="Node title..."
            initial={p.initial}
            onCommit={nodePromptCommit}
            onCancel={() => setNodePrompt(undefined)}
          />
        )}
      </Show>

      <Show when={boundaryPrompt()} keyed>
        {(p) => (
          <NamePrompt
            x={p.x}
            y={p.y}
            testid="boundary-prompt"
            placeholder={`${p.itemId} (empty resets)`}
            initial={p.initial}
            onCommit={boundaryPromptCommit}
            onCancel={() => setBoundaryPrompt(undefined)}
          />
        )}
      </Show>

      <Show when={rowFocus()}>
        {(focus) => (
          <RowFocusOverlay
            focus={focus()}
            viewport={editorViewport}
            boundary={canvasEl.parentElement!}
            onKeyDown={onRowFocusKey}
            onOpen={() => openFocusedRow()}
            onClose={(restoreFocus) => {
              setRowFocus(undefined);
              if (restoreFocus) canvasEl.focus();
            }}
            onRepresentation={(id) => {
              const representation = focus().representation;
              const tab = activeTab();
              if (
                representation === undefined ||
                tab === undefined ||
                tab.id !== focus().tabId
              )
                return;
              void props.app.dispatchTo(tab, {
                command: "view.setWidgetRepresentation",
                params: {
                  graphId: representation.graphId,
                  nodeId: representation.nodeId,
                  inputId: representation.inputId,
                  representation: id,
                },
              });
            }}
          />
        )}
      </Show>

      <Show when={secretEditor()} keyed>
        {(target) => (
          <ProductSecretDialog
            name={target.name}
            readNames={secretNamesRead(target.backend.connection)}
            contextKey={`${target.tab.id}:${target.backend.id}:${target.principal}`}
            onRead={async (name) => {
              if (
                !secretContextIsCurrent(
                  target.tab,
                  target.backend,
                  target.principal,
                )
              )
                throw new Error("Secret context changed");
              return target.backend.connection.fetchSecretPresence(name);
            }}
            onRemove={async (name) => {
              if (
                !secretContextIsCurrent(
                  target.tab,
                  target.backend,
                  target.principal,
                )
              )
                throw new Error("Secret context changed");
              await target.backend.connection.removeSecret(name);
            }}
            onUse={async (name) => {
              if (
                !secretContextIsCurrent(
                  target.tab,
                  target.backend,
                  target.principal,
                )
              )
                throw new Error("Secret context changed");
              if (
                !(await target.backend.connection.fetchSecretPresence(name)).set
              )
                throw new Error("Secret is not set");
              await target.chooseName(name);
            }}
            onSave={async (value, scope, name) => {
              if (
                !secretContextIsCurrent(
                  target.tab,
                  target.backend,
                  target.principal,
                )
              )
                throw new Error("Secret context changed");
              await target.backend.connection.saveSecret(name, value, scope);
              await target.chooseName(name);
              if (
                name === target.name &&
                secretContextIsCurrent(
                  target.tab,
                  target.backend,
                  target.principal,
                )
              ) {
                props.app.store.resolveSecretErrors(target.backend.id, name);
              }
            }}
            onCancel={() => setSecretEditor(undefined)}
            onSaved={() => {
              setSecretEditor(undefined);
              setSecretRevision((revision) => revision + 1);
            }}
          />
        )}
      </Show>

      <Show when={editor()} keyed>
        {(ed) => (
          <WidgetEditor
            app={props.app}
            ed={ed}
            dispatchEdit={(invocation, reportFailure) =>
              props.app.dispatchEditInBackground(
                ed.tab,
                invocation,
                reportFailure,
              )
            }
            boundary={canvasEl.parentElement!}
            viewport={editorViewport}
            previewValue={(value) =>
              setWidgetDraft((current) =>
                value === undefined
                  ? current?.editor === ed
                    ? undefined
                    : current
                  : { editor: ed, value },
              )
            }
            bindClickAway={(handler) => {
              editorClickAway = handler;
            }}
            {...(editsRowsInPlace()
              ? {
                  moveRow: (
                    from: {
                      readonly nodeId: string;
                      readonly valueKey: string;
                    },
                    direction: 1 | -1,
                  ) => moveEditorRow(from, direction),
                }
              : {})}
            onAssetBackdropPointerDown={(event) =>
              openAssetWidgetAt(event.clientX, event.clientY)
            }
            onAssetFileImport={(file) => {
              void assetFieldImports.start(ed, file);
            }}
            onClose={() => {
              setEditor(undefined);
              if (editorRestoresCanvasFocus(ed))
                queueMicrotask(() => canvasEl.focus());
            }}
          />
        )}
      </Show>

      <For
        each={conversionNotices().filter((notice) =>
          shownOnThisGraph({ ...notice, button: "", menu: true }),
        )}
      >
        {(notice) => {
          const timer = setTimeout(
            () => props.app.dismissConversionNotices([notice]),
            2_000,
          );
          onCleanup(() => clearTimeout(timer));
          const rect = () => {
            sceneVersion();
            const source = buttonNodeOf({ ...notice, button: "", menu: true });
            const node =
              source === undefined ? undefined : paintedNodeFor(source.id);
            const row = node?.layout.rows.find(
              (row) => row.kind === "widget" && row.valueKey === notice.field,
            );
            return node === undefined || row === undefined
              ? undefined
              : mediaScreenRect(
                  {
                    x: node.x,
                    y: node.y,
                    width: node.layout.width,
                    height: node.layout.height,
                  },
                  {
                    x: 0,
                    y: row.y,
                    width: node.layout.width,
                    height: row.height,
                  },
                  editorViewport(),
                  canvasClientRect(),
                );
          };
          const label = () =>
            notice.refused
              ? message("canvas.conversion.refused", {
                  fields: new Intl.ListFormat(locale().tag, {
                    style: "long",
                    type: "conjunction",
                  }).format(notice.labels),
                })
              : message("canvas.conversion.unavailable");
          return (
            <Show when={rect()}>
              {(at) => (
                <ProductTooltip
                  label={label()}
                  tip={{
                    x: at().x,
                    y: at().y,
                    detailed: false,
                    lines: [label()],
                    paintedRect: () =>
                      new DOMRect(at().x, at().y, at().width, at().height),
                  }}
                />
              )}
            </Show>
          );
        }}
      </For>
      <For
        each={[...buttonPresses.states().values()].filter(
          (state) => state.box !== undefined && shownOnThisGraph(state.place),
        )}
      >
        {(state) => (
          <Show when={buttonScreenRect(state.place, true)}>
            {(rect) => (
              <ButtonBoxView
                box={state.box!}
                under={rect()}
                {...(state.place.menu
                  ? {}
                  : {
                      gap:
                        defaultTokens.rowGeometry.fieldInsetY *
                        editorViewport().scale,
                      onHeight: (height: number) =>
                        measureButtonBox(state.box!, height),
                    })}
              />
            )}
          </Show>
        )}
      </For>
      {/* A menu button has no row to draw its work on, so it shows under its node with Cancel. */}
      <For
        each={[...buttonPresses.states().values()].filter(
          (state) =>
            state.place.menu &&
            state.box === undefined &&
            shownOnThisGraph(state.place),
        )}
      >
        {(state) => (
          <Show when={buttonScreenRect(state.place)}>
            {(rect) => (
              <ButtonBoxView
                box={{
                  tone: "info",
                  message: `${state.busy ?? state.place.label ?? state.place.button}...`,
                }}
                under={rect()}
                testId="button-menu-working"
                onCancel={() => buttonPresses.cancel(state.place)}
              />
            )}
          </Show>
        )}
      </For>
      <Show when={buttonHover()} keyed>
        {(hover) => (
          <Show
            when={
              shownOnThisGraph(hover.place)
                ? buttonScreenRect(hover.place)
                : undefined
            }
          >
            {(rect) => (
              <ButtonBoxView
                box={hover.box}
                under={rect()}
                testId="button-reason"
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={askForm()} keyed>
        {(form) => (
          <Show when={(sceneVersion(), buttonFieldBox(form.place))}>
            {(box) => (
              <ButtonAskForm
                request={form.request}
                box={box()}
                menu={form.place.menu === true}
                viewport={editorViewport}
                boundary={canvasEl.parentElement!}
                widgetKind={(type) =>
                  props.app.widgetRegistryForTab(form.place.tab).kind(type)
                }
                editRow={(row, at, value, set) => {
                  const world = clientRectToWorld(at.row);
                  const formWorld = clientRectToWorld(at.form);
                  if (world === undefined || formWorld === undefined) return;
                  const spec = row.widget;
                  // The rows a node edits in place open in place here too; the form stands for the node.
                  const view =
                    spec === undefined
                      ? undefined
                      : props.app
                          .widgetRegistryForTab(form.place.tab)
                          .kind(spec.widgetType)
                          ?.defaultView(spec);
                  const inRow =
                    view !== undefined &&
                    editsRowsInPlace() &&
                    [
                      "core.number",
                      "core.slider",
                      "core.line",
                      "core.color",
                      "core.integerColor",
                      "core.select",
                    ].includes(view);
                  // A form drawn at normal size while zoomed out spans more of the world than it covers on screen.
                  const zoom = Math.max(1, editorViewport().scale);
                  askRowTarget = {
                    kind: "local",
                    commit: set,
                    cancel: () => {},
                  };
                  setEditor({
                    tab: form.place.tab,
                    graphId: form.place.graphId,
                    label: row.displayName ?? row.id,
                    target: askRowTarget,
                    spec,
                    multiline: false,
                    rect: inRow
                      ? {
                          x: world.x,
                          y: world.y,
                          width: at.row.width / zoom,
                          height: at.row.height / zoom,
                        }
                      : world,
                    ...(inRow
                      ? {
                          inRow: {
                            look: box().look,
                            nodeTop: formWorld.y,
                            nodeBottom: formWorld.y + formWorld.height,
                            nodeLeft: formWorld.x,
                            nodeRight: formWorld.x + formWorld.width,
                            storedAtOpen: value ?? null,
                            ...(row.tooltip === undefined
                              ? {}
                              : { help: row.tooltip }),
                          },
                        }
                      : {}),
                    initial: value,
                  });
                }}
                onAnswer={form.answer}
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={linkConfirm()} keyed>
        {(confirm) => (
          <Show when={buttonScreenRect(confirm.place)}>
            {(rect) => (
              <ButtonLinkConfirm
                url={confirm.url}
                under={rect()}
                onAnswer={confirm.answer}
              />
            )}
          </Show>
        )}
      </Show>
    </>
  );
}
