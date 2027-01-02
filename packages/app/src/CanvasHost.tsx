import { formatMediaDimensions } from './media-dimensions.js'
import { batch, createEffect, createMemo, createSignal as createSolidSignal, mapArray, on, onCleanup, onMount, Show, For, Switch, Match, untrack } from "solid-js"
import { productGeometry } from '@dinkster/ui'
import { buildGraphConnectivity, currentViewMenuItem, type MenuContext, type NodeViewState } from "@dinkster/core"
import { planPresetInsertion, repeatPinChoices } from "@dinkster/core"
import { ModelProfileSuggestions } from "./ModelProfileSuggestions.js"
import { applyNodePreset, compactPresetEditor, presetMenu } from "./node-presets.js"
import { editorUnfoldedByDefault, memberSpans, previewFoldedOf, type WireStyle } from "@dinkster/canvas"
import { assetRenditionUrl, classifyLibraryChange, fetchMediaBlob, type BlueprintFailure, type ExecutionLogEntry, type ExecutionState, type LookupClient, type PresenceChannel, type PresenceLinkDrag } from "@dinkster/client"
import { sceneNodeTarget, sceneValueTarget, slotSpecialization, buildScene, groupItemGeometry, GROUP_HEADER_HEIGHT, boundarySceneId, CanvasRenderer, canvasColorsForTheme, canvasTypePaintForTheme, canvasPaintTokens, createRegistryPainter, widgetValueText, defaultTokens, presentedType, sceneEndId, netNameRect, hitTest, hoveredNodeAt, InteractionController, commandForScene, linkDropDestination, placementDestination, frameInsertionGrowthCommands, frameShellInsertionCommand, boundaryFieldNode, nodesInGroup, partialExecutionButtons, splitPreviewRect, previewCaptionParts, toolboxButton, toolboxSeparator, updateSceneNodePositions, retainFrameSceneInput, memberAt, memberRemovalAt, rowSideEdges, IN_NODE_EDITORS, type Hit, type GhostLink, type PlacementGhost, type LinkDoubleClickContext, type LinkDropContext, type WireDropPin, type CompanionMap, type EditorSummaryMap, type PresenceActor, type StoredValueRow, type LayoutRow, type ReplacementSocket, type Scene, type SceneLinkEnd, type SceneNode, type ToolboxRow, type WheelNavigationMode, type WidgetMeasure, type NodePreview, type NodeValueContent, type OccurrenceMutationPlanner, type ButtonPaint, type ButtonPaintMap, type NodeBadge, BUTTON_CANCEL_ZONE, outputRowKey, problemBoxPlacement } from "@dinkster/canvas"
import { resultBadge } from "./data-lens.js"
import { createNodePrices } from "./node-prices.js"
import { executionAtIterations } from "./region-iteration.js"
import { buttonKey, type ButtonPlace, type ButtonState } from "./button-presses.js"
import { canvasMeasures } from "./canvas-measures.js"
import { inspectMediaMetadata } from "./media-metadata.js"
import { editedVideoSource, fileVideoInspection, fileVideoSource } from "./video-preview.js"
import { placeFloatingSurface } from "@dinkster/core/floating-surface"
import { isCurveValue, isProjectDefaultTarget, isSaveTarget, saveTargetDraft, type CurveValue } from "@dinkster/widgets"
import { copyText, CanvasEditorNote, CanvasEditorSpace, CanvasFileCopy, createProductMenuPresence, retainedPageValue, retainPageValue, ProductConfirmationDialog, ProductImage, ProductLoading, ProductPointerChoice, ProductRefusal, ProductSecretDialog, ProductTooltip, type CanvasCropBox } from "@dinkster/ui"
import { secretNamesRead } from "./secret-names.js"
import { failureMessage } from "./request-failure.js"
import { activeLocale, coreCommandRegistry, createTransactionBuilder, executeCommand, defaultValuesOf, initialValuesOf, formatByteProgress, typeProblemWords, cardinalityOf, normalizedComboOptions, initialGroupMembership, remapGroupMembership, buildRerouteIndex, portRefKey, initialDynamicStateOf, ruleProblemRefs, documentResolver, documentNodeResolver, elaborateInterface, primitiveForField, primitiveOf, valueKeyOf, elabOutputsOf, effectiveWidgetDefault, elabInputsOf, lookupAnswerFits, lookupSitesOf, formatReadOnlyWidgetValue, flattenShellRefusalDiagnostic, asPortId, asNodeId, subgraphDefIdOf, graphAtInstancePath, diag, occurrenceDynamicView, occurrencesForView, autoConnectTarget, canonicalJson, semanticDesignTokens, occurrenceKey, jsonSameValue, canonicalTypeIdOf, nodeSearchFields, searchVisibilityOf, isComboWidgetInput, sameEndpoint, serializeSelection, serializeSurfaceSelections, exposedParameters, exposedKey, exposedPreviews, exposedPreviewKey, type AssetRef, type CommandInvocation, type CommandOutcome, type ControllerMode, type AutomaticState, type Diagnostic, type ExternalIncomingStub, type Json, type JsonObject, type MenuActionItem, type MenuTarget, type ResolvedMenuGroup, type NodeSchema, type NodeData, type CompanionSourceMap, type ViewBookmark, type WorkflowDocument, type TypeExpr, widgetLooksOf, widgetRepresentationChoices } from "@dinkster/core"
import { rootInsertionScope } from "./problem-fixes.js"
import { ArrowDownToLine, CopyPlus, Film, Image as ImageIcon, Plus, Workflow } from "lucide-solid"
import Snowflake from "lucide-solid/icons/snowflake"
import TriangleAlert from "lucide-solid/icons/triangle-alert"
import { ControllerModeMenu } from "./ControllerModeMenu.js"
import { executionProgress, executionStatusLabel } from "./ExecutionActivityCard.js"
import { runClock } from "./execution-activity.js"
import { controllerAdvancementPlan, currentGraphId, diagnosticFocusPlan, EMPTY_CANVAS_SELECTION, isFrozenTab, isReadOnlyTab, sharedReadOnlyReason, pushGraph, restoreNavigation, toggledSelectionCollapsed, toggledSelectionMode, truncateGraphStack, viewInstancePath, BLUEPRINT_LABEL, LIBRARY_SCOPE, type AppState, type Backend, type CanvasBridge, type CanvasSelectionSnapshot, type Tab } from "./app-state.js"
import { LookupDemand, lookupAnswersOf, rowListLookupOf } from "./lookup-demand.js"
import { provideRowListLookups } from "./editors/InRowListEditor.js"
import type { RowLookups } from "./WidgetEditorController.js"
import { panelDockZone, setPanelOpen } from "./panel-location.js"
import { actorColor, actorLabel, PresenceProjector } from "./collab-presence.js"
import { lastRunListCountChoices, lastRunListCounts, liveExactnessFor } from "./companion-display.js"
import { drawnAnewInputs, RunStandingMemory, runStandingFor } from "./run-problem-standing.js"
import { createGlslMirrorRunner } from "./mirror-glsl-runner.js"
import { createMirrorImageEstimator } from "./mirror-image-previews.js"
import { assetRowThumbnails, createPreviewLoader, validateBrowserMediaRendition, type PreviewSource } from "./node-previews.js"
import { watchInputPreviewAvailability } from "./input-preview-availability.js"
import { anyKindPreviewOutput } from "./value-preview.js"
import { inRowValueKept, tabDocumentUnchanged, widgetEditorAnchorAlive, widgetEditorTarget } from "./widget-editor-anchor.js"
import { createAssetFieldImports } from "./asset-field-imports.js"
import { RowFocusOverlay, type RowFocusNote, type RowFocusState, type RowRepresentation } from "./editors/RowFocusOverlay.js"
import type { RowBox } from "./editors/row-placement.js"
import { runningOverlayUpdates } from "./execution-projection.js"
import type { ExecutedImagePreview, SceneOverlayModel } from "./scene-overlays.js"
import { applyNodeDecorations, deriveSceneOverlays, lastRunAutomaticDiagnostics, retainProvenExecution, withRecordedAutomaticValues } from "./scene-overlays.js"
import { WORKFLOW_PRIORITY_DISPLAYED_SCENE, WORKFLOW_PRIORITY_OTHER_SCENES, WORKFLOW_PRIORITY_READERS } from "./workflow-thread.js"
import { sameExecutionDocument, WorkflowViewWorker } from "./workflow-view-worker.js"
import { usedSchemasForDocument, usedSchemasForMap } from "./workflow-worker-snapshot.js"
import { workflowScenes as buildWorkflowScenes, type WorkflowScenesInput } from "./workflow-scenes.js"
import { receiveWorkflowScenes } from "./workflow-scene-transfer.js"
import { pendingCompanions, pendingPreviewChanges, displayCompanionSources } from "./display-companion-sources.js"
import { compilerProblemMessage, composeCanvasProblemDiagnostics, deriveProblemProjectionKept, type KeptProblemProjection, executionProblemDiagnostics, problemDisplay, type NodeProblemKind, type NodeProblemMap } from "./problem-display.js"
import { problemBoxLines, problemBoxRows, runtimeProblemBoxLines, type ProblemBoxLine } from "./problem-box.js"
import { NodeProblemBox } from "./NodeProblemBox.js"
import { wireDescription } from "./wire-description.js"
import { BlueprintBodyCache, blueprintFailureDiagnostic, blueprintSchema, fetchSavedBlueprintBody, insertBlueprintIntoTab, listSavedBlueprints, type SavedBlueprint } from "./blueprints.js"
import { blueprintSignature, placementKey, savedSource, workflowEntries, workflowPlacement } from "./blueprint-search.js"
import { blueprintReplacements } from "./blueprint-replacements.js"
import { pasteClipboardIntoTab } from "./clipboard-paste.js"
import { pastedImageName, readClipboardImage } from "./clipboard-image.js"
import { pendingClipboardText, writeClipboardText } from "./clipboard-text.js"
import { appDiagnostic, useAppMessage } from "./locale.js"
import { showInactiveKindNotices, showUnusedPinNotices } from "./unused-pin-notices.js"
import { useSignal } from "./solid-adapter.js"
import { captureUpload } from "./capture-upload.js"
import { catalogNodeKey, runSearchAction } from "./universal-search.js"
import { isNativeTextScopeTarget, matchesCommandKey } from "./settings.js"
import { bookmarkJumpMode, bookmarkJumpPlan, bookmarkMarkerWorldPoint, bookmarkSaveMode, bookmarkViewFromViewport, bookmarkViewportForView, createCameraAnimator, viewportCenteredOnNode, type BookmarkJumpPlan } from "./bookmark-camera.js"
import { Icon } from "./Icon.js"
import { cornerMenuMaxHeight, setupMinimap, type MinimapMarker } from "./minimap.js"
import { CanvasCornerControls, CanvasGraphPath, MINIMAP_SWITCHES, type CanvasCornerMenu } from "./CanvasChrome.js"
import { NodePalette, type PaletteAnchor, type PaletteEntry } from "./NodePalette.js"
import { replacementSearchRequirements, replacementSelectionInvocation, replacementSlotMappings } from "./replacement-selection.js"
import { fileRowLiteralType, occurrenceWalker, type OccurrencePlace } from "@dinkster/core"
import { NodeCatalogRecovery } from "./NodeCatalogRecovery.js"
import { ProductCascadingMenu } from "@dinkster/ui"
import { ancestorPromotionMenuGroup, canvasMenuContext, carriedPairMenuGroup, curveHistogramMenuGroup, memberRemovalInvocation, menuFlat, menuTargetOf, previewCapabilityOf, regionControlMenuGroup, resolveNodeMenuGroups, selectionGroupInvocation, selectionLifecycleMenuGroups, selectionOnSurface, selectionSurfaces, widgetMenuTarget, widgetRepresentationAddress, widgetRepresentationMenuGroup, type MenuAnchor } from "./menu-target.js"
import { BadgePopover, badgePosition, type BadgeAnchor } from "./BadgePopover.js"
import { nodeHeaderTooltipImmediate, storedFieldValue, wiredField, type TooltipController } from "./tooltips.js"
import { deprecationBadgeInfo, replacementGuidance, subgraphBadgeInfo } from "./badge-info.js"
import { configuredWorkers, SubgraphMachineMenu, type MachineAnchor } from "./RunMachineMenu.js"
import { machineOccurrence } from "./run-machines.js"
import { WidgetEditor, withMaterializeFrames, type WidgetEditorState } from "./WidgetEditor.js"
import { widgetInputValueCommand } from "./widget-editor-command.js"
import { assetQuickListAllowed } from "./editors/AssetQuickList.js"
import { GLSL_EDITOR_KIND, type EditorHostContext } from "./editors.js"
import { commitExtract, hasExtractSelection, isFlattenSelection, openFrameExtraction, repeatExtractInvocation } from "./subgraph-lifecycle.js"
import { createCanvasFileDrop, type DropWorkflowChoice } from "./canvas-file-drop.js"
import { createCanvasNodeButtons } from "./canvas-node-buttons.js"
import { createCanvasPopups } from "./canvas-popups.js"
import { createCanvasNamePrompts } from "./canvas-name-prompts.js"
import { createCanvasOutputViewers } from "./canvas-output-viewers.js"
import { mediaKindForAccept } from "./asset-browser/helpers.js"
import { firstAssetFile } from "./asset-browser/mountAssetSource.js"
import { firstModelFile } from "./asset-browser/model-inventory.js"
import { assetSort } from "./asset-browser/control-bar.js"
import { activeProjectId } from "./projects.js"
import { palettePreviewLayout, placementSchemaKey } from "./palette-node-preview.js"
import { ProductButton } from "./ProductControls.js"
import { CanvasSemanticNavigator, buildCanvasSemanticItems, type CanvasSemanticItem, type CanvasSemanticSource, type CanvasSemanticTarget } from "./CanvasSemanticNavigator.js"
import { AudioRecordSpace, CAMERA_ANGLE_PARTS, CameraAngleSpace, createAudioRecorders, createMountedOverlayKeys, CurveSpace, editorSpaceItems, latestCurveHistogram, NodeEditorSpaceOverlay, SaveTargetSpace, WebcamSpace, wiredEditorSummaries, type EditorSpaceItem, type EditorWires } from "./InNodeEditorSpaces.js"
import { Load3dSpace } from "./InNodeLoad3dSpace.js"
import { ImageCompareSpace } from "./InNodeImageCompareSpace.js"
import { TemporaryWireViewer, type TemporaryWireTarget } from "./TemporaryWireViewer.js"
import { videoFramesEdit } from "./video-frames.js"
import { createFramesPicture, VideoFramesSpace } from "./InNodeVideoFrames.js"
import { createImageCompareFrames, type CompareFrame } from "./image-compare-frames.js"
import { inputImage, previewFileFacts } from "./input-image.js"
import { assetView, captureValue, createModelIdentity, useAsset } from "./asset-view.js"
import { CropSpace, TrimSpace, type MediaPictureSource } from "./InNodeMediaSpaces.js"
import { AudioTrimSpace, createTrimAudioSource } from "./AudioTrimSpace.js"
import { ShapeSpace } from "./InNodeShapeSpace.js"
import { RegionsSpace } from "./InNodeRegionsSpace.js"
import { mediaBeforeRun, applyMediaEdits, deferFoldedMediaOutput, editedMediaUrl, localVideoWindow, pictureFactsMode, videoSampleKey, pointsBeforeRun, type PointsBeforeRun } from "./media-before-run.js"
import { openEditorPicture, producerValue, readEditorCurve, readEditorRegions } from "./in-node-editor-source.js"
import { openLoad3dSource } from "./load3d-source.js"
import { boundedVisibleOverlayKeys, mediaScreenRect, retainActiveOverlayKeys, type EditorWorldRect } from "./widget-editor-position.js"
import { bindFocusedCanvasTestBridge } from "./test-bridge.js"
import { isPointerTraceEnabled } from "./scoped-browser-storage.js"
import { boundaryItems, isDisconnectedBoundaryItem } from "@dinkster/core"
import { fetchSavePlaces, savePlacesRead, placeLabel } from "./storage-places.js"
import { watchMountChanges } from "./data-invalidation.js"
import Undo2 from "lucide-solid/icons/undo-2"
import { companionGraphToken, automaticValuesOf, outputPreviewDocumentToken, widgetEditorSizing, usedWiredColor, companionsAsUsed, selectedInputPreviewA11yTargets, CanvasPreviewA11y, lazyInactiveSceneNodes, clipboardScopes, clipboardEndpointKey, clipboardSceneEndpointTypes, armedPlacementStatus, seededPointerWorld, titleCenteredPlacement, armedPlacementGhost, palettePickCommitsImmediately, storedValueProblems, unavailableFieldProblems, installCanvasGestureGuards, linkSpliceInvocations, rerouteDropInvocations, placedSceneItemId, frameOwnerGuard, linkDropInvocations, recordFieldInsertions, linkDropPaletteGhost, toolboxMenuRequest, nodeTitleInvocation, extractSubgraphInvocationThroughBridge, flattenSubgraphThroughBridge, geometryOfLifecycleScene, occurrenceDeleteDecision, lifecycleOtherSelectionCount, selectionDeleteInvocation, type WidgetLayoutRow, type CanvasPreviewA11yTarget, type PlacementGeometry } from "./canvas-host-helpers.js"
import { arrangement, type ArrangeAction } from "./arrange.js"
import { arrangeMenu, arrangementCommand, TidySpacing, type TidyPreview } from "./ArrangeSelection.js"
import { NodeMediaWorld, NodeOverlayRoot, NodeMediaOverlay, NodeValueOverlay, LIVE_MODEL_VIEWS, FROZEN_LINE_CLEARANCE, NodeModel3dOverlay, EditorSpaceOverlay, PREVIEW_STRIP_HEIGHT, NodeOutputPager, visibleOutputPagerRect, dispatchOccurrenceIntention, occurrenceValuesDef, type PendingDropNode } from "./CanvasNodeOverlays.js"
export { inactiveSceneNodesFor, selectedInputPreviewA11yTargets, CanvasPreviewA11y, lazyInactiveSceneNodes, clipboardSceneEndpointTypes, armedPlacementStatus, seededPointerWorld, titleCenteredPlacement, armedPlacementGhost, palettePickCommitsImmediately, storedValueProblems, unavailableFieldProblems, unresolvedAssetImportDiagnostic, installCanvasGestureGuards, linkSpliceInvocations, rerouteDropInvocations, linkDropInvocations, recordFieldInsertions, linkDropPaletteGhost, toolboxMenuRequest, nodeTitleInvocation, extractSubgraphInvocationThroughBridge, flattenSubgraphThroughBridge, occurrenceDeleteDecision, lifecycleOtherSelectionCount, selectionDeleteInvocation, type PlacementGeometry } from "./canvas-host-helpers.js"
export { NodeMediaOverlay, NodeValueOverlay, NodeModel3dOverlay, NodeOutputPager, visibleOutputPagerRect, coreOccurrencePlanner, occurrenceCompactionTarget, dispatchOccurrenceIntention } from "./CanvasNodeOverlays.js"

import { containRect, imageDimensions } from '@dinkster/canvas'
import { createPreviewMenu, type PictureMenu, type ShowAsset } from './PreviewMenu.js'

let clipboardFallback: string | undefined;
let clipboardScopeSeq = 0;

export function CanvasHost(props: {
  app: AppState;
  showAsset?: ShowAsset;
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
  const [machineMenu, setMachineMenu] = createSolidSignal<MachineAnchor>();
  const machineChanges = useSignal(props.app.machines.changed);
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
  /** Moves each first-file reading onto its tab's replacement; see the scene build. */
  const firstFileFollowers = new Set<(tab: Tab) => void>();
  const [readingFirstFiles, setReadingFirstFiles] = createSolidSignal<
    readonly {
      readonly tab: Tab;
      readonly graphId: string;
      readonly nodeId: string;
      readonly keys: readonly string[];
      readonly previewKind?: NodePreview["kind"];
    }[]
  >([]);
  const [dropWorkflowChoice, setDropWorkflowChoice] =
    createSolidSignal<DropWorkflowChoice>();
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
  const [paletteTokens, setPaletteTokens] = createSolidSignal(defaultTokens);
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
  const adjustmentNotices = useSignal(props.app.adjustments.adjustmentNotices);
  const conversionNotices = useSignal(props.app.conversionNotices);
  const [detailMinScale, setDetailMinScale] = createSolidSignal(
    defaultTokens.detailMinScale,
  );
  const extensionRevision = useSignal(props.app.extensionRevision);
  const selectionScopesChanged = useSignal(props.app.compilePreviews.selectionScopesChanged);
  const comparisonCompilesChanged = useSignal(
    props.app.compilePreviews.comparisonCompilesChanged,
  );
  const collabTabs = useSignal(props.app.collabTabs);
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

  // Promoting a different tab to a shared session leaves this canvas unchanged.
  const activeTab = createMemo(() =>
    tabs().find((t) => t.id === activeTabId()),
  );
  // A Tab object is replaced whenever one of its fields changes (the startup
  // session swap, view-only, waiting to rejoin); `captured` still names `tab`
  // when `tab` is the live continuation of its store.
  const continuesAs = (captured: Tab, tab: Tab | undefined): tab is Tab =>
    tab !== undefined &&
    (captured === tab || props.app.liveTabContinuing(captured.store) === tab);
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

  /** A refused edit on a tab that cannot change, told quietly where it happened. */
  const readOnlyRefusal = (diagnostic: Diagnostic): boolean =>
    diagnostic.code === "canvas.wiredControl" ||
    diagnostic.code === "Frozen" ||
    diagnostic.code === "session.viewOnly" ||
    diagnostic.code === "collab.rejoinWaiting";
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
      !readOnlyRefusal(diagnostic) &&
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
          diagnostic?.code === "region.listNeedsEachItem" ||
          diagnostic?.code.startsWith("doc.region.") ||
          diagnostic?.code.startsWith("region.")) &&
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
      return message('diagnostic.wireTypeRefused', {
        expected: typeProblemWords(to, 'value', names),
        actual: typeProblemWords(from, 'value', names),
      });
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
    if (readOnlyRefusal(diagnostic)) {
      showGestureRefusal(diagnostics);
      return;
    }
    const text =
      diagnostic.code === "wire.typeRefused" && types !== undefined
        ? wireTypeRefusalText(types.from, types.to, pin)
        : diagnostic.code === "boundary.tapUnsupported" || diagnostic.code.startsWith("doc.region.") || diagnostic.code.startsWith("region.")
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
          const shared = sharedReadOnlyReason(activeTab());
          showGestureRefusal([
            shared !== undefined
              ? diag("info", "command", shared, message(shared))
              : diag("info", "command", "Frozen", message("frozen.editHint")),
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
      !isFrozenTab(tab) &&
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
  onMount(() => popups.listen("mount"));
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
        readonly label?: { inputId: string; text: string };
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
  let previewPresentationForPaint: CanvasRenderer["previewPresentationForPaint"] =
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
  const trimThumbnails = new Map<string, readonly string[]>();
  onCleanup(() => trimThumbnails.clear());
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
  const detailedEditors = createMemo(() => settledEditorViewport().scale >= detailMinScale());
  // A reversal across the stage can reuse a decoder. Release distant views immediately.
  const panMargin = () => Math.max(canvasClientRect().width, canvasClientRect().height);
  const lastPan = createMemo(() => {
    settledEditorViewport();
    return performance.now();
  });
  const mountedEditorKeys = createMountedOverlayKeys(visibleEditorSpaceKeys, (key) => {
    const item = editorSpaceByKey().get(key);
    if (!detailedEditors() || !item) return false;
    if (item.row.viewId === "core.imageCompare") return true;
    return (item.row.viewId === "core.trim" || item.row.viewId === "core.crop") &&
      mediaScreenRect(item.node, item.space, settledEditorViewport(), canvasClientRect(), item.paintScale, panMargin()) !== undefined;
  }, 3, lastPan);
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
  const wheelNavigationMode = () =>
    (settingsTick(), props.app.settings.get<WheelNavigationMode>("canvas.scrollBehavior"));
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
    const paint =
      node === undefined
        ? { opacity: 0, scale: 1 }
        : previewPresentationForPaint(node, item.output?.refusal === undefined);
    return {
      ...item,
      opacity: paint.opacity,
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
  const pictureMenus = new Map<string, PictureMenu>();
  const singlePicture = createPreviewMenu(props.showAsset);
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
      readonly picture: NodePreview | undefined;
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
  const playbackScopeFor = (id: string) => JSON.stringify([
    "node", activeTabId(), activeTab() && currentGraphId(activeTab()!), id,
  ]);
  const {
    outputViewerKey,
    setOutputViewerKey,
    setMediaViewerId,
    setMediaViewerIndex,
    openMediaTab,
    openOutputTab,
    viewers: outputViewers,
  } = createCanvasOutputViewers({
    props,
    activeTab,
    executions,
    overlayPins,
    backendsTick,
    outputImagePreviewFor,
    mediaPreviewById,
    playbackScopeFor,
  });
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
          item.opacity > 0 &&
          mediaScreenRect(item.node, item.preview, viewport, canvas) !==
          undefined,
        (item) => active.has(`media:${item.id}`) || selected.has(item.id),
      );
    },
    [],
    { equals: sameStringKeys },
  );
  const mountedMediaIds = createMountedOverlayKeys(visibleMediaPreviewIds, (id) => {
    const item = mediaPreviewById().get(id);
    return detailedEditors() && item?.media.kind === "video" && !item.loading && item.opacity > 0 &&
      mediaScreenRect(item.node, item.preview, settledEditorViewport(), canvasClientRect(), item.paintScale, panMargin()) !== undefined;
  }, 2, lastPan);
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
          item.opacity > 0 &&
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
            item.opacity > 0 &&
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
    state.filePicker !== true || state.inRow !== undefined;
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
  let buttonScene = (): Scene | undefined => undefined;
  const {
    askForm,
    linkConfirm,
    setButtonHover,
    buttonScreenRect,
    buttonBodyRegions,
    buttonPresses,
    buttonPlaceOf,
    buttonAvailabilityOf,
    buttonNodeOf,
    shownOnThisGraph,
    buttonNoticeHeights,
    overlays,
  } = createCanvasNodeButtons({
    props,
    sceneVersion,
    editorViewport,
    canvasClientRect,
    activeTab,
    editor,
    setEditor,
    canvasEl: () => canvasEl,
    clientRectToWorld: (rect) => clientRectToWorld(rect),
    buttonWorldRect: (place, notice) => buttonWorldRect(place, notice),
    buttonFieldBox: (place) => buttonFieldBox(place),
    buttonScene: () => buttonScene(),
    editsRowsInPlace: () => editsRowsInPlace(),
  });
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
    _note?: RowFocusNote,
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
      continuesAs(controller.tab, activeTab()) &&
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
    props.host?.minimapVisible?.() ?? props.app.settings.get<boolean>("canvas.minimap.visible")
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
    const next = !minimapVisible();
    if (props.host?.setMinimapVisible) props.host.setMinimapVisible(next);
    else props.app.settings.set("canvas.minimap.visible", next);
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
          failed(failureMessage(error)),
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

  const readOnly = (): boolean => isReadOnlyTab(activeTab());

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

  createEffect(() => popups.listen("own"));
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
      const live = props.app.compilePreviews.previewComparisonCompile(tab);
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
    const live = props.app.compilePreviews.previewComparisonCompile(tab);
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

  let lifecycleSelectNodes:
    | ((
        ids: readonly string[],
        reroutes?: readonly string[],
        groups?: readonly string[],
      ) => void)
    | undefined;
  const {
    netPrompt,
    setNetPrompt,
    groupPrompt,
    setGroupPrompt,
    nodePrompt,
    setNodePrompt,
    boundaryPrompt,
    setBoundaryPrompt,
    prompts: namePrompts,
  } = createCanvasNamePrompts({
    props,
    activeTab,
    stack,
    editorViewport,
    message,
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
  // The loader picks and caches sources. A decode refreshes the whole preview
  // map: a node that never ran can display a producer's recorded output.
  const [previewTick, setPreviewTick] = createSolidSignal(0);
  const refreshPreviews = () => setPreviewTick((v) => v + 1);
  const deferredPeeks = new Set<string>();
  const peekVisible = (id: string) => {
    const node = paintedNodeFor(id);
    if (!node) return false;
    const { x, y, scale } = settledEditorViewport();
    const { width, height } = canvasClientRect();
    return (
      node.x * scale + x < width &&
      node.y * scale + y < height &&
      (node.x + node.layout.width) * scale + x > 0 &&
      (node.y + node.layout.height) * scale + y > 0
    );
  };
  // Only a cold node entering the canvas needs a new overlay pass. Resolve
  // from the current execution rather than retaining a job across viewport changes.
  createEffect(() => {
    settledEditorViewport();
    canvasClientRect();
    sceneVersion();
    for (const id of deferredPeeks) {
      if (peekVisible(id)) {
        canvasRenderer?.scheduleBeforePaint(refreshPreviews);
        break;
      }
    }
  });
  const previewLoader = createPreviewLoader({
    inputImage: (digest) => inputImage(props.app, activeTab(), digest),
    inputVideoTransport: digest => {
      const connection = previewConnection();
      return connection && assetView(connection, digest)?.transport;
    },
    executionConnection: (ref) => props.app.executionConnection(ref),
    assetUrlForExecution: (ref, digest) =>
      props.app.assetUrlForExecution(ref, digest),
    readFile3dAsset: (ref, asset, signal) =>
      props.app.readFile3dAssetForExecution(ref, asset, signal),
    assetUrlForInput: (digest) => {
      const tab = activeTab();
      if (tab === undefined) return undefined;
      const backend = props.app.backendForTab(tab);
      return backend.protocol === "dinkster"
        ? assetView(backend.connection, digest)?.url
        : undefined;
    },
    inputVideoAvailable: async (digest, signal) => {
      const tab = activeTab();
      if (tab === undefined) return false;
      const backend = props.app.backendForTab(tab);
      return (
        backend.protocol === "dinkster" &&
        (
          await backend.connection.checkAssetAvailability([digest], signal ? { signal } : {})
        )[0]?.status === "available"
      );
    },
    fileFacts: (digest, ref, mode) => previewFileFacts(props.app, activeTab(), digest, ref, mode),
    deferPeek: (id) => {
      if (peekVisible(id)) return false;
      deferredPeeks.add(id);
      return true;
    },
    // Coalesce bursts, but publish a lone playback frame as soon as it decodes.
    onDecoded: (morePending = true) => {
      if (morePending) canvasRenderer?.scheduleBeforePaint(refreshPreviews);
      else refreshPreviews();
    },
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
    if (connection !== undefined) {
      onCleanup(watchInputPreviewAvailability(previewLoader, connection));
      onCleanup(connection.assetAuthority.revision.subscribe(() => refreshPreviews()));
    }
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
  // Reopened copies stay visible until their exact source can be verified.
  const blueprintBodies = new BlueprintBodyCache();
  const signatures = new WeakMap<object, string | null>();
  const [signatureRevision, refreshSignatures] = createSolidSignal(0);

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
        widgetLooksOf(props.app.widgetRegistryForTab(owner.tab)),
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
  const wireViewersEnabled = () => (settingsTick(), props.app.settings.get<boolean>('features.wireViewers.enabled'));
  const [wireComparisonA, setWireComparisonA] = createSolidSignal<TemporaryWireTarget>();
  const [wireViewer, setWireViewer] = createSolidSignal<{ a: TemporaryWireTarget; b?: TemporaryWireTarget }>();
  const wireTarget = (menu: NonNullable<ReturnType<typeof linkDoubleClickMenu>>): TemporaryWireTarget | undefined => {
    const tab = activeTab();
    const scene = canvasRenderer?.getScene();
    if (!scene) return;
    const link = scene.links.find(link => link.id === menu.context.linkId);
    if (!tab || !link || link.to.kind !== 'port') return;
    const node = scene.nodes.find(node => node.id === (link.to as { node: string }).node);
    if (!node) return;
    const revision = tab.store.revision;
    const execution = props.app.executionForTab(tab);
    const backend = props.app.backendForTab(tab).connection;
    const principal = backend.principalGeneration.get();
    return {
      tab,
      at: { ...sceneNodeTarget(scene, node, viewInstancePath(tab)), inputId: link.to.port },
      label: `${node.layout.title} / ${link.to.port}`,
      point: () => {
        const viewport = editorViewport();
        const rect = canvasEl.getBoundingClientRect();
        return { x: rect.left + (link.x1 + link.x2) / 2 * viewport.scale + viewport.x,
          y: rect.top + (link.y1 + link.y2) / 2 * viewport.scale + viewport.y, right: rect.right, bottom: rect.bottom };
      },
      valid: () => menu.valid() && tab.store.revision === revision &&
        props.app.executionForTab(tab)?.key === execution?.key &&
        props.app.executionForTab(tab)?.status === execution?.status && props.app.backendForTab(tab).connection === backend &&
        backend.principalGeneration.get() === principal,
    };
  };
  createEffect(() => {
    docTick(); executions(); backendsTick(); activeTab();
    const viewer = wireViewer();
    if (viewer && (!viewer.a.valid() || viewer.b && !viewer.b.valid())) setWireViewer(undefined);
    if (wireComparisonA() && !wireComparisonA()!.valid()) setWireComparisonA(undefined);
  });
  const dismissWireViewer = () => {
    setWireViewer(undefined);
    setWireComparisonA(undefined);
  };
  createEffect(() => {
    if (!wireViewersEnabled()) {
      dismissWireViewer();
      return;
    }
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest('.temporary-wire-viewer, .temporary-wire-marker, .link-double-click-menu')) return;
      setWireViewer(undefined);
      // The canvas remains available for panning and choosing B while A is marked.
      if (!event.target.closest('.graph-canvas')) setWireComparisonA(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) dismissWireViewer();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    onCleanup(() => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', escape, true);
    });
  });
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
  const watchPlacementGraph = (
    tab: Tab,
    graphId: string,
  ): Pick<ArmedPlacement, "graphRetired" | "unsubscribe"> => {
    const [graphRetired, setGraphRetired] = createSolidSignal(
      tab.store.doc.graphs[graphId] === undefined,
    );
    const unsubscribe = tab.store.document.subscribe((document) => {
      if (document.graphs[graphId] === undefined) setGraphRetired(true);
    });
    return { graphRetired, unsubscribe };
  };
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
    readonly target: MenuTarget;
    readonly selection: MenuContext["selection"];
    readonly sourcePath?: readonly string[];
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
  const [tidy, setTidy] = createSolidSignal<TidyPreview>();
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
  const presetPreview = async (entry: PaletteEntry): Promise<NodeData | undefined> => {
    const tab = activeTab();
    const reg = tab && props.app.registryForTab(tab);
    if (!tab || !reg || !entry.preset) return undefined;
    const rule = await props.app.presetRuleForTab(tab, entry.preset.target, entry.preset.from);
    if (!rule || !continuesAs(tab, activeTab()) || props.app.registryForTab(tab) !== reg) return undefined;
    const id = asNodeId("__palette_preview__");
    const result = planPresetInsertion(tab.store.doc, currentGraphId(tab), id, rule, reg.resolve);
    return result.plan === undefined ? undefined : {
      id, type: result.plan.to, values: result.plan.values,
      ...(result.plan.dynamic === undefined ? {} : { dynamic: result.plan.dynamic }),
      ...(compactPresetEditor(entry.schema, rule.from) ? {} : { title: entry.name }),
    };
  };
  const paletteEntries = (): PaletteEntry[] => {
    props.app.extensionRevision.get();
    const entries: PaletteEntry[] = [
      {
        type: "__dinkster.reroute",
        name: message("canvas.hover.reroute"),
        category: message("palette.category.utility"),
        kind: "utility",
        acceptsAnyType: true,
        givesAnyType: true,
        fields: [
          { text: message("canvas.hover.reroute"), weight: 3 },
          { text: "utility junction dot", weight: 1 },
        ],
      },
    ];
    for (const kind of props.app.virtualNodeKinds.values()) {
      entries.push({
        type: kind.id,
        name: kind.title,
        category: message("palette.category.notes"),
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
      const replacements = blueprintReplacements(reg);
      for (const s of reg.schemas.values()) {
        for (const preset of s.presets ?? []) {
          if (preset.searchable === false || replacements.has(s.type)) continue;
          entries.push({
            type: `preset:${s.type}/${preset.from}`,
            name: preset.name,
            category: preset.category ?? s.category,
            ...(s.pack === undefined ? {} : { pack: reg.packs?.get(s.pack)?.displayName ?? s.pack }),
            kind: "node",
            schema: s,
            preset: { target: s.type, from: preset.from },
            fields: [
              { text: preset.name, weight: 3 },
              { text: preset.from, weight: 2 },
              ...(preset.searchTerms ?? []).map((text) => ({ text, weight: 2 })),
              { text: preset.category ?? s.category, weight: 1 },
            ],
          });
        }
        // Deprecated (structured, legacy, or explicit demotion) and hidden
        // schemas stay OUT of ordinary search; both remain valid on canvas.
        if (searchVisibilityOf(s) !== "normal" || replacements.has(s.type)) continue;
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
      signatureRevision();
      entries.push(...workflowEntries(tab.store.doc, reg, savedBlueprints(), activeProjectId(), here, destination,
        (packId, descriptor) => {
          if (!signatures.has(descriptor)) {
            signatures.set(descriptor, null);
            void blueprintBodies.load(props.app.backendForTab(tab).connection, packId, descriptor.id, descriptor.digest).then(body => {
              if (!body) return;
              signatures.set(descriptor, blueprintSignature(body, body.root));
              refreshSignatures(n => n + 1);
            });
          }
          return signatures.get(descriptor) ?? undefined;
        }));
    }
    // Unreferenced packs need only the inline search descriptors.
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
          ? blueprintSchema(body, reg.resolve)
          : undefined;
      entries.push({
        type: `blueprint:saved/${saved.record.id}`,
        name: saved.record.name,
        category: message("palette.category.thisProject"),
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

  const popups = createCanvasPopups({
    canvas: () => canvasEl,
    refusal: {
      reading: () => gestureRefusal() !== undefined,
      element: () => refusalElement,
      dismiss: dismissRefusal,
    },
    readerMenu: {
      open: () => readerMenu() !== undefined,
      close: closeReaderMenu,
    },
    problemBox: {
      open: () => problemBox() !== undefined,
      element: () => problemBoxElement,
      close: closeProblemBox,
      forgetPress: () => {
        problemBoxPointerClose = undefined;
      },
      rememberPress: () => {
        const open = problemBox()!;
        problemBoxPointerClose = {
          nodeId: open.nodeId,
          ...(open.runLevel === undefined ? {} : { runLevel: open.runLevel }),
          at: performance.now(),
        };
      },
    },
    palette: { open: () => palette() !== undefined, close: closePalette },
    editor: {
      current: editor,
      close: () => setEditor(undefined),
      clickAway: () => editorClickAway,
    },
    cornerMenu: {
      open: () => cornerMenu() !== undefined,
      close: closeCornerMenu,
      controls: () => cornerControlsEl,
    },
    controllerMenu: {
      open: () => controllerMenu() !== undefined,
      close: () => setControllerMenu(undefined),
    },
    contextMenu: {
      open: () => menu() !== undefined,
      close: () => setMenu(undefined),
    },
    selfClosing: {
      secretEditor: () => secretEditor() !== undefined,
      rowFocus: () => rowFocus() !== undefined,
      askForm: () => askForm() !== undefined,
      linkConfirm: () => linkConfirm() !== undefined,
      badgePopover: () => badgePopover() !== undefined,
      netPrompt: () => netPrompt() !== undefined,
      groupPrompt: () => groupPrompt() !== undefined,
      nodePrompt: () => nodePrompt() !== undefined,
      boundaryPrompt: () => boundaryPrompt() !== undefined,
      linkMenu: () => linkDoubleClickMenu() !== undefined,
      droppedWorkflowChoice: () => dropWorkflowChoice() !== undefined,
    },
  });
  createEffect(() => popups.listen("overlay"));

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
      setPaletteTokens(renderer.getTokens());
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
            return item?.media.kind === "model3d" || item?.media.mime === "image/gif" || item?.loading === true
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
          ...(draft.label && { [draft.label.inputId]: { text: draft.label.text } }),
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
        if (
          !continuesAs(pending.tab, tab) ||
          pending.graphId !== currentGraphId(tab)
        )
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
    // Counts a node's file_count() rules asked for, by place, accepted media
    // types, subfolders and bound; null while the engine has not answered.
    let placeCounts = new Map<string, number | null>();
    let placeCountAbort = new AbortController();
    const [placeCountGeneration, setPlaceCountGeneration] =
      createSolidSignal(0);
    const placeFileCount = (
      place: string,
      accept: readonly string[],
      recursive: boolean,
      atMost: number,
    ): number | undefined => {
      const key = JSON.stringify([place, accept, recursive, atMost]);
      if (placeCounts.has(key)) return placeCounts.get(key) ?? undefined;
      const backend = untrack(factsBackend);
      const match = /^mounts\/([^/]+)(?:\/(.*))?$/.exec(place);
      if (backend?.protocol !== "dinkster" || match === null) return undefined;
      placeCounts.set(key, null);
      const asked = placeCounts;
      void backend.connection
        .placeCount(match[1]!, {
          path: match[2] ?? "",
          accept,
          recursive,
          atMost,
          signal: placeCountAbort.signal,
        })
        .then((count) => {
          if (asked !== placeCounts || count === undefined) return;
          placeCounts.set(key, count);
          setPlaceCountGeneration((generation) => generation + 1);
        })
        .catch(() => {});
      return undefined;
    };
    createEffect(() => {
      const backend = factsBackend();
      const places = imagePlaces();
      const abort = new AbortController();
      setImagePlaceCounts({});
      const forgetPlaceCounts = (): void => {
        placeCountAbort.abort();
        placeCountAbort = new AbortController();
        placeCounts = new Map();
        setPlaceCountGeneration((generation) => generation + 1);
      };
      forgetPlaceCounts();
      if (backend?.protocol !== "dinkster") return;
      let request = 0;
      const read = (): void => {
        const current = ++request;
        setImagePlaceCounts({});
        if (current > 1) forgetPlaceCounts();
        for (const place of places) {
          const match = /^mounts\/([^/]+)(?:\/(.*))?$/.exec(place);
          if (match === null) continue;
          void backend.connection
            .listMountEntries(match[1]!, {
              path: match[2] ?? "",
              kind: "media/image",
              recursive: false,
              limit: 1,
              signal: abort.signal,
            })
            .then((page) => {
              const count = page.total;
              if (
                !abort.signal.aborted &&
                current === request &&
                count !== undefined
              )
                setImagePlaceCounts((counts) => ({ ...counts, [place]: count }));
            })
            .catch(() => {});
        }
      };
      read();
      const stop = watchMountChanges(backend.connection, read);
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
      const stop = watchMountChanges(connection, read);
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
      if (backend === undefined || isFrozenTab(tab)) return;
      const principal = backend.connection.principalGeneration.get();
      for (const name of names) {
        void backend.connection.api.identity
          .secret(name, abort.signal)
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
    createEffect(() => {
      settingsTick();
      renderer.setGridVisible(props.app.settings.get("canvas.grid.visible"));
      renderer.setWireStyle(props.app.settings.get<WireStyle>("canvas.wireStyle"));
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
        props.app.problems.report(`canvas-layer:${id}`, [
          appDiagnostic(
            "error",
            "extension",
            "extension.canvas-layer-failed",
            'diagnostic.canvasLayerFailed', { id }, { data: { detail: String(error) } },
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
      if (channel === undefined) return;
      // Visible world rect from the live camera: omitted while the canvas
      // has no layout yet (zero CSS size would broadcast a degenerate rect).
      const vp = renderer.getViewport();
      const { width: cw, height: ch } = canvasClientRect();
      const view =
        cw > 0 && ch > 0 && vp.scale > 0
          ? {
              x: -vp.x / vp.scale,
              y: -vp.y / vp.scale,
              w: cw / vp.scale,
              h: ch / vp.scale,
            }
          : undefined;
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
    const selectedToolbarGroup = () => {
      if (controller.getSelection().size || controller.getRerouteSelection().size || controller.getLinkSelection().size || controller.getNetViewSelection().size || controller.getGroupSelection().size !== 1) return undefined;
      return renderer.getScene(true).groups.find((group) => !group.source && controller.getGroupSelection().has(group.id));
    };
    const toolbarGroupNodeIds = () => {
      const group = selectedToolbarGroup();
      return group === undefined ? undefined : nodesInGroup(renderer.getScene(true), group);
    };
    const selectedSurface = () =>
      selectionOnSurface(scene, {
        nodes: controller.getSelection(),
        reroutes: controller.getRerouteSelection(),
        groups: controller.getGroupSelection(),
      });
    const layoutFor = (tab: Tab) => arrangement(tab.store.doc, renderer.getScene(true), controller.getSelection(), controller.getGroupSelection());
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
            id: sceneNodeTarget(scene, node).nodeId,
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
          surface?.nodes.map((node) => sceneNodeTarget(scene, node).nodeId) ??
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
        continuesAs(tab, activeTab()) &&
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
      connected = false,
    ) => {
      const scene = renderer.getScene();
      let checksExistingNodes = connected;
      if (
        activeTab() === tab &&
        sceneBuildInput !== undefined &&
        scene.nodes.some((node) => node.frame !== undefined)
      ) {
        const stage = () => {
          const prepared = tab.store.prepareDispatch?.(invocation);
          if (!prepared?.ok) return;
          const reg = props.app.registryForTab(tab);
          // A root insertion unrelated to a frame cannot grow it. A drop on
          // the shell still needs its measured bounds to clear the wall.
          if (destination?.frameId === undefined && destination?.outside === undefined) {
            const scope = rootInsertionScope(prepared, reg?.resolve);
            // A fixed output with another consumer needs only the new node's
            // checks. Avoid a worker round trip when staging proved that.
            if (scope?.before.size === 0) checksExistingNodes = false;
            const affected = scope?.after.get(prepared.document.root);
            if (affected && !scene.nodes.some(node => node.frame && affected.has(node.id))) return;
          }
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
      // Keep shell movement and growth in the same edit as the new wires.
      return checksExistingNodes
        ? props.app.dispatchEditInBackground(tab, invocation, reportFailure)
        : props.app.dispatchEditTo(tab, invocation, reportFailure);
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
      pushGraph(tab, defId, sceneNodeTarget(renderer.getScene(), node).nodeId);
    };
    const repeatInvocation = (node: SceneNode): CommandInvocation => ({
      command: "region.setRepeat",
      params: {
        graphId: sceneNodeTarget(renderer.getScene(), node).graphId,
        nodeId: sceneNodeTarget(renderer.getScene(), node).nodeId,
        enabled: node.node.region === undefined,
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
      const groupId = !repeat && selection.groupIds.length === 1 && !selection.nodeIds.length && !selection.rerouteIds.length
        ? selection.groupIds[0] : undefined;
      if (repeat || groupId !== undefined) {
        const repeatListInputs = !repeat ? [] : scene.links.flatMap((link) => {
          if (link.fromType?.kind !== "list" || link.to.kind !== "port")
            return [];
          const to = link.to;
          const node = scene.nodes.find((node) => node.id === to.node);
          const target =
            node === undefined
              ? { graphId: scene.graphId, nodeId: to.node }
              : sceneNodeTarget(scene, node);
          if (target.graphId !== graphId) return [];
          return [{ node: target.nodeId, port: to.port }];
        });
        const sceneOf = (document: WorkflowDocument) =>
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
            });
        const planned = groupId !== undefined ? openFrameExtraction(
          tab.store.doc, graphId,
          { ...invocation, params: { ...(invocation.params as JsonObject), groupId } },
          reg.resolve, sceneOf, tab.store.allocationActor,
        ) : repeatExtractInvocation(
          tab.store.doc, graphId, invocation,
          repeatListInputs.map((input) => ({ node: asNodeId(input.node), port: asPortId(input.port) })),
          reg.resolve, sceneOf,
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
    const flattenSelectedSubgraph = async (intoGroup = false): Promise<boolean> => {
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
          intoGroup,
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
        label: message(active ? "canvas.menu.removeFromAppView" : "canvas.menu.addToAppView"),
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
        label: message(active ? "canvas.menu.removeFromAppView" : "canvas.menu.addToAppView"),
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
      popups.opening("contextMenu");
      const menuScene = renderer.getScene();
      const targetSceneNode =
        "nodeId" in target
          ? menuScene.nodes.find((node) => node.id === target.nodeId)
          : undefined;
      const source = targetSceneNode?.source;
      const drawn =
        targetSceneNode === undefined
          ? undefined
          : sceneNodeTarget(menuScene, targetSceneNode);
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
        drawn?.graphId ??
        groupSource?.graphId ??
        rerouteSource?.graphId ??
        netLinkSource?.graphId ??
        currentGraphId(tab);
      let editTarget =
        drawn !== undefined && "nodeId" in target
          ? { ...target, nodeId: drawn.nodeId }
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
                  node: sceneNodeTarget(
                    menuScene,
                    menuScene.nodes.find((node) => node.id === to.node) ?? {
                      id: to.node,
                    },
                  ).nodeId,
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
                const target = sceneNodeTarget(menuScene, node ?? { id });
                return target.graphId === editGraphId ? [target.nodeId] : [];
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
          ? props.app.compilePreviews.previewSelectionExecutionScopes(tab, menuNodeIds)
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
        ...(targetNode && !isReadOnlyTab(tab) ? presetMenu(
          menuResolve?.(targetNode.modelProfile?.source ?? targetNode.type), targetNode.id, message("modelProfile.presets"),
        ) : []),
        ...resolveNodeMenuGroups(
          props.app.menuRegistry,
          ctx,
          engineOffReason === undefined && scopes?.upTo !== undefined,
          !isReadOnlyTab(tab),
          engineOffReason ??
            (scopes === undefined
              ? message("execution.scopes.checking")
              : (scopes.upToReason ?? message("canvas.hover.scope.noTargets"))),
          selectionGroupInvocation(menuScene, {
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
                              (node) => {
                                const drawn = sceneNodeTarget(menuScene, node);
                                return (
                                  (tab.store.doc.graphs[drawn.graphId]?.nodes[
                                    drawn.nodeId
                                  ]?.mode ?? "active") === params.mode
                                );
                              },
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
                    disabled: isReadOnlyTab(tab),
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
            ...(!isReadOnlyTab(tab) && editGraphId === currentGraphId(tab) ? [arrangeMenu(layoutFor(tab).count)] : []),
            ...(target.kind === "group" ? [{
              id: "core.group.fold",
              label: message(menuScene.groups.find((item) => item.id === target.groupId)?.folded ? "canvas.group.unfold" : "canvas.group.fold"),
              action: { kind: "command" as const, invocation: { command: "view.toggleGroupFold", params: {
                graphId: groupSource?.graphId ?? menuScene.graphId, groupId: groupSource?.id ?? target.groupId,
              } } },
              disabled: isReadOnlyTab(tab),
            }] : []),
            ...(selectedSurface() !== undefined
              ? [
                  {
                    id: "core.subgraph.extract",
                    label: message("canvas.hover.toolbox.create"),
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
                    label: message("canvas.hover.region.repeatTitle"),
                    icon: "repeat",
                    checked: targetSceneNode.node.region !== undefined,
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
                    label: message("canvas.hover.region.repeatTitle"),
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
                    label: message("canvas.hover.toolbox.flatten"),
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
                  {
                    id: "core.subgraph.flattenIntoGroup",
                    label: message("canvas.hover.toolbox.flattenIntoGroup"),
                    icon: "group",
                    action: { kind: "host" as const, action: "flattenIntoGroup" },
                    disabled: isReadOnlyTab(tab) || flattenRefusal !== undefined,
                  },
                ]
              : []),
            // Saving reads the document only, so a frozen run view may save too.
            ...(canFlattenSubgraph()
              ? [
                  {
                    id: "core.subgraph.saveBlueprint",
                    label: message("canvas.menu.saveBlueprint"),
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
        isReadOnlyTab(tab),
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
        submenuId === "core.flatten"
          ? [{ group: "toolbox-core.flatten", items: resolvedGroups.flatMap((group) => group.items)
              .filter((item) => item.id === "core.subgraph.flatten" || item.id === "core.subgraph.flattenIntoGroup")
              .map((item) => ({ ...item,
                label: message(item.id === "core.subgraph.flatten" ? "canvas.hover.toolbox.intoNodes" : "canvas.hover.toolbox.intoGroup"),
                disabled: isReadOnlyTab(tab) || (flattenRefusal !== undefined && flattenRefusal.code !== "subgraph.flatten.repeatUnsupported"),
                ...(flattenRefusal ? { disabledReason: flattenRefusal.message } : {}),
              })) }]
          : submenuId === undefined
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
        target: ctx.target,
        selection: ctx.selection,
        ...(source && viewInstancePath(tab) ? { sourcePath: source.instancePath } : {}),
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
            ? [...drawn!.instancePath, drawn!.nodeId]
            : (menuScene.nodes.find(
                (node) => node.id === deletedLink?.source?.frameId,
              )?.frame?.instancePath ??
              drawn?.instancePath ??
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
        ? (toolbarGroupNodeIds() ?? [...controller.getSelection()]).filter((id) => def.nodes[id])
        : [];
      const scopes =
        hit && !hit.button.disabled && hit.button.reason === undefined && tab &&
        !isFrozenTab(tab) && currentGraphId(tab) === tab.store.doc.root
          ? props.app.compilePreviews.previewSelectionExecutionScopes(tab, selected)
          : undefined;
      renderer.setScopeHighlight(
        hit?.button.id === "core.queueUpToHere"
          ? scopes?.upToHighlight
          : hit?.button.id === "core.queueBetween"
            ? scopes?.betweenHighlight
            : hit?.button.id === "core.queueFromHere"
              ? scopes?.fromOnwardsHighlight
              : undefined,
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
          item?.spec.widget === undefined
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
            Object.entries(found.item.looked ?? {}).map(([field, state]) => [
              field,
              state?.state === "waiting"
                ? { ...state, input: label(state.input) }
                : state,
            ]),
          );
          return { spec: found.spec, looked };
        },
        refresh: (field) => {
          const found = itemOf();
          const state = found?.item.looked?.[field];
          if (
            found === undefined ||
            state === undefined ||
            !("call" in state) ||
            state.call === undefined ||
            isFrozenTab(tab)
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
        tab !== undefined && !isFrozenTab(tab)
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
      const lookups = editor.editor.ed.lookups;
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
    function nodeView(node: SceneNode, inputsPanel = false): NodeViewState | undefined {
      const tab = activeTab();
      const painted = renderer.getScene();
      if (!tab || painted.graphId !== currentGraphId(tab)) return undefined;
      const doc = tab.store.doc;
      const { graphId, nodeId, instancePath } = sceneNodeTarget(painted, node);
      if (node.source && viewInstancePath(tab) && graphAtInstancePath(doc, instancePath)?.id !== graphId)
        return undefined;
      const graph = doc.graphs[graphId];
      if (inputsPanel ? !graph?.boundary : graph?.nodes[nodeId]?.type !== node.node.type) return undefined;
      const view = doc.view.graphs[graphId];
      const stored = inputsPanel ? view?.inputsPanel : view?.nodes[nodeId];
      let sections: Record<string, { collapsed: boolean }> | undefined;
      props.app.visitPendingInputs(tab, "view.setSectionCollapsed", (params) => {
        if (params["graphId"] !== graphId || (params["inputsPanel"] === true) !== inputsPanel ||
            (!inputsPanel && params["nodeId"] !== nodeId)) return;
        const id = params["sectionId"], collapsed = params["collapsed"];
        if (typeof id !== "string") return;
        sections ??= { ...stored?.sections };
        if (collapsed === null) delete sections[id];
        else if (typeof collapsed === "boolean") sections[id] = { collapsed };
      });
      return sections ? { ...stored, sections } : stored ?? {};
    }
    let openCanvasContextMenu: (hit: Hit, worldX: number, worldY: number, screenX: number, screenY: number) => void;
    controller = editorPictureHeights = new InteractionController(
      canvasEl,
      renderer,
      {
        navigationSurface: canvasEl.parentElement!,
        dispatch: (invocation, pin) => {
          const tab = activeTab();
          if (!tab) return { ok: false };
          return dispatchGesture(tab, invocation, undefined, pin);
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
          if (!tab || isReadOnlyTab(tab) || !reg) return;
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
        wheelNavigationMode,
        smoothWheelZoom: () =>
          props.app.settings.get<boolean>("canvas.smoothWheelZoom"),
        replacementInputTypes: (_scene, sockets) =>
          displayedSceneTypes?.(sockets) ?? Promise.resolve(undefined),
        retryLookup: (node, call) => {
          const tab = activeTab();
          if (tab === undefined || isFrozenTab(tab)) return;
          lookupDemandFor(props.app.backendForTab(tab).lookups).refresh(
            node.node.type,
            lookupNodeKey(tab, node.id),
            call,
            (answer) => typeof answer === "string",
          );
        },
        frozen: readOnly,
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
        nodeView,
        lastEditedNumberField: (node, rows) => {
          const tab = activeTab();
          if (tab === undefined) return undefined;
          const order = (row: (typeof rows)[number]) => {
            const owner = row.familyOwner ?? sceneNodeTarget(scene, node);
            return props.app.numberEditOrder(
              tab,
              owner.graphId,
              owner.nodeId,
              row.familyOwner?.valueKey ?? row.valueKey,
            );
          };
          return rows.reduce((last, row) =>
            order(row) > order(last) ? row : last,
          ).valueKey;
        },
        lastTypedNumberValue: (node, row) => {
          const tab = activeTab();
          const owner = row.familyOwner ?? sceneNodeTarget(scene, node);
          return tab === undefined
            ? undefined
            : props.app.lastTypedNumberValue(
                tab,
                owner.graphId,
                owner.nodeId,
                row.familyOwner?.valueKey ?? row.valueKey,
              );
        },
        storedWidgetValue: (node, row) => {
          const tab = activeTab();
          if (tab === undefined || isReadOnlyTab(tab)) return undefined;
          const owner = row.familyOwner ?? sceneNodeTarget(scene, node);
          const stored = tab.store.doc.graphs[owner.graphId]?.nodes[owner.nodeId];
          return stored === undefined
            ? undefined
            : {
                value: props.app.pendingStoredValue(
                  tab,
                  owner.graphId,
                  owner.nodeId,
                  row.familyOwner?.valueKey ?? row.valueKey,
                ),
              };
        },
        numberChainClosed: (node, row) => {
          const tab = activeTab();
          if (tab === undefined || isReadOnlyTab(tab)) return undefined;
          const owner = row.familyOwner ?? sceneNodeTarget(scene, node);
          const stored = tab.store.doc.graphs[owner.graphId]?.nodes[owner.nodeId];
          return stored === undefined
            ? undefined
            : stored.numberChains?.[row.familyOwner?.valueKey ?? row.valueKey] !==
                undefined;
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
              { kind: "color", arriving: color.arriving, used: color.used },
            );
          else if (
            renderer.fieldCompanion(hit.node.id, hit.row.valueKey)?.state ===
            "nothing"
          ) {
            showRowNote({ nodeId: hit.node.id, valueKey: hit.row.valueKey });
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
          if (badge.id === "core.machine") {
            const vp = renderer.getViewport();
            setMachineMenu({
              tab, backend: props.app.backendForTab(tab),
              occurrence: machineOccurrence(sceneNodeTarget(renderer.getScene(), node, viewInstancePath(tab))),
              x: rect.x * vp.scale + vp.x,
              y: (rect.y + rect.height) * vp.scale + vp.y,
            });
            return;
          }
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
          if (badge.id === "core.openSubgraphFrame" || badge.id === "core.closeSubgraphFrame") {
            const target = sceneNodeTarget(renderer.getScene(), node);
            void props.app.dispatchTo(tab, {
              command: "view.setSubgraphFrame",
              params: {
                graphId: target.graphId,
                nodeId: target.nodeId,
                open: badge.id === "core.openSubgraphFrame",
              },
            });
            return;
          }
          popups.opening("badge");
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
            owner: JSON.stringify([tab.id, tab.store.doc.lineage, currentGraphId(tab), viewInstancePath(tab)]),
            ...badgePosition(rect, vp, badge.price ? node : undefined),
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
          if (!tab || readOnly() || hit.button.disabled === true) return;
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
          const scene = renderer.getScene();
          const selected = scene.nodes.filter((node) =>
            controller.getSelection().has(node.id),
          );
          const targets = selected.map((node) => sceneNodeTarget(scene, node));
          const graphId = targets[0]?.graphId ?? currentGraphId(tab);
          const def = tab.store.doc.graphs[graphId];
          const nodeIds = toolbarGroupNodeIds() ?? targets
            .filter((target) => target.graphId === graphId)
            .map((target) => target.nodeId)
            .filter((id) => def?.nodes[id]);
          const menuRequest = toolboxMenuRequest(
            hit,
            selected.map((node) => node.id),
            controller.getGroupSelection().values().next().value,
          );
          if (menuRequest) {
            if (menuRequest.submenuId !== undefined && menu()?.groups.some(group => group.group === `toolbox-${menuRequest.submenuId}`)) {
              setMenu(undefined);
              return;
            }
            openCanvasMenu(
              menuRequest.target,
              menuRequest.worldX,
              menuRequest.worldY,
              [],
              menuRequest.submenuId,
            );
            return;
          }
          if (nodeIds.length === 0) return;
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
          } else if (badgeId === "core.machine") {
            tooltip = { title: message("machines.subgraph"), summary: target.hit.badge.glyph, detail: [] };
          } else if (badgeId === "core.openSubgraphFrame" || badgeId === "core.closeSubgraphFrame") {
            tooltip = { summary: target.hit.badge.glyph, detail: [] };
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
            if (info?.unresolved || info?.pointer)
              tooltip = { summary: replacementGuidance(info, message), detail: [] };
            else if (info)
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
          popups.opening("boundaryRename");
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
          popups.opening("linkMenu");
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
        onContextMenu: openCanvasContextMenu = (hit, worldX, worldY, screenX, screenY) => {
          const tab = activeTab();
          if (!tab) return;
          if (hit.kind === 'body' && hit.node.layout.preview) {
            const preview = renderer.getNodePreviews()[hit.node.id];
            const open = pictureMenus.get(hit.node.id);
            if (preview?.kind !== 'video' && preview?.image && preview.download && preview.src) {
              const media = splitPreviewRect(hit.node.layout.preview, defaultTokens.previewCaptionHeight, preview.savedCaptionHeight).media;
              const box = containRect(media, imageDimensions(preview.image));
              const x = worldX - hit.node.x - box.x;
              const y = worldY - hit.node.y - box.y;
              if (x >= 0 && y >= 0 && x < box.width && y < box.height) {
                if (open) open(screenX, screenY, preview);
                else singlePicture.open({ x: screenX, y: screenY, focus: canvasEl, download: preview.download });
                return;
              }
            }
          }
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
                  label: message("canvas.menu.remove"),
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
                    ...sceneNodeTarget(scene, hit.node),
                    side: repeatPin.direction,
                    port: repeatPin.portId,
                  }
                : undefined;
          const carryRegistry = props.app.registryForTab(tab);
          const loopItems: ResolvedMenuGroup["items"][number][] = [];
          if (carryTarget !== undefined && carryRegistry !== undefined) {
            const group = carriedPairMenuGroup({
              ...carryTarget,
              document: tab.store.doc,
              scene,
              resolve: documentResolver(tab.store.doc, carryRegistry.resolve),
              disabled: isReadOnlyTab(tab),
            });
            if (group !== undefined) loopItems.push(...group.items);
          }
          // The hit can predate undo or redo. Keep the projected list cardinality,
          // but read the role from the same target the menu commands will edit.
          const region = carryTarget && tab.store.doc.graphs[carryTarget.graphId]?.nodes[carryTarget.nodeId]?.region;
          const repeat = region && carryTarget && repeatPin?.repeatChoice &&
            repeatPinChoices(region, carryTarget.side, carryTarget.port, repeatPin.repeatChoice.list, loopItems.length > 0);
          if (repeatPin && carryTarget && repeat && repeat.choices.length > 0) {
            additionalGroups.push({
              group: "40-repeat-choice",
              items: [...repeat.choices.filter((choice) => choice.value !== "state").map((choice) => ({
                id: `core.repeat.${choice.value}`,
                label: choice.label,
                checked: choice.value === repeat.value,
                disabled: isReadOnlyTab(tab),
                repeatChoice: { value: choice.value, type: repeatPin.wallType ?? repeatPin.innerType ?? repeatPin.type },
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
              })), ...loopItems],
            });
          } else if (loopItems.length > 0) {
            additionalGroups.push({ group: "40-repeat-choice", items: loopItems });
          }
          if (
            hit.kind === "pin" &&
            hit.direction === "in" &&
            hit.pin.dynamicSlot !== undefined
          ) {
            const slot = hit.pin.dynamicSlot;
            const selectKind = (variant: string): CommandInvocation =>
              slotSpecialization(scene, hit.node, slot, variant);
            additionalGroups.push({
              group: "45-dynamic-slot",
              items: [
                ...slot.variants.map((variant) => ({
                  id: `core.slot.specialize.${variant.key}`,
                  label: message("canvas.menu.setUpFor", { kind: variant.key.toLowerCase() }),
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
                  label: message("canvas.menu.remove"),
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
                  label: message("canvas.menu.moveUp"),
                  disabled: member.index === 0,
                  action: {
                    kind: "command" as const,
                    invocation: move(member.index - 1),
                  },
                },
                {
                  id: "core.member.moveDown",
                  label: message("canvas.menu.moveDown"),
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
              looks: widgetLooksOf(props.app.widgetRegistryForTab(tab)),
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
    if (isPointerTraceEnabled())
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
          const point = bookmarkMarkerWorldPoint(bm);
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
      batch(() => {
        setEditorViewport(current);
        setSettledEditorViewport(current);
      });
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
    previewPresentationForPaint = (node, body) =>
      renderer.previewPresentationForPaint(node, body);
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
    // A loop control keeps its pressed face while the shared menu is open.
    createEffect(() => {
      const ed = editor();
      const m = menu();
      const target = m?.target;
      const nodeId = m?.nodeSceneId ?? (target?.kind === "pin" ? target.nodeId : undefined);
      const row = target?.kind === "pin" && m?.groups.some((group) => group.group === "40-repeat-choice")
        ? rowNodeOf(nodeId!)?.node.layout.rows.find((row) => row.kind === "widget" &&
            row.repeatPin?.port === target.portId && row.repeatPin.side === target.direction)
        : undefined;
      renderer.setOpenRow(
        row?.kind === "widget" ? { nodeId: nodeId!, valueKey: row.valueKey } : ed?.target.kind === "input" &&
          ed.inRow !== undefined && ed !== rowHandedOff()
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
      if (target.kind === "minimize" || target.kind === "groupAction") return false;
      if (target.kind === "link")
        return controller.getLinkSelection().has(target.id);
      if (target.kind === "reroute")
        return controller.getRerouteSelection().has(target.id);
      if (target.kind === "net")
        return controller.getNetViewSelection().has(target.id);
      return controller.getGroupSelection().has(target.id);
    };
    activateSemanticTarget = (target): void => {
      if (target.kind === "groupAction") {
        const tab = activeTab();
        const scene = renderer.getScene();
        const node = scene.nodes.find((entry) => entry.id === target.nodeId);
        if (!tab || !node || refuseFrozenEdit()) return;
        const owner = sceneNodeTarget(scene, node);
        if (target.action === "add") {
          const row = node.layout.rows.find((entry) => entry.kind === "growth" && entry.construct === target.construct);
          if (row?.kind === "growth") void dispatchGesture(tab, {
            command: "dynamic.materialize",
            params: {
              graphId: row.editOwner?.graphId ?? owner.graphId,
              nodeId: row.editOwner?.nodeId ?? owner.nodeId,
              frames: row.frames.map((frame) => ({ ...frame, members: [...frame.members] })),
            },
          }, owner.instancePath);
        } else if (target.member !== undefined) {
          if (target.action === "remove") removeMember(tab, owner.graphId, owner.nodeId, target.construct, target.member);
          else {
            const index = memberSpans(node.layout, target.construct).findIndex((member) => member.member === target.member);
            if (index >= 0) void dispatchGesture(tab, {
              command: "dynamic.moveMember",
              params: { graphId: owner.graphId, nodeId: owner.nodeId, construct: target.construct,
                member: target.member, index: index + (target.action === "up" ? -1 : 1) },
            }, owner.instancePath);
          }
        }
        return;
      }
      if (target.kind === "minimize") {
        // A button, not a place: it acts on its node alone and keeps the selection.
        const tab = activeTab();
        if (tab && !readOnly()) toggleSelectedNodes(tab, [target.nodeId]);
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
            appDiagnostic(
              "warning",
              "command",
              "occurrence.link.mixedSelectionUnsupported",
              'diagnostic.deleteOccurrenceSeparately',
            ),
          ]);
          return;
        }
        if (decision.kind === "multi") {
          reportGestureRefusal([
            appDiagnostic(
              "warning",
              "command",
              "occurrence.link.multiSelectionUnsupported",
              'diagnostic.deleteOneOccurrence',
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
      // Do not dispatch the old selection while the command worker prepares Delete.
      const lineage = tab.store.doc.lineage;
      if (props.app.workflowThreads.hasThread(lineage))
        props.app.workflowThreads.threadFor(lineage).pausePreviewsForEdit();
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
      const painted = renderer.getScene();
      const selected = controller.minimizeTargets(painted, new Set(selectedIds));
      if (selected.length === 0) return;
      props.app.dispatchTo(
        tab,
        commandForScene(painted, {
          command: "view.setNodeCollapsed",
          params: {
            graphId: currentGraphId(tab),
            nodeIds: selected.map((node) => node.id),
            collapsed: toggledSelectionCollapsed(
              selected.map((node) => node.collapsed),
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
        if (params === undefined || isReadOnlyTab(m.tab)) return;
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
          !isReadOnlyTab(m.tab) &&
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
        if (params === undefined || isReadOnlyTab(m.tab)) return;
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
          !isReadOnlyTab(m.tab) &&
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
      arrange: (params, m) => {
        const { tab, graphId } = m;
        const doc = tab.store.doc;
        const current = () => {
          docTick();
          return activeTab() === tab && !isReadOnlyTab(tab) && tab.store.doc === doc && currentGraphId(tab) === graphId &&
            (viewInstancePath(tab) ?? []).join("/") === m.pathKey && !!acceptedScene(doc, graphId);
        };
        if (!current()) return;
        const layout = layoutFor(tab);
        const action = params as ArrangeAction;
        if (layout.count < (action === "horizontal" || action === "vertical" ? 3 : 2)) return;
        const commit: TidyPreview["commit"] = plan => void dispatchGesture(tab, arrangementCommand(graphId, plan));
        if (action === "tidy") setTidy({ layout, renderer, scene: renderer.getScene(), current, commit });
        else commit(layout.plan(action));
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
      applyNodePreset: (params, m) => {
        if (!params || typeof params !== "object" || Array.isArray(params)) return;
        const { nodeId, from } = params as JsonObject;
        if (typeof nodeId === "string" && typeof from === "string" && m.tab === activeTab())
          void applyNodePreset(props.app, m.tab, m.editGraphId, nodeId, from);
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
      flattenIntoGroup: () => {
        void flattenSelectedSubgraph(true);
      },
      saveBlueprint: (_params, m) => {
        const { graphId, nodeIds, instancePath } = lifecycleSelection();
        const nodeId = nodeIds[0];
        if (nodeId !== undefined)
          void props.app.saveSubgraphAsBlueprint(m.tab.id, graphId, nodeId, instancePath);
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

    menuInvoke = (opened: MenuActionItem): void => {
      const m = menu();
      popups.opening("menuItem");
      if (!m || opened.disabled) return;
      if (activeTab() !== m.tab || currentGraphId(m.tab) !== m.graphId) return;
      const item = currentViewMenuItem(opened, {
        doc: m.tab.store.doc,
        graphId: m.editGraphId,
        target: m.target,
        selection: m.selection,
        worldX: m.worldX,
        worldY: m.worldY,
      }, m.sourcePath);
      if (!item) return;
      canvasEl.focus();
      if (
        (item.id.startsWith("core.member.") ||
          item.id.startsWith("core.widget.representation.") ||
          item.id.startsWith("core.repeat.") ||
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
            item.action.invocation.command.startsWith("region.")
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
        let cause: BlueprintFailure | undefined;
        const outcome = await insertBlueprintIntoTab({
          ...("packId" in bp ? { packBlueprint: bp } : { savedSource: savedSource(activeProjectId(), bp.recordId, bp.descriptor.digest) }),
          loadBody: () =>
            "packId" in bp
              ? blueprintBodies.load(
                  backend.connection,
                  bp.packId,
                  bp.descriptor.id,
                  bp.descriptor.digest,
                  (reason) => { cause = reason; },
                ).then(body => {
                  if (body) signatures.set(bp.descriptor, blueprintSignature(body, body.root));
                  return body;
                })
              : blueprintBodies.loadWith(bp.descriptor.digest, () =>
                  fetchSavedBlueprintBody(backend.connection, bp.descriptor.digest),
                ),
          graphId,
          navigationGraphId,
          instancePath: frame?.frame?.instancePath ?? viewInstancePath(tab) ?? [],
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
        const scope = JSON.stringify([tab.id, bp.descriptor.digest]);
        if (outcome === "inserted") props.app.problems.clearAction("blueprint.loadFailed", scope);
        const failure = blueprintFailureDiagnostic(
          outcome, bp.descriptor.name, "packId" in bp ? bp.packId : undefined, cause, scope,
        );
        if (failure) props.app.problems.report(tab.id, [failure]);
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
      const presetRule = entry.preset === undefined ? undefined : await props.app.presetRuleForTab(
        tab, entry.preset.target, entry.preset.from,
      );
      if (entry.preset !== undefined && presetRule === undefined) return;
      if (entry.preset !== undefined && (
        !continuesAs(tab, activeTab()) || isReadOnlyTab(activeTab()) ||
        props.app.registryForTab(tab) !== reg
      )) return;
      // Predict through the session so solo and actor-scoped allocation use
      // the same cursor and formatting rules as node.add.
      const expectedId = tab.store.predictedNodeId(graphId);
      if (expectedId === undefined) return;
      const resolve = reg
        ? documentResolver(tab.store.doc, reg.resolve)
        : () => undefined;
      const schema: NodeSchema | undefined =
        entry.schema ?? resolve(entry.type);
      const preset = presetRule === undefined ? undefined : planPresetInsertion(
        tab.store.doc, graphId, expectedId, presetRule, resolve,
      );
      if (preset !== undefined && preset.plan === undefined) {
        showGestureRefusal(preset.diagnostics);
        return;
      }
      const virtualKind = props.app.virtualNodeKinds.get(entry.type);
      // Registry state can change after the palette opens. Preserve the old
      // unresolved-node fallback rather than turning that narrow race into a
      // silent no-op; only known schemas can contribute defaults or state.
      const values = {
        ...(preset?.plan?.values ?? virtualKind?.defaultValues ??
          (schema ? (initialValuesOf(schema) as Record<string, Json>) : {})),
        ...startValues,
      };
      const dynamic = preset?.plan?.dynamic ?? (schema ? initialDynamicStateOf(schema) : {});
      const fileFields =
        schema === undefined ||
        schema.source === "subgraph" ||
        virtualKind !== undefined
          ? []
          : elabInputsOf(
              elaborateInterface(schema, { values, dynamic }),
            ).filter(
              (field) =>
                field.spec.widget !== undefined &&
                widgetMeasure(field.spec.widget)?.filePicker === true &&
                assetQuickListAllowed(field.spec.widget, field.spec.type) &&
                !Object.hasOwn(startValues ?? {}, valueKeyOf(field)) &&
                (values[valueKeyOf(field)] === undefined ||
                  values[valueKeyOf(field)] === null),
            );
      const historyGroup =
        fileFields.length === 0
          ? undefined
          : { id: `first-files:${graphId}:${expectedId}` };
      const placement = workflowPlacement(tab.store.doc, entry);
      if (!placement) return;
      const foldedEditor = compactPresetEditor(schema, entry.preset?.from);
      const addInvocation = {
        command: "node.add",
        params: {
          graphId,
          type: preset?.plan?.to ?? placement.type,
          ...(p.linkDrop || p.splice ? { expectedId } : {}),
          ...(preset?.plan || startValues ? { explicitValues: [
            ...Object.keys(startValues ?? {}),
            ...Object.keys(presetRule?.cases[preset?.plan?.caseIndex ?? 0]?.inputs ?? {}),
          ] } : {}),
          ...(entry.preset === undefined || foldedEditor ? {} : { title: entry.name }),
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
          placement.imports.length === 0 && connect.length === 0 && !foldedEditor
            ? addInvocation
            : {
                command: "batch",
                params: {
                  invocations: [
                    ...placement.imports,
                    addInvocation, ...connect,
                    ...(foldedEditor ? [{ command: "view.setEditorUnfolded",
                      params: { graphId, nodeId: expectedId, valueKey: foldedEditor.id, unfolded: false },
                    }, ...foldedEditor.open.map(sectionId => ({
                      command: "view.setSectionCollapsed",
                      params: { graphId, nodeId: expectedId, sectionId, collapsed: false },
                    }))] : []),
                  ],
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
          connect.length > 0,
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
        let live = tab;
        const watch = (document: WorkflowDocument): void => {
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
        };
        let stop = store.document.subscribe(watch);
        const follow = (next: Tab): void => {
          if (next === live || !continuesAs(live, next)) return;
          stop();
          live = next;
          stop = live.store.document.subscribe(watch);
          watch(live.store.doc);
        };
        firstFileFollowers.add(follow);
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
            props.app.backendForTab(live) !== backend ||
            backend.connection.principalGeneration.get() !== principal ||
            isReadOnlyTab(live)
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
              live,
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
          firstFileFollowers.delete(follow);
          stop();
          const hasFile = pending.keys.some((key) => {
            const value =
              live.store.doc.graphs[graphId]?.nodes[expectedId]?.values[key];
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
        !isReadOnlyTab(tab) &&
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
      const placement = workflowPlacement(tab.store.doc, entry);
      if (!placement) return;
      const invocation = replacementSelectionInvocation(
        graph,
        nodeIds,
        { ...schema, type: placement.type },
        nodeId,
        { x: owner.anchor.worldX, y: owner.anchor.worldY },
        plan,
        placement.imports,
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
                      !isReadOnlyTab(tab) &&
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
    buttonScene = () => scene;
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
              (type) => props.app.removedNodeNote(tab, type),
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
            const current = activeTab();
            if (
              !continuesAs(tab, current) ||
              currentGraphId(current) !== graphId
            )
              return;
            const closed = renderer
              .getScene()
              .nodes.find((candidate) => candidate.id === nodeId)
              ?.layout.boxes?.some((box) => box.id === sectionId && box.closed);
            if (closed)
              await props.app.dispatchTo(current, {
                command: "view.setSectionCollapsed",
                params: { graphId, nodeId, sectionId, collapsed: false },
              });
          }
          const document = activeTab()?.store.doc;
          const openShownField = (): void => {
            if (cancelled) return;
            const current = activeTab();
            if (
              !continuesAs(tab, current) ||
              current.store.doc !== document ||
              currentGraphId(current) !== graphId ||
              JSON.stringify(viewInstancePath(current)) !== path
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
          readonly placeCountGeneration: number;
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
    // Progress alone does not change the recorded inputs used for layout.
    const completedInputs = createMemo(() => {
      executions();
      overlayPins();
      docTick();
      const tab = activeTab();
      if (!tab || isFrozenTab(tab)) return undefined;
      const execution = props.app.executionForTab(tab);
      return execution?.status === "completed" ? execution : undefined;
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
      const inputFactsExecution = completedInputs();
      // A read-only view calls no lookups.
      const lookupBackend = !isFrozenTab(tab)
        ? props.app.backendForTab(tab)
        : undefined;
      const lookups = lookupBackend?.lookups;
      lookupTick();
      const lookupGeneration = lookupBackend?.lookupGeneration.get() ?? 0;
      const placeCountsSeen = placeCountGeneration();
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
        previousBuild.placeCountGeneration === placeCountsSeen &&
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
          return widgetMeasure.representations(
            ...(args as Parameters<WidgetMeasure["representations"]>),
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
        if (method === "placeCount")
          return placeFileCount(
            ...(args as Parameters<typeof placeFileCount>),
          );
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
          return props.app.compilePreviews.recordedInputFactsForTab(
            tab,
            ...(args as [
              OccurrencePlace,
              string,
              string,
              ReturnType<AppState["compilePreviews"]["inputFactsForTab"]>,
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
                    at: OccurrencePlace,
                    nodeId: string,
                    inputId: string,
                  ) =>
                    props.app.compilePreviews.inputFactsForTab(tab, at, nodeId, inputId, true),
                  placeFileCount,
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
            placeCountsSeen,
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
        const changed = displayedScenePending && previousBuild !== undefined &&
          !sameExecutionDocument(previousBuild.sourceDocument, doc) &&
          pendingPreviewChanges(previousBuild.sourceDocument, doc);
        renderer.setScenePending(changed && (node => changed(
          node.source?.graphId ?? graphId, node.source?.nodeId ?? node.id, node.source?.instancePath ?? path,
        )));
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
        placeCountsSeen,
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
        placeCountGeneration: placeCountsSeen,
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
      for (const follow of firstFileFollowers) follow(tab);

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
                (row.filePicker !== true && row.secret !== true) ||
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
                ...badgePosition(rect, vp),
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
      { type: string; source: PreviewSource; preview: NodePreview; outputKey: string | undefined }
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
      if (isFrozenTab(tab)) return noAvailabilityDiagnostics;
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
        ? props.app.compilePreviews.previewAvailabilityDiagnostics(tab)
        : noAvailabilityDiagnostics;
    };
    const wouldRunFor = (
      tab: Tab,
    ): ReturnType<AppState["compilePreviews"]["scopeClosureCached"]> =>
      isFrozenTab(tab) ? undefined : props.app.compilePreviews.scopeClosureCached(tab);
    const liveCompileFor = (
      tab: Tab,
    ): ReturnType<AppState["compilePreviews"]["previewComparisonCompile"]> =>
      isFrozenTab(tab) ||
      props.app.executionForTab(tab)?.artifact === undefined
        ? undefined
        : props.app.compilePreviews.previewComparisonCompile(tab);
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
        isFrozenTab(tab) ||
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
      const secretDiags = isFrozenTab(tab)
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
      return [
        ...scene.diagnostics,
        ...widgetDiags,
        ...ruleDiags,
        ...mountDiags,
        ...secretDiags,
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
      const lastRun = isFrozenTab(tab)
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
    // Other scenes affect these overlays only through last-run diagnostics.
    const refreshOverlaysForOtherScenes = (tab: Tab): void => {
      if (
        compileReadsTab === tab &&
        closureRead !== NOT_READ &&
        lastRunAutomaticNow(tab).lastRunKey === lastRunAutomaticKey
      )
        return;
      refreshSceneOverlays(tab);
    };
    let refreshProgress: ReturnType<typeof runningOverlayUpdates> | undefined;
    const prices = createNodePrices(() => renderer.scheduleBeforePaint(refreshPreviews));
    onCleanup(prices.dispose);
    function refreshSceneOverlays(tab: Tab | undefined): void {
      refreshProgress = undefined;
      closureRead = liveRead = NOT_READ;
      compileReadsTab = tab;
      if (
        tab !== undefined &&
        displayedScenePending &&
        sceneBuildContext?.key === `${tab.id}:${currentGraphId(tab)}`
      )
        return;
      deferredPeeks.clear();
      if (!tab) {
        prices.clear();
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
      const frozen = isFrozenTab(tab);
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
      const values = exec && props.app.valuesForExecution(exec.ref);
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
      const estimates = prices.begin(displayBackend.connection, tab.store.doc, gid, renderer.getDesignTokens().colors.paid);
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
              pendingCompanions(snapshot.resultInput, input),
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
                .filter((item) => item.graphId === gid && item.status !== "cycle" && item.hops.length > 0)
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
        price: frozen ? undefined : estimates.price,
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
      estimates.finish();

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
          const companion = companionDisplays[node.id]?.[row.valueKey];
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
              label: message("canvas.a11y.widget", { node: node.layout.title, row: row.name ?? row.label }),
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
                      label: message("canvas.a11y.widgetAction", { node: node.layout.title, row: row.name ?? row.label, action: item.label }),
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
                    label: message("canvas.a11y.previewAction", { node: node.layout.title, action: item.label }),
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
                  label: message("canvas.a11y.nodeAction", { node: node.layout.title, action: message(
                    row.spec.chain?.behavior === "keep_ratio"
                      ? "numberWidget.keepRatio"
                      : row.spec.chain?.behavior === "share_number"
                        ? "numberWidget.shareNumber"
                        : "numberWidget.keepShape",
                  ) }),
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
                  label: message("canvas.a11y.nodeAction", { node: node.layout.title, action: row.label }),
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
                tab.store.doc.graphs[subgraphDefIdOf(node.node.type) ?? ""] !== undefined,
            )
            .map((node) => [
              node.id,
              [
                ...(decorations.badges[node.id] ?? []),
                {
                  id: node.frame !== undefined ? "core.closeSubgraphFrame" : "core.openSubgraphFrame",
                  glyph: message(node.frame !== undefined ? "common.close" : "canvas.menu.openInPlace"),
                  icon: node.frame !== undefined ? "panel-top-close" as const : "panel-top-open" as const,
                  placement: "title" as const,
                  color: defaultTokens.colors.label,
                },
                ...(node.frame !== undefined || node.regionKind !== undefined ? [{
                  id: "core.repeat",
                  glyph: message("canvas.hover.region.repeatTitle"),
                  icon: "repeat" as const,
                  placement: "title" as const,
                  color: defaultTokens.colors.label,
                  ...(node.frame !== undefined
                    ? { pressed: node.regionKind !== undefined }
                    : { interactive: false as const }),
                }] : []),
              ],
            ]),
        ),
      };
      const coordinator = props.app.backendForTab(tab);
      const workers = configuredWorkers(coordinator);
      const plan = props.app.machines.plan(tab, coordinator);
      if (plan && !isFrozenTab(tab)) {
        for (const node of scene.nodes) {
          if (!node.isSubgraph) continue;
          const occurrence = machineOccurrence(sceneNodeTarget(scene, node, viewInstancePath(tab)));
          const choice = plan.overrides.get(occurrenceKey(occurrence));
          if (!choice && !node.frame) continue;
          const local = choice?.worker === "local";
          const name = local ? coordinator.id === "local" ? message("machines.local") : coordinator.label : choice?.worker;
          badges[node.id] = [...(badges[node.id] ?? []), {
            id: "core.machine", placement: "title", color: defaultTokens.colors.label,
            glyph: name ?? message("machines.clear"), icon: local || !choice ? "monitor" : "server",
            ...(choice && { machine: {
              ready: workers.some((worker) => worker.name === choice.worker && worker.status === "connected"),
              ...(node.frame && name && { name }),
            } }),
          }];
        }
      }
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
              ) || output?.strip !== undefined
                ? {
                    savedCaptionHeight:
                      (output!.images.some(
                        (image) => image.virtualPath !== undefined,
                      )
                        ? defaultTokens.previewCaptionHeight
                        : 0) +
                      (output!.strip !== undefined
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
            outputKey: model.executedImages[node.id]?.key,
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
          if (next?.status === "loading") {
            // Hold the last painted frame only while paging this same run and occurrence.
            const output = model.executedImages[node.id];
            previews[node.id] = output?.strip && output.key === last.outputKey && last.preview.image
              ? last.preview : { ...next, reservePanel: true };
          }
          continue;
        }
        // A file edit can replace the painted picture with loading before
        // submission. Keep its executed source, not that intermediate row.
        // Resolve again because the loader owns and may evict decoded media.
        const decoded = previewLoader.resolve({
          ...last.source,
          cancellationKey: last.source.key,
        }, node.id, deferFoldedMediaOutput(node.elaborated, previewFoldedOf(node)));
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
        if (!continuesAs(pending.tab, tab) || pending.graphId !== gid) continue;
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
            (item) =>
              !continuesAs(item.tab, tab) ||
              !finishedFirstFiles.has(item.nodeId),
          ),
        );
      renderer.setNodePreviews(previews);
      for (const node of scene.nodes) {
        const preview = previews[node.id];
        if (
          node.frame !== undefined ||
          node.layout.minimized === true ||
          node.previewFolded === true ||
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
        const measured = renderer.sceneWithBodyRegions(
          { ...scene, nodes: [node] },
          previews,
          nodeOutputTexts,
        ).nodes[0]!;
        if (measured.layout.preview === undefined) continue;
        const { graphId, nodeId } = sceneNodeTarget(scene, node);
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
        if (!rect || rect.badge.price?.selection !== anchor.badge.price?.selection) return undefined;
        const { x, y, priceAnchor } = badgePosition(rect, renderer.getViewport(), rect.badge.price ? node : undefined);
        // The price label changes width while a new estimate loads.
        if (anchor.y !== y || (anchor.priceAnchor?.left ?? anchor.x) !== (priceAnchor?.left ?? x)) return undefined;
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
      const paintedPreviewNodes = renderer.getScene().nodes.map((node) =>
        renderer.nodeForPaint(node),
      );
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
        paintedPreviewNodes.flatMap((node) => {
          const value = previews[node.id];
          const preview = node.layout.preview;
          if (
            node.layout.minimized ||
            value?.value === undefined ||
            preview === undefined ||
            (preview.compact === true &&
              renderer.previewPresentationForPaint(node).opacity === 0)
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
        paintedPreviewNodes.flatMap((node) => {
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
            preview === undefined ||
            (preview.compact === true &&
              renderer.previewPresentationForPaint(node).opacity === 0)
              ? undefined
              : splitPreviewRect(
                  preview,
                  defaultTokens.previewCaptionHeight,
                  previews[node.id]?.savedCaptionHeight,
                ).media;
          return media !== undefined &&
            (loading ||
              ((media.src !== undefined || media.kind === "audio") &&
                (media.mime === "image/gif" || media.kind === "video" ||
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
                  sourceKey: previewSources[node.id]?.playbackKey ?? previewSources[node.id]?.key,
                  loading,
                },
              ]
            : [];
        }),
      );
      const outputItems = paintedPreviewNodes.flatMap((node) => {
        if (node.layout.minimized) return [];
        const content = model.previews[node.id];
        const file = content?.file;
        const output: ExecutedImagePreview | undefined = model.executedImages[node.id] ??
          (file && content?.src && content.download && file.mediaType.startsWith('image/') && file.mediaType !== 'image/gif'
            ? { key: `input:${node.id}`, index: 0, count: 1, images: [{
                ...file, key: `input:${node.id}:${content.src}`, runtimeId: node.id, outputId: 'preview',
                descriptorIndex: 0, kind: 'asset', media: content, url: content.src,
              }] } : undefined);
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
            : preview.compact === true &&
                renderer.previewPresentationForPaint(node).opacity === 0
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
              ? formatMediaDimensions(Math.round(content.width!), Math.round(content.height!))
              : undefined;
        const state =
          content?.state === "cached"
            ? message("canvas.preview.fromEarlier")
            : content?.state === "estimate"
              ? message("canvas.preview.beforeRunning")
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
                picture: content,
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
                                    graphId: sceneNodeTarget(scene, node).graphId,
                                    nodeId: sceneNodeTarget(scene, node).nodeId,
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
      if (!frozen && lens.id === "standard" && exec?.status === "running" && executions().get(exec.key) === exec)
        refreshProgress = runningOverlayUpdates(exec, executions(), scene, viewedPath, model.states);
      // Overlays (or the scene they anchor to) changed: refresh the overview.
      minimap.paint();
    }

    // The store applies each event in order. Paint its latest state once per
    // frame, leaving scene replacements and interactions synchronous.
    const refreshExecution = () => {
      const states = refreshProgress?.(executions());
      if (!states) {
        renderer.cancelBeforePaint(refreshPreviews);
        return refreshPreviews();
      }
      renderer.setNodeStates(states);
      minimap.setStates(states);
      minimap.paint();
      setSemanticSource((value) => value && { ...value, source: { ...value.source, states } });
    };
    createEffect(on(executions, () => renderer.scheduleBeforePaint(refreshExecution), { defer: true }));
    createEffect(() => {
      machineChanges();
      backendsTick();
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
        const tab = activeTab();
        if (tab) props.app.compilePreviews.releaseObsoleteSelectionScopes(tab);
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
      const scene = renderer.getScene();
      const selected = scene.nodes.filter((node) =>
        controller.getSelection().has(node.id),
      );
      const targets = selected.map((node) => sceneNodeTarget(scene, node));
      const graphId =
        targets[0]?.graphId ?? (tab ? currentGraphId(tab) : undefined);
      const def =
        tab && graphId !== undefined
          ? tab.store.doc.graphs[graphId]
          : undefined;
      const sel = def
        ? targets
            .filter((target) => target.graphId === graphId)
            .map((target) => target.nodeId)
            .filter((id) => def.nodes[id])
        : [];
      if (!tab || isReadOnlyTab(tab) || !def || badgePopover()?.badge.price) {
        renderer.setToolbox([]);
        return;
      }
      const arrange = toolboxButton({ id: "core.arrange", icon: "columns-2", label: message("arrange.selection") });
      const arrangeButtons = graphId === currentGraphId(tab) && layoutFor(tab).count >= 2 ? [arrange] : [];
      const group = selectedToolbarGroup();
      if (sel.length === 0 && group === undefined) {
        renderer.setToolbox(arrangeButtons.length ? [arrangeButtons] : []);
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
        ...arrangeButtons,
      ];
      const rows: ToolboxRow[] = [];
      const executionNodeIds = toolbarGroupNodeIds() ?? sel;
      if (graphId === tab.store.doc.root && executionNodeIds.length > 0) {
        backendsTick();
        const blockedReason = props.app.engineOffReason(tab, message);
        const scopes =
          props.app.compilePreviews.previewSelectionExecutionScopes(tab, executionNodeIds);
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
            scopes?.between !== undefined,
          ).filter((button) => group === undefined || button.id !== "core.queueUpToHere").map(toolboxButton),
        );
      }
      if (group !== undefined) {
        rows.push([
          ...arrangeButtons,
          toolboxButton({
            id: "core.extractSubgraph",
            icon: "subgraph",
            label: message("canvas.hover.toolbox.create"),
            disabled: !canExtractSubgraph(),
          }),
          toolboxSeparator(),
          toolboxButton({
            id: "core.color",
            icon: "circle",
            label: message("canvas.hover.toolbox.color"),
            ...(group.color === undefined ? {} : { iconColor: group.color }),
          }),
        ]);
        renderer.setToolbox(rows);
        untrack(() => controller.refreshHover());
        return;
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
              label: message(open ? "common.close" : "canvas.menu.openInPlace"),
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
            label: message("canvas.hover.region.repeatTitle"),
            disabled: !canExtractSubgraph(),
          }),
        );
      }
      if (canFlattenSubgraph()) {
        const flattenRefusal = flattenRefusalOfSelection(tab);
        modifications.push(
          toolboxButton({
            id: "core.flatten",
            icon: "ungroup",
            label: message("canvas.hover.toolbox.flattenMenu"),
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
      if (hit.row.repeatPin !== undefined) {
        const x = hit.node.x + hit.row.inset + hit.width / 2;
        const y = hit.node.y + hit.row.y + hit.row.height / 2;
        const viewport = renderer.getViewport();
        const rect = canvasEl.getBoundingClientRect();
        openCanvasContextMenu(hit, x, y,
          caret?.x ?? rect.x + viewport.x + x * viewport.scale,
          caret?.y ?? rect.y + viewport.y + y * viewport.scale);
        return;
      }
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
        const { graphId, nodeId } = sceneNodeTarget(renderer.getScene(), hit.node);
        const panel = hit.bnode !== undefined;
        const view = nodeView(hit.node, panel);
        if (view !== undefined) {
          const unfolded = view.editors?.[hit.row.valueKey]?.unfolded
            ?? editorUnfoldedByDefault(hit.row, panel);
          void props.app.dispatchTo(tab, {
            command: "view.setEditorUnfolded",
            params: {
              graphId,
              ...(panel ? { inputsPanel: true } : { nodeId }),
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
      const valueOwner = sceneValueTarget(
        tab.store.doc,
        renderer.getScene(),
        hit.node,
        hit.row.familyOwner,
      );
      const valueGraphId = valueOwner.graphId;
      const valueNodeId = valueOwner.nodeId;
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
      const rowView = widgetRegistry()
        .viewsFor(spec.widgetType)
        .find((view) => view.id === hit.row.viewId);
      if (rowView?.opensNoEditor === true) return;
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
      const widgetView = widgetKind === undefined ? undefined : rowView;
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
              hit.row.numberField === true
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

      // A view that declares clickValue, such as the Boolean switch, stores
      // it in place. A ghost widget's first click materializes its member in
      // the SAME batch (one undo step). An off/on choice's switch picks the
      // other option.
      const clicked = widgetView?.clickValue?.(value, spec);
      if (clicked !== undefined) {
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
                clicked,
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
                    value: clicked,
                  },
                },
              ),
        );
        return;
      }

      const tokens = renderer.getDesignTokens();
      const inRow = editsInRow(tab, hit.node, hit.row);
      const rowLookups = rowLookupsOf(tab, hit.node.id, hit.row.inputId);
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
        instancePath: valueOwner.instancePath,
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
          ...(hit.row.generatePolicy === true ? { generatePolicy: true as const } : {}),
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
        ...(hit.row.filePicker === true ? { filePicker: true } : {}),
        ...(widgetKind === undefined ? { anchorSpec: spec } : {}),
        ...(rowLookups === undefined ? {} : { lookups: rowLookups }),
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
          ? {
              rowInsetY: fieldInsetY,
              textScroll: renderer.textBoxScroll(nodeId, rowValueKey),
            }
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
                        if (call === undefined || isFrozenTab(tab)) return;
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
        !continuesAs(ed.tab, tab) ||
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
        widgetLooksOf(props.app.widgetRegistryForTab(tab)),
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
      const storedValue = storedFieldValue(row, node.node.values);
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
      const arriving = driven ? wiredField(row, storedValue, companion, widgetRegistry()) : undefined;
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
                    ? formatReadOnlyWidgetValue(storedValue, row.spec)
                    : (widgetValueText(
                        widgetRegistry(),
                        row.viewId,
                        storedValue,
                        row.spec,
                      ) ?? formatReadOnlyWidgetValue(storedValue, row.spec)),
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
      const focus = rowFocusAt(tab, node, row);
      const content = note ?? focus.arriving;
      if (content) setRowFocus({ ...focus, note: content });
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
        wireStyle: renderer.getWireStyle(),
        widgetContentWidth: (node, row) =>
          renderer.widgetContentWidth(node, row),
      });
      if (
        hit.kind === "widget" &&
        hit.localX <= hit.width &&
        hit.row.filePicker === true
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
          camera.animateTo(() =>
            bookmarkViewportForView(bm.view, {
              width: canvasEl.clientWidth,
              height: canvasEl.clientHeight,
            }),
          );
        } else {
          camera.cancel();
          renderer.setViewport(plan.viewport);
        }
      } else renderer.setViewport(plan.viewport);
    }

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
          (node?.source === undefined
            ? activeTab()?.instancePath.get()
            : sceneNodeTarget(renderer.getScene(), node).instancePath);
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
      const rect = canvasClientRect();
      if (
        e.clientX < rect.left ||
        e.clientX > rect.left + rect.width ||
        e.clientY < rect.top ||
        e.clientY > rect.top + rect.height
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
        preset: entry.preset,
      });
    const armedPlacementIsCurrent = (placement: ArmedPlacement): boolean => {
      const tab = activeTab();
      if (
        !continuesAs(placement.tab, tab) ||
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
          entry.definition === placement.entry.definition &&
          entry.kind === placement.entry.kind &&
          entrySchemaKey(entry) === placement.schemaKey,
      );
    };
    armPaletteEntry = (entry, anchor): boolean => {
      const tab = activeTab();
      if (
        !tab ||
        readOnly() ||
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
        ...watchPlacementGraph(tab, graphId),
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

    const {
      onFileDragEnter,
      onFileDragOver,
      onFileDragLeave,
      onFileDrop,
      ingestCanvasFiles,
      activeFileDrops,
    } = createCanvasFileDrop({
      props,
      message,
      modalPanel,
      activeTab,
      editor,
      paintedNodeFor,
      canvasEl,
      renderer,
      controller,
      measure,
      widgetMeasure,
      widgetPainter,
      rowIsDriven,
      dispatchInsertion,
      assetFieldImports,
      setPendingDropNodes,
      setDropWorkflowChoice,
    });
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
      const placement = armedPlacement;
      if (placement && !armedPlacementIsCurrent(placement)) {
        clearArmedPlacement();
      } else if (placement && tab && placement.tab !== tab) {
        // A click can arrive after session promotion but before its scene.
        placement.unsubscribe();
        armedPlacement = {
          ...placement,
          tab,
          ...watchPlacementGraph(tab, placement.graphId),
        };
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
                    (node) => sceneNodeTarget(scene, node).nodeId,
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
                            sceneNodeTarget(scene, node).nodeId,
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
                  } else props.app.problems.report(tab.id, diagnostics);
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

    const cameraBookmark = (slot: number, save: boolean): void => {
      const tab = activeTab();
      if (!tab) return;
      camera.cancel();
      if (save) {
        const path = viewInstancePath(tab);
        if (path === undefined) return; // desynced navigation: abstain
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
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!hostFocused() || isNativeTextScopeTarget(e.target)) return;
      if (armedPlacement !== undefined && e.key === "Escape") {
        clearArmedPlacement();
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      // The shell normally consumes registry commands first. Standalone
      // canvas hosts use the same matcher, including suppression and repeat.
      const commandId = props.app.keybindings.match(e);
      if (commandId && matchesCommandKey(props.app, e, commandId)) {
        e.preventDefault();
        props.app.commands.get(commandId)?.run();
      }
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
      copySelection,
      pasteSelection: (connected) => pasteFromClipboard(undefined, connected),
      cameraBookmark,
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
                  (node) => {
                    const drawn = sceneNodeTarget(renderer.getScene(), node);
                    return (
                      tab.store.doc.graphs[drawn.graphId]?.nodes[drawn.nodeId]
                        ?.mode ?? "active"
                    );
                  },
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
                (node) => node.node.region !== undefined,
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
            } else props.app.problems.report(tab.id, diagnostics);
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
      organize: async (mode) => {
        const tab = activeTab();
        if (!tab || isReadOnlyTab(tab)) return;
        const graphId = currentGraphId(tab);
        if (!acceptedScene(tab.store.doc, graphId)) return;
        const outcome = await dispatchGesture(tab, arrangementCommand(graphId, layoutFor(tab).plan(mode)));
        if (outcome.ok && activeTab() === tab && currentGraphId(tab) === graphId) fitView();
      },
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
      presetEntries: () => paletteEntries().filter((entry) => entry.preset !== undefined),
      presetPreview,
      blueprintEntries: () =>
        paletteEntries().filter((entry) => entry.kind === "blueprint" || entry.kind === "subgraph"),
      armBlueprintPlacement: (type, backendId) => {
        const tab = activeTab();
        const entry = paletteEntries().find(
          (candidate) =>
            (candidate.kind === "blueprint" || candidate.kind === "subgraph") && placementKey(candidate) === type,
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
      problemDisplay(line.diagnostic, tab.store.doc, reg, (type) =>
        props.app.removedNodeNote(tab, type),
      ),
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
      {singlePicture.menu()}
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
            if (
              !continuesAs(item.tab, tab) ||
              currentGraphId(tab) !== item.graphId
            )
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
                  canvasBounds={canvasClientRect()}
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
            compact={readOnlyRefusal(refusal.diagnostic)}
            balanced={refusal.input !== undefined}
            role={readOnlyRefusal(refusal.diagnostic) ? "status" : "alert"}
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
            ref={(element) => {
              productGeometry(element, () => ({ left: `${refusal.x}px`, top: `${refusal.y}px`, 'max-height': `${refusal.maxHeight}px` }));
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
      <Show when={machineMenu()} keyed>
        {(anchor) => <SubgraphMachineMenu app={props.app} anchor={anchor} close={() => setMachineMenu(undefined)} />}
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
      <For each={mountedMediaIds()}>
        {(id) => {
          const item = () => mediaPreviewById().get(id);
          const playbackScope = () => playbackScopeFor(id);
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
                  current.media.mime === "image/gif" ? containRect(current.preview, current.media) : current.preview,
                  editorViewport(),
                  canvasClientRect(),
                  current.paintScale,
                  current.media.kind === "video" && !current.loading ? panMargin() : 0,
                );
          };
          const covers = createMemo(() => nodeCovers(id), [], {
            equals: sameWorldRects,
          });
          return (
            <Show when={item() !== undefined && projected() !== undefined}>
              <Show
                when={!currentItem().loading && currentItem().media.mime !== "image/gif"}
                fallback={
                  <NodeOverlayRoot
                    class="node-media-overlay"
                    ownerId={id}
                    kind={currentItem().loading ? {} : { media: "image" }}
                    rect={projected()!}
                    canvasBounds={canvasClientRect()}
                    opacity={currentItem().opacity}
                    covers={covers()}
                  >
                    <NodeMediaWorld
                      rect={projected()!}
                      scale={editorViewport().scale * currentItem().paintScale}
                    >
                      <Show when={currentItem().loading} fallback={
                        <ProductImage src={currentItem().media.src} checker alt={message("preview.image")} />
                      }>
                        <ProductLoading label={currentItem().media.statusMessage ?? message("preview.loading")} />
                      </Show>
                    </NodeMediaWorld>
                  </NodeOverlayRoot>
                }
              >
                <Show
                  when={currentItem().media.kind === "model3d"}
                  fallback={
                    <NodeMediaOverlay
                      showAsset={props.showAsset}
                      ownerId={id}
                      connection={previewConnection()}
                      offscreen={!visibleMediaPreviewIds().includes(id)}
                      media={
                        currentItem().media as NodePreview & {
                          readonly kind: "video" | "audio";
                        }
                      }
                      rect={projected()!}
                      scale={editorViewport().scale * currentItem().paintScale}
                      opacity={currentItem().opacity}
                      canvas={canvasEl}
                      canvasBounds={canvasClientRect()}
                      covers={covers()}
                      videoPlayback={props.app.videoPlayback.for(
                        JSON.stringify([playbackScope(), currentItem().sourceKey]),
                        playbackScope(),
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
                            ? message("canvas.preview.fromEarlier")
                            : currentItem().media.state === "estimate"
                              ? message("canvas.preview.beforeRunning")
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
                      onTab={currentItem().media.src ? index => openMediaTab(id, index) : undefined}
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
                    canvasBounds={canvasClientRect()}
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
                    ? message("canvas.preview.fromEarlier")
                    : item()!.value.state === "estimate"
                      ? message("canvas.preview.beforeRunning")
                      : undefined
                }
                rect={projected()!}
                scale={editorViewport().scale * item()!.paintScale}
                opacity={item()!.opacity}
                canvasBounds={canvasClientRect()}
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
                  canvasBounds={canvasClientRect()}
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
      <For each={mountedEditorKeys()}>
        {(key) => {
          const item = () => editorSpaceByKey().get(key);
          const trimNavigation = () => {
            // The strip can still read navigation while its editor is being removed.
            const current = item();
            return current !== undefined && hostFocused() &&
              selectedNodeIds().has(current.nodeId) && wheelNavigationMode();
          };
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
            const scene = canvasRenderer?.getScene();
            const sceneNode = scene?.nodes.find(
              (node) => node.id === current.nodeId,
            );
            if (scene === undefined || sceneNode === undefined) return undefined;
            const drawn = sceneNodeTarget(scene, sceneNode);
            const owner = current.field.familyOwner;
            const target = {
              ...sceneValueTarget(tab.store.doc, scene, sceneNode, owner),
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
            return { tab, drawn, current, target, commit };
          };
          const [arrivingCurve, setArrivingCurve] = createSolidSignal<Json>();
          const comparisonFrames = createImageCompareFrames(props.app, () => {
            if (item()?.row.viewId !== "core.imageCompare") return;
            docTick();
            executions();
            comparisonCompilesChanged();
            backendsTick();
            tabTargets();
            const at = valueTarget();
            if (!at) return;
            // The outgoing editor can outlive its tab until the next scene lands.
            if (!key.startsWith(`${at.tab.id}:${currentGraphId(at.tab)}:${(viewInstancePath(at.tab) ?? []).join("/")}:`)) return;
            return { tab: at.tab, at: at.target, parts: at.current.field.parts,
              fromInputs: at.current.field.spec.options["fromInputs"] === true };
          });
          const arrivalKey = createMemo(() => {
            if (item()?.row.viewId !== "core.curve") return "";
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
              if (at === undefined) return;
              const abort = new AbortController();
              onCleanup(() => abort.abort());
              if (at.current.row.viewId === "core.curve" && at.current.wired) {
                void readEditorCurve(props.app, at.tab, at.target, abort.signal)
                  .then((value) => {
                    if (!abort.signal.aborted) setArrivingCurve(value);
                  })
                  .catch(() => undefined);
              }
            }),
          );
          const recorder = () => {
            backendsTick();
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
              `${at.tab.id}:${at.drawn.graphId}:${at.current.key}`,
              {
                upload: captureUpload(backend, "media/audio"),
                fetchBytes:
                  native === undefined
                    ? undefined
                    : async (clip, signal) =>
                        assetView(native, clip.digest)?.bytes(signal),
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
              watchMountChanges(connection, () =>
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
            backendsTick();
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
              upload: captureUpload(backend, "media/image"),
              fetchBytes:
                native === undefined
                  ? undefined
                  : async (frame: AssetRef, signal: AbortSignal) =>
                      assetView(native, frame.digest)?.bytes(signal),
              size: () => ({
                width: dimension("width"),
                height: dimension("height"),
              }),
              commit: (value: Json) => at.commit(value),
            };
          };
          const capture = (stop?: () => void) => {
            const at = valueTarget();
            if (!at) return;
            const backend = props.app.backendForTab(at.tab);
            return captureValue(backend.protocol === "dinkster" ? backend.connection : undefined, item()?.value, stop);
          };
          const model = createModelIdentity();
          const load3d = () => {
            backendsTick();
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
            const sourceKey = model.key(native, [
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
                      observe: model.observe(),
                      graphId: at.target.graphId,
                      instancePath: at.target.instancePath,
                      nodeId: at.target.nodeId,
                      parts,
                    },
                    signal,
                  ),
                upload: captureUpload(backend, "media/video"),
                commit: at.commit,
                setSection: (id: string, open: boolean) =>
                  void props.app.dispatchTo(at.tab, {
                    command: "view.setSectionCollapsed",
                    params: {
                      graphId: at.drawn.graphId,
                      nodeId: at.drawn.nodeId,
                      sectionId: `${at.current.row.valueKey}.${id}`,
                      collapsed: open ? false : null,
                    },
                  }),
              },
            };
          };
          const framesPicture = createFramesPicture(props.app, () => {
            docTick();
            executions();
            const at = valueTarget();
            if (
              !at ||
              at.current.row.viewId !== "core.videoFrames" ||
              !at.current.field.parts
            )
              return;
            const parts = at.current.field.parts;
            const graph = at.tab.store.doc.graphs[at.target.graphId];
            const node = graph?.nodes[at.target.nodeId];
            const schema =
              node && props.app.registryForTab(at.tab)?.resolve(node.type);
            const inputs =
              schema && node && graph
                ? elabInputsOf(
                    elaborateInterface(schema, node, buildGraphConnectivity(graph)(node.id), {
                      fileFacts: props.app.backendForTab(at.tab).fileFacts
                        .displayRead,
                      inputFacts: (path) =>
                        props.app.compilePreviews.inputFactsForTab(
                          at.tab,
                          at.target,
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
            const address = { graphId: at.target.graphId, instancePath: at.target.instancePath, nodeId: at.target.nodeId, parts, edit };
            return { tab: at.tab, address };
          });
          const compare = () => {
            const at = valueTarget();
            if (
              at === undefined ||
              at.current.row.viewId !== "core.imageCompare"
            )
              return undefined;
            return {
              owner: JSON.stringify([
                at.tab.id,
                at.tab.store.doc.lineage,
                viewInstancePath(at.tab),
                at.target,
              ]),
              ...comparisonFrames(),
            };
          };
          const [pictureSource, setPictureSource] = createSolidSignal<
            MediaPictureSource & { owner: string }
          >();
          const audioTrim = () => item()?.row.viewId === "core.trim" && item()?.field.spec.options?.["audio"] === true;
          const trimAudio = createTrimAudioSource(props.app, () => {
            if (!audioTrim()) return undefined;
            docTick();
            executions();
            const target = valueTarget();
            const inputId = target?.current.field.parts?.reads["audio"];
            return target && inputId ? { tab: target.tab, at: { ...target.target, inputId } } : undefined;
          });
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
              JSON.stringify(["editor", pictureOwner()]),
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
            const execution = props.app.executionForTab(at.tab);
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            const own = producerValue(
              props.app,
              at.tab,
              { kind: "producer", node: at.target.nodeId, output: "regions" },
              at.target,
              controller.signal,
              () =>
                execution?.artifact &&
                props.app.compileTab(at.tab, execution.artifact.scope),
            );
            if (own === undefined) return;
            const { values, query } = own;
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
            const resolve = props.app.registryForTab(at.tab)?.resolve;
            const walker =
              resolve === undefined
                ? undefined
                : occurrenceWalker(at.tab.store.doc, resolve);
            const known: Record<string, Json> = {};
            const later: [
              string,
              Extract<PointsBeforeRun, { readonly producer: unknown }>["producer"],
            ][] = [];
            for (const part of ["points", "position"]) {
              const inputId =
                at.current.field.parts?.writes[part] ??
                at.current.field.parts?.reads[part];
              if (!walker || !inputId || !at.current.wiredParts.has(part))
                continue;
              const source = pointsBeforeRun(walker, {
                ...at.target,
                inputId,
              });
              if (source && "value" in source) known[part] = source.value;
              else if (source) later.push([part, source.producer]);
            }
            if (JSON.stringify(untrack(shapeWired)) !== JSON.stringify(known))
              setShapeWired(known);
            if (!later.length) return;
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            for (const [part, source] of later) {
              const produced = producerValue(
                props.app,
                at.tab,
                source,
                at.target,
                controller.signal,
              );
              if (produced === undefined) continue;
              const { values, query } = produced;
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
            if (!resolve || !inputId || backend.protocol !== "dinkster")
              return;
            const source = mediaBeforeRun(
              occurrenceWalker(at.tab.store.doc, resolve),
              { ...at.target, inputId },
            );
            const owner = pictureOwner()!;
            const file = source && useAsset(backend.connection, source.asset.digest);
            const principal = backend.connection.principalGeneration.get();
            const project = activeProjectId();
            const thumbnailSource = (content: string) => JSON.stringify([
              owner, backend.id, principal, project, file?.key, content,
            ]);
            const runtime = !source
              ? props.app.executionForTab(at.tab)
              : undefined;
            const identity = JSON.stringify([
              owner,
              backend.id,
              principal,
              project,
              source && [file?.key, source.rendition, source.edits],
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
                    setPictureSource({ ...picture, owner, thumbnailSource: thumbnailSource(picture.thumbnailSource ?? picture.src) });
                })
                .catch(() => {
                  /* An expired input leaves the picture unknown. */
                });
              return;
            }
            if (!file) return;
            void backend.fileFacts.picture(source.asset.digest, pictureFactsMode(source.rendition, source.edits)).then((facts) => {
              if (request !== pictureRequest || !file.current()) return;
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
              const local = localVideoWindow(facts, media, source.edits);
              const duration =
                media.sourceTrim?.duration ?? (media.frames !== undefined && media.fps
                  ? media.frames.length / media.fps
                  : facts.duration);
              const url = file.url;
              const renditionUrl = editedMediaUrl(url, media);
              const picture: MediaPictureSource & { owner: string } = {
                owner,
                src: url,
                thumbnailSource: thumbnailSource(source.asset.digest),
                video: source.rendition === "video",
                media,
                ...(source.rendition === "video"
                  ? {
                      fallbackSrc: assetRenditionUrl(url, "video"),
                      local,
                      // Only the editor can trade sub-frame audio alignment for immediate playback.
                      editorClock: facts.unevenFrames === 0 && facts.startTime === 0 && facts.tickRate && facts.duration
                        && source.edits.every(edit => edit.kind === "trim" || edit.kind === "crop")
                        ? { ticks: facts.tickRate, duration: facts.duration, width: facts.width, height: facts.height }
                        : undefined,
                      // Native windows seek the original. Mapped windows seek the edited timeline.
                      file: {
                        ...fileVideoSource(local ? url : renditionUrl, source.asset.mediaType, file.transport, file.signal),
                        fallback: editedVideoSource(renditionUrl, file.transport).fallback,
                      },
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
                          signal: file.signal,
                          sampleKey: videoSampleKey(url, facts, media, source.edits),
                          ...(file.transport && { fetch: file.transport }),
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
                              watchMountChanges(backend.connection, refresh, refresh),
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
                        const { blob } = await fetchMediaBlob(renditionUrl, {
                          signal,
                          errorMessage: (status) =>
                            `Incoming video request failed (${status})`,
                        });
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
                          const decoded = await inspectMediaMetadata(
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
          // Preview arrivals refresh the editor without changing its input rules.
          // Keep only this mounted editor's last immutable node and declaration.
          let pictureInputs: {
            node: NodeData;
            schema: NodeSchema;
            inputs: ReturnType<typeof elabInputsOf>;
            states: readonly string[];
          } | undefined;
          const inputsFor = (schema: NodeSchema, node: NodeData) => {
            if (pictureInputs?.node !== node || pictureInputs.schema !== schema) {
              const elab = elaborateInterface(schema, node);
              pictureInputs = { node, schema, inputs: elabInputsOf(elab), states: elab.statePaths ?? [] };
            }
            return pictureInputs;
          };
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
            const shown = (key: string): Json | undefined => {
              if (!schema || !node) return undefined;
              const input = inputsFor(schema, node).inputs.find(
                (item) => valueKeyOf(item) === key,
              );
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
              const active = schema && node && inputsFor(schema, node);
              const input = active?.inputs.find((input) => input.spec.id === inputId);
              const state = inputId && active?.states.includes(inputId);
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
              choice: (id: string) => {
                const prefix = at.current.field.spec.options?.["videoEdits"] === true
                  ? id === "unit" && !at.current.field.spec.options["singleRange"] ? "trim." : id === "set_by" ? "crop." : ""
                  : "";
                return node?.dynamic?.[prefix + id]?.selected;
              },
              fixed,
              wireHint: (part: string) => {
                if (!at.current.wiredParts.has(part) || !schema || !node) return undefined;
                const input = inputsFor(schema, node).inputs.find(input => input.spec.id === row(part));
                return message("inNodeMedia.wired", { input: input?.spec.displayName ?? part.replaceAll("_", " ") });
              },
              refuse: (hint: string) => showGestureRefusal([diag("info", "command", "canvas.wiredControl", hint)]),
              wireColor: (part: string) => {
                if (!at.current.wiredParts.has(part) || !schema || !node)
                  return undefined;
                const input = inputsFor(schema, node).inputs.find(
                  (input) => input.spec.id === row(part),
                );
                return input
                  ? presentedType(defaultTokens, input.spec.type).color
                  : undefined;
              },
              preview: (
                values: Readonly<Record<string, number>> | undefined,
                label?: { part: string; text: string },
              ) => {
                const live = item();
                const inputId = label && live?.field.parts?.writes[label.part];
                const caption = inputId && label ? { inputId, text: label.text } : undefined;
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
                    shown === undefined && !caption
                      ? !previous.has(key)
                      : jsonSameValue(previous.get(key)?.values, shown ?? {}) &&
                        jsonSameValue(previous.get(key)?.label, caption)
                  )
                    return previous;
                  const next = new Map(previous);
                  if (shown === undefined && !caption) next.delete(key);
                  else
                    next.set(key, { nodeId: at.target.nodeId, values: shown ?? {}, ...(caption && { label: caption }) });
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
            const facts = {
              last_width: source.media.width,
              last_height: source.media.height,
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
                !continuesAs(at.tab, tab) ||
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
          const keepPicture = () => {
            if (item()?.row.viewId === "core.trim" || item()?.row.viewId === "core.crop") return true;
            if (item()?.row.viewId !== "core.imageCompare") return false;
            const { image_a, image_b } = comparisonFrames();
            return ![image_a, image_b].some((frames: readonly CompareFrame[]) => frames[0]?.audio);
          };
          return (
            <Show when={item() !== undefined && (projected() !== undefined || keepPicture())}>
              <NodeEditorSpaceOverlay
                item={item()!}
                rect={projected()}
                scale={editorViewport().scale * (item()!.paintScale ?? 1)}
                canvas={canvasEl}
                canvasBounds={canvasClientRect()}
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
                            value={capture(() => controller().stopPlaying())}
                            wired={item()?.wired === true}
                            readOnly={readOnly()}
                          />
                        )}
                      </Show>
                      <Show when={webcam()}>
                        {(ports) => (
                          <WebcamSpace
                            value={capture()}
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
                                app={props.app}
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
                            <Match when={audioTrim()}>
                              <AudioTrimSpace media={trimAudio()}
                                navigation={trimNavigation()}
                                field={at().field} choice={at().choice} fixed={at().fixed} wireColor={at().wireColor}
                                wireHint={at().wireHint} refuse={at().refuse}
                                commit={at().commit} preview={at().preview}
                                measured={(height) => {
                                  const current = item();
                                  if (current) measureEditorControls(current, height);
                                }} />
                            </Match>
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
                                    summarized={!!item() && paintedNodeFor(item()!.nodeId)?.layout.rows.some(
                                      row => row.kind === "section" && row.sectionId === "trim" && !!row.summary,
                                    ) === true}
                                    videoEdits={item()?.field.spec.options?.["videoEdits"] === true}
                                    singleRange={item()?.field.spec.options?.["singleRange"] === true}
                                    settleUnit={() => props.app.settleWorkflow(valueTarget()!.tab)}
                                    navigation={trimNavigation()}
                                    thumbnailCache={trimThumbnails}
                                    playback={editorPlayback()}
                                    field={at().field}
                                    choice={at().choice}
                                    fixed={at().fixed}
                                    wireColor={at().wireColor}
                                    wireHint={at().wireHint} refuse={at().refuse}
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
                                  wireHint={at().wireHint} refuse={at().refuse}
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
                      showAsset={props.showAsset}
                      picture={current().picture}
                      registerMenu={(open) => {
                        const id = current().id;
                        pictureMenus.set(id, open);
                        return () => { if (pictureMenus.get(id) === open) pictureMenus.delete(id); };
                      }}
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
                      canvasBounds={canvasClientRect()}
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
                        : { onOpen: () => setOutputViewerKey(key), onTab: () => openOutputTab(key) })}
                    />
                  )}
                </Show>
              )}
            </Show>
          );
        }}
      </For>
      {outputViewers()}
      <Show when={canvasListsShown()}>
        <div
          class="canvas-widget-a11y"
          role="group"
          aria-label={message("canvas.widgetControls")}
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
      <ModelProfileSuggestions app={props.app} tab={activeTab()} revision={docTick()} painted={id => paintedNodeOrder().includes(id) ? paintedNodeFor(id) : undefined} viewport={editorViewport()} />
      <Show when={ancestorPromotion()} keyed>
        {(promotion) => (
          <ProductConfirmationDialog
            title={message("boundaryPanel.promotion.title", {
              row: promotion.row,
              name: promotion.destination,
            })}
            testId="boundary-ancestor-dialog"
            intent="add"
            consequence={message("boundaryPanel.promotion.notice", { description: promotion.description ?? message("boundaryPanel.promotion.description"), consequence: promotion.consequence ?? message("boundaryPanel.promotion.consequence") })}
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
                          })}{" "}
                  {message(
                    f().sync === "in-sync"
                      ? "frozen.sync.inSync"
                      : f().sync === "diverged"
                        ? "frozen.sync.diverged"
                        : "frozen.sync.noLive",
                  )}
                </span>
                <Show when={f().schemasUnavailable}>
                  <span
                    class="frozen-schema-warning"
                    data-testid="frozen-schema-missing"
                  >
                    {message("canvas.schemasUnavailable")}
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
            tokens={paletteTokens()}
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
            presetPreview={presetPreview}
            typeDisplayNames={(registry() ?? keptRegistry())?.typeDisplayNames}
            typeAcceptance={(registry() ?? keptRegistry())?.resolve.typeAcceptance?.()}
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
              use:productGeometry={{ left: `${linkMenu.x}px`, top: `${linkMenu.y}px` }}
            >
              <div class="link-menu-heading">
                {wireDescription(
                  linkMenu.context,
                  (registry() ?? keptRegistry())?.typeDisplayNames,
                )}
              </div>
              <Show when={wireViewersEnabled() && wireTarget(linkMenu)} keyed>
                {_target => <>
                  <ProductButton variant="ghost" size="compact" onClick={() => {
                    const target = wireTarget(linkMenu);
                    if (!target?.valid()) return;
                    setLinkDoubleClickMenu(undefined);
                    setWireComparisonA(undefined);
                    setWireViewer({ a: target });
                  }}>{message('wireViewer.open')}</ProductButton>
                  <Show when={wireComparisonA()?.valid()}>
                    <ProductButton variant="ghost" size="compact" onClick={() => {
                      const target = wireTarget(linkMenu);
                      if (!target?.valid()) return;
                      setLinkDoubleClickMenu(undefined);
                      setWireViewer({ a: wireComparisonA()!, b: target });
                    }}>{message('wireViewer.compare')}</ProductButton>
                  </Show>
                </>}
              </Show>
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
                {message("canvas.addReroute")}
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
                  {message("canvas.insertNode")}
                </ProductButton>
              </Show>
            </div>
          </div>
        )}
      </Show>

      <Show when={wireComparisonA()} keyed>
        {target => <div class="temporary-wire-marker" data-testid="temporary-wire-a"
          use:productGeometry={{ left: `${target.point().x}px`, top: `${target.point().y}px` }}>
          <span>{message('wireViewer.sideA', { wire: target.label })}</span>
          <ProductButton size="compact" variant="ghost" onClick={dismissWireViewer}>{message('common.close')}</ProductButton>
        </div>}
      </Show>
      <Show when={wireViewer()} keyed>
        {viewer => <TemporaryWireViewer app={props.app} {...viewer} close={dismissWireViewer} compare={() => {
          setWireComparisonA(viewer.a);
          setWireViewer(undefined);
        }} />}
      </Show>
      <Show when={tidy()} keyed>
        {(preview) => <TidySpacing preview={preview} close={() => setTidy(undefined)} />}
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
                        props.app.modelDownloads.reviewModelDownload(
                          tab,
                          line.problem!.diagnostic,
                        );
                      else
                        props.app.modelDownloads.openModelStorage(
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

      {namePrompts()}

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
              return target.backend.connection.api.identity.secret(name);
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
              await target.backend.connection.api.identity.deleteSecret(name);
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
                !(await target.backend.connection.api.identity.secret(name)).set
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
              await target.backend.connection.api.identity.writeSecret(name, value, scope);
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
      {overlays()}
    </>
  );
}
