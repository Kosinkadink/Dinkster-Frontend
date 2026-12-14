/**
 * App state uses plain-TS state on core signals; Solid components subscribe
 * through the adapter. One backend connection, N document tabs, one shared
 * execution store. Execution -> tab routing goes through the artifact's
 * lineage id, NEVER "the active tab".
 */

import {
  BlueprintIcon,
  invalidatePageReads,
  retainPageValue,
  retainedPageValue,
  sharedPageRead,
} from "@dinkster/ui";
import { classifyLibraryChange } from "@dinkster/client";
import { gte, valid as validVersion } from "@renovatebot/pep440";
import { desktopSaveBridge } from "./desktop-bridge.js";
import {
  adjustmentKeys,
  adjustmentUndoReplay,
  adjustmentWiresSurvive,
  holdsRecorded,
  pathsOverlap,
} from "./adjustment-replay.js";
import { answerListCountValueEdits } from "./list-count-offers.js";
import { shapePairEdit } from "./shape-pair-edit.js";
import { regionsSwitchEdit } from "./regions-edit.js";
import {
  DUPLICATE_BOARD_NAME,
  DUPLICATE_WORKFLOW_NAME,
  lowestFreeName,
  savedDocumentNames,
} from "./document-names.js";
import {
  createLibraryErrorTracker,
  isLibraryPauseError,
  isLibraryPauseErrorText,
  type HomeRecovery,
} from "./home-recovery.js";
import {
  buildAssetMissing,
  installBuildAssetFailureListeners,
} from "./shell-route.js";
import {
  attachConnectionInvalidation,
  invalidateOnCompositionComplete,
  invalidateOnConnectionLifecycle,
  invalidateOnSchemaChanged,
  invalidateStoreDomains,
} from "./data-invalidation.js";
import {
  engineProvisionalNodesRead,
  engineSchemasRead,
} from "./engine-reads.js";
import {
  failureMessage,
  failureReason,
  ProjectNeedsCheckError,
  schemaLoadFailure,
  type SchemaFailureReason,
} from "./request-failure.js";
import { missingAssetText } from "./asset-browser/helpers.js";
import { createAppPageTabs } from "./app-page-tabs.js";
import type { ProductToastItem, ProductToastNotification } from "@dinkster/ui";
import Workflow from "lucide-solid/icons/workflow";
import { isPageTab, type PageTab } from "./page-tabs.js";
import type { PaletteEntry } from "./NodePalette.js";
import {
  BOARD_MAX_NAME,
  BOARD_MAX_EXTENT,
  BOARD_MIN_SIDE,
  type BoardCardSource,
  type ViewBookmark,
  type BoardRect,
  isDinksterRegionEntry,
  type DinksterGraphWire,
  CORE_VIRTUAL_NODE_KINDS,
  activeLocale,
  applyOps,
  asConnectionId,
  asLineageId,
  blueprintFromSubgraph,
  asNodeId,
  asPortId,
  asPromptId,
  uuidv4,
  boardMediaKindOf,
  canonicalJson,
  canonicalTypeIdOf,
  formatDate,
  regionOutputMetadataOf,
  automaticValuesOfJob,
  companionSourcesOf,
  supportsFormulaMirror,
  compile,
  documentResolver,
  coreCommandRegistry,
  ownJson,
  predictAllocatedId,
  initializeBoundaryViews,
  coreMenuContributions,
  createMenuRegistry,
  createTransactionBuilder,
  createReplacementRegistry,
  createSearchRegistry,
  createSignal,
  effectiveOccurrenceTopology,
  planClearUnusedSlots,
  type OccurrenceSolveOptions,
  resolveOccurrenceLinkEndpoint,
  effectiveTopologyDrivesPort,
  effectiveWidgetDefault,
  elaborateInterface,
  type ElaborateOptions,
  elabInputsOf,
  elabOutputsOf,
  buildGraphConnectivity,
  documentNodeResolver,
  detectFormat,
  diag,
  DocumentStore,
  createLocalSession,
  connectSharedSession,
  type HistorySnapshot,
  type HistorySnapshotRecord,
  type PreparedDocumentDispatch,
  type LinkEndpoint,
  type PatchOp,
  replayHistoryOps,
  jsonSameValue,
  invertOps,
  type DocumentSession,
  type SharedDocumentSession,
  type CollabSessionDescriptor,
  type SessionConflict,
  type SessionOp,
  type NumericCorrection,
  emptyGates,
  environmentDrift,
  executionKey,
  exposedKey,
  ExtensionHost,
  type ExtensionHostOptions,
  type ExtensionEditorKind,
  type EditorBinding,
  type ExtensionPanelContributionV1,
  type CanvasLayerContribution,
  type NodeDecorationContribution,
  type FrontendPrivilege,
  stampEnvironment,
  t,
  importLitegraphAsync,
  INCOMPLETE_IMPORT_EXT_KEY,
  type ImportLitegraphResult,
  type ComfyTranslation,
  isExecutionEvent,
  isIntegerWidgetValue,
  isValueDiagnostic,
  loadDocument,
  inputsOf,
  isPortEndpoint,
  nodeStatesFromDinksterJob,
  numericStepConstraints,
  outputsOf,
  occurrenceDynamicView,
  occurrenceKey,
  EMPTY_SUBGRAPH_DEFINITION,
  EMPTY_SUBGRAPH_VIEW,
  planFreshSubgraphCreate,
  parseOccurrenceKey,
  projectWorkspaceCompileArtifact,
  randomNumericValue,
  registerSchemaRules,
  attachReplacementRules,
  documentNeedsReplacementRules,
  litegraphNeedsReplacementRules,
  isImportRule,
  isSameTypeMigration,
  planReplacement,
  replacementInvocation,
  scanReplacements,
  stepNumericValue,
  defaultNumberProblems,
  storedNumberFixes,
  storedSaveTargetFixes,
  type StoredSaveTargetFix,
  storedRuleFixes,
  applyStoredProblemFixes,
  onEditParts,
  runSteps,
  type StoredNumberFix,
  type StoredProblemFix,
  type PressOutcome,
  type PressOptions,
  type StepPlace,
  subgraphDefIdOf,
  resetMenuContributions,
  schemaForEditorRole,
  scopeClosure,
  resolvePreviewPolicy,
  resolveImportedNodePacks,
  semanticHashOf,
  validateDocumentShape,
  type CommandInvocation,
  type CommandOutcome,
  type AssetRef,
  type CompileInput,
  type CompileResult,
  type ConnectionId,
  type ControllerInputProvenance,
  type ControllerInputSource,
  type ControllerNodeInputSource,
  inGoneMember,
  wiresFromNode,
  type ControllerMode,
  type Diagnostic,
  type DiagnosticAnchor,
  type ExecutionRef,
  type ExecutionScope,
  type JsonObject,
  type ScopeClosure,
  type Json,
  type LineageId,
  type FreshDefinitionInitializer,
  type NodeActivity,
  type NodeData,
  type NodeId,
  type NodeOutputSummary,
  type NodeProgress,
  type NodeSchema,
  type SchemaResolver,
  type Occurrence,
  type NormalizedEvent,
  type ReadonlySignal,
  type ReplacementRegistry,
  type ReplacementRule,
  type ReplacementScanItem,
  type RuntimeErrorDetail,
  type SelectorChoice,
  type GateState,
  type GraphDef,
  type Signal,
  type WorkflowDocument,
  type VirtualNodeKind,
  type WorkspaceCompileArtifact,
  type WidgetSpec,
  type Vec2,
  type CompileArtifact,
} from "@dinkster/core";
import { lookupAnswersOf, recordRunAnswers } from "./lookup-demand.js";
import { FileFacts } from "./file-facts.js";
import { pictureDescriptorFacts, videoInputFacts } from "./video-frames.js";
import { VideoPlaybackMemory, videoTiming } from "./video-preview.js";
import { editorInputSource } from "./in-node-editor-source.js";
import {
  DINKSTER_GRAPH_FEATURE_PLACEMENT,
  DinksterConnection,
  RequestFailure,
  EngineNotReadyError,
  SchemaVersionMismatchError,
  PackInstallError,
  ExecutionStore,
  createScopedClient,
  createLookupClient,
  type LookupClient,
  discoverBackend,
  hydrateDinksterTerminalExecution,
  noEngineOpen,
  reconcileDinksterExecutions,
  restartSupervisorEngine,
  requestWithDeadline,
  subscribeRequestFailures,
  type ConnectionStatus,
  type ModelDownloadJob,
  type ModelDownloadRequirement,
  type ExecutionState,
  type ExecutionSubmitter,
  type ExecutionStatus,
  type HistoryRunRecord,
  type LibraryRecord,
  type LibraryProject,
  type ProjectNeeds,
  type PackInstallPlan,
  type PackPreparationProgress,
  type BackendDiscovery,
  type DinksterSubmitResult,
  type DinksterValuesClient,
  type PreviewMode,
  type PrepareExecutionHydration,
  type CompatSkip,
  type PackInferenceUnavailable,
  type RefreshableScopedClient,
  type ReplacementProblem,
  type SchemaRegistry,
  type SupervisorProgress,
  type SupervisorStatus,
  type ValuePeekResult,
  type WorkerInfo,
} from "@dinkster/client";
import {
  createTextWidgetEditorExtensionRegistry,
  createWidgetRegistry,
  LiveEmbeddingAndLoraInventoryProvider,
  registerCoreWidgets,
  SchemaTextCompletionProvider,
  webcamKind,
  type TextWidgetEditorExtension,
} from "@dinkster/widgets";
import {
  BYPASSED_BADGE,
  buildScene,
  canvasGridLayer,
  CanvasRenderer,
  defaultTokens,
  MAX_SCALE,
  MIN_SCALE,
  MUTED_BADGE,
  type Model3dCameraState,
  type Model3dTransform,
  type Viewport,
} from "@dinkster/canvas";
import { canvasMeasures } from "./canvas-measures.js";
import { batch, createComponent } from "solid-js";
import {
  layoutGroups,
  moveTabToGroup,
  repairEditorLayout,
} from "./editor-layout.js";
import pkg from "../package.json";
import { WorkflowPersistenceCodec } from "./workflow-persistence-codec.js";
import {
  beginRecoveryCheckpoint,
  completeRecoveryCheckpoint,
  incompleteRecoveryDocuments,
  recoveryStorage,
  refreshRecoveryStorage,
  stageRefreshRecovery,
  subscribeRecoveryChanges,
  writeRecoveryStorage,
  type RecoveryStorage,
} from "./workflow-recovery-storage.js";
import {
  frameEditGeometry,
  commandGeometry,
  importedHelperGeometry,
} from "./command-geometry.js";
import { WorkflowCommandWorker } from "./workflow-command-worker.js";
import type {
  WorkflowCommandResult,
  WorkflowEditAnalysis,
} from "./workflow-command.js";
import {
  WORKFLOW_PRIORITY_COMPILES,
  WORKFLOW_PRIORITY_DISPLAYED_SCENE,
  WORKFLOW_PRIORITY_READERS,
  WorkflowThreadPool,
} from "./workflow-thread.js";
import { WorkflowViewWorker, type ViewRead } from "./workflow-view-worker.js";
import {
  usedSchemasForDocument,
  usedSchemasForMap,
} from "./workflow-worker-snapshot.js";
import {
  workflowReplacements,
  type WorkflowReplacementsInput,
  type WorkflowReplacements,
} from "./workflow-replacements.js";
import {
  workflowScenes,
  type WorkflowScenes,
  type WorkflowScenesInput,
} from "./workflow-scenes.js";
import { receiveWorkflowScenes } from "./workflow-scene-transfer.js";
import { isAvailabilityProblem } from "./availability-problems.js";
import {
  lastRunListCountChoices,
  lastRunListCounts,
  type LiveRecipeResult,
} from "./companion-display.js";
import {
  availabilityStands,
  fullScopeClosure,
  liveRecipe,
  type AvailabilityStandsInput,
  selectionExecutionScopes,
  type ComparisonCompileInput,
  type LiveRecipeInput,
  type SentLiveRecipe,
  type SelectionExecutionScopes,
  type SelectionScopesInput,
} from "./selection-execution-scopes.js";
export type { SelectionExecutionScopes } from "./selection-execution-scopes.js";
import type { WorkflowProblems } from "./workflow-problem-scan.js";
import {
  parsePersistenceJson,
  persistenceJson,
  persistenceValuePrepared,
  persistedWorkflowDigest,
  persistedWorkflowDocument,
  withPersistenceSources,
} from "./workflow-persistence-value.js";
import seedBasic from "../../core/fixtures/workflows/seed-basic.json";
import seedSubgraph from "../../core/fixtures/workflows/seed-subgraph.json";
import type { CanvasLens } from "./data-lens.js";
import { registerAppSettings } from "./app-settings.js";
import { runClock } from "./execution-activity.js";
import {
  ModelDownloadsController,
  type ModelDownloadState,
  type ModelDownloadTask,
} from "./model-downloads.js";
import {
  assetGuessCandidateToRef,
  installAssetConsent,
  type AssetConsentRequest,
  type ImportAssetReference,
} from "./dialog-requests.js";
import {
  decodePackLocaleCatalog,
  overlayPackLocales,
  preferredPackLocaleKeys,
  type PackLocaleCatalog,
} from "./pack-locales.js";
import {
  importAssetBasenamesForNames,
  importAssetDigestHintsForNames,
  isAbsoluteImportAssetPath,
  planImportAssetAutoresolution,
  type ImportAssetDigestHint,
} from "./import-asset-autoresolve.js";
import { createCoreLensRegistry } from "./lenses.js";
import {
  APP_EDITOR_KIND,
  EditorBindingRegistry,
  EditorRegistry,
  GLSL_EDITOR_KIND,
  GRAPH_EDITOR_KIND,
  isReadOnlyTab,
  type EditorBindingContext,
  type EditorKindDescriptor,
} from "./editors.js";
import { validFile3dAsset } from "./file3d-preview.js";
import {
  isAssetRef,
  savedAssetLocation,
  stampAssetLocations,
  workflowAssetOccurrences,
  workflowModelOccurrences,
  workflowDependencies,
  type AssetLocationHint,
  type WorkflowAssetOccurrence,
  type WorkflowDependencies,
  type WorkflowDependenciesInput,
  type WorkflowNamedAssetOccurrence,
} from "./workflow-asset-locations.js";
import { DockLayout } from "./dock-layout.js";
import { EditorSplitStore } from "./editor-split-store.js";
import { setPanelOpen } from "./panel-location.js";
import { PanelRegistry, type PanelDescriptor } from "./panels.js";
import {
  isObsoleteLayoutDiagnostic,
  isRepeatOutputTypeProblem,
  resolveNodeOccurrence,
} from "./problem-display.js";
import { problemWireRemoval } from "./problem-box.js";
import {
  listInputActions,
  listInputInsertion,
  listInputTarget,
  type ListInputRepair,
} from "./list-input-repairs.js";
import {
  extractInvocation,
  importedRepeatGeometry,
  repeatExtractInvocation,
} from "./subgraph-lifecycle.js";
import { ShellLayout } from "./shell-layout.js";
import {
  setSupervisorSocketOpen,
  subscribeSupervisorStatus,
} from "./shell-route.js";
import { applySupervisorProbe } from "./supervisor-poll.js";
import {
  CommandRegistry,
  KeybindingRegistry,
  SettingsRegistry,
  SETTINGS_STORAGE_KEY,
  type AppCommand,
} from "./settings.js";
import { createActionHost, type ButtonPlace } from "./button-presses.js";
import { ProblemFixes, problemFixKey } from "./problem-fixes.js";
import {
  RemoteTemplateCatalog,
  type RemoteTemplateDescriptor,
} from "./template-catalog.js";
import type { CatalogNode } from "./node-catalog.js";
import {
  activeProjectId,
  migrateBrowserProjects,
  scopedSharedName,
  scopedStorageKey,
} from "./projects.js";
import { classifyDroppedFile } from "./file-drop.js";
import { RecentDocuments, type RecentDocument } from "./recent-documents.js";
import {
  keepSchemas,
  keptRegistry,
  newerKeptTable,
  readKeptSchemas,
} from "./kept-schemas.js";
import {
  ExtensionEditorHost,
  HostUiContributionRegistry,
  HostUiProviderHost,
} from "./host-ui.js";
import { ExtensionWorld } from "./extension-world.js";
import { registerCoreWidgetEditors } from "./editors/widget-editors.js";
import { captureWebcamFrame, webcamError } from "./webcam.js";
import {
  EXECUTION_RESULTS_STORAGE_KEY,
  clearExecutionResultJobRef,
  clearExecutionResults,
  loadExecutionResults,
  persistedCompileProof,
  removeExecutionResult,
  saveExecutionResult,
  validListCountChoices,
  type ExecutionResultBackendIdentity,
  type PersistedExecutionResult,
} from "./execution-result-persistence.js";
import {
  COLLAB_SCOPE,
  httpCollabTransport,
  stableActorId,
  type CollabTransport,
} from "./collab.js";
import {
  BoardWorkspace,
  boardTakeValues,
  type BoardEntry,
  type BoardRecovery,
} from "./board-workspace.js";
import { boardSectionCards } from "./board-section.js";
import { inspectBoardMediaMetadata } from "./board-media.js";
import { buildParamRows } from "./app-view-rows.js";
import { installBoardPages } from "./BoardPage.js";
import {
  PresenceChannel,
  type LocalPresence,
  type PresenceRect,
} from "./collab-presence.js";
import {
  connectSharedWorkerSession,
  type SharedWorkerPortFactory,
} from "./shared-worker-connection.js";
import {
  SharedWorkerTabConnection,
  type WorkspaceWorkerPortFactory,
} from "./workspace-worker-connection.js";
import {
  decodeSavedWorkflow,
  type WorkspaceSavedWorkflow,
  type WorkspaceTabMutation,
  type WorkspaceTabRecord,
  type WorkspaceTabSnapshot,
} from "./workspace-worker-authority.js";
import { boundaryItems, boundaryOf } from "@dinkster/core";
import Library from "lucide-solid/icons/library";

export type RegionKind = "map" | "fold" | "while";

interface WorkspaceEventChannel {
  postMessage(message: unknown): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
  removeEventListener?(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
  close?(): void;
}

type WorkspaceExecutionMessage =
  | {
      readonly source: string;
      readonly kind: "event";
      readonly event: NormalizedEvent;
    }
  | {
      readonly source: string;
      readonly kind: "register";
      readonly ref: ExecutionRef;
      readonly artifact: WorkspaceCompileArtifact;
      readonly timestamp?: number;
      readonly jobRef?: string;
      readonly sourceDocument?: string;
      readonly workflowName?: string;
    };

interface WorkspaceRegistration {
  readonly ref: ExecutionRef;
  readonly artifact: WorkspaceCompileArtifact;
  readonly snapshot: WorkflowDocument;
  readonly revision: number;
  readonly scope: ExecutionScope;
  readonly schemaHash: string;
  readonly choices: readonly SelectorChoice[];
  readonly timestamp?: number;
  readonly jobRef?: string;
  readonly sourceDocument?: string;
  readonly workflowName?: string;
}

const workspaceRecord = (
  value: unknown,
): value is Readonly<Record<string, unknown>> => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const workspaceString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const workspaceNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const workspaceInteger = (value: unknown, minimum = 0): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;

const workspaceStrings = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) && value.every(workspaceString) ? value : undefined;

const workspaceTextStrings = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? value
    : undefined;

const workspaceOwnedRecord = (
  value: unknown,
): Readonly<Record<string, unknown>> | undefined => {
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined || encoded.length > 16_000_000) return undefined;
    const decoded: unknown = JSON.parse(encoded);
    if (!workspaceRecord(decoded)) return undefined;
    const pending: Array<{ value: unknown; depth: number }> = [
      { value: decoded, depth: 0 },
    ];
    let nodes = 0;
    while (pending.length > 0) {
      const next = pending.pop()!;
      nodes += 1;
      if (nodes > 1_000_000 || next.depth > 64) return undefined;
      if (next.value !== null && typeof next.value === "object") {
        for (const child of Array.isArray(next.value)
          ? next.value
          : Object.values(next.value as Record<string, unknown>)) {
          pending.push({ value: child, depth: next.depth + 1 });
        }
      }
    }
    return decoded;
  } catch {
    return undefined;
  }
};

const decodeWorkspaceExecutionRef = (
  value: unknown,
): ExecutionRef | undefined => {
  if (
    !workspaceRecord(value) ||
    !workspaceString(value["connection"]) ||
    !workspaceString(value["prompt"])
  ) {
    return undefined;
  }
  return {
    connection: asConnectionId(value["connection"]),
    prompt: asPromptId(value["prompt"]),
  };
};

const decodeWorkspaceOccurrence = (value: unknown): Occurrence | undefined => {
  if (!workspaceRecord(value) || !workspaceString(value["node"]))
    return undefined;
  const instancePath = workspaceStrings(value["instancePath"]);
  if (instancePath === undefined) return undefined;
  return {
    instancePath: instancePath.map(asNodeId),
    node: asNodeId(value["node"]),
  };
};

const decodeWorkspaceScope = (value: unknown): ExecutionScope | undefined => {
  if (!workspaceRecord(value)) return undefined;
  if (value["kind"] === "full") return { kind: "full" };
  if (value["kind"] !== "partial" || !Array.isArray(value["targets"]))
    return undefined;
  const targets = value["targets"].map(decodeWorkspaceOccurrence);
  if (targets.some((target) => target === undefined)) return undefined;
  return { kind: "partial", targets: targets as Occurrence[] };
};

const decodeWorkspaceChoices = (
  value: unknown,
): readonly SelectorChoice[] | undefined => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const keys = new Set<string>();
  const choices = value.flatMap((entry): SelectorChoice[] => {
    if (
      !workspaceRecord(entry) ||
      !workspaceString(entry["graph"]) ||
      !workspaceString(entry["selector"]) ||
      !workspaceString(entry["candidate"]) ||
      (entry["policy"] !== "fixed" && entry["policy"] !== "random")
    )
      return [];
    const key = JSON.stringify([entry["graph"], entry["selector"]]);
    if (keys.has(key)) return [];
    keys.add(key);
    return [
      {
        graph: entry["graph"],
        selector: entry["selector"],
        policy: entry["policy"],
        candidate: entry["candidate"],
      },
    ];
  });
  return choices.length === value.length ? choices : undefined;
};

const decodeWorkspaceRegistration = (
  value: Readonly<Record<string, unknown>>,
  isVirtualType: (type: string) => boolean,
): WorkspaceRegistration | undefined => {
  const ref = decodeWorkspaceExecutionRef(value["ref"]);
  const rawArtifact = workspaceOwnedRecord(value["artifact"]);
  const timestamp = value["timestamp"];
  const jobRef = value["jobRef"];
  const sourceDocument = value["sourceDocument"];
  const workflowName = value["workflowName"];
  if (
    ref === undefined ||
    rawArtifact === undefined ||
    (timestamp !== undefined && !workspaceNumber(timestamp)) ||
    (jobRef !== undefined && !workspaceString(jobRef)) ||
    (sourceDocument !== undefined && !workspaceString(sourceDocument)) ||
    (workflowName !== undefined && !workspaceString(workflowName)) ||
    !workspaceInteger(rawArtifact["revision"]) ||
    !workspaceString(rawArtifact["connection"]) ||
    rawArtifact["connection"] !== ref.connection ||
    !workspaceString(rawArtifact["schemaHash"]) ||
    !workspaceString(rawArtifact["semanticHash"]) ||
    !workspaceRecord(rawArtifact["prompt"]) ||
    !workspaceRecord(rawArtifact["provenance"]) ||
    !Array.isArray(rawArtifact["diagnostics"])
  )
    return undefined;
  const scope = decodeWorkspaceScope(rawArtifact["scope"]);
  const choices = decodeWorkspaceChoices(rawArtifact["choices"]);
  if (
    scope === undefined ||
    choices === undefined ||
    !validListCountChoices(rawArtifact["listCountChoices"]) ||
    validateDocumentShape(rawArtifact["snapshot"]).length > 0
  )
    return undefined;
  const snapshot = rawArtifact["snapshot"] as WorkflowDocument;
  if (rawArtifact["semanticHash"] !== semanticHashOf(snapshot, isVirtualType))
    return undefined;
  const artifact = projectWorkspaceCompileArtifact(
    rawArtifact as unknown as CompileArtifact,
  );
  return {
    ref,
    artifact,
    snapshot,
    revision: rawArtifact["revision"],
    scope,
    schemaHash: rawArtifact["schemaHash"],
    choices,
    ...(timestamp === undefined ? {} : { timestamp }),
    ...(jobRef === undefined ? {} : { jobRef }),
    ...(sourceDocument === undefined ? {} : { sourceDocument }),
    ...(workflowName === undefined ? {} : { workflowName }),
  };
};

const decodeWorkspaceOutputSummary = (
  value: unknown,
): NodeOutputSummary | undefined => {
  if (!workspaceRecord(value) || !workspaceString(value["typeId"]))
    return undefined;
  const length = value["length"];
  if (length !== undefined && !workspaceInteger(length)) return undefined;
  const inline = value["value"];
  if (
    inline !== undefined &&
    typeof inline !== "string" &&
    typeof inline !== "boolean" &&
    !workspaceNumber(inline)
  )
    return undefined;
  const meta =
    value["typeId"] === "REGION"
      ? regionOutputMetadataOf(value["meta"])
      : undefined;
  return {
    typeId: value["typeId"],
    ...(length === undefined ? {} : { length }),
    ...(inline === undefined ? {} : { value: inline }),
    ...(meta === undefined ? {} : { meta }),
  };
};

const decodeWorkspaceNodeProgress = (
  value: unknown,
): NodeProgress | undefined => {
  if (!workspaceRecord(value)) return undefined;
  const state = value["state"];
  if (
    state !== "pending" &&
    state !== "running" &&
    state !== "cached" &&
    state !== "done" &&
    state !== "error" &&
    state !== "skipped"
  )
    return undefined;
  const executionArm = value["executionArm"];
  if (
    executionArm !== undefined &&
    executionArm !== "native" &&
    executionArm !== "comfyui"
  )
    return undefined;
  const provider = value["provider"];
  if (provider !== undefined && !workspaceString(provider)) return undefined;
  const pack = value["pack"];
  if (pack !== undefined && !workspaceString(pack)) return undefined;
  const worker = value["worker"];
  if (worker !== undefined && !workspaceString(worker)) return undefined;
  const progress = value["value"];
  const max = value["max"];
  if (progress !== undefined && !workspaceNumber(progress)) return undefined;
  if (max !== undefined && !workspaceNumber(max)) return undefined;
  const skipOrigin = value["skipOrigin"];
  const skipReason = value["skipReason"];
  if (skipOrigin !== undefined && !workspaceString(skipOrigin))
    return undefined;
  if (skipReason !== undefined && typeof skipReason !== "string")
    return undefined;
  const unmadeOutputs =
    value["unmadeOutputs"] === undefined
      ? undefined
      : workspaceStrings(value["unmadeOutputs"]);
  if (value["unmadeOutputs"] !== undefined && unmadeOutputs === undefined)
    return undefined;
  const rawOutputs = value["outputs"];
  let outputs: Readonly<Record<string, NodeOutputSummary>> | undefined;
  if (rawOutputs !== undefined) {
    if (!workspaceRecord(rawOutputs)) return undefined;
    const entries: Array<readonly [string, NodeOutputSummary]> = [];
    for (const [outputId, rawSummary] of Object.entries(rawOutputs)) {
      if (!workspaceString(outputId)) return undefined;
      const summary = decodeWorkspaceOutputSummary(rawSummary);
      if (summary === undefined) return undefined;
      entries.push([outputId, summary]);
    }
    outputs = Object.fromEntries(entries);
  }
  return {
    state,
    ...(executionArm === undefined ? {} : { executionArm }),
    ...(provider === undefined ? {} : { provider }),
    ...(pack === undefined ? {} : { pack }),
    ...(worker === undefined ? {} : { worker }),
    ...(progress === undefined ? {} : { value: progress }),
    ...(max === undefined ? {} : { max }),
    ...(skipOrigin === undefined ? {} : { skipOrigin }),
    ...(skipReason === undefined ? {} : { skipReason }),
    ...(outputs === undefined ? {} : { outputs }),
    ...(unmadeOutputs === undefined ? {} : { unmadeOutputs }),
  };
};

const decodeWorkspaceNodeActivity = (
  value: unknown,
): NodeActivity | undefined => {
  if (!workspaceRecord(value) || !workspaceString(value["nodeId"]))
    return undefined;
  if (value["kind"] === "lazy_demand") {
    const requestedInputs = workspaceStrings(value["requestedInputs"]);
    const newInputs = workspaceStrings(value["newInputs"]);
    const demandedInputs = workspaceStrings(value["demandedInputs"]);
    const producerNodes = workspaceStrings(value["producerNodes"]);
    if (
      !workspaceInteger(value["round"]) ||
      (value["status"] !== "waiting" && value["status"] !== "ready") ||
      requestedInputs === undefined ||
      newInputs === undefined ||
      demandedInputs === undefined ||
      producerNodes === undefined
    )
      return undefined;
    return {
      kind: "lazy_demand",
      nodeId: value["nodeId"],
      round: value["round"],
      status: value["status"],
      requestedInputs,
      newInputs,
      demandedInputs,
      producerNodes,
    };
  }
  if (value["kind"] !== "cache_miss" || typeof value["reason"] !== "string")
    return undefined;
  const changedInputs =
    value["changedInputs"] === undefined
      ? undefined
      : workspaceStrings(value["changedInputs"]);
  const addedInputs =
    value["addedInputs"] === undefined
      ? undefined
      : workspaceStrings(value["addedInputs"]);
  const removedInputs =
    value["removedInputs"] === undefined
      ? undefined
      : workspaceStrings(value["removedInputs"]);
  if (
    (value["changedInputs"] !== undefined && changedInputs === undefined) ||
    (value["addedInputs"] !== undefined && addedInputs === undefined) ||
    (value["removedInputs"] !== undefined && removedInputs === undefined)
  )
    return undefined;
  return {
    kind: "cache_miss",
    nodeId: value["nodeId"],
    reason: value["reason"],
    ...(changedInputs === undefined ? {} : { changedInputs }),
    ...(addedInputs === undefined ? {} : { addedInputs }),
    ...(removedInputs === undefined ? {} : { removedInputs }),
  };
};

const decodeWorkspaceRuntimeError = (
  value: unknown,
): RuntimeErrorDetail | undefined => {
  if (
    !workspaceRecord(value) ||
    !workspaceString(value["exceptionType"]) ||
    typeof value["exceptionMessage"] !== "string"
  )
    return undefined;
  const traceback = workspaceTextStrings(value["traceback"]);
  if (traceback === undefined) return undefined;
  const rawHints = value["hints"];
  let hints: RuntimeErrorDetail["hints"];
  if (rawHints !== undefined) {
    if (!Array.isArray(rawHints)) return undefined;
    const decoded = rawHints.flatMap((rawHint) => {
      if (
        !workspaceRecord(rawHint) ||
        !workspaceString(rawHint["code"]) ||
        typeof rawHint["message"] !== "string" ||
        (rawHint["suggestion"] !== undefined &&
          typeof rawHint["suggestion"] !== "string")
      )
        return [];
      return [
        {
          code: rawHint["code"],
          message: rawHint["message"],
          ...(rawHint["suggestion"] === undefined
            ? {}
            : { suggestion: rawHint["suggestion"] as string }),
        },
      ];
    });
    if (decoded.length !== rawHints.length) return undefined;
    hints = decoded;
  }
  const currentInputs = value["currentInputs"];
  const currentOutputs = value["currentOutputs"];
  if (currentInputs !== undefined && !workspaceRecord(currentInputs))
    return undefined;
  if (currentOutputs !== undefined && !Array.isArray(currentOutputs))
    return undefined;
  return {
    exceptionType: value["exceptionType"],
    exceptionMessage: value["exceptionMessage"],
    traceback,
    ...(hints === undefined ? {} : { hints }),
    ...(currentInputs === undefined ? {} : { currentInputs }),
    ...(currentOutputs === undefined ? {} : { currentOutputs }),
  };
};

/** Decode the unversioned same-origin channel before it reaches the execution store. */
const decodeWorkspaceExecutionEvent = (
  value: unknown,
): NormalizedEvent | undefined => {
  if (
    !workspaceRecord(value) ||
    !workspaceString(value["kind"]) ||
    !workspaceNumber(value["timestamp"])
  ) {
    return undefined;
  }
  const execution = decodeWorkspaceExecutionRef(value["execution"]);
  const timestamp = value["timestamp"];
  if (value["kind"] === "status") {
    if (
      !workspaceString(value["connection"]) ||
      (value["execution"] !== undefined && execution === undefined) ||
      (value["queueRemaining"] !== undefined &&
        !workspaceInteger(value["queueRemaining"]))
    )
      return undefined;
    return {
      kind: "status",
      connection: asConnectionId(value["connection"]),
      timestamp,
      ...(execution === undefined ? {} : { execution }),
      ...(value["queueRemaining"] === undefined
        ? {}
        : { queueRemaining: value["queueRemaining"] as number }),
    };
  }
  if (execution === undefined) return undefined;
  switch (value["kind"]) {
    case "started":
    case "interrupted":
    case "cancelled":
    case "completed":
      return { kind: value["kind"], execution, timestamp };
    case "regionExpanded": {
      const iterations = value["iterations"];
      const regionKind = value["regionKind"];
      const binding = value["binding"];
      if (
        !workspaceString(value["runtimeNodeId"]) ||
        (regionKind !== "map" &&
          regionKind !== "fold" &&
          regionKind !== "while" &&
          regionKind !== "repeat") ||
        (binding !== "zip" && binding !== "cross" && binding !== "broadcast") ||
        (iterations !== null && !workspaceInteger(iterations)) ||
        (regionKind !== "repeat" &&
          (regionKind === "while") !== (iterations === null))
      )
        return undefined;
      return {
        kind: "regionExpanded",
        execution,
        timestamp,
        runtimeNodeId: value["runtimeNodeId"],
        regionKind,
        binding,
        iterations,
      };
    }
    case "regionFinished":
      if (
        !workspaceString(value["runtimeNodeId"]) ||
        !workspaceInteger(value["iterations"])
      )
        return undefined;
      return {
        kind: "regionFinished",
        execution,
        timestamp,
        runtimeNodeId: value["runtimeNodeId"],
        iterations: value["iterations"],
        ...(typeof value["stoppedAtLimit"] === "boolean"
          ? { stoppedAtLimit: value["stoppedAtLimit"] }
          : {}),
      };
    case "regionIteration": {
      const state = value["state"];
      if (
        !workspaceString(value["runtimeNodeId"]) ||
        !workspaceInteger(value["iteration"]) ||
        (state !== "running" && state !== "completed")
      )
        return undefined;
      return {
        kind: "regionIteration",
        execution,
        timestamp,
        runtimeNodeId: value["runtimeNodeId"],
        iteration: value["iteration"],
        state,
      };
    }
    case "nodeStates": {
      if (
        !workspaceRecord(value["nodes"]) ||
        (value["snapshot"] !== undefined && value["snapshot"] !== true)
      )
        return undefined;
      const entries: Array<readonly [string, NodeProgress]> = [];
      for (const [nodeId, rawProgress] of Object.entries(value["nodes"])) {
        if (!workspaceString(nodeId)) return undefined;
        const progress = decodeWorkspaceNodeProgress(rawProgress);
        if (progress === undefined) return undefined;
        entries.push([nodeId, progress]);
      }
      return {
        kind: "nodeStates",
        execution,
        timestamp,
        nodes: Object.fromEntries(entries),
        ...(value["snapshot"] === true ? { snapshot: true } : {}),
      };
    }
    case "preview": {
      const payload = value["payload"];
      const payloadValid =
        (typeof Blob !== "undefined" && payload instanceof Blob) ||
        payload instanceof ArrayBuffer ||
        workspaceRecord(payload);
      if (
        !workspaceString(value["channel"]) ||
        !payloadValid ||
        (value["runtimeNodeId"] !== undefined &&
          !workspaceString(value["runtimeNodeId"])) ||
        (value["stream"] !== undefined && !workspaceString(value["stream"])) ||
        (value["frameIndex"] !== undefined &&
          !workspaceInteger(value["frameIndex"])) ||
        (value["frameCount"] !== undefined &&
          !workspaceInteger(value["frameCount"], 1)) ||
        (value["fps"] !== undefined &&
          (!workspaceNumber(value["fps"]) || value["fps"] <= 0))
      )
        return undefined;
      return {
        kind: "preview",
        execution,
        timestamp,
        channel: value["channel"],
        payload,
        ...(value["runtimeNodeId"] === undefined
          ? {}
          : { runtimeNodeId: value["runtimeNodeId"] as string }),
        ...(value["stream"] === undefined
          ? {}
          : { stream: value["stream"] as string }),
        ...(value["frameIndex"] === undefined
          ? {}
          : { frameIndex: value["frameIndex"] as number }),
        ...(value["frameCount"] === undefined
          ? {}
          : { frameCount: value["frameCount"] as number }),
        ...(value["fps"] === undefined ? {} : { fps: value["fps"] as number }),
      };
    }
    case "nodeOutput":
      if (
        !workspaceString(value["runtimeNodeId"]) ||
        !workspaceRecord(value["output"])
      )
        return undefined;
      return {
        kind: "nodeOutput",
        execution,
        timestamp,
        runtimeNodeId: value["runtimeNodeId"],
        output: value["output"],
      };
    case "node.event": {
      const payload = value["payload"];
      if (
        !workspaceString(value["name"]) ||
        (!(payload instanceof ArrayBuffer) && !workspaceRecord(payload)) ||
        (value["runtimeNodeId"] !== undefined &&
          !workspaceString(value["runtimeNodeId"]))
      )
        return undefined;
      return {
        kind: "node.event",
        execution,
        timestamp,
        name: value["name"],
        payload,
        ...(value["runtimeNodeId"] === undefined
          ? {}
          : { runtimeNodeId: value["runtimeNodeId"] as string }),
      };
    }
    case "activity": {
      const activity = decodeWorkspaceNodeActivity(value["activity"]);
      return activity === undefined
        ? undefined
        : { kind: "activity", execution, timestamp, activity };
    }
    case "valueDiagnostics": {
      const diagnostics = value["diagnostics"];
      if (!Array.isArray(diagnostics) || !diagnostics.every(isValueDiagnostic))
        return undefined;
      return { kind: "valueDiagnostics", execution, timestamp, diagnostics };
    }
    case "log":
      if (
        (value["level"] !== "info" && value["level"] !== "warning") ||
        typeof value["message"] !== "string" ||
        !workspaceInteger(value["seq"]) ||
        (value["runtimeNodeId"] !== undefined &&
          !workspaceString(value["runtimeNodeId"])) ||
        (value["emittedAt"] !== undefined &&
          !workspaceNumber(value["emittedAt"])) ||
        (value["origin"] !== undefined &&
          value["origin"] !== "stdout" &&
          value["origin"] !== "stderr" &&
          value["origin"] !== "logging" &&
          value["origin"] !== "capture") ||
        (value["logger"] !== undefined &&
          typeof value["logger"] !== "string") ||
        (value["code"] !== undefined && !workspaceString(value["code"])) ||
        (value["pythonLevel"] !== undefined &&
          typeof value["pythonLevel"] !== "string")
      )
        return undefined;
      return {
        kind: "log",
        execution,
        timestamp,
        level: value["level"],
        message: value["message"],
        seq: value["seq"],
        ...(value["code"] === undefined
          ? {}
          : { code: value["code"] as string }),
        ...(value["level"] === "info" && value["logOnly"] === true
          ? { logOnly: true as const }
          : {}),
        ...(value["runtimeNodeId"] === undefined
          ? {}
          : { runtimeNodeId: value["runtimeNodeId"] as string }),
        ...(value["emittedAt"] === undefined
          ? {}
          : { emittedAt: value["emittedAt"] as number }),
        ...(value["origin"] === undefined
          ? {}
          : {
              origin: value["origin"] as
                | "stdout"
                | "stderr"
                | "logging"
                | "capture",
            }),
        ...(value["logger"] === undefined
          ? {}
          : { logger: value["logger"] as string }),
        ...(value["pythonLevel"] === undefined
          ? {}
          : { pythonLevel: value["pythonLevel"] as string }),
      };
    case "error": {
      const detail = decodeWorkspaceRuntimeError(value["detail"]);
      if (
        detail === undefined ||
        (value["runtimeNodeId"] !== undefined &&
          !workspaceString(value["runtimeNodeId"]))
      )
        return undefined;
      return {
        kind: "error",
        execution,
        timestamp,
        detail,
        ...(value["runtimeNodeId"] === undefined
          ? {}
          : { runtimeNodeId: value["runtimeNodeId"] as string }),
      };
    }
    default:
      return undefined;
  }
};

const isMachineRefusal = (problem: Diagnostic, machine: string): boolean =>
  problem.code === "validation.machine-not-trusted" &&
  problem.data?.["machine"] === machine;

const randomWorkspaceId = (prefix: string): string => `${prefix}-${uuidv4()}`;

const sharedBackendClientId = (): string => {
  // Scoped per project: backend jobs and event sockets are keyed by this id,
  // so sharing it across projects would intermingle their execution state.
  const key = scopedStorageKey("dinkster.workspaceClientId");
  try {
    const existing = globalThis.localStorage?.getItem(key);
    if (existing) return existing;
    const created = randomWorkspaceId("dinkster");
    globalThis.localStorage?.setItem(key, created);
    return created;
  } catch {
    return randomWorkspaceId("dinkster");
  }
};

const REGION_DEFINITIONS: Readonly<
  Record<RegionKind, FreshDefinitionInitializer>
> = {
  map: {
    nodes: {
      n0: {
        id: "n0" as never,
        type: "dinkster.utilities.primitive_float",
        values: {},
      },
    },
    links: {},
    nets: {},
    reroutes: {},
    boundary: boundaryOf(
      [
        {
          id: "item" as never,
          displayName: "Item",
          binds: { kind: "port", node: "n0" as never, port: "value" as never },
        },
      ],
      [
        {
          id: "result" as never,
          displayName: "Result",
          binds: { kind: "port", node: "n0" as never, port: "FLOAT" as never },
        },
      ],
    ),
    nextOrdinal: 1,
  },
  fold: {
    nodes: {
      n0: {
        id: "n0" as never,
        type: "dinkster.utilities.math_expression",
        values: { expression: "a + b" },
        dynamic: { values: { members: ["a", "b"] } },
      },
      n1: {
        id: "n1" as never,
        type: "dinkster.utilities.primitive_int",
        values: {},
      },
      n2: {
        id: "n2" as never,
        type: "dinkster.utilities.primitive_int",
        values: {},
      },
    },
    links: {
      l3: {
        id: "l3" as never,
        from: { node: "n1" as never, port: "INT" as never },
        to: { node: "n0" as never, port: "values.a" as never },
      },
      l4: {
        id: "l4" as never,
        from: { node: "n2" as never, port: "INT" as never },
        to: { node: "n0" as never, port: "values.b" as never },
      },
    },
    nets: {},
    reroutes: {},
    boundary: boundaryOf(
      [
        {
          id: "item" as never,
          displayName: "Item",
          binds: { kind: "port", node: "n1" as never, port: "value" as never },
        },
        {
          id: "state" as never,
          displayName: "State",
          binds: { kind: "port", node: "n2" as never, port: "value" as never },
        },
      ],
      [
        {
          id: "result" as never,
          displayName: "Result",
          binds: { kind: "port", node: "n0" as never, port: "INT" as never },
        },
      ],
    ),
    nextOrdinal: 5,
  },
  while: {
    nodes: {
      n0: {
        id: "n0" as never,
        type: "dinkster.utilities.primitive_float",
        values: {},
      },
      n1: {
        id: "n1" as never,
        type: "dinkster.utilities.primitive_boolean",
        values: { value: false },
      },
    },
    links: {},
    nets: {},
    reroutes: {},
    boundary: boundaryOf(
      [
        {
          id: "state" as never,
          displayName: "State",
          binds: { kind: "port", node: "n0" as never, port: "value" as never },
        },
      ],
      [
        {
          id: "result" as never,
          displayName: "Result",
          binds: { kind: "port", node: "n0" as never, port: "FLOAT" as never },
        },
        {
          id: "continue" as never,
          displayName: "Continue",
          binds: {
            kind: "port",
            node: "n1" as never,
            port: "BOOLEAN" as never,
          },
        },
      ],
    ),
    nextOrdinal: 2,
  },
};

const REGION_VIEWS = {
  map: { nodes: { n0: { position: { x: 80, y: 80 } } } },
  fold: {
    nodes: {
      n0: { position: { x: 400, y: 80 } },
      n1: { position: { x: 80, y: 80 } },
      n2: { position: { x: 80, y: 260 } },
    },
  },
  while: {
    nodes: {
      n0: { position: { x: 80, y: 80 } },
      n1: { position: { x: 320, y: 80 } },
    },
  },
} as const;

const regionContract = (kind: RegionKind) =>
  kind === "map"
    ? { kind, elementPorts: ["item"] as readonly string[] }
    : kind === "fold"
      ? {
          kind,
          elementPorts: ["item"] as readonly string[],
          statePorts: ["state"] as readonly string[],
          outputRoles: {
            result: { kind: "state" as const, statePort: "state" },
          },
        }
      : {
          kind,
          statePorts: ["state"] as readonly string[],
          outputRoles: {
            result: { kind: "state" as const, statePort: "state" },
          },
          continueOutput: "continue",
          maxIterations: 100,
        };

const regionValues = (kind: RegionKind): JsonObject =>
  kind === "map"
    ? { item: [] }
    : kind === "fold"
      ? { item: [], state: 0 }
      : { state: 0 };

/** Reserved single-user library scope (backend contract: explicit, never absent). */
export const LIBRARY_SCOPE = "local";
/** Media type recorded on saved workflow documents (backend records it verbatim). */
export const WORKFLOW_MEDIA_TYPE = "application/x-dinkster-workflow+json";
/**
 * Label stamped on workflow library records. The list endpoint filters by
 * label (not mediaType), so this is the query-first browse key for the
 * Workflows collection - list-then-filter would break the paging contract.
 */
export const WORKFLOW_LABEL = "workflow";
/** Label stamped on saved blueprint records; search and the Library list by it. */
export const BLUEPRINT_LABEL = "blueprint";

/** Filesystem-safe stem used by local workflow downloads. */
export function workflowExportFilename(title: string): string {
  const stem = title
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/[. ]+$/g, "")
    .trim();
  return `${stem || "workflow"}.json`;
}

export type {
  AssetConsentRequest,
  ImportAssetReference,
} from "./dialog-requests.js";

function legacyAssetDigestHints(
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
interface ComparisonCompileEntry<Result> {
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

interface BoardAdvancementPlan {
  readonly apply: () => void;
  readonly dispose: () => void;
}

type AdvancementInputLocation = {
  readonly graphId: string;
  readonly nodeId: string;
  readonly inputId: string;
};

const advancementInputKey = (step: AdvancementInputLocation): string =>
  JSON.stringify([
    "graphs",
    step.graphId,
    "nodes",
    step.nodeId,
    "values",
    step.inputId,
  ]);

const controllerSourceLocation = (
  source: ControllerInputSource,
): AdvancementInputLocation => ({
  graphId: source.graph,
  nodeId: source.occurrence.node,
  inputId: source.valueKey,
});

const controllerStoredValue = (
  document: WorkflowDocument,
  location: AdvancementInputLocation,
): Json | undefined =>
  document.graphs[location.graphId]?.nodes[location.nodeId]?.values[
    location.inputId
  ];

const controllerInputKey = (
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
const controllerSemanticsKey = (input: ControllerInputProvenance): string =>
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

interface ControllerMutationState {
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
          widget?.widgetType !== "COMBO" ||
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
      widget?.widgetType !== "COMBO" ||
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

function effectiveControllerState(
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
    if (input.widget.widgetType === "COMBO") {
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
        (input.widget.widgetType !== "INT" || !isIntegerWidgetValue(current))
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
const LEGACY_BOOLEAN_TOKENS: ReadonlyMap<string, boolean> = new Map([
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

interface TabViewUpdate {
  readonly updatedAt: number;
  readonly sequence: number;
  readonly actorId: string;
}

interface TabGraphViewport extends Viewport {
  readonly update: TabViewUpdate;
}

interface SubmittedEditView {
  readonly stack: readonly string[];
  readonly path: readonly string[];
  readonly companions: readonly ((
    tab: Tab,
    invocation: CommandInvocation,
    after: WorkflowDocument,
  ) => CommandInvocation | undefined)[];
}

interface PendingEditRecovery {
  readonly tabId: string;
  readonly invocation: CommandInvocation;
  readonly stack: readonly string[];
  readonly path: readonly string[];
}

interface TabViewState {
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
  /** A private card editor follows its Board backend and runs, never an open source tab. */
  readonly boardCard?: { readonly entry: BoardEntry; readonly cardId: string };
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

const isSessionOnlyEditorKind = (kind: string): boolean =>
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

const SAVE_AS_UNAVAILABLE =
  "This workflow could not be saved under a new name. Try again.";
let newWorkflowOrdinal = 0;

/** Build a schema-independent document for New and native clean startup. */
function emptyWorkflowJson(): JsonObject {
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
const firstOccurrencePaths = (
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

const sameProblemIdentity = (a: OwnedDiagnostic, b: OwnedDiagnostic): boolean =>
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
const dedupedReportDiagnostics = (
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

/** This frontend build's version, recorded in environment stamps it writes. */
const FRONTEND_VERSION: string = (pkg as { version: string }).version;

const GATES_KEY = "dinkster.extensionGates";

function loadGates(): GateState {
  try {
    const raw = globalThis.localStorage?.getItem(GATES_KEY);
    if (!raw) return emptyGates;
    const parsed = JSON.parse(raw) as Partial<GateState>;
    const gates = {
      packs: parsed.packs ?? {},
      categories: {},
      contributions: parsed.contributions ?? {},
    };
    saveGates(gates);
    return gates;
  } catch {
    return emptyGates; // malformed/unavailable storage never blocks startup
  }
}

function saveGates(gates: GateState): void {
  try {
    globalThis.localStorage?.setItem(GATES_KEY, JSON.stringify(gates));
  } catch {
    // Storage unavailable (private mode, tests): gating still works in-session.
  }
}

// ---------------------------------------------------------------------------
// Open-tab persistence: a refresh must never lose working documents, saved
// or not. Live tabs (title + raw document bytes) and the active tab id are
// mirrored into browser storage on every mutation; frozen execution views
// are session-only (they are read-only projections of the execution store,
// which does not survive a refresh either). Versioned envelope: any parse
// failure or version mismatch falls back to the fixture seed tabs.
// ---------------------------------------------------------------------------

const TABS_KEY = "dinkster.openTabs";
const TABS_CANDIDATE_PREFIX = "dinkster.openTabsCandidate.";
const DOCUMENT_CANDIDATE_PREFIX = "dinkster.openTabsDocumentCandidate.";
const TAB_VIEW_PREFIX = "dinkster.tabView.";
const WORKSPACE_OPERATION_PREFIX = "dinkster.workspaceOperation.";
const WORKSPACE_PERSISTENCE_LOCK = "dinkster.openTabs.commit";

// Per-project storage/lock names, resolved lazily so the project scope set
// during bootstrap (before AppState construction) is what gets applied. The
// default project resolves to the unprefixed names above.
const tabsKey = (): string => scopedStorageKey(TABS_KEY);
const tabsCandidatePrefix = (): string =>
  scopedStorageKey(TABS_CANDIDATE_PREFIX);
const documentCandidatePrefix = (): string =>
  scopedStorageKey(DOCUMENT_CANDIDATE_PREFIX);
const workspaceOperationPrefix = (): string =>
  scopedStorageKey(WORKSPACE_OPERATION_PREFIX);
const workspacePersistenceLock = (): string =>
  scopedSharedName(WORKSPACE_PERSISTENCE_LOCK);

const LEGACY_TAB_VIEW_UPDATE: TabViewUpdate = {
  updatedAt: 0,
  sequence: 0,
  actorId: "",
};

function parseTabViewUpdate(value: unknown): TabViewUpdate | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const raw = value as {
    updatedAt?: unknown;
    sequence?: unknown;
    actorId?: unknown;
  };
  return Number.isSafeInteger(raw.updatedAt) &&
    (raw.updatedAt as number) >= 0 &&
    Number.isSafeInteger(raw.sequence) &&
    (raw.sequence as number) >= 0 &&
    typeof raw.actorId === "string"
    ? {
        updatedAt: raw.updatedAt as number,
        sequence: raw.sequence as number,
        actorId: raw.actorId,
      }
    : undefined;
}

function parseTabViewState(value: unknown): TabViewState | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const raw = value as {
    graphViewports?: unknown;
    appScroll?: unknown;
    appScrollTop?: unknown;
    appScrollUpdate?: unknown;
  };
  const graphViewports =
    raw.graphViewports !== null &&
    typeof raw.graphViewports === "object" &&
    !Array.isArray(raw.graphViewports)
      ? Object.fromEntries(
          Object.entries(raw.graphViewports).flatMap(([graphId, candidate]) => {
            if (
              graphId.length === 0 ||
              candidate === null ||
              typeof candidate !== "object" ||
              Array.isArray(candidate)
            )
              return [];
            const viewport = candidate as {
              x?: unknown;
              y?: unknown;
              scale?: unknown;
              update?: unknown;
            };
            return Number.isFinite(viewport.x) &&
              Number.isFinite(viewport.y) &&
              Number.isFinite(viewport.scale) &&
              (viewport.scale as number) >= MIN_SCALE &&
              (viewport.scale as number) <= MAX_SCALE
              ? [
                  [
                    graphId,
                    {
                      x: viewport.x as number,
                      y: viewport.y as number,
                      scale: viewport.scale as number,
                      update:
                        parseTabViewUpdate(viewport.update) ??
                        LEGACY_TAB_VIEW_UPDATE,
                    },
                  ],
                ]
              : [];
          }),
        )
      : {};
  const rawAppScroll =
    raw.appScroll !== null &&
    typeof raw.appScroll === "object" &&
    !Array.isArray(raw.appScroll)
      ? (raw.appScroll as { scrollTop?: unknown; update?: unknown })
      : undefined;
  const rawAppScrollTop = rawAppScroll?.scrollTop ?? raw.appScrollTop;
  const validAppScrollTop =
    Number.isFinite(rawAppScrollTop) && (rawAppScrollTop as number) >= 0;
  const appScrollTop = validAppScrollTop ? (rawAppScrollTop as number) : 0;
  const appScrollUpdate = validAppScrollTop
    ? (parseTabViewUpdate(rawAppScroll?.update) ??
      parseTabViewUpdate(raw.appScrollUpdate) ??
      (appScrollTop > 0 ? LEGACY_TAB_VIEW_UPDATE : undefined))
    : undefined;
  return Object.keys(graphViewports).length > 0 || appScrollUpdate !== undefined
    ? {
        graphViewports,
        ...(appScrollUpdate === undefined
          ? {}
          : {
              appScroll: { scrollTop: appScrollTop, update: appScrollUpdate },
            }),
      }
    : undefined;
}

function compareTabViewUpdates(
  left: TabViewUpdate,
  right: TabViewUpdate,
): number {
  // Time wins; sequence orders one window's same-tick writes and actor id breaks cross-window ties.
  if (left.updatedAt !== right.updatedAt)
    return left.updatedAt - right.updatedAt;
  if (left.actorId === right.actorId) return left.sequence - right.sequence;
  return left.actorId.localeCompare(right.actorId);
}

function mergeTabViewStates(
  left: TabViewState | undefined,
  right: TabViewState | undefined,
): TabViewState | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  const graphViewports = { ...left.graphViewports };
  for (const [graphId, viewport] of Object.entries(right.graphViewports)) {
    const current = graphViewports[graphId];
    if (
      current !== undefined &&
      compareTabViewUpdates(viewport.update, current.update) < 0
    )
      continue;
    graphViewports[graphId] = viewport;
  }
  let appScroll = left.appScroll;
  if (
    right.appScroll !== undefined &&
    (appScroll === undefined ||
      compareTabViewUpdates(right.appScroll.update, appScroll.update) >= 0)
  ) {
    appScroll = right.appScroll;
  }
  return {
    graphViewports,
    ...(appScroll === undefined ? {} : { appScroll }),
  };
}

function tabViewPrefix(tabId: string): string {
  return `${scopedStorageKey(TAB_VIEW_PREFIX)}${encodeURIComponent(tabId)}/`;
}

function readTabViewState(
  tabId: string,
  initial?: TabViewState,
): TabViewState | undefined {
  let state = initial;
  try {
    const storage = globalThis.localStorage;
    const prefix = tabViewPrefix(tabId);
    for (let index = 0; storage && index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      state = mergeTabViewStates(
        state,
        parseTabViewState(JSON.parse(storage.getItem(key) ?? "null")),
      );
    }
  } catch {
    // Browser-local positions are optional when storage is unavailable.
  }
  return state;
}

function tabViewStateForDocument(
  state: TabViewState | undefined,
  doc: unknown,
): TabViewState | undefined {
  if (state === undefined) return undefined;
  const graphs =
    doc !== null && typeof doc === "object" && !Array.isArray(doc)
      ? (doc as { graphs?: unknown }).graphs
      : undefined;
  const graphRecord =
    graphs !== null && typeof graphs === "object" && !Array.isArray(graphs)
      ? (graphs as Readonly<Record<string, unknown>>)
      : {};
  const graphViewports = Object.fromEntries(
    Object.entries(state.graphViewports).filter(([graphId]) =>
      Object.prototype.hasOwnProperty.call(graphRecord, graphId),
    ),
  );
  if (Object.keys(graphViewports).length === 0 && state.appScroll === undefined)
    return undefined;
  return {
    graphViewports,
    ...(state.appScroll === undefined ? {} : { appScroll: state.appScroll }),
  };
}

interface PersistedTabs {
  readonly v: 1;
  readonly active: string;
  readonly boards?: readonly {
    readonly id: string;
    readonly revision: number;
    readonly snapshot?: unknown;
  }[];
  readonly boardLayout?: {
    readonly revision: number;
    readonly order: readonly string[];
    readonly active: string;
  };
  readonly workspaceRevision?: number;
  readonly workspaceOperationWatermarks?: Readonly<Record<string, number>>;
  readonly documentCandidateStages?: Readonly<Record<string, string>>;
  readonly tabs: readonly {
    readonly title: string;
    readonly doc: unknown;
    readonly recoveredAt?: number;
    readonly recoveredFrom?: { readonly title: string; readonly time?: number };
    readonly importPending?: true;
    readonly documentRevision?: number;
    readonly documentDirty?: true;
    readonly unsaved?: boolean;
    readonly savedWorkflow?: WorkspaceSavedWorkflow;
    readonly savedWorkflowRevision?: number;
    readonly library?: {
      readonly recordId: string;
      readonly revision: number;
      readonly baseUrl: string;
    };
    /** Center-region editor kind; absent = graph (pre-2.4 snapshots). */
    readonly editorKind?: string;
    /** Browser-local editor position; never sent to the workspace authority. */
    readonly viewState?: TabViewState;
  }[];
}

function parsePersistedTabs(raw: string | null): PersistedTabs | undefined {
  try {
    if (!raw) return undefined;
    const parsed = parsePersistenceJson(raw) as Partial<PersistedTabs>;
    if (parsed.v !== 1 || !Array.isArray(parsed.tabs)) return undefined;
    return {
      v: 1,
      active: typeof parsed.active === "string" ? parsed.active : "",
      ...(Array.isArray(parsed.boards)
        ? {
            boards: parsed.boards.filter(
              (board) =>
                board !== null &&
                typeof board === "object" &&
                typeof board.id === "string" &&
                Number.isSafeInteger(board.revision) &&
                board.revision >= 0,
            ),
          }
        : {}),
      ...(parsed.boardLayout &&
      Number.isSafeInteger(parsed.boardLayout.revision) &&
      Array.isArray(parsed.boardLayout.order) &&
      parsed.boardLayout.order.every((id) => typeof id === "string") &&
      typeof parsed.boardLayout.active === "string"
        ? { boardLayout: parsed.boardLayout }
        : {}),
      ...(Number.isSafeInteger(parsed.workspaceRevision) &&
      parsed.workspaceRevision! >= 0
        ? { workspaceRevision: parsed.workspaceRevision }
        : {}),
      ...(parsed.documentCandidateStages !== null &&
      typeof parsed.documentCandidateStages === "object"
        ? {
            documentCandidateStages: Object.fromEntries(
              Object.entries(parsed.documentCandidateStages).filter(
                ([lineage, stageId]) =>
                  lineage.length > 0 &&
                  typeof stageId === "string" &&
                  stageId.length > 0,
              ),
            ),
          }
        : {}),
      ...(parsed.workspaceOperationWatermarks !== null &&
      typeof parsed.workspaceOperationWatermarks === "object"
        ? {
            workspaceOperationWatermarks: Object.fromEntries(
              Object.entries(parsed.workspaceOperationWatermarks).filter(
                ([actorId, sequence]) =>
                  actorId.length > 0 &&
                  Number.isSafeInteger(sequence) &&
                  sequence >= 0,
              ),
            ),
          }
        : {}),
      tabs: parsed.tabs
        .filter(
          (
            t,
          ): t is {
            title: string;
            doc: unknown;
            recoveredAt?: number;
            recoveredFrom?: PersistedTabs["tabs"][number]["recoveredFrom"];
            documentRevision?: unknown;
            documentDirty?: unknown;
            unsaved?: unknown;
            savedWorkflow?: unknown;
            savedWorkflowRevision?: number;
            library?: PersistedTabs["tabs"][number]["library"];
            editorKind?: unknown;
            viewState?: unknown;
          } =>
            typeof t === "object" &&
            t !== null &&
            typeof (t as { title?: unknown }).title === "string" &&
            t.importPending !== true,
        )
        .map((t) => {
          const viewState = parseTabViewState(t.viewState);
          return {
            title: t.title,
            doc: t.doc,
            ...(typeof t.recoveredAt === "number" &&
            Number.isFinite(t.recoveredAt)
              ? { recoveredAt: t.recoveredAt }
              : {}),
            ...(typeof t.recoveredFrom?.title === "string"
              ? {
                  recoveredFrom: {
                    title: t.recoveredFrom.title,
                    ...(typeof t.recoveredFrom.time === "number" &&
                    Number.isFinite(t.recoveredFrom.time)
                      ? { time: t.recoveredFrom.time }
                      : {}),
                  },
                }
              : {}),
            ...(decodeSavedWorkflow(t.savedWorkflow) === undefined
              ? {}
              : { savedWorkflow: decodeSavedWorkflow(t.savedWorkflow)! }),
            ...(Number.isSafeInteger(t.savedWorkflowRevision) &&
            t.savedWorkflowRevision! >= 0
              ? { savedWorkflowRevision: t.savedWorkflowRevision }
              : {}),
            ...(typeof t.documentRevision === "number" &&
            Number.isSafeInteger(t.documentRevision) &&
            t.documentRevision >= 0
              ? { documentRevision: t.documentRevision }
              : {}),
            ...(t.documentDirty === true
              ? { documentDirty: true as const }
              : {}),
            ...(typeof t.unsaved === "boolean" ? { unsaved: t.unsaved } : {}),
            ...(t.library !== null &&
            typeof t.library === "object" &&
            typeof t.library.recordId === "string" &&
            typeof t.library.baseUrl === "string" &&
            Number.isSafeInteger(t.library.revision) &&
            t.library.revision >= 0
              ? { library: t.library }
              : {}),
            ...(typeof t.editorKind === "string" &&
            t.editorKind.length > 0 &&
            !isSessionOnlyEditorKind(t.editorKind)
              ? { editorKind: t.editorKind }
              : {}),
            ...(viewState === undefined ? {} : { viewState }),
          };
        }),
    };
  } catch {
    return undefined; // corrupt/unavailable storage never blocks startup
  }
}

function persistedTabId(
  tab: PersistedTabs["tabs"][number],
): string | undefined {
  if (typeof tab.doc !== "object" || tab.doc === null) return undefined;
  const lineage = (tab.doc as { lineage?: unknown }).lineage;
  return typeof lineage === "string" && lineage.length > 0
    ? lineage
    : undefined;
}

function committedPersistedTab(
  tab: PersistedTabs["tabs"][number],
  documentRevision = tab.documentRevision ?? 0,
): PersistedTabs["tabs"][number] {
  const { documentDirty: _documentDirty, ...committed } = tab;
  return { ...committed, documentRevision };
}

interface PersistedDocumentCandidate {
  readonly v: 1;
  readonly stageId: string;
  readonly tab: PersistedTabs["tabs"][number];
}

function parsePersistedDocumentCandidate(
  raw: string | null,
): PersistedDocumentCandidate | undefined {
  try {
    if (!raw) return undefined;
    const parsed = parsePersistenceJson(
      raw,
    ) as Partial<PersistedDocumentCandidate>;
    if (
      parsed.v !== 1 ||
      typeof parsed.stageId !== "string" ||
      parsed.stageId.length === 0 ||
      typeof parsed.tab !== "object" ||
      parsed.tab === null
    )
      return undefined;
    const tab = parsePersistedTabs(
      persistenceJson({ v: 1, active: "", tabs: [parsed.tab] }),
    )?.tabs[0];
    if (!tab) return undefined;
    if (!persistedTabId(tab)) return undefined;
    return { v: 1, stageId: parsed.stageId, tab };
  } catch {
    return undefined;
  }
}

function mergePersistedTabs(
  states: readonly PersistedTabs[],
  documentCandidates: readonly PersistedDocumentCandidate[],
  membership?: PersistedTabs,
  incorporatesClosedCandidate?: (
    candidate: PersistedDocumentCandidate,
    workspace: PersistedTabs,
  ) => boolean,
): PersistedTabs | undefined {
  let workspace = membership;
  if (workspace === undefined)
    for (const state of states) {
      if (
        !workspace ||
        (state.workspaceRevision ?? 0) >= (workspace.workspaceRevision ?? 0)
      )
        workspace = state;
    }
  if (!workspace) return undefined;
  const boards = new Map<
    string,
    NonNullable<PersistedTabs["boards"]>[number]
  >();
  let boardLayout: PersistedTabs["boardLayout"];
  for (const state of states) {
    for (const board of state.boards ?? []) {
      if (board.revision >= (boards.get(board.id)?.revision ?? -1))
        boards.set(board.id, board);
    }
    if (
      state.boardLayout &&
      state.boardLayout.revision >= (boardLayout?.revision ?? -1)
    )
      boardLayout = state.boardLayout;
  }
  const documents = new Map<string, PersistedTabs["tabs"][number]>();
  const committedDocumentRevisions = new Map<string, number>();
  const pendingDocumentRevisions = new Map<string, number>();
  const savedWorkflows = new Map<string, PersistedTabs["tabs"][number]>();
  const viewStates = new Map<string, TabViewState>();
  for (const state of membership === undefined
    ? states
    : [...states, membership])
    for (const tab of state.tabs) {
      const id = persistedTabId(tab);
      if (!id) continue;
      if (state === states[0])
        committedDocumentRevisions.set(id, tab.documentRevision ?? 0);
      if (
        tab.savedWorkflow !== undefined &&
        (!savedWorkflows.has(id) ||
          (tab.savedWorkflowRevision ?? 0) >=
            (savedWorkflows.get(id)!.savedWorkflowRevision ?? 0))
      )
        savedWorkflows.set(id, tab);
      const mergedViewState = mergeTabViewStates(
        viewStates.get(id),
        tab.viewState,
      );
      if (mergedViewState !== undefined) viewStates.set(id, mergedViewState);
      const current = documents.get(id);
      if (!current) {
        if (tab.documentDirty === true)
          pendingDocumentRevisions.set(id, tab.documentRevision ?? 0);
        documents.set(
          id,
          committedPersistedTab(
            tab,
            (tab.documentRevision ?? 0) + (tab.documentDirty === true ? 1 : 0),
          ),
        );
        continue;
      }
      const incomingRevision = tab.documentRevision ?? 0;
      const currentRevision = current.documentRevision ?? 0;
      // Storage enumeration order does not make an older dirty snapshot newer.
      if (
        tab.documentDirty === true &&
        incomingRevision < (pendingDocumentRevisions.get(id) ?? -1)
      )
        continue;
      if (
        tab.documentDirty === true &&
        persistenceJson(tab.doc) !== persistenceJson(current.doc)
      ) {
        documents.set(id, committedPersistedTab(tab, currentRevision + 1));
        pendingDocumentRevisions.set(id, incomingRevision);
      } else if (
        incomingRevision > currentRevision ||
        (incomingRevision === currentRevision &&
          persistenceJson(tab.doc) === persistenceJson(current.doc))
      ) {
        documents.set(id, committedPersistedTab(tab));
        pendingDocumentRevisions.delete(id);
      }
    }
  const documentCandidateStages = {
    ...(states[0]?.documentCandidateStages ?? {}),
  };
  for (const candidate of documentCandidates) {
    const id = persistedTabId(candidate.tab);
    if (!id) continue;
    const alreadyCommitted = documentCandidateStages[id] === candidate.stageId;
    const current = documents.get(id);
    // A pagehide edit based on the committed stage is newer than that stage.
    // Replaying the stage is only needed for snapshots from an older base.
    const committedRevision = committedDocumentRevisions.get(id);
    if (
      alreadyCommitted &&
      committedRevision !== undefined &&
      (pendingDocumentRevisions.get(id) ?? -1) >= committedRevision
    )
      continue;
    if (!workspace.tabs.some((tab) => persistedTabId(tab) === id)) {
      // A late Close-owned stage contributes its identity, never tab membership.
      if (!incorporatesClosedCandidate?.(candidate, workspace)) continue;
    } else if (!current) continue;
    if (
      current &&
      persistenceJson(candidate.tab.doc) !== persistenceJson(current.doc)
    ) {
      // Older window snapshots can replay after this stage was committed.
      // Restore its document without counting the same stage as another edit.
      documents.set(
        id,
        committedPersistedTab(
          candidate.tab,
          Math.max(
            candidate.tab.documentRevision ?? 0,
            current.documentRevision ?? 0,
          ) + (alreadyCommitted ? 0 : 1),
        ),
      );
    }
    documentCandidateStages[id] = candidate.stageId;
  }
  return {
    ...workspace,
    ...(boards.size === 0 ? {} : { boards: [...boards.values()] }),
    ...(boardLayout === undefined ? {} : { boardLayout }),
    ...(Object.keys(documentCandidateStages).length > 0
      ? { documentCandidateStages }
      : {}),
    tabs: workspace.tabs.map((tab) => {
      const id = persistedTabId(tab);
      const document = id ? documents.get(id) : undefined;
      const saved = id ? savedWorkflows.get(id) : undefined;
      const {
        unsaved: _unsaved,
        library: _library,
        recoveredAt: _recoveredAt,
        recoveredFrom: _recoveredFrom,
        ...membershipTab
      } = tab;
      const mergedTab = document
        ? committedPersistedTab({
            ...membershipTab,
            doc: document.doc,
            ...(document.recoveredAt === undefined
              ? {}
              : { recoveredAt: document.recoveredAt }),
            ...(document.recoveredFrom === undefined
              ? {}
              : { recoveredFrom: document.recoveredFrom }),
            ...(document.unsaved === undefined
              ? {}
              : { unsaved: document.unsaved }),
            ...(document.library === undefined
              ? {}
              : { library: document.library }),
            ...(document.documentRevision === undefined
              ? {}
              : { documentRevision: document.documentRevision }),
          })
        : tab;
      const { viewState: _viewState, ...withoutViewState } = mergedTab;
      const viewState = id
        ? tabViewStateForDocument(viewStates.get(id), mergedTab.doc)
        : undefined;
      return {
        ...withoutViewState,
        ...(saved === undefined
          ? {}
          : {
              savedWorkflow: saved.savedWorkflow!,
              savedWorkflowRevision: saved.savedWorkflowRevision ?? 0,
              unsaved:
                saved.savedWorkflow?.sourceDigest !== undefined
                  ? saved.savedWorkflow.title !== mergedTab.title ||
                    saved.savedWorkflow.sourceDigest !==
                      persistedWorkflowDigest(mergedTab.doc)
                  : (document?.unsaved ?? true),
            }),
        ...(viewState === undefined ? {} : { viewState }),
      };
    }),
  };
}

function loadPersistedTabStates(storageKey = scopedStorageKey): {
  readonly states: readonly PersistedTabs[];
  readonly candidates: readonly {
    readonly key: string;
    readonly raw: string;
  }[];
  readonly documentCandidates: readonly PersistedDocumentCandidate[];
} {
  const states: PersistedTabs[] = [];
  const candidates: { key: string; raw: string }[] = [];
  const documentCandidates: PersistedDocumentCandidate[] = [];
  try {
    const storage = recoveryStorage(storageKey(TABS_KEY));
    if (!storage) return { states, candidates, documentCandidates };
    const canonical = parsePersistedTabs(storage.getItem(storageKey(TABS_KEY)));
    if (canonical) states.push(canonical);
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(storageKey(DOCUMENT_CANDIDATE_PREFIX))) {
        const candidate = parsePersistedDocumentCandidate(storage.getItem(key));
        if (
          candidate &&
          key ===
            `${storageKey(DOCUMENT_CANDIDATE_PREFIX)}${encodeURIComponent(persistedTabId(candidate.tab)!)}`
        ) {
          documentCandidates.push(candidate);
        }
        continue;
      }
      if (!key?.startsWith(storageKey(TABS_CANDIDATE_PREFIX))) continue;
      const raw = storage.getItem(key);
      const candidate = parsePersistedTabs(raw);
      if (!raw || !candidate) continue;
      candidates.push({ key, raw });
      states.push(candidate);
    }
  } catch {
    return { states, candidates, documentCandidates };
  }
  return { states, candidates, documentCandidates };
}

/** Count recoverable dirty tabs without opening an editor or changing its scope. */
export function projectUnsavedWorkflowCount(
  projectId: string,
  personId: string,
): number {
  const recovery = loadPersistedTabStates((key) =>
    scopedStorageKey(key, { projectId, personId }),
  );
  const persisted = mergePersistedTabs(
    recovery.states,
    recovery.documentCandidates,
  );
  const ids = new Set<string>();
  for (const entry of persisted?.tabs ?? []) {
    const document = persistedWorkflowDocument(entry.doc);
    if (
      document &&
      persisted?.tabs.find((tab) => persistedTabId(tab) === document.lineage)
        ?.unsaved !== false
    ) {
      ids.add(document.lineage);
    }
  }
  return ids.size;
}

function loadWorkspaceOperations(): readonly WorkspaceTabMutation[] {
  const operations: WorkspaceTabMutation[] = [];
  try {
    const storage = recoveryStorage(tabsKey());
    if (!storage) return operations;
    const recovery = loadPersistedTabStates();
    const recovered = mergePersistedTabs(
      recovery.states,
      recovery.documentCandidates,
    );
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(workspaceOperationPrefix())) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      const operation = JSON.parse(raw) as WorkspaceTabMutation & {
        importPending?: string[];
      };
      if (
        typeof operation.opId === "string" &&
        key === `${workspaceOperationPrefix()}${operation.opId}`
      ) {
        // A creation journal can precede deferred import replacements. It is
        // membership evidence, never a substitute for the completed workflow.
        if (
          operation.importPending?.some(
            (id) => !recovered?.tabs.some((tab) => persistedTabId(tab) === id),
          )
        )
          continue;
        operations.push({
          ...operation,
          additions: operation.additions.map((entry) => {
            if (!operation.importPending?.includes(entry.id)) return entry;
            const document = loadDocument(
              recovered!.tabs.find((tab) => persistedTabId(tab) === entry.id)!
                .doc,
            ).document;
            return document === undefined ? entry : { ...entry, document };
          }),
        });
      }
    }
  } catch {
    return [];
  }
  return orderWorkspaceOperations(operations);
}

export function orderWorkspaceOperations(
  operations: readonly WorkspaceTabMutation[],
): readonly WorkspaceTabMutation[] {
  return [...operations].sort((left, right) => {
    if (left.actorId === right.actorId) return left.sequence - right.sequence;
    return (
      left.baseRevision - right.baseRevision ||
      left.actorId.localeCompare(right.actorId)
    );
  });
}

function removeWorkspaceOperation(opId: string): void {
  try {
    recoveryStorage(tabsKey())?.removeItem(
      `${workspaceOperationPrefix()}${opId}`,
    );
  } catch {
    // A harmless replay remains if storage is unavailable during cleanup.
  }
}

function commitPersistedTabs(
  state: PersistedTabs | undefined,
  actorId: string,
  acknowledged: () => readonly {
    readonly opId: string;
    readonly revision: number;
  }[],
  stage: (
    key: string,
    value: object,
    documents: readonly {
      readonly document: WorkflowDocument;
      readonly revision: number;
    }[],
  ) => Promise<string | undefined>,
  onCommitted: (committed: PersistedTabs) => void,
  onRetired: (retired: readonly string[], committed: PersistedTabs) => void,
  incorporatesClosedCandidate: (
    candidate: PersistedDocumentCandidate,
    workspace: PersistedTabs,
  ) => boolean,
  queueCommit: (commit: () => Promise<void>) => void,
): void {
  const storage = recoveryStorage(tabsKey());
  if (!storage) return;
  const scope = tabsKey();
  const staging: Promise<unknown>[] = [];
  if (state !== undefined)
    try {
      // Document staging and retirement share the canonical commit lock.
      for (const tab of state.tabs) {
        const id = persistedTabId(tab);
        if (!id || tab.documentDirty !== true) continue;
        const candidate: PersistedDocumentCandidate = {
          v: 1,
          stageId: randomWorkspaceId("stage"),
          tab,
        };
        const document = persistedWorkflowDocument(tab.doc);
        if (!document) return;
        staging.push(
          stage(
            `${documentCandidatePrefix()}${encodeURIComponent(id)}`,
            candidate,
            [{ document, revision: tab.documentRevision ?? 0 }],
          ),
        );
      }
      // pagehide cannot await Web Locks, so leave a synchronous workspace recovery source too.
      const documents = state.tabs.map((tab) => ({
        document: persistedWorkflowDocument(tab.doc)!,
        revision: tab.documentRevision ?? 0,
      }));
      if (documents.some(({ document }) => !document)) return;
      // Preserve dirty documents if pagehide prevents the locked stage from running.
      staging.push(
        stage(`${tabsCandidatePrefix()}${actorId}`, state, documents),
      );
    } catch {
      return;
    }
  const commit = async (): Promise<void> => {
    try {
      if (tabsKey() !== scope || recoveryStorage(scope) !== storage) return;
      const loaded = loadPersistedTabStates();
      const merged = mergePersistedTabs(
        loaded.states,
        loaded.documentCandidates,
        undefined,
        incorporatesClosedCandidate,
      );
      if (!merged) return;
      const documents = merged.tabs.map((tab) => ({
        document: persistedWorkflowDocument(tab.doc)!,
        revision: tab.documentRevision ?? 0,
      }));
      if (documents.some(({ document }) => !document)) return;
      const operations = acknowledged()
        .filter(({ revision }) => revision <= (merged.workspaceRevision ?? 0))
        .map(({ opId }) => ({
          opId,
          raw: storage.getItem(`${workspaceOperationPrefix()}${opId}`),
        }));
      const admission = stage(tabsKey(), merged, documents);
      await admission
        .then(async (admitted) => {
          const cleanup = (): void => {
            if (tabsKey() !== scope || recoveryStorage(scope) !== storage)
              return;
            if (
              admitted === undefined ||
              storage.getItem(tabsKey()) !== admitted
            )
              return;
            onCommitted(merged);
            const retired = operations
              .filter(
                ({ opId, raw }) =>
                  storage.getItem(`${workspaceOperationPrefix()}${opId}`) ===
                  raw,
              )
              .map(({ opId }) => opId);
            for (const opId of retired) {
              const key = `${workspaceOperationPrefix()}${opId}`;
              removeWorkspaceOperation(opId);
            }
            for (const candidate of loaded.candidates) {
              const current = storage.getItem(candidate.key);
              if (current === candidate.raw) {
                storage.removeItem(candidate.key);
              }
            }
            onRetired(retired, merged);
          };
          cleanup();
          await refreshRecoveryStorage(storage);
        })
        .catch(() => undefined);
    } catch {
      // Storage unavailable/full: tabs still work in-session and journals remain.
    }
  };
  if (storage === globalThis.localStorage) queueCommit(commit);
  else
    void Promise.all(staging)
      .then(() => queueCommit(commit))
      .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Backend persistence: user-added backends survive a reload (URL, label,
// discovered protocol). The same-origin default is NEVER persisted - it is
// re-derived at startup (constructor + discovery), so a stale record can
// never shadow it. Versioned envelope like tabs; corrupt storage means
// "no extra backends", never a startup failure.
// ---------------------------------------------------------------------------

export const BACKENDS_KEY = "dinkster.backends";

/** Per-project backend list; the default project keeps the legacy key. */
const backendsKey = (): string => scopedStorageKey(BACKENDS_KEY);

/**
 * Canonicalize a backend address so aliases of the same server collide in
 * the duplicate check instead of becoming a second connection. In
 * particular an absolute URL naming THIS origin's root (e.g. the address
 * bar pasted back in) canonicalizes to '' - the same-origin default's base
 * URL - so it can never bypass the "default is never persisted" invariant.
 * Path-prefix backends ('/b2') and absolute URLs with a path stay distinct.
 */
export function canonicalBackendUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const sameOriginRoot =
        url.origin === globalThis.location?.origin &&
        (url.pathname === "" || url.pathname === "/") &&
        !url.search;
      if (sameOriginRoot) return "";
    } catch {
      // Unparseable: leave as typed; discovery will name the failure.
    }
  }
  return trimmed;
}

export interface PersistedBackend {
  readonly baseUrl: string;
  readonly label: string;
  readonly protocol: BackendProtocol;
}

interface PersistedBackends {
  readonly v: 1;
  readonly backends: readonly PersistedBackend[];
}

function decodePersistedBackends(
  raw: string | null,
): readonly PersistedBackend[] | undefined {
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedBackends>;
    if (parsed.v !== 1 || !Array.isArray(parsed.backends)) return undefined;
    return parsed.backends.filter(
      (b): b is PersistedBackend =>
        typeof b === "object" &&
        b !== null &&
        typeof (b as { baseUrl?: unknown }).baseUrl === "string" &&
        (b as { baseUrl?: unknown }).baseUrl !== "" &&
        typeof (b as { label?: unknown }).label === "string" &&
        (b as { protocol?: unknown }).protocol === "dinkster",
    );
  } catch {
    return undefined;
  }
}

function readPersistedBackends(): readonly PersistedBackend[] | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(backendsKey()) ?? null;
    return raw === null ? [] : decodePersistedBackends(raw);
  } catch {
    return undefined;
  }
}

function loadPersistedBackends(): readonly PersistedBackend[] {
  return readPersistedBackends() ?? []; // corrupt/unavailable storage never blocks startup
}

export interface BackendListRebase {
  readonly adds: readonly PersistedBackend[];
  readonly removes: readonly PersistedBackend[];
  readonly keeps: readonly PersistedBackend[];
}

/**
 * Derive one backend-list write as identity-stable operations. Storage events
 * provide both lists: `current` is oldValue and `incoming` is newValue. The
 * caller applies these operations to its LIVE list, so an edit made locally
 * after the other tab started its write is not mistaken for an external
 * removal. A kept identity deliberately retains this tab's runtime Backend.
 */
export function rebaseBackendLists(
  current: readonly PersistedBackend[],
  incoming: readonly PersistedBackend[],
): BackendListRebase {
  const currentIds = new Set(
    current.map((backend) => canonicalBackendUrl(backend.baseUrl)),
  );
  const incomingIds = new Set(
    incoming.map((backend) => canonicalBackendUrl(backend.baseUrl)),
  );
  return {
    adds: incoming.filter(
      (backend) => !currentIds.has(canonicalBackendUrl(backend.baseUrl)),
    ),
    removes: current.filter(
      (backend) => !incomingIds.has(canonicalBackendUrl(backend.baseUrl)),
    ),
    keeps: current.filter((backend) =>
      incomingIds.has(canonicalBackendUrl(backend.baseUrl)),
    ),
  };
}

function savePersistedBackends(backends: readonly PersistedBackend[]): void {
  try {
    globalThis.localStorage?.setItem(
      backendsKey(),
      JSON.stringify({ v: 1, backends } satisfies PersistedBackends),
    );
  } catch {
    // Storage unavailable/full: backends still work in-session.
  }
}

// ---------------------------------------------------------------------------
// Collab membership persistence: which shared sessions this browser's tabs
// were joined to, so a reload REJOINS instead of silently downgrading the
// tab to a local fork (docs/collaboration.md "Reload rejoin"). Only the
// membership (session id + where it lives + document lineage + tab title)
// persists - the
// authoritative document is the server's; the persisted TAB doc is merely
// the offline fallback when the session is gone or unreachable. Versioned
// envelope like tabs/backends; corrupt storage means "no memberships".
// ---------------------------------------------------------------------------

const COLLAB_SESSIONS_KEY = "dinkster.collabSessions";

/** Memberships describe a project's tabs, so they scope with the project. */
const collabSessionsKey = (): string => scopedStorageKey(COLLAB_SESSIONS_KEY);

export interface PersistedCollabMembership {
  readonly sessionId: string;
  readonly baseUrl: string;
  /**
   * The shared document's lineage = the id of the tab this membership
   * belongs to. Rejoin uses it to bind the membership to its RESTORED tab
   * up front (a membership whose tab was not restored is dropped, never
   * adopted into a fresh appended tab), and explicit close/replace of that
   * tab uses it to kill a still-pending record.
   */
  readonly documentId: string;
  readonly title: string;
}

interface PersistedCollabMemberships {
  readonly v: 1;
  readonly sessions: readonly PersistedCollabMembership[];
}

function loadPersistedCollabMemberships(): readonly PersistedCollabMembership[] {
  try {
    const raw = globalThis.localStorage?.getItem(collabSessionsKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<PersistedCollabMemberships>;
    if (parsed.v !== 1 || !Array.isArray(parsed.sessions)) return [];
    return parsed.sessions.filter(
      (s): s is PersistedCollabMembership =>
        typeof s === "object" &&
        s !== null &&
        typeof (s as { sessionId?: unknown }).sessionId === "string" &&
        (s as { sessionId: string }).sessionId !== "" &&
        typeof (s as { baseUrl?: unknown }).baseUrl === "string" &&
        typeof (s as { documentId?: unknown }).documentId === "string" &&
        (s as { documentId: string }).documentId !== "" &&
        typeof (s as { title?: unknown }).title === "string",
    );
  } catch {
    return []; // corrupt/unavailable storage never blocks startup
  }
}

function savePersistedCollabMemberships(
  sessions: readonly PersistedCollabMembership[],
): void {
  try {
    globalThis.localStorage?.setItem(
      collabSessionsKey(),
      JSON.stringify({ v: 1, sessions } satisfies PersistedCollabMemberships),
    );
  } catch {
    // Storage unavailable/full: sessions still work in-session.
  }
}

/** One membership identity: the same sessionId on two backends is two memberships. */
const collabMembershipKey = (baseUrl: string, sessionId: string): string =>
  `${baseUrl}\n${sessionId}`;

/**
 * Rejoin refusal: the restored tab a rejoin would replace was closed (or
 * replaced) while the probe/connect was in flight. Deliberately NOT a
 * transient failure - retrying would resurrect a tab the user just closed.
 */
class CollabRejoinTabGoneError extends Error {
  constructor() {
    super("the restored tab was closed before its shared session could rejoin");
  }
}

/**
 * Join refusal: the session settled closed/error during the join itself (a
 * session_closed frame buffered by the transport replays synchronously at
 * subscription). Definite, not transient - a rejoin hitting this must drop
 * its persisted record rather than retry a session that is gone for everyone.
 */
class CollabSessionEndedDuringJoinError extends Error {
  constructor() {
    super("the session ended while it was being joined");
  }
}

export type BackendProtocol = "dinkster";

export type WorkerCatalogState =
  | { readonly status: "unsupported" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly workers: readonly WorkerInfo[] }
  | { readonly status: "error"; readonly message: string };

interface BackendBase {
  readonly id: ConnectionId;
  readonly label: string;
  readonly baseUrl: string;
  readonly registry: Signal<SchemaRegistry | undefined>;
  /**
   * Built from the node table this browser kept from the backend's last
   * answer. Only the canvas draws from it, and only until `registry` is held;
   * nothing that needs the backend reads it.
   */
  readonly keptRegistry: Signal<SchemaRegistry | undefined>;
  readonly comfyTranslations: Signal<readonly ComfyTranslation[]>;
  readonly comfyTranslationsUnavailable: Signal<boolean>;
  readonly comfyTranslationsLoading: Signal<boolean>;
  /** Execution locations advertised by the current native server life. */
  readonly workerCatalog: Signal<WorkerCatalogState>;
  readonly templatesEnabled: Signal<boolean>;
  /** Current schema request state for truthful backend-management feedback. */
  readonly schemaState: Signal<
    | { readonly status: "idle" | "loading" | "waiting" | "ready" }
    | {
        readonly status: "error";
        readonly message: string;
        readonly reason?: SchemaFailureReason;
      }
  >;
  /**
   * The server's advisory replacement-rule diagnostics.
   * Fetched alongside the registry so the deprecation UX
   * can explain a rule that cannot plan against this environment.
   */
  readonly replacementProblems: Signal<readonly ReplacementProblem[]>;
  /** ComfyUI compatibility nodes omitted from the native catalog, with the
   * server's verbatim advisory reason. */
  readonly compatSkips: Signal<readonly CompatSkip[]>;
  /** Packs whose inference entries degraded (no native sampling worker was
   * live at composition). Always [] when no backend reports the surface. */
  readonly packInferenceUnavailable: Signal<
    readonly PackInferenceUnavailable[]
  >;
  /** Request the latest native advisory snapshot. */
  readonly refreshDiagnostics: () => void;
  readonly scopedClient: RefreshableScopedClient;
  /**
   * The one lookup client for this backend: every field, note, list and
   * button press asks declared lookups through it, so equal calls share one
   * answer. Its partition follows the held schema epoch.
   */
  readonly lookups: LookupClient;
  readonly fileFacts: FileFacts;
  /** Counts changes to what `lookups` holds, so views that show answers rebuild. */
  readonly lookupGeneration: Signal<number>;
  /** Clear remote-choice authority after a schema/server generation change. */
  readonly invalidateRemoteChoices: () => void;
  /**
   * Last /supervisor/status answer (native backends behind a supervisor).
   * undefined = no supervisor known (standalone dinkster-serve or not
   * probed yet). Drives the "Dinkster is starting" shell affordance instead of
   * a connection-failure render (supervisor Ask 1).
   */
  readonly supervisor: Signal<SupervisorStatus | undefined>;
  /**
   * Engine-level composition narration from /api/events
   * (composition_progress; cleared by composition_complete). Covers the
   * direct-to-engine deployment where no supervisor carries progress.
   */
  readonly composition: Signal<SupervisorProgress | undefined>;
  /** Tear down event/status subscriptions on removal. */
  readonly dispose: () => void;
}

/**
 * One backend, whole: connection, ITS schema registry (never merged with
 * other backends' - packs/versions differ per server), and ITS scoped client
 * (remote combos differ per server). Executions carry (connectionId, prompt),
 * so the shared ExecutionStore needs no per-backend partitioning.
 * Connections use the native schema, submission, and event contracts.
 */
export type Backend = BackendBase & {
  readonly protocol: "dinkster";
  readonly connection: DinksterConnection;
};

export interface ProjectPackInstallationReview {
  readonly installation: PackInstallPlan;
  readonly expiresAt: number;
  readonly affectedProjects: readonly LibraryProject[] | null;
  readonly scope?: "every-project" | "only-project";
}

export interface ProjectNeedsReview {
  readonly backend: Backend;
  readonly project: LibraryProject;
  readonly needs: ProjectNeeds & { readonly installed: ProjectNeeds["packs"] };
  readonly enable: readonly string[];
  readonly changes: ProjectNeeds["packs"];
  readonly requested?: ProjectNeeds["packs"];
  readonly errors: readonly string[];
  readonly unknownWorkflows: readonly {
    readonly name: string;
    readonly open: () => Promise<boolean>;
  }[];
  readonly current: () => boolean;
  /** Document and project ownership survives an expected registry replacement. */
  readonly owned: () => boolean;
}

/** Metadata availability is reported separately from transport connectivity. */
export function backendConnectionStatus(backend: Backend): ConnectionStatus {
  return backend.connection.status.get();
}

export function backendMetadataError(backend: Backend): string | undefined {
  const schema = backend.schemaState.get();
  if (schema.status === "error") return schema.message;
  return backend.protocol === "dinkster"
    ? backend.connection.mountError.get()
    : undefined;
}

export interface AppLogEntry {
  readonly timestamp: number;
  readonly severity: "info" | "warn" | "error";
  readonly source: string;
  readonly message: string;
}

const descriptorWithId = <T extends object>(
  id: string,
  descriptor: T,
): T & { readonly id: string } => {
  const copy = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(descriptor),
  );
  return Object.defineProperty(copy, "id", {
    configurable: true,
    enumerable: true,
    value: id,
  }) as T & { readonly id: string };
};

const readableRegionTemplateLayout = (
  document: WorkflowDocument,
): WorkflowDocument => {
  if (
    !Object.values(document.graphs).some((graph) =>
      Object.values(graph.nodes).some((node) => node.region !== undefined),
    )
  )
    return document;

  const graphViews = Object.fromEntries(
    Object.entries(document.graphs).map(([graphId, graph]) => {
      const nodeIds = Object.keys(graph.nodes);
      const successors = new Map(nodeIds.map((id) => [id, new Set<string>()]));
      const indegree = new Map(nodeIds.map((id) => [id, 0]));
      const connect = (from: string, to: string): void => {
        if (
          from === to ||
          !successors.has(from) ||
          !successors.has(to) ||
          successors.get(from)!.has(to)
        )
          return;
        successors.get(from)!.add(to);
        indegree.set(to, indegree.get(to)! + 1);
      };
      for (const link of Object.values(graph.links)) {
        if (isPortEndpoint(link.from) && isPortEndpoint(link.to))
          connect(link.from.node, link.to.node);
      }
      for (const net of Object.values(graph.nets)) {
        for (const sink of net.sinks) connect(net.source.node, sink.node);
      }

      const ranks = new Map(nodeIds.map((id) => [id, 0]));
      const queue = nodeIds.filter((id) => indegree.get(id) === 0);
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const id = queue[cursor]!;
        for (const next of successors.get(id)!) {
          ranks.set(next, Math.max(ranks.get(next)!, ranks.get(id)! + 1));
          indegree.set(next, indegree.get(next)! - 1);
          if (indegree.get(next) === 0) queue.push(next);
        }
      }

      const previous = document.view.graphs[graphId];
      const hasDependentGeometry =
        Object.keys(graph.reroutes).length > 0 ||
        Object.keys(previous?.reroutes ?? {}).length > 0 ||
        Object.keys(previous?.groups ?? {}).length > 0 ||
        previous?.boundary !== undefined;
      if (queue.length !== nodeIds.length || hasDependentGeometry) {
        return [graphId, previous ?? { nodes: {} }];
      }

      const rows = new Map<number, number>();
      const nodes = Object.fromEntries(
        nodeIds.map((id) => {
          const rank = ranks.get(id)!;
          const row = rows.get(rank) ?? 0;
          rows.set(rank, row + 1);
          return [
            id,
            {
              ...previous?.nodes[id],
              position: { x: 80 + rank * 520, y: 120 + row * 420 },
            },
          ];
        }),
      );
      return [graphId, { ...previous, nodes }];
    }),
  );
  return { ...document, view: { ...document.view, graphs: graphViews } };
};

/** A box off the screen, at a picture's size, for drawing a view that is not shown. */
function offscreenContainer(width: number, height: number): HTMLDivElement {
  const container = document.createElement("div");
  container.style.position = "fixed";
  container.style.left = "-100000px";
  container.style.top = "0";
  container.style.width = `${width}px`;
  container.style.height = `${height}px`;
  document.body.append(container);
  return container;
}

export class AppState {
  /** Default backend's connection (single-backend code path; always exists). */
  readonly connection: Backend["connection"];
  readonly store = new ExecutionStore();
  readonly videoPlayback = new VideoPlaybackMemory();
  readonly iterationSelections = createSignal<
    Readonly<Record<string, Readonly<Record<string, number>>>>
  >({});

  selectRegionIteration(
    execution: ExecutionState,
    runtimeId: string,
    index: number,
  ): void {
    this.iterationSelections.update((runs) => {
      const selected = { ...runs[execution.key] };
      const parts = runtimeId.split("/");
      for (const [depth, part] of parts.entries()) {
        const match = /\[(\d+)\]$/.exec(part);
        if (match === null) continue;
        const parent = [
          ...parts.slice(0, depth),
          part.slice(0, match.index),
        ].join("/");
        selected[parent] = Number(match[1]);
      }
      for (const id of Object.keys(selected)) {
        if (id.startsWith(`${runtimeId}[`)) delete selected[id];
      }
      selected[runtimeId] = index;
      return { ...runs, [execution.key]: selected };
    });
  }

  /** Default backend's scoped client. */
  readonly scopedClient: RefreshableScopedClient;
  /** UI-neutral live prompt inventory captured from the active tab's backend. */
  readonly liveEmbeddingAndLoraInventory: LiveEmbeddingAndLoraInventoryProvider;
  readonly widgetRegistry = createWidgetRegistry();
  readonly textEditorExtensionRegistry =
    createTextWidgetEditorExtensionRegistry();
  /** Shared registration points used by core UI and extension packs alike. */
  readonly settings = new SettingsRegistry(
    globalThis.localStorage,
    scopedStorageKey(SETTINGS_STORAGE_KEY),
  );
  readonly commands = new CommandRegistry();
  readonly keybindings = new KeybindingRegistry(this.settings, this.commands);
  readonly hostUiContributions = new HostUiContributionRegistry();
  /**
   * The open modal panel id ('' = none). Session-only view state,
   * deliberately NOT persisted: modals are decision flows (docs/shell.md
   * "What is a modal"), and reloading into a blocking dialog would be
   * hostile. An id whose panel unregisters or moves off 'modal' is CLEARED
   * (constructor subscription on panels.changed), never retained: unlike
   * persisted dock ids there is no value in keeping it, and retaining it
   * would silently resurrect the dialog when the panel re-registers.
   */
  readonly modalPanel = createSignal("");
  /**
   * Shell geometry and bar visibility, persisted per-browser via settings.
   * Assigned in the constructor AFTER the core canvas/features/tooltips
   * setting registrations so its `shell.layout.*` settings keep registering
   * last and the settings dialog still opens on the canvas category.
   */
  readonly shell: ShellLayout;
  /**
   * All tabbed dock zones: zone membership, tab order, active tab, and open
   * state, persisted as one validated setting. PanelRegistry keeps owning the
   * floating/window override, and panel-location.ts is the one move boundary
   * between the two.
   */
  readonly dock: DockLayout;
  /**
   * Center-region split layout (editor-layout.ts), persisted as one
   * validated, project-scoped setting. Passive here: the shell repairs it
   * against the open-tab list at every read, so tab open/close/restore code
   * stays split-blind.
   */
  readonly editorSplits: EditorSplitStore;
  /** Context-menu contributions; core registers through the same public API. */
  readonly menuRegistry = createMenuRegistry();
  readonly searchRegistry = createSearchRegistry();
  readonly searchOpen = createSignal(false);
  /** Incremented to open the top bar's layout menu from a command. */
  readonly layoutMenuRequests = createSignal(0);
  readonly searchCatalog = createSignal<readonly CatalogNode[]>([]);
  readonly searchCatalogRequests = createSignal(0);
  readonly nodeInstallRequest = createSignal<
    (CatalogNode & { readonly backendId: string }) | undefined
  >(undefined);
  readonly nodeCatalogSetupRequested = createSignal(false);
  readonly projectNeedsReview = createSignal<ProjectNeedsReview | undefined>(
    undefined,
  );
  readonly projectPackNotification = createSignal<
    { readonly message: string } | undefined
  >(undefined);
  readonly blueprintLibraryRequest = createSignal<object | undefined>(
    undefined,
  );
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
      readonly recheck: () => Promise<void>;
    }
  >();
  readonly projectPackInstallations = new Map<
    Backend,
    "applying" | "uncertain"
  >();
  /** Unacknowledged mutations survive closing the prompt until the installed node is observed. */
  readonly nodeInstallUncertain = new Map<string, string>();
  /** Node docs page requested by the canvas, palette, or F1 command. */
  readonly nodeHelpRequest = createSignal<NodeHelpRequest | undefined>(
    undefined,
  );
  /**
   * Pending request to focus the Execution log panel on one scene node's
   * runtime occurrences (bottom-badge popover "Open in Execution log"). The
   * token makes each request distinct so repeating the same node re-applies
   * the filter; the panel consumes the request after applying it so a
   * remount never replays a stale one.
   */
  readonly executionLogFocus = createSignal<
    | { readonly runtimeNodeIds: readonly string[]; readonly token: number }
    | undefined
  >(undefined);

  /**
   * Monotonic across the session, independent of the pending signal:
   * consuming a request must never let a later one reuse an earlier token,
   * or a mounted panel that remembers the applied token would ignore it.
   */
  private executionLogFocusToken = 0;

  /** Open the Execution log panel filtered to these runtime nodes' rows. */
  requestExecutionLogFocus(runtimeNodeIds: readonly string[]): void {
    this.executionLogFocus.set({
      runtimeNodeIds,
      token: ++this.executionLogFocusToken,
    });
    setPanelOpen(this.panels, this.dock, "logs", "bottom", true);
  }

  /** The panel applied this focus request; stop it from replaying. */
  consumeExecutionLogFocus(token: number): void {
    if (this.executionLogFocus.get()?.token === token)
      this.executionLogFocus.set(undefined);
  }
  readonly placementStatus = createSignal<string | undefined>(undefined);
  readonly toastNotifications = createSignal<readonly ProductToastItem[]>([]);
  private toastSequence = 0;
  readonly settingsOpenRequest = createSignal<
    { readonly category: string; readonly id: string } | undefined
  >(undefined);

  openSettings(request?: {
    readonly category: string;
    readonly id: string;
  }): void {
    this.settingsOpenRequest.set(request);
    if (
      this.pages
        .tabs()
        .some((tab) => isPageTab(tab) && tab.pageId === "settings")
    ) {
      this.modalPanel.set("");
      this.pages.open("settings");
    } else this.modalPanel.set("settings");
  }

  /** Settings / Machines with the keyboard on this machine's trust control; marking is left to the person. */
  openMachineTrust(machine: string): void {
    this.openSettings({ category: "machines", id: machine });
  }

  /**
   * The person trusted this engine's machine: the refusals that named it no
   * longer hold, and the engine checks again on the next Run.
   */
  machineTrusted(backend: Backend, machine: string): void {
    const refused = (problem: OwnedDiagnostic): boolean =>
      isMachineRefusal(problem, machine) &&
      this.tabs
        .get()
        .some(
          (tab) =>
            tab.id === problem.owner && this.backendForTab(tab) === backend,
        );
    this.problems.update((problems) =>
      problems.some(refused)
        ? problems.filter((problem) => !refused(problem))
        : problems,
    );
  }

  /**
   * Shell panels are descriptors (identity, placement, component), and the
   * shell renders from them. The built-in shell registers panel descriptors
   * at App setup.
   */
  readonly panels = new PanelRegistry();
  /**
   * Center-region editor kinds (editors.ts): the shell resolves the active
   * tab's editorKind here. Built-in editor kinds are registered in App.tsx.
   */
  readonly editors = new EditorRegistry();
  readonly editorBindings = new EditorBindingRegistry();
  readonly extensionToolbarPanels = createSignal<
    readonly ExtensionPanelContributionV1[]
  >([]);
  readonly canvasLayers = createSignal<readonly CanvasLayerContribution[]>([]);
  readonly nodeDecorations = createSignal<
    readonly NodeDecorationContribution[]
  >([]);
  private readonly nodeDecorationProblemOwners = new Map<string, symbol>();
  private readonly extensionEditorIds = new Set<string>();
  readonly frontendDoors = {
    widgetKind: (
      _id: string,
      kind: Parameters<typeof this.widgetRegistry.registerKind>[0],
    ): (() => void) => this.widgetRegistry.registerKind(kind),
    widgetView: (
      _id: string,
      view: Parameters<typeof this.widgetRegistry.registerView>[0],
    ): (() => void) => this.widgetRegistry.registerView(view),
    previewRenderer: (
      _id: string,
      renderer: Parameters<
        typeof this.widgetRegistry.registerPreviewRenderer
      >[0],
    ): (() => void) => this.widgetRegistry.registerPreviewRenderer(renderer),
    command: (id: string, command: Omit<AppCommand, "id">): (() => void) =>
      this.commands.register(descriptorWithId(id, command)),
    editor: (
      id: string,
      kind: Omit<EditorKindDescriptor, "id"> | ExtensionEditorKind,
    ): (() => void) =>
      "component" in kind
        ? this.editors.register(descriptorWithId(id, kind))
        : this.registerExtensionEditor({ ...kind, id }),
    editorBinding: (
      id: string,
      binding: Omit<EditorBinding, "id">,
    ): (() => void) => this.editorBindings.register({ ...binding, id }),
    panel: (
      id: string,
      panel:
        | Omit<PanelDescriptor, "id">
        | Omit<ExtensionPanelContributionV1, "id">,
    ): (() => void) =>
      "component" in panel
        ? this.panels.register(descriptorWithId(id, panel))
        : this.registerExtensionPanel({ ...panel, id }),
    canvasLayer: (
      id: string,
      layer: Omit<CanvasLayerContribution, "id">,
    ): (() => void) => {
      const contribution = Object.freeze({ ...layer, id });
      this.canvasLayers.update((layers) =>
        [...layers, contribution].sort(
          (left, right) =>
            (left.order ?? 0) - (right.order ?? 0) ||
            left.id.localeCompare(right.id),
        ),
      );
      this.extensionRevision.update((revision) => revision + 1);
      return () => {
        this.canvasLayers.update((layers) =>
          layers.filter((candidate) => candidate !== contribution),
        );
        this.extensionRevision.update((revision) => revision + 1);
      };
    },
    nodeDecoration: (
      id: string,
      decoration: Omit<NodeDecorationContribution, "id">,
    ): (() => void) => {
      const contribution = Object.freeze({ ...decoration, id });
      this.nodeDecorations.update((decorations) =>
        [...decorations, contribution].sort((left, right) =>
          left.id.localeCompare(right.id),
        ),
      );
      this.extensionRevision.update((revision) => revision + 1);
      return () => {
        this.nodeDecorations.update((decorations) =>
          decorations.filter((candidate) => candidate !== contribution),
        );
        const owner = this.nodeDecorationProblemOwners.get(id);
        if (owner !== undefined) {
          this.clearProblems(owner);
          this.nodeDecorationProblemOwners.delete(id);
        }
        this.extensionRevision.update((revision) => revision + 1);
      };
    },
  };
  /**
   * Pack frontend contributions and per-contribution gating: packs enumerate
   * features in a manifest, every feature is
   * individually toggleable, and disabling never touches the pack's NODES.
   * Gate overrides persist locally (browser storage), so a disabled panel
   * stays disabled across sessions.
   */
  readonly extensionRevision = createSignal(0);
  readonly virtualNodeKinds = new Map(
    CORE_VIRTUAL_NODE_KINDS.map((kind) => [kind.id, kind]),
  );
  virtualNodeSchema(type: string): NodeSchema | undefined {
    return this.virtualNodeKinds.get(type)?.schema;
  }
  private readonly virtualSchemaResolvers = new WeakMap<
    CompileInput["resolve"],
    CompileInput["resolve"]
  >();
  resolverWithVirtualNodes(
    fallback: CompileInput["resolve"],
  ): CompileInput["resolve"] {
    let resolver = this.virtualSchemaResolvers.get(fallback);
    if (resolver === undefined) {
      resolver = Object.assign(
        (type: string) => this.virtualNodeSchema(type) ?? fallback(type),
        {
          typeAcceptance: () => fallback.typeAcceptance?.(),
          forEditorRole: (role: string) =>
            schemaForEditorRole(
              [...this.virtualNodeKinds.values()].map((kind) => kind.schema),
              role,
            ) ?? fallback.forEditorRole?.(role),
        },
      );
      Object.defineProperty(resolver, "typeDisplayNames", {
        get: () => fallback.typeDisplayNames,
      });
      this.virtualSchemaResolvers.set(fallback, resolver);
    }
    return resolver;
  }
  private registerVirtualNode(kind: VirtualNodeKind): () => void {
    if (this.virtualNodeKinds.has(kind.id))
      throw new Error(`virtual node kind '${kind.id}' is already registered`);
    this.virtualNodeKinds.set(kind.id, kind);
    this.extensionRevision.update((revision) => revision + 1);
    return () => {
      if (this.virtualNodeKinds.get(kind.id) !== kind) return;
      this.virtualNodeKinds.delete(kind.id);
      this.extensionRevision.update((revision) => revision + 1);
    };
  }
  private readonly extensionTargets: ExtensionHostOptions<TextWidgetEditorExtension> =
    {
      changedSignal: this.extensionRevision,
      menus: this.menuRegistry,
      widgets: this.widgetRegistry,
      registerTextEditorExtension: (extension) =>
        this.textEditorExtensionRegistry.register(extension),
      registerSetting: (setting) => this.settings.register(setting),
      registerCommand: (command) =>
        this.frontendDoors.command(command.id, command),
      registerKeybinding: (binding) => this.keybindings.register(binding),
      registerHostUi: (id, slot, provider, order, title) =>
        this.hostUiContributions.register(id, slot, provider, order, title),
      invalidateHostUi: (id) => this.hostUiContributions.invalidate(id),
      registerSearchProvider: (provider) =>
        this.searchRegistry.register(provider),
      registerEditor: (kind) => this.frontendDoors.editor(kind.id, kind),
      registerEditorBinding: (binding) =>
        this.frontendDoors.editorBinding(binding.id, binding),
      registerPanel: (panel) => this.frontendDoors.panel(panel.id, panel),
      registerVirtualNode: (kind) => this.registerVirtualNode(kind),
      registerCanvasLayer: (layer) =>
        this.frontendDoors.canvasLayer(layer.id, layer),
      registerNodeDecoration: (contribution) =>
        this.frontendDoors.nodeDecoration(contribution.id, contribution),
      beginRegistryBatch: () => {
        const finishSettings = this.settings.beginBatch();
        const finishHostUi = this.hostUiContributions.beginBatch();
        const finishSearch = this.searchRegistry.beginBatch();
        return (commit) => {
          finishSearch(commit);
          finishHostUi(commit);
          finishSettings(commit);
        };
      },
      initialGates: loadGates(),
      onGatesChanged: saveGates,
    };
  private readonly localExtensions = new ExtensionHost(this.extensionTargets);
  private readonly extensionWorlds = new Map<
    ConnectionId,
    Map<string, ExtensionWorld>
  >();
  private readonly extensionWorldLoads = new WeakMap<
    ExtensionWorld,
    Promise<void>
  >();
  private readonly submissionWorlds = new Map<
    AbortController,
    {
      readonly tab: Tab | undefined;
      readonly world: ExtensionWorld | undefined;
    }
  >();
  private readonly deniedExtensionPrivileges: readonly FrontendPrivilege[];
  private selectedExtensionWorld: ExtensionWorld | undefined;

  get extensions(): ExtensionHost<TextWidgetEditorExtension> {
    return this.selectedExtensionWorld?.host ?? this.localExtensions;
  }

  private registerExtensionEditor(kind: ExtensionEditorKind): () => void {
    const owner = Symbol(`extension-editor:${kind.id}`);
    const app = this;
    const unregister = this.editors.register({
      id: kind.id,
      title: kind.title,
      component: (host) =>
        createComponent(ExtensionEditorHost, {
          owner,
          provider: kind.provider,
          surface: "editor",
          get data() {
            return {
              editor: kind.id,
              tabId: host?.tabId() ?? app.activeTabId.get() ?? null,
              focused: host?.focused() ?? true,
            };
          },
          commands: this.commands,
          replaceProblems: (problemOwner, diagnostics) =>
            this.replaceProblems(problemOwner, diagnostics),
          errorText: "Unable to render extension editor.",
        }),
    });
    this.extensionEditorIds.add(kind.id);
    return () => {
      this.extensionEditorIds.delete(kind.id);
      unregister();
    };
  }

  private registerExtensionPanel(
    panel: ExtensionPanelContributionV1,
  ): () => void {
    if (panel.slot === "toolbar.canvas") {
      this.extensionToolbarPanels.update((panels) =>
        [...panels, panel].sort(
          (left, right) =>
            (left.order ?? 0) - (right.order ?? 0) ||
            left.id.localeCompare(right.id),
        ),
      );
      return () =>
        this.extensionToolbarPanels.update((panels) =>
          panels.filter((candidate) => candidate !== panel),
        );
    }
    const placement =
      panel.slot === "sidebar.left"
        ? "dock"
        : panel.slot === "sidebar.right"
          ? "rail"
          : "bottom";
    const owner = Symbol(`extension-panel:${panel.id}`);
    return this.panels.register({
      id: panel.id,
      title: panel.title ?? panel.id.slice(panel.id.lastIndexOf(".") + 1),
      placement,
      allowedPlacements: [placement],
      order: panel.order ?? 0,
      component: () =>
        createComponent(HostUiProviderHost, {
          owner,
          provider: panel.provider,
          surface: "panel",
          data: { panel: panel.id, slot: panel.slot },
          commands: this.commands,
          replaceProblems: (problemOwner, diagnostics) =>
            this.replaceProblems(problemOwner, diagnostics),
          errorText: "Unable to render extension panel.",
        }),
    });
  }

  private async prepareExtensionWorld(
    backend: Pick<Backend, "id" | "baseUrl">,
    registry: SchemaRegistry,
  ): Promise<void> {
    const pair = registry.extensionSnapshotPair;
    if (pair === undefined || this.disposed) return;
    const connection = backend.id;
    let worlds = this.extensionWorlds.get(connection);
    const existing = worlds?.get(pair.digest);
    if (existing) return this.extensionWorldLoads.get(existing);
    const world = new ExtensionWorld(
      connection,
      pair.digest,
      { ...this.extensionTargets, initialGates: loadGates() },
      (diagnostic) => this.reportProblems(GLOBAL_PROBLEMS_OWNER, [diagnostic]),
    );
    if (worlds === undefined) {
      worlds = new Map();
      this.extensionWorlds.set(connection, worlds);
    }
    worlds.set(pair.digest, world);
    const loading = world.activate(
      pair.snapshot,
      backend.baseUrl,
      this.deniedExtensionPrivileges,
    );
    this.extensionWorldLoads.set(world, loading);
    try {
      await loading;
    } finally {
      this.extensionWorldLoads.delete(world);
    }
  }

  private pruneExtensionWorlds(): void {
    const retained = new Set<ExtensionWorld>();
    for (const { world } of this.submissionWorlds.values())
      if (world) retained.add(world);
    const retain = (
      connection: ConnectionId,
      registry: SchemaRegistry | undefined,
    ): void => {
      const digest = registry?.extensionSnapshotPair?.digest;
      const world =
        digest === undefined
          ? undefined
          : this.extensionWorlds.get(connection)?.get(digest);
      if (world) retained.add(world);
    };
    for (const backend of this.backends.get())
      retain(backend.id, backend.registry.get());
    for (const execution of this.store.executions.get().values())
      retain(
        execution.ref.connection,
        this.registryForExecution(execution.ref),
      );
    for (const tab of this.tabs.get())
      if (tab.readOnlyDocument)
        retain(tab.readOnlyDocument.backend.id, tab.readOnlyDocument.registry);
    for (const [connection, worlds] of this.extensionWorlds) {
      for (const [digest, world] of worlds) {
        if (
          retained.has(world) ||
          (this.backendFor(connection) && this.extensionWorldLoads.has(world))
        )
          continue;
        if (this.selectedExtensionWorld === world)
          this.selectedExtensionWorld = undefined;
        world.dispose();
        worlds.delete(digest);
      }
      if (worlds.size === 0) this.extensionWorlds.delete(connection);
    }
  }

  /** A posted submission can outlive its tab and transfer ownership to a run. */
  private retainSubmissionWorld(
    tab: Tab | undefined,
    artifact: CompileArtifact,
  ): {
    readonly signal: AbortSignal;
    readonly release: () => void;
    readonly markPosted: () => void;
  } {
    const registry = this.retainedRegistries.get(artifact);
    const digest = registry?.extensionSnapshotPair?.digest;
    const world =
      digest === undefined
        ? undefined
        : this.extensionWorlds.get(artifact.connection)?.get(digest);
    const controller = new AbortController();
    let posted = false;
    this.submissionWorlds.set(controller, { tab, world });
    const release = (): void => {
      if (!this.submissionWorlds.delete(controller)) return;
      controller.abort();
      this.pruneExtensionWorlds();
    };
    controller.signal.addEventListener(
      "abort",
      () => {
        if (!posted) release();
      },
      { once: true },
    );
    return {
      signal: controller.signal,
      release,
      markPosted: () => {
        posted = true;
      },
    };
  }

  private selectExtensionWorld(): void {
    const tab = this.activeTab();
    const registry = tab
      ? this.registryForTab(tab)
      : this.backends.get()[0]?.registry.get();
    const connection =
      tab?.execution?.connection ??
      (tab ? this.backendForTab(tab).id : this.backends.get()[0]?.id);
    const digest = registry?.extensionSnapshotPair?.digest;
    const next =
      connection && digest
        ? this.extensionWorlds.get(connection)?.get(digest)
        : undefined;
    if (next === this.selectedExtensionWorld) return;
    const finish = this.extensionTargets.beginRegistryBatch!();
    this.selectedExtensionWorld?.select(false);
    this.selectedExtensionWorld = next;
    try {
      next?.select(true);
    } catch (error) {
      this.selectedExtensionWorld = undefined;
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "extension",
          "extension.projection-failed",
          String(error),
        ),
      ]);
    } finally {
      finish(true);
      this.extensionRevision.update((value) => value + 1);
    }
  }
  /** Published by CanvasHost while mounted (see CanvasBridge). */
  readonly canvasBridge: Signal<CanvasBridge | undefined> = createSignal<
    CanvasBridge | undefined
  >(undefined);
  /** Bumped on every canvas selection change (panels re-read the bridge). */
  readonly selectionTick: Signal<number> = createSignal(0);
  /**
   * Selection facts CanvasHost publishes for context-scoped surfaces
   * (problem-context.ts): selected node, link, and group ids of the graph
   * currently rendered. Empty while no canvas is mounted.
   */
  readonly canvasSelection: Signal<CanvasSelectionSnapshot> =
    createSignal<CanvasSelectionSnapshot>(EMPTY_CANVAS_SELECTION);
  /**
   * The widget editor currently open on canvas, reduced to focus facts for
   * the Context panel. Undefined while no widget editor is open.
   */
  readonly widgetFocus: Signal<WidgetFocus | undefined> = createSignal<
    WidgetFocus | undefined
  >(undefined);
  /**
   * The boundary row selected in the Boundary panel: one item of the
   * definition `graphId` in tab `tabId`. Session state; the panel shows it
   * only while the same tab and definition are in view.
   */
  readonly boundaryFocus: Signal<
    | {
        readonly tabId: string;
        readonly graphId: string;
        readonly item: string;
      }
    | undefined
  > = createSignal<
    | {
        readonly tabId: string;
        readonly graphId: string;
        readonly item: string;
      }
    | undefined
  >(undefined);

  /** A removal awaiting the Boundary panel; no item means all disconnected pins. */
  readonly boundaryRemoval: Signal<
    | {
        readonly tabId: string;
        readonly graphId: string;
        readonly item?: string;
      }
    | undefined
  > = createSignal<
    | {
        readonly tabId: string;
        readonly graphId: string;
        readonly item?: string;
      }
    | undefined
  >(undefined);

  /** Default backend's schema registry (single-backend code path). */
  readonly registry: Signal<SchemaRegistry | undefined>;
  readonly tabs: Signal<readonly Tab[]> = createSignal<readonly Tab[]>([]);
  readonly activeTabId: Signal<string> = createSignal("");
  readonly pages: ReturnType<typeof createAppPageTabs>;
  readonly boards: BoardWorkspace;
  readonly recentDocuments = new RecentDocuments();
  readonly boardCardSubmissions = createSignal<
    ReadonlyMap<
      string,
      {
        readonly controller: AbortController;
        readonly entry: BoardEntry;
        readonly places?: readonly BoardRect[];
      }
    >
  >(new Map());
  private readonly uninstallBoardPages: () => void;
  readonly boardResultErrors = createSignal<ReadonlyMap<BoardEntry, string>>(
    new Map(),
  );
  readonly boardSectionRuns = createSignal<
    ReadonlyMap<
      string,
      {
        readonly entry: BoardEntry;
        readonly controller: AbortController;
        readonly cards: readonly string[];
        readonly index: number;
      }
    >
  >(new Map());
  readonly boardSectionCardStatus = createSignal<ReadonlyMap<string, string>>(
    new Map(),
  );
  private readonly boardResultDeliveries = new Map<
    string,
    {
      readonly entry: BoardEntry;
      readonly execution: ExecutionState;
      readonly generation: number;
      readonly abort: AbortController;
      pending: boolean;
    }
  >();
  private readonly unsubscribeBoardResults: () => void;
  /** Never serialized: identifies the first-party GLSL source editor session. */
  readonly glslEditorTarget: Signal<GlslEditorTarget | undefined> =
    createSignal<GlslEditorTarget | undefined>(undefined);
  /**
   * Live tab ids whose current document revision has not been written to the
   * workflow library. A signal, rather than a derived read of DocumentStore,
   * keeps framework adapters honest when a command changes only a document.
   */
  readonly dirtyTabs: Signal<ReadonlySet<string>> = createSignal<
    ReadonlySet<string>
  >(new Set());
  readonly clearedTabResults = createSignal<ReadonlyMap<string, string>>(
    new Map(),
  );
  readonly problems: Signal<readonly OwnedDiagnostic[]> = createSignal<
    readonly OwnedDiagnostic[]
  >([]);
  readonly problemReveal = createSignal<Diagnostic | undefined>(undefined);
  readonly runProblems = createSignal<
    { readonly tabId: string; readonly document: WorkflowDocument } | undefined
  >(undefined);
  /** Session-only reports of the editor's own changes, per tab; never stored in documents. */
  readonly adjustmentNotices = createSignal<
    ReadonlyMap<string, AdjustmentNotice>
  >(new Map());
  readonly conversionNotices = createSignal<
    readonly {
      readonly tab: Tab;
      readonly graphId: string;
      readonly nodeId: string;
      readonly instancePath: readonly string[];
      readonly field: string;
      readonly labels: readonly string[];
      readonly refused?: boolean;
      readonly owners: readonly {
        readonly graphId: string;
        readonly nodeId: string;
        readonly value: string | undefined;
      }[];
    }[]
  >([]);
  private conversionNoticeDismissals = 0;

  dismissConversionNotices(
    notices: ReturnType<AppState["conversionNotices"]["get"]>,
  ): void {
    this.conversionNoticeDismissals++;
    if (notices.length > 0)
      this.conversionNotices.update((current) =>
        current.filter((notice) => !notices.includes(notice)),
      );
  }

  readonly queueRefusal = createSignal<Tab | undefined>(undefined);
  homeRecovery: HomeRecovery | undefined;
  readonly frozenEditRefusal = createSignal<
    { readonly tabId: string } | undefined
  >(undefined);
  readonly cancellingExecutions = createSignal<ReadonlySet<string>>(new Set());
  readonly assetConsent: Signal<AssetConsentRequest | undefined> = createSignal<
    AssetConsentRequest | undefined
  >(undefined);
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
      subscribed && !this.disposed && this.backends.get().includes(backend)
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

  private releaseModelDownloads(backend: Backend): void {
    for (const controller of this.modelDownloadControllers
      .get(backend)
      ?.values() ?? []) {
      if (this.assetConsent.get()?.modelDownloadController === controller)
        this.assetConsent.set(undefined);
      controller.dispose();
    }
    this.modelDownloadControllers.delete(backend);
    this.observedModelDownloads.delete(backend);
    this.publishModelDownloadTasks(backend);
  }
  readonly storageOpenRequest = createSignal<
    { readonly id: string; readonly hiddenModels: boolean } | undefined
  >(undefined);
  private modelReview: AbortController | undefined;
  /**
   * Live solver diagnostics for the current workflow (type
   * mismatches, stale DynamicSlot specializations, ...). Unlike the owned
   * reports and snapshots in `problems`, this is DERIVED state: CanvasHost
   * replaces it wholesale on every scene rebuild, so entries appear while
   * the condition holds and vanish when the document stops exhibiting it.
   */
  readonly solveDiagnostics: Signal<readonly Diagnostic[]> = createSignal<
    readonly Diagnostic[]
  >([]);
  readonly solveDiagnosticsLoading = createSignal(false);
  /** Problems-to-canvas handoff; CanvasHost revalidates the anchor before acting. */
  readonly diagnosticFocus: Signal<DiagnosticFocusRequest | undefined> =
    createSignal<DiagnosticFocusRequest | undefined>(undefined);
  readonly logs: Signal<readonly AppLogEntry[]> = createSignal<
    readonly AppLogEntry[]
  >([]);
  readonly logsDropped: Signal<number> = createSignal(0);
  private readonly unsubscribeRequestFailures = subscribeRequestFailures(
    (failure) =>
      this.log(
        "error",
        "Requests",
        failure.serverMessage === undefined
          ? failure.message
          : `${failure.message}: ${failure.serverMessage}`,
      ),
    true,
  );
  /**
   * All connected backends; index 0 is the default (never removable). Most
   * users have exactly one and see none of the multi-backend chrome.
   */
  readonly backends: Signal<readonly Backend[]> = createSignal<
    readonly Backend[]
  >([]);
  /**
   * Per-tab target backend (VIEW/session state, never serialized): live tab
   * id -> connection a queue submits to. Absent -> default backend. A stale
   * target (backend removed) also resolves to the default.
   */
  readonly tabTargets: Signal<ReadonlyMap<string, ConnectionId>> = createSignal<
    ReadonlyMap<string, ConnectionId>
  >(new Map());
  /**
   * Per-tab overlay pins (VIEW state, never serialized): live tab id -> the
   * execution its overlay is explicitly bound to. Unpinned tabs follow the
   * default binding policy (most recent matching run). Central map rather
   * than per-tab signals so the shell subscribes once.
   */
  readonly overlayPins: Signal<ReadonlyMap<string, ExecutionRef>> =
    createSignal<ReadonlyMap<string, ExecutionRef>>(new Map());
  /**
   * Browser-local editor positions keyed by live tab id. These persist with
   * open tabs, but never enter documents, WorkspaceTabRecord, or collab.
   */
  private readonly tabViewStates: Signal<ReadonlyMap<string, TabViewState>> =
    createSignal<ReadonlyMap<string, TabViewState>>(new Map());
  /**
   * Per-tab canvas lens (VIEW state, never serialized): tab id -> active
   * lens. Absent -> 'standard'. Lenses change canvas presentation
   * (data-lens.ts); they never touch document or execution semantics, and
   * work on frozen tabs too (inspecting a past run is their best use).
   */
  readonly lenses: Signal<ReadonlyMap<string, CanvasLens>> = createSignal<
    ReadonlyMap<string, CanvasLens>
  >(new Map());
  readonly lensRegistry = createCoreLensRegistry();
  /**
   * Bumped whenever any backend's registry or status changes (each Backend
   * has its OWN core signals; the shell subscribes to this one instead of
   * rebinding per backend). Same pattern as CanvasHost's docTick.
   */
  readonly backendsTick: Signal<number> = createSignal(0);
  /** Ticks when this window saves, renames or removes a saved blueprint, so lists of them read again. */
  readonly savedBlueprintsTick: Signal<number> = createSignal(0);
  /** Confirmed-deleted history rows stay out of run lists without clearing canvas results. */
  readonly hiddenHistoryExecutions: Signal<ReadonlySet<string>> = createSignal(
    new Set<string>(),
  );

  /**
   * Tabs currently joined to a shared session, keyed by tab id. Session-only
   * view of live memberships (never persisted - a reload rejoins explicitly
   * through the collab panel); the entry's session IS the tab's store.
   */
  readonly collabTabs: Signal<ReadonlyMap<string, CollabTabState>> =
    createSignal<ReadonlyMap<string, CollabTabState>>(new Map());
  /** This browser's durable collab identity (joint actorId pin; collab.ts). */
  collabActorId: string;
  readonly collabTransport: CollabTransport;
  private readonly boardWorkflowSources = new WeakMap<
    DocumentSession,
    { readonly source: BoardCardSource; readonly baseUrl: string }
  >();
  private boardWorkflowLocation:
    | { readonly tab: Tab; readonly view: PresenceRect }
    | undefined;
  readonly boardWorkflowJump = createSignal<
    { readonly tab: Tab; readonly view: ViewBookmark } | undefined
  >(undefined);
  /**
   * Single-flight keys for in-progress collab operations (`share:<tabId>`,
   * `join:<sessionId>`): a second identical request while the first's awaits
   * are in flight is refused instead of creating a duplicate server session
   * or a racing second membership.
   */
  private readonly collabPending = new Set<string>();

  /** Local multi-window sessions owned by the same-origin SharedWorker. */
  private readonly workspaceSessions = new Map<
    string,
    { readonly tab: Tab; readonly session: SharedDocumentSession }
  >();
  private readonly workspacePromotions = new Map<
    string,
    { tab: Tab; promise: Promise<void>; controller: AbortController }
  >();
  private readonly workspacePromotionBases = new WeakMap<
    DocumentSession,
    { readonly document: WorkflowDocument; readonly revision: number }
  >();
  private readonly workspaceReplacements = new WeakSet<Tab>();
  private readonly workspaceRecoveredStores = new WeakMap<
    DocumentSession,
    number | undefined
  >();
  private readonly recoveredWorkflowNotices = new Map<
    string,
    NonNullable<PersistedTabs["tabs"][number]["recoveredFrom"]>
  >();
  private readonly workspaceRecoveryDocuments = new Map<
    string,
    {
      readonly initial: WorkflowDocument;
      readonly document: WorkflowDocument;
    }
  >();
  private workspaceAuthorityEnabled = false;
  private workspaceAuthorityDesired = false;
  private pendingEditRecoveryDeferred = false;
  private workspacePortFactory: SharedWorkerPortFactory | undefined;
  private workspaceTabsPortFactory: WorkspaceWorkerPortFactory | undefined;
  private workspaceTabConnection: SharedWorkerTabConnection | undefined;
  private workspaceAuthorityGeneration = 0;
  private workspaceMutationSequence = 0;
  private workspaceReconnectPromise: Promise<void> | undefined;
  private workspaceTabRevision = -1;
  private workspaceTabIncomingRevision = -1;
  private workspaceSnapshotSequence = 0;
  private workspacePersistedRevision = 0;
  private workspaceCausalRevision = 0;
  private workspaceOperationWatermarks: Readonly<Record<string, number>> = {};
  private workspaceTabBaseline: readonly WorkspaceTabRecord[] = [];
  private readonly workspaceUnacknowledgedTabAdditions = new Set<string>();
  private workspaceActiveBaseline = "";
  private workspaceTabPending = 0;
  private workspaceTabBuffered: WorkspaceTabSnapshot | undefined;
  private applyingWorkspaceTabs = false;
  private unsubscribeWorkspaceTabs: (() => void) | undefined;
  private unsubscribeWorkspaceSnapshots: (() => void) | undefined;
  private unsubscribeWorkspaceDisconnect: (() => void) | undefined;
  private readonly workspaceAcknowledgedOperations = new Map<string, number>();
  private workspaceOperationSubmission: Promise<unknown> = Promise.resolve();
  private readonly workflowTitleAllocations = new Map<
    string,
    { readonly base: string; readonly unavailable: readonly string[] }
  >();
  private initialWorkflowId: string | undefined;
  private readonly documentPersistenceRevisions = new Map<string, number>();
  private readonly documentPersistenceDirty = new Set<string>();
  private readonly workspaceActorId = randomWorkspaceId("window");
  private tabViewUpdateTime = 0;
  private tabViewUpdateSequence = 0;
  private readonly backendClientId = sharedBackendClientId();
  private readonly workspaceEvents: WorkspaceEventChannel | undefined;
  private readonly workspaceExecutionEvents = new Set<string>();
  private readonly pendingExecutionEvents = new Map<string, Promise<void>>();
  private readonly receiveWorkspaceEvent = (
    event: MessageEvent<unknown>,
  ): void => this.receiveWorkspaceExecution(event.data);
  private readonly unsubscribeRecoveryChanges = subscribeRecoveryChanges(
    (scope) => {
      if (!this.disposed && scope === tabsKey()) this.reconcilePersistedTabs();
    },
  );
  private readonly handleBeforeUnload = (): void => {
    this.flushPersistTabs(true);
  };
  private readonly handlePageHide = (event: PageTransitionEvent): void => {
    if (event.persisted) {
      this.flushPersistTabs(true);
      this.disableWorkspaceAuthority(true);
    } else this.dispose();
  };
  private readonly handlePageShow = (event: PageTransitionEvent): void => {
    if (event.persisted && !this.workspaceAuthorityEnabled) {
      void this.enableWorkspaceAuthority(
        this.workspacePortFactory,
        this.workspaceTabsPortFactory,
      );
    }
  };
  private readonly receiveStorage = (event: StorageEvent): void => {
    this.settings.refreshFromStorage(event.key);
    if (
      event.key === scopedStorageKey(EXECUTION_RESULTS_STORAGE_KEY) &&
      event.newValue !== null
    ) {
      this.refreshPersistedExecutionResults();
    }
    if (
      !this.disposed &&
      (event.key === `${tabsKey()}.changed` ||
        (event.newValue !== null &&
          event.key?.startsWith(tabsCandidatePrefix())) ||
        event.key?.startsWith(documentCandidatePrefix()))
    ) {
      this.reconcilePersistedTabs();
    }
    if (event.key !== backendsKey()) return;
    const incoming = decodePersistedBackends(event.newValue);
    if (!incoming) return;
    const delta = rebaseBackendLists(
      decodePersistedBackends(event.oldValue) ?? [],
      incoming,
    );
    for (const removed of delta.removes) {
      this.removeBackend(
        asConnectionId(canonicalBackendUrl(removed.baseUrl)),
        false,
      );
    }
    for (const added of delta.adds) {
      const id = asConnectionId(canonicalBackendUrl(added.baseUrl) || "local");
      if (
        id === "local" ||
        this.backends.get().some((backend) => backend.id === id)
      )
        continue;
      this.addBackend(added.baseUrl, added.label, true, added.protocol, false);
    }
  };
  private disposed = false;
  private readonly admittedWorkflowCandidates = new WeakSet<WorkflowDocument>();
  private readonly unsubscribePackLocale: () => void;
  private readonly unsubscribeAppView: () => void;

  /**
   * Persisted memberships whose startup rejoin failed TRANSIENTLY (backend
   * unreachable), keyed by membership identity (baseUrl + sessionId):
   * carried so persistCollabMemberships keeps writing them for a later
   * reload to retry. A record leaves this map on ANY definite outcome -
   * successful adoption, confirmed-gone (404), a restored tab closed before
   * the rejoin, or an explicit leave/end/close of the same membership.
   */
  private readonly collabRejoinPending = new Map<
    string,
    PersistedCollabMembership
  >();

  constructor(options?: {
    /** Injectable collab session transport (tests); defaults to HTTP + WS. */
    readonly collabTransport?: CollabTransport;
    /** Injectable same-workspace execution event channel (tests). */
    readonly workspaceEvents?: WorkspaceEventChannel;
    /** Deployment restrictions can only subtract backend-authorized frontend privileges. */
    readonly deniedExtensionPrivileges?: readonly FrontendPrivilege[];
  }) {
    this.deniedExtensionPrivileges = Object.freeze([
      ...(options?.deniedExtensionPrivileges ?? []),
    ]);
    this.collabTransport = options?.collabTransport ?? httpCollabTransport();
    this.collabActorId = stableActorId();
    const boardProject = activeProjectId();
    this.boards = new BoardWorkspace({
      transport: this.collabTransport,
      actorId: this.collabActorId,
      project: boardProject,
      backend: () => this.collabBackend()?.baseUrl,
      mediaConnection: (baseUrl) =>
        activeProjectId() === boardProject
          ? this.backends.get().find((backend) => backend.baseUrl === baseUrl)
              ?.connection
          : undefined,
      uploadLimits: (baseUrl) =>
        this.backends
          .get()
          .find((backend) => backend.baseUrl === baseUrl)
          ?.registry.get()?.uploadLimits,
      onConflict: (id, message) =>
        this.reportProblems(id, [
          diag("warning", "collab", "board.session.conflict", message),
        ]),
    });
    this.workspaceEvents =
      options?.workspaceEvents ??
      (typeof globalThis.SharedWorker === "function" &&
      typeof globalThis.BroadcastChannel === "function"
        ? new BroadcastChannel(
            scopedSharedName("dinkster-workspace-executions"),
          )
        : undefined);
    (
      this.workspaceEvents as
        | (WorkspaceEventChannel & { unref?: () => void })
        | undefined
    )?.unref?.();
    this.workspaceEvents?.addEventListener(
      "message",
      this.receiveWorkspaceEvent,
    );
    registerAppSettings(this.settings);
    this.shell = new ShellLayout(this.settings);
    this.dock = new DockLayout(this.settings, () =>
      this.panels.all().map(({ id, placement, allowedPlacements, order }) => ({
        id,
        placement,
        allowedPlacements,
        order,
      })),
    );
    this.editorSplits = new EditorSplitStore(this.settings);
    this.pages = createAppPageTabs(this);
    this.uninstallBoardPages = installBoardPages(this);
    this.boards.libraryChanged.subscribe(() => this.rememberActiveDocument());
    const resultSubscriptions = [
      this.store.executions,
      this.boards.entries,
      this.backendsTick,
    ].map((signal) => signal.subscribe(() => this.deliverBoardResults()));
    resultSubscriptions.push(
      this.boards.entries.subscribe(() => this.refreshBoardWorkflowPresence()),
    );
    this.unsubscribeBoardResults = () => {
      for (const unsubscribe of resultSubscriptions) unsubscribe();
      for (const delivery of this.boardResultDeliveries.values())
        delivery.abort.abort();
      this.boardResultDeliveries.clear();
    };
    // Stale-modal guard (see modalPanel above): registry churn that removes
    // the open modal's panel - or moves it off 'modal' - closes the modal
    // state itself, so a later re-register can never resurrect the dialog.
    this.panels.changed.subscribe(() => {
      const id = this.modalPanel.get();
      if (id !== "" && this.panels.placementOf(id) !== "modal")
        this.modalPanel.set("");
    });
    const activeTabNow = () => this.activeTab();
    const register = (
      id: string,
      labelKey: string,
      combo: string,
      run: () => void,
      enabled?: () => boolean,
      additionalCombos?: readonly string[],
    ) => {
      this.frontendDoors.command(id, {
        get label() {
          return t(labelKey);
        },
        run,
        ...(enabled ? { enabled } : {}),
      });
      this.keybindings.register({
        command: id,
        combo,
        ...(additionalCombos ? { additionalCombos } : {}),
      });
    };
    register("workflow.queue", "command.workflow.queue", "Ctrl+Enter", () => {
      const tab = activeTabNow();
      if (tab) void this.queue(tab);
    });
    this.frontendDoors.command("workflow.cancel", {
      get label() {
        return t("command.workflow.cancel");
      },
      enabled: () => this.currentCancellableExecution() !== undefined,
      run: () => {
        const execution = this.currentCancellableExecution();
        if (execution) void this.cancelExecution(execution.ref);
      },
    });
    register(
      "workflow.save",
      "command.workflow.save",
      "Ctrl+S",
      () => {
        const page = this.pages
          .tabs()
          .find((tab) => tab.id === this.activeTabId.get());
        if (page && isPageTab(page)) {
          const descriptor = this.pages.descriptor(page.pageId);
          if (descriptor?.dirty?.() === true) void descriptor.save?.();
          return;
        }
        const tab = activeTabNow();
        if (tab) void this.saveWorkflow(tab.id);
      },
      () => {
        const page = this.pages
          .tabs()
          .find((tab) => tab.id === this.activeTabId.get());
        if (page && isPageTab(page)) {
          const descriptor = this.pages.descriptor(page.pageId);
          return (
            descriptor?.save !== undefined && descriptor.dirty?.() === true
          );
        }
        const tab = activeTabNow();
        return (
          tab !== undefined &&
          !isReadOnlyTab(tab) &&
          this.backendForTab(tab).protocol === "dinkster"
        );
      },
    );
    register(
      "workflow.saveAs",
      "command.workflow.saveAs",
      "Ctrl+Shift+S",
      () => {
        const tab = activeTabNow();
        if (tab) this.saveAsRequest.set(tab.id);
      },
      () => {
        const tab = activeTabNow();
        return (
          tab !== undefined &&
          !isReadOnlyTab(tab) &&
          [GRAPH_EDITOR_KIND, APP_EDITOR_KIND].includes(tab.editorKind) &&
          this.backendForTab(tab).protocol === "dinkster"
        );
      },
    );
    register("workflow.open", "command.workflow.open", "Ctrl+O", () => {
      setPanelOpen(this.panels, this.dock, "library", "left", true);
    });
    this.frontendDoors.command("workflow.importFile", {
      get label() {
        return t("command.workflow.importFile");
      },
      run: () => this.openWorkflowFilePicker(),
    });
    this.frontendDoors.command("workflow.export", {
      get label() {
        return t("command.workflow.export");
      },
      run: () => {
        const tab = activeTabNow();
        if (tab) this.exportWorkflow(tab.id);
      },
      enabled: () => {
        const tab = activeTabNow();
        return tab !== undefined && !isReadOnlyTab(tab);
      },
    });
    register(
      "edit.selectAll",
      "command.edit.selectAll",
      "Ctrl+A",
      () => this.canvasBridge.get()?.selectAll(),
      () => this.canvasBridge.get() !== undefined,
    );
    register(
      "edit.delete",
      "command.edit.delete",
      "Delete",
      () => this.canvasBridge.get()?.deleteSelection(),
      () => this.canvasBridge.get() !== undefined,
      ["Backspace"],
    );
    register(
      "edit.undo",
      "command.edit.undo",
      "Ctrl+Z",
      () => {
        const tab = activeTabNow();
        if (tab && !this.undoPendingEdit(tab) && tab.store.undo()) {
          const undone = this.undonePendingEdits.get(tab.store);
          // Redo accepted history before later input that was cancelled while preparing.
          if (undone !== undefined)
            this.undonePendingEdits.set(tab.store, [...undone, "accepted"]);
          reconcileGraphNavigation(tab);
        }
      },
      () => {
        const tab = activeTabNow();
        return (
          tab !== undefined &&
          ((this.inputJournal.get().get(tab.store)?.length ?? 0) > 0 ||
            tab.store.canUndo)
        );
      },
    );
    register(
      "edit.redo",
      "command.edit.redo",
      "Ctrl+Shift+Z",
      () => {
        const tab = activeTabNow();
        if (
          tab &&
          !this.redoPendingEdit(tab) &&
          !this.inputJournal.get().has(tab.store)
        )
          tab.store.redo();
      },
      () => {
        const tab = activeTabNow();
        return (
          tab !== undefined &&
          (this.pendingRedo(tab) !== undefined ||
            (!this.inputJournal.get().has(tab.store) && tab.store.canRedo))
        );
      },
      ["Ctrl+Y"],
    );
    register(
      "node.bypass",
      "command.node.bypass",
      "Ctrl+B",
      () => this.canvasBridge.get()?.setSelectedMode("bypassed"),
      () => this.canvasBridge.get() !== undefined,
    );
    register(
      "node.mute",
      "command.node.mute",
      "Ctrl+M",
      () => this.canvasBridge.get()?.setSelectedMode("muted"),
      () => this.canvasBridge.get() !== undefined,
    );
    register(
      "node.minimize",
      "command.node.minimize",
      "Alt+C",
      () => this.canvasBridge.get()?.toggleSelectedCollapsed(),
      () => this.canvasBridge.get() !== undefined,
    );
    const selectedNodeHelp = ():
      | { readonly tab: Tab; readonly type: string }
      | undefined => {
      const tab = activeTabNow();
      const selected = this.canvasBridge.get()?.selectedNodes() ?? [];
      if (tab === undefined || selected.length !== 1) return undefined;
      const node =
        tab.store.doc.graphs[currentGraphId(tab)]?.nodes[selected[0]!];
      return node === undefined ? undefined : { tab, type: node.type };
    };
    register(
      "node.help",
      "nodeHelp.command.open",
      "F1",
      () => {
        const target = selectedNodeHelp();
        if (target) this.openNodeHelp(target.tab, target.type);
      },
      () => {
        const target = selectedNodeHelp();
        if (target === undefined) return false;
        const schema = this.registryForTab(target.tab)?.resolve(target.type);
        return (
          schema?.hasDocs === true &&
          schema.pack !== undefined &&
          this.backendForTab(target.tab).protocol === "dinkster"
        );
      },
    );
    this.frontendDoors.command("subgraph.createEmpty", {
      get label() {
        return t("command.subgraph.createEmpty");
      },
      run: () => this.canvasBridge.get()?.createEmptySubgraph?.(),
      enabled: () =>
        activeTabNow()?.execution === undefined &&
        this.canvasBridge.get()?.createEmptySubgraph !== undefined,
    });
    register(
      "subgraph.extract",
      "command.subgraph.extract",
      "Ctrl+Shift+E",
      () => this.canvasBridge.get()?.extractSubgraph?.(),
      () =>
        activeTabNow()?.execution === undefined &&
        this.canvasBridge.get()?.canExtractSubgraph?.() === true,
    );
    register(
      "subgraph.flatten",
      "command.subgraph.flatten",
      "Ctrl+Shift+F",
      () => this.canvasBridge.get()?.flattenSubgraph?.(),
      () =>
        activeTabNow()?.execution === undefined &&
        this.canvasBridge.get()?.canFlattenSubgraph?.() === true,
    );
    this.frontendDoors.command("subgraph.manageDefinitions", {
      get label() {
        return t("command.subgraph.manageDefinitions");
      },
      run: () => this.modalPanel.set("subgraph-definitions"),
      enabled: () =>
        activeTabNow() !== undefined && activeTabNow()?.execution === undefined,
    });
    register(
      "view.zoomIn",
      "command.view.zoomIn",
      "Alt+=",
      () => this.canvasBridge.get()?.zoomBy(1.2),
      () => this.canvasBridge.get() !== undefined,
    );
    register(
      "view.zoomOut",
      "command.view.zoomOut",
      "Alt+-",
      () => this.canvasBridge.get()?.zoomBy(1 / 1.2),
      () => this.canvasBridge.get() !== undefined,
    );
    // The bridge intentionally falls back to fitting the whole scene when
    // there is no selection, so selection emptiness does not disable this.
    register(
      "view.fitSelection",
      "command.view.fitSelection",
      ".",
      () => this.canvasBridge.get()?.fitSelection(),
      () => this.canvasBridge.get() !== undefined,
    );
    this.frontendDoors.command("layout.customize", {
      get label() {
        return t("command.layout.customize");
      },
      run: () => this.layoutMenuRequests.update((count) => count + 1),
    });
    this.frontendDoors.command("backend.open", {
      get label() {
        return t("command.backend.open");
      },
      run: () => {
        setPanelOpen(this.panels, this.dock, "backends", "left", true);
      },
    });
    register("settings.open", "command.settings.open", "Ctrl+,", () => {
      this.openSettings();
    });
    register("search.open", "command.search.open", "Ctrl+K", () =>
      this.searchOpen.set(true),
    );
    this.settings.register({
      id: "search.recentActivations",
      get name() {
        return t("settings.search.recentActivations");
      },
      category: "search",
      type: "string",
      defaultValue: "[]",
    });
    this.settings.register({
      id: "search.registryUrl",
      get name() {
        return t("search.registryUrl.name");
      },
      get description() {
        return t("search.registryUrl.description");
      },
      category: "search",
      type: "string",
      defaultValue: "https://registry.dinkster.org/static",
    });
    this.frontendDoors.canvasLayer(
      "core.canvas.grid",
      canvasGridLayer(defaultTokens),
    );
    this.frontendDoors.nodeDecoration("core.node.mode", {
      // The decoration contract has no title placement, so the mode tabs name their side.
      decorate: (node) =>
        node.mode === "muted"
          ? { badges: [{ ...MUTED_BADGE, placement: "above" }] }
          : node.mode === "bypassed"
            ? { badges: [{ ...BYPASSED_BADGE, placement: "above" }] }
            : undefined,
    });
    registerCoreWidgets(this.frontendDoors);
    registerCoreWidgetEditors(this.widgetRegistry);
    this.textEditorExtensionRegistry.register(
      new SchemaTextCompletionProvider(),
    );
    for (const contribution of coreMenuContributions())
      this.menuRegistry.register(
        contribution.id === "core.widget.expose" ||
          contribution.id === "core.node.preview.expose"
          ? {
              ...contribution,
              resolve: (context) =>
                this.exposureEnabled ? contribution.resolve(context) : [],
            }
          : contribution,
      );
    // Reset-to-default items are schema-aware: they resolve through the
    // ACTIVE tab's target backend (defaults differ per backend registry).
    for (const contribution of resetMenuContributions(() => {
      const tab = this.activeTab();
      return (tab ? this.registryForTab(tab) : this.registry.get())?.resolve;
    }))
      this.menuRegistry.register(contribution);

    const local = this.createBackend(asConnectionId("local"), "Local", "");
    this.backends.set([local]);
    this.connection = local.connection;
    this.registry = local.registry;
    this.scopedClient = local.scopedClient;
    this.liveEmbeddingAndLoraInventory =
      new LiveEmbeddingAndLoraInventoryProvider({
        capture: () => {
          const tab = this.activeTab();
          if (tab === undefined || isReadOnlyTab(tab)) return undefined;
          const backend = this.backendForTab(tab);
          const client = backend.scopedClient;
          const authority = client.remoteChoiceAuthority();
          return {
            id: JSON.stringify([tab.id, backend.id, authority]),
            source: {
              choices: (route, options) => client.remoteChoices(route, options),
            },
            isCurrent: () =>
              this.activeTabId.get() === tab.id &&
              this.backendForTab(tab) === backend &&
              backend.scopedClient === client &&
              client.remoteChoiceAuthority() === authority,
          };
        },
      });
    // Restore user-added backends (URL/label/protocol as discovered when
    // added). Not connected here - start() connects every backend at once.
    // A stale record aliasing the same-origin default (canonicalizes to '')
    // is skipped silently: corrupt storage yields no extras, never startup
    // noise.
    for (const saved of loadPersistedBackends()) {
      if (canonicalBackendUrl(saved.baseUrl) === "") continue;
      this.addBackend(saved.baseUrl, saved.label, false, saved.protocol, false);
    }
    globalThis.addEventListener?.("storage", this.receiveStorage);
    this.store.executions.subscribe((execs) =>
      this.hydrateCachedOutputs(execs),
    );
    this.store.executions.subscribe(() => this.pruneExtensionWorlds());
    const persistedExecutions = new WeakSet<ExecutionState>();
    this.store.executions.subscribe((executions) => {
      for (const execution of executions.values()) {
        if (persistedExecutions.has(execution)) continue;
        persistedExecutions.add(execution);
        const backend = this.backendFor(execution.ref.connection);
        const identity =
          backend === undefined
            ? undefined
            : this.executionResultIdentity(backend);
        if (identity !== undefined) saveExecutionResult(execution, identity);
      }
      if (
        [...executions.values()].some(
          (execution) =>
            execution.status === "completed" &&
            this.store.canRestoreCompleted(execution.ref),
        )
      )
        this.refreshPersistedExecutionResults();
    });
    // Once per run: a recorded lookup answer the editor does not hold makes that call old.
    // Reconnects and restores hand over the same records again as new arrays.
    const recordedRuns = new Set<string>();
    this.store.executions.subscribe((executions) => {
      for (const key of recordedRuns)
        if (!executions.has(key)) recordedRuns.delete(key);
      for (const [key, execution] of executions) {
        const records = execution.automaticValues;
        const calls = execution.artifact?.automaticCalls;
        if (
          records === undefined ||
          calls === undefined ||
          recordedRuns.has(key)
        )
          continue;
        recordedRuns.add(key);
        const lookups = this.backendFor(execution.ref.connection)?.lookups;
        if (lookups !== undefined) recordRunAnswers(lookups, calls, records);
      }
    });
    let previousProblems: readonly OwnedDiagnostic[] = [];
    this.problems.subscribe((problems) => {
      // Identity-based: owner-scoped replace/drop retains other owners'
      // entry OBJECTS while reordering the array, and a retained entry must
      // never be re-logged. New entries are always fresh objects.
      const previous = new Set<OwnedDiagnostic>(previousProblems);
      for (const problem of problems) {
        if (previous.has(problem)) continue;
        this.log(
          problem.severity === "warning" ? "warn" : problem.severity,
          problem.origin,
          `${problem.message} (${problem.code})`,
        );
      }
      previousProblems = problems;
    });
    const executionStatuses = new Map<string, ExecutionStatus>();
    const terminal: readonly ExecutionStatus[] = [
      "completed",
      "error",
      "interrupted",
      "cancelled",
    ];
    this.store.executions.subscribe((executions) => {
      // Evicted executions drop their status memory and any captured plan.
      for (const key of [...executionStatuses.keys()]) {
        if (executions.has(key)) continue;
        executionStatuses.delete(key);
        this.dropAdvancement(key);
      }
      for (const execution of executions.values()) {
        const key = executionKey(execution.ref);
        const previous = executionStatuses.get(key);
        executionStatuses.set(key, execution.status);
        // Advancement plans are prepared from the compile artifact's frozen
        // snapshot and installed BEFORE store registration, so a run
        // whose terminal event beat the submit response is handled here the
        // moment registration republishes it. Completion APPLIES the plan
        // (applyAdvancement consumes it - duplicate observations advance at
        // most once); an authoritative error/interrupted drops it, transition
        // or not. Runs without a plan (reconciled history, disabled
        // controller, foreign submitters) never touch any document.
        // Provisional loss (reconcile verdict, revivable by a live event) is
        // NOT an authoritative interruption: the plan survives so a revived
        // run that completes still advances.
        if (execution.status === "completed") this.applyAdvancement(key);
        else if (
          execution.status === "error" ||
          execution.status === "cancelled" ||
          (execution.status === "interrupted" &&
            !this.store.isProvisionallyLost(execution.ref))
        )
          this.dropAdvancement(key);
        if (
          previous !== undefined &&
          previous !== execution.status &&
          terminal.includes(execution.status)
        ) {
          if (execution.status === "cancelled")
            this.showTransientStatus(
              t("execution.cancel.cancelled"),
              {
                subject: {
                  icon: Workflow,
                  name:
                    execution.workflowName ?? this.tabTitleFor(execution.ref),
                },
              },
              `cancel:${key}`,
            );
          this.log(
            execution.status === "error" ? "error" : "info",
            this.backendFor(execution.ref.connection)?.label ??
              String(execution.ref.connection),
            `job ${execution.ref.prompt} ${execution.status}`,
          );
        }
      }
    });

    // Restore the previous session's open tabs (saved or not). An absent,
    // corrupt, or fully unloadable native session opens a schema-independent
    // blank workflow: the native catalog may intentionally contain no Comfy
    // compatibility nodes. The legacy bridge retains its portable fixtures.
    const recovery = loadPersistedTabStates();
    const persisted = mergePersistedTabs(
      recovery.states,
      recovery.documentCandidates,
    );
    const operations = loadWorkspaceOperations();
    const additions = operations.flatMap((operation) =>
      Array.isArray(operation.additions)
        ? operation.additions.flatMap((entry) => {
            const document = loadDocument(entry?.document).document;
            return document !== undefined &&
              document.lineage === entry?.id &&
              typeof entry.title === "string"
              ? [{ ...entry, document }]
              : [];
          })
        : [],
    );
    const replayDocuments = mergePersistedTabs(
      recovery.states,
      recovery.documentCandidates,
      {
        v: 1,
        active: "",
        tabs: additions.map((entry) => ({
          title: entry.title,
          doc: entry.document,
        })),
      },
    );
    for (const entry of additions) {
      const saved = replayDocuments?.tabs.find(
        (tab) => persistedTabId(tab) === entry.id,
      );
      const document =
        saved === undefined ? undefined : loadDocument(saved.doc).document;
      if (document !== undefined) {
        this.workspaceRecoveryDocuments.set(entry.id, {
          initial: entry.document,
          document,
        });
      }
    }
    this.workspacePersistedRevision = persisted?.workspaceRevision ?? 0;
    this.workspaceCausalRevision = this.workspacePersistedRevision;
    this.workspaceOperationWatermarks =
      persisted?.workspaceOperationWatermarks ?? {};
    const tabs: Tab[] = [];
    const tabViewStates = new Map<string, TabViewState>();
    for (const entry of persisted?.tabs ?? []) {
      const loaded = loadDocument(entry.doc);
      if (!loaded.document) continue;
      const tab = this.makeTab(
        loaded.document,
        entry.title,
        undefined,
        entry.editorKind ?? GRAPH_EDITOR_KIND,
      );
      this.workspaceRecoveredStores.set(tab.store, entry.recoveredAt);
      if (entry.savedWorkflow !== undefined)
        this.savedWorkflows.set(tab.id, entry.savedWorkflow);
      this.savedWorkflowRevisions.set(tab.id, entry.savedWorkflowRevision ?? 0);
      const libraryBackend = this.backends
        .get()
        .find((backend) => backend.baseUrl === entry.library?.baseUrl);
      if (entry.library !== undefined && libraryBackend !== undefined) {
        this.libraryLinks.set(tab.id, {
          recordId: entry.library.recordId,
          revision: entry.library.revision,
          connectionId: libraryBackend.id,
          title: entry.title,
        });
      }
      if (entry.savedWorkflow)
        this.applySavedWorkflow(tab, entry.savedWorkflow);
      const viewState = tabViewStateForDocument(
        readTabViewState(tab.id, entry.viewState),
        loaded.document,
      );
      if (viewState === undefined) tabViewStates.delete(tab.id);
      else tabViewStates.set(tab.id, viewState);
      this.documentPersistenceRevisions.set(
        tab.id,
        entry.documentRevision ?? 0,
      );
      // Tab ids are lineages, and every id-keyed surface (dirty set, watchers,
      // links, active id) assumes ids are unique. Normal flow guarantees that
      // (openDocument replaces same-lineage tabs), so duplicates here mean a
      // hand-edited or corrupt snapshot: keep the LAST occurrence, matching
      // openDocument's replace semantics.
      const collision = tabs.findIndex((t) => t.id === tab.id);
      if (collision !== -1) tabs.splice(collision, 1);
      tabs.push(tab);
    }
    if (tabs.length === 0) {
      if (local.protocol === "dinkster") {
        const loaded = loadDocument(emptyWorkflowJson());
        if (loaded.document) {
          const tab = this.makeTab(loaded.document, "Untitled");
          this.initialWorkflowId = tab.id;
          tabs.push(tab);
        }
      } else {
        for (const [title, json] of [
          ["Basic", seedBasic],
          ["Subgraph", seedSubgraph],
        ] as const) {
          const loaded = loadDocument(json);
          if (!loaded.document) continue;
          const tab = this.makeTab(loaded.document, title);
          tabs.push(tab);
        }
      }
    }
    this.tabViewStates.set(tabViewStates);
    this.tabs.set(tabs);
    this.dirtyTabs.set(
      new Set(
        tabs
          .filter(
            (tab) =>
              !tab.execution &&
              (persisted !== undefined || local.protocol !== "dinkster") &&
              persisted?.tabs.find((entry) => persistedTabId(entry) === tab.id)
                ?.unsaved !== false &&
              !this.isEmptyUnsavedTab(tab),
          )
          .map((tab) => tab.id),
      ),
    );
    for (const tab of tabs) {
      const notice = persisted?.tabs.find(
        (entry) => persistedTabId(entry) === tab.id,
      )?.recoveredFrom;
      if (notice !== undefined && this.isTabDirty(tab.id))
        this.reportRecoveredWorkflow(tab, notice);
    }
    for (const tab of tabs)
      if (
        !this.isTabDirty(tab.id) &&
        !this.savedWorkflows.has(tab.id) &&
        !this.libraryLinks.has(tab.id)
      ) {
        this.savedWorkflows.set(tab.id, {
          token: uuidv4(),
          title: tab.title,
          sourceDigest: persistedWorkflowDigest(tab.store.doc),
        });
      }
    const active =
      persisted !== undefined && tabs.some((t) => t.id === persisted.active)
        ? persisted.active
        : (tabs[0]?.id ?? "");
    this.activeTabId.set(active);
    const incomplete = incompleteRecoveryDocuments(tabsKey()).filter(
      (entry) => {
        const tab = tabs.find((tab) => tab.id === entry.id);
        return (
          tab === undefined ||
          persistedWorkflowDigest(tab.store.doc) !== entry.digest
        );
      },
    );
    if (incomplete.length > 0) {
      this.reportProblems(this.recoveryStorageProblemsOwner, [
        diag(
          "warning",
          "command",
          "workspace.recovery.restored",
          incomplete
            .map((entry) => {
              if (!tabs.some((tab) => tab.id === entry.id))
                return t("workspaceRecovery.missing", { title: entry.title });
              const saved = persisted?.tabs.find(
                (tab) => persistedTabId(tab) === entry.id,
              );
              const time =
                saved?.recoveredAt === undefined
                  ? ""
                  : new Date(saved.recoveredAt).toLocaleString();
              return t(
                time
                  ? "workspaceRecovery.restoredAt"
                  : "workspaceRecovery.restored",
                { title: entry.title, time },
              );
            })
            .join(" "),
          {
            data: {
              tabIds: incomplete.map((entry) => entry.id),
              missing: incomplete.some(
                (entry) => !tabs.some((tab) => tab.id === entry.id),
              ),
            },
          },
        ),
      ]);
    }
    for (const board of persisted?.boards ?? []) {
      this.boardRecovery.set(board.id, board);
      if (board.snapshot !== undefined) {
        const entry = this.boards.restoreRecovery(board.snapshot);
        if (entry) {
          this.pages.open(`board:${entry.id}`, undefined, false);
          const interrupted = (board.snapshot as Partial<BoardRecovery>)
            .interruptedImports;
          if (
            Array.isArray(interrupted) &&
            interrupted.every((name) => typeof name === "string")
          ) {
            this.showTransientStatus(
              "File import did not finish",
              {
                tone: "info",
                detailBelow: true,
                detail: `The page reloaded before ${interrupted.join(", ")} was added to ${entry.title}. Import again.`,
              },
              "interrupted-board-imports",
            );
            this.boardRecovery.set(board.id, {
              id: board.id,
              revision: board.revision + 1,
              snapshot: this.boards
                .recovery()
                .find((snapshot) => snapshot.document.lineage === board.id),
            });
          }
        }
      }
    }
    this.lastBoardRecovery = new Map(
      this.boards
        .recovery()
        .map((snapshot) => [snapshot.document.lineage, snapshot]),
    );
    this.boardRecoveryLayout = persisted?.boardLayout;
    if (persisted?.boardLayout) {
      const order = persisted.boardLayout.order;
      const all = this.pages.tabs();
      this.pages.setTabs([
        ...order.flatMap((id) => all.find((tab) => tab.id === id) ?? []),
        ...all.filter((tab) => !order.includes(tab.id)),
      ]);
      if (all.some((tab) => tab.id === persisted.boardLayout!.active))
        this.activeTabId.set(persisted.boardLayout.active);
    }
    // Seed tabs open before schemas arrive; defer schema-dependent processing.
    for (const tab of tabs) {
      this.schemaDiagnosticsPending.add(tab.id);
      this.legacyBooleanPending.add(tab.id);
    }
    try {
      const pending: unknown = JSON.parse(
        globalThis.sessionStorage?.getItem(
          scopedStorageKey("dinkster.pendingEdits"),
        ) ?? "[]",
      );
      if (Array.isArray(pending))
        this.pendingEditRecovery = pending.filter(
          (entry): entry is PendingEditRecovery =>
            entry !== null &&
            typeof entry === "object" &&
            typeof entry.tabId === "string" &&
            entry.invocation !== null &&
            typeof entry.invocation === "object" &&
            typeof entry.invocation.command === "string" &&
            Array.isArray(entry.stack) &&
            entry.stack.every((id: unknown) => typeof id === "string") &&
            Array.isArray(entry.path) &&
            entry.path.every((id: unknown) => typeof id === "string"),
        );
    } catch {
      /* Unavailable browser storage does not block opening a project. */
    }
    this.backendsTick.subscribe(() => {
      this.selectExtensionWorld();
      this.pruneExtensionWorlds();
      this.drainLegacyBooleans();
      this.drainSchemaDiagnostics();
      this.resumePendingEdits();
      for (const tab of this.tabs.get()) this.refreshWorkflowAssets(tab);
    });
    // Mirror tab, document, and active-tab changes back into storage.
    this.tabs.subscribe(() => {
      for (const [controller, { tab }] of this.submissionWorlds) {
        if (
          tab !== undefined &&
          this.liveTabContinuing(tab.store) === undefined
        )
          controller.abort();
      }
      this.selectExtensionWorld();
      this.watchTabDocuments();
      this.schedulePersistTabs();
      this.syncWorkspaceTabs();
    });
    this.activeTabId.subscribe((activeId) => {
      this.rememberActiveDocument();
      this.workflowOpenIntent += 1;
      this.cancelPendingDocumentOpen?.();
      this.boardWorkflowJump.set(undefined);
      this.clearBoardWorkflowPresence();
      this.selectExtensionWorld();
      const glslTarget = this.glslEditorTarget.get();
      if (glslTarget && glslTarget.tabId !== activeId) {
        this.glslEditorTarget.set(undefined);
        this.tabs.update((list) =>
          list.map((tab) =>
            tab.id === glslTarget.tabId && tab.editorKind === GLSL_EDITOR_KIND
              ? { ...tab, editorKind: GRAPH_EDITOR_KIND }
              : tab,
          ),
        );
      }
      this.schedulePersistTabs();
      this.syncWorkspaceTabs();
    });
    this.watchTabDocuments();
    const stopBoardRecovery = this.boards.changed.subscribe(() =>
      this.schedulePersistTabs(),
    );
    const stopPageRecovery = this.pages.changed.subscribe(() =>
      this.schedulePersistTabs(),
    );
    this.unsubscribeBoardRecovery = () => {
      stopBoardRecovery();
      stopPageRecovery();
    };
    this.schedulePersistTabs(); // seed/restored state lands in storage too
    // The debounce is lossy at teardown: an edit made within 400ms of the
    // page going away would never reach storage. pagehide is the last
    // reliable moment to write (fires for close, navigation, AND bfcache
    // entry, unlike beforeunload). Guarded: absent outside the browser.
    globalThis.window?.addEventListener(
      "beforeunload",
      this.handleBeforeUnload,
    );
    globalThis.window?.addEventListener("pagehide", this.handlePageHide);
    globalThis.window?.addEventListener("pageshow", this.handlePageShow);
    this.unsubscribePackLocale = activeLocale.subscribe(() => {
      for (const backend of this.backends.get()) {
        if (backend.protocol === "dinkster")
          void this.refreshPackLocaleOverlay(backend);
      }
    });
    let unregisterAppView: (() => void) | undefined;
    const syncAppView = (): void => {
      if (this.appViewEnabled) {
        if (unregisterAppView) return;
        const unregisterCommand = this.frontendDoors.command(
          "view.toggleAppView",
          {
            get label() {
              return t("command.view.toggleAppView");
            },
            run: () => {
              const tab = this.activeTab();
              if (tab)
                this.setTabEditorKind(
                  tab.id,
                  tab.editorKind === APP_EDITOR_KIND
                    ? GRAPH_EDITOR_KIND
                    : APP_EDITOR_KIND,
                );
            },
          },
        );
        const unregisterBinding = this.keybindings.register({
          command: "view.toggleAppView",
          combo: "Alt+V",
        });
        unregisterAppView = () => {
          unregisterBinding();
          unregisterCommand();
        };
      } else {
        unregisterAppView?.();
        unregisterAppView = undefined;
        for (const tab of this.tabs.get()) {
          if (tab.editorKind === APP_EDITOR_KIND)
            this.setTabEditorKind(tab.id, GRAPH_EDITOR_KIND);
        }
      }
      if (!this.exposureEnabled) {
        for (const [tabId, lens] of this.lenses.get()) {
          if (lens === "exposure") this.setLens(tabId, "standard");
        }
      }
    };
    syncAppView();
    const unsubscribe = this.settings.changed.subscribe(syncAppView);
    this.unsubscribeAppView = () => {
      unsubscribe();
      unregisterAppView?.();
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.persistPendingEdits();
    this.disposed = true;
    this.cancelPendingDocumentOpen?.();
    for (const cancel of this.queueCatalogWaits) cancel();
    for (const controller of this.projectNeedsChecks.values())
      controller.abort();
    this.projectNeedsChecks.clear();
    this.flushPersistTabs(true);
    this.unsubscribeRecoveryChanges();
    this.unsubscribeBoardRecovery();
    this.unsubscribeBoardResults();
    this.unsubscribeRequestFailures();
    this.uninstallBoardPages();
    for (const key of this.advancementPlans.keys()) this.dropAdvancement(key);
    this.boards.dispose();
    for (const projects of this.modelDownloadControllers.values())
      for (const controller of projects.values()) controller.dispose();
    this.modelDownloadControllers.clear();
    this.observedModelDownloads.clear();
    this.modelDownloadTasks.set(new Map());
    this.modelDownloadsChanged.update((revision) => revision + 1);
    this.pages.dispose();
    for (const request of this.pendingComparisonCompiles.values()) {
      if (request.frame !== undefined) cancelAnimationFrame(request.frame);
      if (request.timer !== undefined) clearTimeout(request.timer);
    }
    this.pendingComparisonCompiles.clear();
    this.comparisonCompileWorker.dispose();
    this.availabilityStandsWorker.dispose();
    this.scopeClosureWorker.dispose();
    this.importGeometryWorker.dispose();
    this.workflowThreads.dispose();
    this.replacementWorker.dispose();
    this.selectionScopesWorker.dispose();
    this.unsubscribePackLocale();
    this.unsubscribeAppView();
    for (const submission of this.boardCardSubmissions.get().values())
      submission.controller.abort();
    for (const run of this.boardSectionRuns.get().values())
      run.controller.abort();
    for (const controller of this.submissionWorlds.keys()) controller.abort();
    this.submissionWorlds.clear();
    for (const worlds of this.extensionWorlds.values())
      for (const world of worlds.values()) world.dispose();
    this.extensionWorlds.clear();
    this.selectedExtensionWorld = undefined;
    this.workspaceAuthorityDesired = false;
    this.workflowPersistenceCodec.dispose();
    this.workflowCommandWorker.dispose();
    this.workflowDependenciesWorker.dispose();
    this.disableWorkspaceAuthority(false);
    if (this.persistTimer !== undefined) clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
    for (const watcher of this.persistWatchers.values()) watcher.unsubscribe();
    this.persistWatchers.clear();
    for (const check of this.workflowAssetChecks.values())
      check.controller.abort();
    this.workflowAssetChecks.clear();
    for (const check of this.workflowModelChecks.values())
      check.controller.abort();
    this.workflowModelChecks.clear();
    this.modelReview?.abort();
    this.workspaceEvents?.removeEventListener?.(
      "message",
      this.receiveWorkspaceEvent,
    );
    this.workspaceEvents?.close?.();
    globalThis.removeEventListener?.("storage", this.receiveStorage);
    globalThis.window?.removeEventListener(
      "beforeunload",
      this.handleBeforeUnload,
    );
    globalThis.window?.removeEventListener("pagehide", this.handlePageHide);
    globalThis.window?.removeEventListener("pageshow", this.handlePageShow);
    for (const entry of this.collabTabs.get().values()) {
      entry.presence.dispose();
      entry.session.close();
    }
    for (const cancel of this.supervisorPolls.values()) cancel();
    for (const backend of [
      ...this.backends.get(),
      ...this.retiredBackends.values(),
    ])
      backend.connection.disconnect();
  }

  /** Catalog readiness must not replay input before shared startup is requested. */
  deferPendingEditsUntilWorkspace(): void {
    this.pendingEditRecoveryDeferred = true;
  }

  /**
   * Move every local workflow onto the same-origin SharedWorker authority.
   * Keep local edits if the workspace changes before the opening reply.
   */
  async enableWorkspaceAuthority(
    portFactory?: SharedWorkerPortFactory,
    workspacePortFactory?: WorkspaceWorkerPortFactory,
  ): Promise<void> {
    this.disposed = false;
    this.workspaceAuthorityDesired = true;
    if (this.workspaceAuthorityEnabled) return this.promoteWorkspaceTabs();
    this.workspaceAuthorityEnabled = true;
    const generation = ++this.workspaceAuthorityGeneration;
    this.workspacePortFactory = portFactory;
    this.workspaceTabsPortFactory = workspacePortFactory;
    const openingRecords = this.workspaceTabRecords();
    const activeTab = this.activeTab();
    const liveActive = activeTab?.execution
      ? this.liveTabFor(activeTab.store.doc.lineage)?.id
      : activeTab?.id;
    const openingActive =
      liveActive !== undefined &&
      openingRecords.some((tab) => tab.id === liveActive)
        ? liveActive
        : openingRecords.some((tab) => tab.id === this.workspaceActiveBaseline)
          ? this.workspaceActiveBaseline
          : (openingRecords[0]?.id ?? "");
    this.workspaceTabBaseline = openingRecords;
    this.workspaceActiveBaseline = openingActive;
    try {
      const opened = await SharedWorkerTabConnection.open(
        openingRecords,
        workspacePortFactory,
        this.workspacePersistedRevision,
        openingActive,
        this.workspaceOperationWatermarks,
      );
      if (
        !this.workspaceAuthorityEnabled ||
        generation !== this.workspaceAuthorityGeneration
      ) {
        opened.connection.close();
        return;
      }
      this.workspaceTabConnection = opened.connection;
      this.workspaceOperationSubmission = Promise.resolve();
      this.unsubscribeWorkspaceSnapshots = opened.connection.onSnapshot(
        (snapshot) => this.receiveWorkspaceTabSnapshot(snapshot),
      );
      this.unsubscribeWorkspaceDisconnect = opened.connection.onDisconnect(
        (error) => {
          if (this.workspaceTabConnection === opened.connection)
            void this.reconnectWorkspaceAuthority(error);
        },
      );
      await this.boards.connectNameAuthority(opened.connection);
      this.syncWorkspaceTabs();
      for (const operation of loadWorkspaceOperations()) {
        if (
          (opened.snapshot.operationWatermarks[operation.actorId] ?? -1) <
          operation.sequence
        ) {
          this.submitWorkspaceTabMutation(operation);
        } else removeWorkspaceOperation(operation.opId);
      }
      if (this.workspaceTabPending === 0)
        await this.applyWorkspaceTabSnapshot(opened.snapshot);
      if (
        this.disposed ||
        !this.workspaceAuthorityEnabled ||
        generation !== this.workspaceAuthorityGeneration
      )
        return;
      this.unsubscribeWorkspaceTabs = this.tabs.subscribe(() => {
        this.watchTabDocuments();
        this.schedulePersistTabs();
        this.syncWorkspaceTabs();
        void this.promoteWorkspaceTabs();
      });
    } catch (error) {
      this.workspaceAuthorityEnabled = false;
      this.pendingEditRecoveryDeferred = false;
      this.resumePendingEdits();
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "command",
          "workspace.tabs.failed",
          failureMessage(error, "Shared tab workspace unavailable."),
        ),
      ]);
      throw error;
    }
    await this.promoteWorkspaceTabs();
    this.pendingEditRecoveryDeferred = false;
    this.resumePendingEdits();
  }

  private workspaceTabRecords(
    tabs: readonly Tab[] = this.tabs.get(),
  ): readonly WorkspaceTabRecord[] {
    return tabs
      .filter((tab) => !isReadOnlyTab(tab))
      .map((tab) => ({
        id: tab.id,
        title: tab.title,
        document: tab.store.doc,
        ...(this.savedWorkflows.has(tab.id)
          ? { savedWorkflow: this.savedWorkflows.get(tab.id)! }
          : {}),
        savedWorkflowRevision: this.savedWorkflowRevisions.get(tab.id) ?? 0,
        ...(tab.editorKind !== GRAPH_EDITOR_KIND &&
        !isSessionOnlyEditorKind(tab.editorKind)
          ? { editorKind: tab.editorKind }
          : {}),
      }));
  }

  private workspaceTabMutation(
    before: readonly WorkspaceTabRecord[],
    after: readonly WorkspaceTabRecord[],
    beforeActive = this.workspaceActiveBaseline,
    afterActive = this.activeTabId.get(),
  ): WorkspaceTabMutation | undefined {
    const oldById = new Map(before.map((tab) => [tab.id, tab]));
    const newById = new Map(after.map((tab) => [tab.id, tab]));
    const additions = after.filter((tab) => !oldById.has(tab.id));
    const removals = before
      .filter((tab) => !newById.has(tab.id))
      .map((tab) => tab.id);
    const updates = after
      .filter((tab) => {
        const old = oldById.get(tab.id);
        return (
          old !== undefined &&
          (old.title !== tab.title ||
            old.editorKind !== tab.editorKind ||
            old.savedWorkflow?.token !== tab.savedWorkflow?.token)
        );
      })
      .map(({ id, title, editorKind, savedWorkflow }) => ({
        id,
        ...(oldById.get(id)?.title !== title ? { title } : {}),
        ...(oldById.get(id)?.editorKind !== editorKind
          ? { editorKind: editorKind ?? null }
          : {}),
        ...(savedWorkflow !== undefined &&
        oldById.get(id)?.savedWorkflow?.token !== savedWorkflow.token
          ? {
              savedWorkflow,
              expectedSavedWorkflow:
                oldById.get(id)?.savedWorkflow?.token ?? null,
            }
          : {}),
      }));
    const order = after.map((tab) => tab.id);
    const oldOrder = before.map((tab) => tab.id);
    if (
      additions.length === 0 &&
      removals.length === 0 &&
      updates.length === 0 &&
      order.length === oldOrder.length &&
      order.every((id, index) => oldOrder[index] === id) &&
      beforeActive === afterActive
    )
      return undefined;
    return {
      opId: `${this.workspaceActorId}-tabs-${uuidv4()}`,
      actorId: this.workspaceActorId,
      sequence: this.workspaceMutationSequence++,
      baseRevision: this.workspaceCausalRevision,
      additions,
      allocateTitles: additions.flatMap((tab) => {
        const allocation = this.workflowTitleAllocations.get(tab.id);
        return allocation ? [{ id: tab.id, ...allocation }] : [];
      }),
      removals,
      updates,
      ...(order.length !== oldOrder.length ||
      order.some((id, index) => oldOrder[index] !== id)
        ? { order }
        : {}),
      ...(beforeActive !== afterActive ? { active: afterActive } : {}),
    };
  }

  private syncWorkspaceTabs(): void {
    if (this.applyingWorkspaceTabs || !this.workspaceAuthorityDesired) return;
    const next = this.workspaceTabRecords();
    const active = this.activeTabId.get();
    const synchronizedActive = next.some((tab) => tab.id === active)
      ? active
      : this.workspaceActiveBaseline;
    const mutation = this.workspaceTabMutation(
      this.workspaceTabBaseline,
      next,
      this.workspaceActiveBaseline,
      synchronizedActive,
    );
    this.workspaceTabBaseline = next;
    this.workspaceActiveBaseline = synchronizedActive;
    if (!mutation) return;
    for (const tab of mutation.additions)
      this.workspaceUnacknowledgedTabAdditions.add(tab.id);
    for (const id of mutation.removals)
      this.workspaceUnacknowledgedTabAdditions.delete(id);
    if (this.workspaceTabConnection) this.submitWorkspaceTabMutation(mutation);
    else void this.persistWorkspaceOperation(mutation).catch(() => undefined);
  }

  private async persistWorkspaceOperation(
    mutation: WorkspaceTabMutation,
  ): Promise<void> {
    const storage = recoveryStorage(tabsKey());
    if (!storage) throw new Error("Workspace recovery storage is unavailable");
    const importPending = mutation.additions
      .filter((entry) =>
        [...this.pendingImports.get()].some(
          (store) => store.doc.lineage === entry.id,
        ),
      )
      .map((entry) => entry.id);
    await writeRecoveryStorage(
      storage,
      `${workspaceOperationPrefix()}${mutation.opId}`,
      persistenceJson(
        importPending.length === 0 ? mutation : { ...mutation, importPending },
      ),
    );
  }

  private submitWorkspaceTabMutation(mutation: WorkspaceTabMutation): void {
    const connection = this.workspaceTabConnection;
    if (!connection) return;
    this.workspaceTabPending += 1;
    // Admissions may settle out of order; causal mutations must not.
    const admitted = this.persistWorkspaceOperation(mutation).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const submitted = this.workspaceOperationSubmission.then(async () => {
      const admission = await admitted;
      if (!admission.ok) throw admission.error;
      if (this.workspaceTabConnection !== connection)
        throw new Error("Shared tab connection changed during asset admission");
      return connection.mutate(mutation);
    });
    // Include the accepted metadata snapshot in the publication barrier.
    this.workspaceOperationSubmission = submitted
      .then(
        (snapshot) => {
          if (this.workspaceTabConnection === connection) {
            this.workspaceAcknowledgedOperations.set(
              mutation.opId,
              snapshot.revision,
            );
            for (const tab of snapshot.tabs)
              this.workspaceUnacknowledgedTabAdditions.delete(tab.id);
            this.workspaceTabBuffered = this.newerWorkspaceSnapshot(
              this.workspaceTabBuffered,
              snapshot,
            );
          }
        },
        (error: unknown) => {
          if (this.workspaceTabConnection === connection)
            this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
              diag(
                "error",
                "command",
                "workspace.tabs.mutationFailed",
                failureMessage(error, "Shared tab change failed."),
              ),
            ]);
        },
      )
      .finally(() => {
        if (this.workspaceTabConnection !== connection) return;
        this.workspaceTabPending -= 1;
        if (this.workspaceTabPending === 0 && this.workspaceTabBuffered) {
          const snapshot = this.workspaceTabBuffered;
          this.workspaceTabBuffered = undefined;
          void this.applyWorkspaceTabSnapshot(snapshot);
        }
      })
      .catch(() => undefined);
  }

  private receiveWorkspaceTabSnapshot(snapshot: WorkspaceTabSnapshot): void {
    for (const tab of snapshot.tabs)
      this.workspaceUnacknowledgedTabAdditions.delete(tab.id);
    if (this.workspaceTabPending > 0) {
      this.workspaceTabBuffered = this.newerWorkspaceSnapshot(
        this.workspaceTabBuffered,
        snapshot,
      );
    } else void this.applyWorkspaceTabSnapshot(snapshot);
  }

  private newerWorkspaceSnapshot(
    current: WorkspaceTabSnapshot | undefined,
    incoming: WorkspaceTabSnapshot,
  ): WorkspaceTabSnapshot {
    return current === undefined || incoming.revision > current.revision
      ? incoming
      : current;
  }

  private async applyWorkspaceTabSnapshot(
    snapshot: WorkspaceTabSnapshot,
  ): Promise<void> {
    if (
      !this.workspaceAuthorityEnabled ||
      snapshot.revision < this.workspaceTabRevision ||
      snapshot.revision < this.workspaceTabIncomingRevision
    )
      return;
    this.workspaceTabIncomingRevision = snapshot.revision;
    const sequence = ++this.workspaceSnapshotSequence;
    const generation = this.workspaceAuthorityGeneration;
    const mutationSequence = this.workspaceMutationSequence;
    const current = this.tabs.get();
    const active = this.activeTabId.get();
    const liveById = new Map(
      current.filter((tab) => !isReadOnlyTab(tab)).map((tab) => [tab.id, tab]),
    );
    const incoming = snapshot.tabs.map((record) => {
      const recovery = liveById.has(record.id)
        ? undefined
        : this.workspaceRecoveryDocuments.get(record.id);
      // Only enrich replay of the original creation record, not a later shared replacement.
      return recovery !== undefined &&
        JSON.stringify(record.document) === JSON.stringify(recovery.initial)
        ? { ...record, document: recovery.document }
        : record;
    });
    const opening = this.workspaceTabRevision < 0;
    this.workspaceTabRevision = snapshot.revision;
    this.workspacePersistedRevision = snapshot.revision;
    this.workspaceCausalRevision = Math.max(
      this.workspaceCausalRevision,
      snapshot.revision,
    );
    this.workspaceOperationWatermarks = snapshot.operationWatermarks;
    for (const record of snapshot.tabs)
      this.workspaceUnacknowledgedTabAdditions.delete(record.id);
    // Absence cannot acknowledge an addition that never reached the authority.
    // Keep its local document while independent accepted operations reconcile.
    const unacknowledged = current.filter(
      (tab) =>
        !isReadOnlyTab(tab) &&
        this.workspaceUnacknowledgedTabAdditions.has(tab.id),
    );
    this.workspaceTabBaseline = [
      ...snapshot.tabs,
      ...this.workspaceTabRecords(unacknowledged),
    ];
    this.workspaceActiveBaseline = snapshot.active;
    const nextLive: Tab[] = [];
    let publicationChangedTabs = false;
    this.applyingWorkspaceTabs = true;
    try {
      for (const record of incoming) {
        let tab = liveById.get(record.id);
        if (!tab) {
          tab = this.makeTab(
            record.document,
            record.title,
            undefined,
            record.editorKind ?? GRAPH_EDITOR_KIND,
          );
          if (this.workspaceRecoveryDocuments.has(record.id))
            this.workspaceRecoveredStores.set(tab.store, undefined);
          this.workspaceRecoveryDocuments.delete(record.id);
          this.markTabDirty(tab);
        } else {
          const editorKind = isSessionOnlyEditorKind(tab.editorKind)
            ? tab.editorKind
            : this.availableEditorKind(record.editorKind ?? GRAPH_EDITOR_KIND);
          if (tab.title !== record.title || tab.editorKind !== editorKind) {
            tab = { ...tab, title: record.title, editorKind };
          }
        }
        if (record.savedWorkflow !== undefined) {
          this.savedWorkflows.set(tab.id, record.savedWorkflow);
          this.savedWorkflowRevisions.set(
            tab.id,
            record.savedWorkflowRevision ?? snapshot.revision,
          );
          this.applySavedWorkflow(tab, record.savedWorkflow);
        }
        nextLive.push(tab);
      }
      nextLive.push(...unacknowledged);
      const retained = new Set(nextLive.map((tab) => tab.id));
      for (const tab of current)
        if (!isReadOnlyTab(tab) && !retained.has(tab.id)) {
          this.cleanupClosedTab(tab.id);
        }
      // A shared live tab whose lineage collides with a local frozen tab id
      // displaces the frozen view; drop it and release its pin exactly once,
      // or the duplicate id would leak the pin when the tab closes.
      const frozen = current.filter((tab) => {
        if (!isReadOnlyTab(tab)) return false;
        if (!retained.has(tab.id)) return true;
        if (tab.execution) this.store.release(tab.execution);
        return false;
      });
      const nextTabs = [...nextLive, ...frozen];
      this.tabs.set(nextTabs);
      const localFrozenActive = frozen.some(
        (tab) => tab.id === this.activeTabId.get(),
      );
      if (
        opening &&
        this.activeTabId.get() === active &&
        !localFrozenActive &&
        !this.pages
          .tabs()
          .some((tab) => tab.editorKind === "page" && tab.id === active) &&
        nextLive.some((tab) => tab.id === snapshot.active)
      )
        this.activeTabId.set(snapshot.active);
      else if (
        !this.pages.tabs().some((tab) => tab.id === this.activeTabId.get())
      )
        this.activeTabId.set(nextLive[0]?.id ?? "");
      publicationChangedTabs = this.tabs.get() !== nextTabs;
    } finally {
      this.applyingWorkspaceTabs = false;
    }
    if (publicationChangedTabs) this.syncWorkspaceTabs();
    this.watchTabDocuments();
    this.schedulePersistTabs();
    void this.promoteWorkspaceTabs();
  }

  private disableWorkspaceAuthority(keepLocalTabs: boolean): void {
    if (!this.workspaceAuthorityEnabled) return;
    this.workspaceAuthorityEnabled = false;
    void this.boards.connectNameAuthority(undefined);
    this.workspaceAuthorityGeneration += 1;
    this.unsubscribeWorkspaceTabs?.();
    this.unsubscribeWorkspaceTabs = undefined;
    this.unsubscribeWorkspaceSnapshots?.();
    this.unsubscribeWorkspaceSnapshots = undefined;
    this.unsubscribeWorkspaceDisconnect?.();
    this.unsubscribeWorkspaceDisconnect = undefined;
    if (keepLocalTabs) {
      const replacements = new Map<string, Tab>();
      for (const [id, entry] of this.workspaceSessions) {
        // entry.tab can lag a metadata-only replacement until the next
        // promotion sweep; the live tab carries the current metadata.
        const source =
          this.tabs
            .get()
            .find((tab) => tab.id === id && tab.store === entry.session) ??
          entry.tab;
        const local: Tab = {
          ...this.makeTab(
            entry.session.doc,
            source.title,
            undefined,
            source.editorKind,
          ),
          ...(source.appArrange !== undefined
            ? { appArrange: source.appArrange }
            : {}),
        };
        local.graphStack.set(source.graphStack.get());
        local.instancePath.set(source.instancePath.get());
        replacements.set(id, local);
      }
      this.applyingWorkspaceTabs = true;
      try {
        this.tabs.set(
          this.tabs.get().map((tab) => replacements.get(tab.id) ?? tab),
        );
      } finally {
        this.applyingWorkspaceTabs = false;
      }
    }
    for (const entry of this.workspaceSessions.values()) entry.session.close();
    this.workspaceSessions.clear();
    for (const entry of this.workspacePromotions.values())
      entry.controller.abort();
    this.workspacePromotions.clear();
    this.workspaceTabConnection?.close();
    this.workspaceTabConnection = undefined;
    this.workspaceTabRevision = -1;
    this.workspaceTabIncomingRevision = -1;
    this.workspaceTabPending = 0;
    this.workspaceTabBuffered = undefined;
  }

  private async reconnectWorkspaceAuthority(error: Error): Promise<void> {
    if (
      this.disposed ||
      !this.workspaceAuthorityDesired ||
      this.workspaceReconnectPromise
    )
      return;
    this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
      diag(
        "warning",
        "command",
        "workspace.tabs.reconnecting",
        failureMessage(error, "Shared tab workspace reconnecting."),
      ),
    ]);
    this.disableWorkspaceAuthority(true);
    let delay = 250;
    const reconnect = async (): Promise<void> => {
      while (this.workspaceAuthorityDesired && !this.disposed) {
        try {
          await this.enableWorkspaceAuthority(
            this.workspacePortFactory,
            this.workspaceTabsPortFactory,
          );
          return;
        } catch {
          if (!this.workspaceAuthorityDesired || this.disposed) return;
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
          delay = Math.min(delay * 2, 5_000);
        }
      }
    };
    this.workspaceReconnectPromise = reconnect().finally(() => {
      this.workspaceReconnectPromise = undefined;
    });
    await this.workspaceReconnectPromise;
  }

  private async promoteWorkspaceTabs(): Promise<void> {
    const current = this.tabs.get();
    for (const [id, entry] of this.workspaceSessions) {
      const live = current.find((tab) => tab.id === id);
      // Compare by store identity, not Tab identity: metadata-only tab
      // replacements ({ ...tab, editorKind } and the like) keep the session
      // as their store, and closing it would strand the live tab on a dead
      // session. Adopt the replacement Tab object instead.
      if (live !== undefined && live.store === entry.session) {
        if (live !== entry.tab)
          this.workspaceSessions.set(id, { tab: live, session: entry.session });
        continue;
      }
      entry.session.close();
      this.workspaceSessions.delete(id);
    }
    const pending = current
      .filter(
        (tab) =>
          !isReadOnlyTab(tab) &&
          this.workspaceSessions.get(tab.id)?.tab !== tab &&
          !("status" in tab.store),
      )
      .map((tab) => this.startWorkspaceTabPromotion(tab));
    await Promise.all(pending);
    this.resumePendingEdits();
  }

  private startWorkspaceTabPromotion(tab: Tab): Promise<void> {
    const existing = this.workspacePromotions.get(tab.id);
    if (existing?.tab.store === tab.store) return existing.promise;
    existing?.controller.abort();
    const controller = new AbortController();
    const generation = this.workspaceAuthorityGeneration;
    const promise = this.promoteWorkspaceTab(
      tab,
      generation,
      controller.signal,
    ).finally(() => {
      if (this.workspacePromotions.get(tab.id)?.promise === promise)
        this.workspacePromotions.delete(tab.id);
    });
    this.workspacePromotions.set(tab.id, { tab, promise, controller });
    return promise;
  }

  private async promoteWorkspaceTab(
    tab: Tab,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    // A repeated attempt must still recognize edits made during the first open.
    const base = this.workspacePromotionBases.get(tab.store) ?? {
      document: tab.store.doc,
      revision: tab.store.revision,
    };
    this.workspacePromotionBases.set(tab.store, base);
    const sourceDocument = base.document;
    const sourceRevision = base.revision;
    const registry = (): SchemaRegistry | undefined => {
      const live = this.tabs.get().find((candidate) => candidate.id === tab.id);
      return live
        ? (this.registryForTab(live) ?? this.keptRegistryForTab(live))
        : undefined;
    };
    const resolve = this.resolverWithVirtualNodes(
      Object.defineProperty(
        Object.assign((type: string) => registry()?.resolve(type), {
          typeAcceptance: () => registry()?.resolve.typeAcceptance?.(),
          forEditorRole: (role: string) =>
            registry()?.resolve.forEditorRole?.(role),
        }),
        "typeDisplayNames",
        { get: () => registry()?.typeDisplayNames },
      ),
    );
    let session: SharedDocumentSession | undefined;
    try {
      session = await connectSharedWorkerSession(
        tab.id,
        sourceDocument,
        coreCommandRegistry([], resolve),
        {
          actorId: this.workspaceActorId,
          schemaResolverFor: (document) => documentResolver(document, resolve),
          ...this.geometryResolvers(resolve),
          onConflict: (conflict) =>
            this.reportProblems(tab.id, conflict.diagnostics),
          onError: (message) =>
            this.reportProblems(tab.id, [
              diag("error", "command", "workspace.authority.failed", message),
            ]),
        },
        this.workspacePortFactory,
        () =>
          this.tabs.get().find((candidate) => candidate.id === tab.id)
            ?.store === tab.store
            ? tab.store.doc
            : undefined,
        this.workspaceReplacements.has(tab),
        signal,
        this.workspaceRecoveredStores.has(tab.store),
      );
      const live = this.tabs.get().find((candidate) => candidate.id === tab.id);
      const sourceChanged =
        tab.store.doc !== sourceDocument ||
        tab.store.revision !== sourceRevision;
      const sameDocument =
        canonicalJson(session.doc) === canonicalJson(tab.store.doc);
      const latestWasAdopted = !sourceChanged || sameDocument;
      if (
        generation !== this.workspaceAuthorityGeneration ||
        !this.workspaceAuthorityEnabled ||
        live?.store !== tab.store ||
        this.collabTabs.get().has(tab.id) ||
        !latestWasAdopted
      ) {
        session.close();
        if (live?.store === tab.store && sourceChanged) {
          this.reportProblems(tab.id, [
            diag(
              "error",
              "command",
              "workspace.authority.changedDuringOpen",
              "The workflow changed while its shared workspace was opening; the local edit was kept.",
            ),
          ]);
        }
        return;
      }
      // When the shared document is identical to the local one, the local
      // session's history records still apply: carry them across or every
      // edit dispatched before the promotion landed would silently lose its
      // undo record at the swap. A differing shared document (another window
      // established the workspace first) invalidates the records, so they
      // stay behind.
      if (sameDocument) {
        session.adoptHistory(tab.store.historySnapshot());
        const kept = this.keptNumberFixes.get(tab.store);
        if (kept !== undefined)
          this.keptNumberFixes.set(session, new Map(kept));
        const deferred = this.deferredImportedRecoveries.get(tab.store);
        if (deferred !== undefined)
          this.deferredImportedRecoveries.set(session, deferred);
        if (this.incompleteImportSessions.has(tab.store))
          this.incompleteImportSessions.add(session);
      }
      const current = live;
      const backend = this.backendForTab(current);
      const replacement: Tab = { ...current, store: session };
      const comparison = this.comparisonCompiles.get(current);
      if (
        sameDocument &&
        comparison &&
        sameExecutionDocument(comparison.document, current.store.doc) &&
        comparison.registry === this.registryForTab(current) &&
        comparison.connection === backend.id &&
        comparison.extensions === this.extensionRevision.get()
      ) {
        // Proven continuation preserves comparison recipes, not a current-session
        // artifact: the cached store remains the predecessor for full compiles.
        this.comparisonCompiles.set(replacement, {
          ...comparison,
          document: session.doc,
        });
      }
      const recipe = this.liveRecipes.get(current);
      if (
        sameDocument &&
        recipe &&
        sameExecutionDocument(recipe.document, current.store.doc) &&
        recipe.registry === this.registryForTab(current) &&
        recipe.connection === backend.id &&
        recipe.extensions === this.extensionRevision.get()
      ) {
        this.liveRecipes.set(replacement, { ...recipe, document: session.doc });
      }
      // The swap strands in-flight advancement plans keyed to the old store
      // identity (combo refresh responses, queued run completions); record
      // the continuation so they follow the live session instead of dying,
      // and keep their mutation tracking watching the session that now
      // publishes the document.
      this.sessionContinuations.set(tab.store, {
        session,
        ...(sameDocument
          ? { previous: tab.store.doc, adopted: session.doc }
          : {}),
      });
      this.adoptControllerMutations(tab.store, session);
      this.reconcileDocumentPersistenceRevision(
        tab.id,
        tab.store.doc,
        session.doc,
      );
      reconcileGraphNavigation(replacement);
      this.workspaceSessions.set(tab.id, { tab: replacement, session });
      this.tabs.set(
        this.tabs
          .get()
          .map((candidate) =>
            candidate === current ? replacement : candidate,
          ),
      );
      const saved = this.savedWorkflows.get(tab.id);
      if (saved) this.applySavedWorkflow(replacement, saved);
      // Untouched authority adopts recovery before this point. Only an edited,
      // differing authority leaves a restored document needing its own identity.
      if (this.workspaceRecoveredStores.has(tab.store) && !sameDocument) {
        const document = { ...tab.store.doc, lineage: asLineageId(uuidv4()) };
        const recovered = this.makeTab(
          document,
          `${current.title} (recovered)`,
          undefined,
          current.editorKind,
        );
        this.setSavedWorkflow(recovered.id, { token: uuidv4() });
        this.tabTargets.update((targets) =>
          new Map(targets).set(recovered.id, backend.id),
        );
        this.markTabDirty(recovered);
        const time = this.workspaceRecoveredStores.get(tab.store);
        this.reportRecoveredWorkflow(recovered, {
          title: current.title,
          ...(time === undefined ? {} : { time }),
        });
        batch(() => {
          this.tabs.update((tabs) =>
            tabs.flatMap((candidate) =>
              candidate.id === tab.id ? [candidate, recovered] : [candidate],
            ),
          );
          this.activeTabId.set(recovered.id);
        });
      }
    } catch (error) {
      session?.close();
      if (signal.aborted) return;
      this.reportProblems(tab.id, [
        diag(
          "error",
          "command",
          "workspace.authority.failed",
          failureMessage(error, "Shared workspace unavailable."),
        ),
      ]);
    }
  }

  // -- Open-tab persistence ---------------------------------------------------

  /**
   * Per-live-tab document subscriptions feeding the persistence mirror,
   * keyed by tab id but OWNED by the exact Tab object: a same-lineage
   * replacement reuses the id with a new session, and a watcher left on
   * the old session would silently stop persisting (and dirty-marking)
   * the replacement's edits.
   */
  private readonly persistWatchers = new Map<
    string,
    {
      tab: Tab;
      unsubscribe: () => void;
    }
  >();
  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  private viewPersistTimer: ReturnType<typeof setTimeout> | undefined;

  private schedulePersistTabViews(): void {
    if (this.viewPersistTimer !== undefined)
      clearTimeout(this.viewPersistTimer);
    this.viewPersistTimer = setTimeout(() => this.persistTabViewsNow(), 400);
  }

  private persistTabViewsNow(): void {
    if (this.viewPersistTimer !== undefined)
      clearTimeout(this.viewPersistTimer);
    this.viewPersistTimer = undefined;
    try {
      for (const [id, state] of this.tabViewStates.get()) {
        globalThis.localStorage?.setItem(
          `${tabViewPrefix(id)}${this.workspaceActorId}`,
          JSON.stringify(state),
        );
      }
    } catch {
      // A storage failure cannot interrupt an editor gesture.
    }
  }

  private markDocumentPersistenceDirty(tabId: string): void {
    this.documentPersistenceDirty.add(tabId);
  }

  private reconcileDocumentPersistenceRevision(
    tabId: string,
    previous: WorkflowDocument,
    replacement: WorkflowDocument,
  ): void {
    const changed = JSON.stringify(previous) !== JSON.stringify(replacement);
    if (changed) this.documentPersistenceDirty.add(tabId);
  }

  private readonly workflowAssetChecks = new Map<
    DocumentSession,
    {
      readonly backend: Backend;
      readonly registry: SchemaRegistry | undefined;
      readonly generation: number;
      document: WorkflowDocument;
      readonly unresolvedFiles: readonly WorkflowNamedAssetOccurrence[];
      readonly wiredOccurrences: ReadonlySet<string>;
      readonly signature: string;
      readonly status: ConnectionStatus;
      readonly controller: AbortController;
      completion: Promise<void>;
      retryMissing: (() => void) | undefined;
    }
  >();
  private readonly workflowAssetLocations = new WeakMap<
    DocumentSession,
    Map<string, AssetLocationHint>
  >();
  private workflowOpenIntent = 0;
  private cancelPendingDocumentOpen: (() => void) | undefined;

  private readonly workflowModelChecks = new Map<
    DocumentSession,
    {
      readonly backend: Backend;
      readonly registry: SchemaRegistry | undefined;
      document: WorkflowDocument;
      models: readonly WorkflowNamedAssetOccurrence[];
      readonly signature: string;
      readonly status: ConnectionStatus;
      readonly controller: AbortController;
    }
  >();

  readonly workflowThreads = new WorkflowThreadPool();
  private readonly emptyDependencySchemas = new Map<string, NodeSchema>();
  readonly workflowDependenciesChanged = createSignal(0);
  private readonly workflowDependenciesWorker = new WorkflowViewWorker<
    WorkflowDependenciesInput,
    WorkflowDependencies
  >(
    () => {
      throw new Error("Workflow dependencies run on the workflow thread");
    },
    workflowDependencies,
    () => {
      if (!this.disposed) {
        for (const tab of this.tabs.get()) void this.refreshWorkflowAssets(tab);
        this.workflowDependenciesChanged.update((version) => version + 1);
      }
    },
    {
      executionOnly: true,
      thread: {
        pool: this.workflowThreads,
        kind: "dependencies",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );

  private refreshWorkflowModels(
    tab: Tab,
    models: readonly WorkflowNamedAssetOccurrence[],
  ): void {
    const backend = this.backendForTab(tab);
    const registry = this.registryForTab(tab);
    const document = tab.store.doc;
    const occurrences =
      registry === undefined || backend.protocol !== "dinkster"
        ? []
        : models.filter((occurrence) => occurrence.asset === undefined);
    const signature = JSON.stringify(occurrences);
    const status = backend.connection.status.get();
    const previous = this.workflowModelChecks.get(tab.store);
    if (
      previous?.backend === backend &&
      !previous.controller.signal.aborted &&
      previous.registry === registry &&
      previous.signature === signature &&
      previous.status === status
    ) {
      previous.document = document;
      previous.models = models;
      return;
    }
    previous?.controller.abort();
    const check = {
      backend,
      registry,
      document,
      models,
      signature,
      status,
      controller: new AbortController(),
    };
    this.workflowModelChecks.set(tab.store, check);
    const isCurrent = (): boolean =>
      !this.disposed &&
      !check.controller.signal.aborted &&
      this.workflowModelChecks.get(tab.store) === check &&
      this.tabs.get().includes(tab) &&
      tab.store.doc === check.document &&
      this.backendForTab(tab) === backend &&
      this.registryForTab(tab) === registry &&
      !this.workflowCatalogPending(tab);
    const publish = (diagnostics: readonly Diagnostic[]): void => {
      if (!isCurrent()) return;
      const existing = this.problems
        .get()
        .filter(
          (problem) =>
            problem.owner === tab.id &&
            problem.code.startsWith("model.availability."),
        );
      if (
        JSON.stringify(
          existing.map(({ owner: _owner, ...problem }) => problem),
        ) === JSON.stringify(diagnostics)
      )
        return;
      this.problems.update((problems) => [
        ...problems.filter(
          (problem) =>
            problem.owner !== tab.id ||
            !problem.code.startsWith("model.availability."),
        ),
        ...diagnostics.map((diagnostic) => ({ ...diagnostic, owner: tab.id })),
      ]);
    };
    const problem = (
      occurrence: WorkflowNamedAssetOccurrence,
      state: string,
      params: Record<string, string> = {},
      plannable = false,
    ): Diagnostic =>
      diag(
        "error",
        "validation",
        `model.availability.${state}`,
        t(`modelPresence.${state}`, {
          name: occurrence.name,
          backend: backend.label,
          ...params,
        }),
        {
          refs: [
            {
              graphId: occurrence.graph,
              nodeId: occurrence.node,
              valueKey: occurrence.input,
              direction: "input",
            },
          ],
          ...(occurrence.instancePath === undefined
            ? {}
            : {
                anchor: {
                  occurrence: {
                    instancePath: occurrence.instancePath.map(asNodeId),
                    node: asNodeId(occurrence.node),
                  },
                },
              }),
          data: {
            name: occurrence.name,
            kind: occurrence.kind,
            graph: occurrence.graph,
            node: occurrence.node,
            input: occurrence.input,
            backend: backend.id,
            plannable,
          },
        },
      );
    const invalid = occurrences
      .filter((occurrence) => !occurrence.valid)
      .map((occurrence) => problem(occurrence, "invalid"));
    const wanted = occurrences.filter((occurrence) => occurrence.valid);
    // Keep an open problem box stable during a fresh read, but never retain another binding's result.
    publish([
      ...invalid,
      ...this.problems
        .get()
        .filter(
          (entry) =>
            entry.owner === tab.id &&
            entry.code.startsWith("model.availability.") &&
            entry.code !== "model.availability.invalid" &&
            entry.data?.["backend"] === backend.id &&
            wanted.some(
              (item) =>
                item.graph === entry.data?.["graph"] &&
                item.node === entry.data["node"] &&
                item.input === entry.data["input"] &&
                item.name === entry.data["name"] &&
                item.kind === entry.data["kind"] &&
                JSON.stringify(item.instancePath) ===
                  JSON.stringify(entry.anchor?.occurrence?.instancePath),
            ),
        ),
    ]);
    if (backend.protocol !== "dinkster" || wanted.length === 0) return;
    const requirements = wanted.map(({ name, kind }) => ({ name, kind }));
    const read = sharedPageRead(
      backend.connection,
      JSON.stringify([
        "model-presence",
        backend.connection.principalGeneration.get(),
        requirements,
      ]),
      () =>
        backend.connection.checkModelPresence(
          requirements,
          AbortSignal.timeout(5000),
        ),
      () => !this.workflowCatalogPending(tab),
    );
    const publishRows = (rows: Awaited<ReturnType<typeof read>>): void => {
      publish([
        ...invalid,
        ...rows.flatMap((row, index) => {
          if (row.status === "local") return [];
          const locations =
            row.status === "folder-disabled" ? row.disabledLocations : [];
          const folder = locations[0] ?? "";
          return [
            problem(
              wanted[index]!,
              row.status,
              {
                folder:
                  locations.length > 1
                    ? t("modelPresence.moreFolders", {
                        folder,
                        count: locations.length - 1,
                      })
                    : folder,
              },
              row.status === "missing" && row.plannable,
            ),
          ];
        }),
      ]);
    };
    const retained = retainedPageValue(read);
    if (retained !== undefined) publishRows(retained);
    const unchecked = (): void => {
      if (retained !== undefined) return;
      publish([
        ...invalid,
        diag(
          "warning",
          "validation",
          "model.availability.unchecked",
          t("modelPresence.unchecked", { backend: backend.label }),
        ),
      ]);
    };
    if (status !== "connected") return;
    const signal = AbortSignal.any([
      check.controller.signal,
      AbortSignal.timeout(5000),
    ]);
    void read()
      .then((rows) => {
        if (!isCurrent()) return;
        if (signal.aborted) return unchecked();
        publishRows(rows);
      })
      .catch(unchecked);
  }

  /** Missing model identities and their diagnostics from the current workflow checks. */
  missingWorkflowModels(tab: Tab):
    | {
        readonly models: readonly ModelDownloadRequirement[];
        readonly diagnostics: readonly Diagnostic[];
      }
    | undefined {
    const check = this.workflowModelChecks.get(tab.store);
    const backend = this.backendForTab(tab);
    const current = (): boolean =>
      !this.disposed &&
      this.tabs.get().includes(tab) &&
      check?.document === tab.store.doc &&
      check.backend === this.backendForTab(tab) &&
      check.registry === this.registryForTab(tab);
    if (!current() || backend.protocol !== "dinkster") return undefined;
    const ownedProblems = this.problems
      .get()
      .filter((entry) => entry.owner === tab.id);
    const problems = ownedProblems.filter(
      (entry) =>
        entry.code === "model.availability.missing" &&
        entry.data?.["backend"] === backend.id &&
        typeof entry.data["name"] === "string" &&
        typeof entry.data["kind"] === "string",
    );
    const registry = this.registryForTab(tab);
    const exactProblems =
      this.workflowAssetChecks.get(tab.store)?.backend === backend
        ? ownedProblems.filter(
            (entry) => entry.code === "asset.availability.missing",
          )
        : [];
    const matches = (
      entry: Diagnostic,
      occurrence: WorkflowNamedAssetOccurrence,
    ): boolean =>
      occurrence.asset !== undefined &&
      entry.data?.["digest"] === occurrence.asset.digest &&
      entry.data["graph"] === occurrence.graph &&
      entry.data["node"] === occurrence.node &&
      entry.data["input"] === occurrence.input;
    const exactOccurrences =
      exactProblems.length === 0
        ? []
        : check!.models.filter((occurrence) =>
            exactProblems.some((entry) => matches(entry, occurrence)),
          );
    const exactModels = exactOccurrences.map(
      (occurrence): ModelDownloadRequirement => ({
        name: occurrence.name,
        kind: occurrence.kind,
        asset: occurrence.asset!,
      }),
    );
    const keys = new Set<string>();
    const models = [
      ...problems.map(
        (entry): ModelDownloadRequirement => ({
          name: entry.data!["name"] as string,
          kind: entry.data!["kind"] as string,
        }),
      ),
      ...exactModels,
    ].filter((requirement) => {
      const key = JSON.stringify([
        requirement.name,
        requirement.kind,
        requirement.asset?.digest,
      ]);
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });
    return {
      models,
      diagnostics: [
        ...problems,
        ...exactProblems.filter((entry) =>
          exactOccurrences.some((occurrence) => matches(entry, occurrence)),
        ),
      ],
    };
  }

  /** Reuse current availability and background compile results; edits never compile on the page. */
  /** Whether an edit touched any node or enclosing subgraph instance referenced by active missing-asset checks. */
  missingRunAssetChanged(
    tab: Tab,
    previous: WorkflowDocument,
    current: WorkflowDocument,
  ): boolean {
    if (previous === current || isReadOnlyTab(tab)) return false;
    const check = this.workflowAssetChecks.get(tab.store);
    if (check === undefined) return false;
    if (previous.root !== current.root) return true;
    const pathTouched = (
      graph: string,
      node: string,
      path: readonly string[] | undefined,
    ): boolean => {
      const beforeGraph = previous.graphs[graph];
      const afterGraph = current.graphs[graph];
      if (
        beforeGraph?.nodes[node] !== afterGraph?.nodes[node] ||
        beforeGraph?.links !== afterGraph?.links ||
        beforeGraph?.nets !== afterGraph?.nets ||
        beforeGraph?.boundary !== afterGraph?.boundary
      )
        return true;
      let parent: string = current.root;
      for (const instance of path ?? []) {
        const oldParentGraph = previous.graphs[parent];
        const newParentGraph = current.graphs[parent];
        const oldParent = oldParentGraph?.nodes[instance];
        const newParent = newParentGraph?.nodes[instance];
        if (
          oldParent !== newParent ||
          oldParentGraph?.links !== newParentGraph?.links ||
          oldParentGraph?.nets !== newParentGraph?.nets ||
          oldParentGraph?.boundary !== newParentGraph?.boundary
        )
          return true;
        const child =
          newParent === undefined ? undefined : subgraphDefIdOf(newParent.type);
        if (child === undefined) return true;
        parent = child;
      }
      return false;
    };
    for (const field of check.unresolvedFiles) {
      if (pathTouched(field.graph, field.node, field.instancePath)) return true;
    }
    for (const problem of this.problems.get()) {
      if (
        problem.owner !== tab.id ||
        (problem.code !== "model.availability.missing" &&
          problem.code !== "asset.availability.missing")
      )
        continue;
      const ref = problem.refs?.[0];
      if (
        ref?.graphId !== undefined &&
        ref.nodeId !== undefined &&
        pathTouched(
          ref.graphId,
          ref.nodeId,
          problem.anchor?.occurrence?.instancePath,
        )
      )
        return true;
    }
    return false;
  }

  missingRunAssets(tab: Tab): {
    readonly files: number;
    readonly models: number;
    readonly diagnostics: readonly Diagnostic[];
  } {
    const check = this.workflowAssetChecks.get(tab.store);
    const backend = this.backendForTab(tab);
    if (isReadOnlyTab(tab) || check?.backend !== backend)
      return { files: 0, models: 0, diagnostics: [] };
    const currentResult = this.previewComparisonCompile(tab);
    const cached =
      this.liveRecipes.get(tab) ?? this.comparisonCompiles.get(tab);
    const held = cached?.connection === backend.id ? cached : undefined;
    const result = currentResult ?? held?.result;
    if (result === undefined) return { files: 0, models: 0, diagnostics: [] };
    const observations =
      currentResult === undefined && held
        ? [check.document, held.document]
        : [check.document];
    const unchangedBinding = (
      graph: string,
      node: string,
      input: string,
      path: readonly string[] = [],
    ): boolean =>
      observations.every((document) => {
        const current = tab.store.doc;
        if (current.root !== document.root) return false;
        const before = document.graphs[graph];
        const after = current.graphs[graph];
        const oldNode = before?.nodes[node];
        const newNode = after?.nodes[node];
        if (
          !oldNode ||
          !newNode ||
          oldNode.type !== newNode.type ||
          oldNode.mode !== newNode.mode ||
          oldNode.dynamic !== newNode.dynamic ||
          oldNode.values[input] !== newNode.values[input] ||
          before?.links !== after?.links ||
          before?.nets !== after?.nets ||
          before?.boundary !== after?.boundary
        )
          return false;
        let parent: string = current.root;
        for (const instance of path) {
          const oldGraph = document.graphs[parent];
          const newGraph = current.graphs[parent];
          if (
            oldGraph?.links !== newGraph?.links ||
            oldGraph?.nets !== newGraph?.nets ||
            oldGraph?.boundary !== newGraph?.boundary
          )
            return false;
          const oldParent = oldGraph?.nodes[instance];
          const newParent = newGraph?.nodes[instance];
          if (
            !oldParent ||
            !newParent ||
            oldParent.type !== newParent.type ||
            oldParent.mode !== newParent.mode ||
            oldParent.values !== newParent.values ||
            oldParent.dynamic !== newParent.dynamic
          )
            return false;
          const child = subgraphDefIdOf(newParent.type);
          if (child === undefined) return false;
          parent = child;
        }
        return parent === graph;
      });
    const included = result.ok
      ? new Set(Object.values(result.artifact.provenance.toSource))
      : undefined;
    const wanted = (nodeId: string, path?: readonly string[]): boolean =>
      path !== undefined &&
      (included ?? check.wiredOccurrences).has(
        occurrenceKey({
          instancePath: path.map(asNodeId),
          node: asNodeId(nodeId),
        }),
      );
    const diagnostics: Diagnostic[] = check.unresolvedFiles
      .filter(
        (field) =>
          wanted(field.node, field.instancePath) &&
          unchangedBinding(
            field.graph,
            field.node,
            field.input,
            field.instancePath,
          ),
      )
      .map((field) => {
        const name =
          field.name.split(/[\\/]/).filter(Boolean).at(-1) ?? field.name;
        return diag(
          "warning",
          "schema",
          "widget.ASSET.unresolvedImport",
          `${name} could not be found. Click to choose a file.`,
          {
            refs: [
              {
                graphId: field.graph,
                nodeId: field.node,
                valueKey: field.input,
                direction: "input",
              },
            ],
            anchor: {
              occurrence: {
                instancePath: (field.instancePath ?? []).map(asNodeId),
                node: asNodeId(field.node),
              },
            },
            data: {
              requested: field.name,
              expectedKind: field.kind || "unspecified",
            },
          },
        );
      });
    for (const problem of this.problems.get()) {
      if (
        problem.owner !== tab.id ||
        (problem.code !== "model.availability.missing" &&
          problem.code !== "asset.availability.missing")
      )
        continue;
      const ref = problem.refs?.[0];
      if (
        ref?.graphId !== undefined &&
        ref.nodeId !== undefined &&
        ref.valueKey !== undefined &&
        unchangedBinding(
          ref.graphId,
          ref.nodeId,
          ref.valueKey,
          problem.anchor?.occurrence?.instancePath,
        ) &&
        wanted(
          ref.nodeId,
          problem.anchor?.occurrence?.instancePath ??
            (ref.graphId === tab.store.doc.root ? [] : undefined),
        )
      )
        diagnostics.push(problem);
    }
    const files = new Set<string>(),
      models = new Set<string>();
    for (const problem of diagnostics) {
      const model =
        problem.code === "model.availability.missing" ||
        String(problem.data?.["kind"] ?? "").startsWith("model/");
      const key = String(
        problem.data?.["digest"] ??
          JSON.stringify([
            problem.data?.["kind"] ?? problem.data?.["expectedKind"],
            problem.data?.["requested"] ?? problem.data?.["name"],
          ]),
      );
      (model ? models : files).add(key);
    }
    return { files: files.size, models: models.size, diagnostics };
  }

  /** Review this workflow's missing models only while its checked document and backend remain current. */
  reviewModelDownload(tab: Tab, diagnostic?: Diagnostic): void {
    const missing = this.missingWorkflowModels(tab);
    if (
      !missing?.models.length ||
      (diagnostic !== undefined && !missing.diagnostics.includes(diagnostic))
    )
      return;
    const registry = this.registryForTab(tab);
    const exact =
      diagnostic?.code === "asset.availability.missing" &&
      registry !== undefined
        ? workflowModelOccurrences(
            tab.store.doc,
            registry.resolve,
            lookupAnswersOf(this.backendForTab(tab).lookups),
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
    this.openModelDownloads(this.backendForTab(tab), missing.models, {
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
      this.disposed ||
      backend.protocol !== "dinkster" ||
      !this.backends.get().includes(backend) ||
      models.length === 0
    )
      return;
    const { tab, workflowTitle } = options;
    const document = tab?.store.doc;
    const registry = tab && this.registryForTab(tab);
    const project = activeProjectId();
    const current = (): boolean =>
      !this.disposed &&
      activeProjectId() === project &&
      this.backends.get().includes(backend) &&
      !options.signal?.aborted &&
      (options.stillCurrent?.() ?? true) &&
      (!tab ||
        (this.tabs.get().includes(tab) &&
          this.backendForTab(tab) === backend &&
          tab.store.doc === document &&
          this.registryForTab(tab) === registry));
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
      this.backendsTick.subscribe(invalidate),
      ...(tab
        ? [
            this.tabs.subscribe(invalidate),
            tab.store.document.subscribe(invalidate),
          ]
        : []),
    ];
    installAssetConsent({
      models,
      ...(workflowTitle === undefined ? {} : { workflowTitle }),
      slot: this.assetConsent,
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
        await backend.connection.setModelLocationEnabled(location, true);
      },
      unhideModel: async (identity) => {
        await backend.connection.unhideModel(identity);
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
      !this.tabs.get().includes(tab) ||
      !this.problems
        .get()
        .some((entry) => entry === diagnostic && entry.owner === tab.id) ||
      (diagnostic.code !== "model.availability.model-hidden" &&
        diagnostic.code !== "model.availability.folder-disabled")
    )
      return;
    const backend = this.backendForTab(tab);
    if (diagnostic.data?.["backend"] !== backend.id) return;
    this.storageOpenRequest.set({
      id: backend.id,
      hiddenModels: diagnostic.code === "model.availability.model-hidden",
    });
  }

  private locateModelDownload(
    tab: Tab,
    backend: Backend,
    requirement: ModelDownloadRequirement,
    status: "duplicate" | "destination-required",
  ): void {
    if (
      this.disposed ||
      !this.tabs.get().includes(tab) ||
      this.backendForTab(tab) !== backend
    )
      return;
    if (status === "destination-required") {
      this.storageOpenRequest.set({ id: backend.id, hiddenModels: false });
      return;
    }
    const registry = this.registryForTab(tab);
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
    this.activeTabId.set(tab.id);
    this.diagnosticFocus.set({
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

  private refreshWorkflowAssets(tab: Tab): Promise<void> {
    if (this.disposed || isReadOnlyTab(tab)) return Promise.resolve();
    const backend = this.backendForTab(tab);
    if (this.workflowCatalogPending(tab)) {
      const assets = this.workflowAssetChecks.get(tab.store);
      const models = this.workflowModelChecks.get(tab.store);
      assets?.controller.abort();
      models?.controller.abort();
      if (
        (assets && assets.backend !== backend) ||
        (models && models.backend !== backend)
      ) {
        this.problems.update((problems) =>
          problems.filter(
            (problem) =>
              problem.owner !== tab.id ||
              (!problem.code.startsWith("asset.availability.") &&
                !problem.code.startsWith("model.availability.") &&
                problem.code !== "asset.facts.failed"),
          ),
        );
      }
      return Promise.resolve();
    }
    const registry = this.registryForTab(tab);
    const document = tab.store.doc;
    const generation = backend.lookupGeneration.get();
    const status = backend.connection.status.get();
    const previous = this.workflowAssetChecks.get(tab.store);
    if (
      previous?.backend === backend &&
      !previous.controller.signal.aborted &&
      previous.registry === registry &&
      previous.generation === generation &&
      previous.status === status &&
      sameExecutionDocument(previous.document, document)
    ) {
      previous.document = document;
      const modelCheck = this.workflowModelChecks.get(tab.store);
      if (
        modelCheck?.backend === backend &&
        modelCheck.registry === registry &&
        modelCheck.status === status
      ) {
        modelCheck.document = document;
      }
      return previous.completion;
    }
    const snapshot = this.workflowDependenciesWorker.snapshot(
      tab.id,
      {
        document,
        schemas: usedSchemasForMap(
          document,
          registry?.schemas ?? this.emptyDependencySchemas,
          this.virtualNodeSchemas(),
        ),
        authoritativeSchemas: registry !== undefined,
        typeDisplayNames: registry?.resolve.typeDisplayNames,
        typeAcceptance: registry?.resolve.typeAcceptance?.(),
        lookupEntries: backend.lookups.snapshotEntries(),
      },
      JSON.stringify([backend.id, generation]),
    );
    if (snapshot.pending || snapshot.result === undefined) {
      return snapshot.completion.then(
        () => this.workflowAssetChecks.get(tab.store)?.completion,
      );
    }
    const occurrences = snapshot.result.assets;
    const models = snapshot.result.models;
    const unresolvedFiles = snapshot.result.unresolvedFiles;
    const wiredOccurrences = snapshot.result.wiredOccurrences;
    this.refreshWorkflowModels(tab, models);
    const signature = JSON.stringify([
      occurrences,
      models,
      unresolvedFiles,
      [...wiredOccurrences],
    ]);
    if (
      previous?.backend === backend &&
      !previous.controller.signal.aborted &&
      previous.registry === registry &&
      previous.generation === generation &&
      previous.signature === signature &&
      previous.status === status
    ) {
      previous.document = document;
      this.refreshWorkflowFileFacts(tab, occurrences);
      return previous.completion;
    }
    previous?.controller.abort();
    const check = {
      backend,
      registry,
      generation,
      document,
      unresolvedFiles,
      wiredOccurrences,
      signature,
      status,
      controller: new AbortController(),
      completion: Promise.resolve(),
      retryMissing: undefined as (() => void) | undefined,
    };
    this.workflowAssetChecks.set(tab.store, check);
    const isCurrent = (): boolean =>
      !this.disposed &&
      !check.controller.signal.aborted &&
      this.workflowAssetChecks.get(tab.store) === check &&
      this.tabs.get().includes(tab) &&
      this.backendForTab(tab) === backend &&
      tab.store.doc === check.document &&
      this.registryForTab(tab) === registry &&
      backend.lookupGeneration.get() === generation &&
      !this.workflowCatalogPending(tab);
    const publish = (diagnostics: readonly Diagnostic[]): void => {
      if (!isCurrent()) return;
      this.refreshWorkflowFileFacts(tab, occurrences, diagnostics);
    };
    if (backend.protocol !== "dinkster" || occurrences.length === 0) {
      publish([]);
      return check.completion;
    }
    const digests = [
      ...new Set(occurrences.map(({ asset }) => asset.digest)),
    ].sort();
    const read = sharedPageRead(
      backend.connection,
      JSON.stringify([
        "asset-presence",
        backend.connection.principalGeneration.get(),
        "local",
        digests,
      ]),
      () =>
        backend.connection.checkAssetAvailability(digests, {
          scope: "local",
          signal: AbortSignal.timeout(5000),
        }),
      () => !this.workflowCatalogPending(tab),
    );
    let latestRows = retainedPageValue(read);
    const publishRows = (rows: Awaited<ReturnType<typeof read>>): void => {
      latestRows = rows;
      const missing = new Set(
        rows.filter((row) => row.status === "missing").map((row) => row.digest),
      );
      publish(
        occurrences
          .filter(({ asset }) => missing.has(asset.digest))
          .map((occurrence) => {
            const { graph, node, input, index, asset } = occurrence;
            const hint =
              this.workflowAssetLocations.get(tab.store)?.get(asset.digest) ??
              savedAssetLocation(tab.store.doc, occurrence);
            const model = models.find(
              (entry) =>
                entry.graph === graph &&
                entry.node === node &&
                entry.input === input &&
                entry.asset?.digest === asset.digest,
            );
            return diag(
              "warning",
              "validation",
              "asset.availability.missing",
              `${asset.name} is missing on ${backend.label}: ${graph}/${node}/${input} [${index + 1}].`,
              {
                refs: [
                  {
                    graphId: graph,
                    nodeId: node,
                    valueKey: input,
                    direction: "input",
                  },
                ],
                ...(occurrence.instancePath === undefined
                  ? {}
                  : {
                      anchor: {
                        occurrence: {
                          instancePath: occurrence.instancePath.map(asNodeId),
                          node: asNodeId(node),
                        },
                      },
                    }),
                data: {
                  name: asset.name,
                  backend: backend.label,
                  graph,
                  node,
                  input,
                  nodeMessage: missingAssetText(asset.name, backend.label),
                  digest: asset.digest,
                  virtualPath: asset.virtualPath,
                  index,
                  ...(model === undefined ? {} : { kind: model.kind }),
                  ...(hint
                    ? {
                        lastKnownMachine: hint.machine,
                        lastKnownPaths: [...hint.paths],
                      }
                    : {}),
                },
              },
            );
          }),
      );
    };
    const retained = retainedPageValue(read);
    if (retained !== undefined) publishRows(retained);
    else publish([]);
    const unchecked = (): void => {
      if (retained !== undefined) return;
      publish([
        diag(
          "warning",
          "validation",
          "asset.availability.unchecked",
          `Could not check workflow asset presence on ${backend.label}. No files were acquired.`,
        ),
      ]);
    };
    if (status !== "connected") return check.completion;
    let retrying = true;
    let retryRequested = false;
    const finishPresenceRead = (): void => {
      retrying = false;
      if (!retryRequested) return;
      retryRequested = false;
      check.retryMissing?.();
    };
    check.retryMissing = () => {
      if (!isCurrent()) return;
      if (retrying) {
        retryRequested = true;
        return;
      }
      const missing =
        latestRows
          ?.filter((row) => row.status === "missing")
          .map((row) => row.digest) ?? [];
      if (missing.length === 0) return;
      retrying = true;
      void requestWithDeadline(
        (signal) =>
          backend.connection.checkAssetAvailability(missing, {
            scope: "local",
            signal,
          }),
        undefined,
        check.controller.signal,
      )
        .then((answers) => {
          if (!isCurrent()) return;
          const byDigest = new Map(
            answers.map((answer) => [answer.digest, answer]),
          );
          const rows = latestRows!.map(
            (row) => byDigest.get(row.digest) ?? row,
          );
          retainPageValue(read.retained, rows);
          publishRows(rows);
        })
        .catch(() => {
          // An unanswered scan observation leaves the last presence answer visible.
        })
        .finally(finishPresenceRead);
    };
    const signal = AbortSignal.any([
      check.controller.signal,
      AbortSignal.timeout(5000),
    ]);
    const observation = read()
      .then(async (rows) => {
        if (!isCurrent()) return;
        if (signal.aborted) return unchecked();
        publishRows(rows);
        const availableDigests = [
          ...new Set(
            rows
              .filter((row) => row.status === "available")
              .map((row) => row.digest),
          ),
        ];
        if (availableDigests.length === 0) return;
        const recordLocations = (digest: string, paths: readonly string[]) => {
          if (!isCurrent() || signal.aborted || paths.length === 0) return;
          let observed = this.workflowAssetLocations.get(tab.store);
          if (!observed)
            this.workflowAssetLocations.set(tab.store, (observed = new Map()));
          observed.set(digest, { machine: backend.label, paths: [...paths] });
        };
        if (
          availableDigests.length > 1 &&
          typeof backend.connection.fetchAssetLocationsBatch === "function"
        ) {
          await backend.connection
            .fetchAssetLocationsBatch(availableDigests, signal)
            .then((batch) => {
              for (const [digest, locations] of batch) {
                recordLocations(
                  digest,
                  locations.map((location) => location.path),
                );
              }
            })
            .catch(() => undefined); // Operator location access is optional; presence remains authoritative.
        } else {
          await Promise.all(
            availableDigests.map((digest) =>
              backend.connection
                .fetchAssetLocations(digest, signal)
                .then((paths) => {
                  recordLocations(digest, paths);
                })
                .catch(() => undefined),
            ),
          ); // Operator location access is optional; presence remains authoritative.
        }
      }, unchecked)
      .finally(finishPresenceRead);
    // Cancellation also settles saves when a transport ignores its signal.
    check.completion = new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
      void observation.then(resolve, resolve);
    });
    return check.completion;
  }

  private refreshWorkflowFileFacts(
    tab: Tab,
    occurrences: readonly WorkflowAssetOccurrence[],
    availability?: readonly Diagnostic[],
  ): void {
    const backend = this.backendForTab(tab);
    const provider = backend.fileFacts;
    const owned = this.problems
      .get()
      .filter((problem) => problem.owner === tab.id);
    const missing = new Set(
      (availability ?? owned)
        .filter((problem) => problem.code === "asset.availability.missing")
        .map((problem) => problem.data?.["digest"]),
    );
    if (backend.connection.status.get() === "connected") {
      for (const digest of new Set(
        occurrences.map(({ asset }) => asset.digest),
      ))
        void provider.ensure(digest);
    }
    const diagnostics = occurrences.flatMap(
      ({ graph, node, input, asset, instancePath }) => {
        const reason = provider.reason(asset.digest);
        return reason === undefined || missing.has(asset.digest)
          ? []
          : [
              diag(
                "warning",
                "validation",
                "asset.facts.failed",
                `${asset.name}: ${reason}`,
                {
                  refs: [
                    {
                      graphId: graph,
                      nodeId: node,
                      valueKey: input,
                      direction: "input",
                    },
                  ],
                  ...(instancePath === undefined
                    ? {}
                    : {
                        anchor: {
                          occurrence: {
                            instancePath: instancePath.map(asNodeId),
                            node: asNodeId(node),
                          },
                        },
                      }),
                },
              ),
            ];
      },
    );
    const nextManaged = [
      ...(availability ??
        owned
          .filter(
            (problem) =>
              problem.code === "asset.availability.missing" ||
              problem.code === "asset.availability.unchecked",
          )
          .map(({ owner: _owner, ...problem }) => problem)),
      ...diagnostics,
    ];
    const previousManaged = owned
      .filter(
        (problem) =>
          problem.code === "asset.facts.failed" ||
          problem.code === "asset.availability.missing" ||
          problem.code === "asset.availability.unchecked",
      )
      .map(({ owner: _owner, ...problem }) => problem);
    if (JSON.stringify(previousManaged) !== JSON.stringify(nextManaged)) {
      // Publish presence and read failures together so a missing file never counts twice.
      this.problems.update((problems) => [
        ...problems.filter(
          (problem) =>
            problem.owner !== tab.id ||
            (problem.code !== "asset.facts.failed" &&
              (availability === undefined ||
                (problem.code !== "asset.availability.missing" &&
                  problem.code !== "asset.availability.unchecked"))),
        ),
        ...[...(availability ?? []), ...diagnostics].map((problem) => ({
          ...problem,
          owner: tab.id,
        })),
      ]);
    }
  }

  /** Rebind document watchers when a tab id starts naming a different session. */
  private watchTabDocuments(): void {
    const live = new Map(
      this.tabs
        .get()
        .filter((t) => !isReadOnlyTab(t))
        .map((t) => [t.id, t]),
    );
    this.conversionNotices.update((notices) =>
      notices.flatMap((notice) => {
        const tab = live.get(notice.tab.id);
        return tab?.store.doc.lineage === notice.tab.store.doc.lineage
          ? [{ ...notice, tab }]
          : [];
      }),
    );
    this.workflowThreads.retainLineages(
      new Set(this.tabs.get().map((tab) => tab.store.doc.lineage)),
    );
    if (live.size === 0) this.workflowCommandWorker.dispose();
    for (const [id, watcher] of this.persistWatchers) {
      if (live.get(id) === watcher.tab) continue; // same session, still good
      watcher.unsubscribe();
      this.workflowDependenciesWorker.release(id);
      this.comparisonCompileWorker.release(id);
      this.availabilityStandsWorker.release(id);
      this.scopeClosureWorker.release(id);
      const lineage = watcher.tab.store.doc.lineage;
      if (
        ![...live.values()].some((tab) => tab.store.doc.lineage === lineage)
      ) {
        this.workflowCommandWorker.release(lineage);
      }
      for (const key of this.selectionScopePreviews.get(watcher.tab)?.keys ??
        [])
        this.selectionScopesWorker.release(key);
      this.workflowAssetChecks.get(watcher.tab.store)?.controller.abort();
      this.workflowAssetChecks.delete(watcher.tab.store);
      this.workflowModelChecks.get(watcher.tab.store)?.controller.abort();
      this.workflowModelChecks.delete(watcher.tab.store);
      this.persistWatchers.delete(id);
    }
    for (const [id, tab] of live) {
      if (this.persistWatchers.has(id)) continue;
      const stopNoticeEdits = tab.store.onOp((op) => {
        if (this.tabs.get().find((candidate) => candidate.id === id) !== tab)
          return;
        if (
          op.actorId === tab.store.actorId &&
          !op.origin.startsWith("session.") &&
          op.origin !== "history.replay"
        ) {
          this.clearRestoredRecoveryProblem(id);
        }
        if (
          op.patch.some(
            ({ path }) =>
              path.length === 0 ||
              (path[0] === "graphs" &&
                (path.length <= 2 ||
                  (path[2] === "nodes" &&
                    (path.length <= 4 ||
                      ["type", "virtual", "ext"].includes(String(path[4])))))),
          )
        )
          this.reportUnresolvedTypes(tab);
        // A shared acknowledgement repeats the stored edit, but is not another edit of the node.
        this.conversionNotices.update((notices) =>
          notices.filter(
            (notice) =>
              notice.tab.id !== id ||
              !notice.owners.some(
                ({ graphId, nodeId, value }) =>
                  JSON.stringify(
                    tab.store.doc.graphs[graphId]?.nodes[nodeId],
                  ) !== value,
              ),
          ),
        );
        if (op.actorId !== tab.store.actorId) {
          // Returning a confirmed correction to its old value is an intentional
          // edit, even when this peer learns the limit only afterwards.
          const kept = this.keptNumberFixes.get(tab.store) ?? new Map();
          for (const cause of this.adjustmentNotices
            .get()
            .get(id)
            ?.adjustments.flatMap((item) => item.numberCauses ?? []) ?? []) {
            const { graphId, nodeId, valueKey } = cause.owner;
            if (
              op.patch.some((patch) =>
                pathsOverlap(patch.path, [
                  "graphs",
                  graphId,
                  "nodes",
                  nodeId,
                  "values",
                  valueKey,
                ]),
              ) &&
              tab.store.doc.graphs[graphId]?.nodes[nodeId]?.values[valueKey] ===
                cause.before
            )
              kept.set(
                JSON.stringify([graphId, nodeId, valueKey, cause.stamp]),
                cause,
              );
          }
          this.keptNumberFixes.set(tab.store, kept);
          this.reportSharedNumberCorrections(tab, op);
        }
        if (
          op.actorId === tab.store.actorId &&
          !op.origin.startsWith("session.") &&
          op.origin !== "history.replay" &&
          this.tabs.get().find((candidate) => candidate.id === id) === tab
        )
          this.removeEditedNumberAdjustments(
            id,
            op.patch.map((patch) => patch.path),
          );
      });
      const stopDocument = tab.store.document.subscribe(() => {
        // Signal notification snapshots its listeners, so an unsubscribe
        // cannot cancel a callback already in flight: re-check ownership
        // rather than trusting teardown ordering.
        if (this.tabs.get().find((candidate) => candidate.id === id) !== tab)
          return;
        const latest = this.lastEndedExecutionForTab(tab);
        if (latest !== undefined)
          this.clearedTabResults.update((results) =>
            new Map(results).set(id, latest.key),
          );
        for (const [key, cause] of this.keptNumberFixes.get(tab.store) ?? []) {
          const { graphId, nodeId, valueKey } = cause.owner;
          if (
            tab.store.doc.graphs[graphId]?.nodes[nodeId]?.values[valueKey] !==
            cause.before
          )
            this.keptNumberFixes.get(tab.store)!.delete(key);
        }
        this.documentPersistenceDirty.add(id);
        reconcileGraphNavigation(tab);
        this.markTabDirty(tab);
        this.schedulePersistTabs();
        this.refreshWorkflowAssets(tab);
        this.problemFixes.refreshImportJoins(tab);
        if (this.problemWireChecks.has(tab.store))
          this.refreshProblemWires(tab);
        if (this.registryForTab(tab)?.unreadableNodes?.size)
          this.reportUnresolvedTypes(tab);
      });
      this.persistWatchers.set(id, {
        tab,
        unsubscribe: () => {
          stopDocument();
          stopNoticeEdits();
        },
      });
      this.refreshWorkflowAssets(tab);
    }
  }

  /** Debounced: rapid command streams (drags) collapse into one write. */
  private schedulePersistTabs(): void {
    if (this.persistTimer !== undefined) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      this.persistTabsNow();
    }, 400);
  }

  private readonly tabViewFlushers = new Set<() => void>();
  private readonly boardRecovery = new Map<
    string,
    NonNullable<PersistedTabs["boards"]>[number]
  >();
  private lastBoardRecovery = new Map<string, BoardRecovery>();
  private boardRecoveryLayout: PersistedTabs["boardLayout"];
  private readonly unsubscribeBoardRecovery: () => void;

  private captureBoardRecovery(): void {
    const current = new Map(
      this.boards
        .recovery()
        .map((snapshot) => [snapshot.document.lineage, snapshot]),
    );
    const revision = Math.max(
      Date.now(),
      ...[...this.boardRecovery.values()].map((board) => board.revision + 1),
      (this.boardRecoveryLayout?.revision ?? 0) + 1,
    );
    for (const [id, snapshot] of current) {
      const previous = this.lastBoardRecovery.get(id);
      if (
        previous?.document !== snapshot.document ||
        previous.title !== snapshot.title ||
        previous.baseUrl !== snapshot.baseUrl ||
        previous.saved?.record !== snapshot.saved?.record ||
        previous.saved?.snapshot !== snapshot.saved?.snapshot ||
        previous.viewport !== snapshot.viewport ||
        JSON.stringify(previous.interruptedImports) !==
          JSON.stringify(snapshot.interruptedImports)
      )
        this.boardRecovery.set(id, { id, revision, snapshot });
    }
    // A close must survive older window snapshots without reintroducing the Board.
    for (const id of this.lastBoardRecovery.keys()) {
      if (!current.has(id)) this.boardRecovery.set(id, { id, revision });
    }
    this.lastBoardRecovery = current;
    if (this.boardRecovery.size > 0) {
      const order = this.pages
        .tabs()
        .filter((tab) => !isPageTab(tab) || tab.pageId.startsWith("board:"))
        .map((tab) => tab.id);
      const active = this.activeTabId.get();
      if (
        this.boardRecoveryLayout?.active !== active ||
        JSON.stringify(this.boardRecoveryLayout.order) !== JSON.stringify(order)
      )
        this.boardRecoveryLayout = { revision, order, active };
    }
  }

  /** Mounted views must publish their pending camera state before storage flushes. */
  registerTabViewFlusher(flush: () => void): () => void {
    this.tabViewFlushers.add(flush);
    return () => {
      this.tabViewFlushers.delete(flush);
    };
  }

  private readonly olderPageBackends = createSignal<ReadonlySet<Backend>>(
    new Set(),
  );

  isOlderPage(tab?: Tab): boolean {
    const backend =
      tab !== undefined ? this.backendForTab(tab) : this.backends.get()[0];
    if (backend !== undefined && this.olderPageBackends.get().has(backend))
      return true;
    return (
      (backend === undefined || backend.id === "local") && buildAssetMissing()
    );
  }

  async prepareForReload(): Promise<void> {
    this.flushPersistTabs(true);
    await Promise.allSettled([
      ...this.saveChains.values(),
      this.workspaceOperationSubmission,
    ]);
    const deadline = Date.now() + 3000;
    while (
      Date.now() < deadline &&
      (this.pendingPersistencePreparations > 0 ||
        this.pendingPersistedTabsCommits > 0 ||
        this.queuedPersistedTabsCommit !== undefined)
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    this.flushPersistTabs(true);
  }

  /** Write any pending (debounced) tab snapshot immediately. */
  flushPersistTabs(forceStage = false): void {
    if (!this.disposed) this.persistPendingEdits();
    for (const flush of this.tabViewFlushers) flush();
    if (this.viewPersistTimer !== undefined) this.persistTabViewsNow();
    if (this.persistTimer === undefined) {
      if (forceStage) this.persistTabsNow(true, true);
      return;
    }
    clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
    this.persistTabsNow(forceStage, true);
  }

  private persistTabsNow(forceStage = false, synchronous = false): void {
    if (
      !forceStage &&
      this.workspaceAuthorityEnabled &&
      this.workspaceTabPending > 0
    ) {
      if (!this.disposed) this.schedulePersistTabs();
      return;
    }
    this.captureBoardRecovery();
    const state: PersistedTabs = {
      v: 1,
      boards: [...this.boardRecovery.values()],
      ...(this.boardRecoveryLayout === undefined
        ? {}
        : { boardLayout: this.boardRecoveryLayout }),
      active: this.workspaceAuthorityEnabled
        ? this.workspaceActiveBaseline
        : this.tabs.get().some((tab) => tab.id === this.activeTabId.get())
          ? this.activeTabId.get()
          : (this.tabs.get()[0]?.id ?? ""),
      workspaceRevision: this.workspacePersistedRevision,
      workspaceOperationWatermarks: this.workspaceOperationWatermarks,
      tabs: this.tabs
        .get()
        .filter((t) => !isReadOnlyTab(t))
        .map((t) => {
          const localViewState = this.tabViewStates.get().get(t.id);
          const viewState = tabViewStateForDocument(
            localViewState,
            t.store.doc,
          );
          const link = this.libraryLinks.get(t.id);
          const backend = this.backendForTab(t);
          const savedWorkflow = this.savedWorkflows.get(t.id);
          return {
            title: t.title,
            doc: t.store.doc as unknown,
            recoveredAt: Date.now(),
            ...(this.recoveredWorkflowNotices.has(t.id)
              ? { recoveredFrom: this.recoveredWorkflowNotices.get(t.id)! }
              : {}),
            ...([...this.pendingImports.get()].some(
              (store) => store.doc.lineage === t.id,
            )
              ? { importPending: true as const }
              : {}),
            unsaved: this.isTabDirty(t.id),
            ...(savedWorkflow === undefined ? {} : { savedWorkflow }),
            savedWorkflowRevision: this.savedWorkflowRevisions.get(t.id) ?? 0,
            ...(link !== undefined && backend?.id === link.connectionId
              ? {
                  library: {
                    recordId: link.recordId,
                    revision: link.revision,
                    baseUrl: backend.baseUrl,
                  },
                }
              : {}),
            documentRevision: this.documentPersistenceRevisions.get(t.id) ?? 0,
            ...(this.documentPersistenceDirty.has(t.id)
              ? { documentDirty: true as const }
              : {}),
            ...(t.editorKind !== GRAPH_EDITOR_KIND &&
            !isSessionOnlyEditorKind(t.editorKind)
              ? { editorKind: t.editorKind }
              : {}),
            ...(viewState === undefined ? {} : { viewState }),
          };
        }),
    };
    // Close and pagehide must capture recovery before their synchronous boundary.
    // Debounced autosaves still prepare workflow bytes off-thread.
    this.persistencePreparationSequence += 1;
    this.reconcilePersistedTabs(state, synchronous, synchronous);
  }

  private persistencePreparationSequence = 0;
  private pendingPersistencePreparations = 0;
  private pendingPersistedTabsCommits = 0;
  private queuedPersistedTabsCommit:
    | { readonly storage: RecoveryStorage | undefined; readonly scope: string }
    | undefined;
  private readonly recoveryStorageProblemsOwner = Symbol(
    "workspace-recovery-storage",
  );

  private clearRestoredRecoveryProblem(tabId: string, opened = false): void {
    if (
      this.problems
        .get()
        .some(
          (problem) =>
            problem.owner === this.recoveryStorageProblemsOwner &&
            problem.code === "workspace.recovery.restored" &&
            (problem.data?.["missing"] === true ||
              (!opened &&
                Array.isArray(problem.data?.["tabIds"]) &&
                problem.data["tabIds"].includes(tabId))),
        )
    ) {
      this.clearProblems(this.recoveryStorageProblemsOwner);
    }
  }

  private readonly workflowPersistenceCodec = new WorkflowPersistenceCodec();

  private reconcilePersistedTabs(
    state?: PersistedTabs,
    prepared = false,
    synchronous = false,
  ): void {
    if (
      !prepared &&
      state !== undefined &&
      !this.disposed &&
      typeof Worker !== "undefined"
    ) {
      const storage = globalThis.localStorage;
      const scope = tabsKey();
      const sequence = this.persistencePreparationSequence;
      this.pendingPersistencePreparations += 1;
      void this.workflowPersistenceCodec
        .prepare(state)
        .then(() => {
          if (
            this.persistencePreparationSequence === sequence &&
            !this.disposed &&
            globalThis.localStorage === storage &&
            tabsKey() === scope
          )
            this.reconcilePersistedTabs(state, true);
        })
        .catch(() => undefined)
        .finally(() => {
          this.pendingPersistencePreparations -= 1;
        });
      return;
    }
    // Browser autosaves compare the codec's cached digest, never hash each drag on the page.
    for (const entry of state?.tabs ?? []) {
      const tab = this.tabs
        .get()
        .find((candidate) => candidate.id === persistedTabId(entry));
      const saved = tab && this.savedWorkflows.get(tab.id);
      if (
        tab &&
        saved?.sourceDigest !== undefined &&
        tab.store.doc === entry.doc
      )
        this.applySavedWorkflow(tab, saved);
    }
    // After storage refuses a write, the next edit or save tries again; a timer would retry without end.
    let refused = false;
    commitPersistedTabs(
      state,
      this.workspaceActorId,
      () =>
        [...this.workspaceAcknowledgedOperations].map(([opId, revision]) => ({
          opId,
          revision,
        })),
      async (key, value, _documents) => {
        try {
          const storage = recoveryStorage(tabsKey());
          if (!storage)
            throw new Error("Workflow recovery storage is unavailable");
          const checkpoint =
            value === state
              ? beginRecoveryCheckpoint(
                  storage,
                  key,
                  state.tabs
                    .filter(
                      (tab) =>
                        tab.savedWorkflow?.recordId !== undefined ||
                        tab.library !== undefined ||
                        Object.values(
                          (tab.doc as WorkflowDocument).graphs,
                        ).some((graph) => Object.keys(graph.nodes).length > 0),
                    )
                    .map((tab) => ({
                      id: persistedTabId(tab)!,
                      title: tab.title,
                      digest: persistedWorkflowDigest(
                        tab.doc as WorkflowDocument,
                      ),
                    })),
                )
              : undefined;
          const completeImport = !state?.tabs.some((tab) => tab.importPending);
          const serialized = persistenceJson(value);
          // Even if the synchronous bridge is full, IndexedDB may still admit the document.
          if (value === state && synchronous) {
            try {
              stageRefreshRecovery(
                tabsKey(),
                key,
                serialized,
                completeImport ? checkpoint : undefined,
              );
            } catch {
              /* The pending checkpoint survives refresh. */
            }
          }
          const stored = await writeRecoveryStorage(storage, key, serialized);
          if (stored === serialized && checkpoint && completeImport) {
            try {
              completeRecoveryCheckpoint(storage, checkpoint);
            } catch {
              /* Keep the checkpoint when cleanup is unavailable. */
            }
          }
          // The complete recovery source protects this refresh before canonical cleanup runs.
          if (
            value === state &&
            stored === serialized &&
            completeImport &&
            this.tabs
              .get()
              .filter((tab) => !isReadOnlyTab(tab))
              .every((tab) =>
                state.tabs.some((saved) => saved.doc === tab.store.doc),
              ) &&
            this.problems
              .get()
              .some(
                (problem) =>
                  problem.owner === this.recoveryStorageProblemsOwner &&
                  problem.code === "workspace.recovery.storageFailed",
              )
          ) {
            this.clearProblems(this.recoveryStorageProblemsOwner);
          }
          return stored;
        } catch {
          refused = true;
          if (!this.disposed) {
            const unprotected = this.tabs
              .get()
              .filter(
                (tab) =>
                  !isReadOnlyTab(tab) &&
                  this.isTabDirty(tab.id) &&
                  !this.isEmptyUnsavedTab(tab),
              );
            if (unprotected.length === 0) return undefined;
            this.reportProblems(this.recoveryStorageProblemsOwner, [
              diag(
                "warning",
                "command",
                "workspace.recovery.storageFailed",
                t("workspaceRecovery.storageFailed", {
                  title: unprotected.map((tab) => tab.title).join(", "),
                }),
                { data: { tabIds: unprotected.map((tab) => tab.id) } },
              ),
            ]);
          }
          return undefined;
        }
      },
      (committed) => {
        for (const tab of committed.tabs) {
          const id = persistedTabId(tab);
          if (!id) continue;
          this.documentPersistenceRevisions.set(id, tab.documentRevision ?? 0);
          const live = this.tabs.get().find((candidate) => candidate.id === id);
          // A newer edit may arrive while the worker prepares the saved snapshot.
          // Leave it dirty rather than serializing that unprepared document here.
          if (
            live &&
            (typeof Worker === "undefined" ||
              persistenceValuePrepared(live.store.doc)) &&
            persistenceJson(live.store.doc) === persistenceJson(tab.doc)
          )
            this.documentPersistenceDirty.delete(id);
        }
        if (
          !refused &&
          !this.disposed &&
          this.tabs
            .get()
            .some((tab) => this.documentPersistenceDirty.has(tab.id))
        ) {
          this.schedulePersistTabs();
        }
      },
      (retired, committed) => {
        if (
          this.problems
            .get()
            .some(
              (problem) =>
                problem.owner === this.recoveryStorageProblemsOwner &&
                problem.code === "workspace.recovery.storageFailed",
            ) &&
          this.tabs
            .get()
            .filter((tab) => !isReadOnlyTab(tab))
            .every((tab) =>
              committed.tabs.some(
                (saved) =>
                  persistedTabId(saved) === tab.id &&
                  (saved.doc === tab.store.doc ||
                    canonicalJson(saved.doc) === canonicalJson(tab.store.doc)),
              ),
            )
        ) {
          this.clearProblems(this.recoveryStorageProblemsOwner);
        }
        for (const opId of retired) {
          if (
            (this.workspaceAcknowledgedOperations.get(opId) ?? Infinity) <=
            this.workspacePersistedRevision
          ) {
            this.workspaceAcknowledgedOperations.delete(opId);
          }
        }
      },
      (candidate, workspace) => {
        const id = persistedTabId(candidate.tab);
        return (
          id !== undefined &&
          this.workspaceAuthorityEnabled &&
          !this.tabs.get().some((tab) => tab.id === id) &&
          (workspace.workspaceRevision ?? 0) >= this.workspaceTabRevision
        );
      },
      (commit) => {
        const storage = recoveryStorage(tabsKey());
        if (storage === undefined) return;
        const scope = tabsKey();
        if (
          this.queuedPersistedTabsCommit?.storage === storage &&
          this.queuedPersistedTabsCommit.scope === scope
        )
          return;
        const queued = { storage, scope };
        this.queuedPersistedTabsCommit = queued;
        const clear = () => {
          if (this.queuedPersistedTabsCommit === queued)
            this.queuedPersistedTabsCommit = undefined;
        };
        const runPrepared = () => {
          // Sources and acknowledgments are read under the lock, so one queued
          // scan covers every notification before entry, not changes after entry.
          const apply = () => {
            clear();
            this.pendingPersistedTabsCommits += 1;
            // Keep the lock through durable admission and candidate retirement.
            return commit()
              .finally(() => {
                this.pendingPersistedTabsCommits -= 1;
              })
              .catch(() => undefined);
          };
          if (typeof Worker === "undefined" || this.disposed) return apply();
          const sources = new Map<string, unknown>();
          const prepare = async (): Promise<void> => {
            if (
              recoveryStorage(scope) !== storage ||
              tabsKey() !== scope ||
              this.disposed
            )
              return;
            const unread = new Set<string>();
            for (let index = 0; storage && index < storage.length; index += 1) {
              const key = storage.key(index);
              if (
                key === tabsKey() ||
                key?.startsWith(tabsCandidatePrefix()) ||
                key?.startsWith(documentCandidatePrefix())
              ) {
                const value = storage.getItem(key);
                if (value !== null && !sources.has(value)) unread.add(value);
              }
            }
            if (unread.size === 0)
              return withPersistenceSources(sources, apply);
            await Promise.all(
              [...unread].map(async (value) => {
                sources.set(
                  value,
                  await this.workflowPersistenceCodec.parse(value),
                );
              }),
            );
            // A peer's pagehide recovery write does not await the commit lock.
            // Re-read after the worker returns, before merging synchronously.
            return prepare();
          };
          return prepare().finally(clear);
        };
        const run = () =>
          refreshRecoveryStorage(storage)?.then(runPrepared) ?? runPrepared();
        const locks = globalThis.navigator?.locks;
        if (locks)
          void locks
            .request(workspacePersistenceLock(), { mode: "exclusive" }, run)
            .finally(clear)
            .catch(() => undefined);
        else void Promise.resolve(run()).catch(() => undefined);
      },
    );
  }

  private log(
    severity: AppLogEntry["severity"],
    source: string,
    message: string,
  ): void {
    if (this.logs.get().length === 500)
      this.logsDropped.update((count) => count + 1);
    this.logs.update((entries) =>
      [...entries, { timestamp: Date.now(), severity, source, message }].slice(
        -500,
      ),
    );
  }

  recordHostLog(
    severity: AppLogEntry["severity"],
    source: string,
    message: string,
  ): void {
    this.log(severity, source, message);
  }

  clearLogs(): void {
    this.logs.set([]);
    this.logsDropped.set(0);
  }

  /**
   * Build a Backend and wire it into the shared pipeline: events into the ONE
   * ExecutionStore (refs carry the connection id, so nothing collides), a
   * reconcile pass on every (re)connect, and tick bumps for the shell.
   */
  private createBackend(
    id: ConnectionId,
    label: string,
    baseUrl: string,
  ): Backend & { protocol: "dinkster" };
  private createBackend(
    id: ConnectionId,
    label: string,
    baseUrl: string,
    protocol: BackendProtocol,
  ): Backend;
  private createBackend(
    id: ConnectionId,
    label: string,
    baseUrl: string,
    protocol: BackendProtocol = "dinkster",
  ): Backend {
    // Each connection needs its own stable client id for both the WS session
    // and submitted prompts. Two URLs can route to the same server.
    const clientId = `${this.backendClientId}:${id}`;
    // Path-relative base urls (dev proxy) need the ws url built from the page
    // origin; absolute ones derive it from their own scheme+host.
    const wsPath = "/api/events";
    const wsUrl = baseUrl.startsWith("http")
      ? `${baseUrl.replace(/^http/, "ws")}${wsPath}?clientId=${encodeURIComponent(clientId)}`
      : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${baseUrl}${wsPath}?clientId=${encodeURIComponent(clientId)}`;
    const registry = createSignal<SchemaRegistry | undefined>(undefined);
    const workerCatalog = createSignal<WorkerCatalogState>({
      status: "unsupported",
    });
    const scopedClient = createScopedClient({ baseUrl });
    const lookups = createLookupClient({ baseUrl });
    const lookupGeneration = createSignal(0);
    // Answers often settle together: one rebuild for each turn of the event loop.
    let lookupBump = false;
    let previousAnswers = lookupAnswersOf({ entry: lookups.snapshot() });
    lookups.subscribe(() => {
      if (lookupBump) return;
      lookupBump = true;
      queueMicrotask(() => {
        lookupBump = false;
        lookupGeneration.update((value) => value + 1);
        const currentAnswers = lookupAnswersOf({ entry: lookups.snapshot() });
        for (const tab of this.tabs.get()) {
          if (this.backendForTab(tab).id !== id) continue;
          this.refreshWorkflowAssets(tab);
          if (isReadOnlyTab(tab)) continue;
          // Only a new external cause follows Apply; existing personal Ask me problems stay offered.
          void this.applyNewExternalNumberFixes(
            tab,
            { lookupAnswers: previousAnswers },
            { lookupAnswers: currentAnswers },
          );
        }
        previousAnswers = currentAnswers;
      });
    });
    const schemaProblemsOwner = Symbol(`schema-problems:${id}`);
    const packProblemsOwner = Symbol(`pack-problems:${id}`);
    let refreshDiagnostics = (): void => {};
    let compositionRequest = 0;
    let compositionSettled = false;
    let remoteChoiceSchemaGeneration = 0;
    let principalGeneration = 0;
    const invalidateRemoteChoices = (): void => {
      remoteChoiceSchemaGeneration += 1;
      scopedClient.setRemoteChoicePartition({
        principalGeneration,
        schemaEpoch: remoteChoiceSchemaGeneration,
      });
      lookups.setPartition({
        backend: baseUrl,
        epoch: registry.get()?.epoch,
        principal: principalGeneration,
      });
      this.backendsTick.update((value) => value + 1);
    };
    // Scoped client per backend: remote combos (model lists) differ per server.
    const base = {
      id,
      label,
      baseUrl,
      registry,
      keptRegistry: createSignal<SchemaRegistry | undefined>(undefined),
      comfyTranslations: createSignal<readonly ComfyTranslation[]>([]),
      comfyTranslationsUnavailable: createSignal(true),
      comfyTranslationsLoading: createSignal(false),
      workerCatalog,
      templatesEnabled: createSignal(false),
      schemaState: createSignal<
        | { readonly status: "idle" | "loading" | "waiting" | "ready" }
        | {
            readonly status: "error";
            readonly message: string;
            readonly reason?: SchemaFailureReason;
          }
      >({ status: "idle" }),
      replacementProblems: createSignal<readonly ReplacementProblem[]>([]),
      compatSkips: createSignal<readonly CompatSkip[]>([]),
      packInferenceUnavailable: createSignal<
        readonly PackInferenceUnavailable[]
      >([]),
      refreshDiagnostics: () => refreshDiagnostics(),
      scopedClient,
      lookups,
      lookupGeneration,
      invalidateRemoteChoices,
      supervisor: createSignal<SupervisorStatus | undefined>(undefined),
      composition: createSignal<SupervisorProgress | undefined>(undefined),
    };
    // Shared wiring: events into the ONE store; every (re)connect reconciles
    // THIS backend's in-flight executions against its server-side history -
    // missed terminal events are replayed, vanished runs marked lost.
    // Initial connect: empty store, no-op.
    const wire = (
      connection: DinksterConnection,
      reconcile: () => Promise<void>,
      refreshAfterGap: () => void,
      refreshForEpoch?: (epoch: number) => void,
      onStatusChange?: (status: ConnectionStatus) => void,
    ): (() => void) => {
      const reconcileConnected = (): void => {
        if (connection.status.get() !== "connected") return;
        reconcile().catch((e: unknown) => {
          this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
            diag(
              "error",
              "runtime",
              "reconcile.failed",
              failureMessage(
                e,
                `Executions for ${label} could not be reloaded after reconnecting.`,
              ),
            ),
          ]);
        });
      };
      let previousRegistry = registry.get();
      let previousSupervisor = base.supervisor.get();
      const unsubs = [
        connection.onStreamResumed(() => {
          refreshAfterGap();
          reconcileConnected();
        }),
        connection.onEvent((e) => {
          // Connection-level control events never reach the execution store:
          // they describe the schema surface, not a run. V1 backends never
          // emit them; refreshForEpoch exists only for the native protocol.
          switch (e.kind) {
            case "extensionEvent": {
              const pinned = this.registryForExecution(e.execution)
                ?.extensionSnapshotPair?.digest;
              if (pinned !== undefined && pinned !== e.extensionSnapshotDigest)
                return;
              this.extensionWorlds
                .get(e.execution.connection)
                ?.get(e.extensionSnapshotDigest)
                ?.deliver(e);
              return;
            }
            case "schemaChanged":
              this.log(
                "info",
                label,
                `schema surface changed (epoch ${e.epoch})`,
              );
              invalidateOnSchemaChanged(connection, e.epoch);
              refreshForEpoch?.(e.epoch);
              return;
            case "compositionProgress":
              compositionSettled = false;
              this.log(
                "info",
                label,
                `composing packs ${e.done}/${e.total}${e.phase ? ` (${e.phase})` : ""}`,
              );
              base.composition.set({
                done: e.done,
                total: e.total,
                ...(e.phase ? { phase: e.phase } : {}),
              });
              return;
            case "compositionComplete": {
              this.log(
                e.failed.length > 0 ? "warn" : "info",
                label,
                `pack composition complete (epoch ${e.epoch})${e.failed.length > 0 ? `; failed: ${e.failed.join(", ")}` : ""}`,
              );
              compositionSettled = true;
              base.composition.set(undefined);
              const currentSupervisor = base.supervisor.get();
              if (currentSupervisor?.progress !== undefined) {
                const { progress: _progress, ...settledSupervisor } =
                  currentSupervisor;
                base.supervisor.set(settledSupervisor);
              }
              invalidateOnCompositionComplete(connection, e.epoch);
              refreshForEpoch?.(e.epoch);
              base.refreshDiagnostics();
              return;
            }
            case "packFailed":
              compositionRequest += 1;
              this.log(
                "warn",
                label,
                `pack "${e.pack}" failed to load: ${e.error}`,
              );
              this.reportProblems(packProblemsOwner, [
                diag(
                  "error",
                  "schema",
                  "schema.packFailed",
                  `[${label}] pack "${e.pack}" failed to load: ${e.error}`,
                ),
              ]);
              return;
            default:
              this.applyWorkspaceExecutionEvent(e, () =>
                this.workspaceEvents?.postMessage({
                  source: this.workspaceActorId,
                  kind: "event",
                  event: e,
                } satisfies WorkspaceExecutionMessage),
              );
          }
        }),
        connection.status.subscribe((s) => {
          // Connection transitions retire server-lifetime state before any
          // synchronous observer can act on the new status.
          onStatusChange?.(s);
          this.backendsTick.update((v) => v + 1);
          this.log(s === "disconnected" ? "warn" : "info", label, s);
          reconcileConnected();
        }),
        registry.subscribe(() => {
          const beforeRegistry = previousRegistry;
          previousRegistry = registry.get();
          for (const problem of registry.get()?.diagnostics ?? []) {
            if (problem.data?.["nodeType"] !== undefined)
              console.warn(problem.message);
          }
          // A catalog entry is not a workflow problem. Unavailable nodes used
          // by a document are reported by reportUnresolvedTypes instead.
          this.replaceProblems(
            schemaProblemsOwner,
            (registry.get()?.diagnostics ?? [])
              .filter((problem) => problem.data?.["nodeType"] === undefined)
              .map((problem) => ({
                ...problem,
                message: `[${label}] ${problem.message}`,
              })),
          );
          for (const tab of this.tabs.get()) {
            if (
              isReadOnlyTab(tab) ||
              this.backendForTab(tab).id !== id ||
              this.schemaDiagnosticsPending.has(tab.id)
            )
              continue;
            this.reportEnvironmentDrift(tab);
            this.reportUnresolvedTypes(tab);
            if (beforeRegistry !== undefined) {
              void this.applyNewExternalNumberFixes(tab, {
                resolve: beforeRegistry.resolve,
              });
            }
          }
          this.backendsTick.update((v) => v + 1);
          this.flushWorkspaceRegistrations(id);
          // Schema refresh can invalidate an in-flight reconnect read. The
          // coalesced trailing pass captures the newly published owner.
          reconcileConnected();
        }),
        base.workerCatalog.subscribe(() =>
          this.backendsTick.update((v) => v + 1),
        ),
        base.templatesEnabled.subscribe(() =>
          this.backendsTick.update((v) => v + 1),
        ),
        base.schemaState.subscribe(() =>
          this.backendsTick.update((v) => v + 1),
        ),
        base.keptRegistry.subscribe(() =>
          this.backendsTick.update((v) => v + 1),
        ),
        base.replacementProblems.subscribe(() =>
          this.backendsTick.update((v) => v + 1),
        ),
        base.compatSkips.subscribe(() =>
          this.backendsTick.update((v) => v + 1),
        ),
        base.supervisor.subscribe((status) => {
          if (
            status?.state === "failed" &&
            status.detail &&
            (previousSupervisor?.state !== "failed" ||
              previousSupervisor.detail !== status.detail)
          )
            this.log("error", label, status.detail);
          previousSupervisor = status;
          this.backendsTick.update((v) => v + 1);
        }),
        base.composition.subscribe(() =>
          this.backendsTick.update((v) => v + 1),
        ),
      ];
      return () => unsubs.forEach((u) => u());
    };
    {
      let nativeBackend: Backend & { readonly protocol: "dinkster" };
      const project = activeProjectId();
      const connection = new DinksterConnection({
        id,
        baseUrl,
        clientId,
        wsUrl,
        project,
        registryStaticUrl: () =>
          this.settings.get<string>("search.registryUrl"),
        keepSchemas: (payload) => void keepSchemas(baseUrl, project, payload),
      });
      invalidateOnConnectionLifecycle(connection, "connect");
      const disposeDataInvalidation = attachConnectionInvalidation(connection);
      const fileFacts = new FileFacts(
        (digest, signal) =>
          connection.fetchAssetMetadata(digest, {
            scope: LIBRARY_SCOPE,
            signal,
          }),
        connection,
      );
      const availableFileDigests = async (
        digests: readonly string[],
        signal: AbortSignal,
      ): Promise<readonly string[]> => {
        const assets = await connection.checkAssetAvailability(digests, {
          scope: LIBRARY_SCOPE,
          signal,
        });
        return assets
          .filter((asset) => asset.status === "available")
          .map((asset) => asset.digest);
      };
      let previousFileFacts: ElaborateOptions["fileFacts"] = () => undefined;
      const disposeFileFacts = fileFacts.generation.subscribe(() =>
        queueMicrotask(() => {
          if (this.disposed || !this.backends.get().includes(nativeBackend))
            return;
          const beforeFacts = previousFileFacts;
          const currentFacts = fileFacts.snapshot();
          previousFileFacts = currentFacts;
          lookupGeneration.update((value) => value + 1);
          this.backendsTick.update((value) => value + 1);
          for (const tab of this.tabs.get()) {
            if (isReadOnlyTab(tab) || this.backendForTab(tab) !== nativeBackend)
              continue;
            if (
              this.settings.get<string>(
                "automaticFixes.numberOutsideLimits",
              ) !== "apply"
            )
              continue;
            void this.applyNewExternalNumberFixes(
              tab,
              { fileFacts: beforeFacts },
              { fileFacts: currentFacts },
            );
          }
        }),
      );
      // Epoch-gated registry refresh (schema_changed / composition_complete
      // pings are invalidations, never deltas). Coalesced: one fetch in
      // flight, newer targets fold in; skip entirely when the held table is
      // already at or past the ping's epoch. Backend ordering contract makes
      // one refetch sufficient: a fetch issued after seeing epoch N always
      // observes >= N.
      //
      // The epoch gate only holds within one server life. A restart can
      // change load-bearing capabilities (dinkster.graphFeatures) while coming
      // back at an equal or lower epoch, so every (re)connect invalidates
      // unconditionally: staleGen counts connects, freshGen the newest
      // server life a committed fetch was issued under, and while freshGen
      // lags the gate is bypassed so no ping is swallowed by a stale epoch.
      let refreshing: Promise<void> | undefined;
      let refreshPending = false;
      let connectedOnce = false;
      let publishedBase: SchemaRegistry | undefined;
      let publishedRegistry: SchemaRegistry | undefined;
      let publishedExtraSchemasRevision = -1;
      let targetEpoch = 0;
      let staleGen = 0; // bumped on every connected transition
      let freshGen = 0; // server life the held registry is known to satisfy
      let attemptGen = 0; // server life the most recent fetch was issued under
      let diagnosticsRequest = 0;
      const isComposing = (): boolean =>
        base.composition.get() !== undefined ||
        (!compositionSettled &&
          (base.supervisor.get()?.state === "starting" ||
            base.supervisor.get()?.progress !== undefined));
      const requestDiagnostics = (gen: number): void => {
        const request = ++diagnosticsRequest;
        void connection.fetchDiagnostics().then((diagnostics) => {
          if (gen !== staleGen || request !== diagnosticsRequest) return;
          base.replacementProblems.set(diagnostics.replacementProblems);
          base.compatSkips.set(diagnostics.compatSkips);
          base.packInferenceUnavailable.set(
            diagnostics.packInferenceUnavailable,
          );
        });
      };
      const requestCompositionProblems = (gen: number): void => {
        const request = ++compositionRequest;
        void connection.fetchCompositionFailures().then((failures) => {
          if (
            failures === undefined ||
            gen !== staleGen ||
            request !== compositionRequest
          )
            return;
          this.replaceProblems(
            packProblemsOwner,
            failures.map(({ pack, error }) =>
              diag(
                "error",
                "schema",
                "schema.packFailed",
                `[${label}] pack "${pack}" failed to load: ${error}`,
              ),
            ),
          );
        });
      };
      const requestCurrentDiagnostics = (gen: number): void => {
        requestDiagnostics(gen);
        requestCompositionProblems(gen);
        void connection
          .fetchRuntimeSettings()
          .then((settings) => {
            if (gen !== staleGen) return;
            base.templatesEnabled.set(
              settings.features?.templates?.enabled === true,
            );
          })
          .catch(() => undefined);
      };
      refreshDiagnostics = () => requestCurrentDiagnostics(staleGen);
      const startRefresh = (why: string): Promise<void> => {
        if (refreshing) {
          refreshPending = true;
          return refreshing;
        }
        let request: object;
        const current = (): boolean =>
          !this.disposed &&
          this.backends.get().includes(nativeBackend) &&
          this.schemaRequests.get(nativeBackend) === request;
        const run = async (): Promise<number> => {
          for (;;) {
            refreshPending = false;
            const goal = targetEpoch;
            const gen = staleGen; // a fetch issued now observes this server life
            attemptGen = gen;
            request = {};
            this.schemaRequests.set(nativeBackend, request);
            if (registry.get() === undefined)
              base.schemaState.set({ status: "loading" });
            this.loadComfyTranslations(nativeBackend, () => gen === staleGen);
            await migrateBrowserProjects(
              connection,
              globalThis.localStorage,
              undefined,
              () => current() && gen === staleGen,
            );
            if (gen < staleGen) continue;
            if (!current()) return targetEpoch;
            const fresh = await engineSchemasRead(connection)();
            // A reconnect landed mid-fetch: this response may belong to the
            // PREVIOUS server life. Never commit it - committing would
            // restore capabilities the strip below just invalidated - loop
            // and refetch under the current generation instead.
            if (gen < staleGen) continue;
            if (!current()) return targetEpoch;
            await this.prepareExtensionWorld(nativeBackend, fresh);
            if (gen < staleGen) {
              this.pruneExtensionWorlds();
              continue;
            }
            if (!current()) {
              this.pruneExtensionWorlds();
              return targetEpoch;
            }
            const layered =
              fresh === publishedBase &&
              publishedRegistry !== undefined &&
              publishedExtraSchemasRevision === this.extraSchemasRevision
                ? publishedRegistry
                : this.layerExtraSchemas(fresh);
            if (this.olderPageBackends.get().has(nativeBackend)) {
              const next = new Set(this.olderPageBackends.get());
              next.delete(nativeBackend);
              this.olderPageBackends.set(next);
            }
            publishedBase = fresh;
            publishedRegistry = layered;
            publishedExtraSchemasRevision = this.extraSchemasRevision;
            registry.set(this.cachedPackLocaleOverlay(layered) ?? layered);
            base.invalidateRemoteChoices();
            this.refreshWorkerCatalog(nativeBackend, layered);
            void this.refreshPackLocaleOverlay(nativeBackend, fresh);
            requestCurrentDiagnostics(gen);
            freshGen = gen;
            await this.restoreExecutionResults(
              nativeBackend,
              layered,
              () => current() && gen === staleGen,
            );
            if (gen < staleGen) continue;
            if (!current()) return targetEpoch;
            // Older backend without epochs: one refetch is the best we can do.
            if (
              fresh.epoch === undefined ||
              fresh.epoch >= targetEpoch ||
              targetEpoch === goal
            ) {
              base.schemaState.set({ status: "ready" });
              void this.checkProjectNeeds(
                nativeBackend,
                undefined,
                undefined,
                true,
              );
              return targetEpoch;
            }
            invalidateOnSchemaChanged(connection, targetEpoch);
          }
        };
        refreshing = run().then(
          (attempted) => {
            refreshing = undefined;
            // Only a genuinely newer ping swallowed by the refreshing gate
            // needs a re-check; a stale response must not retry itself.
            // (Reconnects mid-run are handled inside the loop: every commit
            // is current-generation by construction.)
            if (targetEpoch > attempted) refreshForEpoch(targetEpoch);
          },
          (e: unknown) => {
            this.pruneExtensionWorlds();
            // No auto-retry: an immediate retry against a failing server is
            // a tight loop. The next ping (or reconnect) tries again - and
            // while freshGen lags staleGen the epoch gate stays bypassed, so
            // that retry cannot be swallowed by a stale held epoch.
            refreshing = undefined;
            // ...unless a reconnect landed while THIS attempt was in flight:
            // the failure belongs to the previous server life and the new
            // life still owes its unconditional fetch. Exactly one follow-up
            // (a follow-up failing under the current life never retries).
            if (this.disposed || !this.backends.get().includes(nativeBackend))
              return;
            if (attemptGen < staleGen) {
              if (registry.get() === undefined || !isComposing())
                startRefresh("reconnect");
              return;
            }
            if (!current()) return;
            if (e instanceof EngineNotReadyError || isLibraryPauseError(e)) {
              // A ready notification can arrive before an older partial read
              // settles. Consume that notification once instead of losing it.
              if (refreshPending && !isComposing()) {
                startRefresh("readiness notification");
                return;
              }
              // Supervisor-managed restart or library pause: the poll narrates
              // the wait, and the ready transition refetches once healthy.
              base.schemaState.set({ status: "waiting" });
              const reason =
                e instanceof EngineNotReadyError ? e.state : "library paused";
              this.log(
                "info",
                label,
                `engine not ready (${reason}); deferring /api/nodes refresh`,
              );
              return;
            }
            if (e instanceof SchemaVersionMismatchError && e.hasVersionHeader) {
              if (!this.olderPageBackends.get().has(nativeBackend)) {
                const next = new Set(this.olderPageBackends.get());
                next.add(nativeBackend);
                this.olderPageBackends.set(next);
                this.backendsTick.update((value) => value + 1);
              }
              if (registry.get() !== undefined) {
                base.schemaState.set({ status: "ready" });
                return;
              }
            }
            // Not a workflow problem: the Engine panel and status bar say it.
            base.schemaState.set({ status: "error", ...schemaLoadFailure(e) });
            this.log(
              "error",
              label,
              `node types could not be refreshed: ${e instanceof Error ? e.message : String(e)}`,
            );
          },
        );
        return refreshing;
      };
      const refreshForEpoch = (epoch: number): void => {
        // The ping itself retires choice authority. Do not wait for schema
        // refetch success: a failed refetch must not leave old choices live.
        if (epoch > targetEpoch) {
          base.invalidateRemoteChoices();
          this.invalidateWorkerCatalog(nativeBackend);
        }
        targetEpoch = Math.max(targetEpoch, epoch);
        // Intermediate pack epochs cannot answer a catalog read. The completion
        // event carries the final epoch; keep the last complete surface until then.
        if (isComposing()) return;
        if (freshGen >= staleGen && (registry.get()?.epoch ?? 0) >= epoch)
          return;
        startRefresh(`schema change (epoch ${epoch})`);
      };
      const refreshOnConnect = (): void => {
        if (!connectedOnce && this.startingBackends.has(nativeBackend)) {
          connectedOnce = true;
          invalidateOnConnectionLifecycle(connection, "connect");
          if (registry.get() === undefined) void startRefresh("startup");
          return;
        }
        connectedOnce = true;
        invalidateOnConnectionLifecycle(connection, "reconnect");
        staleGen += 1;
        targetEpoch = 0;
        compositionSettled = false;
        // Retire startup/manual results even when a coalesced refresh is
        // already in flight; its next loop owns the new server's health.
        this.schemaRequests.delete(nativeBackend);
        base.templatesEnabled.set(false);
        this.backendServerLives.set(
          nativeBackend,
          (this.backendServerLives.get(nativeBackend) ?? 0) + 1,
        );
        // graphFeatures and the extension snapshot pair are load-bearing and
        // belong to one server lifetime. Strip both from every observable
        // registry SYNCHRONOUSLY, so no work inside the refresh window uses
        // authority from the dead server process. Schemas stay held for
        // display/editing; the current-generation fetch below restores what
        // the new life actually advertises.
        const held = registry.get();
        connection.invalidateExtensionSnapshotPair();
        if (
          held?.graphFeatures !== undefined ||
          held?.extensionSnapshotPair !== undefined
        ) {
          const heldSource = this.packLocaleSources.get(held);
          const stripped = { ...held };
          delete stripped.graphFeatures;
          delete stripped.extensionSnapshotPair;
          if (heldSource !== undefined) {
            const strippedSource = { ...heldSource };
            delete strippedSource.graphFeatures;
            delete strippedSource.extensionSnapshotPair;
            this.packLocaleSources.set(stripped, strippedSource);
          }
          registry.set(stripped);
        }
        this.invalidateWorkerCatalog(nativeBackend);
        base.invalidateRemoteChoices();
        // A new server life may answer differently: ask again what is shown.
        lookups.invalidate();
        if (held !== undefined && isComposing()) return;
        startRefresh("reconnect");
      };
      const handleStatusChange = (status: ConnectionStatus): void => {
        if (status !== "connected") {
          compositionSettled = false;
          base.composition.set(undefined);
          this.projectNeedsChecks.get(nativeBackend)?.abort();
          this.clearProjectNeedsFailure(nativeBackend);
        }
        fileFacts.setActive(status === "connected");
        this.problemFixes.invalidateMounts(nativeBackend);
        this.assetConnectionGenerations.set(
          connection,
          (this.assetConnectionGenerations.get(connection) ?? 0) + 1,
        );
        if (status === "connected") {
          refreshOnConnect();
          void fileFacts.retryAvailable(availableFileDigests);
        } else {
          if (status !== "connecting")
            this.startingBackends.delete(nativeBackend);
          staleGen += 1;
          targetEpoch = 0;
          base.templatesEnabled.set(false);
          this.invalidateWorkerCatalog(nativeBackend);
          if (this.supervisorPolls.has(nativeBackend.id))
            this.superviseBackend(nativeBackend);
        }
      };
      const prepareHydration: PrepareExecutionHydration = (ref) =>
        this.prepareExecutionHydration(nativeBackend)(ref);
      const disposeConnection = wire(
        connection,
        () =>
          reconcileDinksterExecutions(connection, this.store, prepareHydration),
        () => {
          invalidateStoreDomains(connection, ["nodes"]);
          void startRefresh("collection resume");
        },
        refreshForEpoch,
        handleStatusChange,
      );
      const disposePrincipal = connection.principalGeneration.subscribe(
        (generation) => {
          principalGeneration = generation;
          this.backendServerLives.set(
            nativeBackend,
            (this.backendServerLives.get(nativeBackend) ?? 0) + 1,
          );
          this.releaseModelDownloads(nativeBackend);
          this.schemaRequests.delete(nativeBackend);
          handleStatusChange("disconnected");
          fileFacts.reset(false);
          for (const held of [registry, base.keptRegistry]) {
            const previous = held.get();
            if (previous === undefined) continue;
            const stripped = { ...previous };
            delete stripped.graphFeatures;
            delete stripped.extensionSnapshotPair;
            held.set(stripped);
          }
          base.invalidateRemoteChoices();
          for (const tab of this.tabs.get()) {
            if (this.backendForTab(tab) !== nativeBackend) continue;
            this.comparisonCompiles.delete(tab);
            this.availabilityPreviews.delete(tab);
            this.workflowAssetChecks.get(tab.store)?.controller.abort();
            this.workflowAssetChecks.delete(tab.store);
            this.workflowModelChecks.get(tab.store)?.controller.abort();
            this.workflowModelChecks.delete(tab.store);
            this.problems.update((problems) =>
              problems.filter(
                (problem) =>
                  problem.owner !== tab.id ||
                  (!problem.code.startsWith("asset.availability.") &&
                    !problem.code.startsWith("model.availability.")),
              ),
            );
          }
        },
      );
      const disposeUploadPolicy = connection.uploadPolicyGeneration.subscribe(
        () => {
          staleGen += 1;
          startRefresh("upload policy proof expired");
        },
      );
      const disposeMountHealth = connection.mountError.subscribe(() =>
        this.backendsTick.update((v) => v + 1),
      );
      const disposeLookupChanges = connection.onLookupsChanged((functions) =>
        lookups.invalidate(functions),
      );
      const invalidateFiles = (additionsOnly = false): void => {
        if (additionsOnly) void fileFacts.retryAvailable(availableFileDigests);
        else void fileFacts.recheckAvailability(availableFileDigests);
        if (!additionsOnly) this.problemFixes.invalidateMounts(nativeBackend);
        lookups.filesChanged();
        for (const tab of this.tabs.get()) {
          if (isReadOnlyTab(tab) || this.backendForTab(tab) !== nativeBackend)
            continue;
          this.workflowAssetChecks.get(tab.store)?.controller.abort();
          this.workflowModelChecks.get(tab.store)?.controller.abort();
        }
        this.backendsTick.update((value) => value + 1);
      };
      const disposeLookupFiles = connection.onMountsChanged((progressOnly) => {
        if (progressOnly) {
          for (const check of this.workflowAssetChecks.values()) {
            if (check.backend === nativeBackend) check.retryMissing?.();
          }
          void fileFacts.retryAvailable(availableFileDigests);
          return;
        }
        invalidateFiles();
      });
      const disposeLibraryChanges = connection.onLibraryChanged((kinds) => {
        if (classifyLibraryChange(kinds) === "additions") invalidateFiles(true);
        else if (classifyLibraryChange(kinds) === "authority")
          fileFacts.reset(undefined, true);
      });
      let catalogPrefix = this.settings.get<string>("search.registryUrl");
      const disposeCatalogSetting = this.settings.changed.subscribe(() => {
        const prefix = this.settings.get<string>("search.registryUrl");
        if (prefix === catalogPrefix) return;
        catalogPrefix = prefix;
        staleGen += 1;
        invalidateStoreDomains(connection, ["nodes"]);
        base.comfyTranslations.set([]);
        base.comfyTranslationsUnavailable.set(true);
        if (registry.get() !== undefined)
          startRefresh("registry static prefix changed");
        else void this.loadBackendSchemas(nativeBackend);
      });
      const disposeTerminalHydration = connection.onLiveTerminal((ref) => {
        hydrateDinksterTerminalExecution(
          connection,
          this.store,
          ref,
          prepareHydration,
        ).catch((error: unknown) => {
          this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
            diag(
              "error",
              "runtime",
              "execution.artifactHydrationFailed",
              failureMessage(
                error,
                `Outputs for ${label} could not be loaded.`,
              ),
            ),
          ]);
        });
      });
      nativeBackend = {
        ...base,
        protocol,
        connection,
        fileFacts,
        refreshDiagnostics: () => refreshDiagnostics(),
        dispose: () => {
          compositionRequest += 1;
          this.clearProblems(schemaProblemsOwner);
          this.clearProblems(packProblemsOwner);
          disposeCatalogSetting();
          disposeTerminalHydration();
          disposeLibraryChanges();
          disposePrincipal();
          disposeUploadPolicy();
          disposeMountHealth();
          disposeLookupChanges();
          disposeLookupFiles();
          disposeConnection();
          disposeDataInvalidation();
          disposeFileFacts();
          fileFacts.reset(false);
          scopedClient.dispose();
          lookups.dispose();
        },
      };
      this.schemaRefreshes.set(nativeBackend, () => startRefresh("requested"));
      return nativeBackend;
    }
  }

  /**
   * Connect an additional backend. Returns diagnostics on rejection
   * (duplicate url/id). `start` (default true) also connects + fetches
   * schemas; unit tests pass false and drive the registry directly.
   */
  addBackend(
    baseUrl: string,
    label?: string,
    start = true,
    protocol: BackendProtocol = "dinkster",
    persist = true,
  ): Backend | undefined {
    const trimmed = canonicalBackendUrl(baseUrl);
    const id = asConnectionId(trimmed || "local");
    if (this.backends.get().some((b) => b.id === id)) {
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "schema",
          "backend.duplicate",
          `machine '${trimmed}' is already connected`,
        ),
      ]);
      return undefined;
    }
    const entry = this.createBackend(
      id,
      label?.trim() || trimmed,
      trimmed,
      protocol,
    );
    this.retiredBackends.delete(id); // re-adding revives the live entry
    this.backends.update((list) => [...list, entry]);
    this.log("info", "Machines", `machine added: ${entry.label}`);
    this.backendsTick.update((v) => v + 1);
    if (persist) this.persistBackendAdd(entry);
    if (start) void this.startBackend(entry);
    return entry;
  }

  /**
   * URL-only add: identify a native engine or supervisor before adding it.
   * Nothing is added when the URL is unreachable or unrecognized; the
   * caller hears why through onFailure and the Log keeps the detail, so a
   * typo or down server is not a dead backend row. `discover` is injectable
   * for tests.
   */
  async addBackendByUrl(
    baseUrl: string,
    options?: {
      readonly label?: string;
      /** Injectable discovery for tests; defaults to the live probe. */
      readonly discover?: (url: string) => Promise<BackendDiscovery>;
      /** Connect + fetch schemas after add (default true); unit tests pass false. */
      readonly start?: boolean;
      /** Saved-row retries may adopt an entry added by cross-window storage sync. */
      readonly reuseExisting?: boolean;
      readonly onFailure?: (diagnostic: Diagnostic) => void;
    },
  ): Promise<Backend | undefined> {
    const trimmed = canonicalBackendUrl(baseUrl);
    const reject = (diagnostic: Diagnostic): undefined => {
      this.log("error", options?.label ?? trimmed, diagnostic.message);
      options?.onFailure?.(diagnostic);
      return undefined;
    };
    let found: BackendDiscovery;
    try {
      found = await (options?.discover?.(trimmed) ?? discoverBackend(trimmed));
    } catch (e) {
      // The live probe never throws, but an injected discovery can; keep
      // the named-problem contract instead of an unhandled rejection.
      return reject(
        diag(
          "error",
          "schema",
          "backend.discovery-failed",
          failureMessage(e, "The machine could not be found."),
        ),
      );
    }
    if (found.kind === "dinkster") {
      const duplicate = this.backends
        .get()
        .find((backend) => canonicalBackendUrl(backend.baseUrl) === trimmed);
      if (duplicate && !options?.reuseExisting) {
        return reject(
          diag(
            "error",
            "schema",
            "backend.duplicate",
            `machine '${trimmed}' is already in the list`,
            { data: { name: duplicate.label } },
          ),
        );
      }
      if (duplicate) {
        if (
          (options?.start ?? true) &&
          duplicate.connection.status.get() === "disconnected"
        )
          void this.startBackend(duplicate);
        return duplicate;
      }
      return this.addBackend(
        trimmed,
        options?.label,
        options?.start ?? true,
        "dinkster",
      );
    }
    const message = `'${trimmed}': ${found.detail}`;
    return reject(
      diag(
        "error",
        "schema",
        `backend.${found.kind}`,
        message,
        found.kind === "unrecognized" && found.status !== undefined
          ? { data: { status: found.status } }
          : undefined,
      ),
    );
  }

  /**
   * Persist one local add over the latest stored envelope. Reading storage at
   * write time preserves an edit another tab committed before this tab has
   * handled its storage event. External event application never calls this,
   * so the resulting event cannot echo around the tabs.
   */
  private persistBackendAdd(added: Backend): void {
    const current = readPersistedBackends();
    if (!current) {
      savePersistedBackends(this.persistableBackends());
      return;
    }
    const id = canonicalBackendUrl(added.baseUrl);
    if (current.some((backend) => canonicalBackendUrl(backend.baseUrl) === id))
      return;
    savePersistedBackends([
      ...current,
      { baseUrl: added.baseUrl, label: added.label, protocol: added.protocol },
    ]);
  }

  /** Persist one local removal without dropping unrelated external edits. */
  private persistBackendRemove(id: ConnectionId): void {
    const current = readPersistedBackends();
    if (!current) {
      savePersistedBackends(this.persistableBackends());
      return;
    }
    savePersistedBackends(
      current.filter((backend) => canonicalBackendUrl(backend.baseUrl) !== id),
    );
  }

  /** Current live fallback used only to repair an unreadable envelope. */
  private persistableBackends(): readonly PersistedBackend[] {
    return this.backends
      .get()
      .slice(1)
      .map((backend) => ({
        baseUrl: backend.baseUrl,
        label: backend.label,
        protocol: backend.protocol,
      }));
  }

  /**
   * Disconnect and remove a non-default backend. Its executions stay in the
   * store (frozen views remain truthful); tabs targeting it fall back to the
   * default backend by resolution, and their stale target entries are dropped.
   */
  removeBackend(id: ConnectionId, persist = true): void {
    const list = this.backends.get();
    const entry = list.find((b) => b.id === id);
    if (!entry || entry === list[0]) return; // default is not removable
    this.releaseModelDownloads(entry);
    this.supervisorPolls.get(id)?.();
    entry.connection.disconnect();
    entry.dispose();
    this.log("info", "Machines", `machine removed: ${entry.label}`);
    // Kept for URL resolution only: historical executions of a removed
    // backend still render their output/preview images through ITS /view.
    this.retiredBackends.set(id, entry);
    clearExecutionResults(id);
    this.backends.set(list.filter((b) => b !== entry));
    this.tabTargets.update((m) => {
      const next = new Map([...m].filter(([, target]) => target !== id));
      return next.size === m.size ? m : next;
    });
    this.backendsTick.update((v) => v + 1);
    if (persist) this.persistBackendRemove(id);
  }

  /** Stop transport and supervisor polling without forgetting the server or its targets. */
  disconnectBackend(backend: Backend): void {
    this.releaseModelDownloads(backend);
    this.supervisorPolls.get(backend.id)?.();
    backend.connection.disconnect();
  }

  /** Removed backends, retained only so their executions' /view URLs resolve. */
  private readonly retiredBackends = new Map<ConnectionId, Backend>();

  /**
   * The registry each compile artifact was produced against, keyed by the
   * ARTIFACT OBJECT (WeakMap: registry lifetime follows artifact lifetime,
   * no pruning bookkeeping), so FROZEN execution views resolve with the
   * EXACT schemas they compiled with - never a backend's current registry
   * after an epoch bump, never the default backend standing in for a removed
   * one, and never a same-hash impostor (extra-schema layering can replace
   * `schemas`/`resolve` while keeping the raw backend hash).
   */
  private readonly retainedRegistries = new WeakMap<
    CompileArtifact,
    SchemaRegistry
  >();
  private readonly recordedRunValues = new WeakMap<
    CompileArtifact,
    DinksterValuesClient
  >();
  private readonly pendingWorkspaceRegistrations = new Map<
    string,
    WorkspaceRegistration
  >();

  /**
   * The registry a frozen execution view must resolve with. Preference order
   * is the registry retained for the artifact at compile time, then the
   * run's own backend (live or retired) IF its registry still carries the
   * artifact's exact schema hash. Anything else would render the snapshot
   * with the wrong schemas, so a miss returns undefined - a visible
   * "schemas unavailable" state, never a silent fallback. Foreign runs (no
   * artifact) have no frozen view and return undefined too.
   */
  registryForExecution(ref: ExecutionRef): SchemaRegistry | undefined {
    const artifact = this.store.get(ref)?.artifact;
    if (!artifact) return undefined;
    const retained = this.retainedRegistries.get(artifact);
    if (retained && retained.hash === artifact.schemaHash) return retained;
    const live = this.backendFor(ref.connection)?.registry.get();
    if (live?.hash === artifact.schemaHash) return live;
    const retired = this.retiredBackends.get(ref.connection)?.registry.get();
    return retired?.hash === artifact.schemaHash ? retired : undefined;
  }

  /** Backend by connection id (e.g. from an ExecutionRef). */
  backendFor(id: ConnectionId | undefined): Backend | undefined {
    return this.backends.get().find((b) => b.id === id);
  }

  /**
   * GET /api/assets/{digest} URL for an execution's content-addressed output,
   * routed through the execution's OWN backend - never the active tab's.
   * A removed backend's historical outputs stay resolvable.
   */
  assetUrlForExecution(ref: ExecutionRef, digest: string): string {
    const backend =
      this.backendFor(ref.connection) ??
      this.retiredBackends.get(ref.connection) ??
      this.backends.get()[0]!;
    return `${backend.baseUrl}/api/assets/${encodeURIComponent(digest)}`;
  }

  /** Read historical asset bytes through the execution's original backend. */
  async readAssetForExecution(
    ref: ExecutionRef,
    digest: string,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer | undefined> {
    const backend =
      this.backendFor(ref.connection) ??
      this.retiredBackends.get(ref.connection);
    return backend?.connection.fetchAssetBytes(digest, signal);
  }

  /** Read historical native values through their original owner, without reconnecting it. */
  valuesForExecution(ref: ExecutionRef): DinksterValuesClient | undefined {
    const artifact = this.store.get(ref)?.artifact;
    const recorded = artifact && this.recordedRunValues.get(artifact);
    if (recorded) return recorded;
    const backend =
      this.backendFor(ref.connection) ??
      this.retiredBackends.get(ref.connection);
    return backend?.protocol === "dinkster"
      ? backend.connection.values()
      : undefined;
  }

  /** Granted original model bytes stay bound to the execution's native owner. */
  async readFile3dAssetForExecution(
    ref: ExecutionRef,
    asset: Readonly<Record<string, Json>>,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer | undefined> {
    const backend =
      this.backendFor(ref.connection) ??
      this.retiredBackends.get(ref.connection);
    if (backend?.protocol !== "dinkster") return undefined;
    signal?.throwIfAborted();
    if (asset.verification === "unverified") {
      const bytes = await backend.connection.fetchLocalAssetBytes(
        asset.localBinding as string,
        signal,
      );
      signal?.throwIfAborted();
      return bytes;
    }
    const execution = this.store.get(ref);
    if (
      execution === undefined ||
      !(
        validFile3dAsset(asset) ||
        (Object.keys(asset).length === 1 &&
          typeof asset.digest === "string" &&
          /^blake3:[0-9a-f]{64}$/.test(asset.digest))
      )
    )
      return undefined;
    const project = activeProjectId();
    const generation = this.assetConnectionGenerations.get(backend.connection);
    const current = (): boolean => {
      const latest = this.store.get(ref);
      return (
        !this.disposed &&
        activeProjectId() === project &&
        latest !== undefined &&
        latest.queuedAt === execution.queuedAt &&
        latest.outputs === execution.outputs &&
        latest.artifacts === execution.artifacts &&
        latest.artifact === execution.artifact &&
        latest.sourceDocument === execution.sourceDocument &&
        (this.backendFor(ref.connection) ??
          this.retiredBackends.get(ref.connection)) === backend &&
        generation === this.assetConnectionGenerations.get(backend.connection)
      );
    };
    if (!current()) return undefined;
    const bytes = await backend.connection.fetchAssetBytes(
      asset.digest as string,
      signal,
    );
    signal?.throwIfAborted();
    return current() ? bytes : undefined;
  }

  /**
   * The backend a tab works against: frozen tabs follow their execution's
   * connection; live tabs follow their target (default when unset or stale).
   */
  backendForTab(tab: Tab): Backend {
    if (tab.boardCard) {
      const backend = this.backends
        .get()
        .find(
          (candidate) => candidate.baseUrl === tab.boardCard!.entry.baseUrl,
        );
      if (!backend) throw new Error("This Board's machine is unavailable");
      return backend;
    }
    const fallback = this.backends.get()[0]!;
    if (tab.execution)
      return this.backendFor(tab.execution.connection) ?? fallback;
    if (tab.readOnlyDocument) return tab.readOnlyDocument.backend;
    const target = this.tabTargets.get().get(tab.id);
    return (target && this.backendFor(target)) ?? fallback;
  }

  /** Open the right-rail help page when the node's wire-42 marker permits it. */
  openNodeHelp(tab: Tab, nodeType: string): boolean {
    const schema = this.registryForTab(tab)?.resolve(nodeType);
    const backend = this.backendForTab(tab);
    if (
      schema?.hasDocs !== true ||
      schema.pack === undefined ||
      backend.protocol !== "dinkster"
    )
      return false;
    this.nodeHelpRequest.set({
      backendId: backend.id,
      pack: schema.pack,
      nodeType,
    });
    setPanelOpen(this.panels, this.dock, "node-help", "right", true);
    return true;
  }

  registryForTab(tab: Tab): SchemaRegistry | undefined {
    // Frozen views resolve with their execution's compile-time schemas, never
    // whatever registry the (possibly re-resolved) backend holds NOW.
    if (tab.execution) return this.registryForExecution(tab.execution);
    if (tab.readOnlyDocument) return tab.readOnlyDocument.registry;
    return this.backendForTab(tab).registry.get();
  }

  /** The kept node table the canvas draws from while `registryForTab` has none. */
  keptRegistryForTab(tab: Tab): SchemaRegistry | undefined {
    return isReadOnlyTab(tab)
      ? undefined
      : this.backendForTab(tab).keptRegistry.get();
  }

  /** Saved schemas can draw a workflow, but cannot settle a new engine-dependent derivation. */
  workflowCatalogPending(tab: Tab): boolean {
    return (
      !isReadOnlyTab(tab) && this.backendCatalogPending(this.backendForTab(tab))
    );
  }

  private backendCatalogPending(backend: Backend): boolean {
    const status = backend.schemaState.get().status;
    const supervisor = backend.supervisor.get();
    return (
      backend.registry.get() === undefined ||
      status === "loading" ||
      status === "waiting" ||
      supervisor?.state === "starting" ||
      supervisor?.progress !== undefined ||
      backend.composition.get() !== undefined
    );
  }

  /** Why what the engine answers is off for this tab: no engine is open, or its real node table has not arrived. */
  engineOffReason(
    tab: Tab,
    message: (key: string) => string,
    updating = false,
  ): string | undefined {
    installBuildAssetFailureListeners();
    if (this.isOlderPage(tab)) return message("shell.run.olderPage");
    if (updating) return message("shell.status.updating");
    const backend = this.backendForTab(tab);
    const supervisor = backend.supervisor.get();
    if (supervisor?.state === "failed") return message("shell.engine.failed");
    if (noEngineOpen(supervisor) || supervisor?.state === "stopped")
      return message("shell.engine.notRunning");
    if (supervisor?.state === "starting")
      return message("shell.engine.stillStarting");
    if (tab.execution || this.registryForTab(tab) !== undefined)
      return undefined;
    return message(
      backend.schemaState.get().status === "error"
        ? "shell.engine.notAnswering"
        : "shell.engine.stillStarting",
    );
  }

  /** Pane-local widget definitions, independent of the focused shell's world. */
  widgetRegistryForTab(tab: Tab | undefined): typeof this.widgetRegistry {
    const registry = tab === undefined ? undefined : this.registryForTab(tab);
    const digest = registry?.extensionSnapshotPair?.digest;
    return digest === undefined
      ? this.widgetRegistry
      : (this.extensionWorlds.get(registry!.connection)?.get(digest)?.widgets ??
          this.widgetRegistry);
  }

  // -- Schema arrival -------------------------------------------------------

  private readonly extraRules: {
    layer: "pack" | "core";
    rule: ReplacementRule;
  }[] = [];
  private extraRulesVersion = 0;
  private readonly loadedReplacementRules = new WeakMap<
    SchemaRegistry,
    {
      readonly schemas: ReadonlyMap<string, NodeSchema>;
      readonly resolve: SchemaResolver;
    }
  >();
  private readonly pendingReplacementRules = new WeakMap<
    SchemaRegistry,
    Promise<ReadonlyMap<string, NodeSchema>>
  >();
  private readonly replacementRegistries = new WeakMap<
    SchemaRegistry,
    {
      registry: ReplacementRegistry;
      version: number;
      hasSchemaRules: boolean;
      translations: readonly ComfyTranslation[];
      extraRules: readonly {
        readonly layer: "pack" | "core";
        readonly rule: ReplacementRule;
      }[];
      readonly ruleOwners: ReadonlyMap<ReplacementRule, string>;
    }
  >();

  private schemasWithReplacements(
    registry: SchemaRegistry,
  ): ReadonlyMap<string, NodeSchema> {
    return (
      this.loadedReplacementRules.get(registry)?.schemas ?? registry.schemas
    );
  }

  private resolverWithReplacements(registry: SchemaRegistry): SchemaResolver {
    return (
      this.loadedReplacementRules.get(registry)?.resolve ?? registry.resolve
    );
  }

  private ensureRegistryReplacements(
    backend: Backend,
    registry: SchemaRegistry,
  ): Promise<ReadonlyMap<string, NodeSchema>> {
    const loaded = this.loadedReplacementRules.get(registry);
    if (loaded !== undefined || registry.replacements === undefined)
      return Promise.resolve(loaded?.schemas ?? registry.schemas);
    const inflight = this.pendingReplacementRules.get(registry);
    if (inflight !== undefined) return inflight;
    const request = (
      typeof backend.connection.fetchReplacementRules === "function"
        ? backend.connection.fetchReplacementRules(registry.replacements.hash)
        : Promise.resolve({ byTarget: new Map(), diagnostics: [] })
    )
      .then((decoded) => {
        if (decoded.diagnostics.length > 0)
          this.reportProblems(GLOBAL_PROBLEMS_OWNER, decoded.diagnostics);
        const schemas = attachReplacementRules(registry.schemas, decoded);
        const resolve: SchemaResolver = Object.assign(
          (type: string) => schemas.get(type),
          {
            forEditorRole: (role: string) =>
              schemaForEditorRole(schemas.values(), role),
            typeDisplayNames: registry.resolve.typeDisplayNames,
            ...(registry.resolve.typeAcceptance === undefined
              ? {}
              : { typeAcceptance: registry.resolve.typeAcceptance }),
          },
        );
        this.loadedReplacementRules.set(registry, { schemas, resolve });
        this.replacementRegistries.delete(registry);
        this.extraRulesVersion++;
        this.backendsTick.update((v) => v + 1);
        return schemas;
      })
      .finally(() => {
        if (this.pendingReplacementRules.get(registry) === request)
          this.pendingReplacementRules.delete(registry);
      });
    this.pendingReplacementRules.set(registry, request);
    return request;
  }

  registerReplacementRule(
    layer: "pack" | "core",
    rule: ReplacementRule,
  ): readonly Diagnostic[] {
    const diagnostics = createReplacementRegistry().register(layer, rule);
    if (diagnostics.length > 0) {
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, diagnostics);
      return diagnostics;
    }
    this.extraRules.push({ layer, rule });
    this.extraRulesVersion++;
    return [];
  }

  private replacementRegistryFor(reg: SchemaRegistry, tab: Tab) {
    const translations = this.backendForTab(tab).comfyTranslations.get();
    const needsSchemaRules =
      reg.replacements === undefined ||
      this.loadedReplacementRules.has(reg) ||
      documentNeedsReplacementRules(
        tab.store.doc,
        reg.replacements.sources,
        reg.schemas,
      );
    const cached = this.replacementRegistries.get(reg);
    if (
      cached?.version === this.extraRulesVersion &&
      cached.translations === translations &&
      (cached.hasSchemaRules || !needsSchemaRules)
    )
      return cached;
    const schemas = this.schemasWithReplacements(reg);
    const registry = createReplacementRegistry();
    const diagnostics = needsSchemaRules
      ? [...registerSchemaRules(registry, schemas.values())]
      : [];
    const ruleOwners = new Map<ReplacementRule, string>();
    if (needsSchemaRules) {
      for (const schema of schemas.values()) {
        for (const rule of schema.replacements ?? [])
          ruleOwners.set(rule, schema.type);
      }
    }
    const installed = new Set([
      ...(reg.replacements?.sources ?? []),
      ...[...schemas.values()].flatMap((schema) =>
        [...(schema.replacements ?? []), ...(schema.importRules ?? [])].map(
          (rule) => rule.from,
        ),
      ),
    ]);
    const extraRules = [
      ...this.extraRules,
      ...translations.flatMap((record) =>
        isImportRule(record.rule) ||
        installed.has(record.source ?? record.rule.from)
          ? []
          : [
              {
                layer: "pack" as const,
                rule: {
                  ...record.rule,
                  from: record.source ?? record.rule.from,
                },
              },
            ],
      ),
    ];
    for (const { layer, rule } of extraRules)
      diagnostics.push(...registry.register(layer, rule));
    this.reportProblems(GLOBAL_PROBLEMS_OWNER, diagnostics);
    const result = {
      registry,
      version: this.extraRulesVersion,
      hasSchemaRules: needsSchemaRules,
      translations,
      extraRules,
      ruleOwners,
    };
    this.replacementRegistries.set(reg, result);
    return result;
  }

  scanTabReplacements(tab: Tab): readonly ReplacementScanItem[] {
    const registry = this.registryForTab(tab);
    if (isReadOnlyTab(tab) || registry === undefined) return [];
    if (
      registry.replacements !== undefined &&
      !this.loadedReplacementRules.has(registry) &&
      documentNeedsReplacementRules(
        tab.store.doc,
        registry.replacements.sources,
        registry.schemas,
      )
    ) {
      void this.ensureRegistryReplacements(this.backendForTab(tab), registry);
    }
    const schemas = this.schemasWithReplacements(registry);
    return scanReplacements(
      tab.store.doc,
      this.replacementRegistryFor(registry, tab).registry,
      this.resolverWithReplacements(registry),
      schemas.values(),
    );
  }

  async applyReplacements(
    tab: Tab,
    items: readonly ReplacementScanItem[],
  ): Promise<boolean> {
    const registry = this.registryForTab(tab);
    if (registry === undefined) return false;
    const schemas = this.schemasWithReplacements(registry);
    const invocation = replacementInvocation(
      items,
      tab.store.doc,
      this.resolverWithReplacements(registry),
      schemas.values(),
      tab.store.allocationActor,
    );
    return (
      invocation !== undefined &&
      (await this.dispatchEditInBackground(tab, invocation)).ok
    );
  }

  readonly problemFixes = new ProblemFixes(this);
  private readonly keptNumberFixes = new WeakMap<
    DocumentSession,
    Map<string, Pick<StoredNumberFix, "before" | "stamp" | "owner">>
  >();

  private editorRoleSchemasFor(resolve: SchemaResolver): readonly NodeSchema[] {
    const found: NodeSchema[] = [];
    for (const kind of this.virtualNodeKinds.values()) {
      if (kind.schema.editorRole !== undefined) {
        found.push(kind.schema);
        const backendRole = resolve.forEditorRole?.(kind.schema.editorRole);
        if (
          backendRole !== undefined &&
          !this.virtualNodeKinds.has(backendRole.type)
        ) {
          found.push(backendRole);
        }
      }
    }
    return found;
  }

  async scanTabProblemsInBackground(
    tab: Tab,
    document = tab.store.doc,
    options: NonNullable<Parameters<AppState["scanTabProblemFixes"]>[2]> & {
      readonly numbersOnly?: boolean;
      readonly signal?: AbortSignal;
      readonly slot?: string;
    } = {},
  ): Promise<WorkflowProblems> {
    const registry = this.registryForTab(tab);
    if (registry === undefined)
      return { fixes: [], saveTargets: [], companions: new Map() };
    const backend = this.backendForTab(tab);
    const resolve = options.resolve ?? registry.resolve;
    const schemas = usedSchemasForDocument(
      document,
      (type) => this.virtualNodeSchema(type) ?? resolve(type),
      undefined,
      this.editorRoleSchemasFor(resolve),
    );
    const result = await this.workflowThreads.scanProblems(
      {
        document,
        schemas,
        locale: activeLocale.get().tag,
        numbersOnly: options.numbersOnly ?? false,
        typeDisplayNames: resolve.typeDisplayNames,
        typeAcceptance: resolve.typeAcceptance?.(),
      },
      {
        lookupAnswers: isReadOnlyTab(tab)
          ? undefined
          : (options.lookupAnswers ??
            lookupAnswersOf({ entry: backend.lookups.snapshot() })),
        fileFacts: isReadOnlyTab(tab)
          ? undefined
          : (options.fileFacts ?? backend.fileFacts.snapshot()),
      },
      {
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.slot === undefined ? {} : { slot: options.slot }),
      },
    );
    return isReadOnlyTab(tab)
      ? { ...result, fixes: [], saveTargets: [] }
      : {
          ...result,
          fixes: this.filterKeptNumberFixes(
            tab,
            result.fixes,
            document,
            options.keptOnly,
            false,
          ),
        };
  }

  private async applyNewExternalNumberFixes(
    tab: Tab,
    beforeOptions: NonNullable<Parameters<AppState["scanTabProblemFixes"]>[2]>,
    afterOptions: NonNullable<
      Parameters<AppState["scanTabProblemFixes"]>[2]
    > = {},
  ): Promise<void> {
    const store = tab.store;
    const backend = this.backendForTab(tab);
    try {
      while (
        !this.disposed &&
        tab.store === store &&
        this.tabs.get().includes(tab) &&
        this.backendForTab(tab) === backend
      ) {
        const document = store.doc;
        const registry = this.registryForTab(tab);
        const generation = backend.lookupGeneration.get();
        const [before, after] = await Promise.all([
          this.scanTabProblemsInBackground(tab, document, {
            ...beforeOptions,
            numbersOnly: true,
          }),
          this.scanTabProblemsInBackground(tab, document, {
            ...afterOptions,
            numbersOnly: true,
          }),
        ]);
        if (
          this.disposed ||
          tab.store !== store ||
          !this.tabs.get().includes(tab) ||
          this.backendForTab(tab) !== backend
        )
          return;
        // Keep the original cause when another edit or fact arrives while checking.
        if (
          this.registryForTab(tab) !== registry ||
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
        await this.applyProblemFixes(tab, fixes, true);
        return;
      }
    } catch (error) {
      if (!this.disposed) console.warn("Automatic number check failed", error);
    }
  }

  scanTabNumberFixes(
    tab: Tab,
    document = tab.store.doc,
  ): readonly StoredNumberFix[] {
    return this.scanTabProblemFixes(tab, document).filter(
      (fix): fix is StoredNumberFix => fix.kind === "number",
    );
  }

  private *tabNodePlaces(
    tab: Tab,
    document: WorkflowDocument,
  ): Generator<ButtonPlace> {
    function* visit(
      graphId: string,
      instancePath: readonly string[],
      ancestors: ReadonlySet<string>,
    ): Generator<ButtonPlace> {
      if (ancestors.has(graphId)) return;
      for (const node of Object.values(document.graphs[graphId]?.nodes ?? {})) {
        yield { tab, graphId, nodeId: node.id, button: "", instancePath };
        const child = subgraphDefIdOf(node.type);
        if (child !== undefined)
          yield* visit(
            child,
            [...instancePath, node.id],
            new Set([...ancestors, graphId]),
          );
      }
    }
    yield* visit(document.root, [], new Set());
    for (const graphId of Object.keys(document.graphs))
      if (graphId !== document.root) yield* visit(graphId, [], new Set());
  }

  /** Every occurrence is checked: siblings can store different promoted values. */
  scanTabProblemFixes(
    tab: Tab,
    document = tab.store.doc,
    options: {
      readonly lookupAnswers?: ElaborateOptions["lookupAnswers"];
      readonly fileFacts?: ElaborateOptions["fileFacts"];
      readonly resolve?: SchemaResolver;
      readonly keptOnly?: boolean;
    } = {},
  ): readonly StoredProblemFix[] {
    if (
      isReadOnlyTab(tab) ||
      this.registryForTab(tab) === undefined ||
      (options.keptOnly && !this.keptNumberFixes.get(tab.store)?.size)
    )
      return [];
    const { lookupAnswers, fileFacts, resolve } = options;
    const fixes = new Map<string, StoredProblemFix>();
    // Keep definition-only causes: promoted fields can hide a definition's stored values.
    const occurrenceCauses = new Set<string>();
    for (const place of this.tabNodePlaces(tab, document)) {
      const host = {
        ...createActionHost(this, undefined, place, resolve),
        ...(lookupAnswers === undefined ? {} : { lookupAnswers }),
        ...(fileFacts === undefined ? {} : { fileFacts }),
      };
      for (const fix of [
        ...storedNumberFixes(document, place, host),
        ...storedRuleFixes(document, place, host),
      ]) {
        const cause = JSON.stringify([
          place.graphId,
          place.nodeId,
          fix.kind,
          fix.kind === "rule" ? fix.rule : fix.valueKey,
          fix.stamp,
        ]);
        if (place.instancePath?.length) occurrenceCauses.add(cause);
        else if (place.graphId !== document.root && occurrenceCauses.has(cause))
          continue;
        const key = problemFixKey(fix);
        if (!fixes.has(key)) fixes.set(key, fix);
      }
    }
    return this.filterKeptNumberFixes(
      tab,
      [...fixes.values()],
      document,
      options.keptOnly,
    );
  }

  scanTabDefaultNumberProblems(tab: Tab): readonly Diagnostic[] {
    if (isReadOnlyTab(tab) || this.registryForTab(tab) === undefined) return [];
    return [...this.tabNodePlaces(tab, tab.store.doc)].flatMap((place) =>
      defaultNumberProblems(
        tab.store.doc,
        place,
        createActionHost(this, undefined, place),
      ),
    );
  }

  private filterKeptNumberFixes(
    tab: Tab,
    fixes: readonly StoredProblemFix[],
    document: WorkflowDocument,
    keptOnly = false,
    prune = true,
  ): readonly StoredProblemFix[] {
    const kept = this.keptNumberFixes.get(tab.store);
    return fixes.filter((fix) => {
      if (fix.kind === "rule") return !keptOnly;
      const key = JSON.stringify([
        fix.owner.graphId,
        fix.owner.nodeId,
        fix.owner.valueKey,
        fix.stamp,
      ]);
      const cause = kept?.get(key);
      const isKept = fix.before === cause?.before && fix.stamp === cause.stamp;
      if (prune && !isKept && document === tab.store.doc) kept?.delete(key);
      return keptOnly ? isKept : !isKept;
    });
  }

  scanTabSaveTargetFixes(
    tab: Tab,
    readyMounts: ReadonlySet<string>,
    document = tab.store.doc,
  ): readonly StoredSaveTargetFix[] {
    if (isReadOnlyTab(tab) || this.registryForTab(tab) === undefined) return [];
    const fixes = new Map<string, StoredSaveTargetFix>();
    for (const place of this.tabNodePlaces(tab, document)) {
      for (const fix of storedSaveTargetFixes(
        document,
        place,
        createActionHost(this, undefined, place),
        readyMounts,
      )) {
        const key = JSON.stringify([
          place.graphId,
          place.instancePath,
          place.nodeId,
          fix.valueKey,
        ]);
        if (!fixes.has(key)) fixes.set(key, fix);
      }
    }
    return [...fixes.values()];
  }

  /** Offered corrections are rechecked and stored as one operation. */
  applyProblemFixes(
    tab: Tab,
    fixes: readonly StoredProblemFix[],
    automatic = false,
    options: Parameters<typeof applyStoredProblemFixes>[3] = {},
  ): Promise<PressOutcome> {
    const store = tab.store;
    const first = fixes[0] ?? options.saveTargets?.fixes[0];
    if (
      isReadOnlyTab(tab) ||
      first === undefined ||
      !this.tabs.get().includes(tab)
    )
      return Promise.resolve({ kind: "cancelled", skipped: [], notes: [] });
    const place = { tab, ...first.part, button: "" };
    const numericCorrections = new Map<string, NumericCorrection>();
    if (automatic && !options.lead?.length)
      for (const fix of fixes) {
        if (fix.kind !== "number") continue;
        const key = JSON.stringify([
          fix.owner.graphId,
          fix.owner.nodeId,
          fix.owner.valueKey,
        ]);
        const previous = numericCorrections.get(key);
        numericCorrections.set(key, {
          owner: fix.owner,
          causes: [
            ...(previous?.causes ?? []),
            {
              graphId: fix.part.graphId,
              nodeId: fix.part.nodeId,
              instancePath: fix.part.instancePath ?? [],
              valueKey: fix.valueKey,
              stamp: fix.stamp,
            },
          ],
        });
      }
    return applyStoredProblemFixes(
      store,
      fixes,
      createActionHost(this, undefined, place),
      {
        noWait: automatic,
        ...options,
        ...(numericCorrections.size === 0
          ? {}
          : { numericCorrections: [...numericCorrections.values()] }),
        stillCurrent: () =>
          this.tabs.get().includes(tab) &&
          tab.store === store &&
          options.stillCurrent?.() !== false,
        staleMessage: t("problemFix.workflowChanged"),
        onStored: (record, document) => {
          options.onStored?.(record, document);
          if (!automatic || tab.store !== store) return;
          this.reportNumberAdjustments(
            tab,
            fixes,
            record,
            document,
            !!options.lead?.length,
          );
        },
      },
    );
  }

  private reportNumberAdjustments(
    tab: Tab,
    fixes: readonly StoredProblemFix[],
    record: HistorySnapshotRecord,
    document: WorkflowDocument,
    leadingEdit: boolean,
  ): void {
    const byOwner = new Map<string, StoredNumberFix[]>();
    for (const fix of fixes) {
      if (fix.kind !== "number") continue;
      const key = JSON.stringify([
        fix.owner.graphId,
        fix.owner.nodeId,
        fix.owner.valueKey,
      ]);
      byOwner.set(key, [...(byOwner.get(key) ?? []), fix]);
    }
    // Notice Undo takes back corrections, not the user's leading edit.
    if (leadingEdit) {
      const forward: PatchOp[] = [...byOwner.values()].map(([fix]) => ({
        op: "replace",
        path: [
          "graphs",
          fix!.owner.graphId,
          "nodes",
          fix!.owner.nodeId,
          "values",
          fix!.owner.valueKey,
        ],
        oldValue: fix!.before,
        value:
          document.graphs[fix!.owner.graphId]!.nodes[fix!.owner.nodeId]!.values[
            fix!.owner.valueKey
          ]!,
      }));
      record = { forward, inverse: invertOps(forward) };
    }
    const paths = firstOccurrencePaths(document);
    this.reportAdjustments(
      tab,
      record,
      [...byOwner.values()].map((causes): Adjustment => {
        const fix = causes[0]!;
        const node = document.graphs[fix.part.graphId]!.nodes[fix.part.nodeId]!;
        const instancePath = fix.part.instancePath?.length
          ? fix.part.instancePath.map(asNodeId)
          : (paths.get(fix.part.graphId) ?? []);
        return {
          kind: "numberOutsideLimits",
          graphId: fix.part.graphId,
          nodeId: fix.part.nodeId,
          rowValueKey: fix.valueKey,
          numberCauses: causes.map(({ before, stamp, owner }) => ({
            before,
            stamp,
            owner,
          })),
          node:
            node.title ??
            this.registryForTab(tab)?.resolve(node.type)?.displayName ??
            node.type,
          details: [
            t("fixesNotice.change.numberOutsideLimits", {
              row: fix.label,
              before: String(fix.before),
              after: String(fix.after),
            }),
          ],
          count: 1,
          anchor: {
            occurrence: { instancePath, node: asNodeId(fix.part.nodeId) },
          },
        };
      }),
      document,
    );
  }

  private reportSharedNumberCorrections(tab: Tab, op: SessionOp): void {
    const forward: PatchOp[] = [];
    const adjustments: Adjustment[] = [];
    for (const correction of op.numericCorrections ?? []) {
      const cause = correction.causes[0]!;
      const { graphId, nodeId, valueKey } = correction.owner;
      const graph = tab.store.doc.graphs[cause.graphId];
      const node = graph?.nodes[cause.nodeId];
      if (node === undefined) continue;
      const schema = this.registryForTab(tab)?.resolve(node.type);
      const row =
        schema === undefined
          ? undefined
          : elabInputsOf(
              elaborateInterface(
                schema,
                node,
                buildGraphConnectivity(graph!)(node.id),
              ),
            ).find((row) => row.address.port === cause.valueKey);
      forward.push({
        op: "replace",
        path: ["graphs", graphId, "nodes", nodeId, "values", valueKey],
        oldValue: correction.before,
        value: correction.after,
      });
      adjustments.push({
        kind: "numberOutsideLimits",
        graphId: cause.graphId,
        nodeId: cause.nodeId,
        rowValueKey: cause.valueKey,
        numberCauses: correction.causes.map(({ stamp }) => ({
          before: correction.before,
          stamp,
          owner: correction.owner,
        })),
        node: node.title ?? schema?.displayName ?? node.type,
        details: [
          t("fixesNotice.change.numberOutsideLimits", {
            row: row?.spec.displayName ?? cause.valueKey,
            before: String(correction.before),
            after: String(correction.after),
          }),
        ],
        count: 1,
        anchor: {
          occurrence: {
            instancePath: cause.instancePath.map(asNodeId),
            node: asNodeId(cause.nodeId),
          },
        },
      });
    }
    this.reportAdjustments(
      tab,
      { forward, inverse: invertOps(forward) },
      adjustments,
    );
  }

  /**
   * Adds the changes the editor made by itself in one stored batch to the
   * tab's notice; an open Review keeps its place and selection. `record` is
   * the batch's own patches, which the notice's Undo and Redo replay.
   */
  reportAdjustments(
    tab: Tab,
    record: HistorySnapshotRecord,
    adjustments: readonly Adjustment[],
    document = tab.store.doc,
  ): void {
    if (adjustments.length === 0 || !this.tabs.get().includes(tab)) return;
    const before = replayHistoryOps(document, record.inverse).doc;
    this.adjustmentNotices.update((current) => {
      const previous = current.get(tab.id);
      const notice = previous?.undone === undefined ? previous : undefined;
      return new Map(current).set(tab.id, {
        owner: tab.id,
        adjustments: [...(notice?.adjustments ?? []), ...adjustments],
        records: [...(notice?.records ?? []), { ...record, before }],
        recordKinds: [...(notice?.recordKinds ?? []), adjustments[0]!.kind],
        dismissed: notice?.dismissed ?? false,
      });
    });
  }

  private removeEditedNumberAdjustments(
    tabId: string,
    paths: readonly (readonly (string | number)[])[],
  ): void {
    const notice = this.adjustmentNotices.get().get(tabId);
    if (notice === undefined) return;
    const document = this.tabs.get().find((tab) => tab.id === tabId)?.store.doc;
    const affected = notice.adjustments.filter((adjustment) =>
      adjustment.numberCauses?.some(({ owner }) => {
        if (
          !paths.some((path) =>
            pathsOverlap(path, [
              "graphs",
              owner.graphId,
              "nodes",
              owner.nodeId,
              "values",
              owner.valueKey,
            ]),
          )
        )
          return false;
        const key = `${owner.graphId}/${owner.nodeId}#values.${owner.valueKey}`;
        const recorded = notice.records
          .flatMap((record) => record.forward)
          .filter((patch) =>
            adjustmentKeys(patch, "numberOutsideLimits").includes(key),
          )
          .at(-1);
        // A shared acknowledgement confirms the optimistic correction, not a later edit.
        return (
          notice.undone !== undefined ||
          recorded === undefined ||
          recorded.op === "remove" ||
          !jsonSameValue(
            document?.graphs[owner.graphId]?.nodes[owner.nodeId]?.values[
              owner.valueKey
            ],
            recorded.value,
          )
        );
      }),
    );
    if (affected.length === 0) return;
    // The runner publishes its automatic batch's record after the operation.
    // Wait for it so a successive correction is not mistaken for a personal edit.
    queueMicrotask(() =>
      this.adjustmentNotices.update((current) => {
        const latest = current.get(tabId);
        if (latest === undefined) return current;
        const removed = affected.filter(
          (adjustment) =>
            latest.adjustments.includes(adjustment) &&
            !adjustment.numberCauses!.some(({ owner }) => {
              const key = `${owner.graphId}/${owner.nodeId}#values.${owner.valueKey}`;
              const previous = notice.records
                .flatMap((record) => record.forward)
                .filter((patch) =>
                  adjustmentKeys(patch, "numberOutsideLimits").includes(key),
                )
                .at(-1);
              return (
                previous !== undefined &&
                previous.op !== "remove" &&
                latest.records.some(
                  (record, index) =>
                    index >= notice.records.length &&
                    latest.recordKinds[index] === "numberOutsideLimits" &&
                    record.forward.some(
                      (patch) =>
                        patch.op !== "add" &&
                        adjustmentKeys(patch, "numberOutsideLimits").includes(
                          key,
                        ) &&
                        jsonSameValue(patch.oldValue, previous.value),
                    ),
                )
              );
            }),
        );
        if (removed.length === 0) return current;
        const keys = new Set(
          removed.flatMap((adjustment) =>
            adjustment.numberCauses!.map(
              ({ owner }) =>
                `${owner.graphId}/${owner.nodeId}#values.${owner.valueKey}`,
            ),
          ),
        );
        const keep = (patch: PatchOp): boolean =>
          !adjustmentKeys(patch, "numberOutsideLimits").some((key) =>
            keys.has(key),
          );
        const adjustments = latest.adjustments.filter(
          (adjustment) => !removed.includes(adjustment),
        );
        const next = new Map(current);
        if (adjustments.length === 0) next.delete(tabId);
        else
          next.set(tabId, {
            ...latest,
            adjustments,
            records: latest.records.map((record, index) =>
              index < notice.records.length &&
              latest.recordKinds[index] === "numberOutsideLimits"
                ? {
                    ...record,
                    forward: record.forward.filter(keep),
                    inverse: record.inverse.filter(keep),
                  }
                : record,
            ),
            ...(latest.undone === undefined
              ? {}
              : {
                  undone: {
                    ...latest.undone,
                    redo: latest.undone.redo.filter(keep),
                  },
                }),
          });
        return next;
      }),
    );
  }

  /** Whether the document still holds the notice's changes, holds what they replaced, or neither. */
  adjustmentNoticeState(tabId: string): AdjustmentNoticeState | undefined {
    const notice = this.adjustmentNotices.get().get(tabId);
    const tab = this.tabs.get().find((candidate) => candidate.id === tabId);
    if (notice === undefined || tab === undefined) return undefined;
    if (notice.refusedAt === tab.store.revision) return "refused";
    if (holdsRecorded(tab.store.doc, this.adjustmentRedoOps(notice)))
      return "undone";
    return this.adjustmentUndoPlan(tab, notice) === undefined
      ? "refused"
      : "ready";
  }

  private adjustmentRedoOps(notice: AdjustmentNotice): readonly PatchOp[] {
    return (
      notice.undone?.redo ?? notice.records.flatMap((record) => record.forward)
    );
  }

  /**
   * What the notice's Undo puts back. An adjustment the user changed since,
   * in an edit still on their undo history, is left as it is and counted as
   * kept: a replaced node with its values and wires, or one removed choice.
   * Any other changed value, such as one another person changed in a shared
   * session, refuses the whole Undo (undefined).
   */
  private adjustmentUndoPlan(
    tab: Tab,
    notice: AdjustmentNotice,
  ): { readonly ops: readonly PatchOp[]; readonly kept: number } | undefined {
    const replay = adjustmentUndoReplay(
      tab.store.doc,
      tab.store.historySnapshot(),
      notice,
    );
    const registry = this.registryForTab(tab);
    try {
      return replay !== undefined &&
        adjustmentWiresSurvive(
          tab.store.doc,
          notice,
          replay.restored,
          this.resolverWithVirtualNodes(registry?.resolve ?? (() => undefined)),
          registry !== undefined,
        )
        ? replay
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Takes back every change the notice lists in one undo step, leaving every
   * other edit alone, and the adjustments the user changed since.
   */
  undoAdjustments(tabId: string): boolean {
    const notice = this.adjustmentNotices.get().get(tabId);
    const tab = this.tabs.get().find((candidate) => candidate.id === tabId);
    if (
      notice === undefined ||
      tab === undefined ||
      this.adjustmentNoticeState(tabId) !== "ready"
    )
      return false;
    const plan = this.adjustmentUndoPlan(tab, notice)!;
    // When the user changed every adjustment since, nothing is put back and all are reported kept.
    if (plan.ops.length > 0 && !this.replayAdjustments(tab, notice, plan.ops))
      return false;
    const keptNumbers = this.keptNumberFixes.get(tab.store) ?? new Map();
    for (const cause of notice.adjustments.flatMap(
      (adjustment) => adjustment.numberCauses ?? [],
    )) {
      const { graphId, nodeId, valueKey } = cause.owner;
      const key = JSON.stringify([graphId, nodeId, valueKey, cause.stamp]);
      if (
        tab.store.doc.graphs[graphId]?.nodes[nodeId]?.values[valueKey] ===
        cause.before
      )
        keptNumbers.set(key, cause);
    }
    this.keptNumberFixes.set(tab.store, keptNumbers);
    const undone = { redo: invertOps(plan.ops), kept: plan.kept };
    this.adjustmentNotices.update((current) =>
      new Map(current).set(tabId, { ...notice, undone }),
    );
    return true;
  }

  /** Puts back what the notice's Undo took back, in one undo step. */
  redoAdjustments(tabId: string): boolean {
    const notice = this.adjustmentNotices.get().get(tabId);
    const tab = this.tabs.get().find((candidate) => candidate.id === tabId);
    if (
      notice === undefined ||
      tab === undefined ||
      this.adjustmentNoticeState(tabId) !== "undone"
    )
      return false;
    const redo = this.adjustmentRedoOps(notice);
    if (redo.length > 0 && !this.replayAdjustments(tab, notice, redo))
      return false;
    const { undone: _, ...rest } = notice;
    this.adjustmentNotices.update((current) =>
      new Map(current).set(tabId, rest),
    );
    return true;
  }

  private replayAdjustments(
    tab: Tab,
    notice: AdjustmentNotice,
    ops: readonly PatchOp[],
  ): boolean {
    if (tab.store.replayRecorded(ops)) {
      reconcileGraphNavigation(tab);
      return true;
    }
    const refusedAt = tab.store.revision;
    this.adjustmentNotices.update((current) =>
      new Map(current).set(tab.id, { ...notice, refusedAt }),
    );
    return false;
  }

  /** The cross: the notice leaves the canvas and its count stays in the status bar. */
  dismissAdjustmentNotice(tabId: string): void {
    // Once everything was taken back nothing stays adjusted, so no count remains.
    if (this.adjustmentNoticeState(tabId) === "undone")
      this.clearAdjustmentNotice(tabId);
    else this.setAdjustmentNoticeDismissed(tabId, true);
  }

  /** The status bar count brings the notice back. */
  reopenAdjustmentNotice(tabId: string): void {
    this.setAdjustmentNoticeDismissed(tabId, false);
  }

  private setAdjustmentNoticeDismissed(
    tabId: string,
    dismissed: boolean,
  ): void {
    const notice = this.adjustmentNotices.get().get(tabId);
    if (notice === undefined || notice.dismissed === dismissed) return;
    this.adjustmentNotices.update((current) =>
      new Map(current).set(tabId, {
        ...notice,
        dismissed,
        reopened: !dismissed,
      }),
    );
  }

  /** Saving, closing or replacing the tab clears its notice and count; the changed values stay. */
  clearAdjustmentNotice(tabId: string): void {
    if (!this.adjustmentNotices.get().has(tabId)) return;
    this.adjustmentNotices.update((current) => {
      const next = new Map(current);
      next.delete(tabId);
      return next;
    });
  }

  /**
   * On open, wires from a member that is no longer part of its node are
   * removed and stay problems, in one batch. Then a choice or variant whose
   * pack removed it is replaced, in its own batch reported in the tab's
   * notice, so the notice's Undo puts back only what it lists. A state the
   * editor cannot replace stays a problem.
   */
  private adjustRemovedPartsOnOpen(
    tab: Tab,
    yieldControl?: () => Promise<void>,
  ): Promise<void> | undefined {
    const scan = this.scanRemovedPartsOnOpen(tab, yieldControl);
    const advance = (): Promise<void> | undefined => {
      const step = scan.next();
      return step.done ? step.value : step.value.then(advance);
    };
    return advance();
  }

  private *scanRemovedPartsOnOpen(
    tab: Tab,
    yieldControl?: () => Promise<void>,
  ): Generator<Promise<void>, Promise<void> | undefined> {
    const registry = this.registryForTab(tab);
    if (registry === undefined) return;
    const document = tab.store.doc;
    const store = tab.store;
    const current = () =>
      !this.disposed &&
      this.tabs.get().includes(tab) &&
      tab.store === store &&
      store.doc === document &&
      this.registryForTab(tab) === registry;
    let deadline = performance.now() + 8;
    const resume = () =>
      !this.disposed && this.tabs.get().includes(tab) && tab.store === store
        ? this.adjustRemovedPartsOnOpen(tab, yieldControl)
        : undefined;
    const resolve = documentNodeResolver(
      document,
      this.resolverWithVirtualNodes(registry.resolve),
    );
    const paths = firstOccurrencePaths(document);
    const anchorOf = (graphId: string, nodeId: NodeId) => {
      const instancePath = paths.get(graphId);
      return instancePath === undefined
        ? undefined
        : { occurrence: { instancePath, node: nodeId } };
    };
    const wireInvocations: CommandInvocation[] = [];
    const wireProblems: Diagnostic[] = [];
    // The members a node has are the ones its elaboration gives on open: a
    // wire, named net or subgraph output forward from any other member goes.
    const what = {
      link: "the wire",
      net: "the named net",
      forward: "the subgraph output",
    } as const;
    for (const graph of Object.values(document.graphs))
      for (const node of Object.values(graph.nodes)) {
        if (yieldControl !== undefined && performance.now() >= deadline) {
          yield yieldControl();
          if (!current()) return resume();
          deadline = performance.now() + 8;
        }
        const wires = wiresFromNode(graph, node.id);
        const schema = wires.length === 0 ? undefined : resolve(graph.id, node);
        if (schema === undefined) continue;
        const elaborated = elaborateInterface(
          schema,
          node,
          buildGraphConnectivity(graph)(node.id),
        );
        const gone = wires.filter((wire) =>
          inGoneMember(elaborated, wire.address),
        );
        if (gone.length === 0) continue;
        for (const wire of gone) {
          if (wire.kind === "link")
            wireInvocations.push({
              command: "link.disconnect",
              params: { graphId: graph.id, linkId: wire.id },
            });
          else if (wire.kind === "net")
            wireInvocations.push({
              command: "net.remove",
              params: { graphId: graph.id, netId: wire.id },
            });
          else {
            const binds = boundaryItems(graph.boundary, "outputs").find(
              (item) => item.id === wire.id,
            )?.binds;
            wireInvocations.push({
              command: "boundary.unbind",
              params: {
                graphId: graph.id,
                side: "outputs",
                itemId: wire.id,
                node: node.id,
                ...(binds?.kind === "widgetTap"
                  ? { tap: wire.address }
                  : { port: wire.address }),
              },
            });
          }
        }
        const anchor = anchorOf(graph.id, node.id);
        wireProblems.push(
          diag(
            "warning",
            "import",
            "upgrade.removedDynamicParts",
            `${node.title ?? schema.displayName}: ${gone
              .map(
                (wire) =>
                  `${what[wire.kind]} from '${wire.address}' is removed, because its member is no longer part of the node.`,
              )
              .join(" ")}`,
            {
              refs: [{ graphId: graph.id, nodeId: node.id }],
              ...(anchor === undefined ? {} : { anchor }),
            },
          ),
        );
      }
    const invocations: CommandInvocation[] = [];
    const adjustments: Adjustment[] = [];
    const problems: Diagnostic[] = [];
    for (const graph of Object.values(document.graphs))
      for (const node of Object.values(graph.nodes)) {
        if (yieldControl !== undefined && performance.now() >= deadline) {
          yield yieldControl();
          if (!current()) return resume();
          deadline = performance.now() + 8;
        }
        const schema = resolve(graph.id, node);
        if (schema === undefined || node.dynamic === undefined) continue;
        const connectivity = buildGraphConnectivity(graph)(node.id);
        const diagnostics = [
          ...elaborateInterface(schema, node, connectivity, {
            promoteGhosts: false,
          }).diagnostics,
          ...elaborateInterface(schema, node, connectivity, {
            promoteGhosts: false,
            includeDormant: true,
          }).diagnostics,
        ];
        const changes = [
          ...new Map(
            diagnostics
              .filter((entry) =>
                [
                  "elab.combo.removedOption",
                  "elab.combo.unknownOption",
                  "elab.slot.removedVariant",
                  "elab.dynamic.unknownState",
                ].includes(entry.code),
              )
              .map((entry) => [
                JSON.stringify([entry.code, entry.data]),
                entry,
              ]),
          ).values(),
        ];
        const fixed: Diagnostic[] = [];
        const name = node.title ?? schema.displayName;
        const anchor = anchorOf(graph.id, node.id);
        for (const entry of changes) {
          const selected = entry.data?.["selected"];
          if (
            entry.code === "elab.dynamic.unknownState" ||
            entry.data === undefined ||
            (typeof selected !== "string" && selected !== null)
          ) {
            problems.push(
              diag(
                "warning",
                "import",
                "upgrade.removedDynamicParts",
                `${name}: ${entry.message}`,
                {
                  refs: [{ graphId: graph.id, nodeId: node.id }],
                  ...(anchor === undefined ? {} : { anchor }),
                },
              ),
            );
            continue;
          }
          fixed.push(entry);
          invocations.push({
            command: "dynamic.selectOption",
            params: {
              graphId: graph.id,
              nodeId: node.id,
              construct: entry.data["construct"],
              option: selected,
            } as Json,
          });
        }
        if (fixed.length > 0)
          adjustments.push({
            kind: "removedChoice",
            graphId: graph.id,
            nodeId: node.id,
            node: name,
            count: fixed.length,
            ...(fixed.length === 1 &&
            typeof fixed[0]!.data?.["construct"] === "string"
              ? { rowValueKey: fixed[0]!.data["construct"] }
              : {}),
            details: [
              ...new Set(
                fixed.map((entry) => {
                  const { row, removed, selected } = entry.data as {
                    row: string;
                    removed: string;
                    selected: string | null;
                  };
                  return selected === null
                    ? t("fixesNotice.change.removedChoiceNone", {
                        row,
                        removed,
                      })
                    : t("fixesNotice.change.removedChoice", {
                        row,
                        removed,
                        selected,
                      });
                }),
              ),
            ],
            ...(anchor === undefined ? {} : { anchor }),
          });
      }
    if (problems.length > 0) this.reportProblems(tab.id, problems);
    if (wireInvocations.length === 0 && invocations.length === 0) return;
    const batch = (list: readonly CommandInvocation[]) =>
      Promise.resolve(
        this.dispatchTo(tab, {
          command: "batch",
          params: { invocations: list } as unknown as Json,
        }),
      );
    const wiresRemoved =
      wireInvocations.length === 0
        ? Promise.resolve(true)
        : batch(wireInvocations).then((outcome) => {
            if (outcome.ok && this.tabs.get().includes(tab))
              this.reportProblems(tab.id, wireProblems);
            return outcome.ok;
          });
    return wiresRemoved.then((ok) => {
      if (!ok || invocations.length === 0 || tab.store !== store) return;
      return batch(invocations).then((outcome) => {
        if (outcome.ok && tab.store === store)
          this.reportAdjustments(tab, outcome, adjustments);
      });
    });
  }

  private readonly replacementWorker = new WorkflowViewWorker<
    WorkflowReplacementsInput,
    WorkflowReplacements
  >(
    () => {
      throw new Error("Workflow replacements run on the workflow thread");
    },
    workflowReplacements,
    () => {},
    {
      thread: {
        pool: this.workflowThreads,
        kind: "replacements",
        priority: WORKFLOW_PRIORITY_READERS,
        keepAllProvidedSchemas: true,
      },
    },
  );
  private nextReplacementScan = 0;
  private readonly deferredImportedRecoveries = new WeakMap<
    DocumentSession,
    {
      registry: SchemaRegistry | undefined;
      readonly nodes: Set<string>;
    }
  >();

  /** Node replacements found on open are applied in one batch and reported in the tab's notice. */
  private upgradeOnOpen(
    tab: Tab,
    yieldControl?: () => Promise<void>,
    onlyNodes?: ReadonlySet<string>,
  ): Promise<void> | undefined {
    if (
      this.settings.get<boolean>("execution.reviewUpgrades") ||
      isReadOnlyTab(tab)
    )
      return;
    if (this.workflowCatalogPending(tab)) {
      if (onlyNodes === undefined) this.schemaDiagnosticsPending.add(tab.id);
      const deferred = this.deferredImportedRecoveries.get(tab.store);
      if (deferred !== undefined) deferred.registry = undefined;
      return;
    }
    const registry = this.registryForTab(tab);
    if (registry === undefined) return;
    const store = tab.store;
    const document = store.doc;
    const needsBackendRules =
      registry.replacements === undefined ||
      documentNeedsReplacementRules(
        document,
        registry.replacements.sources,
        registry.schemas,
      );
    if (
      needsBackendRules &&
      registry.replacements !== undefined &&
      !this.loadedReplacementRules.has(registry)
    ) {
      return this.ensureRegistryReplacements(
        this.backendForTab(tab),
        registry,
      ).then(() => {
        const current = this.liveTabContinuing(store);
        return current !== undefined
          ? this.upgradeOnOpen(current, yieldControl, onlyNodes)
          : undefined;
      });
    }
    const repReg = this.replacementRegistryFor(registry, tab);
    const { extraRules } = repReg;
    if (!needsBackendRules && extraRules.length === 0) return;
    if (!needsBackendRules) {
      const extraSources = new Set(extraRules.map(({ rule }) => rule.from));
      if (
        !documentNeedsReplacementRules(document, extraSources, registry.schemas)
      )
        return;
    }
    const rulesVersion = this.extraRulesVersion;
    const translations = this.backendForTab(tab).comfyTranslations.get();
    let deferred = this.deferredImportedRecoveries.get(store);
    if (deferred === undefined) {
      deferred = {
        registry,
        nodes: new Set(
          Object.values(document.graphs).flatMap((graph) =>
            Object.values(graph.nodes)
              .filter(
                (node) =>
                  !node.virtual &&
                  !node.type.startsWith("#") &&
                  registry.resolve(node.type) === undefined &&
                  (node.ext?.["importer.comfyTranslation"] !== undefined ||
                    node.ext?.["importer.inputs"] !== undefined),
              )
              .map((node) => JSON.stringify([graph.id, node.id])),
          ),
        ),
      };
      this.deferredImportedRecoveries.set(store, deferred);
    }
    deferred.registry = registry;
    for (const key of deferred.nodes) {
      const [graphId, nodeId] = JSON.parse(key) as [string, string];
      const node = document.graphs[graphId]?.nodes[nodeId];
      if (
        node === undefined ||
        registry.resolve(node.type) !== undefined ||
        (node.ext?.["importer.comfyTranslation"] === undefined &&
          node.ext?.["importer.inputs"] === undefined)
      )
        deferred.nodes.delete(key);
    }
    const activeSchemas = this.schemasWithReplacements(registry);
    const resolve = this.resolverWithReplacements(registry);
    const reachableTypes = new Set<string>();
    const queue: string[] = [];
    const enqueueType = (type: string | undefined): void => {
      if (
        type !== undefined &&
        !type.startsWith("#") &&
        !reachableTypes.has(type)
      ) {
        reachableTypes.add(type);
        queue.push(type);
      }
    };
    for (const graph of Object.values(document.graphs)) {
      for (const node of Object.values(graph.nodes)) {
        if (node.type.startsWith("#")) continue;
        enqueueType(node.type);
        const meta = node.ext?.["importer.comfyTranslation"];
        const translated =
          meta !== null && typeof meta === "object" && !Array.isArray(meta)
            ? (meta as JsonObject)["sourceClass"]
            : undefined;
        const snap = node.ext?.["importer.inputs"];
        const snapped =
          snap !== null && typeof snap === "object" && !Array.isArray(snap)
            ? (snap as JsonObject)["type"]
            : undefined;
        const sourceClass = translated ?? snapped;
        if (typeof sourceClass === "string") enqueueType(sourceClass);
      }
    }
    let needsJoinCatalog = false;
    while (queue.length > 0) {
      const currentType = queue.shift()!;
      for (const rule of repReg.registry.rulesFor(currentType)) {
        enqueueType(repReg.ruleOwners.get(rule));
        for (const candidate of rule.cases) {
          enqueueType(candidate.to);
          for (const helper of Object.values(candidate.nodes ?? {}))
            enqueueType(helper.type);
          if (candidate.joins !== undefined && candidate.joins.length > 0)
            needsJoinCatalog = true;
        }
      }
    }
    if (needsJoinCatalog) {
      for (const type of activeSchemas.keys()) enqueueType(type);
    }
    const schemas = usedSchemasForDocument(
      document,
      (type) => this.virtualNodeSchema(type) ?? resolve(type),
      reachableTypes,
      this.editorRoleSchemasFor(resolve),
    );
    const input: WorkflowReplacementsInput = {
      document,
      schemas,
      ...(registry.replacements === undefined
        ? {}
        : { sources: registry.replacements.sources }),
      ...(onlyNodes === undefined
        ? {}
        : {
            onlyNodes: new Set(
              [...onlyNodes].filter((key) => deferred.nodes.has(key)),
            ),
          }),
      extraRules,
      actor: store.allocationActor,
      typeDisplayNames: registry.resolve.typeDisplayNames,
      typeAcceptance: registry.resolve.typeAcceptance?.(),
    };
    const key = `replacement-${++this.nextReplacementScan}`;
    const pending = this.replacementWorker.snapshot(key, input, "");
    if (!pending.pending && pending.result?.invocation === undefined) {
      if (pending.result !== undefined)
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, pending.result.diagnostics);
      this.replacementWorker.release(key);
      return;
    }
    return pending.completion.then(() => {
      let result: WorkflowReplacements | undefined;
      try {
        if (this.disposed) return;
        result = pending.pending
          ? this.replacementWorker.snapshot(key, input, "").result
          : pending.result;
      } finally {
        this.replacementWorker.release(key);
      }
      if (
        result === undefined ||
        this.settings.get<boolean>("execution.reviewUpgrades")
      )
        return;
      const { items, invocation } = result;
      const dispatch = async (): Promise<CommandOutcome | undefined> => {
        if (
          this.disposed ||
          !this.tabs.get().includes(tab) ||
          tab.store !== store
        )
          return;
        if (this.workflowCatalogPending(tab)) return;
        if (
          store.doc !== document ||
          this.registryForTab(tab) !== registry ||
          this.extraRulesVersion !== rulesVersion ||
          this.backendForTab(tab).comfyTranslations.get() !== translations
        )
          return {
            ok: false,
            diagnostics: [
              diag(
                "error",
                "command",
                "command.candidate.stale",
                "Command context changed",
              ),
            ],
          };
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, result.diagnostics);
        if (invocation === undefined) return;
        const prepared = await this.prepareEditInBackground(
          tab,
          invocation,
          "automatic",
        );
        if (
          this.settings.get<boolean>("execution.reviewUpgrades") ||
          this.workflowCatalogPending(tab)
        )
          return;
        if (
          this.extraRulesVersion !== rulesVersion ||
          this.backendForTab(tab).comfyTranslations.get() !== translations
        )
          return {
            ok: false,
            diagnostics: [
              diag(
                "error",
                "command",
                "command.candidate.stale",
                "Command context changed",
              ),
            ],
          };
        const outcome = prepared.ok ? prepared.commit() : prepared;
        return this.acceptPendingRedoBranch(tab, invocation, outcome);
      };
      const dispatched =
        yieldControl === undefined ? dispatch() : yieldControl().then(dispatch);
      return Promise.resolve(dispatched).then(async (outcome) => {
        if (yieldControl !== undefined) await yieldControl();
        if (
          !this.disposed &&
          ((outcome === undefined && invocation !== undefined) ||
            (outcome !== undefined &&
              !outcome.ok &&
              outcome.diagnostics.length > 0 &&
              outcome.diagnostics.every(
                (diagnostic) => diagnostic.code === "command.candidate.stale",
              )))
        ) {
          const current = this.liveTabContinuing(store);
          if (
            current !== undefined &&
            (current.store === store ||
              (store.doc === document &&
                canonicalJson(current.store.doc) === canonicalJson(document)))
          )
            return this.upgradeOnOpen(current, yieldControl, onlyNodes);
        }
        if (outcome !== undefined && !outcome.ok)
          this.reportProblems(tab.id, outcome.diagnostics);
        if (
          !outcome?.ok ||
          !this.tabs.get().includes(tab) ||
          tab.store !== store
        )
          return;
        // Retire successful recoveries before Undo can restore their old types.
        for (const item of items)
          deferred.nodes.delete(JSON.stringify([item.graphId, item.nodeId]));
        // A shared definition has one line; it goes to its first reachable
        // occurrence, not an arbitrary sibling's instance path.
        const paths = firstOccurrencePaths(tab.store.doc);
        this.reportAdjustments(
          tab,
          outcome,
          items.map((item): Adjustment => {
            const instancePath = paths.get(item.graphId);
            const node = tab.store.doc.graphs[item.graphId]?.nodes[item.nodeId];
            const graph = document.graphs[item.graphId]!;
            const source = graph.nodes[item.nodeId]!;
            const schema = registry.resolve(source.type);
            const elaborated =
              schema === undefined
                ? undefined
                : elaborateInterface(
                    schema,
                    source,
                    buildGraphConnectivity(graph)(source.id),
                  );
            const details = new Set(item.warnings);
            const sinkPorts = new Map<string, string>();
            const wire = (
              side: "input" | "output",
              port: string,
              tap = false,
            ) => {
              const row =
                elaborated === undefined
                  ? undefined
                  : (side === "input" || tap
                      ? elabInputsOf(elaborated)
                      : elabOutputsOf(elaborated)
                    ).find((row) => row.address.port === port);
              details.add(
                t(
                  side === "input"
                    ? "fixesNotice.change.wireIntoRemoved"
                    : "fixesNotice.change.wireFromRemoved",
                  {
                    row:
                      side === "input"
                        ? (row?.spec.displayName ?? port).replaceAll("_", " ")
                        : (row?.spec.displayName ?? port),
                  },
                ),
              );
            };
            for (const plan of item.plans) {
              for (const id of plan.dropLinks) {
                const link = graph.links[id];
                if (link === undefined) continue;
                if ("node" in link.from && link.from.node === item.nodeId)
                  wire(
                    "output",
                    "port" in link.from ? link.from.port : link.from.tap,
                    "tap" in link.from,
                  );
                if (
                  "node" in link.to &&
                  link.to.node === item.nodeId &&
                  "port" in link.to &&
                  !plan.describedDiscards?.includes(link.to.port)
                )
                  wire("input", link.to.port);
              }
              for (const id of plan.dropNets) {
                const net = graph.nets[id];
                if (net?.source.node === item.nodeId)
                  wire("output", net.source.port);
              }
              for (const edit of plan.netSinkEdits ?? []) {
                if (edit.from.node !== item.nodeId) continue;
                const port =
                  sinkPorts.get(JSON.stringify([edit.net, edit.from.port])) ??
                  edit.from.port;
                if (edit.to === undefined) {
                  if (!plan.describedDiscards?.includes(edit.from.port))
                    wire("input", port);
                } else
                  sinkPorts.set(JSON.stringify([edit.net, edit.to.port]), port);
              }
            }
            return {
              kind: "replaced",
              graphId: item.graphId,
              nodeId: item.nodeId,
              count: 1,
              node:
                node?.title ??
                registry.resolve(item.terminalType)?.displayName ??
                item.nodeId,
              details: [...details],
              ...(instancePath === undefined
                ? {}
                : {
                    anchor: {
                      occurrence: { instancePath, node: asNodeId(item.nodeId) },
                    },
                  }),
            };
          }),
        );
      });
    });
  }

  readonly pendingImports = createSignal<ReadonlySet<DocumentSession>>(
    new Set(),
  );
  private readonly incompleteImportSessions = new WeakSet<DocumentSession>();

  /** Tabs awaiting diagnostics from their target backend's first registry. */
  private readonly schemaDiagnosticsPending = new Set<string>();

  /**
   * Tabs awaiting a legacy-boolean normalization pass, followed by storing the
   * start key of each required choice with nothing stored. Unlike schema diagnostics
   * this RE-ARMS on retarget: which schemas interpret the document is the
   * tab's target backend, and a document opened while targeting one backend
   * (where its types may not even resolve) can be pointed at another whose
   * BOOLEAN-widget inputs its stored strings were written for. The pass is
   * idempotent (converted values are booleans, no longer strings) and only
   * ever rewrites the eight exact recognized tokens, so re-running on an
   * explicit retarget is safe; it never re-runs on mere schema refreshes,
   * so an undone migration stays undone within a session.
   */
  private readonly legacyBooleanPending = new Set<string>();
  private readonly pendingStartStateProcessing = new Map<
    string,
    Promise<void>
  >();

  /** Normalize pending tabs whose target backend has schemas (see above). */
  private async drainLegacyBooleans(): Promise<void> {
    const completions: Promise<unknown>[] = [];
    for (const tab of this.tabs.get()) {
      const pending = this.pendingStartStateProcessing.get(tab.id);
      if (pending !== undefined) {
        completions.push(pending);
        continue;
      }
      if (!this.legacyBooleanPending.has(tab.id)) continue;
      if (isReadOnlyTab(tab)) {
        this.legacyBooleanPending.delete(tab.id); // frozen snapshots never migrate
        continue;
      }
      if (!this.registryForTab(tab)) continue; // still waiting for schemas
      this.legacyBooleanPending.delete(tab.id);
      const store = tab.store;
      const completion = this.normalizeLegacyBooleans(tab)
        .then(async () => {
          // A required choice saved with nothing stored gets its start key.
          const invocation = { command: "dynamic.storeStartState", params: {} };
          while (!this.disposed) {
            const current = this.liveTabContinuing(store);
            if (current === undefined) break;
            const prepared = await this.prepareEditInBackground(
              current,
              invocation,
              "automatic",
            );
            const outcome = prepared.ok ? prepared.commit() : prepared;
            if (
              !outcome.ok &&
              outcome.diagnostics.length > 0 &&
              outcome.diagnostics.every(
                (diagnostic) => diagnostic.code === "command.candidate.stale",
              )
            )
              continue;
            if (!outcome.ok)
              this.reportProblems(
                current.id,
                outcome.diagnostics.map((diagnostic) =>
                  diagnostic.code === "command.threw"
                    ? {
                        ...diagnostic,
                        message:
                          "This workflow could not be updated. Please try again.",
                      }
                    : diagnostic,
                ),
              );
            this.acceptPendingRedoBranch(current, invocation, outcome);
            return;
          }
        })
        .catch(() => undefined)
        .finally(() => {
          // A tab whose schemas vanish keeps its document as saved.
          if (this.pendingStartStateProcessing.get(tab.id) === completion)
            this.pendingStartStateProcessing.delete(tab.id);
          if (!this.disposed) void this.drainLegacyBooleans();
        });
      this.pendingStartStateProcessing.set(tab.id, completion);
      completions.push(completion);
    }
    await Promise.all(completions);
  }

  private readonly pendingSchemaProcessing = new Map<string, Promise<void>>();

  /** Process open-time adjustments once, retaining imports awaiting a later catalog. */
  private drainSchemaDiagnostics(
    yieldControl?: () => Promise<void>,
  ): Promise<void> {
    const completions: Promise<void>[] = [];
    for (const tab of this.tabs.get()) {
      if (this.pendingSchemaProcessing.has(tab.id)) continue;
      const initial = this.schemaDiagnosticsPending.has(tab.id);
      const deferred = this.deferredImportedRecoveries.get(tab.store);
      const registry = this.registryForTab(tab);
      if (
        !initial &&
        (deferred === undefined ||
          deferred.nodes.size === 0 ||
          deferred.registry === registry)
      )
        continue;
      if (isReadOnlyTab(tab)) {
        this.schemaDiagnosticsPending.delete(tab.id);
        continue;
      }
      if (this.workflowCatalogPending(tab) || registry === undefined) continue;
      this.schemaDiagnosticsPending.delete(tab.id);
      this.reportEnvironmentDrift(tab);
      const store = tab.store;
      const onlyNodes = initial ? undefined : new Set(deferred!.nodes);
      const rulesLoad =
        registry.replacements !== undefined &&
        !this.loadedReplacementRules.has(registry) &&
        documentNeedsReplacementRules(
          store.doc,
          registry.replacements.sources,
          registry.schemas,
        )
          ? this.ensureRegistryReplacements(this.backendForTab(tab), registry)
          : undefined;
      const adjustment = initial
        ? this.adjustRemovedPartsOnOpen(tab, yieldControl)
        : undefined;
      const upgrade =
        rulesLoad === undefined &&
        adjustment === undefined &&
        yieldControl === undefined
          ? this.upgradeOnOpen(tab, undefined, onlyNodes)
          : Promise.all([rulesLoad, adjustment]).then(async () => {
              if (yieldControl !== undefined) await yieldControl();
              const current = this.liveTabContinuing(store);
              if (current !== undefined)
                return this.upgradeOnOpen(current, yieldControl, onlyNodes);
            });
      const finish = async (): Promise<void> => {
        const current = this.liveTabContinuing(store);
        if (
          this.disposed ||
          current === undefined ||
          this.workflowCatalogPending(current)
        )
          return;
        this.reportUnresolvedTypes(current);
        if (
          initial &&
          this.settings.get<string>("automaticFixes.numberOutsideLimits") ===
            "apply"
        ) {
          const currentStore = current.store;
          const document = currentStore.doc;
          const scanned = await this.scanTabProblemsInBackground(
            current,
            document,
          );
          if (
            !this.disposed &&
            this.tabs.get().includes(current) &&
            current.store === currentStore &&
            currentStore.doc === document
          )
            await this.applyProblemFixes(
              current,
              scanned.fixes.filter(
                (fix): fix is StoredNumberFix => fix.kind === "number",
              ),
              true,
            );
        }
      };
      if (upgrade === undefined) {
        completions.push(finish());
        continue;
      }
      const completion = upgrade.then(finish).finally(() => {
        if (this.pendingSchemaProcessing.get(tab.id) === completion)
          this.pendingSchemaProcessing.delete(tab.id);
        // A catalog may have arrived while the previous scan was in flight.
        if (!this.disposed) void this.drainSchemaDiagnostics();
      });
      this.pendingSchemaProcessing.set(tab.id, completion);
      completions.push(completion);
    }
    return Promise.all(completions)
      .then(() => undefined)
      .catch((error: unknown) => {
        if (!this.disposed) throw error;
      });
  }

  /**
   * A node type the target backend cannot resolve renders as a red error
   * shell - correct on canvas, but silently: nothing else says WHY a
   * workflow is dead or that queueing will refuse. Report every unresolved
   * type when schemas arrive or change, so "all my nodes
   * are red" always has a matching Problems entry naming the types and the
   * backend that lacks them. Subgraph-derived '#' types resolve locally and
   * are never reported.
   */
  private reportUnresolvedTypes(tab: Tab): void {
    const registry = this.registryForTab(tab);
    if (!registry) return;
    const missing = new Map<string, number>();
    const unreadable: Diagnostic[] = [];
    const unconverted: Diagnostic[] = [];
    const converted = new Set<string>();
    const unambiguous = new Set<string>();
    const activeSchemas = this.schemasWithReplacements(registry);
    const activeResolve = this.resolverWithReplacements(registry);
    const importSources = new Set([
      ...(registry.replacements?.sources ?? []),
      ...this.importTranslations(
        registry,
        this.backendForTab(tab).comfyTranslations.get(),
      ).flatMap((record) => [
        record.source ?? record.rule.from,
        ...(isImportRule(record.rule) && record.rule.kind === "repeat"
          ? [record.rule.open]
          : []),
      ]),
    ]);
    for (const problem of this.problems.get())
      if (problem.owner === tab.id)
        for (const ref of problem.refs ?? []) {
          if (
            ref.graphId !== undefined &&
            ref.nodeId !== undefined &&
            tab.store.doc.graphs[ref.graphId]?.nodes[ref.nodeId] === undefined
          )
            converted.add(JSON.stringify([ref.graphId, ref.nodeId]));
        }
    for (const graph of Object.values(tab.store.doc.graphs))
      for (const node of Object.values(graph.nodes)) {
        const metadata = node.ext?.["importer.inputs"];
        const imported =
          metadata !== null &&
          typeof metadata === "object" &&
          !Array.isArray(metadata)
            ? (metadata as JsonObject)
            : undefined;
        if (
          (typeof imported?.["type"] === "string" &&
            registry.resolve(node.type)?.type === node.type) ||
          (node.type.startsWith("#") &&
            tab.store.doc.graphs[node.type.slice(1)] !== undefined)
        )
          converted.add(JSON.stringify([graph.id, node.id]));
        const message = this.unreadableNodeMessage(registry, node.type);
        if (message !== undefined) {
          unreadable.push(
            diag("error", "schema", "schema.unreadableNode", message, {
              refs: [{ graphId: graph.id, nodeId: node.id }],
              data: { nodeType: node.type },
            }),
          );
          continue;
        }
        if (
          node.type.startsWith("#") ||
          (node.virtual === true &&
            this.virtualNodeSchema(node.type)?.virtual === true) ||
          // Translated nodes use the live missing-pack report, not a warning
          // captured before installation that would survive registry refresh.
          node.ext?.["importer.comfyTranslation"] !== undefined ||
          registry.resolve(node.type)
        )
          continue;
        if (imported !== undefined) {
          const rules = this.replacementRegistryFor(
            registry,
            tab,
          ).registry.rulesFor(node.type);
          const results = rules.map((rule) =>
            planReplacement(
              tab.store.doc,
              graph.id,
              node.id,
              rule,
              activeResolve,
              activeSchemas.values(),
            ),
          );
          const available = results.filter(
            (result) => result.plan !== undefined,
          ).length;
          if (available < 2)
            unambiguous.add(JSON.stringify([graph.id, node.id]));
          const decline = results
            .map((result) => result.decline)
            .find((result) => result !== undefined);
          const labels = imported["labels"];
          const label =
            decline === undefined ||
            labels === null ||
            typeof labels !== "object" ||
            Array.isArray(labels)
              ? undefined
              : (labels as JsonObject)[decline.input];
          const raw = node.ext?.["importer.rawWidgetValues"];
          const unmarked =
            node.ext?.["importer.unmarkedWidgets"] === true ||
            (rules.length > 0 && Array.isArray(raw) && raw.length > 0);
          unconverted.push(
            diag(
              "warning",
              "schema",
              "schema.unresolvedType",
              "The imported node was not converted.",
              {
                blocksExecution: true,
                refs: [{ graphId: graph.id, nodeId: node.id }],
                data: {
                  nodeType: node.type,
                  nodeName: node.title ?? imported["name"] ?? node.type,
                  conversionDecline: unmarked
                    ? { kind: "unmarkedWidgets" }
                    : available > 0
                      ? { kind: available > 1 ? "ambiguous" : "review" }
                      : decline === undefined
                        ? {
                            kind:
                              rules.length === 0 &&
                              !importSources.has(node.type)
                                ? this.backendForTab(
                                    tab,
                                  ).comfyTranslationsUnavailable.get()
                                  ? "registryUnavailable"
                                  : "noRule"
                                : "unavailable",
                          }
                        : {
                            ...decline,
                            input:
                              typeof label === "string" ? label : decline.input,
                          },
                },
              },
            ),
          );
          continue;
        }
        missing.set(node.type, (missing.get(node.type) ?? 0) + 1);
      }
    const backend = this.backendForTab(tab);
    batch(() => {
      this.problems.update((problems) => [
        ...problems.filter(
          (entry) =>
            entry.owner !== tab.id ||
            !(
              (entry.origin === "schema" &&
                ["schema.unresolvedType", "schema.unreadableNode"].includes(
                  entry.code,
                )) ||
              ([
                "import.schema.missing",
                "import.registry.unreachable",
                "import.translation.ambiguous",
              ].includes(entry.code) &&
                entry.refs?.some((ref) =>
                  converted.has(JSON.stringify([ref.graphId, ref.nodeId])),
                )) ||
              (entry.code === "import.translation.ambiguous" &&
                entry.refs?.some((ref) =>
                  unambiguous.has(JSON.stringify([ref.graphId, ref.nodeId])),
                ))
            ),
        ),
        ...[...unreadable, ...unconverted].map((entry) => ({
          ...entry,
          owner: tab.id,
        })),
      ]);
      this.reportProblems(
        tab.id,
        [...missing].map(([type, count]) =>
          diag(
            "warning",
            "schema",
            "schema.unresolvedType",
            `${type}${count > 1 ? ` (${count})` : ""} is not installed on ${backend.label}`,
            { data: { nodeType: type } },
          ),
        ),
      );
    });
  }

  private unreadableNodeMessage(
    registry: SchemaRegistry,
    type: string,
  ): string | undefined {
    const node = registry.unreadableNodes?.get(type);
    if (node === undefined) return undefined;
    const pack =
      node.pack === undefined
        ? undefined
        : registry.packs?.get(node.pack)?.displayName;
    return (
      t("problems.unreadableNode") +
      (pack && pack !== node.pack
        ? ` ${t("problems.unreadableNodePack", { pack })}`
        : "")
    );
  }

  /**
   * Wire v10 moved boolean-like two-option combos to real BOOLEAN
   * inputs; documents saved before the flip stored the option STRING. On the
   * open boundary (and again on explicit retarget - see legacyBooleanPending),
   * rewrite exactly the recognized
   * legacy tokens on BOOLEAN-widget inputs to real booleans (one undo step),
   * so the widget.BOOLEAN.badValue advisory self-heals on load. Anything not
   * an exact recognized token is left alone - the advisory keeps reporting
   * it, and the value still submits unchanged (value-never-hostage).
   */
  private async normalizeLegacyBooleans(tab: Tab): Promise<void> {
    const registry = this.registryForTab(tab);
    if (!registry) return;
    const invocations: CommandInvocation[] = [];
    for (const [graphId, graph] of Object.entries(tab.store.doc.graphs))
      for (const node of Object.values(graph.nodes)) {
        const schema = registry.resolve(node.type);
        if (!schema) continue;
        for (const item of inputsOf(schema)) {
          if (item.widget?.widgetType !== "BOOLEAN") continue;
          const value = node.values[item.id];
          if (typeof value !== "string") continue;
          const mapped = LEGACY_BOOLEAN_TOKENS.get(value.toLowerCase());
          if (mapped === undefined) continue;
          invocations.push({
            command: "node.setValue",
            params: {
              graphId,
              nodeId: node.id,
              inputId: item.id,
              value: mapped,
            },
          });
        }
      }
    if (invocations.length === 0) return;
    const store = tab.store;
    if (
      (
        await this.dispatchTo(tab, {
          command: "batch",
          params: { invocations } as unknown as Json,
        })
      ).ok &&
      this.tabs.get().includes(tab) &&
      tab.store === store
    ) {
      this.reportProblems(tab.id, [
        diag(
          "info",
          "command",
          "upgrade.legacyBoolean",
          `converted ${invocations.length} legacy boolean string value(s) to real booleans (one undo step)`,
        ),
      ]);
    }
  }

  graphViewport(tabId: string, graphId: string): Viewport | undefined {
    const viewport = this.tabViewStates.get().get(tabId)?.graphViewports[
      graphId
    ];
    return viewport === undefined
      ? undefined
      : { x: viewport.x, y: viewport.y, scale: viewport.scale };
  }

  private nextTabViewUpdate(): TabViewUpdate {
    const updatedAt = Math.max(Date.now(), this.tabViewUpdateTime);
    if (updatedAt === this.tabViewUpdateTime) this.tabViewUpdateSequence += 1;
    else {
      this.tabViewUpdateTime = updatedAt;
      this.tabViewUpdateSequence = 0;
    }
    return {
      updatedAt,
      sequence: this.tabViewUpdateSequence,
      actorId: this.workspaceActorId,
    };
  }

  setGraphViewport(tabId: string, graphId: string, viewport: Viewport): void {
    const tab = this.tabs
      .get()
      .find(
        (candidate) =>
          candidate.id === tabId && candidate.execution === undefined,
      );
    if (
      !tab ||
      tab.store.doc.graphs[graphId] === undefined ||
      !Number.isFinite(viewport.x) ||
      !Number.isFinite(viewport.y) ||
      !Number.isFinite(viewport.scale) ||
      viewport.scale < MIN_SCALE ||
      viewport.scale > MAX_SCALE
    )
      return;
    const current = this.tabViewStates.get().get(tabId);
    const previous = current?.graphViewports[graphId];
    if (
      previous?.x === viewport.x &&
      previous.y === viewport.y &&
      previous.scale === viewport.scale
    )
      return;
    this.tabViewStates.update((states) =>
      new Map(states).set(tabId, {
        graphViewports: {
          ...current?.graphViewports,
          [graphId]: { ...viewport, update: this.nextTabViewUpdate() },
        },
        ...(current?.appScroll === undefined
          ? {}
          : { appScroll: current.appScroll }),
      }),
    );
    this.schedulePersistTabViews();
  }

  appScrollTop(tabId: string): number {
    return this.tabViewStates.get().get(tabId)?.appScroll?.scrollTop ?? 0;
  }

  setAppScrollTop(tabId: string, appScrollTop: number): void {
    const tab = this.tabs
      .get()
      .find(
        (candidate) =>
          candidate.id === tabId && candidate.execution === undefined,
      );
    if (!tab || !Number.isFinite(appScrollTop) || appScrollTop < 0) return;
    const current = this.tabViewStates.get().get(tabId);
    if ((current?.appScroll?.scrollTop ?? 0) === appScrollTop) return;
    this.tabViewStates.update((states) =>
      new Map(states).set(tabId, {
        graphViewports: current?.graphViewports ?? {},
        appScroll: {
          scrollTop: appScrollTop,
          update: this.nextTabViewUpdate(),
        },
      }),
    );
    this.schedulePersistTabViews();
  }

  /** Active canvas lens of a tab ('standard' when never switched). */
  lensFor(tabId: string): CanvasLens {
    const lens = this.lenses.get().get(tabId) ?? "standard";
    return lens === "exposure" && !this.exposureEnabled ? "standard" : lens;
  }

  setLens(tabId: string, lens: CanvasLens): void {
    if (
      !this.lensRegistry.get(lens) ||
      (lens === "exposure" && !this.exposureEnabled)
    )
      return;
    this.lenses.update((m) => {
      const next = new Map(m);
      if (lens === "standard") next.delete(tabId);
      else next.set(tabId, lens);
      return next;
    });
  }

  /** Toggle a tab between the default view and the given lens. */
  toggleLens(tabId: string, lens: Exclude<CanvasLens, "standard">): void {
    if (lens === "exposure" && !this.exposureEnabled) return;
    this.lenses.update((m) => {
      const next = new Map(m);
      if (next.get(tabId) === lens) next.delete(tabId);
      else next.set(tabId, lens);
      return next;
    });
  }

  /** Retarget a live tab's compile/submit to another connected backend. */
  setTabTarget(tabId: string, id: ConnectionId): void {
    const tab = this.tabs.get().find((t) => t.id === tabId);
    const backend = this.backendFor(id);
    if (!tab || isReadOnlyTab(tab) || !backend) return;
    this.tabTargets.update((m) => new Map(m).set(tabId, id));
    // The new target's schemas now interpret the document: re-arm the
    // legacy-boolean pass (idempotent; see legacyBooleanPending). The tick
    // below drains it once the target's registry is available.
    this.legacyBooleanPending.add(tabId);
    this.backendsTick.update((v) => v + 1);
  }

  /**
   * Switch which center-region editor renders a tab. The tab object is
   * replaced (Tab fields stay
   * readonly) but keeps its id, session, and view state - the same
   * document under a different projection. Frozen tabs stay on the graph
   * editor: their read-only snapshot
   * semantics are canvas-rendered today.
   */
  setTabEditorKind(tabId: string, editorKind: string): void {
    editorKind = this.availableEditorKind(editorKind);
    const tab = this.tabs.get().find((t) => t.id === tabId);
    if (!tab || isReadOnlyTab(tab) || tab.editorKind === editorKind) return;
    if (
      editorKind !== GLSL_EDITOR_KIND &&
      this.glslEditorTarget.get()?.tabId === tabId
    )
      this.glslEditorTarget.set(undefined);
    this.tabs.update((list) =>
      list.map((t) => (t.id === tabId ? { ...t, editorKind } : t)),
    );
    this.schedulePersistTabs();
  }

  async renameTab(tabId: string, title: string): Promise<string | undefined> {
    const board = this.boards.entries
      .get()
      .find((entry) => `page:board:${entry.id}` === tabId);
    if (board) {
      title = title.trim();
      if (!title || title === board.name) return;
      try {
        await this.boards.rename(board.id, title);
      } catch (error) {
        return failureReason(error) === DUPLICATE_BOARD_NAME ||
          (error instanceof Error && error.message === DUPLICATE_BOARD_NAME)
          ? DUPLICATE_BOARD_NAME
          : failureMessage(error, "The board could not be renamed.");
      }
      return;
    }
    const tab = this.tabs.get().find((candidate) => candidate.id === tabId);
    title = title.trim();
    if (
      !tab ||
      isReadOnlyTab(tab) ||
      !title ||
      title === tab.title ||
      ![GRAPH_EDITOR_KIND, APP_EDITOR_KIND].includes(tab.editorKind)
    )
      return;
    const problem = await this.workflowNameProblem(tab, title);
    if (problem !== undefined) return problem;
    if (!this.tabs.get().includes(tab)) return;
    if (
      this.tabs
        .get()
        .some(
          (other) =>
            other.id !== tab.id &&
            !isReadOnlyTab(other) &&
            other.title === title,
        )
    )
      return DUPLICATE_WORKFLOW_NAME;
    const latest = this.lastEndedExecutionForTab(tab);
    if (latest !== undefined)
      this.clearedTabResults.update((results) =>
        new Map(results).set(tab.id, latest.key),
      );
    this.markTabDirty(tab);
    this.tabs.update((list) =>
      list.map((candidate) =>
        candidate === tab ? { ...tab, title } : candidate,
      ),
    );
    await this.workspaceOperationSubmission;
    if (
      this.tabs.get().find((candidate) => candidate.id === tab.id)?.title !==
      title
    )
      return DUPLICATE_WORKFLOW_NAME;
  }

  async duplicateTab(
    tabId: string,
    replaceFrozen = false,
  ): Promise<Tab | undefined> {
    const source = this.tabs.get().find((candidate) => candidate.id === tabId);
    if (
      !source ||
      ![GRAPH_EDITOR_KIND, APP_EDITOR_KIND].includes(source.editorKind)
    )
      return undefined;
    const suffix =
      source.execution === undefined
        ? ""
        : this.frozenTitleSuffix(source.execution);
    const title =
      suffix !== "" && source.title.endsWith(suffix)
        ? source.title.slice(0, -suffix.length)
        : source.title;
    const copyTitle = lowestFreeName(
      t("shell.workflow.copyTitle", { title }),
      this.tabs.get().map((tab) => tab.title),
    );
    let lineage: LineageId;
    do
      lineage = asLineageId(
        `${source.store.doc.lineage}-copy-${Date.now()}-${++newWorkflowOrdinal}`,
      );
    while (this.tabs.get().some((tab) => tab.id === lineage));
    const backend = this.backendForTab(source);
    const stillWanted = this.beginDocumentOpen();
    const prepared = await this.prepareDocumentOpen(
      { ...source.store.doc, lineage },
      copyTitle,
      backend,
    );
    if (!prepared.ok) return undefined;
    const copy = await this.publishOpenedDocument(
      prepared,
      backend,
      stillWanted,
      backend,
      true,
      replaceFrozen && isReadOnlyTab(source) ? source : undefined,
    );
    if (copy && !source.execution && source.editorKind === APP_EDITOR_KIND)
      this.setTabEditorKind(copy.id, APP_EDITOR_KIND);
    return copy && this.tabs.get().find((tab) => tab.id === copy.id);
  }

  /**
   * Save a live tab's document, with its unsaved changes, as a new library
   * workflow named `title`. The new workflow takes the tab's place; the
   * library workflow the tab showed keeps its last saved state. Returns the
   * problem to show in the name field, if any.
   */
  async saveWorkflowAs(
    tabId: string,
    title: string,
  ): Promise<string | undefined> {
    const requested = this.tabs.get().find((tab) => tab.id === tabId);
    title = title.trim();
    if (
      !requested ||
      !title ||
      isReadOnlyTab(requested) ||
      ![GRAPH_EDITOR_KIND, APP_EDITOR_KIND].includes(requested.editorKind)
    )
      return SAVE_AS_UNAVAILABLE;
    const unavailable = this.saveUnavailableReason(requested);
    if (unavailable !== undefined) return unavailable;
    const backend = this.backendForTab(requested);
    if (backend.protocol !== "dinkster") return SAVE_AS_UNAVAILABLE;
    // Unlike a rename, the name of the workflow being saved from is taken too.
    const records = await savedDocumentNames(
      backend.connection,
      WORKFLOW_MEDIA_TYPE,
    );
    if (
      records.some((record) => record.name === title) ||
      this.tabs.get().some((tab) => !isReadOnlyTab(tab) && tab.title === title)
    )
      return DUPLICATE_WORKFLOW_NAME;
    // The tab may have been promoted or renamed while names loaded; follow its document.
    const source = this.liveTabContinuing(requested.store);
    if (!source || this.backendForTab(source) !== backend)
      return SAVE_AS_UNAVAILABLE;
    let lineage: LineageId;
    do
      lineage = asLineageId(
        `${source.store.doc.lineage}-copy-${Date.now()}-${++newWorkflowOrdinal}`,
      );
    while (this.tabs.get().some((tab) => tab.id === lineage));
    const stillWanted = this.beginDocumentOpen();
    const prepared = await this.prepareDocumentOpen(
      { ...source.store.doc, lineage },
      title,
      backend,
    );
    if (!prepared.ok) return SAVE_AS_UNAVAILABLE;
    // A later open can supersede the promotion wait after the copy already took the tab's place.
    const copy =
      (await this.publishOpenedDocument(
        prepared,
        backend,
        stillWanted,
        backend,
        true,
        source,
      )) ?? this.tabs.get().find((tab) => tab.id === lineage);
    if (!copy) return SAVE_AS_UNAVAILABLE;
    if (source.editorKind === APP_EDITOR_KIND)
      this.setTabEditorKind(copy.id, APP_EDITOR_KIND);
    if (source.appArrange === true) this.setTabAppArrange(copy.id, true);
    await this.saveWorkflow(copy.id);
  }

  openEditorForBinding(tabId: string, context: EditorBindingContext): boolean {
    const binding = this.editorBindings.resolve(
      context,
      (candidate) =>
        this.extensionEditorIds.has(candidate.editor) &&
        this.editors.get(candidate.editor) !== undefined,
    );
    if (!binding) return false;
    this.setTabEditorKind(tabId, binding.editor);
    this.activeTabId.set(tabId);
    return this.tabs
      .get()
      .some((tab) => tab.id === tabId && tab.editorKind === binding.editor);
  }

  /**
   * Toggle the app editor between use mode (clean form) and arrange mode
   * (authoring tools visible). Frozen tabs refuse: their document is a
   * read-only snapshot, so there is nothing to arrange.
   */
  setTabAppArrange(tabId: string, appArrange: boolean): void {
    const tab = this.tabs.get().find((t) => t.id === tabId);
    if (!tab || isReadOnlyTab(tab) || (tab.appArrange === true) === appArrange)
      return;
    this.tabs.update((list) =>
      list.map((t) => (t.id === tabId ? { ...t, appArrange } : t)),
    );
  }

  glslTargetForInput(
    tab: Tab,
    graphId: string,
    nodeId: string,
    inputId: string,
    instancePath: readonly string[] = [],
  ): GlslEditorTarget | undefined {
    if (isReadOnlyTab(tab) || inputId !== "fragment_shader") return undefined;
    const graph = tab.store.doc.graphs[graphId];
    const node = graph?.nodes[nodeId];
    const resolver = this.registryForTab(tab)?.resolve;
    if (!node || resolver?.(node.type)?.editorRole !== "glsl") return undefined;
    const inputSchema = resolver?.(node.type);
    const input =
      inputSchema === undefined
        ? undefined
        : inputsOf(inputSchema).find((item) => item.id === inputId);
    const definitionDriven =
      graph &&
      (Object.values(graph.links).some(
        (link) =>
          "node" in link.to &&
          "port" in link.to &&
          link.to.node === nodeId &&
          link.to.port === inputId,
      ) ||
        Object.values(graph.nets).some((net) =>
          net.sinks.some(
            (sink) =>
              "port" in sink && sink.node === nodeId && sink.port === inputId,
          ),
        ));
    let occurrenceDriven = false;
    if (instancePath.length > 0 && graph && resolver) {
      const owner = {
        instancePath: instancePath.slice(0, -1).map(asNodeId),
        node: asNodeId(instancePath.at(-1)!),
      };
      const effective = effectiveOccurrenceTopology(
        tab.store.doc,
        resolver,
        owner,
      );
      if (
        effective.diagnostics.some(
          (diagnostic) => diagnostic.severity === "error",
        )
      )
        return undefined;
      occurrenceDriven = effectiveTopologyDrivesPort(
        effective,
        graph.id,
        instancePath.map(asNodeId),
        { node: asNodeId(nodeId), port: asPortId(inputId) },
      );
    }
    const stored = node.values[inputId];
    const fallback =
      input?.kind === "input" && input.widget
        ? effectiveWidgetDefault(input.widget)
        : undefined;
    const value =
      typeof stored === "string"
        ? stored
        : typeof fallback === "string"
          ? fallback
          : undefined;
    return !definitionDriven &&
      !occurrenceDriven &&
      value !== undefined &&
      input?.kind === "input" &&
      input.widget?.widgetType === "STRING" &&
      input.widget.options["multiline"] === true
      ? {
          tabId: tab.id,
          graphId,
          nodeId,
          inputId: "fragment_shader",
          instancePath: [...instancePath],
          openedStoredValue: stored,
          openedSchemaDefault: input.widget.default,
          openedValue: value,
        }
      : undefined;
  }

  validateGlslTarget(target: GlslEditorTarget): GlslEditorTarget | undefined {
    const tab = this.tabs
      .get()
      .find((candidate) => candidate.id === target.tabId);
    const current =
      tab &&
      this.glslTargetForInput(
        tab,
        target.graphId,
        target.nodeId,
        target.inputId,
        target.instancePath,
      );
    if (
      !current ||
      (current.openedStoredValue === undefined) !==
        (target.openedStoredValue === undefined) ||
      (current.openedSchemaDefault === undefined) !==
        (target.openedSchemaDefault === undefined) ||
      current.openedValue !== target.openedValue
    )
      return undefined;
    if (
      current.openedStoredValue !== undefined &&
      target.openedStoredValue !== undefined &&
      canonicalJson(current.openedStoredValue) !==
        canonicalJson(target.openedStoredValue)
    )
      return undefined;
    if (
      current.openedSchemaDefault !== undefined &&
      target.openedSchemaDefault !== undefined &&
      canonicalJson(current.openedSchemaDefault) !==
        canonicalJson(target.openedSchemaDefault)
    )
      return undefined;
    return current;
  }

  openGlslEditor(target: GlslEditorTarget): boolean {
    const current = this.validateGlslTarget(target);
    const tab = current
      ? this.tabs.get().find((candidate) => candidate.id === current.tabId)
      : undefined;
    if (!tab || !current) return false;
    const previous = this.glslEditorTarget.get();
    if (previous && previous.tabId !== current.tabId) {
      this.tabs.update((list) =>
        list.map((candidate) =>
          candidate.id === previous.tabId &&
          candidate.editorKind === GLSL_EDITOR_KIND
            ? { ...candidate, editorKind: GRAPH_EDITOR_KIND }
            : candidate,
        ),
      );
    }
    this.glslEditorTarget.set(current);
    this.setTabEditorKind(tab.id, GLSL_EDITOR_KIND);
    this.activeTabId.set(tab.id);
    return true;
  }

  closeGlslEditor(target: GlslEditorTarget): void {
    if (this.glslEditorTarget.get() !== target) return;
    this.glslEditorTarget.set(undefined);
    this.setTabEditorKind(target.tabId, GRAPH_EDITOR_KIND);
  }

  get appViewEnabled(): boolean {
    return this.settings.get<boolean>("features.appView.enabled");
  }

  get exposureEnabled(): boolean {
    return (
      this.appViewEnabled ||
      this.settings.get<boolean>("features.board.enabled")
    );
  }

  private availableEditorKind(editorKind: string): string {
    return editorKind === APP_EDITOR_KIND && !this.appViewEnabled
      ? GRAPH_EDITOR_KIND
      : editorKind;
  }

  boundaryFrameCommands(
    tab: Tab,
    graphId: string,
  ): readonly CommandInvocation[] {
    const resolve =
      this.registryForTab(tab)?.resolve ??
      this.keptRegistryForTab(tab)?.resolve ??
      (() => undefined);
    return this.geometryResolvers(resolve).boundaryFrameCommands(
      tab.store.doc,
      graphId,
    );
  }

  private geometryResolvers(
    resolve: SchemaResolver,
  ): ReturnType<typeof commandGeometry> {
    const input = (
      document: WorkflowDocument,
      graphId: string,
    ): Parameters<typeof buildScene>[0] => {
      const tab = this.tabs
        .get()
        .find(
          (candidate) =>
            !isReadOnlyTab(candidate) &&
            candidate.store.doc.lineage === document.lineage,
        );
      const measurements = canvasMeasures(
        () => this.widgetRegistryForTab(tab),
        () =>
          tab !== undefined && this.backendForTab(tab).protocol !== "dinkster",
      );
      const path =
        tab?.graphStack.get().at(-1) === graphId ? tab.instancePath.get() : [];
      const resolver = documentResolver(
        document,
        this.resolverWithVirtualNodes(resolve),
      );
      return {
        document,
        graphId,
        resolve: resolver,
        tokens: defaultTokens,
        ...measurements,
        seedControllerEnabled: this.settings.get<boolean>(
          "features.seedController.enabled",
        ),
        renderVirtualNode: (node) =>
          this.virtualNodeKinds.get(node.type)?.render(node),
        occurrenceView: occurrenceDynamicView(
          document,
          resolver,
          path,
          path.length === 0 ? graphId : document.root,
        ),
        ...(path.length > 0
          ? {
              occurrence: {
                owner: {
                  instancePath: path.slice(0, -1).map(asNodeId),
                  node: asNodeId(path[path.length - 1]!),
                },
                plannerAvailable: false,
              },
            }
          : {}),
      };
    };
    return commandGeometry(input);
  }

  /** Editors read a card's private snapshot; their host commits overrides to the Board. */
  createBoardCardEditorTab(
    entry: BoardEntry,
    cardId: string,
    document: WorkflowDocument,
  ): Tab {
    const card = entry.session.doc.items[cardId];
    if (
      !this.boards.entries.get().includes(entry) ||
      !card ||
      (card.kind !== "workflow" && card.kind !== "blueprint")
    )
      throw new Error("Card is no longer on this Board");
    const snapshot = {
      ...document,
      lineage: asLineageId(`board-card:${entry.id}:${cardId}`),
    };
    return this.makeTab(
      snapshot,
      card.name,
      undefined,
      GRAPH_EDITOR_KIND,
      undefined,
      undefined,
      undefined,
      { entry, cardId },
    );
  }

  private makeTab(
    document: WorkflowDocument,
    title: string,
    execution?: ExecutionRef,
    editorKind: string = GRAPH_EDITOR_KIND,
    store?: DocumentSession,
    initialRegistry?: SchemaRegistry,
    readOnlyDocument?: Tab["readOnlyDocument"],
    boardCard?: Tab["boardCard"],
  ): Tab {
    const registry = (): SchemaRegistry | undefined => {
      if (boardCard)
        return this.backends
          .get()
          .find((backend) => backend.baseUrl === boardCard.entry.baseUrl)
          ?.registry.get();
      // Frozen tabs resolve with their execution's compile-time registry; a
      // lineage lookup would hand them the LIVE tab's current schemas.
      if (execution) return this.registryForExecution(execution);
      if (readOnlyDocument !== undefined) return readOnlyDocument.registry;
      const tab = this.tabs
        .get()
        .find(
          (candidate) =>
            !isReadOnlyTab(candidate) &&
            candidate.store.doc.lineage === document.lineage,
        );
      return tab
        ? (this.registryForTab(tab) ?? this.keptRegistryForTab(tab))
        : initialRegistry;
    };
    const resolve = this.resolverWithVirtualNodes(
      Object.defineProperty(
        Object.assign((type: string) => registry()?.resolve(type), {
          typeAcceptance: () => registry()?.resolve.typeAcceptance?.(),
          forEditorRole: (role: string) =>
            registry()?.resolve.forEditorRole?.(role),
        }),
        "typeDisplayNames",
        { get: () => registry()?.typeDisplayNames },
      ),
    );
    return {
      id: boardCard
        ? `board-card:${uuidv4()}`
        : execution
          ? `frozen:${executionKey(execution)}`
          : readOnlyDocument
            ? `blueprint:${uuidv4()}`
            : document.lineage,
      title,
      editorKind: this.availableEditorKind(editorKind),
      // A caller-provided store (shared session) replaces the local default.
      store:
        store ??
        createLocalSession(document, coreCommandRegistry([], resolve), {
          schemaResolverFor: (currentDoc) =>
            documentResolver(currentDoc, resolve),
          ...this.geometryResolvers(resolve),
        }),
      graphStack: createSignal<readonly string[]>([document.root]),
      instancePath: createSignal<readonly string[]>([]),
      ...(execution ? { execution } : {}),
      ...(readOnlyDocument ? { readOnlyDocument } : {}),
      ...(boardCard ? { boardCard } : {}),
    };
  }

  /** Whether closing this live tab would discard library-unpersisted work. */
  isTabDirty(tabId: string): boolean {
    return this.dirtyTabs.get().has(tabId);
  }

  private isEmptyUnsavedTab(tab: Tab): boolean {
    return (
      this.savedWorkflows.get(tab.id)?.recordId === undefined &&
      !this.libraryLinks.has(tab.id) &&
      Object.values(tab.store.doc.graphs).every(
        (graph) => Object.keys(graph.nodes).length === 0,
      )
    );
  }

  private markTabDirty(tab: Tab): void {
    const tabId = tab.id;
    const dirty = !this.isEmptyUnsavedTab(tab);
    if (this.dirtyTabs.get().has(tabId) === dirty) return;
    this.dirtyTabs.update((ids) => {
      const next = new Set(ids);
      if (dirty) next.add(tabId);
      else next.delete(tabId);
      return next;
    });
  }

  private reportRecoveredWorkflow(
    tab: Tab,
    notice: NonNullable<PersistedTabs["tabs"][number]["recoveredFrom"]>,
  ): void {
    this.recoveredWorkflowNotices.set(tab.id, notice);
    this.reportProblems(Symbol("workspace-recovered-workflow"), [
      diag(
        "warning",
        "command",
        "workspace.recovery.differingWindow",
        t(
          notice.time === undefined
            ? "workspaceRecovery.differingWindow"
            : "workspaceRecovery.differingWindowAt",
          {
            title: notice.title,
            recoveredTitle: tab.title,
            ...(notice.time === undefined
              ? {}
              : {
                  time: formatDate(notice.time, {
                    hour: "numeric",
                    minute: "2-digit",
                  }),
                }),
          },
        ),
        { data: { recoveredTabId: tab.id } },
      ),
    ]);
  }

  private markTabClean(tabId: string): void {
    this.dismissImportProblems(tabId);
    this.recoveredWorkflowNotices.delete(tabId);
    this.keepProblems(
      (problem) =>
        problem.code !== "workspace.recovery.differingWindow" ||
        problem.data?.["recoveredTabId"] !== tabId,
    );
    if (!this.dirtyTabs.get().has(tabId)) return;
    this.dirtyTabs.update((ids) => {
      const next = new Set(ids);
      next.delete(tabId);
      return next;
    });
    this.schedulePersistTabs();
  }

  showProblem(diagnostic: Diagnostic): void {
    setPanelOpen(this.panels, this.dock, "problems", "right", true);
    this.problemReveal.set({ ...diagnostic });
  }

  /**
   * Append diagnostics to the Problems log under a tab id or app-scoped
   * symbol owner. See visibleProblems.
   */
  reportProblems(owner: ProblemOwner, diags: readonly Diagnostic[]): void {
    if (diags.length === 0) return;
    this.problems.update((problems) => {
      // These failures belong to the live occurrence check, not the Run log.
      const additions = dedupedReportDiagnostics(
        owner,
        diags.filter((diagnostic) => !isRepeatOutputTypeProblem(diagnostic)),
      ).filter(
        (entry) =>
          !problems.some((candidate) => sameProblemIdentity(candidate, entry)),
      );
      return additions.length === 0 ? problems : [...problems, ...additions];
    });
  }

  clearProblems(owner: ProblemOwner): void {
    this.problems.update((problems) =>
      problems.filter((problem) => problem.owner !== owner),
    );
  }

  dismissImportProblems(tabId: string = this.activeTabId.get()): void {
    this.keepProblems(
      (problem) => problem.owner !== tabId || problem.origin !== "import",
    );
  }

  /**
   * Drop the problems `keep` refuses. The list stays the same object when none is dropped: every save marks its tab
   * clean, and a new list each time made everything that reads problems work them out again over every node.
   */
  private keepProblems(
    keep: (problem: ReturnType<typeof this.problems.get>[number]) => boolean,
  ): void {
    this.problems.update((problems) =>
      problems.every(keep) ? problems : problems.filter(keep),
    );
  }

  reportNodeDecorationResult(id: string, error?: unknown): void {
    const owner = this.nodeDecorationProblemOwners.get(id);
    if (error === undefined) {
      if (owner !== undefined) {
        this.clearProblems(owner);
        this.nodeDecorationProblemOwners.delete(id);
      }
      return;
    }
    const message = `Node decoration '${id}' failed: ${error instanceof Error ? error.message : String(error)}`;
    if (
      owner !== undefined &&
      this.problems
        .get()
        .some(
          (problem) =>
            problem.owner === owner &&
            problem.code === "extension.node-decoration-failed" &&
            problem.message === message,
        )
    )
      return;
    const resolvedOwner = owner ?? Symbol(`node-decoration:${id}`);
    this.nodeDecorationProblemOwners.set(id, resolvedOwner);
    this.replaceProblems(resolvedOwner, [
      diag("warning", "extension", "extension.node-decoration-failed", message),
    ]);
  }

  /**
   * Replace ALL of one owner's Problems entries with its current snapshot;
   * every other owner's entries are untouched. Unreadable declarations remain
   * document problems even when a partial run omits those nodes.
   */
  replaceProblems(owner: ProblemOwner, diags: readonly Diagnostic[]): void {
    const tab = this.tabs.get().find((tab) => tab.id === owner);
    const unreadable =
      tab === undefined ? undefined : this.registryForTab(tab)?.unreadableNodes;
    for (const diagnostic of diags) {
      if (diagnostic.origin === "compile")
        this.log(
          diagnostic.severity === "error"
            ? "error"
            : diagnostic.severity === "warning"
              ? "warn"
              : "info",
          "Compiler",
          diagnostic.message,
        );
      else if (isObsoleteLayoutDiagnostic(diagnostic))
        this.log("warn", "Workflow", diagnostic.message);
    }
    this.problems.update((p) => [
      ...p.filter((d) => d.owner !== owner),
      ...diags
        .filter(
          (d) =>
            !isRepeatOutputTypeProblem(d) &&
            (d.code !== "compile.schema.unknown" ||
              !unreadable?.has(String(d.data?.["nodeType"]))),
        )
        .map((d): OwnedDiagnostic => ({ ...d, owner })),
    ]);
    if (
      tab !== undefined &&
      (unreadable?.size ||
        diags.some(
          (diagnostic) => diagnostic.code === "compile.schema.unknown",
        ))
    )
      this.reportUnresolvedTypes(tab);
  }

  /** Drop an owner's Problems entries (tab close/replace). */
  private dropProblems(owner: ProblemOwner): void {
    if (!this.problems.get().some((d) => d.owner === owner)) return;
    this.problems.update((p) => p.filter((d) => d.owner !== owner));
  }

  refuseFrozenEdit(tab: Tab): Extract<CommandOutcome, { ok: false }> {
    this.frozenEditRefusal.set({ tabId: tab.id });
    return { ok: false, diagnostics: [] };
  }

  /** Frozen layout changes stay in the tab's local session, never its run artifact or persistence. */
  private frozenPresentationCommand(invocation: CommandInvocation): boolean {
    if (invocation.command === "batch") {
      const params = invocation.params;
      if (!params || typeof params !== "object" || Array.isArray(params))
        return false;
      const invocations = (params as JsonObject).invocations;
      if (!Array.isArray(invocations)) return false;
      return invocations.every(
        (item: Json) =>
          item !== null &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          typeof (item as JsonObject).command === "string" &&
          this.frozenPresentationCommand(item as unknown as CommandInvocation),
      );
    }
    return [
      "node.move",
      "selection.move",
      "reroute.move",
      "view.setNodeCollapsed",
      "view.setNodeSize",
      "view.setSectionCollapsed",
      "view.setLineFolded",
      "view.setEditorUnfolded",
      "view.moveBoundaryNode",
      "view.moveGroup",
      "view.setGroupBounds",
      "view.setNetCollapsed",
      "view.setNetDisplay",
      "view.setAllNetsDisplay",
      "view.setNodeVideo",
      "view.setNodeColor",
      "view.setGroupColor",
      "view.setWidgetRepresentation",
      "view.setBookmark",
      "view.clearBookmark",
    ].includes(invocation.command);
  }

  private withListCountAnswers(
    tab: Tab,
    invocation: CommandInvocation,
  ): CommandInvocation {
    const registry = this.registryForTab(tab);
    if (registry === undefined || tab.execution) return invocation;
    return answerListCountValueEdits(
      tab.store.doc,
      documentResolver(tab.store.doc, registry.resolve),
      () => this.listCountSolveOptions(tab),
      invocation,
    );
  }

  private listCountSolveOptions(tab: Tab): OccurrenceSolveOptions {
    const execution = this.executionForTab(tab);
    const hasListCounts =
      execution?.artifact !== undefined &&
      (execution.artifact.listCountChoices !== undefined ||
        Object.values(execution.nodes).some((node) =>
          Object.values(node.outputs ?? {}).some(
            (output) =>
              output.typeId.startsWith("list<") && output.length !== undefined,
          ),
        ));
    const live = hasListCounts ? this.previewComparisonCompile(tab) : undefined;
    const counts = lastRunListCounts(
      live?.ok ? live.artifact : undefined,
      execution,
    );
    const fallbackCounts = lastRunListCountChoices(
      live?.ok ? live.artifact : undefined,
      execution,
    );
    return {
      fileFacts: this.backendForTab(tab).fileFacts.read,
      ...(fallbackCounts === undefined ? {} : { fallbackCounts }),
      ...(counts === undefined
        ? {}
        : {
            estimateOf: (instancePath, node, port) =>
              counts[occurrenceKey({ instancePath, node })]?.[port],
          }),
    };
  }

  /** The menu and problem box recheck held count facts at the time of the edit. */
  clearUnusedSlots(
    tab: Tab,
    graphId: string,
    nodeIds: readonly string[],
    instancePath: readonly string[] | undefined,
  ): void {
    if (tab.execution) {
      this.refuseFrozenEdit(tab);
      return;
    }
    const registry = this.registryForTab(tab);
    if (registry === undefined) return;
    const planned = planClearUnusedSlots(
      tab.store.doc,
      documentResolver(tab.store.doc, registry.resolve),
      graphId,
      nodeIds,
      instancePath,
      this.listCountSolveOptions(tab),
    );
    if (!planned.ok) this.reportProblems(tab.id, planned.diagnostics);
    else if (planned.invocation !== undefined)
      void this.dispatchTo(tab, planned.invocation);
  }

  private readonly problemWireChecks = new WeakSet<DocumentSession>();

  private refreshProblemWires(tab: Tab): void {
    const result = this.compileTabCached(tab);
    if (result === undefined) return;
    const wireProblem = (diagnostic: Diagnostic): boolean =>
      [
        "compile.port.unknownInput",
        "compile.port.unknownOutput",
        "compile.tap.secret",
      ].includes(diagnostic.code);
    const diagnostics = result.ok
      ? result.artifact.diagnostics
      : result.diagnostics;
    this.problems.update((problems) => [
      ...problems.filter(
        (problem) => problem.owner !== tab.id || !wireProblem(problem),
      ),
      ...diagnostics
        .filter(wireProblem)
        .map((diagnostic) => ({ ...diagnostic, owner: tab.id })),
    ]);
  }

  removeProblemWires(tab: Tab, diagnostic: Diagnostic): void {
    if (isReadOnlyTab(tab)) {
      this.refuseFrozenEdit(tab);
      return;
    }
    const resolve = this.registryForTab(tab)?.resolve;
    const removal =
      resolve === undefined
        ? undefined
        : problemWireRemoval(tab.store.doc, resolve, diagnostic);
    if (removal === undefined) return;
    this.problemWireChecks.add(tab.store);
    void this.dispatchTo(tab, removal.invocation);
  }

  repairListInput(
    tab: Tab,
    diagnostic: Diagnostic,
    action: ListInputRepair,
  ): void {
    if (isReadOnlyTab(tab)) {
      this.refuseFrozenEdit(tab);
      return;
    }
    const resolve = this.registryForTab(tab)?.resolve;
    let document = tab.store.doc;
    if (
      resolve === undefined ||
      !listInputActions(document, resolve, diagnostic).includes(action)
    )
      return;
    let target = listInputTarget(document, diagnostic, resolve)!;
    const lead: CommandInvocation[] = [];
    if (target.instancePath.length > 0) {
      const invocation: CommandInvocation = {
        command: "occurrence.localize",
        params: {
          graphId: target.graph.id,
          instancePath: target.instancePath,
          materializeBodyLinks: true,
        },
      };
      const prepared = tab.store.prepareDispatch?.(invocation);
      if (prepared === undefined) return;
      if (!prepared.ok) {
        this.reportProblems(tab.id, prepared.diagnostics);
        return;
      }
      document = prepared.document;
      target = listInputTarget(document, diagnostic, resolve)!;
      lead.push(invocation);
    }
    const dispatch = (invocation: CommandInvocation): void => {
      const repairs =
        invocation.command === "batch"
          ? ((invocation.params as JsonObject)
              .invocations as unknown as CommandInvocation[])
          : [invocation];
      const path = tab.instancePath.get();
      const outcome = this.dispatchTo(
        tab,
        lead.length === 0
          ? invocation
          : {
              command: "batch",
              params: {
                invocations: [...lead, ...repairs] as unknown as Json[],
              },
            },
      );
      const followOccurrence = (result: CommandOutcome): void => {
        if (lead.length === 0 || !result.ok || tab.store.doc !== result.doc)
          return;
        const stack: string[] = [result.doc.root];
        for (const hop of path) {
          const node = result.doc.graphs[stack.at(-1)!]?.nodes[hop];
          const next =
            node === undefined ? undefined : subgraphDefIdOf(node.type);
          if (next === undefined) return;
          stack.push(next);
        }
        restoreNavigation(tab, stack, path);
      };
      if (outcome instanceof Promise) void outcome.then(followOccurrence);
      else followOccurrence(outcome);
    };
    const graphId = target.graph.id;
    const measures = canvasMeasures(
      () => this.widgetRegistryForTab(tab),
      () => this.backendForTab(tab).protocol !== "dinkster",
    );
    const sceneOf = (document: WorkflowDocument) =>
      buildScene({
        document,
        graphId,
        resolve: documentResolver(document, resolve),
        tokens: defaultTokens,
        ...measures,
        seedControllerEnabled: this.settings.get<boolean>(
          "features.seedController.enabled",
        ),
      });
    const scene = sceneOf(document);
    const node = scene.nodes.find((node) => node.id === target.node.id);
    if (node === undefined) return;
    if (action !== "repeat-items") {
      const id = predictAllocatedId(
        target.graph,
        tab.store.allocationActor,
        "n",
      );
      const invocation = listInputInsertion(
        document,
        resolve,
        diagnostic,
        action,
        id,
        { x: node.x - node.layout.width - defaultTokens.padX * 2, y: node.y },
      );
      if (invocation !== undefined) dispatch(invocation);
      return;
    }
    const invocation = extractInvocation(
      document,
      graphId,
      target.instancePath,
      {
        nodeIds: [node.id],
        geometry: [
          {
            kind: "node",
            id: node.id,
            x: node.x,
            y: node.y,
            width: node.layout.width,
            height: node.layout.height,
          },
        ],
      },
      undefined,
      resolve,
    );
    if (invocation === undefined) return;
    const planned = repeatExtractInvocation(
      document,
      graphId,
      invocation,
      [{ node: target.node.id, port: asPortId(target.port) }],
      resolve,
      sceneOf,
      tab.store.allocationActor,
      this.settings.get<boolean>("canvas.moveNodesAsideForSubgraphs"),
    );
    if (planned.invocation === undefined)
      this.reportProblems(tab.id, planned.diagnostics);
    else dispatch(planned.invocation);
  }

  /** Dispatch to the tab's session; ordinary command failures append to Problems. */
  dispatchTo(
    tab: Tab,
    invocation: CommandInvocation,
    reportFailure = (diagnostics: readonly Diagnostic[]) =>
      this.reportProblems(tab.id, diagnostics),
    origin: "edit" | "automatic" = "edit",
    yieldControl?: () => Promise<void>,
  ): CommandOutcome | Promise<CommandOutcome> {
    if (isReadOnlyTab(tab) && !this.frozenPresentationCommand(invocation))
      return this.refuseFrozenEdit(tab);
    if (origin === "edit")
      invocation = this.withListCountAnswers(tab, invocation);
    const editsFrame = (edit: CommandInvocation): boolean =>
      edit.command.startsWith("boundary.") ||
      edit.command === "view.setSubgraphFrame" ||
      edit.command === "subgraph.extract" ||
      (edit.command === "batch" &&
        Array.isArray((edit.params as JsonObject)?.invocations) &&
        (
          (edit.params as JsonObject)
            .invocations as unknown as CommandInvocation[]
        ).some(editsFrame));
    const before = tab.store.doc;
    if (editsFrame(invocation)) {
      const prepared = tab.store.prepareDispatch?.(invocation);
      if (prepared?.ok) {
        const resolve = this.resolverWithVirtualNodes(
          (this.registryForTab(tab) ?? this.keptRegistryForTab(tab))?.resolve ??
            (() => undefined),
        );
        const measures = canvasMeasures(
          () => this.widgetRegistryForTab(tab),
          () => this.backendForTab(tab).protocol !== "dinkster",
        );
        const growth = frameEditGeometry(
          before,
          prepared.document,
          invocation,
          (document, graphId) => ({
            document,
            graphId,
            resolve: documentResolver(document, resolve),
            tokens: defaultTokens,
            ...measures,
            seedControllerEnabled: this.settings.get<boolean>(
              "features.seedController.enabled",
            ),
          }),
          this.settings.get<boolean>("canvas.moveNodesAsideForSubgraphs"),
        );
        if (growth.length > 0) {
          const leading =
            invocation.command === "batch"
              ? ((invocation.params as JsonObject)[
                  "invocations"
                ] as readonly Json[])
              : [invocation as unknown as Json];
          invocation = {
            ...invocation,
            command:
              invocation.command === "view.setSubgraphFrame"
                ? "view.navigate"
                : "batch",
            params: {
              invocations: [...leading, ...growth] as unknown as Json[],
            },
          };
        }
      }
    }
    const store = tab.store;
    const prepared =
      yieldControl === undefined
        ? undefined
        : store.prepareDispatch?.(invocation);
    const backend =
      prepared === undefined ? undefined : this.backendForTab(tab);
    const registry = backend?.registry.get();
    const dispatch = (): CommandOutcome => {
      const outcome: CommandOutcome =
        prepared !== undefined &&
        (this.disposed ||
          !this.tabs.get().includes(tab) ||
          tab.store !== store ||
          this.backendForTab(tab) !== backend ||
          backend?.registry.get() !== registry ||
          (isReadOnlyTab(tab) && !this.frozenPresentationCommand(invocation)))
          ? {
              ok: false,
              diagnostics: [
                diag(
                  "error",
                  "command",
                  "command.candidate.stale",
                  "Command context changed",
                ),
              ],
            }
          : prepared === undefined
            ? store.dispatch(invocation)
            : prepared.ok
              ? prepared.commit()
              : prepared;
      if (!outcome.ok) reportFailure(outcome.diagnostics);
      return this.acceptPendingRedoBranch(tab, invocation, outcome);
    };
    return prepared?.ok ? yieldControl!().then(dispatch) : dispatch();
  }

  /**
   * Writes that go with a person's own edit, in its undo step: an open Crop
   * or Trim picture stores the size it last knew only this way, never when
   * the picture merely opens or its source changes. Each sees the document
   * the edit alone would make.
   */
  readonly editCompanions = new Set<SubmittedEditView["companions"][number]>();

  private readonly workflowCommandWorker = new WorkflowCommandWorker();
  private pendingEditRecovery: readonly PendingEditRecovery[] = [];

  private persistPendingEdits(): void {
    if (this.disposed) return;
    const pending = [...this.pendingEditRecovery];
    for (const tab of this.tabs.get())
      for (const invocation of this.journaledInputsFor(tab)) {
        const { stack, path } = this.pendingEditAuthority.get(invocation)!.view;
        pending.push({ tabId: tab.id, invocation, stack, path });
      }
    try {
      // Each window replays only its own unfinished input, never another window's edits.
      globalThis.sessionStorage?.setItem(
        scopedStorageKey("dinkster.pendingEdits"),
        JSON.stringify(pending),
      );
    } catch {
      /* The accepted workflow still uses the normal recovery storage. */
    }
  }

  private resumePendingEdits(): void {
    if (this.disposed || this.pendingEditRecoveryDeferred) return;
    for (const entry of this.pendingEditRecovery) {
      const tab = this.tabs.get().find((tab) => tab.id === entry.tabId);
      if (tab !== undefined && this.registryForTab(tab) === undefined) continue;
      // Keep the journal until every replayed edit can use the shared session.
      if (
        tab !== undefined &&
        this.workspaceAuthorityEnabled &&
        !("status" in tab.store)
      )
        continue;
      this.pendingEditRecovery = this.pendingEditRecovery.filter(
        (candidate) => candidate !== entry,
      );
      if (tab === undefined) {
        this.showTransientStatus(
          "An unfinished edit could not be restored because its workflow is no longer open.",
        );
        continue;
      }
      void this.dispatchEditInBackground(
        tab,
        entry.invocation,
        () => {
          this.showTransientStatus(
            "An unfinished edit could not be restored. Your other workflow changes were kept.",
          );
        },
        {
          stack: entry.stack,
          path: entry.path,
          companions: [...this.editCompanions],
        },
      );
    }
    this.persistPendingEdits();
  }

  private readonly backgroundInputs = new WeakMap<
    DocumentSession,
    Promise<CommandOutcome>
  >();
  private readonly backgroundEdits = new WeakMap<
    DocumentSession,
    Promise<CommandOutcome>
  >();
  private pendingEditOrder = 0;
  private readonly restoringPendingEdits = new WeakSet<CommandInvocation>();
  private readonly pendingEditAuthority = new WeakMap<
    CommandInvocation,
    {
      cancelled: boolean;
      readonly order: number;
      readonly current: () => boolean;
      readonly view: SubmittedEditView;
    }
  >();
  private readonly undonePendingEdits = new WeakMap<
    DocumentSession,
    readonly (CommandInvocation | "accepted")[]
  >();
  private readonly inputJournal = createSignal<
    ReadonlyMap<DocumentSession, readonly CommandInvocation[]>
  >(new Map());

  private journaledInputsFor(tab: Tab): readonly CommandInvocation[] {
    return (this.inputJournal.get().get(tab.store) ?? []).filter(
      (invocation) => {
        const authority = this.pendingEditAuthority.get(invocation)!;
        return !authority.cancelled && authority.current();
      },
    );
  }

  /** Repeated input starts from the newest owned value, not a worker's older document. */
  pendingStoredValue(
    tab: Tab,
    graphId: string,
    nodeId: string,
    inputId: string,
  ): Json | undefined {
    let value = tab.store.doc.graphs[graphId]?.nodes[nodeId]?.values[inputId];
    const visit = (invocation: CommandInvocation): void => {
      const params = invocation.params as JsonObject;
      if (invocation.command === "batch") {
        for (const child of params[
          "invocations"
        ] as unknown as readonly CommandInvocation[])
          visit(child);
      } else if (
        invocation.command === "node.setValue" &&
        params["graphId"] === graphId &&
        params["nodeId"] === nodeId &&
        params["inputId"] === inputId
      )
        value = params["value"];
    };
    for (const invocation of this.journaledInputsFor(tab)) visit(invocation);
    return value;
  }

  private acceptPendingRedoBranch(
    tab: Tab,
    invocation: CommandInvocation,
    outcome: CommandOutcome,
  ): CommandOutcome {
    if (outcome.ok) this.clearEditFailure(tab.id);
    if (
      outcome.ok &&
      outcome.forward.length > 0 &&
      this.undonePendingEdits.has(tab.store) &&
      coreCommandRegistry().get(invocation.command)?.history !== "omit"
    )
      this.undonePendingEdits.delete(tab.store);
    return outcome;
  }

  private undoPendingEdit(tab: Tab): boolean {
    const pending = this.inputJournal.get().get(tab.store);
    const invocation = pending?.at(-1);
    if (invocation === undefined) return false;
    const authority = this.pendingEditAuthority.get(invocation)!;
    authority.cancelled = true;
    if (authority.current())
      this.undonePendingEdits.set(tab.store, [
        ...(this.undonePendingEdits.get(tab.store) ?? []),
        invocation,
      ]);
    this.inputJournal.update((edits) => {
      const next = new Map(edits);
      if (pending!.length > 1) next.set(tab.store, pending!.slice(0, -1));
      else next.delete(tab.store);
      return next;
    });
    return true;
  }

  private pendingRedo(tab: Tab): CommandInvocation | "accepted" | undefined {
    const invocation = this.undonePendingEdits.get(tab.store)?.at(-1);
    if (
      invocation !== undefined &&
      invocation !== "accepted" &&
      !this.pendingEditAuthority.get(invocation)!.current()
    ) {
      this.undonePendingEdits.delete(tab.store);
      return undefined;
    }
    if (
      invocation !== undefined &&
      this.inputJournal
        .get()
        .get(tab.store)
        ?.some((edit) => {
          const authority = this.pendingEditAuthority.get(edit)!;
          return (
            invocation === "accepted" ||
            authority.order > this.pendingEditAuthority.get(invocation)!.order
          );
        })
    )
      return undefined;
    return invocation;
  }

  private redoPendingEdit(tab: Tab): boolean {
    const undone = this.undonePendingEdits.get(tab.store);
    const invocation = this.pendingRedo(tab);
    if (invocation === undefined) return false;
    this.undonePendingEdits.delete(tab.store);
    if (invocation === "accepted") {
      if (!tab.store.redo()) return true;
    } else {
      this.restoringPendingEdits.add(invocation);
      void this.dispatchEditInBackground(tab, invocation);
    }
    if (undone!.length > 1)
      this.undonePendingEdits.set(tab.store, undone!.slice(0, -1));
    return true;
  }

  readonly editFailure = createSignal<
    { readonly tabId: string; readonly message: string } | undefined
  >(undefined);

  private readonly numberEdits = new WeakMap<
    Tab["store"],
    Map<string, { order: number; value?: number }>
  >();
  private numberEditSequence = 0;

  numberEditOrder(
    tab: Tab,
    graphId: string,
    nodeId: string,
    inputId: string,
  ): number {
    return (
      this.numberEdits
        .get(tab.store)
        ?.get(JSON.stringify([graphId, nodeId, inputId]))?.order ?? 0
    );
  }

  lastTypedNumberValue(
    tab: Tab,
    graphId: string,
    nodeId: string,
    inputId: string,
  ): number | undefined {
    return this.numberEdits
      .get(tab.store)
      ?.get(JSON.stringify([graphId, nodeId, inputId]))?.value;
  }

  private rememberNumberEdit(tab: Tab, invocation: CommandInvocation): void {
    const params = invocation.params as JsonObject | undefined;
    if (invocation.command === "batch" && Array.isArray(params?.invocations)) {
      for (const edit of params.invocations)
        this.rememberNumberEdit(tab, edit as unknown as CommandInvocation);
    } else if (
      invocation.command === "node.setValue" &&
      typeof params?.value === "number"
    ) {
      const edits =
        this.numberEdits.get(tab.store) ??
        new Map<string, { order: number; value?: number }>();
      const key = JSON.stringify([
        params.graphId,
        params.nodeId,
        params.inputId,
      ]);
      const value = params.value > 0 ? params.value : edits.get(key)?.value;
      edits.set(key, {
        order: ++this.numberEditSequence,
        ...(value === undefined ? {} : { value }),
      });
      this.numberEdits.set(tab.store, edits);
    }
  }

  private clearEditFailure(tabId: string): void {
    if (this.editFailure.get()?.tabId === tabId)
      this.editFailure.set(undefined);
    this.problems.update((problems) =>
      problems.filter(
        (problem) =>
          problem.owner !== tabId || problem.code !== "command.candidate.stale",
      ),
    );
  }

  /** Resolve when input is accepted; keep automatic completion in the queue that Run waits for. */
  dispatchEditInBackground(
    tab: Tab,
    invocation: CommandInvocation,
    reportFailure = (diagnostics: readonly Diagnostic[]) => {
      const failure = diagnostics[0];
      if (failure !== undefined)
        this.editFailure.set({ tabId: tab.id, message: failure.message });
    },
    view: SubmittedEditView = {
      stack: tab.graphStack.get(),
      path: tab.instancePath.get(),
      companions: [...this.editCompanions],
    },
  ): Promise<
    CommandOutcome & { readonly selection?: WorkflowCommandResult["selection"] }
  > {
    if (isReadOnlyTab(tab))
      return Promise.resolve(this.dispatchTo(tab, invocation, reportFailure));
    const restored = this.restoringPendingEdits.delete(invocation)
      ? this.pendingEditAuthority.get(invocation)!
      : undefined;
    const order = restored?.order ?? ++this.pendingEditOrder;
    view = restored?.view ?? view;
    invocation = {
      ...invocation,
      historyGroup: invocation.historyGroup ?? { id: uuidv4() },
    };
    const owned = ownJson(invocation, { undefinedProps: "reject" });
    if (!owned.ok) {
      this.recordHostLog(
        "error",
        "commands",
        `${invocation.command}: invocation is not JSON: ${owned.reason}`,
      );
      const diagnostics = [
        diag(
          "error",
          "command",
          "command.edit.refused",
          t("workflow.editRefused"),
        ),
      ];
      reportFailure(diagnostics);
      return Promise.resolve({ ok: false, diagnostics });
    }
    invocation = owned.value as unknown as CommandInvocation;
    const store = tab.store;
    const document = store.doc;
    const revision = store.revision;
    const backend = this.backendForTab(tab);
    const current = (): boolean =>
      !this.disposed && this.tabs.get().includes(tab) && tab.store === store;
    const authority = { cancelled: false, current, order, view };
    this.pendingEditAuthority.set(invocation, authority);
    let accept!: (
      outcome: CommandOutcome & {
        readonly selection?: WorkflowCommandResult["selection"];
      },
    ) => void;
    let reject!: (error: unknown) => void;
    const accepted = new Promise<
      CommandOutcome & {
        readonly selection?: WorkflowCommandResult["selection"];
      }
    >((resolve, refuse) => {
      accept = resolve;
      reject = refuse;
    });
    let complete: (() => Promise<CommandOutcome>) | undefined;
    const removePending = (): void =>
      this.inputJournal.update((pending) => {
        const next = new Map(pending);
        const remaining = (pending.get(store) ?? []).filter(
          (edit) => edit !== invocation,
        );
        if (remaining.length > 0) next.set(store, remaining);
        else next.delete(store);
        return next;
      });
    const run = async (): Promise<CommandOutcome> => {
      let outcome: CommandOutcome;
      try {
        const promotion = this.workspacePromotions.get(tab.id);
        if (promotion?.tab.store === store) await promotion.promise;
        while (true) {
          // An acknowledgment replaces a shared session's evaluation store.
          // The confirmed baseline includes any active catch-up, not only submissions.
          if ("settle" in store)
            await (store as SharedDocumentSession).settle(0);
          if (authority.cancelled) return { ok: false, diagnostics: [] };
          if (!current()) {
            outcome = {
              ok: false,
              diagnostics: [
                diag(
                  "error",
                  "command",
                  "command.candidate.stale",
                  "Command context changed",
                ),
              ],
            };
            break;
          }
          const prepared = await this.prepareEditInBackground(
            tab,
            invocation,
            "input",
            view,
          );
          if (authority.cancelled) return { ok: false, diagnostics: [] };
          outcome = prepared.ok ? prepared.commit() : prepared;
          // Fact, lookup, schema or document updates arriving mid-evaluation invalidate the
          // staged candidate, not the person's submitted edit in its original view.
          if (
            !outcome.ok &&
            outcome.diagnostics.length > 0 &&
            outcome.diagnostics.every(
              (diagnostic) => diagnostic.code === "command.candidate.stale",
            ) &&
            current()
          )
            continue;
          if (
            outcome.ok &&
            prepared.ok &&
            (prepared.history.undo.length !==
              prepared.currentHistory.undo.length ||
              prepared.history.undo.some(
                (record, index) =>
                  record !== prepared.currentHistory.undo[index],
              ))
          ) {
            const remaining = this.undonePendingEdits
              .get(store)
              ?.filter(
                (edit) =>
                  edit !== "accepted" &&
                  this.pendingEditAuthority.get(edit)!.order > authority.order,
              );
            if (remaining !== undefined && remaining.length > 0)
              this.undonePendingEdits.set(store, remaining);
            else this.undonePendingEdits.delete(store);
          }
          if (outcome.ok && prepared.ok) {
            removePending();
            accept({
              ...outcome,
              ...(prepared.selection === undefined
                ? {}
                : { selection: prepared.selection }),
            });
            if (
              outcome.forward.some((operation) => operation.path[0] !== "view")
            ) {
              const accepted = outcome;
              const completion = {
                ...(prepared.invocation ?? invocation),
                historyGroup: {
                  id: invocation.historyGroup!.id,
                  continuation: true as const,
                },
              };
              complete = async () => {
                while (current()) {
                  const settled = await this.prepareEditInBackground(
                    tab,
                    completion,
                    "settlement",
                    view,
                    prepared.currentDocument,
                  );
                  const corrected = settled.ok ? settled.commit() : settled;
                  if (
                    !corrected.ok &&
                    corrected.diagnostics.length > 0 &&
                    corrected.diagnostics.every(
                      (diagnostic) =>
                        diagnostic.code === "command.candidate.stale",
                    )
                  )
                    continue;
                  if (corrected.ok)
                    return {
                      ...corrected,
                      forward: [...accepted.forward, ...corrected.forward],
                      inverse: [...corrected.inverse, ...accepted.inverse],
                    };
                  if (
                    !corrected.diagnostics.every(
                      (diagnostic) =>
                        diagnostic.code === "history.owner.missing",
                    )
                  )
                    reportFailure(corrected.diagnostics);
                  break;
                }
                return accepted;
              };
            }
          }
          break;
        }
      } catch (error) {
        if (authority.cancelled) return { ok: false, diagnostics: [] };
        outcome = {
          ok: false,
          diagnostics: [
            diag(
              "error",
              "command",
              "command.threw",
              `${invocation.command}: ${error instanceof Error ? error.message : String(error)}`,
            ),
          ],
        };
      }
      if (
        !outcome.ok &&
        !current() &&
        !this.disposed &&
        !authority.cancelled &&
        outcome.diagnostics.length > 0 &&
        outcome.diagnostics.every(
          (diagnostic) =>
            diagnostic.code === "command.candidate.stale" ||
            diagnostic.code === "command.threw",
        )
      ) {
        const promoted = this.liveTabContinuing(store);
        if (
          promoted !== undefined &&
          promoted.store !== store &&
          store.doc === document &&
          store.revision === revision &&
          this.backendForTab(promoted) === backend &&
          canonicalJson(promoted.store.doc) === canonicalJson(document)
        ) {
          return this.dispatchEditInBackground(
            promoted,
            invocation,
            reportFailure,
            view,
          );
        }
      }
      if (outcome.ok) this.clearEditFailure(tab.id);
      else {
        if (
          outcome.diagnostics.some((diagnostic) =>
            diagnostic.code.startsWith("command."),
          )
        ) {
          for (const diagnostic of outcome.diagnostics)
            this.recordHostLog(
              "error",
              "commands",
              `${diagnostic.code}: ${diagnostic.message}`,
            );
          outcome = {
            ok: false,
            diagnostics: [
              diag(
                "error",
                "command",
                "command.edit.refused",
                t("workflow.editRefused"),
              ),
            ],
          };
        }
        reportFailure(outcome.diagnostics);
      }
      return outcome;
    };
    const previous = this.backgroundInputs.get(store);
    const result = (
      previous === undefined
        ? Promise.resolve().then(run)
        : previous.then(run, run)
    ).finally(() => {
      removePending();
      if (this.backgroundInputs.get(store) === result)
        this.backgroundInputs.delete(store);
      if (!this.disposed) this.persistPendingEdits();
    });
    this.backgroundInputs.set(store, result);
    const finish = async (): Promise<CommandOutcome> => {
      const outcome = await result;
      return complete === undefined ? outcome : complete();
    };
    const previousCompletion = this.backgroundEdits.get(store);
    const completion = (
      previousCompletion === undefined
        ? finish()
        : previousCompletion.then(finish, finish)
    )
      .catch((error) => {
        const diagnostics = [
          diag(
            "error",
            "command",
            "command.threw",
            `${invocation.command}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ];
        reportFailure(diagnostics);
        return { ok: false as const, diagnostics };
      })
      .finally(() => {
        if (this.backgroundEdits.get(store) === completion)
          this.backgroundEdits.delete(store);
      });
    this.backgroundEdits.set(store, completion);
    this.inputJournal.update((pending) =>
      new Map(pending).set(store, [...(pending.get(store) ?? []), invocation]),
    );
    void result.then(accept, reject);
    return accepted.then((outcome) => {
      if (outcome.ok) this.rememberNumberEdit(tab, invocation);
      return outcome;
    });
  }

  /** Capture command authority now; evaluate and publish only against that same schema and view context. */
  async prepareEditInBackground(
    tab: Tab,
    invocation: CommandInvocation,
    origin: "edit" | "automatic" | "input" | "settlement" = "edit",
    submittedView?: SubmittedEditView,
    beforeEdit?: WorkflowDocument,
  ): Promise<
    PreparedDocumentDispatch & {
      readonly invocation?: CommandInvocation;
      readonly selection?: WorkflowCommandResult["selection"];
      readonly analysis?: {
        readonly parts: WorkflowEditAnalysis["parts"];
        readonly numberFixes: readonly StoredNumberFix[];
      };
    }
  > {
    if (isReadOnlyTab(tab)) return this.refuseFrozenEdit(tab);
    if (origin === "edit" || origin === "input")
      invocation = {
        ...this.withListCountAnswers(tab, invocation),
        ...(invocation.historyGroup === undefined
          ? {}
          : { historyGroup: invocation.historyGroup }),
      };
    const owned = ownJson(invocation, { undefinedProps: "reject" });
    if (!owned.ok)
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "command",
            "command.params.notJson",
            `${invocation.command}: invocation is not JSON: ${owned.reason}`,
          ),
        ],
      };
    invocation = owned.value as unknown as CommandInvocation;
    const store = tab.store;
    const document = store.doc;
    const companions = submittedView?.companions ?? [...this.editCompanions];
    const activeRegistry = this.registryForTab(tab);
    const registry = activeRegistry ?? this.keptRegistryForTab(tab);
    const extensionRevision = this.extensionRevision.get();
    const locale = activeLocale.get().tag;
    const seedControllerEnabled = this.settings.get<boolean>(
      "features.seedController.enabled",
    );
    const moveNodesAsideForSubgraphs = this.settings.get<boolean>(
      "canvas.moveNodesAsideForSubgraphs",
    );
    const numberPolicy = this.settings.get<string>(
      "automaticFixes.numberOutsideLimits",
    );
    const itemPolicy = this.settings.get<string>(
      "automaticFixes.itemOutsideList",
    );
    const backend = this.backendForTab(tab);
    const lookupGeneration = backend.lookupGeneration.get();
    const fileGeneration = backend.fileFacts.generation.get();
    const kept = new Map(this.keptNumberFixes.get(store));
    const stack = submittedView?.stack ?? tab.graphStack.get();
    const path = submittedView?.path ?? tab.instancePath.get();
    if (
      submittedView !== undefined &&
      (stack[0] !== document.root ||
        stack.length !== path.length + 1 ||
        path.some(
          (nodeId, index) =>
            !occurrenceReferencesDefinition(
              document.graphs[stack[index]!]?.nodes[nodeId],
              stack[index + 1]!,
            ) || document.graphs[stack[index + 1]!] === undefined,
        ))
    ) {
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "command",
            "command.edit.refused",
            t("workflow.editRefused"),
          ),
        ],
      };
    }
    const current = (): boolean =>
      !this.disposed &&
      this.tabs.get().includes(tab) &&
      tab.store === store &&
      store.doc === document &&
      (submittedView !== undefined ||
        (this.editCompanions.size === companions.length &&
          companions.every((companion) =>
            this.editCompanions.has(companion),
          ))) &&
      this.registryForTab(tab) === activeRegistry &&
      (this.registryForTab(tab) ?? this.keptRegistryForTab(tab)) === registry &&
      this.extensionRevision.get() === extensionRevision &&
      activeLocale.get().tag === locale &&
      this.settings.get<boolean>("features.seedController.enabled") ===
        seedControllerEnabled &&
      this.settings.get<boolean>("canvas.moveNodesAsideForSubgraphs") ===
        moveNodesAsideForSubgraphs &&
      this.settings.get<string>("automaticFixes.numberOutsideLimits") ===
        numberPolicy &&
      this.settings.get<string>("automaticFixes.itemOutsideList") ===
        itemPolicy &&
      backend.lookupGeneration.get() === lookupGeneration &&
      backend.fileFacts.generation.get() === fileGeneration &&
      (this.keptNumberFixes.get(store)?.size ?? 0) === kept.size &&
      [...kept].every(
        ([key, cause]) => this.keptNumberFixes.get(store)?.get(key) === cause,
      ) &&
      this.backendForTab(tab) === backend &&
      (submittedView !== undefined ||
        (tab.graphStack.get() === stack && tab.instancePath.get() === path));
    const stale = (): Extract<CommandOutcome, { ok: false }> => ({
      ok: false,
      diagnostics: [
        diag(
          "error",
          "command",
          "command.candidate.stale",
          "Prepared command is stale or already consumed",
        ),
      ],
    });
    const measures = canvasMeasures(
      () => this.widgetRegistryForTab(tab),
      () => backend.protocol !== "dinkster",
    );
    let analysis: WorkflowEditAnalysis | undefined;
    let evaluated: WorkflowCommandResult | undefined;
    let lookupAnswers: ElaborateOptions["lookupAnswers"];
    let fileFacts: ElaborateOptions["fileFacts"];
    const history =
      origin === "settlement" ? store.historySnapshot() : undefined;
    const completing =
      history === undefined
        ? undefined
        : [...history.undo, ...history.redo].find(
            (record) => record.historyGroup === invocation.historyGroup?.id,
          );
    const evaluate = (
      document: WorkflowDocument,
      command: CommandInvocation,
      completeEdit: boolean,
    ) =>
      this.workflowCommandWorker
        .evaluate(
          () => {
            if (!current()) throw new Error("Command context changed");
            lookupAnswers = lookupAnswersOf({
              entry: backend.lookups.snapshot(),
            });
            fileFacts = backend.fileFacts.snapshot();
            const resolve: SchemaResolver =
              registry !== undefined
                ? this.resolverWithReplacements(registry)
                : () => undefined;
            const previous =
              completing === undefined
                ? beforeEdit
                : (applyOps(
                    document as unknown as Json,
                    completing.inverse,
                  ) as unknown as WorkflowDocument);
            const completionCommands =
              origin !== "settlement"
                ? undefined
                : companions.flatMap(
                    (companion) => companion(tab, invocation, document) ?? [],
                  );
            const extraCommandTypes = new Set<string>();
            const collectCommandTypes = (value: unknown): void => {
              if (typeof value === "string") {
                if (!value.startsWith("#") && resolve(value) !== undefined)
                  extraCommandTypes.add(value);
                return;
              }
              if (value === null || typeof value !== "object") return;
              if (Array.isArray(value)) {
                for (const item of value) collectCommandTypes(item);
                return;
              }
              for (const child of Object.values(value))
                collectCommandTypes(child);
            };
            collectCommandTypes(command);
            collectCommandTypes(completionCommands);
            if (previous !== undefined && previous.graphs !== document.graphs) {
              for (const graph of Object.values(previous.graphs)) {
                for (const node of Object.values(graph.nodes)) {
                  if (!node.type.startsWith("#"))
                    extraCommandTypes.add(node.type);
                }
              }
            }
            const schemas = usedSchemasForDocument(
              document,
              (type) => this.virtualNodeSchema(type) ?? resolve(type),
              extraCommandTypes,
              this.editorRoleSchemasFor(resolve),
            );
            const groupGeometry = this.canvasBridge
              .get()
              ?.groupGeometry?.(document, stack.at(-1) ?? document.root);
            const dropScene =
              command.command === "node.drop"
                ? this.canvasBridge
                    .get()
                    ?.acceptedScene?.(document, stack.at(-1) ?? document.root)
                : undefined;
            return {
              document,
              ...(previous === undefined ? {} : { beforeEdit: previous }),
              ...(completionCommands === undefined
                ? {}
                : { completionCommands }),
              schemas,
              virtualSchemas: new Map(
                [...this.virtualNodeKinds].map(([type, kind]) => [
                  type,
                  kind.schema,
                ]),
              ),
              invocation: command,
              typeDisplayNames: resolve.typeDisplayNames,
              typeAcceptance: resolve.typeAcceptance?.(),
              locale,
              seedControllerEnabled,
              moveNodesAsideForSubgraphs,
              moveReplacementNodes:
                origin === "automatic" &&
                document.ext?.["importer.comfyWorkflow"] !== undefined,
              graphId: stack.at(-1) ?? document.root,
              path,
              // Drop routing reads pins and geometry, not retained interface or preview metadata.
              ...(dropScene === undefined
                ? {}
                : {
                    dropScene: {
                      ...dropScene,
                      nodes: dropScene.nodes.map(
                        ({
                          elaborated: _elaborated,
                          fieldRows: _fieldRows,
                          virtual: _virtual,
                          ...node
                        }) => node,
                      ),
                    },
                  }),
              ...(groupGeometry === undefined ? {} : { groupGeometry }),
              diagnostics: this.problems
                .get()
                .filter((problem) => problem.owner === tab.id),
              analyzeEdit: completeEdit,
              completeEdit,
              keptNumberCauses: kept,
              actionSchemasAvailable: activeRegistry !== undefined,
              checkNumbers:
                activeRegistry !== undefined && numberPolicy === "apply",
              checkItems:
                activeRegistry !== undefined && itemPolicy === "apply",
            };
          },
          (query) => {
            if (!current()) return undefined;
            switch (query.method) {
              case "lookup":
                return lookupAnswers?.(
                  ...(query.args as Parameters<
                    NonNullable<ElaborateOptions["lookupAnswers"]>
                  >),
                );
              case "file":
                return fileFacts?.(
                  ...(query.args as Parameters<
                    NonNullable<ElaborateOptions["fileFacts"]>
                  >),
                );
              case "measure":
                return measures.measure(
                  ...(query.args as Parameters<typeof measures.measure>),
                );
              case "widgetMeasure":
                return measures.widgetMeasure(
                  ...(query.args as Parameters<typeof measures.widgetMeasure>),
                );
              case "representations":
                return measures.widgetMeasure.representations?.(
                  ...(query.args as Parameters<
                    NonNullable<typeof measures.widgetMeasure.representations>
                  >),
                );
              case "unavailable":
                return measures.widgetMeasure.unavailable?.(
                  ...(query.args as Parameters<
                    NonNullable<typeof measures.widgetMeasure.unavailable>
                  >),
                );
              case "virtual": {
                const node = query.args[0] as Parameters<
                  NonNullable<
                    Parameters<typeof buildScene>[0]["renderVirtualNode"]
                  >
                >[0];
                return this.virtualNodeKinds.get(node.type)?.render(node);
              }
              default:
                return undefined;
            }
          },
        )
        .then((result) => {
          evaluated = result;
          if (result.analysis !== undefined) analysis = result.analysis;
          return result;
        });
    // Capture replay authority in the worker before the shared session stages it.
    const planned =
      invocation.command === "node.drop" ||
      invocation.command === "import.complete" ||
      (origin === "input" && store.allocationActor !== undefined)
        ? await evaluate(
            document,
            {
              ...invocation,
              ...(store.allocationActor === undefined
                ? {}
                : { actor: store.allocationActor }),
            },
            origin === "edit",
          ).catch((error) => {
            if (!current()) return stale();
            throw error;
          })
        : undefined;
    if (!current()) return stale();
    if (planned !== undefined) {
      if (!planned.ok) return { ok: false, diagnostics: planned.diagnostics };
      if (planned.invocation === undefined) return stale();
      invocation = {
        ...planned.invocation,
        ...(invocation.historyGroup === undefined
          ? {}
          : { historyGroup: invocation.historyGroup }),
      };
    }
    // Settlement replays accepted input against its earlier document in the worker,
    // not against the current document where that input may have removed its nodes.
    let prepared = await store
      .prepareDispatchAsync?.(
        invocation,
        planned === undefined
          ? Object.assign(
              (document: WorkflowDocument, command: CommandInvocation) =>
                evaluate(document, command, origin === "edit"),
              { sharedReplayPrepared: origin === "settlement" },
            )
          : Object.assign(() => Promise.resolve(planned), {
              sharedReplayPrepared: true,
            }),
      )
      .catch((error) => {
        if (!current()) return stale();
        throw error;
      });
    if (!current()) return stale();
    if (prepared === undefined)
      return store.prepareDispatch?.(invocation) ?? stale();
    if (!prepared.ok) return prepared;
    if (origin === "automatic") {
      const candidate = prepared;
      return Object.freeze({
        ...candidate,
        commit: () => (current() ? candidate.commit() : stale()),
      });
    }
    if (companions.length > 0 && origin === "edit") {
      // Like the direct path, each companion sees only the person's edit,
      // before either other companions or declared field steps run.
      const after = prepared.document;
      const additions = companions.flatMap(
        (companion) => companion(tab, invocation, after) ?? [],
      );
      if (additions.length > 0) {
        invocation = {
          ...invocation,
          command: "batch",
          params: {
            invocations: [
              ...(invocation.command === "batch"
                ? ((invocation.params as JsonObject)[
                    "invocations"
                  ] as readonly Json[])
                : [
                    {
                      command: invocation.command,
                      params: invocation.params,
                    } as unknown as Json,
                  ]),
              ...additions.map(
                (companion) =>
                  ({
                    command: companion.command,
                    params: companion.params,
                  }) as unknown as Json,
              ),
            ],
          },
        };
        prepared = await store.prepareDispatchAsync!(
          invocation,
          (document, command) => evaluate(document, command, origin === "edit"),
        );
        if (!current()) return stale();
        if (!prepared.ok) return prepared;
      }
    }
    if (
      planned === undefined &&
      (origin === "input" || origin === "settlement") &&
      evaluated?.ok &&
      evaluated.invocation !== undefined
    ) {
      const result = evaluated;
      invocation = {
        ...evaluated.invocation,
        ...(invocation.historyGroup === undefined
          ? {}
          : { historyGroup: invocation.historyGroup }),
      };
      prepared = await store.prepareDispatchAsync!(
        invocation,
        Object.assign(async () => result, { sharedReplayPrepared: true }),
      );
      if (!current()) return stale();
      if (!prepared.ok) return prepared;
    } else if (analysis?.edit !== undefined) {
      // The session must own the actual batch, not publish corrected patches
      // while sending peers only the original, uncorrected intention.
      const command = {
        ...analysis.edit.invocation,
        ...(invocation.historyGroup === undefined
          ? {}
          : { historyGroup: invocation.historyGroup }),
      };
      prepared = await store.prepareDispatchAsync!(
        command,
        (document, command) => evaluate(document, command, false),
      );
      if (!current()) return stale();
      if (!prepared.ok) return prepared;
    }
    const existing = this.filterKeptNumberFixes(
      tab,
      analysis?.beforeNumberFixes ?? [],
      prepared.currentDocument,
      false,
      false,
    );
    const numberFixes =
      analysis?.edit?.numberFixes ??
      this.filterKeptNumberFixes(
        tab,
        analysis?.afterNumberFixes ?? [],
        prepared.document,
        false,
        false,
      ).filter(
        (fix): fix is StoredNumberFix =>
          fix.kind === "number" &&
          !existing.some(
            (before) =>
              before.kind === "number" &&
              before.stamp === fix.stamp &&
              before.before === fix.before &&
              before.after === fix.after &&
              problemFixKey(before) === problemFixKey(fix),
          ),
      );
    const candidate = prepared;
    const editAnalysis = analysis;
    return Object.freeze({
      ...candidate,
      invocation,
      ...(evaluated?.selection === undefined
        ? {}
        : { selection: evaluated.selection }),
      analysis: { parts: analysis?.parts ?? [], numberFixes },
      commit: (): CommandOutcome => {
        if (!current()) return stale();
        const outcome = candidate.commit();
        if (!outcome.ok) return outcome;
        if (numberFixes.length > 0 && outcome.forward.length > 0)
          this.reportNumberAdjustments(
            tab,
            numberFixes,
            outcome,
            outcome.doc,
            true,
          );
        const steps = editAnalysis?.edit?.stepsOutcome;
        void this.reportUnconvertedEdit(
          tab,
          steps,
          tab.graphStack.get() !== stack || tab.instancePath.get() !== path,
          editAnalysis?.parts,
        );
        return outcome;
      },
    });
  }

  /** A direct edit, its declared steps and numeric corrections share one undo step. */
  dispatchEditTo(
    tab: Tab,
    invocation: CommandInvocation,
    reportFailure = (diagnostics: readonly Diagnostic[]) =>
      this.reportProblems(tab.id, diagnostics),
  ): CommandOutcome | Promise<CommandOutcome> {
    const regions = isReadOnlyTab(tab)
      ? undefined
      : regionsSwitchEdit(this, tab, invocation);
    const result =
      regions === undefined
        ? this.dispatchEditorEditTo(tab, invocation, reportFailure)
        : regions
            .then((combined) => {
              if (combined !== undefined)
                return this.dispatchEditorEditTo(tab, combined, reportFailure);
              const diagnostics = [
                diag(
                  "error",
                  "command",
                  "regions.editChanged",
                  t("inNodeRegions.editChanged"),
                ),
              ];
              reportFailure(diagnostics);
              return { ok: false as const, diagnostics };
            })
            .catch(() => {
              const diagnostics = [
                diag(
                  "error",
                  "command",
                  "regions.readFailed",
                  t("inNodeRegions.readFailed"),
                ),
              ];
              reportFailure(diagnostics);
              return { ok: false as const, diagnostics };
            });
    const remember = (outcome: CommandOutcome): CommandOutcome => {
      if (outcome.ok) this.rememberNumberEdit(tab, invocation);
      return outcome;
    };
    return result instanceof Promise ? result.then(remember) : remember(result);
  }

  private async reportUnconvertedEdit(
    tab: Tab,
    outcome: PressOutcome | undefined,
    leftView = false,
    parts: ReturnType<typeof onEditParts> = [],
  ): Promise<void> {
    tab =
      this.tabs
        .get()
        .find(
          (current) =>
            current.id === tab.id &&
            current.store.doc.lineage === tab.store.doc.lineage,
        ) ?? tab;
    // After navigation, name the edited root use rather than an unrelated use now in view.
    const graphId = leftView ? tab.store.doc.root : currentGraphId(tab);
    const instancePath = leftView ? [] : (viewInstancePath(tab) ?? []);
    const refused = outcome?.kind === "failed";
    let unconverted = outcome?.unconverted ?? [];
    if (refused) {
      const document = tab.store.doc;
      const dismissals = this.conversionNoticeDismissals;
      const current = await this.scanTabProblemsInBackground(tab).catch(
        () => undefined,
      );
      if (
        current === undefined ||
        tab.store.doc !== document ||
        !this.tabs.get().includes(tab) ||
        this.conversionNoticeDismissals !== dismissals
      )
        return;
      const invalid = (target: StepPlace): boolean =>
        current.fixes.some(
          (fix) =>
            fix.part.graphId === target.graphId &&
            fix.part.nodeId === target.nodeId,
        ) ||
        [
          ...(current.defaultNumbers ?? []),
          ...this.problems.get().filter((problem) => problem.owner === tab.id),
        ].some((problem) =>
          problem.refs?.some(
            (ref) =>
              ref.graphId === target.graphId && ref.nodeId === target.nodeId,
          ),
        );
      unconverted = [
        ...unconverted,
        ...parts.map((part) => ({ target: part, label: part.label })),
      ].filter(({ target }) => !invalid(target));
    }
    const grouped = new Map<
      string,
      {
        field: string;
        labels: string[];
        owners: { graphId: string; nodeId: string }[];
      }
    >();
    for (const { target, label, reason } of unconverted) {
      if (reason !== undefined) continue;
      const path = target.instancePath ?? [];
      const nodeId = path[instancePath.length] ?? target.nodeId;
      const field = parts.find(
        (part) =>
          part.graphId === target.graphId && part.nodeId === target.nodeId,
      )?.field;
      if (field === undefined) continue;
      const entry = grouped.get(nodeId) ?? {
        field,
        labels: [],
        owners: [{ graphId, nodeId }],
      };
      if (!entry.labels.includes(label)) entry.labels.push(label);
      entry.owners.push({ graphId: target.graphId, nodeId: target.nodeId });
      grouped.set(nodeId, entry);
    }
    if (grouped.size > 0)
      this.conversionNotices.update((notices) => [
        ...notices.filter(
          (notice) =>
            notice.tab.store !== tab.store ||
            notice.graphId !== graphId ||
            !grouped.has(notice.nodeId),
        ),
        ...[...grouped].map(([nodeId, entry]) => ({
          tab,
          graphId,
          nodeId,
          instancePath,
          field: entry.field,
          labels: entry.labels,
          ...(refused ? { refused: true } : {}),
          owners: entry.owners.map((owner) => ({
            ...owner,
            value: JSON.stringify(
              tab.store.doc.graphs[owner.graphId]?.nodes[owner.nodeId],
            ),
          })),
        })),
      ]);
  }

  private dispatchEditorEditTo(
    tab: Tab,
    invocation: CommandInvocation,
    reportFailure: (diagnostics: readonly Diagnostic[]) => void,
  ): CommandOutcome | Promise<CommandOutcome> {
    if (isReadOnlyTab(tab))
      return this.dispatchTo(tab, invocation, reportFailure);
    invocation = this.withListCountAnswers(tab, invocation);
    const registry = this.registryForTab(tab);
    if (registry !== undefined)
      invocation = shapePairEdit(
        tab.store.doc,
        invocation,
        documentResolver(tab.store.doc, registry.resolve),
      );
    const alone =
      this.editCompanions.size > 0
        ? tab.store.prepareDispatch?.(invocation)
        : undefined;
    const after =
      alone === undefined
        ? tab.store.doc
        : alone.ok
          ? alone.document
          : undefined;
    const companions =
      after === undefined
        ? []
        : [...this.editCompanions].flatMap(
            (companion) => companion(tab, invocation, after) ?? [],
          );
    if (companions.length > 0)
      invocation = {
        ...invocation,
        command: "batch",
        params: {
          invocations: [
            ...(invocation.command === "batch"
              ? ((invocation.params as JsonObject)[
                  "invocations"
                ] as readonly Json[])
              : [
                  {
                    command: invocation.command,
                    params: invocation.params,
                  } as unknown as Json,
                ]),
            ...companions.map(
              (companion) =>
                ({
                  command: companion.command,
                  params: companion.params,
                }) as unknown as Json,
            ),
          ],
        },
      };
    const store = tab.store;
    const prepared =
      (companions.length === 0 ? alone : undefined) ??
      store.prepareDispatch?.(invocation);
    if (prepared === undefined)
      return this.dispatchTo(tab, invocation, reportFailure);
    if (!prepared.ok) {
      reportFailure(prepared.diagnostics);
      return prepared;
    }
    if (prepared.forward.length === 0) return prepared.commit();
    const host = createActionHost(this, undefined, {
      tab,
      graphId: prepared.document.root,
      nodeId: "",
      button: "",
    });
    const parts = onEditParts(
      prepared.currentDocument,
      prepared.document,
      invocation,
      host,
      tab.instancePath.get(),
    );
    if (parts.length > 0) {
      let stored: Extract<CommandOutcome, { ok: true }> | undefined;
      return runSteps(store, parts, host, {
        onEdit: true,
        noWait: true,
        lead:
          invocation.command === "batch"
            ? ((invocation.params as JsonObject)[
                "invocations"
              ] as unknown as readonly CommandInvocation[])
            : [invocation],
        dispatch: (batch) =>
          this.dispatchCorrectedEditTo(
            tab,
            {
              ...(registry === undefined
                ? batch
                : shapePairEdit(
                    store.doc,
                    batch,
                    documentResolver(store.doc, registry.resolve),
                    "steps",
                  )),
              ...(invocation.historyGroup === undefined
                ? {}
                : { historyGroup: invocation.historyGroup }),
            },
            reportFailure,
          ),
        unchanged: (document) =>
          tab.store === store && document === prepared.currentDocument,
        stillCurrent: () =>
          this.tabs.get().includes(tab) && tab.store === store,
        onStored: (record, document) => {
          stored = { ok: true, doc: document, ...record, diagnostics: [] };
        },
      }).then(async (outcome): Promise<CommandOutcome> => {
        let result: CommandOutcome = stored ?? { ok: false, diagnostics: [] };
        if (
          stored === undefined &&
          tab.store === store &&
          store.doc === prepared.currentDocument &&
          this.tabs.get().includes(tab)
        ) {
          result = await this.dispatchCorrectedEditTo(
            tab,
            invocation,
            reportFailure,
          );
        }
        if (result.ok)
          void this.reportUnconvertedEdit(tab, outcome, false, parts);
        return result;
      });
    }
    return this.dispatchCorrectedEditTo(
      tab,
      invocation,
      reportFailure,
      prepared,
    );
  }

  private dispatchCorrectedEditTo(
    tab: Tab,
    invocation: CommandInvocation,
    reportFailure: (diagnostics: readonly Diagnostic[]) => void,
    candidate?: PreparedDocumentDispatch,
  ): CommandOutcome | Promise<CommandOutcome> {
    if (isReadOnlyTab(tab))
      return this.dispatchTo(tab, invocation, reportFailure);
    const store = tab.store;
    const prepared = candidate ?? store.prepareDispatch?.(invocation);
    if (prepared === undefined)
      return this.dispatchTo(tab, invocation, reportFailure);
    if (!prepared.ok) {
      reportFailure(prepared.diagnostics);
      return prepared;
    }
    const numbers =
      this.settings.get<string>("automaticFixes.numberOutsideLimits") ===
      "apply";
    const items =
      this.settings.get<string>("automaticFixes.itemOutsideList") === "apply";
    if (prepared.forward.length === 0 || (!numbers && !items)) {
      const outcome = prepared.commit();
      if (!outcome.ok) reportFailure(outcome.diagnostics);
      return this.acceptPendingRedoBranch(tab, invocation, outcome);
    }
    const existing = this.scanTabProblemFixes(tab);
    const fixes = this.scanTabProblemFixes(tab, prepared.document).filter(
      (fix) =>
        (fix.kind === "number"
          ? numbers
          : items && fix.automaticFix === "itemOutsideList") &&
        !existing.some(
          (before) =>
            problemFixKey(before) === problemFixKey(fix) &&
            (fix.kind === "rule"
              ? before.kind === "rule" && before.cause === fix.cause
              : before.kind === "number" &&
                before.stamp === fix.stamp &&
                before.before === fix.before &&
                before.after === fix.after),
        ),
    );
    if (fixes.length === 0) {
      const outcome = prepared.commit();
      if (!outcome.ok) reportFailure(outcome.diagnostics);
      return this.acceptPendingRedoBranch(tab, invocation, outcome);
    }
    let stored: Extract<CommandOutcome, { ok: true }> | undefined;
    return this.applyProblemFixes(tab, fixes, true, {
      lead:
        invocation.command === "batch"
          ? ((invocation.params as JsonObject)
              .invocations as unknown as readonly CommandInvocation[])
          : [invocation],
      dispatch: (batch) =>
        this.dispatchTo(
          tab,
          {
            ...batch,
            ...(invocation.historyGroup === undefined
              ? {}
              : { historyGroup: invocation.historyGroup }),
          },
          reportFailure,
        ),
      unchanged: (document) =>
        tab.store === store && document === prepared.currentDocument,
      onStored: (record, document) => {
        stored = { ok: true, doc: document, ...record, diagnostics: [] };
      },
    }).then((outcome): CommandOutcome => {
      if (stored !== undefined) return stored;
      const diagnostics = [
        diag(
          "error",
          "command",
          "problemFix.editRefused",
          outcome.message ?? t("problemFix.workflowChanged"),
        ),
      ];
      reportFailure(diagnostics);
      return { ok: false, diagnostics };
    });
  }

  /** Plan, commit, then drill into one fresh empty definition. */
  async createEmptySubgraph(
    tab: Tab,
    graphId: string,
    position: Vec2,
  ): Promise<CommandOutcome> {
    if (isReadOnlyTab(tab)) return { ok: false, diagnostics: [] };
    const occurrenceNodeId = tab.store.predictedNodeId(graphId);
    if (occurrenceNodeId === undefined) return { ok: false, diagnostics: [] };
    const plan = planFreshSubgraphCreate(tab.store.doc, {
      parentGraphId: graphId,
      definition: EMPTY_SUBGRAPH_DEFINITION,
      view: EMPTY_SUBGRAPH_VIEW,
      occurrence: { position },
    });
    if (!plan.ok) {
      this.reportProblems(tab.id, plan.diagnostics);
      return { ok: false, diagnostics: plan.diagnostics };
    }
    const store = tab.store;
    const stack = tab.graphStack.get();
    const path = tab.instancePath.get();
    let changedTab = false;
    const unsubscribe = this.activeTabId.subscribe(() => {
      changedTab = true;
    });
    try {
      const outcome = await this.dispatchTo(tab, plan.invocation);
      if (
        outcome.ok &&
        !changedTab &&
        this.tabs.get().includes(tab) &&
        tab.store === store &&
        tab.graphStack.get() === stack &&
        tab.instancePath.get() === path &&
        currentGraphId(tab) === graphId &&
        occurrenceReferencesDefinition(
          tab.store.doc.graphs[graphId]?.nodes[occurrenceNodeId],
          plan.graphId,
        )
      ) {
        pushGraph(tab, plan.graphId, occurrenceNodeId);
      }
      return outcome;
    } finally {
      unsubscribe();
    }
  }

  /** Plan and commit one fresh region occurrence and body definition. */
  async createRegion(
    tab: Tab,
    graphId: string,
    position: Vec2,
    kind: RegionKind,
  ): Promise<CommandOutcome> {
    if (isReadOnlyTab(tab)) return { ok: false, diagnostics: [] };
    const occurrenceNodeId = tab.store.predictedNodeId(graphId);
    if (occurrenceNodeId === undefined) return { ok: false, diagnostics: [] };
    const plan = planFreshSubgraphCreate(tab.store.doc, {
      parentGraphId: graphId,
      definition: REGION_DEFINITIONS[kind],
      view: REGION_VIEWS[kind],
      occurrence: {
        position,
        values: regionValues(kind),
        region: regionContract(kind),
      },
      name: `${kind[0]!.toUpperCase()}${kind.slice(1)} region`,
    });
    if (!plan.ok) {
      this.reportProblems(tab.id, plan.diagnostics);
      return { ok: false, diagnostics: plan.diagnostics };
    }
    return await this.dispatchTo(tab, plan.invocation);
  }

  publishBoardWorkflowPresence(tab: Tab, view: PresenceRect): void {
    if (
      this.disposed ||
      this.activeTab() !== tab ||
      tab.execution !== undefined
    )
      return;
    this.boardWorkflowLocation = { tab, view };
    this.refreshBoardWorkflowPresence();
  }

  clearBoardWorkflowPresence(): void {
    this.boardWorkflowLocation = undefined;
    this.refreshBoardWorkflowPresence();
  }

  private refreshBoardWorkflowPresence(): void {
    const at = this.boardWorkflowLocation;
    const tab = at?.tab;
    const link = tab === undefined ? undefined : this.libraryLinks.get(tab.id);
    const backend = tab === undefined ? undefined : this.backendForTab(tab);
    const remembered =
      tab === undefined ? undefined : this.boardWorkflowSources.get(tab.store);
    const source =
      tab === undefined
        ? undefined
        : link && link.connectionId === backend?.id
          ? { kind: "library" as const, recordId: link.recordId }
          : remembered?.baseUrl === backend?.baseUrl
            ? remembered?.source
            : undefined;
    const path = tab === undefined ? undefined : viewInstancePath(tab);
    const membership =
      tab === undefined ? undefined : this.collabTabs.get().get(tab.id);
    for (const entry of this.boards.entries.get()) {
      const presence = entry.shared?.presence;
      if (!presence) continue;
      const local: LocalPresence =
        tab &&
        at &&
        source &&
        path &&
        this.activeTab() === tab &&
        this.tabs.get().includes(tab) &&
        entry.baseUrl === backend?.baseUrl
          ? {
              graph: currentGraphId(tab),
              cursor: undefined,
              selection: [],
              view: at.view,
              identity: { kind: "human" },
              workflow: {
                source,
                documentId: tab.store.doc.lineage,
                graphStack: [...tab.graphStack.get()],
                instancePath: [...path],
                ...(membership?.baseUrl === entry.baseUrl
                  ? { sessionId: membership.descriptor.sessionId }
                  : {}),
              },
            }
          : {
              graph: entry.id,
              cursor: undefined,
              selection: [],
              identity: { kind: "human" },
            };
      presence.setLocal(local);
    }
  }

  async followBoardWorkflow(
    entry: BoardEntry,
    cardId: string,
    actorId: string,
  ): Promise<boolean> {
    const card = entry.session.doc.items[cardId];
    const backend = this.backends
      .get()
      .find(
        (candidate) =>
          candidate.protocol === "dinkster" &&
          candidate.baseUrl === entry.baseUrl,
      );
    if (!backend || (card?.kind !== "workflow" && card?.kind !== "blueprint"))
      return false;
    const wanted = this.beginDocumentOpen();
    const project = activeProjectId();
    const ownsCard = () =>
      activeProjectId() === project &&
      this.backends.get().includes(backend) &&
      this.boards.entries.get().includes(entry) &&
      entry.session.doc.items[cardId] === card;
    const current = () => wanted() && ownsCard();
    const peer = entry.shared?.presence.remotes.get().get(actorId);
    const location =
      peer?.identity?.kind === "human" &&
      jsonSameValue(
        peer.workflow?.source as unknown as Json,
        card.source as unknown as Json,
      )
        ? peer.workflow
        : undefined;
    try {
      // The announcement is a destination hint, never permission to read it.
      const document = await this.boards.loadCardDocument(
        entry.id,
        cardId,
        current,
      );
      if (!current()) return false;
      let tab = this.tabs
        .get()
        .find(
          (candidate) =>
            candidate.execution === undefined &&
            candidate.store.doc.lineage === document.lineage,
        );
      if (tab) this.activeTabId.set(tab.id);
      else {
        if (location?.sessionId && location.documentId === document.lineage) {
          const descriptor = await this.collabTransport.get(
            entry.baseUrl,
            location.sessionId,
          );
          if (!current()) return false;
          if (
            descriptor?.scope === COLLAB_SCOPE &&
            (descriptor.documentKind ?? "workflow") === "workflow" &&
            descriptor.documentId === document.lineage
          ) {
            await this.adoptCollabSession(
              descriptor,
              entry.baseUrl,
              card.name,
              { stillWanted: current },
            );
            tab = this.activeTab();
          }
        }
        if (!tab) {
          const opened =
            card.source.kind === "library"
              ? await this.openFromLibrary(
                  card.source.recordId,
                  backend.id,
                  ownsCard,
                )
              : await this.openBoardBlueprint(entry, cardId);
          if (!opened) return false;
          tab = this.activeTab();
        }
      }
      if (
        !tab ||
        this.activeTab() !== tab ||
        !this.boards.entries.get().includes(entry) ||
        entry.session.doc.items[cardId] !== card ||
        activeProjectId() !== project ||
        !this.backends.get().includes(backend)
      )
        return false;
      this.setTabEditorKind(tab.id, GRAPH_EDITOR_KIND);
      tab = this.activeTab()!;
      this.boardWorkflowSources.set(tab.store, {
        source: card.source,
        baseUrl: entry.baseUrl,
      });
      this.refreshBoardWorkflowPresence();
      if (location?.documentId === tab.store.doc.lineage && peer?.view) {
        this.boardWorkflowJump.set({
          tab,
          view: {
            graphStack: location.graphStack,
            instancePath: location.instancePath,
            view: {
              x: peer.view.x,
              y: peer.view.y,
              width: peer.view.w,
              height: peer.view.h,
            },
          },
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  async openBoardBlueprint(
    entry: BoardEntry,
    cardId: string,
  ): Promise<boolean> {
    const card = entry.session.doc.items[cardId];
    const backend = this.backends
      .get()
      .find(
        (candidate) =>
          candidate.protocol === "dinkster" &&
          candidate.baseUrl === entry.baseUrl,
      );
    if (
      this.disposed ||
      card?.kind !== "blueprint" ||
      card.source.kind !== "pack" ||
      !backend
    )
      return false;
    const intent = this.beginDocumentOpen();
    const project = activeProjectId();
    const registry = backend.registry.get();
    const current = () =>
      intent() &&
      activeProjectId() === project &&
      this.backends.get().includes(backend) &&
      this.boards.entries.get().includes(entry) &&
      entry.session.doc.items[cardId] === card;
    const document = await this.boards.loadCardDocument(
      entry.id,
      cardId,
      current,
    );
    if (!current()) return false;
    const tab = this.makeTab(
      document,
      card.name,
      undefined,
      GRAPH_EDITOR_KIND,
      undefined,
      registry,
      { backend, registry },
    );
    this.boardWorkflowSources.set(tab.store, {
      source: card.source,
      baseUrl: entry.baseUrl,
    });
    batch(() => {
      this.tabs.update((tabs) => [...tabs, tab]);
      this.activeTabId.set(tab.id);
    });
    return true;
  }

  /**
   * Open (or focus) the FROZEN view of an execution: a read-only tab over the
   * artifact's exact document snapshot. Foreign runs without an artifact
   * cannot open a view.
   */
  async openExecutionView(ref: ExecutionRef): Promise<boolean> {
    if (this.disposed) return false;
    const stillWanted = this.beginDocumentOpen();
    const state = this.store.get(ref);
    const artifact = state?.artifact;
    if (!artifact) return false;
    const id = `frozen:${executionKey(ref)}`;
    const existing = this.tabs.get().find((t) => t.id === id);
    if (existing) {
      this.activeTabId.set(id);
      return true;
    }
    const backend =
      this.backendFor(ref.connection) ??
      this.retiredBackends.get(ref.connection);
    if (!backend) return false;
    if (!stillWanted()) return false;
    this.store.retain(ref);
    const title = `${this.tabTitleFor(ref)}${this.frozenTitleSuffix(ref)}`;
    const tab = this.makeTab(artifact.snapshot, title, ref);
    this.tabs.update((tabs) => [...tabs, tab]);
    this.activeTabId.set(id);
    return true;
  }

  /** Close a tab after the caller has handled any dirty-work confirmation. */
  closeTab(id: string): void {
    if (this.workspaceAuthorityEnabled) this.flushPersistTabs();
    this.releaseFrozenPin(id);
    const remaining = this.tabs.get().filter((t) => t.id !== id);
    this.tabs.set(remaining);
    this.cleanupClosedTab(id);
    if (this.activeTabId.get() === id)
      this.activeTabId.set(remaining[0]?.id ?? "");
  }

  /**
   * Drop the execution pin of an open frozen tab about to be closed or
   * displaced (a same-id replacement removes the frozen view just like a
   * close). Must run BEFORE the tab list drops the tab, exactly once per
   * removal.
   */
  private releaseFrozenPin(id: string): void {
    // Release every frozen match: an unrestricted workflow lineage can
    // collide with a frozen tab id, putting a live tab first in the list
    // while the removal still drops the frozen tab behind it.
    for (const tab of this.tabs.get()) {
      if (tab.id !== id || !tab.execution) continue;
      this.store.release(tab.execution);
    }
  }

  private cleanupClosedTab(id: string): void {
    this.clearAdjustmentNotice(id);
    if (this.glslEditorTarget.get()?.tabId === id)
      this.glslEditorTarget.set(undefined);
    this.dropCollabFor(id); // leave the shared session; the server session survives
    this.dropProblems(id); // its diagnostics may not outlive the tab
    this.followLatestExecution(id); // drop view state; no leak for reused ids
    this.dropTabTarget(id);
    this.schemaDiagnosticsPending.delete(id);
    this.legacyBooleanPending.delete(id);
    // comparisonCompiles / sourceDocCache / hashCache are WeakMaps keyed by
    // the Tab object itself: dropping the tab drops its cache entries.
    this.libraryLinks.delete(id);
    this.savedWorkflows.delete(id);
    this.savedWorkflowRevisions.delete(id);
    this.markTabClean(id);
    if (this.clearedTabResults.get().has(id))
      this.clearedTabResults.update((results) => {
        const next = new Map(results);
        next.delete(id);
        return next;
      });
    if (this.tabViewStates.get().has(id)) {
      this.tabViewStates.update((states) => {
        const next = new Map(states);
        next.delete(id);
        return next;
      });
    }
    if (this.lenses.get().has(id)) {
      this.lenses.update((m) => {
        const next = new Map(m);
        next.delete(id);
        return next;
      });
    }
  }

  /**
   * Close with an explicit discard decision. Keeping the decision callback
   * outside AppState keeps dialog presentation separate from the safety
   * invariant.
   */
  requestCloseTab(id: string, confirmDiscard: () => boolean): boolean {
    if (!this.tabs.get().some((tab) => tab.id === id)) return false;
    if (this.isTabDirty(id) && !confirmDiscard()) return false;
    this.closeTab(id);
    return true;
  }

  /** Create and activate a structurally valid empty workflow. */
  async createWorkflow(): Promise<Tab> {
    const project = activeProjectId();
    const backend = this.libraryBackend();
    const records =
      backend !== undefined
        ? await savedDocumentNames(backend.connection, WORKFLOW_MEDIA_TYPE)
        : [];
    if (this.disposed || activeProjectId() !== project)
      throw new Error("The project is closed");
    const intent = ++this.workflowOpenIntent;
    const title = lowestFreeName("Untitled", [
      ...records.map((record) => record.name),
      ...this.tabs
        .get()
        .filter((tab) => !isReadOnlyTab(tab))
        .map((tab) => tab.title),
    ]);
    if (backend !== undefined && !this.backends.get().includes(backend))
      throw new Error("The machine is no longer connected");
    const prepared = await this.prepareDocumentOpen(
      emptyWorkflowJson(),
      title,
      backend,
    );
    if (!prepared.ok)
      throw new Error("internal empty workflow did not validate");
    if (
      this.disposed ||
      activeProjectId() !== project ||
      intent !== this.workflowOpenIntent
    )
      throw new Error("The workspace changed while creating the workflow");
    this.workflowTitleAllocations.set(prepared.document.lineage, {
      base: "Untitled",
      unavailable: records.map((record) => record.name),
    });
    try {
      const tab = await prepared.publish(backend);
      await this.workspaceOperationSubmission;
      const current = this.tabs
        .get()
        .find((candidate) => candidate.id === tab.id);
      if (!current)
        throw new Error("The workflow was closed while creating it");
      return current;
    } finally {
      this.workflowTitleAllocations.delete(prepared.document.lineage);
    }
  }

  // -- Collaboration (shared sessions; docs/collaboration.md) ---------------

  /**
   * Shared Boards use their owning backend, never a fallback server. Other
   * tabs prefer their dinkster backend, else the first dinkster backend. The surface
   * is native-only (v1 servers have no session routes), so undefined means
   * "collaboration unavailable", which the panel says in words.
   */
  collabBackend(): Backend | undefined {
    const board = this.boards.entries
      .get()
      .find((entry) => `page:board:${entry.id}` === this.activeTabId.get());
    if (board)
      return this.backends
        .get()
        .find(
          (backend) =>
            backend.baseUrl === board.baseUrl &&
            backend.protocol === "dinkster",
        );
    const active = this.activeTab();
    const preferred =
      active !== undefined ? this.backendForTab(active) : undefined;
    if (preferred?.protocol === "dinkster") return preferred;
    return this.backends.get().find((b) => b.protocol === "dinkster");
  }

  collabFor(tabId: string): CollabTabState | undefined {
    return this.collabTabs.get().get(tabId);
  }

  /** Joinable workflows and, when enabled, this project's Boards. */
  async listCollabSessions(
    kind?: "workflow" | "board",
  ): Promise<readonly CollabSessionDescriptor[]> {
    const backend = this.collabBackend();
    if (backend === undefined) return [];
    if (kind === "workflow") {
      return (
        await this.collabTransport.list(backend.baseUrl, COLLAB_SCOPE)
      ).filter(
        (descriptor) => (descriptor.documentKind ?? "workflow") === "workflow",
      );
    }
    if (kind === "board") {
      return this.settings.get<boolean>("features.board.enabled")
        ? this.boards.discover()
        : [];
    }
    const [workflows, boards] = await Promise.all([
      this.listCollabSessions("workflow"),
      this.listCollabSessions("board"),
    ]);
    return [...workflows, ...boards];
  }

  /**
   * Publish the active tab's document as a new shared session and swap the
   * tab onto a SharedDocumentSession joined to it. Collab actions return an
   * error message instead of throwing: the collab panel renders it inline,
   * and a failed share must leave the local tab exactly as it was.
   */
  async shareActiveTab(): Promise<string | undefined> {
    const tab = this.activeTab();
    if (tab === undefined || isReadOnlyTab(tab))
      return "only a live workflow tab can be shared";
    if (this.collabTabs.get().has(tab.id))
      return "this tab is already in a shared session";
    const backend = this.collabBackend();
    if (backend === undefined)
      return "no Dinkster backend connected (collaboration is native-only)";
    const key = `share:${tab.id}`;
    if (this.collabPending.has(key)) return "this tab is already being shared";
    this.collabPending.add(key);
    invalidatePageReads(backend.connection);
    try {
      // The snapshot is the document at THIS revision; adoption re-verifies
      // both (expect below) so edits/closure during the awaits can never be
      // silently overwritten by the stale snapshot.
      const expect = { store: tab.store, revision: tab.store.revision };
      const snapshot = tab.store.doc;
      if (
        !this.tabs.get().includes(tab) ||
        tab.store !== expect.store ||
        tab.store.revision !== expect.revision ||
        tab.store.doc !== snapshot ||
        this.collabBackend() !== backend
      )
        throw new Error("Workflow changed during publication admission");
      const descriptor = await this.collabTransport.create(backend.baseUrl, {
        scope: COLLAB_SCOPE,
        documentId: snapshot.lineage,
        snapshot,
        title: tab.title,
      });
      try {
        await this.adoptCollabSession(descriptor, backend.baseUrl, tab.title, {
          expect,
        });
        return undefined;
      } catch (e) {
        // The server session was created but nobody adopted it: it must not
        // linger in the discovery list. Best-effort - a failed DELETE leaves
        // an empty session the backend's retention rules own.
        await this.collabTransport
          .end(backend.baseUrl, descriptor.sessionId)
          .catch(() => undefined);
        throw e;
      }
    } catch (e) {
      return failureMessage(e, "The workflow could not be shared.");
    } finally {
      invalidatePageReads(backend.connection);
      this.collabPending.delete(key);
    }
  }

  /**
   * Join a discovered session. A tab already joined to it is focused instead
   * of joined twice (one membership per session per app).
   */
  async joinCollabSession(
    sessionId: string,
    documentKind: "workflow" | "board" = "workflow",
  ): Promise<string | undefined> {
    if (documentKind === "board") {
      if (!this.settings.get<boolean>("features.board.enabled"))
        return "Boards are disabled";
      const currentOpen = this.beginDocumentOpen();
      const stillWanted = () =>
        currentOpen() && this.settings.get<boolean>("features.board.enabled");
      try {
        const entry = await this.boards.join(sessionId, stillWanted);
        if (!stillWanted()) return "Board join was superseded";
        this.pages.open(`board:${entry.id}`);
        return undefined;
      } catch (error) {
        return failureMessage(error, "The board session could not be joined.");
      }
    }
    const existing = [...this.collabTabs.get().entries()].find(
      ([, s]) => s.descriptor.sessionId === sessionId,
    );
    if (existing !== undefined) {
      this.activeTabId.set(existing[0]);
      return undefined;
    }
    const backend = this.collabBackend();
    if (backend === undefined)
      return "no Dinkster backend connected (collaboration is native-only)";
    const key = `join:${sessionId}`;
    if (this.collabPending.has(key))
      return "joining this session is already in progress";
    this.collabPending.add(key);
    try {
      const descriptor = await this.collabTransport.get(
        backend.baseUrl,
        sessionId,
      );
      if (descriptor === undefined) return "that session no longer exists";
      await this.adoptCollabSession(
        descriptor,
        backend.baseUrl,
        descriptor.title ?? "Workflow",
      );
      return undefined;
    } catch (e) {
      return failureMessage(e, "The shared session could not be joined.");
    } finally {
      this.collabPending.delete(key);
    }
  }

  /**
   * Leave a shared session, keeping the CURRENT document as an ordinary
   * local tab (same id/position; drill-in preserved). The server session
   * lives on for other participants.
   *
   * Leaving establishes a FRESH history baseline (canUndo false): shared
   * history interleaves other actors' ops, so replaying pre-leave inverses
   * against the departed document is not meaningful. Deliberate, tested
   * (collab.test.ts), and documented in docs/collaboration.md.
   */
  leaveCollabSession(tabId: string): void {
    const entry = this.collabTabs.get().get(tabId);
    if (entry === undefined) return;
    const tab = this.tabs.get().find((t) => t.id === tabId);
    this.dropCollabFor(tabId);
    if (tab === undefined) return;
    const local = this.makeTab(
      entry.session.doc,
      tab.title,
      undefined,
      tab.editorKind,
    );
    // The session's doc is the stack's document: every drilled graph exists.
    local.graphStack.set(tab.graphStack.get());
    local.instancePath.set(tab.instancePath.get());
    this.tabs.update((tabs) => tabs.map((t) => (t.id === tabId ? local : t)));
  }

  /** DELETE the server session for every participant, then fall back local. */
  async endCollabSession(tabId: string): Promise<string | undefined> {
    const entry = this.collabTabs.get().get(tabId);
    if (entry === undefined) return "this tab is not in a shared session";
    const connection = this.backends
      .get()
      .find((backend) => backend.baseUrl === entry.baseUrl)?.connection;
    if (connection) invalidatePageReads(connection);
    try {
      await this.collabTransport.end(entry.baseUrl, entry.descriptor.sessionId);
    } catch (e) {
      return failureMessage(e, "The shared session could not be ended.");
    } finally {
      if (connection) invalidatePageReads(connection);
    }
    // Only downgrade the membership DELETE targeted: if the tab left and
    // joined another session while the DELETE was in flight, this stale
    // completion must not tear the new membership down.
    if (this.collabTabs.get().get(tabId) === entry)
      this.leaveCollabSession(tabId);
    return undefined;
  }

  /**
   * Stand a joined SharedDocumentSession up as a tab. The tab id is the
   * snapshot document's lineage, so this follows openDocument's same-lineage
   * replacement pattern: the sharer's own tab is replaced IN PLACE (view
   * state ownership keys survive; WeakMap caches die with the old Tab), a
   * joiner gets a fresh tab. Conflicts and session errors land in the
   * Problems panel under the tab's owner id.
   */
  private async adoptCollabSession(
    descriptor: CollabSessionDescriptor,
    baseUrl: string,
    title: string,
    opts?: {
      /**
       * Share-path guard: adoption commits only if the tab being shared still
       * exists with this store or its authority continuation, unchanged at
       * this exact revision. Edits or a close/replace performed while
       * create+connect were in flight would
       * otherwise be silently overwritten by the snapshot captured at share
       * time. Joins pass no expectation: a joiner takes the session's document
       * as truth by definition.
       */
      readonly expect?: {
        readonly store: DocumentSession;
        readonly revision: number;
      };
      /**
       * Rejoin guard: adoption commits only while the restored tab's exact
       * DocumentSession still owns its id - a tab the user closed or
       * replaced during the in-flight probe/connect must never be
       * resurrected. The token is the STORE, not the Tab object: editor-kind
       * switches replace the Tab while keeping the store, and must not
       * cancel a valid rejoin. No revision check either: for a rejoin the
       * SERVER's document is truth by policy, local edits included.
       */
      readonly requireStore?: DocumentSession;
      /** false = adopt without stealing focus (reload rejoin). Default true. */
      readonly activate?: boolean;
      readonly stillWanted?: () => boolean;
    },
  ): Promise<void> {
    const expect = opts?.expect;
    const actorId =
      this.collabTransport.bindActor === undefined
        ? this.collabActorId
        : await this.collabTransport.bindActor(
            baseUrl,
            descriptor.sessionId,
            this.collabActorId,
          );
    this.collabActorId = actorId;
    const connection = this.collabTransport.connect({
      baseUrl,
      sessionId: descriptor.sessionId,
      actorId,
    });
    // The Problems owner (= lineage) is known only after the snapshot loads;
    // the sinks read it lazily. Nothing can fire before it is set: conflicts
    // and errors need ingress, which needs the session to exist.
    let owner: string | undefined;
    const report = (d: Diagnostic) =>
      this.reportProblems(owner ?? GLOBAL_PROBLEMS_OWNER, [d]);
    const sessionRegistry = (): SchemaRegistry | undefined => {
      const tab = this.tabs
        .get()
        .find(
          (candidate) =>
            !isReadOnlyTab(candidate) && candidate.store.doc.lineage === owner,
        );
      return tab
        ? (this.registryForTab(tab) ?? this.keptRegistryForTab(tab))
        : undefined;
    };
    const sessionResolver = this.resolverWithVirtualNodes(
      Object.defineProperty(
        Object.assign((type: string) => sessionRegistry()?.resolve(type), {
          typeAcceptance: () => sessionRegistry()?.resolve.typeAcceptance?.(),
          forEditorRole: (role: string) =>
            sessionRegistry()?.resolve.forEditorRole?.(role),
        }),
        "typeDisplayNames",
        { get: () => sessionRegistry()?.typeDisplayNames },
      ),
    );
    let session: SharedDocumentSession;
    try {
      session = await connectSharedSession(
        connection,
        coreCommandRegistry([], sessionResolver),
        {
          actorId,
          schemaResolverFor: (currentDoc) =>
            documentResolver(currentDoc, sessionResolver),
          ...this.geometryResolvers(sessionResolver),
          onConflict: (conflict: SessionConflict) =>
            report(
              conflict.during === "refused"
                ? conflict.diagnostics[0]!
                : diag(
                    "warning",
                    "collab",
                    `collab.conflict.${conflict.during}`,
                    `${conflict.invocation.command}: a concurrent edit makes this change inapplicable`,
                    { data: { diagnostics: conflict.diagnostics } },
                  ),
            ),
          onError: (message: string) =>
            report(diag("error", "collab", "collab.session", message)),
        },
      );
      owner = session.doc.lineage;
      // The HTTP descriptor establishes a head even before the socket announces it.
      await session.settle(descriptor.revision);
    } catch (e) {
      connection.close(); // a failed join must not leak a retrying socket
      throw e;
    }
    if (session.status.get() === "closed" || session.status.get() === "error") {
      // The session ended during the join itself (a session_closed frame
      // buffered by the transport replays synchronously at subscription):
      // never stand a dead session up as a membership.
      const ended = session.status.get() === "closed";
      session.close();
      if (ended) throw new CollabSessionEndedDuringJoinError();
      throw new Error(
        "The shared session could not be opened; the existing tabs were kept",
      );
    }
    if (
      opts?.stillWanted !== undefined &&
      (!opts.stillWanted() || owner !== descriptor.documentId)
    ) {
      session.close();
      throw new Error("The workflow destination changed while opening");
    }
    let prior = this.tabs
      .get()
      .find((t) => t.id === owner && !isReadOnlyTab(t));
    if (
      expect !== undefined &&
      (prior === undefined ||
        this.liveTabContinuing(expect.store) !== prior ||
        expect.store.revision !== expect.revision ||
        prior.store.revision !== expect.revision ||
        JSON.stringify(prior.store.doc) !== JSON.stringify(expect.store.doc))
    ) {
      session.close();
      throw new Error(
        prior === undefined
          ? "the workflow was closed while sharing was being set up"
          : "the workflow changed while sharing was being set up; share it again",
      );
    }
    if (
      opts?.requireStore !== undefined &&
      prior?.store !== opts.requireStore
    ) {
      session.close();
      throw new CollabRejoinTabGoneError();
    }
    const preservesHistory =
      expect !== undefined &&
      prior !== undefined &&
      JSON.stringify(session.doc) === JSON.stringify(prior.store.doc);
    if (preservesHistory) {
      session.adoptHistory(prior.store.historySnapshot());
      const kept = this.keptNumberFixes.get(prior.store);
      if (kept !== undefined) this.keptNumberFixes.set(session, new Map(kept));
    }
    const backend = this.backends
      .get()
      .find(
        (entry) => entry.baseUrl === baseUrl && entry.protocol === "dinkster",
      );
    if (backend === undefined || this.disposed) {
      session.close();
      throw new Error("Shared workflow machine is unavailable");
    }
    this.dropCollabFor(owner); // re-adopting over a shared tab closes the old session
    if (prior !== undefined) {
      this.reconcileDocumentPersistenceRevision(
        owner,
        prior.store.doc,
        session.doc,
      );
    }
    const tab = this.makeTab(
      session.doc,
      title,
      undefined,
      prior?.editorKind ?? GRAPH_EDITOR_KIND,
      session,
    );
    if (
      prior !== undefined &&
      prior.graphStack.get().every((g) => session.doc.graphs[g] !== undefined)
    ) {
      tab.graphStack.set(prior.graphStack.get());
      tab.instancePath.set(prior.instancePath.get());
    }
    this.replaceProblems(tab.id, []);
    this.markTabDirty(tab); // shared edits are library-unpersisted work
    this.followLatestExecution(tab.id);
    this.releaseFrozenPin(tab.id); // a displaced frozen view drops its pin
    this.tabTargets.update((targets) =>
      new Map(targets).set(tab.id, backend.id),
    );
    this.tabs.update((tabs) =>
      tabs.some((t) => t.id === tab.id)
        ? tabs.map((t) => (t.id === tab.id ? tab : t))
        : [...tabs, tab],
    );
    if (opts?.activate !== false) this.activeTabId.set(tab.id);
    const presence = new PresenceChannel(session, actorId);
    // A session that ends REMOTELY (session_closed, terminal error) never
    // passes through dropCollabFor's explicit dispose, which would leave the
    // channel's timers and listener running against a dead membership - so
    // the channel's lifetime is tied to the status signal here. dispose() is
    // idempotent; the explicit leave/close paths are unaffected.
    const unwatch = session.status.subscribe((status) => {
      if (status === "closed" || status === "error") {
        unwatch();
        presence.dispose();
        // A session that settles closed REMOTELY (session_closed) falls
        // back local as in leave (docs/collaboration.md). The membership
        // guard distinguishes remote closure from the explicit leave/end
        // path, where dropCollabFor removes the entry BEFORE closing the
        // session. A terminal ERROR keeps the membership: the red status
        // stays visible and the user chooses when to leave.
        if (
          status === "closed" &&
          this.collabTabs.get().get(tab.id)?.session === session
        ) {
          this.leaveCollabSession(tab.id);
        }
      }
    });
    const status = session.status.get(); // subscribe is not called on subscribe
    if (status === "closed" || status === "error") {
      unwatch();
      presence.dispose();
    }
    this.collabTabs.update((m) =>
      new Map(m).set(tab.id, { descriptor, baseUrl, session, presence }),
    );
    this.persistCollabMemberships();
    connection.onEvent((event) => {
      if (event.kind === "denial") void session.settle().catch(() => {});
    });
    if (connection.denial !== undefined) void session.settle().catch(() => {});
  }

  /** Close and forget a tab's shared session (tab close/replace/leave). */
  private dropCollabFor(tabId: string): void {
    // An explicit close/replace/leave of the tab is a definite outcome for a
    // membership whose rejoin is still pending on this document: without
    // this, a transiently-failed record would outlive the user closing the
    // tab and resurrect it on a later reload.
    let pendingDropped = false;
    for (const [key, record] of this.collabRejoinPending) {
      if (record.documentId === tabId) {
        this.collabRejoinPending.delete(key);
        pendingDropped = true;
      }
    }
    const entry = this.collabTabs.get().get(tabId);
    if (entry === undefined) {
      if (pendingDropped) this.persistCollabMemberships();
      return;
    }
    const connection = this.backends
      .get()
      .find((backend) => backend.baseUrl === entry.baseUrl)?.connection;
    if (connection) invalidatePageReads(connection);
    // Membership leaves the map BEFORE the session closes: closing flips
    // the status signal, and the remote-closure watcher (adoptCollabSession)
    // falls back local only while the membership is still current - removal
    // first is what distinguishes this explicit path from a remote close.
    this.collabTabs.update((m) => {
      const next = new Map(m);
      next.delete(tabId);
      return next;
    });
    entry.presence.dispose(); // before close: the gone frame needs the live WS
    entry.session.close(); // closes the transport connection too
    this.persistCollabMemberships();
  }

  /**
   * Mirror the LIVE memberships into storage, derived from collabTabs (the
   * single source of membership truth) at both mutation throats. Records
   * whose startup rejoin failed transiently ride along untouched - the
   * session may still exist, so its record must survive adopt/drop churn in
   * this session for a later reload to retry (a live adoption of the same
   * session supersedes its pending record).
   */
  private persistCollabMemberships(): void {
    const live = [...this.collabTabs.get().entries()].map(([tabId, entry]) => ({
      sessionId: entry.descriptor.sessionId,
      baseUrl: entry.baseUrl,
      documentId: entry.descriptor.documentId,
      title:
        this.tabs.get().find((t) => t.id === tabId)?.title ??
        entry.descriptor.documentId,
    }));
    const liveKeys = new Set(
      live.map((r) => collabMembershipKey(r.baseUrl, r.sessionId)),
    );
    savePersistedCollabMemberships([
      ...live,
      ...[...this.collabRejoinPending.entries()]
        .filter(([key]) => !liveKeys.has(key))
        .map(([, r]) => r),
    ]);
  }

  /**
   * Reload rejoin (start()): probe each persisted membership and re-adopt
   * the live ones INTO their restored tabs. A membership belongs to the tab
   * the reload restored (same lineage id = record.documentId); rejoin never
   * appends a fresh tab, and adoption commits only while that exact restored
   * Tab still stands - one the user closes or replaces during the in-flight
   * probe/connect must never be resurrected (requireTab). The restored tab
   * is replaced in place with the shared session's document: the SERVER's
   * state is truth for a shared tab.
   *
   * Outcomes per record: adopted (record now lives as a live membership); no
   * restored tab, 404 probe, or tab closed mid-rejoin (definite - the record
   * dies); transient failure (backend down, network - the record rides in
   * collabRejoinPending for the next reload to retry, and dies if its tab is
   * explicitly closed first; see dropCollabFor).
   *
   * Public for tests (start() wires real backend connections); safe to call
   * again - concurrent calls single-flight per membership, and a session an
   * earlier call already joined is skipped.
   */
  async rejoinCollabSessions(): Promise<void> {
    const persisted = loadPersistedCollabMemberships();
    if (persisted.length === 0) return;
    await Promise.all(
      persisted.map(async (record) => {
        const key = collabMembershipKey(record.baseUrl, record.sessionId);
        const flight = `rejoin:${key}`;
        if (this.collabPending.has(flight)) return; // already being rejoined
        this.collabPending.add(flight);
        let restored: Tab | undefined;
        try {
          if (
            [...this.collabTabs.get().values()].some(
              (e) =>
                e.baseUrl === record.baseUrl &&
                e.descriptor.sessionId === record.sessionId,
            )
          ) {
            this.collabRejoinPending.delete(key); // already live: nothing pending
            return;
          }
          restored = this.tabs
            .get()
            .find((t) => t.id === record.documentId && !isReadOnlyTab(t));
          if (restored === undefined) {
            this.collabRejoinPending.delete(key); // its tab was not restored: record dies
            return;
          }
          // Unresolved counts as pending FROM HERE: any persist that runs while
          // the probe/connect is in flight (another membership adopting, an
          // unrelated tab closing, even a crash before this settles) must keep
          // writing this record - it has no live entry yet to represent it.
          this.collabRejoinPending.set(key, record);
          const descriptor = await this.collabTransport.get(
            record.baseUrl,
            record.sessionId,
          );
          if (descriptor === undefined) {
            this.collabRejoinPending.delete(key); // session gone (404): record dies
            return;
          }
          // Rejoin must not steal focus: the reload restored the user's active
          // tab, and adoption of a background membership must leave it active.
          await this.adoptCollabSession(
            descriptor,
            record.baseUrl,
            record.title,
            {
              requireStore: restored.store,
              activate: false,
            },
          );
          this.collabRejoinPending.delete(key);
        } catch (e) {
          // Transient failures keep the record for the next reload - but only
          // while the restored store still owns the document. A tab closed or
          // replaced during the flight is a definite outcome regardless of how
          // the flight itself ended.
          const current = this.tabs
            .get()
            .find((t) => t.id === record.documentId && !isReadOnlyTab(t));
          if (
            e instanceof CollabRejoinTabGoneError ||
            e instanceof CollabSessionEndedDuringJoinError ||
            current?.store !== restored?.store
          ) {
            this.collabRejoinPending.delete(key);
          }
        } finally {
          this.collabPending.delete(flight);
        }
      }),
    );
    this.persistCollabMemberships(); // drops dead records, keeps pending ones
  }

  private dropTabTarget(tabId: string): void {
    if (!this.tabTargets.get().has(tabId)) return;
    this.tabTargets.update((m) => {
      const next = new Map(m);
      next.delete(tabId);
      return next;
    });
  }

  activeTab(): Tab | undefined {
    return this.tabs.get().find((t) => t.id === this.activeTabId.get());
  }

  /** Toasts own their visible lifetime, including pointer and keyboard holds. */
  showTransientStatus(
    message: string,
    options: Omit<ProductToastNotification, "message"> = {},
    replace?: string,
  ): string {
    const notification = {
      ...options,
      id: replace ?? `status:${++this.toastSequence}`,
      message,
    };
    this.toastNotifications.update((items) =>
      items.some((item) => item.id === notification.id)
        ? items.map((item) =>
            item.id === notification.id ? notification : item,
          )
        : [...items, notification],
    );
    return notification.id;
  }

  /**
   * Open a workflow document as a new tab (runs the full load/migration
   * pipeline; legacy litegraph workflows are translated - never kept - via
   * the current schema registry) and activate it. Returns load diagnostics
   * on failure; on success, non-fatal translation warnings land in the
   * problems panel for review.
   */
  async openDocument(
    json: unknown,
    title: string,
    importVia?: Backend,
    forkOnCollision = false,
    originalPrompt?: JsonObject,
  ): Promise<readonly Diagnostic[]> {
    const stillWanted = this.beginDocumentOpen();
    const prepared = await this.prepareDocumentOpen(
      json,
      title,
      importVia,
      forkOnCollision,
      originalPrompt,
      stillWanted,
    );
    if (!prepared.ok) return prepared.diagnostics;
    const backend = importVia ?? this.backends.get()[0]!;
    const opened = await this.publishOpenedDocument(
      prepared,
      backend,
      stillWanted,
      null,
      false,
    );
    return opened
      ? []
      : [
          diag(
            "error",
            "import",
            "workflow.open.changed",
            "The workspace changed while opening the workflow; the existing tabs were kept.",
          ),
        ];
  }

  /** Preserve a stopped session as a new, acknowledged workspace document. */
  async recoverWorkflow(tabId: string): Promise<boolean> {
    const source = this.tabs.get().find((tab) => tab.id === tabId);
    if (
      !source ||
      !("status" in source.store) ||
      !["error", "closed"].includes(
        (source.store as SharedDocumentSession).status.get(),
      )
    )
      return false;
    const title = lowestFreeName(
      t("shell.workflow.copyTitle", { title: source.title }),
      this.tabs.get().map((tab) => tab.title),
    );
    const generation = this.workspaceAuthorityGeneration;
    const project = activeProjectId();
    const backend = this.backendForTab(source);
    const stillWanted = this.beginDocumentOpen();
    const prepared = await this.prepareDocumentOpen(
      source.store.doc,
      title,
      backend,
      true,
    );
    if (!prepared.ok) return false;
    const recovered = await this.publishOpenedDocument(
      prepared,
      backend,
      stillWanted,
      backend,
    );
    if (!recovered) return false;
    // A workflow window may close as soon as this returns. Its new tab must
    // reach the authority before that close tears down the submitting port.
    await this.workspaceOperationSubmission;
    if (
      this.disposed ||
      activeProjectId() !== project ||
      generation !== this.workspaceAuthorityGeneration ||
      this.workspaceUnacknowledgedTabAdditions.has(recovered.id) ||
      !this.tabs.get().some((tab) => tab.id === recovered.id)
    )
      return false;
    this.flushPersistTabs();
    return true;
  }

  beginDocumentOpen(): () => boolean {
    this.cancelPendingDocumentOpen?.();
    const intent = ++this.workflowOpenIntent;
    const tabs = this.tabs.get();
    const sessions = tabs.map((tab) => ({
      tab,
      revision: tab.store.revision,
      document: tab.store.doc,
      target: this.backendForTab(tab),
    }));
    return () =>
      !this.disposed &&
      intent === this.workflowOpenIntent &&
      this.tabs.get().length === tabs.length &&
      sessions.every(({ tab, revision, document, target }, index) => {
        const current = this.tabs.get()[index]!;
        if (
          tab.store.revision !== revision ||
          tab.store.doc !== document ||
          this.backendForTab(current) !== target
        )
          return false;
        if (current === tab) return true;
        // Authority promotion can replace an unchanged session while an open awaits ownership.
        return (
          current === this.liveTabContinuing(tab.store) &&
          current.title === tab.title &&
          current.editorKind === tab.editorKind &&
          current.store.revision === revision &&
          canonicalJson(current.store.doc) === canonicalJson(document)
        );
      });
  }

  private async openDocumentOnBackend(
    json: unknown,
    title: string,
    backend: Backend,
    stillWanted: () => boolean,
    forkOnCollision = false,
    originalPrompt?: JsonObject,
    target: Backend | null = backend,
  ): Promise<Tab | undefined> {
    if (this.disposed || !stillWanted()) return undefined;
    const prepared = await this.prepareDocumentOpen(
      json,
      title,
      backend,
      forkOnCollision,
      originalPrompt,
      stillWanted,
    );
    if (!prepared.ok) throw new Error("invalid workflow document");
    return this.publishOpenedDocument(prepared, backend, stillWanted, target);
  }

  private async publishOpenedDocument(
    prepared: Extract<
      Awaited<ReturnType<AppState["prepareDocumentOpen"]>>,
      { readonly ok: true }
    >,
    backend: Backend,
    stillWanted: () => boolean,
    target: Backend | null,
    awaitPromotion = true,
    replaceFrozen?: Tab,
  ): Promise<Tab | undefined> {
    const destination = target ?? this.backends.get()[0]!;
    if (
      this.disposed ||
      !stillWanted() ||
      !this.backends.get().includes(backend) ||
      !this.backends.get().includes(destination)
    )
      return undefined;
    const publishing = prepared.publish(target ?? undefined, replaceFrozen);
    const intent = this.workflowOpenIntent;
    const tab = await publishing;
    if (
      this.disposed ||
      intent !== this.workflowOpenIntent ||
      this.liveTabContinuing(tab.store) === undefined
    )
      return undefined;
    if (!awaitPromotion) return tab;
    if (this.workspaceAuthorityEnabled)
      await this.startWorkspaceTabPromotion(tab);
    if (
      this.disposed ||
      intent !== this.workflowOpenIntent ||
      !this.backends.get().includes(destination)
    )
      return undefined;
    const current = this.liveTabContinuing(tab.store);
    return current && this.backendForTab(current) === destination
      ? current
      : undefined;
  }

  private waitForImportCatalog(
    backend: Backend,
    stillWanted: () => boolean,
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const subscriptions: (() => void)[] = [];
      const finish = (ready: boolean): void => {
        subscriptions.forEach((unsubscribe) => unsubscribe());
        if (this.cancelPendingDocumentOpen === cancel)
          this.cancelPendingDocumentOpen = undefined;
        resolve(ready);
      };
      const cancel = (): void => finish(false);
      const check = (): void => {
        if (
          this.disposed ||
          !stillWanted() ||
          !this.backends.get().includes(backend)
        )
          finish(false);
        else if (!this.backendCatalogPending(backend)) finish(true);
      };
      this.cancelPendingDocumentOpen?.();
      this.cancelPendingDocumentOpen = cancel;
      subscriptions.push(
        this.backendsTick.subscribe(check),
        this.backends.subscribe(check),
        this.tabs.subscribe(check),
        this.tabTargets.subscribe(check),
        ...this.tabs.get().map((tab) => tab.store.document.subscribe(check)),
      );
      check();
    });
  }

  private async prepareDocumentOpen(
    json: unknown,
    title: string,
    importVia?: Backend,
    forkOnCollision = false,
    originalPrompt?: JsonObject,
    stillWanted: () => boolean = () => !this.disposed,
  ): Promise<
    | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] }
    | {
        readonly ok: true;
        readonly document: WorkflowDocument;
        readonly publish: (
          target?: Backend,
          replaceFrozen?: Tab,
        ) => Promise<Tab>;
      }
  > {
    const legacy = detectFormat(json) === "litegraph-workflow";
    const digestHints = legacy ? legacyAssetDigestHints(json) : [];
    // A legacy document is translated through the schemas of the backend it
    // is INTENDED for: callers that fetched it from a specific backend pass
    // that backend (library/template/run opens); a local file import falls
    // back to the active tab's backend, then the default.
    const active = this.activeTab();
    const importBackend = legacy
      ? (importVia ??
        (active !== undefined
          ? this.backendForTab(active)
          : this.backends.get()[0]))
      : undefined;
    if (
      importBackend &&
      !(await this.waitForImportCatalog(importBackend, stillWanted))
    ) {
      return { ok: false, diagnostics: [] };
    }
    const importRegistry = importBackend?.registry.get();
    const legacyLoaded = legacy
      ? await this.importLegacy(
          json,
          importRegistry,
          importBackend?.comfyTranslations.get(),
          importBackend?.comfyTranslationsUnavailable.get(),
          importBackend,
        )
      : undefined;
    const loaded = legacyLoaded ?? loadDocument(json);
    if (!loaded.document) {
      // No tab exists to own a failed load; the errors are app-scoped
      // operation feedback (visible regardless of the active canvas).
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, loaded.diagnostics);
      return { ok: false, diagnostics: loaded.diagnostics };
    }
    let document = loaded.document;
    if (originalPrompt !== undefined) {
      const retained = loadDocument({
        ...document,
        ext: { ...document.ext, "importer.comfyPrompt": originalPrompt },
      });
      if (!retained.document) {
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, retained.diagnostics);
        return { ok: false, diagnostics: retained.diagnostics };
      }
      if (!workspaceRecord(retained.document.ext?.["importer.comfyPrompt"])) {
        const diagnostics = [
          diag(
            "error",
            "import",
            "import.prompt.invalid",
            "original PNG prompt must be a JSON object",
          ),
        ];
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, diagnostics);
        return { ok: false, diagnostics };
      }
      document = retained.document;
    }
    if (
      forkOnCollision &&
      this.tabs
        .get()
        .some((tab) => !isReadOnlyTab(tab) && tab.id === document.lineage)
    ) {
      let lineage: LineageId;
      do
        lineage = asLineageId(
          `${document.lineage}-import-${Date.now()}-${++newWorkflowOrdinal}`,
        );
      while (this.tabs.get().some((tab) => tab.id === lineage));
      document = { ...document, lineage };
    }
    return {
      ok: true,
      document,
      publish: async (target, replaceFrozen) => {
        const replacesExisting = this.tabs
          .get()
          .some(
            (candidate) =>
              !isReadOnlyTab(candidate) && candidate.id === document.lineage,
          );
        if (replacesExisting) {
          this.markDocumentPersistenceDirty(document.lineage);
        }
        const created = this.makeTab(
          document,
          title,
          undefined,
          GRAPH_EDITOR_KIND,
          undefined,
          importRegistry,
        );
        const tab = replaceFrozen
          ? { ...created, replacesFrozenTabId: replaceFrozen.id }
          : created;
        if (replaceFrozen) {
          tab.graphStack.set(replaceFrozen.graphStack.get());
          tab.instancePath.set(replaceFrozen.instancePath.get());
        }
        if (replacesExisting) this.workspaceReplacements.add(tab);
        this.clearAdjustmentNotice(tab.id);
        // Load/translation warnings belong to the tab they describe: a
        // same-lineage replacement swaps them out; other tabs keep theirs.
        this.replaceProblems(tab.id, loaded.diagnostics);
        this.followLatestExecution(tab.id); // a replaced document starts unpinned
        this.dropTabTarget(tab.id); // ... and untargeted
        this.libraryLinks.delete(tab.id); // ... and unlinked (openFromLibrary relinks)
        this.setSavedWorkflow(tab.id, { token: uuidv4() });
        this.markTabDirty(tab);
        this.dropCollabFor(tab.id); // a replaced shared tab leaves its session
        this.releaseFrozenPin(tab.id); // a displaced frozen view drops its pin
        // Session-keyed caches (sourceDocCache etc.) die with the replaced Tab.
        if (target !== undefined)
          this.tabTargets.update((targets) =>
            new Map(targets).set(tab.id, target.id),
          );
        if (legacy)
          this.pendingImports.update(
            (pending) => new Set([...pending, tab.store]),
          );
        if (legacy && Array.isArray(document.ext?.[INCOMPLETE_IMPORT_EXT_KEY]))
          this.incompleteImportSessions.add(tab.store);
        batch(() => {
          if (replaceFrozen) {
            const ids = this.pages.tabs().map((candidate) => candidate.id);
            const layout = repairEditorLayout(
              this.editorSplits.layout.get(),
              ids,
            );
            const group = layoutGroups(layout.root).find((candidate) =>
              candidate.tabIds.includes(replaceFrozen.id),
            )!;
            const withCopy = repairEditorLayout(layout, [...ids, tab.id]);
            this.releaseFrozenPin(replaceFrozen.id);
            this.cleanupClosedTab(replaceFrozen.id);
            this.pages.setTabs(
              this.pages
                .tabs()
                .map((candidate) =>
                  candidate === replaceFrozen ? tab : candidate,
                ),
            );
            this.editorSplits.layout.set(
              repairEditorLayout(
                moveTabToGroup(
                  withCopy,
                  tab.id,
                  group.id,
                  group.tabIds.indexOf(replaceFrozen.id),
                ),
                ids.map((id) => (id === replaceFrozen.id ? tab.id : id)),
              ),
            );
          } else
            this.tabs.update((tabs) =>
              replacesExisting
                ? tabs.map((candidate) =>
                    candidate.id === tab.id ? tab : candidate,
                  )
                : [...tabs, tab],
            );
          this.activeTabId.set(tab.id);
        });
        if (legacyLoaded?.replacements?.length) {
          const replacements = legacyLoaded.replacements;
          const paths = firstOccurrencePaths(tab.store.doc);
          const adjustments = new Map<string, Adjustment>();
          for (const item of replacements) {
            const key = JSON.stringify([item.graphId, item.nodeId]);
            const previous = adjustments.get(key);
            const instancePath = paths.get(item.graphId);
            adjustments.set(key, {
              kind: "replaced",
              graphId: item.graphId,
              nodeId: item.nodeId,
              node: item.nodeName,
              count: 1,
              details: [
                ...new Set([...(previous?.details ?? []), ...item.warnings]),
              ],
              ...(instancePath === undefined
                ? {}
                : {
                    anchor: {
                      occurrence: { instancePath, node: asNodeId(item.nodeId) },
                    },
                  }),
            });
          }
          // Import finishes snapshots and helper placement after replacement. Record
          // Undo against that final document so Redo restores the placed helpers.
          const undo = createTransactionBuilder(tab.store.doc);
          const inverse = [...replacements]
            .reverse()
            .flatMap((item) => item.record.inverse);
          for (const op of replayHistoryOps(tab.store.doc, inverse).applied) {
            if (op.op === "remove") undo.remove(op.path);
            else if (op.op === "add" && typeof op.path.at(-1) === "number")
              undo.insert(op.path, op.value);
            else undo.set(op.path, op.value);
          }
          const record = undo.result();
          this.reportAdjustments(
            tab,
            { forward: record.inverse, inverse: record.forward },
            [...adjustments.values()],
          );
        }
        try {
          if (legacy)
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (this.disposed || this.liveTabContinuing(tab.store) === undefined)
            return tab;
          this.schemaDiagnosticsPending.add(tab.id);
          this.legacyBooleanPending.add(tab.id);
          await this.drainLegacyBooleans();
          const diagnostics = this.drainSchemaDiagnostics(
            legacy
              ? () => new Promise((resolve) => setTimeout(resolve, 0))
              : undefined,
          );
          if (legacy) await diagnostics;
        } finally {
          if (legacy) {
            this.pendingImports.update(
              (pending) =>
                new Set([...pending].filter((store) => store !== tab.store)),
            );
            this.schedulePersistTabs();
          }
        }
        const current = this.liveTabContinuing(tab.store);
        if (this.disposed || current === undefined) return tab;
        this.clearRestoredRecoveryProblem(current.id, true);
        if (legacy && importBackend?.protocol === "dinkster")
          void this.resolveImportedAssets(current, importBackend, digestHints);
        const needsBackend = importVia ?? this.backendForTab(tab);
        if (
          needsBackend.protocol === "dinkster" &&
          needsBackend.connection.status.get() === "connected" &&
          Object.values(tab.store.doc.graphs).some(
            (graph) => Object.keys(graph.nodes).length > 0,
          )
        ) {
          void this.checkProjectNeeds(needsBackend, undefined, undefined, true);
        }
        return tab;
      },
    };
  }

  private clearProjectNeedsFailure(backend: Backend): void {
    const owner = this.projectNeedsFailureOwners.get(backend);
    if (owner !== undefined) this.clearProblems(owner);
  }

  private showProjectNeedsFailure(backend: Backend, checking = false): void {
    const owner =
      this.projectNeedsFailureOwners.get(backend) ??
      Symbol("project-needs-check");
    this.projectNeedsFailureOwners.set(backend, owner);
    this.replaceProblems(owner, [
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
    const backend = this.backends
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
        this.problems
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
      requested === undefined ? undefined : this.activeTab()?.store;
    const projectId = activeProjectId();
    const registry = backend.registry.get();
    const generation = this.assetConnectionGenerations.get(backend.connection);
    if (
      this.problems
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
    const documents = this.tabs
      .get()
      .filter((tab) => this.backendForTab(tab) === backend)
      .map((tab) => ({
        tab,
        store: tab.store,
        revision: tab.store.revision,
        document: tab.store.doc,
        title: tab.title,
      }));
    const owned = (): boolean =>
      !this.disposed &&
      activeProjectId() === projectId &&
      (selectedStore === undefined ||
        this.activeTab() === this.liveTabContinuing(selectedStore)) &&
      this.backends.get().includes(backend) &&
      documents.every(({ store, revision, document }) => {
        const tab = this.liveTabContinuing(store);
        return (
          tab !== undefined &&
          this.backendForTab(tab) === backend &&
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
      this.assetConnectionGenerations.get(backend.connection) === generation &&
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
          this.log(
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
      const add = (pack: string, version: string | null): void => {
        required.set(JSON.stringify([pack, version]), { pack, version });
      };
      for (const pack of needs.packs) add(pack.pack, pack.version);
      for (const pack of needs.extra) add(pack, null);
      for (const pack of requested ?? []) add(pack.pack, pack.version);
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
                  this.libraryLinks.get(tab.id)?.recordId === record.id,
              )
              .map(({ tab }) => tab.id),
            open: () => this.openFromLibrary(record.id, backend.id, owned),
          });
        }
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
          const pack =
            saved?.pack ??
            schema?.pack ??
            (schema === undefined ? imported.pack : "core");
          if (pack === undefined) {
            if (title.trim()) {
              errors.add(title);
              if (
                !unknownWorkflows.some(({ tabIds }) => tabIds.includes(tab.id))
              ) {
                unknownWorkflows.push({
                  name: title,
                  tabIds: [tab.id],
                  open: async () => {
                    const live = this.liveTabContinuing(tab.store);
                    if (!live || !owned()) return false;
                    this.activeTabId.set(live.id);
                    return true;
                  },
                });
              }
            }
            continue;
          }
          const version =
            saved?.pack !== undefined
              ? document.environment?.packs[pack]?.version
              : schema === undefined
                ? imported.version
                : registry?.packs?.get(pack)?.version;
          if (pack !== "core") add(pack, version ?? null);
        }
      }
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
        if (version === null || current === version) return false;
        return (
          current === null ||
          !validVersion(current) ||
          !validVersion(version) ||
          !gte(current, version)
        );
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
        this.clearProblems(notice.owner);
        if (this.projectNeedsReview.get()?.backend === backend)
          this.projectNeedsReview.set(undefined);
        return;
      }
      this.replaceProblems(notice.owner, [
        diag(
          "warning",
          "validation",
          "project.needs",
          [
            t("projectNeeds.title"),
            ...enable,
            ...changes.map(({ pack }) => pack),
          ].join("\n"),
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
    await this.refreshBackendSchemas(review.backend);
  }

  async reviewProjectPackInstallation(
    review: ProjectNeedsReview,
    signal: AbortSignal,
    onProgress: (progress: PackPreparationProgress) => void,
    scope?: "every-project" | "only-project",
  ): Promise<ProjectPackInstallationReview> {
    const current = (): void => {
      signal.throwIfAborted();
      if (this.projectPackInstallations.has(review.backend))
        throw new Error(t("search.installUnknown"));
      if (
        this.projectNeedsReview.get() !== review ||
        !review.current() ||
        (scope !== undefined && review.project.uid === undefined)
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
        running?.snapshot !== environment?.snapshot ||
        (project.environment != null && project.environment.id !== running?.id)
      ) {
        throw new Error(t("projectNeeds.changed"));
      }
    };
    current();
    if (
      review.errors.length > 0 ||
      review.needs.unknown.length > 0 ||
      review.changes.length === 0 ||
      review.changes.some(({ version }) => version === null) ||
      new Set(review.changes.map(({ pack }) => pack)).size !==
        review.changes.length
    ) {
      throw new Error(t("projectNeeds.exactVersionsRequired"));
    }
    const environment =
      await review.backend.connection.activeEnvironment(signal);
    await recheck();
    const packs = review.changes.map(({ pack, version }) => ({
      pack,
      version: version!,
    }));
    const plan = await review.backend.connection.planPackInstall(
      packs,
      signal,
      (progress) => {
        current();
        onProgress(progress);
      },
      scope,
    );
    const expiresAt = performance.now() + plan.expiresInSeconds * 1000;
    await recheck();
    if (performance.now() >= expiresAt)
      throw new Error(t("search.installExpired"));
    const prepared = {
      installation: plan,
      expiresAt,
      ...(scope === undefined ? {} : { scope }),
    };
    const retain = (
      affectedProjects: readonly LibraryProject[] | null,
    ): ProjectPackInstallationReview => {
      const result = { ...prepared, affectedProjects };
      if (
        scope !== undefined &&
        environment !== null &&
        plan.confirmation !== undefined &&
        plan.plan["format"] === "dinkster.project-pack-plan/1"
      ) {
        this.projectPackReviews.set(result, { review, environment, recheck });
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
    let acknowledged = false;
    this.projectPackInstallations.set(backend, "applying");
    try {
      const result = await backend.connection.applyPackInstall(
        prepared.installation.confirmation,
      );
      acknowledged = true;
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
      const expected = new Map(
        review.needs.installed.map(({ pack, version }) => [pack, version]),
      );
      for (const { pack, version } of review.changes)
        expected.set(pack, version!);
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
        environment.snapshot !== String(result.generation) ||
        project.environment?.id !== environment.id ||
        (prepared.scope === "every-project"
          ? environment.id !== retained.environment.id
          : environment.id === retained.environment.id) ||
        needs.unknown.length > 0 ||
        selected.some(
          (pack) =>
            !expected.has(pack) || installed.get(pack) !== expected.get(pack),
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
    await this.refreshBackendSchemas(backend);
  }

  private legacyAssetReferences(
    tab: Tab,
    backend: Backend,
    includeModels: boolean,
  ): readonly ImportAssetReference[] {
    const registry = backend.registry.get();
    if (!registry) return [];
    const resolve = documentResolver(tab.store.doc, registry.resolve);
    const refs: ImportAssetReference[] = [];
    for (const [graphId, graph] of Object.entries(tab.store.doc.graphs))
      for (const node of Object.values(graph.nodes)) {
        const schema = resolve(node.type);
        if (!schema) continue;
        for (const item of inputsOf(schema)) {
          if (
            item.widget?.widgetType !== "ASSET" ||
            item.widget.selection === true ||
            item.widget.place === true
          )
            continue;
          if (!includeModels && item.widget.kind?.startsWith("model/"))
            continue;
          const value = node.values[item.id];
          if (typeof value === "string")
            refs.push({
              graphId,
              nodeId: node.id,
              inputId: item.id,
              name: value,
            });
        }
      }
    return refs;
  }

  private async resolveImportedAssets(
    tab: Tab,
    backend: Backend & { protocol: "dinkster" },
    digestHints: readonly ImportAssetDigestHint[],
    includeModels = true,
  ): Promise<void> {
    const registry = backend.registry.get();
    const refs = this.legacyAssetReferences(tab, backend, includeModels);
    const names = [...new Set(refs.map((ref) => ref.name))];
    if (names.length === 0) return;
    const liveTab = (): Tab | undefined =>
      this.tabs
        .get()
        .find(
          (candidate) =>
            candidate.id === tab.id &&
            candidate.graphStack === tab.graphStack &&
            candidate.instancePath === tab.instancePath,
        );
    const basenameNames = importAssetBasenamesForNames(names);
    try {
      const relativeNames = names.filter(
        (name) => !isAbsoluteImportAssetPath(name),
      );
      const matches = [
        ...(await backend.connection.guessAssets(
          relativeNames,
          importAssetDigestHintsForNames(relativeNames, digestHints),
        )),
      ];
      for (const name of names.filter(isAbsoluteImportAssetPath)) {
        const asset = await backend.connection.resolveAssetPath(
          name,
          LIBRARY_SCOPE,
        );
        matches.push({
          query: name,
          candidates:
            asset === undefined
              ? []
              : [{ ...asset, confidence: "path", held: true }],
        });
      }
      const basenameMatches =
        basenameNames.length > 0
          ? await backend.connection.guessAssets(basenameNames)
          : [];
      await this.workspacePromotions.get(tab.id)?.promise;
      const current = liveTab();
      if (
        current === undefined ||
        this.backendForTab(current) !== backend ||
        backend.registry.get() !== registry
      )
        return;
      const liveRefs = refs.filter(
        (ref) =>
          current.store.doc.graphs[ref.graphId]?.nodes[ref.nodeId]?.values[
            ref.inputId
          ] === ref.name,
      );
      if (liveRefs.length === 0) return;
      const liveNames = [...new Set(liveRefs.map((ref) => ref.name))];
      const plan = planImportAssetAutoresolution(
        liveRefs,
        matches,
        digestHints,
        basenameMatches,
      );
      const invocations: CommandInvocation[] = [];
      for (const ref of liveRefs) {
        const candidate = Object.prototype.hasOwnProperty.call(
          plan.auto,
          ref.name,
        )
          ? plan.auto[ref.name]
          : undefined;
        if (!candidate) continue;
        const value = assetGuessCandidateToRef(candidate);
        if (!value) continue;
        invocations.push({
          command: "node.setValue",
          params: {
            graphId: ref.graphId,
            nodeId: ref.nodeId,
            inputId: ref.inputId,
            value: { ...value },
          },
        });
      }
      const appliedNames = new Set<string>();
      if (invocations.length > 0) {
        const store = current.store;
        const outcome = await this.dispatchTo(
          current,
          { command: "batch", params: { invocations } as unknown as Json },
          undefined,
          "automatic",
          () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
        );
        if (
          liveTab() !== current ||
          current.store !== store ||
          this.backendForTab(current) !== backend ||
          backend.registry.get() !== registry
        )
          return;
        if (outcome.ok) {
          for (const name of liveNames)
            if (Object.prototype.hasOwnProperty.call(plan.auto, name))
              appliedNames.add(name);
          this.reportProblems(
            current.id,
            plan.provenance.map((entry) =>
              diag(
                "info",
                "import",
                "import.assets.autoResolved",
                `${entry.original} -> ${entry.candidate.virtualPath}`,
                { data: { digest: entry.candidate.digest } },
              ),
            ),
          );
        }
      }
      const leftoverRefs = liveRefs.filter(
        (ref) =>
          !appliedNames.has(ref.name) &&
          current.store.doc.graphs[ref.graphId]?.nodes[ref.nodeId]?.values[
            ref.inputId
          ] === ref.name,
      );
      const fileNames = new Set(
        this.legacyAssetReferences(current, backend, false).map(
          (ref) => ref.name,
        ),
      );
      const missingFiles = new Set(
        leftoverRefs
          .filter((ref) => fileNames.has(ref.name))
          .map((ref) => ref.name),
      );
      if (missingFiles.size > 0)
        this.showTransientStatus(
          t("importAssets.missingFiles", { count: missingFiles.size }),
          { tone: "info" },
        );
    } catch (error) {
      const owner = liveTab();
      if (owner === undefined) return;
      this.reportProblems(owner.id, [
        diag(
          "warning",
          "import",
          "import.assets.guessFailed",
          failureMessage(error),
        ),
      ]);
    }
  }

  /**
   * The document a save/download of this tab should write: the tab's
   * current document with a FRESH environment stamp from its target
   * backend's live schemas (used packs + used node-type signatures).
   * Frozen tabs export their snapshot verbatim (re-stamping a historical
   * record would misrepresent the producing environment), and when the
   * live surface cannot stamp (V1 backend, schemas not loaded) any
   * existing stamp is PRESERVED rather than overwritten - the last known
   * producing environment beats no record at all.
   */
  exportDocument(tabId: string): WorkflowDocument | undefined {
    const tab = this.tabs.get().find((t) => t.id === tabId);
    return tab ? this.stampedDocumentOf(tab) : undefined;
  }

  /** Download a live tab through the same freshly-stamped export path as save. */
  async exportWorkflow(tabId: string): Promise<boolean> {
    const tab = this.tabs.get().find((candidate) => candidate.id === tabId);
    if (!tab || isReadOnlyTab(tab)) return false;
    const filename = workflowExportFilename(tab.title);
    const backend = this.backendForTab(tab);
    let url: string | undefined;
    let anchor: HTMLAnchorElement | undefined;
    try {
      const snapshot = await this.documentWithAssetLocations(tab);
      if (
        this.disposed ||
        !this.tabs.get().includes(tab) ||
        this.backendForTab(tab) !== backend
      )
        return false;
      const text = `${JSON.stringify(snapshot, null, 2)}\n`;
      const native = desktopSaveBridge();
      if (native) {
        const result = await native.saveFile(
          new TextEncoder().encode(text),
          filename,
        );
        if (result.status === "closed") {
          return false;
        }
        this.clearAdjustmentNotice(tab.id);
        this.dismissImportProblems(tabId);
        this.showTransientStatus("Saved", {
          subject: { icon: Workflow, name: result.name },
        });
        return true;
      }
      const blob = new Blob([text], {
        type: WORKFLOW_MEDIA_TYPE,
      });
      url = URL.createObjectURL(blob);
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.hidden = true;
      document.body.append(anchor);
      anchor.click();
      this.clearAdjustmentNotice(tab.id);
      this.dismissImportProblems(tabId);
      this.showTransientStatus("Download started", {
        subject: { icon: Workflow, name: filename },
      });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "validation",
          "workflow.exportFailed",
          `failed to export workflow: ${message}`,
        ),
      ]);
      this.showTransientStatus(`Could not export ${filename}: ${message}`, {
        tone: "error",
        persistent: true,
      });
      return false;
    } finally {
      if (anchor !== undefined || url !== undefined) {
        const cleanup = setTimeout(() => {
          anchor?.remove();
          if (url !== undefined) URL.revokeObjectURL(url);
        }, 0);
        (cleanup as unknown as { unref?: () => void }).unref?.();
      }
    }
  }

  /**
   * Parse a local file and route it through the one document ingress. That
   * ingress also detects full LiteGraph/ComfyUI workflows and imports them
   * through the schema-aware legacy translator.
   */
  async importWorkflowFile(
    file: Pick<File, "name" | "text">,
    stillOwned: () => boolean = () => true,
    originalPrompt?: JsonObject,
    origin: "open" | "drop" = "open",
  ): Promise<boolean> {
    const current = this.beginDocumentOpen();
    const destination = this.activeTab();
    const backend =
      destination === undefined
        ? this.backends.get()[0]!
        : this.backendForTab(destination);
    const stillWanted = () =>
      current() &&
      stillOwned() &&
      this.activeTab()?.id === destination?.id &&
      this.activeTab()?.store === destination?.store &&
      (destination === undefined ||
        this.backendForTab(destination) === backend);
    try {
      const title = file.name.replace(/\.json$/i, "") || "Imported workflow";
      const text = await file.text();
      if (!stillWanted()) return false;
      const opened = await this.openDocumentOnBackend(
        JSON.parse(text) as unknown,
        title,
        backend,
        stillWanted,
        true,
        originalPrompt,
        null,
      );
      if (!opened) {
        if (stillWanted())
          this.showTransientStatus(
            `Could not import ${file.name}: workflow was not opened`,
            { tone: "error", persistent: true },
          );
        return false;
      }
      if (origin === "drop")
        this.showTransientStatus("Dropped in", {
          subject: { icon: Workflow, name: opened.title },
        });
      return true;
    } catch (error) {
      if (!stillWanted()) return false;
      const message = error instanceof Error ? error.message : String(error);
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "validation",
          "workflow.importFailed",
          `failed to import workflow file: ${message}`,
        ),
      ]);
      this.showTransientStatus(`Could not import ${file.name}: ${message}`, {
        tone: "error",
        persistent: true,
      });
      return false;
    }
  }

  private rememberActiveDocument(): void {
    const tab = this.activeTab();
    const saved =
      tab === undefined ? undefined : this.savedWorkflows.get(tab.id);
    if (saved?.recordId !== undefined && saved.baseUrl !== undefined) {
      this.recentDocuments.remember({
        kind: "workflow",
        recordId: saved.recordId,
        baseUrl: saved.baseUrl,
        title: tab!.title,
      });
      return;
    }
    const board = this.boards.entries
      .get()
      .find((entry) => `page:board:${entry.id}` === this.activeTabId.get());
    const recordId =
      board === undefined ? undefined : this.boards.savedRecordId(board.id);
    if (board !== undefined && recordId !== undefined)
      this.recentDocuments.remember({
        kind: "board",
        recordId,
        baseUrl: board.baseUrl,
        title: board.title,
      });
  }

  async openRecentDocument(entry: RecentDocument): Promise<boolean> {
    const backend = this.backends
      .get()
      .find(
        (backend) =>
          backend.baseUrl === entry.baseUrl && backend.protocol === "dinkster",
      );
    if (!backend) {
      this.showTransientStatus(
        "The machine for this document is not connected.",
        { tone: "error", persistent: true },
      );
      return false;
    }
    if (entry.kind === "workflow")
      return this.openFromLibrary(entry.recordId, backend.id);
    const current = this.beginDocumentOpen();
    try {
      const board = await this.boards.openSaved(
        entry.recordId,
        backend.baseUrl,
        current,
      );
      return current() && this.pages.open(`board:${board.id}`) !== undefined;
    } catch (error) {
      if (current())
        this.showTransientStatus(
          failureMessage(error, "The board could not be opened."),
          { tone: "error", persistent: true },
        );
      return false;
    }
  }

  async importWorkflowDrop(
    file: File,
    stillOwned: () => boolean,
  ): Promise<boolean> {
    const current = this.beginDocumentOpen();
    const project = activeProjectId();
    const stillWanted = () =>
      current() && stillOwned() && activeProjectId() === project;
    const classification = await classifyDroppedFile(file);
    if (!stillWanted()) return false;
    const ownsDestination = () => stillOwned() && activeProjectId() === project;
    if (classification.kind === "workflow")
      return this.importWorkflowFile(file, ownsDestination, undefined, "drop");
    if (
      classification.kind === "image" &&
      classification.embeddedWorkflow !== undefined
    ) {
      return this.importWorkflowFile(
        {
          name: file.name,
          text: async () => JSON.stringify(classification.embeddedWorkflow),
        },
        ownsDestination,
        classification.embeddedPrompt,
        "drop",
      );
    }
    if (
      classification.kind === "latent" &&
      classification.metadata.workflow !== undefined
    )
      return this.importWorkflowFile(
        {
          name: file.name,
          text: async () => JSON.stringify(classification.metadata.workflow),
        },
        ownsDestination,
        undefined,
        "drop",
      );
    this.showTransientStatus(
      classification.kind === "rejected"
        ? classification.message
        : "Drop a workflow file to open it.",
      { tone: "error", persistent: true },
    );
    return false;
  }

  private openWorkflowFilePicker(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.hidden = true;
    let removed = false;
    const remove = (): void => {
      if (removed) return;
      removed = true;
      input.remove();
      window.removeEventListener("focus", removeAfterFocus);
    };
    const removeAfterFocus = (): void => {
      setTimeout(remove, 0);
    };
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0];
        remove();
        if (file) void this.importWorkflowFile(file);
      },
      { once: true },
    );
    input.addEventListener("cancel", remove, { once: true });
    document.body.append(input);
    window.addEventListener("focus", removeAfterFocus, { once: true });
    try {
      input.click();
    } catch (error) {
      remove();
      const message = error instanceof Error ? error.message : String(error);
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "validation",
          "workflow.importFailed",
          `failed to open workflow file picker: ${message}`,
        ),
      ]);
      this.showTransientStatus(
        `Could not open workflow file picker: ${message}`,
        { tone: "error", persistent: true },
      );
    }
  }

  private stampedDocumentOf(tab: Tab): WorkflowDocument {
    if (isReadOnlyTab(tab)) return tab.store.doc;
    const doc = stampAssetLocations(
      tab.store.doc,
      this.workflowAssetLocations.get(tab.store),
    );
    const reg = this.registryForTab(tab);
    if (!reg) return doc;
    const stamp = stampEnvironment(doc, {
      resolve: reg.resolve,
      ...(reg.packs !== undefined ? { packs: reg.packs } : {}),
      ...(reg.server !== undefined ? { server: reg.server } : {}),
      frontendVersion: FRONTEND_VERSION,
    });
    return stamp !== undefined ? { ...doc, environment: stamp } : doc;
  }

  private async documentWithAssetLocations(
    tab: Tab,
  ): Promise<WorkflowDocument> {
    const document = tab.store.doc;
    const snapshot = this.stampedDocumentOf(tab);
    await this.refreshWorkflowAssets(tab);
    if (
      this.disposed ||
      tab.store.doc !== document ||
      !this.tabs.get().includes(tab)
    )
      return snapshot;
    const check = this.workflowAssetChecks.get(tab.store);
    if (!check) return snapshot;
    await check.completion;
    if (
      this.disposed ||
      tab.store.doc !== document ||
      check.controller.signal.aborted ||
      this.workflowAssetChecks.get(tab.store) !== check ||
      !this.tabs.get().includes(tab) ||
      this.backendForTab(tab) !== check.backend
    )
      return snapshot;
    return stampAssetLocations(
      snapshot,
      this.workflowAssetLocations.get(tab.store),
    );
  }

  // -- Workflow library -------------------------------------------------------

  /**
   * Live-tab id -> its backend library record (id + last known revision,
   * the optimistic-concurrency token) ON a specific backend. Set by save
   * and open-from-library; a linked tab's save PATCHES its record instead
   * of creating a new one - but only when the save targets the SAME
   * backend the link was made on (connectionId): retargeting a tab must
   * never patch record ids into a different backend's library.
   * Recovery stores the record identity against the backend URL, not its
   * window-local connection id.
   */
  private readonly libraryLinks = new Map<
    string,
    {
      recordId: string;
      revision: number;
      connectionId: ConnectionId;
      title: string;
    }
  >();
  private readonly savedWorkflows = new Map<string, WorkspaceSavedWorkflow>();
  private readonly savedWorkflowRevisions = new Map<string, number>();

  private setSavedWorkflow(tabId: string, saved: WorkspaceSavedWorkflow): void {
    this.savedWorkflows.set(tabId, saved);
    if (!this.workspaceAuthorityDesired) {
      const revision =
        Math.max(
          this.workspaceCausalRevision,
          this.savedWorkflowRevisions.get(tabId) ?? 0,
        ) + 1;
      this.workspaceCausalRevision = revision;
      this.workspacePersistedRevision = revision;
      this.savedWorkflowRevisions.set(tabId, revision);
    }
  }

  private applySavedWorkflow(tab: Tab, saved: WorkspaceSavedWorkflow): void {
    if (saved.recordId === undefined) this.libraryLinks.delete(tab.id);
    else {
      const backend = this.backends
        .get()
        .find((candidate) => candidate.baseUrl === saved.baseUrl);
      if (backend)
        this.libraryLinks.set(tab.id, {
          recordId: saved.recordId,
          revision: saved.revision,
          connectionId: backend.id,
          title: saved.title,
        });
    }
    if (
      saved.sourceDigest !== undefined &&
      tab.title === saved.title &&
      persistedWorkflowDigest(tab.store.doc) === saved.sourceDigest
    )
      this.markTabClean(tab.id);
    else this.markTabDirty(tab);
    this.refreshBoardWorkflowPresence();
  }

  private async acknowledgeSavedWorkflow(
    tab: Tab,
    record: LibraryRecord,
    baseUrl: string,
    sourceDigest: string,
    sourceTitle: string,
  ): Promise<void> {
    const previous = this.savedWorkflows.get(tab.id);
    const saved: WorkspaceSavedWorkflow = {
      token: uuidv4(),
      recordId: record.id,
      revision: record.revision,
      baseUrl,
      ownershipToken:
        previous?.recordId === record.id && previous.baseUrl === baseUrl
          ? previous.ownershipToken!
          : uuidv4(),
      title: sourceTitle,
      sourceDigest,
    };
    this.setSavedWorkflow(tab.id, saved);
    this.applySavedWorkflow(tab, saved);
    this.rememberActiveDocument();
    this.syncWorkspaceTabs();
    await this.workspaceOperationSubmission;
    this.schedulePersistTabs();
  }

  /** Reopen the active workflow without discarding unsaved work in other tabs. */
  async openLastProjectWorkflow(): Promise<void> {
    const initial = this.tabs
      .get()
      .find((tab) => tab.id === this.initialWorkflowId);
    this.initialWorkflowId = undefined;
    // Only the constructor's new blank needs allocation; recovered documents keep their names.
    if (
      initial &&
      !this.isTabDirty(initial.id) &&
      !this.libraryLinks.has(initial.id)
    )
      this.closeTab(initial.id);
    const selectedBoardId = this.pages
      .tabs()
      .find(
        (tab) =>
          isPageTab(tab) &&
          tab.pageId.startsWith("board:") &&
          tab.id === this.activeTabId.get(),
      )?.id;
    const selected = this.activeTab();
    let selectedId = selected?.id;
    for (const cached of this.tabs.get()) {
      if (this.disposed) return;
      const dirty = this.isTabDirty(cached.id);
      const revision = cached.store.revision;
      const ownsCached = () =>
        !this.disposed &&
        this.tabs.get().includes(cached) &&
        cached.store.revision === revision &&
        this.isTabDirty(cached.id) === dirty;
      if (cached !== selected && !dirty) {
        if (selectedBoardId === undefined) this.closeTab(cached.id);
        continue;
      }
      const link = this.libraryLinks.get(cached.id);
      const backend = this.backendForTab(cached);
      let available = link === undefined;
      try {
        if (
          link !== undefined &&
          backend?.id === link.connectionId &&
          backend.protocol === "dinkster"
        ) {
          const record = await backend.connection.getLibraryRecord(
            link.recordId,
            LIBRARY_SCOPE,
          );
          if (!ownsCached()) continue;
          available =
            record?.project === activeProjectId() &&
            record.mediaType === WORKFLOW_MEDIA_TYPE;
          if (available && record !== undefined && !dirty) {
            const text = await backend.connection.fetchAssetText(record.digest);
            if (!ownsCached()) continue;
            const loaded =
              text === undefined
                ? undefined
                : loadDocument(JSON.parse(text)).document;
            available = loaded !== undefined;
            if (loaded !== undefined && !this.disposed) {
              const prepared = await this.prepareDocumentOpen(
                loaded,
                record.name,
                backend,
              );
              if (!prepared.ok) throw new Error("invalid workflow document");
              const sourceDigest = persistedWorkflowDigest(prepared.document);
              const tab = await this.publishOpenedDocument(
                prepared,
                backend,
                ownsCached,
                backend,
              );
              available = tab !== undefined;
              if (tab !== undefined) {
                await this.acknowledgeSavedWorkflow(
                  tab,
                  record,
                  backend.baseUrl,
                  sourceDigest,
                  record.name,
                );
                if (
                  this.disposed ||
                  !this.tabs
                    .get()
                    .some(
                      (candidate) =>
                        candidate.id === tab.id &&
                        candidate.store === tab.store,
                    )
                )
                  continue;
                if (tab.id === cached.id || ownsCached()) {
                  if (tab.id !== cached.id) this.closeTab(cached.id);
                  selectedId = tab.id;
                }
              }
            }
          }
        }
      } catch {
        available = false;
      }
      if (this.disposed) return;
      if (!available && ownsCached()) {
        // A removed or moved record must not be overwritten by a recovered draft.
        this.libraryLinks.delete(cached.id);
        this.setSavedWorkflow(cached.id, { token: uuidv4() });
        this.syncWorkspaceTabs();
        if (!dirty) {
          this.closeTab(cached.id);
          if (cached === selected) selectedId = undefined;
        }
      }
    }
    if (this.disposed) return;
    if (
      selectedBoardId !== undefined &&
      this.pages.tabs().some((tab) => tab.id === selectedBoardId)
    ) {
      this.activeTabId.set(selectedBoardId);
    } else if (
      selectedId === undefined ||
      !this.tabs.get().some((tab) => tab.id === selectedId)
    ) {
      const tab = await this.createWorkflow();
      this.setSavedWorkflow(tab.id, {
        token: uuidv4(),
        title: tab.title,
        sourceDigest: persistedWorkflowDigest(tab.store.doc),
      });
      this.markTabClean(tab.id);
      this.syncWorkspaceTabs();
    } else this.activeTabId.set(selectedId);
    this.flushPersistTabs(true);
  }

  /**
   * Per-tab digest of the last uploaded source document, validated by the
   * connection lifetime, document and schema the stamp depends on. Repeated
   * queues reuse the uploaded bytes. Keyed by
   * the Tab OBJECT, not its id: tab ids are lineages, a same-lineage
   * replacement session starts back at revision 0, and an id-keyed entry
   * could answer with the OLD session's digest for a revision-0 lookup.
   * The WeakMap also owns the async write - a digest uploaded for a tab
   * replaced mid-flight lands on the dead object and is simply collected.
   */
  private readonly sourceDocCache = new WeakMap<
    Tab,
    {
      connection: DinksterConnection;
      revision: number;
      schemaHash: string;
      digest: string;
      document: WorkflowDocument;
      project: string;
      generation: number | undefined;
    }
  >();
  private readonly assetConnectionGenerations = new WeakMap<
    DinksterConnection,
    number
  >();

  /**
   * The backend library operations target: the ACTIVE tab's backend (same
   * resolution the packs collection uses), when it speaks the native
   * protocol. V1 backends have no library surface - callers render their
   * empty states.
   */
  libraryBackend(): Extract<Backend, { protocol: "dinkster" }> | undefined {
    const tab = this.activeTab();
    const board = this.boards.entries
      .get()
      .find((entry) => `page:board:${entry.id}` === this.activeTabId.get());
    const backend = board
      ? this.backends
          .get()
          .find((candidate) => candidate.baseUrl === board.baseUrl)
      : tab
        ? this.backendForTab(tab)
        : this.backends.get()[0];
    return backend !== undefined && backend.protocol === "dinkster"
      ? backend
      : undefined;
  }

  /**
   * Resolve the backend that SERVED a library/template/run entry, by the
   * owner identity captured when its page was served (CollectionEntry
   * owner). STRICT: record/template/run ids are meaningless outside the
   * backend that minted them, so when the owner is gone the operation
   * fails into Problems - it never falls back to whatever backend the
   * active tab happens to target when the click lands.
   */
  private ownedLibraryBackend(
    owner: string,
  ): Extract<Backend, { protocol: "dinkster" }> | undefined {
    const backend = this.backends.get().find((b) => b.id === owner);
    if (backend !== undefined && backend.protocol === "dinkster")
      return backend;
    this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
      diag(
        "error",
        "validation",
        "library.ownerGone",
        "the machine this entry came from is no longer connected",
      ),
    ]);
    return undefined;
  }

  /**
   * Exact-OBJECT revalidation after awaits: the owner backend resolved at
   * operation start must still be the live entry in `backends` when a
   * response lands. Removal mid-flight retires the object but does not
   * abort its in-flight HTTP - and a remove/re-add of the same URL reuses
   * the ID on a NEW object - so an ID check alone would let a retired
   * backend's late response open tabs, install links, or set targets
   * against its replacement (or, once setTabTarget refuses the dead ID,
   * silently fall through to the default backend). Identity, not ID.
   * Reports library.ownerGone when the object was retired.
   */
  private ownerStillLive(backend: Backend): boolean {
    if (this.backends.get().includes(backend)) return true;
    this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
      diag(
        "error",
        "validation",
        "library.ownerGone",
        "the machine this entry came from is no longer connected",
      ),
    ]);
    return false;
  }

  /**
   * Save a live tab's document to its backend's library: upload the
   * freshly stamped bytes (idempotent, content-addressed), then create a
   * record - or PATCH the tab's linked record, with ONE re-read retry on a
   * revision conflict. A name is patched only after a local rename, so
   * an unrelated rename made elsewhere survives. A record deleted elsewhere
   * falls back to creating a new record. Failures land in Problems.
   */
  async saveWorkflow(tabId: string): Promise<boolean> {
    const requested = this.tabs.get().find((tab) => tab.id === tabId);
    if (!requested) return false;
    const unavailable = this.saveUnavailableReason(requested);
    if (unavailable !== undefined) {
      this.showTransientStatus(unavailable, {
        tone: "error",
        persistent: true,
      });
      return false;
    }
    // Saves for one tab are strictly serialized: a second save issued while
    // one is in flight runs AFTER it (against the link the first save
    // refreshed), so overlapping saves can neither duplicate records nor
    // race each other's optimistic-concurrency tokens.
    const previous = this.saveChains.get(tabId) ?? Promise.resolve(true);
    const chained = previous.then(
      () => this.saveWorkflowNow(tabId),
      () => this.saveWorkflowNow(tabId),
    );
    this.saveChains.set(tabId, chained);
    try {
      return await chained;
    } finally {
      if (this.saveChains.get(tabId) === chained) this.saveChains.delete(tabId);
    }
  }

  /** In-flight save per tab id; saveWorkflow() chains onto it. */
  private readonly saveChains = new Map<string, Promise<boolean>>();

  readonly documentNameProblems = createSignal<ReadonlyMap<string, string>>(
    new Map(),
  );
  /** The tab whose name field asks for the name of a Save As. */
  readonly saveAsRequest = createSignal<string | undefined>(undefined);

  private async workflowNameProblem(
    tab: Tab,
    title: string,
  ): Promise<string | undefined> {
    const backend = this.backendForTab(tab);
    const link = this.libraryLinks.get(tab.id);
    const records =
      backend.protocol === "dinkster"
        ? await savedDocumentNames(backend.connection, WORKFLOW_MEDIA_TYPE)
        : [];
    if (
      records.some(
        (record) =>
          record.name === title &&
          !(link?.connectionId === backend.id && record.id === link.recordId),
      ) ||
      this.tabs
        .get()
        .some(
          (other) =>
            other.id !== tab.id &&
            !isReadOnlyTab(other) &&
            other.title === title,
        )
    )
      return DUPLICATE_WORKFLOW_NAME;
    return undefined;
  }

  private saveUnavailableReason(tab: Tab): string | undefined {
    if (tab.execution) return "Save is unavailable for an execution snapshot";
    if (tab.readOnlyDocument)
      return "Save is unavailable for a read-only Blueprint";
    const backend = this.backendForTab(tab);
    return backend.protocol === "dinkster"
      ? undefined
      : `Save requires a Dinkster engine; ${backend.label} is ${backend.connection.status.get()} and uses the ComfyUI protocol`;
  }

  private async saveWorkflowNow(tabId: string): Promise<boolean> {
    const tab = this.tabs.get().find((t) => t.id === tabId);
    if (!tab) return false;
    const unavailable = this.saveUnavailableReason(tab);
    if (unavailable !== undefined) {
      this.showTransientStatus(unavailable, {
        tone: "error",
        persistent: true,
      });
      return false;
    }
    const backend = this.backendForTab(tab);
    if (backend.protocol !== "dinkster") return false; // narrowed by saveUnavailableReason
    // Ownership captured before any await: the exact source document,
    // the target backend, and the library link as of submission. A link
    // installed during upload (openFromLibrary replacing this tab id) belongs to
    // the replacement and must be neither patched nor deleted by this save.
    // Everything written back after the awaits is validated against these.
    const link = this.libraryLinks.get(tab.id);
    const savedOwnership = this.savedWorkflows.get(tab.id);
    const sourceDigest = persistedWorkflowDigest(tab.store.doc);
    try {
      if (link?.connectionId !== backend.id || link.title !== tab.title) {
        const problem = await this.workflowNameProblem(tab, tab.title);
        if (problem !== undefined) {
          this.documentNameProblems.update((problems) =>
            new Map(problems).set(tab.id, problem),
          );
          return false;
        }
      }
      const payload = JSON.stringify(
        await this.documentWithAssetLocations(tab),
      );
      const digest = await backend.connection.uploadAsset(payload);
      let record: LibraryRecord | undefined;
      // A link made on a DIFFERENT backend is not ours to patch: saving a
      // retargeted tab creates a fresh record on the new backend (the old
      // backend's record stays untouched under its own link semantics).
      if (link !== undefined && link.connectionId === backend.id) {
        const patch = {
          scope: LIBRARY_SCOPE,
          revision: link.revision,
          digest,
          ...(tab.title !== link.title ? { name: tab.title } : {}),
        };
        const first = await backend.connection.patchLibraryRecord(
          link.recordId,
          patch,
        );
        if (first.ok) {
          record = first.record;
        } else {
          const fresh = await backend.connection.getLibraryRecord(
            link.recordId,
            LIBRARY_SCOPE,
          );
          if (fresh !== undefined) {
            const retry = await backend.connection.patchLibraryRecord(
              link.recordId,
              {
                ...patch,
                revision: fresh.revision,
              },
            );
            if (!retry.ok)
              throw new Error(
                "library record changed concurrently - save again",
              );
            record = retry.record;
          }
          // fresh undefined: the record was deleted elsewhere; create anew.
        }
      }
      if (record === undefined) {
        // Drop only the link WE read: a replacement tab sharing this id may
        // have established its own link during the awaits above.
        if (link !== undefined && this.libraryLinks.get(tab.id) === link)
          this.libraryLinks.delete(tab.id);
        record = await backend.connection.createLibraryRecord({
          scope: LIBRARY_SCOPE,
          name: tab.title,
          digest,
          mediaType: WORKFLOW_MEDIA_TYPE,
          labels: [WORKFLOW_LABEL],
        });
      }
      this.backendsTick.update((v) => v + 1); // an open Workflows collection re-pages
      // A rename or editor switch keeps the session; a document replacement
      // must inherit neither the saved record nor its clean state.
      const current = this.tabs
        .get()
        .find(
          (candidate) =>
            candidate.id === tab.id && candidate.store === tab.store,
        );
      const currentSaved = this.savedWorkflows.get(tab.id);
      const sameOwnership =
        currentSaved?.recordId !== undefined &&
        savedOwnership?.recordId !== undefined &&
        currentSaved.ownershipToken === savedOwnership.ownershipToken &&
        currentSaved.recordId === record.id &&
        currentSaved.baseUrl === backend.baseUrl &&
        record.revision > currentSaved.revision;
      if (
        !current ||
        (!sameOwnership && currentSaved?.token !== savedOwnership?.token)
      )
        return true;
      await this.acknowledgeSavedWorkflow(
        current,
        record,
        backend.baseUrl,
        sourceDigest,
        tab.title,
      );
      if (
        this.disposed ||
        !this.tabs
          .get()
          .some(
            (candidate) =>
              candidate.id === tab.id && candidate.store === current.store,
          )
      )
        return true;
      this.clearRestoredRecoveryProblem(tab.id);
      const unchanged = !this.isTabDirty(tab.id);
      if (unchanged) {
        this.clearAdjustmentNotice(tab.id);
        const failed = this.problems
          .get()
          .find(
            (problem) =>
              problem.owner === this.recoveryStorageProblemsOwner &&
              problem.code === "workspace.recovery.storageFailed",
          );
        const ids = failed?.data?.["tabIds"];
        if (
          Array.isArray(ids) &&
          !this.tabs
            .get()
            .some(
              (candidate) =>
                ids.includes(candidate.id) && this.isTabDirty(candidate.id),
            )
        ) {
          this.clearProblems(this.recoveryStorageProblemsOwner);
        }
      }
      this.showTransientStatus(
        unchanged
          ? `Saved to ${backend.label} library`
          : `Saved snapshot to ${backend.label} library; newer changes remain unsaved`,
        { subject: { icon: Workflow, name: tab.title } },
      );
      return true;
    } catch (e) {
      // Exact-object liveness after the awaits: a late failure from a
      // closed/replaced tab's save must not report into the same-lineage
      // replacement session (which reuses this tab id) or resurrect a
      // closed owner's entries.
      if (!this.tabs.get().includes(tab)) return false;
      if (failureReason(e) === DUPLICATE_WORKFLOW_NAME) {
        this.documentNameProblems.update((problems) =>
          new Map(problems).set(tab.id, DUPLICATE_WORKFLOW_NAME),
        );
        return false;
      }
      const detail = failureMessage(e, "The workflow could not be saved.");
      this.reportProblems(tab.id, [
        diag("error", "validation", "library.saveFailed", detail),
      ]);
      if (!isLibraryPauseErrorText(detail)) {
        this.showTransientStatus(
          failureMessage(
            e,
            `The workflow could not be saved on ${backend.label}.`,
          ),
          { tone: "error", persistent: true },
        );
      }
      return false;
    }
  }

  /**
   * Save one subgraph node of a tab as a blueprint in this window's project:
   * a detached body (blueprintFromSubgraph) uploaded by digest and recorded
   * in the library under BLUEPRINT_LABEL. Nothing links the saved body back
   * to the subgraph. Failures land in Problems.
   */
  async saveSubgraphAsBlueprint(
    tabId: string,
    graphId: string,
    nodeId: string,
  ): Promise<boolean> {
    const tab = this.tabs.get().find((candidate) => candidate.id === tabId);
    if (!tab) return false;
    const backend = this.backendForTab(tab);
    if (backend.protocol !== "dinkster") {
      this.showTransientStatus(
        `Saving a blueprint requires a Dinkster engine; ${backend.label} uses the ComfyUI protocol`,
      );
      return false;
    }
    const built = blueprintFromSubgraph(
      this.stampedDocumentOf(tab),
      graphId,
      nodeId,
      asLineageId(`blueprint-${Date.now()}-${++newWorkflowOrdinal}`),
    );
    if (!built.ok) {
      this.reportProblems(tab.id, built.diagnostics);
      return false;
    }
    const name = built.document.meta?.title ?? "Blueprint";
    const project = activeProjectId();
    try {
      const digest = await backend.connection.uploadAsset(
        JSON.stringify(built.document),
      );
      await backend.connection.createLibraryRecord({
        scope: LIBRARY_SCOPE,
        name,
        digest,
        mediaType: WORKFLOW_MEDIA_TYPE,
        labels: [BLUEPRINT_LABEL],
        project,
      });
      this.savedBlueprintsChanged();
      this.showTransientStatus(t("blueprint.saved"), {
        subject: { icon: BlueprintIcon, name },
        action: {
          label: t("blueprint.showInLibrary"),
          icon: Library,
          onSelect: () => {
            const current = this.liveTabContinuing(tab.store);
            if (
              !current ||
              !this.backends.get().includes(backend) ||
              this.backendForTab(current) !== backend ||
              activeProjectId() !== project
            )
              return;
            this.activeTabId.set(current.id);
            this.blueprintLibraryRequest.set({});
            this.modalPanel.set("");
            setPanelOpen(this.panels, this.dock, "library", "left", true);
          },
        },
      });
      return true;
    } catch (e) {
      if (!this.tabs.get().includes(tab)) return false;
      this.reportProblems(tab.id, [
        diag(
          "error",
          "validation",
          "blueprint.saveFailed",
          `failed to save blueprint '${name}': ${e instanceof Error ? e.message : String(e)}`,
        ),
      ]);
      this.showTransientStatus(
        `Saving blueprint ${name} failed on ${backend.label}`,
      );
      return false;
    }
  }

  /** Copy immutable document bytes into a new record owned by this window's project. */
  async copyProjectLibraryRecord(
    record: LibraryRecord,
    owner: string,
    project: string,
    label: string,
  ): Promise<void> {
    const backend = this.libraryBackend();
    if (!backend || backend.id !== owner || backend.protocol !== "dinkster")
      throw new Error("Import destination changed");
    const stillCurrent = (): boolean =>
      activeProjectId() === project &&
      this.libraryBackend() === backend &&
      this.backends.get().includes(backend);
    if (!stillCurrent()) throw new Error("Import destination changed");
    const source = await backend.connection.getLibraryRecord(
      record.id,
      LIBRARY_SCOPE,
    );
    if (
      !source ||
      !source.project ||
      source.project !== record.project ||
      source.project === project ||
      source.mediaType !== WORKFLOW_MEDIA_TYPE ||
      !source.labels.includes(label)
    )
      throw new Error("Source document is unavailable");
    if (!stillCurrent()) throw new Error("Import destination changed");
    await backend.connection.createLibraryRecord({
      scope: LIBRARY_SCOPE,
      project,
      name: source.name,
      digest: source.digest,
      mediaType: source.mediaType,
      labels: source.labels,
    });
    if (stillCurrent()) {
      if (label === BLUEPRINT_LABEL) this.savedBlueprintsChanged();
      else this.backendsTick.update((v) => v + 1);
    }
  }

  /** Rename a saved blueprint on the backend that listed it; search and the Library read the new name. */
  async renameSavedBlueprint(
    recordId: string,
    owner: string,
    name: string,
  ): Promise<boolean> {
    const backend = this.ownedLibraryBackend(owner);
    const trimmed = name.trim();
    if (!backend || trimmed === "") return false;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const record = await backend.connection.getLibraryRecord(
          recordId,
          LIBRARY_SCOPE,
        );
        if (record === undefined) return false;
        if (record.name === trimmed) return true;
        const patched = await backend.connection.patchLibraryRecord(recordId, {
          scope: LIBRARY_SCOPE,
          revision: record.revision,
          name: trimmed,
        });
        if (patched.ok) {
          this.savedBlueprintsChanged();
          return true;
        }
      }
      throw new Error("the blueprint changed concurrently - rename it again");
    } catch (e) {
      this.showTransientStatus(
        `Could not rename blueprint: ${e instanceof Error ? e.message : String(e)}`,
      );
      return false;
    }
  }

  /** Remove a saved blueprint. Subgraphs placed from it are ordinary subgraphs and stay as they are. */
  async removeSavedBlueprint(
    recordId: string,
    owner: string,
    name: string,
  ): Promise<boolean> {
    const backend = this.ownedLibraryBackend(owner);
    if (!backend) return false;
    try {
      await backend.connection.deleteLibraryRecord(recordId, LIBRARY_SCOPE);
      this.savedBlueprintsChanged();
      this.showTransientStatus(`Removed blueprint ${name}`);
      return true;
    } catch {
      return false;
    }
  }

  private savedBlueprintsChanged(): void {
    this.savedBlueprintsTick.update((v) => v + 1);
    this.backendsTick.update((v) => v + 1); // an open Blueprints collection re-pages
  }

  /**
   * Open a library workflow: record -> immutable bytes by digest -> the
   * normal load pipeline. The record id is resolved ONLY against the
   * backend that served the entry (owner). The opened tab is LINKED to the
   * record, so a later save patches it. Returns false (with a Problems
   * entry for transport/parse failures) when anything is missing.
   */
  async openFromLibrary(
    recordId: string,
    owner: string,
    contextCurrent: () => boolean = () => true,
  ): Promise<boolean> {
    const intent = this.beginDocumentOpen();
    const stillWanted = () => intent() && contextCurrent();
    const backend = this.ownedLibraryBackend(owner);
    if (!backend) return false;
    try {
      const record = await backend.connection.getLibraryRecord(
        recordId,
        LIBRARY_SCOPE,
      );
      // Liveness BEFORE payload checks: an empty answer from a retired
      // backend must still report ownerGone, not silently return.
      if (!this.ownerStillLive(backend)) return false;
      if (!record) return false;
      const text = await backend.connection.fetchAssetText(record.digest);
      if (!this.ownerStillLive(backend) || !stillWanted() || text === undefined)
        return false;
      const prepared = await this.prepareDocumentOpen(
        JSON.parse(text) as unknown,
        record.name,
        backend,
        false,
        undefined,
        stillWanted,
      );
      if (!prepared.ok) throw new Error("invalid workflow document");
      const sourceDigest = persistedWorkflowDigest(prepared.document);
      const tab = await this.publishOpenedDocument(
        prepared,
        backend,
        stillWanted,
        backend,
      );
      if (
        !this.ownerStillLive(backend) ||
        !tab ||
        !this.tabs.get().includes(tab)
      )
        return false;
      await this.acknowledgeSavedWorkflow(
        tab,
        record,
        backend.baseUrl,
        sourceDigest,
        record.name,
      );
      return (
        !this.disposed &&
        this.ownerStillLive(backend) &&
        this.tabs
          .get()
          .some(
            (candidate) =>
              candidate.id === tab.id && candidate.store === tab.store,
          )
      );
    } catch (e) {
      // A rejection from a retired backend (removal disconnects/aborts) is
      // an ownership loss, not a transport diagnosis worth surfacing.
      if (this.ownerStillLive(backend) && stillWanted()) {
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
          diag(
            "error",
            "validation",
            "library.openFailed",
            failureMessage(e, "The library workflow could not be opened."),
          ),
        ]);
      }
      return false;
    }
  }

  /**
   * Open a browse-only pack template as a fresh, unlinked workflow tab.
   * The template is fetched from the backend that served its descriptor
   * (owner) - pack/template ids are that backend's namespace.
   */
  async openTemplate(
    packId: string,
    templateId: string,
    title: string,
    owner: string,
    replacePage?: PageTab,
  ): Promise<boolean> {
    const currentIntent = this.beginDocumentOpen();
    const stillWanted = () =>
      currentIntent() &&
      (replacePage === undefined || this.pages.tabs().includes(replacePage));
    const backend = this.ownedLibraryBackend(owner);
    if (!backend?.templatesEnabled.get()) return false;
    try {
      const document = await backend.connection.fetchTemplateBody(
        packId,
        templateId,
      );
      // Liveness BEFORE payload checks (see openFromLibrary).
      if (!this.ownerStillLive(backend)) return false;
      if (!document) return false;
      const tab = await this.openDocumentOnBackend(
        readableRegionTemplateLayout(document),
        title,
        backend,
        stillWanted,
      );
      if (!tab) {
        if (stillWanted())
          this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
            diag(
              "error",
              "validation",
              "template.openFailed",
              `template ${packId}/${templateId} was not opened - see Problems`,
            ),
          ]);
        return false;
      }
      if (!this.tabs.get().includes(tab)) return false;
      if (replacePage && !this.pages.replaceWithWorkflow(replacePage, tab))
        return false;
      void this.resolveImportedAssets(tab, backend, [], false);
      return true;
    } catch (e) {
      if (this.ownerStillLive(backend)) {
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
          diag(
            "error",
            "validation",
            "template.openFailed",
            failureMessage(e, "The template could not be opened."),
          ),
        ]);
      }
      return false;
    }
  }

  async openRemoteTemplate(
    template: RemoteTemplateDescriptor,
    title: string,
    owner: string,
    replacePage?: PageTab,
  ): Promise<boolean> {
    const currentIntent = this.beginDocumentOpen();
    const stillWanted = () =>
      currentIntent() &&
      (replacePage === undefined || this.pages.tabs().includes(replacePage));
    const backend = this.ownedLibraryBackend(owner);
    if (backend?.protocol !== "dinkster" || !backend.templatesEnabled.get())
      return false;
    const catalog = new RemoteTemplateCatalog(
      this.settings.get<string>("templates.registryUrl"),
    );
    try {
      const document = await catalog.fetchBody(template);
      if (!this.ownerStillLive(backend) || document === undefined) return false;
      const tab = await this.openDocumentOnBackend(
        readableRegionTemplateLayout(document),
        title,
        backend,
        stillWanted,
      );
      if (!tab || !this.tabs.get().includes(tab)) return false;
      if (replacePage && !this.pages.replaceWithWorkflow(replacePage, tab))
        return false;
      void this.resolveImportedAssets(tab, backend, [], false);
      return true;
    } catch (error) {
      if (this.ownerStillLive(backend)) {
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
          diag(
            "error",
            "validation",
            "template.openFailed",
            failureMessage(error, "The remote template could not be opened."),
          ),
        ]);
      }
      return false;
    }
  }

  /**
   * Reopen the exact producing workflow of a durable run: run record ->
   * sourceDocument digest -> immutable bytes -> the normal load pipeline
   * (drift diagnostics included, since the stamp rides inside the
   * document). An unstamped run surfaces a Problems entry instead of
   * silently doing nothing. The opened tab targets the backend the run
   * came from but is NOT library-linked - saving creates a fresh record.
   */
  async openRunWorkflow(runId: string, owner: string): Promise<boolean> {
    const stillWanted = this.beginDocumentOpen();
    const backend = this.ownedLibraryBackend(owner);
    if (!backend) return false;
    try {
      const run = await backend.connection.getHistoryRun(runId, LIBRARY_SCOPE);
      // Liveness BEFORE payload checks (see openFromLibrary).
      if (!this.ownerStillLive(backend)) return false;
      if (!run) return false;
      if (run.sourceDocument === undefined) {
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
          diag(
            "warning",
            "validation",
            "history.unstamped",
            "this run was submitted without a source document - the producing workflow was not recorded",
          ),
        ]);
        return false;
      }
      const text = await backend.connection.fetchAssetText(run.sourceDocument);
      if (!this.ownerStillLive(backend) || !stillWanted() || text === undefined)
        return false;
      const json = JSON.parse(text) as unknown;
      const meta = (json as { meta?: { title?: unknown } }).meta;
      const submitted = new Date(run.submittedAt * 1000);
      const title =
        typeof meta?.title === "string" && meta.title.trim() !== ""
          ? meta.title
          : run.workflowName?.trim()
            ? run.workflowName
            : t("runs.openedFrom", {
                date: formatDate(submitted, {
                  ...(submitted.getFullYear() === new Date().getFullYear()
                    ? {}
                    : { year: "numeric" }),
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                }),
              });
      const tab = await this.openDocumentOnBackend(
        json,
        title,
        backend,
        stillWanted,
      );
      return (
        this.ownerStillLive(backend) &&
        tab !== undefined &&
        this.tabs.get().includes(tab)
      );
    } catch (e) {
      if (this.ownerStillLive(backend) && stillWanted()) {
        this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
          diag(
            "error",
            "validation",
            "history.openFailed",
            failureMessage(e, "The run workflow could not be opened."),
          ),
        ]);
      }
      return false;
    }
  }

  /**
   * Explicitly resubmit an interrupted run: reopen the exact producing
   * workflow (same path as openRunWorkflow, drift diagnostics included)
   * and queue the opened tab through the normal compile/submit pipeline.
   * This is a FRESH submission with a new job identity - the server never
   * resumes interrupted work, by contract (Dinkster #556). Compile problems
   * refuse the queue exactly as a manual run would; the opened tab stays
   * so the user can inspect them.
   */
  async resubmitRunWorkflow(runId: string, owner: string): Promise<boolean> {
    const opened = await this.openRunWorkflow(runId, owner);
    if (!opened) return false;
    const tab = this.activeTab();
    if (!tab) return false;
    await this.queue(tab);
    return true;
  }

  private async confirmRemovedHistoryExecutions(
    backend: Extract<Backend, { protocol: "dinkster" }>,
    runId?: string,
  ): Promise<void> {
    const candidates = this.executionList().filter(
      (execution) =>
        execution.ref.connection === backend.id &&
        execution.status !== "queued" &&
        execution.status !== "running" &&
        execution.jobRef !== undefined &&
        (runId === undefined || execution.jobRef === runId),
    );
    const removed = await Promise.all(
      candidates.map(async (execution) => {
        try {
          return (await backend.connection.getHistoryRun(
            execution.jobRef!,
            LIBRARY_SCOPE,
          )) === undefined
            ? execution.key
            : undefined;
        } catch {
          return undefined;
        }
      }),
    );
    if (!this.ownerStillLive(backend)) return;
    this.hiddenHistoryExecutions.update(
      (keys) =>
        new Set([...keys, ...removed.filter((key) => key !== undefined)]),
    );
  }

  /**
   * Delete ONE durable run record (never asset bytes or library records,
   * by contract). False on miss - already gone elsewhere is not an error.
   */
  async deleteHistoryRun(runId: string, owner: string): Promise<boolean> {
    const backend = this.ownedLibraryBackend(owner);
    if (!backend) return false;
    try {
      const deleted = await backend.connection.deleteHistoryRun(
        runId,
        LIBRARY_SCOPE,
      );
      if (deleted) {
        clearExecutionResultJobRef(backend.id, runId);
      }
      return deleted;
    } catch (e) {
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "validation",
          "history.deleteFailed",
          failureMessage(e, "The run record could not be deleted."),
        ),
      ]);
      throw e;
    } finally {
      await this.confirmRemovedHistoryExecutions(backend, runId);
      this.backendsTick.update((v) => v + 1);
    }
  }

  /**
   * Clear finished records across the durable history scope immediately;
   * pending runs, asset bytes and library records survive by contract.
   */
  async clearRunHistory(owner: string): Promise<number> {
    const backend = this.ownedLibraryBackend(owner);
    if (!backend) throw new Error("The machine is no longer available.");
    try {
      const deleted = await backend.connection.clearHistory({
        scope: LIBRARY_SCOPE,
      });
      clearExecutionResults(backend.id);
      return deleted;
    } catch (e) {
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "validation",
          "history.clearFailed",
          failureMessage(e, "Run history could not be cleared."),
        ),
      ]);
      throw e;
    } finally {
      await this.confirmRemovedHistoryExecutions(backend);
      this.backendsTick.update((v) => v + 1);
    }
  }

  /**
   * The submit-time sourceDocument stamp for a native backend: upload the
   * stamped document (content-addressed and cached per revision+schema, so
   * an unchanged document never re-uploads) and hand back its digest.
   * ADVISORY by contract - any failure, including a server without
   * --library-root, degrades to an unstamped submission, never a blocked
   * queue.
   */
  private async sourceDocumentFor(
    tab: Tab,
    backend: Extract<Backend, { protocol: "dinkster" }>,
  ): Promise<{ sourceDocument: string } | undefined> {
    const revision = tab.store.revision;
    const snapshot = tab.store.doc;
    const registry = this.registryForTab(tab);
    const schemaHash = registry?.hash;
    const project = activeProjectId();
    const generation = this.assetConnectionGenerations.get(backend.connection);
    const current = (): boolean =>
      !this.disposed &&
      activeProjectId() === project &&
      this.backendFor(backend.id) === backend &&
      this.assetConnectionGenerations.get(backend.connection) === generation;
    const cached = this.sourceDocCache.get(tab);
    try {
      const document = this.stampedDocumentOf(tab);
      const digest =
        cached?.connection === backend.connection &&
        cached.revision === revision &&
        cached.schemaHash === schemaHash &&
        cached.document === snapshot &&
        cached.project === project &&
        cached.generation === generation
          ? cached.digest
          : await backend.connection.uploadAsset(JSON.stringify(document));
      if (!current()) return undefined;
      if (schemaHash !== undefined)
        this.sourceDocCache.set(tab, {
          connection: backend.connection,
          revision,
          schemaHash,
          digest,
          document: snapshot,
          project,
          generation,
        });
      return { sourceDocument: digest };
    } catch {
      return undefined; // absence of a stamp is fully valid
    }
  }

  /**
   * Advisory drift check: compare the document's environment
   * stamp (if any) against the tab's live registry and surface findings
   * in Problems. Never blocks anything - stamps are records, not identity.
   */
  private reportEnvironmentDrift(tab: Tab): void {
    const stamp = tab.store.doc.environment;
    if (!stamp) return;
    const reg = this.registryForTab(tab);
    if (!reg) return;
    const drift = environmentDrift(stamp, {
      resolve: reg.resolve,
      ...(reg.packs !== undefined ? { packs: reg.packs } : {}),
    })
      .filter(
        (entry) =>
          entry.code !== "env.node-missing" ||
          !reg.unreadableNodes?.has(String(entry.data?.["nodeType"])),
      )
      .flatMap((entry) => {
        if (typeof entry.data?.["nodeType"] !== "string") return [entry];
        const refs = Object.values(tab.store.doc.graphs).flatMap((graph) =>
          Object.values(graph.nodes)
            .filter((node) => node.type === entry.data!["nodeType"])
            .map((node) => ({ graphId: graph.id, nodeId: node.id })),
        );
        return refs.length === 0
          ? [entry]
          : refs.map((ref) => ({ ...entry, refs: [ref] }));
      });
    batch(() => {
      this.problems.update((problems) =>
        problems.filter(
          (entry) =>
            entry.owner !== tab.id ||
            entry.origin !== "environment" ||
            ![
              "env.node-missing",
              "env.node-drift",
              "env.pack-updated",
            ].includes(entry.code),
        ),
      );
      this.reportProblems(tab.id, drift);
    });
  }

  private readonly importGeometryWorker = new WorkflowViewWorker<
    WorkflowScenesInput,
    WorkflowScenes
  >(
    () => {
      throw new Error("Import geometry runs on the workflow thread");
    },
    workflowScenes,
    () => {},
    {
      receiveResult: receiveWorkflowScenes,
      thread: {
        pool: this.workflowThreads,
        kind: "scenes",
        priority: WORKFLOW_PRIORITY_DISPLAYED_SCENE,
      },
    },
  );
  private nextImportGeometry = 0;

  private importTranslations(
    registry: SchemaRegistry,
    translations: readonly ComfyTranslation[],
  ): readonly ComfyTranslation[] {
    const schemas = this.schemasWithReplacements(registry);
    const installed = [...schemas.values()].flatMap(
      (schema): ComfyTranslation[] => {
        const version =
          schema.pack === undefined
            ? undefined
            : registry.packs?.get(schema.pack)?.version;
        return [
          ...(schema.replacements ?? []).filter(
            (rule) => !isSameTypeMigration(rule),
          ),
          ...(schema.importRules ?? []),
        ].map((rule) => ({
          schema,
          rule,
          deferReplacement: !isImportRule(rule),
          ...(schema.pack !== undefined ? { pack: schema.pack } : {}),
          ...(version !== undefined ? { version } : {}),
        }));
      },
    );
    const installedSources = new Set([
      ...(registry.replacements?.sources ?? []),
      ...installed.map((record) => record.rule.from),
    ]);
    return [
      ...translations.filter(
        (record) => !installedSources.has(record.source ?? record.rule.from),
      ),
      ...installed,
    ];
  }

  private async importLegacy(
    json: unknown,
    registry: SchemaRegistry | undefined,
    translations: readonly ComfyTranslation[] = [],
    unavailable = false,
    backend?: Backend,
  ): Promise<ImportLitegraphResult> {
    if (!registry) {
      return {
        diagnostics: [
          diag(
            "error",
            "import",
            "import.registryMissing",
            "cannot translate a legacy litegraph workflow before node schemas are loaded",
          ),
        ],
      };
    }
    if (
      backend !== undefined &&
      registry.replacements !== undefined &&
      !this.loadedReplacementRules.has(registry) &&
      litegraphNeedsReplacementRules(json, registry.replacements.sources)
    ) {
      await this.ensureRegistryReplacements(backend, registry);
    }
    const activeSchemas = this.schemasWithReplacements(registry);
    const activeResolve = this.resolverWithReplacements(registry);
    const widgets = this.widgetRegistryForTab(undefined);
    const measures = canvasMeasures(() => widgets);
    const seedControllerEnabled = this.settings.get<boolean>(
      "features.seedController.enabled",
    );
    const mirrorPreviews = this.settings.get<boolean>(
      "execution.mirrorPreviews",
    );
    let canvas: HTMLCanvasElement | undefined;
    const sceneOf = (document: WorkflowDocument, graphId: string) => {
      const resolve = documentResolver(document, activeResolve);
      const scene = buildScene({
        document,
        graphId,
        resolve,
        tokens: defaultTokens,
        ...measures,
        seedControllerEnabled,
        renderVirtualNode: (node) =>
          this.virtualNodeKinds.get(node.type)?.render(node),
      });
      // Live formula mirrors reserve their result row even before they have a value.
      const outputTexts = mirrorPreviews
        ? Object.fromEntries(
            scene.nodes.flatMap((node) => {
              const schema = resolve(node.node.type);
              return schema !== undefined && supportsFormulaMirror(schema)
                ? [[node.id, { text: "" }]]
                : [];
            }),
          )
        : {};
      return CanvasRenderer.sceneWithBodyRegions(
        scene,
        (canvas ??= globalThis.document.createElement("canvas")),
        defaultTokens,
        {},
        outputTexts,
      );
    };
    const repeatGeometry = importedRepeatGeometry(sceneOf);
    let deadline = performance.now() + 8;
    const result = await importLitegraphAsync(
      async () => {
        if (performance.now() < deadline) return;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        deadline = performance.now() + 8;
      },
      json as JsonObject,
      activeResolve,
      undefined,
      this.importTranslations(registry, translations),
      activeSchemas.values(),
      repeatGeometry.layout,
    );
    let importedDocument = result.document;
    if (importedDocument !== undefined) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      importedDocument = repeatGeometry.finish(importedDocument);
      const { boundaryPositionsFor } = this.geometryResolvers(registry.resolve);
      const schemas = usedSchemasForDocument(
        importedDocument,
        (type) => this.virtualNodeSchema(type) ?? registry.schemas.get(type),
      );
      const importLineage = importedDocument.lineage;
      this.workflowThreads.pinLineage(importLineage);
      const key = `import:${++this.nextImportGeometry}`;
      try {
        for (const graphId of Object.keys(importedDocument.graphs)) {
          const boundary = importedDocument.view.graphs[graphId]?.boundary;
          if (this.disposed) return result;
          const needsBoundary =
            importedDocument.graphs[graphId]?.boundary &&
            !(boundary?.inputs && boundary.outputs);
          const hasHelpers = result.helperGroups?.some(
            (group) => group.graphId === graphId,
          );
          if (!needsBoundary && !hasHelpers) continue;
          const input: WorkflowScenesInput = {
            document: importedDocument,
            schemas,
            typeDisplayNames: registry.resolve.typeDisplayNames,
            typeAcceptance: registry.resolve.typeAcceptance?.(),
            locale: activeLocale.get().tag,
            seedControllerEnabled,
            schemasPending: false,
            live: false,
            onlyCurrent: true,
            ...(hasHelpers ? { importMirrorPreviews: mirrorPreviews } : {}),
            current: { graphId, path: [], presentation: {} },
          };
          const read = (query: ViewRead): unknown => {
            switch (query.method) {
              case "measure":
                return measures.measure(
                  ...(query.args as Parameters<typeof measures.measure>),
                );
              case "widgetMeasure":
                return measures.widgetMeasure(
                  ...(query.args as Parameters<typeof measures.widgetMeasure>),
                );
              case "representations":
                return measures.widgetMeasure.representations?.(
                  ...(query.args as Parameters<
                    NonNullable<typeof measures.widgetMeasure.representations>
                  >),
                );
              case "unavailable":
                return measures.widgetMeasure.unavailable?.(
                  ...(query.args as Parameters<
                    NonNullable<typeof measures.widgetMeasure.unavailable>
                  >),
                );
              case "virtual":
                return this.virtualNodeKinds
                  .get((query.args[0] as NodeData).type)
                  ?.render(query.args[0] as NodeData);
              default:
                return undefined;
            }
          };
          await this.importGeometryWorker.snapshot(key, input, "", read)
            .completion;
          if (this.disposed) return result;
          const snapshot = this.importGeometryWorker.snapshot(
            key,
            input,
            "",
            read,
          );
          const scene = snapshot.pending
            ? undefined
            : snapshot.result?.[0]?.scene;
          if (hasHelpers && scene !== undefined)
            importedDocument = importedHelperGeometry(
              importedDocument,
              result.helperGroups!,
              CanvasRenderer.sceneWithBodyRegions(
                scene,
                (canvas ??= globalThis.document?.createElement("canvas")),
                defaultTokens,
                {},
                snapshot.result?.[0]?.outputTexts,
              ),
              measures.widgetMeasure,
              result.diagnostics,
              true,
            );
          if (needsBoundary)
            importedDocument = initializeBoundaryViews(
              importedDocument,
              scene === undefined
                ? boundaryPositionsFor
                : () =>
                    Object.fromEntries(
                      scene.boundaryNodes.map((node) => [
                        node.side,
                        {
                          position: { x: node.x, y: node.y },
                          width: node.layout.width,
                        },
                      ]),
                    ) as ReturnType<typeof boundaryPositionsFor>,
              [graphId],
            ).doc;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      } finally {
        this.importGeometryWorker.release(key);
        const unpinTimer = setTimeout(() => {
          if (!this.disposed) {
            this.workflowThreads.unpinLineage(
              importLineage,
              new Set(this.tabs.get().map((tab) => tab.store.doc.lineage)),
            );
          }
        }, 5000);
        (unpinTimer as { unref?: () => void }).unref?.();
      }
    }
    if (unavailable && importedDocument !== undefined) {
      const nodes = Object.values(importedDocument.graphs).flatMap((graph) =>
        Object.values(graph.nodes)
          .filter(
            (node) =>
              !node.virtual &&
              !node.type.startsWith("#") &&
              registry.resolve(node.type)?.type !== node.type &&
              node.ext?.["importer.comfyTranslation"] === undefined,
          )
          .map((node) => [graph.id, node.id, node.type]),
      );
      if (nodes.length > 0)
        importedDocument = {
          ...importedDocument,
          ext: { ...importedDocument.ext, [INCOMPLETE_IMPORT_EXT_KEY]: nodes },
        };
    }
    const imported = {
      ...result,
      ...(importedDocument === undefined ? {} : { document: importedDocument }),
      diagnostics: result.diagnostics.filter(
        (entry) => entry.code !== "replace.case.warning",
      ),
    };
    if (!unavailable) return imported;
    return {
      ...imported,
      diagnostics: imported.diagnostics.map((entry) =>
        entry.code === "import.schema.missing"
          ? {
              ...entry,
              code: "import.registry.unreachable",
              message: `registry could not be reached; ${entry.message}`,
              data: { ...entry.data, detail: entry.message },
            }
          : entry,
      ),
    };
  }

  /**
   * Register frontend-provided node schemas (extensions and frontend-only
   * node types). They layer OVER the backend registry: same resolve path,
   * no special-casing anywhere downstream.
   */
  registerSchemas(schemas: readonly NodeSchema[]): void {
    for (const s of schemas) this.extraSchemas.set(s.type, s);
    this.extraSchemasRevision++;
    // Extras layer over EVERY backend's registry: frontend-only node types
    // exist regardless of which server a tab targets.
    for (const backend of this.backends.get()) {
      const reg = backend.registry.get();
      if (reg) {
        const source = this.packLocaleSources.get(reg);
        const layered = this.layerExtraSchemas(reg);
        if (source !== undefined) {
          const layeredSource = this.layerExtraSchemas(source);
          this.packLocaleSources.set(layered, layeredSource);
          this.rememberPackLocaleOverlay(
            layeredSource,
            activeLocale.get().tag,
            layered,
          );
        }
        backend.registry.set(layered);
        backend.invalidateRemoteChoices();
        if (backend.protocol === "dinkster")
          void this.checkProjectNeeds(backend, undefined, undefined, true);
      }
    }
  }

  private readonly extraSchemas = new Map<string, NodeSchema>();
  private extraSchemasRevision = 0;
  private readonly layeredSchemas = new WeakMap<
    SchemaRegistry,
    {
      readonly revision: number;
      readonly layered: SchemaRegistry;
    }
  >();

  private layerExtraSchemas(reg: SchemaRegistry): SchemaRegistry {
    if (this.extraSchemas.size === 0) return reg;
    const cached = this.layeredSchemas.get(reg);
    if (cached !== undefined && cached.revision === this.extraSchemasRevision)
      return cached.layered;
    const extras = new Map(this.extraSchemas);
    const schemas = new Map([...reg.schemas, ...extras]);
    const resolve = Object.assign(
      (type: string) => extras.get(type) ?? reg.resolve(type),
      {
        typeAcceptance: () => reg.resolve.typeAcceptance?.(),
        forEditorRole: (role: string) =>
          schemaForEditorRole(schemas.values(), role),
        ...(reg.typeDisplayNames === undefined
          ? {}
          : { typeDisplayNames: reg.typeDisplayNames }),
      },
    );
    const layered: SchemaRegistry = {
      ...reg,
      schemas,
      resolve,
    };
    this.layeredSchemas.set(reg, {
      revision: this.extraSchemasRevision,
      layered,
    });
    return layered;
  }

  /** Locale labels do not change the schema snapshot used for asset admission. */
  private readonly packLocaleSources = new WeakMap<
    SchemaRegistry,
    SchemaRegistry
  >();
  private readonly packLocaleOverlays = new WeakMap<
    SchemaRegistry,
    Map<string, SchemaRegistry>
  >();

  private cachedPackLocaleOverlay(
    source: SchemaRegistry,
    locale = activeLocale.get().tag,
  ): SchemaRegistry | undefined {
    return this.packLocaleOverlays.get(source)?.get(locale);
  }

  private rememberPackLocaleOverlay(
    source: SchemaRegistry,
    locale: string,
    localized: SchemaRegistry,
  ): void {
    let byLocale = this.packLocaleOverlays.get(source);
    if (byLocale === undefined)
      this.packLocaleOverlays.set(source, (byLocale = new Map()));
    byLocale.set(locale, localized);
  }

  private publishPackLocaleOverlay(
    backend: Backend & { readonly protocol: "dinkster" },
    held: SchemaRegistry,
    localized: SchemaRegistry,
  ): void {
    if (localized === held) return;
    const ruleOffers = this.tabs
      .get()
      .filter(
        (tab) =>
          this.backendForTab(tab) === backend &&
          this.problemFixes.hasRuleOffers(tab),
      )
      .map((tab) => ({ tab, before: this.scanTabProblemFixes(tab) }));
    backend.registry.set(localized);
    for (const { tab, before } of ruleOffers)
      this.problemFixes.refreshRulePresentation(tab, before);
    backend.invalidateRemoteChoices();
  }

  private registryUnchanged(
    before: SchemaRegistry | undefined,
    after: SchemaRegistry | undefined,
  ): boolean {
    before = before && (this.packLocaleSources.get(before) ?? before);
    after = after && (this.packLocaleSources.get(after) ?? after);
    if (before === after) return true;
    if (before === undefined || after === undefined) return false;
    // A refetch can replace the registry without changing its admission contract.
    const content = (value: SchemaRegistry) => ({
      ...value,
      resolve: undefined,
      schemas: Object.fromEntries(value.schemas),
      packs: value.packs && Object.fromEntries(value.packs),
    });
    return canonicalJson(content(before)) === canonicalJson(content(after));
  }

  private async refreshPackLocaleOverlay(
    backend: Backend & { readonly protocol: "dinkster" },
    base: SchemaRegistry | undefined = backend.connection.currentRegistry,
  ): Promise<void> {
    const held = backend.registry.get();
    if (base === undefined || base.packs === undefined || held === undefined)
      return;
    const source = this.packLocaleSources.get(held) ?? held;
    const locale = activeLocale.get().tag;
    const cached = this.cachedPackLocaleOverlay(source, locale);
    if (cached !== undefined) {
      this.publishPackLocaleOverlay(backend, held, cached);
      return;
    }
    const current = (): boolean =>
      !this.disposed &&
      this.backends.get().includes(backend) &&
      backend.connection.currentRegistry === base &&
      backend.registry.get() === held;
    const catalogsByPack = new Map<string, readonly PackLocaleCatalog[]>();
    let catalogFailed = false;
    await Promise.all(
      [...base.packs].map(async ([packId, pack]) => {
        if (pack.locales === undefined) return;
        const catalogs: PackLocaleCatalog[] = [];
        for (const key of preferredPackLocaleKeys(
          locale,
          Object.keys(pack.locales),
        )) {
          const digest = pack.locales[key];
          if (digest === undefined) continue;
          try {
            const payload = await backend.connection.fetchPackLocaleCatalog(
              packId,
              digest,
            );
            if (payload !== undefined)
              catalogs.push(decodePackLocaleCatalog(payload));
          } catch {
            catalogFailed = true;
            // One unavailable or malformed immutable catalog falls through to
            // the next advertised locale without making the schema unusable.
          }
        }
        if (catalogs.length > 0) catalogsByPack.set(packId, catalogs);
      }),
    );
    if (!current() || activeLocale.get().tag !== locale) return;
    const localized =
      catalogsByPack.size === 0
        ? source
        : overlayPackLocales(source, catalogsByPack);
    if (localized !== source) this.packLocaleSources.set(localized, source);
    if (!catalogFailed)
      this.rememberPackLocaleOverlay(source, locale, localized);
    // No presentation changed; publishing would reload unrelated backend data.
    // An existing overlay must still be removed when this locale has no catalog.
    if (catalogsByPack.size === 0 && held === source) return;
    this.publishPackLocaleOverlay(backend, held, localized);
  }

  /**
   * Draw each backend's nodes from a kept node table until the backend
   * answers: this browser's copy or the table the always-on process recorded
   * from the engine, whichever was recorded last.
   */
  async loadKeptSchemas(
    readyToBuild?: Promise<unknown>,
    started?: Promise<unknown>,
  ): Promise<void> {
    const project = activeProjectId();
    await Promise.all(
      this.backends.get().map(async (backend) => {
        const provisional = (async () => {
          await started;
          if (
            this.disposed ||
            activeProjectId() !== project ||
            !this.backends.get().includes(backend) ||
            backend.registry.get() !== undefined
          )
            return undefined;
          const entry = await engineProvisionalNodesRead(
            backend.connection,
            project !== undefined ? `project:${project}` : "__default__",
            project,
            { swallowErrors: true },
          )();
          return entry?.payload;
        })();
        const browser = await readKeptSchemas(backend.baseUrl, project);
        await readyToBuild;
        if (
          this.disposed ||
          activeProjectId() !== project ||
          !this.backends.get().includes(backend)
        )
          return;
        if (browser !== undefined && backend.registry.get() === undefined)
          backend.keptRegistry.set(keptRegistry(backend.id, browser));
        const kept = newerKeptTable(browser, await provisional);
        if (
          this.disposed ||
          activeProjectId() !== project ||
          !this.backends.get().includes(backend) ||
          kept === undefined ||
          backend.registry.get() !== undefined
        )
          return;
        backend.keptRegistry.set(keptRegistry(backend.id, kept));
      }),
    );
  }

  async start(): Promise<void> {
    await Promise.all(this.backends.get().map((b) => this.startBackend(b)));
    // After the backends: rejoin probes talk to the same servers, and a
    // rejoined session's commands resolve against the loaded registries.
    await this.rejoinCollabSessions();
  }

  /** Connect a backend and load its schema registry; failures land in Problems. */
  async startBackend(backend: Backend): Promise<void> {
    this.startingBackends.add(backend);
    backend.connection.connect();
    if (backend.protocol === "dinkster") this.superviseBackend(backend);
    if (backend.protocol === "dinkster")
      await this.schemaRefreshes.get(backend)?.();
    else await this.loadBackendSchemas(backend);
  }

  private executionResultIdentity(
    backend: Backend,
    registry: SchemaRegistry | undefined = backend.registry.get(),
  ): ExecutionResultBackendIdentity | undefined {
    if (backend.protocol !== "dinkster" || registry?.server === undefined)
      return undefined;
    return {
      connection: backend.id,
      baseUrl: backend.baseUrl,
      clientId: `${this.backendClientId}:${backend.id}`,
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
  ): Promise<
    Parameters<ExecutionStore["restoreCompleted"]>[0] | null | undefined
  > {
    if (
      result.ref.connection !== backend.id ||
      result.proof.connection !== backend.id ||
      result.proof.schemaHash !== registry.hash
    )
      return undefined;
    const history = await backend.connection.getHistoryRun(
      result.jobRef,
      LIBRARY_SCOPE,
    );
    if (
      history === undefined ||
      history.state !== "completed" ||
      (history.jobRef ?? history.runId) !== result.jobRef ||
      history.clientId !== result.backend.clientId ||
      history.jobId !== result.ref.prompt ||
      history.sourceDocument !== result.sourceDocument ||
      history.principalId !== result.submittedBy?.principalId ||
      history.principalKind !== result.submittedBy?.kind
    )
      return undefined;
    if (!stillCurrent()) return null;
    const job = await backend.connection.fetchJob(result.ref.prompt);
    if (
      job === undefined ||
      job.state !== "completed" ||
      job.jobRef !== result.jobRef ||
      job.sourceDocument !== result.sourceDocument ||
      job.submittedBy?.principalId !== result.submittedBy?.principalId ||
      job.submittedBy?.kind !== result.submittedBy?.kind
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
    if (
      !compiled.ok ||
      canonicalJson(persistedCompileProof(compiled.artifact)) !==
        canonicalJson(result.proof)
    ) {
      return undefined;
    }

    const queries = new Map<string, Set<string>>();
    const addQueries = (
      byNode: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
    ): void => {
      for (const [nodeId, outputs] of Object.entries(byNode)) {
        let ids = queries.get(nodeId);
        if (!ids) queries.set(nodeId, (ids = new Set()));
        for (const outputId of Object.keys(outputs)) ids.add(outputId);
      }
    };
    addQueries(result.outputs);
    addQueries(
      Object.fromEntries(
        Object.entries(result.nodes).map(([nodeId, progress]) => [
          nodeId,
          progress.outputs ?? {},
        ]),
      ),
    );
    if (workspaceRecord(job.outputs))
      addQueries(
        job.outputs as Readonly<
          Record<string, Readonly<Record<string, unknown>>>
        >,
      );
    if ([...queries.values()].reduce((total, ids) => total + ids.size, 0) > 512)
      return undefined;

    const jobNodes = nodeStatesFromDinksterJob(job);
    const nodes: Record<string, NodeProgress> = {};
    const outputs: Record<string, Record<string, unknown>> = {};
    for (const [nodeId, outputIds] of queries) {
      const progress = jobNodes[nodeId];
      if (progress?.state !== "done" && progress?.state !== "cached") continue;
      if (progress.unmadeOutputs?.length)
        nodes[nodeId] = {
          state: progress.state,
          unmadeOutputs: progress.unmadeOutputs,
        };
      for (const outputId of outputIds) {
        if (!stillCurrent() || !this.store.canRestoreCompleted(result.ref))
          return null;
        const peek = await backend.connection
          .values()
          .peek({ jobId: result.ref.prompt, nodeId, outputId });
        if (!stillCurrent() || !this.store.canRestoreCompleted(result.ref))
          return null;
        if (!peek.available) {
          if (
            peek.status === 0 ||
            peek.status === 408 ||
            peek.status === 429 ||
            peek.status >= 500 ||
            peek.reason === "malformed-response"
          )
            return null;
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
    for (const artifact of job.artifacts ?? []) {
      const progress = jobNodes[artifact.nodeId];
      if (
        (progress?.state === "done" || progress?.state === "cached") &&
        nodes[artifact.nodeId] === undefined
      ) {
        nodes[artifact.nodeId] = progress;
      }
    }
    if (Object.keys(nodes).length === 0) return undefined;
    return {
      ref: result.ref,
      artifact: compiled.artifact,
      nodes,
      outputs,
      artifacts: job.artifacts ?? [],
      ...(result.submittedBy === undefined
        ? {}
        : { submittedBy: result.submittedBy }),
      automaticValues: automaticValuesOfJob(job),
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

  private refreshPersistedExecutionResults(): void {
    for (const backend of this.backends.get()) {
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
            !this.disposed &&
            this.backends.get().includes(backend)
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

  private async restoreExecutionResults(
    backend: Backend & { readonly protocol: "dinkster" },
    registry: SchemaRegistry,
    schemasCurrent: () => boolean,
  ): Promise<void> {
    const identity = this.executionResultIdentity(backend, registry);
    if (identity === undefined || !schemasCurrent()) return;
    const project = activeProjectId();
    let connectionChanged = false;
    const unsubscribe = backend.connection.status.subscribe(() => {
      connectionChanged = true;
    });
    const current = (): boolean => {
      const held = backend.registry.get();
      return (
        !this.disposed &&
        !connectionChanged &&
        activeProjectId() === project &&
        this.backends.get().includes(backend) &&
        schemasCurrent() &&
        (held === registry ||
          (held !== undefined && this.packLocaleSources.get(held) === registry))
      );
    };
    this.pendingResultRestorations += 1;
    try {
      for (const result of loadExecutionResults(identity)) {
        if (!current()) return;
        if (!this.store.canRestoreCompleted(result.ref)) continue;
        let held = this.store.get(result.ref);
        const resultCurrent = (): boolean =>
          current() && this.store.get(result.ref) === held;
        try {
          const source = await backend.connection.fetchAssetText(
            result.sourceDocument,
          );
          if (!current()) return;
          if (source === undefined) {
            removeExecutionResult(result);
            continue;
          }
          let document: WorkflowDocument;
          try {
            const loaded = loadDocument(JSON.parse(source) as unknown).document;
            if (loaded === undefined) {
              removeExecutionResult(result);
              continue;
            }
            document = loaded;
          } catch {
            removeExecutionResult(result);
            continue;
          }
          const restored = await this.validatedExecutionResult(
            backend,
            registry,
            result,
            resultCurrent,
            document,
          );
          if (restored === null || !resultCurrent()) continue;
          if (restored === undefined) removeExecutionResult(result);
          else if (this.store.canRestoreCompleted(restored.ref)) {
            this.retainedRegistries.set(restored.artifact, registry);
            this.store.restoreCompleted(restored);
            held = this.store.get(restored.ref);
            // Hydrated results do not enter reconnect reconciliation; recover
            // their coded warnings from the optional durable journal here.
            void backend.connection
              .backfillRunLog(restored.jobRef, LIBRARY_SCOPE)
              .catch(() => {});
          }
        } catch {
          // A transport failure proves nothing; retry the persisted result on a later reload.
        }
      }
    } finally {
      this.pendingResultRestorations -= 1;
      unsubscribe();
    }
  }

  /** Retry one live backend's schema request without changing its connection. */
  async refreshBackendSchemas(backend: Backend): Promise<void> {
    if (!this.backends.get().includes(backend)) return;
    if (backend.protocol === "dinkster")
      invalidateStoreDomains(backend.connection, ["nodes"]);
    await this.loadBackendSchemas(backend, true);
  }

  /** Latest schema request per backend; older completions cannot replace it. */
  private readonly schemaRequests = new WeakMap<Backend, object>();
  private readonly schemaRefreshes = new WeakMap<
    Backend,
    () => Promise<void>
  >();
  private readonly startingBackends = new WeakSet<Backend>();
  private readonly backendServerLives = new WeakMap<Backend, number>();
  private readonly comfyTranslationLoads = new WeakMap<
    Backend,
    {
      readonly life: number;
      readonly prefix: string;
      readonly promise: Promise<void>;
    }
  >();

  private readonly comfyTranslationRequests = new WeakMap<Backend, object>();

  async retryComfyTranslations(backend: Backend): Promise<void> {
    if (
      !this.backends.get().includes(backend) ||
      backend.comfyTranslationsLoading.get()
    )
      return;
    await this.loadComfyTranslations(backend, () => true, true);
  }

  private loadComfyTranslations(
    backend: Backend,
    _generationCurrent: () => boolean,
    force = false,
  ): Promise<void> {
    const life = this.backendServerLives.get(backend) ?? 0;
    const prefix = this.settings.get<string>("search.registryUrl");
    const existing = this.comfyTranslationLoads.get(backend);
    if (
      !force &&
      existing !== undefined &&
      existing.life === life &&
      existing.prefix === prefix &&
      (backend.comfyTranslationsLoading.get() ||
        !backend.comfyTranslationsUnavailable.get())
    ) {
      return existing.promise;
    }
    const promise = this.runLoadComfyTranslations(
      backend,
      () => (this.backendServerLives.get(backend) ?? 0) === life,
    );
    this.comfyTranslationLoads.set(backend, { life, prefix, promise });
    return promise;
  }

  private async runLoadComfyTranslations(
    backend: Backend,
    generationCurrent: () => boolean,
  ): Promise<void> {
    const request = {};
    const prefix = this.settings.get<string>("search.registryUrl");
    this.comfyTranslationRequests.set(backend, request);
    backend.comfyTranslations.set([]);
    backend.comfyTranslationsUnavailable.set(true);
    backend.comfyTranslationsLoading.set(true);
    const current = (): boolean =>
      !this.disposed &&
      this.backends.get().includes(backend) &&
      generationCurrent() &&
      this.comfyTranslationRequests.get(backend) === request &&
      this.settings.get<string>("search.registryUrl") === prefix;
    try {
      const translations = await backend.connection.fetchComfyTranslations();
      if (!current()) return;
      backend.comfyTranslations.set(translations);
      backend.comfyTranslationsUnavailable.set(false);
      for (const tab of this.tabs.get()) {
        if (this.backendForTab(tab) !== backend || isReadOnlyTab(tab)) continue;
        await this.pendingSchemaProcessing.get(tab.id);
        while (
          current() &&
          this.tabs.get().includes(tab) &&
          this.incompleteImportSessions.has(tab.store)
        ) {
          const registry = this.registryForTab(tab);
          if (registry === undefined || this.workflowCatalogPending(tab)) break;
          const store = tab.store;
          const before = store.doc;
          if (
            registry.replacements !== undefined &&
            !this.loadedReplacementRules.has(registry) &&
            documentNeedsReplacementRules(
              before,
              registry.replacements.sources,
              registry.schemas,
            )
          ) {
            await this.ensureRegistryReplacements(backend, registry);
            if (!current()) return;
          }
          const invocation: CommandInvocation = {
            command: "import.complete",
            params: JSON.parse(
              JSON.stringify({
                translations: this.importTranslations(registry, translations),
                schemas: [...this.schemasWithReplacements(registry).values()],
                typeAcceptance: registry.resolve.typeAcceptance?.(),
              }),
            ) as Json,
          };
          const prepared = await this.prepareEditInBackground(
            tab,
            invocation,
            "automatic",
          );
          if (!current()) return;
          const outcome = prepared.ok ? prepared.commit() : prepared;
          if (
            !outcome.ok &&
            outcome.diagnostics.length > 0 &&
            outcome.diagnostics.every(
              (entry) => entry.code === "command.candidate.stale",
            )
          )
            continue;
          if (outcome.ok) {
            this.incompleteImportSessions.delete(store);
            const adjustments = Object.values(before.graphs).flatMap((graph) =>
              Object.values(graph.nodes)
                .filter(
                  (node) =>
                    outcome.doc.graphs[graph.id]?.nodes[node.id]?.type !==
                    node.type,
                )
                .map(
                  (node): Adjustment => ({
                    kind: "replaced",
                    graphId: graph.id,
                    nodeId: node.id,
                    node: node.title ?? node.type,
                    count: 1,
                    details: [],
                  }),
                ),
            );
            this.reportAdjustments(tab, outcome, adjustments);
          } else this.reportProblems(tab.id, outcome.diagnostics);
          break;
        }
      }
      for (const tab of this.tabs.get()) {
        if (this.backendForTab(tab) !== backend || isReadOnlyTab(tab)) continue;
        const deferred = this.deferredImportedRecoveries.get(tab.store);
        if (deferred !== undefined) deferred.registry = undefined;
      }
      await this.drainSchemaDiagnostics();
      if (!current()) return;
      for (const tab of this.tabs.get())
        if (this.backendForTab(tab) === backend)
          this.reportUnresolvedTypes(tab);
    } catch (error: unknown) {
      if (current())
        this.log(
          "warn",
          backend.label,
          `ComfyUI translation index unavailable: ${String(error)}`,
        );
    } finally {
      if (this.comfyTranslationRequests.get(backend) === request)
        backend.comfyTranslationsLoading.set(false);
    }
  }

  /** Latest worker request per backend; reconnects and schema refreshes retire older catalogs. */
  private readonly workerRequests = new WeakMap<Backend, object>();

  private invalidateWorkerCatalog(backend: Backend): void {
    this.workerRequests.set(backend, {});
    backend.workerCatalog.set({ status: "unsupported" });
  }

  private refreshWorkerCatalog(
    backend: Backend,
    registry: SchemaRegistry,
  ): void {
    const request = {};
    this.workerRequests.set(backend, request);
    if (
      backend.protocol !== "dinkster" ||
      !registry.graphFeatures?.includes(DINKSTER_GRAPH_FEATURE_PLACEMENT)
    ) {
      backend.workerCatalog.set({ status: "unsupported" });
      return;
    }
    backend.workerCatalog.set({ status: "loading" });
    const current = (): boolean =>
      this.backends.get().includes(backend) &&
      this.workerRequests.get(backend) === request;
    void backend.connection.fetchWorkers().then(
      (workers) => {
        if (current()) backend.workerCatalog.set({ status: "ready", workers });
      },
      (error: unknown) => {
        if (!current()) return;
        backend.workerCatalog.set({
          status: "error",
          message: failureMessage(error, "Workers could not be loaded."),
        });
      },
    );
  }

  /** Fetch schemas (+ native diagnostics); failures land in Problems - except
   * the supervisor's engine-not-ready gate, which the supervisor poll narrates
   * (and retries on ready) instead of a scary fetch-failed problem. */
  private async loadBackendSchemas(
    backend: Backend,
    forceTranslations = false,
  ): Promise<void> {
    const request = {};
    const catalogPrefix = this.settings.get<string>("search.registryUrl");
    this.schemaRequests.set(backend, request);
    this.invalidateWorkerCatalog(backend);
    backend.schemaState.set({ status: "loading" });
    const current = (): boolean =>
      !this.disposed &&
      this.backends.get().includes(backend) &&
      this.schemaRequests.get(backend) === request &&
      this.settings.get<string>("search.registryUrl") === catalogPrefix;
    try {
      void this.loadComfyTranslations(backend, current, forceTranslations);
      await migrateBrowserProjects(
        backend.connection,
        globalThis.localStorage,
        undefined,
        current,
      );
      if (!current()) return;
      const registry =
        backend.protocol === "dinkster"
          ? await engineSchemasRead(backend.connection)()
          : await backend.connection.fetchSchemas();
      if (!current()) return;
      await this.prepareExtensionWorld(backend, registry);
      if (!current()) return;
      const layered = this.layerExtraSchemas(registry);
      backend.registry.set(this.cachedPackLocaleOverlay(layered) ?? layered);
      backend.schemaState.set({ status: "ready" });
      backend.invalidateRemoteChoices();
      this.refreshWorkerCatalog(backend, layered);
      // Advisory and non-blocking: older native backends without the endpoint
      // simply report no problems, while v1's implementation is a no-op.
      backend.refreshDiagnostics();
      if (backend.protocol === "dinkster") {
        void this.refreshPackLocaleOverlay(backend, registry);
        await this.restoreExecutionResults(backend, layered, current);
        if (current())
          void this.checkProjectNeeds(backend, undefined, undefined, true);
      }
    } catch (e) {
      if (!current()) return;
      if (
        (e instanceof EngineNotReadyError || isLibraryPauseError(e)) &&
        backend.protocol === "dinkster"
      ) {
        backend.schemaState.set({ status: "waiting" });
        const reason =
          e instanceof EngineNotReadyError ? e.state : "library paused";
        this.log(
          "info",
          backend.label,
          `engine not ready (${reason}); waiting for the supervisor`,
        );
        return;
      }
      // Not a workflow problem: the Engine panel and status bar say it.
      backend.schemaState.set({ status: "error", ...schemaLoadFailure(e) });
      this.log(
        "error",
        backend.label,
        `node types could not be loaded: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      this.pruneExtensionWorlds();
    }
  }

  /** Active supervisor poll cancelers, keyed by backend. */
  private readonly supervisorPolls = new Map<ConnectionId, () => void>();

  /**
   * (Re)start the supervisor poll for a native backend. Stops itself when
   * there is no supervisor (standalone dinkster-serve) or nothing left to
   * narrate; see supervisor-poll.ts for the full lifecycle.
   */
  private superviseBackend(backend: Backend & { protocol: "dinkster" }): void {
    this.supervisorPolls.get(backend.id)?.();
    const socketToken = {};
    setSupervisorSocketOpen(
      backend.baseUrl,
      socketToken,
      backend.connection.status.get() === "connected",
    );
    const stopSocket = backend.connection.status.subscribe((status) => {
      setSupervisorSocketOpen(
        backend.baseUrl,
        socketToken,
        status === "connected",
      );
    });
    let stop: (() => void) | undefined;
    const stopStatus = subscribeSupervisorStatus(
      backend.baseUrl,
      (snapshot) => {
        const next = applySupervisorProbe(snapshot.probe, {
          connected: () => backend.connection.status.get() === "connected",
          get: () => backend.supervisor.get(),
          set: (status) => backend.supervisor.set(status),
          retryReady: () => {
            const state = backend.schemaState.get();
            return state.status === "error" && state.reason === "unanswered";
          },
          onReady: () => {
            // The 503 gate or a library pause may have deferred schema loading;
            // the engine answering healthy without a pause retries it.
            if (
              backend.registry.get() === undefined ||
              backend.schemaState.get().status !== "ready"
            ) {
              invalidateStoreDomains(backend.connection, ["nodes"]);
              void this.schemaRefreshes.get(backend)?.();
            }
          },
        });
        if (next === undefined) stop?.();
      },
    );
    stop = () => {
      stopStatus();
      stopSocket();
      setSupervisorSocketOpen(backend.baseUrl, socketToken, false);
      if (this.supervisorPolls.get(backend.id) === stop) {
        this.supervisorPolls.delete(backend.id);
      }
    };
    this.supervisorPolls.set(backend.id, stop);
  }

  /**
   * POST /supervisor/engine/restart for the selected engine, then
   * resume polling so the starting -> ready transition is narrated.
   */
  async restartEngine(backend: Backend): Promise<boolean> {
    if (backend.protocol !== "dinkster") return false;
    this.log("info", backend.label, "requesting engine restart");
    const result = await restartSupervisorEngine(backend.baseUrl);
    // Removal and re-addition can reuse a ConnectionId. Exact object liveness
    // prevents the retired request from cancelling or polling the new backend.
    if (!this.backends.get().includes(backend)) return false;
    if (!result.ok) {
      this.log(
        "error",
        backend.label,
        `engine restart failed: ${result.error}`,
      );
      this.reportProblems(GLOBAL_PROBLEMS_OWNER, [
        diag(
          "error",
          "runtime",
          "supervisor.restartFailed",
          `[${backend.label}] engine restart failed: ${result.error}`,
        ),
      ]);
      return false;
    }
    this.superviseBackend(backend);
    return true;
  }

  /** Held media facts; reading never starts a request or decodes a picture. */
  inputFactsForTab(
    tab: Tab,
    graphId: string,
    nodeId: string,
    path: string,
    display = false,
  ): ReturnType<NonNullable<ElaborateOptions["inputFacts"]>> {
    const graph = tab.store.doc.graphs[graphId];
    const resolve = (
      this.registryForTab(tab) ??
      (display ? this.keptRegistryForTab(tab) : undefined)
    )?.resolve;
    if (!graph || !resolve) return undefined;
    const backend = this.backendForTab(tab);
    const chosen = videoInputFacts(
      graph,
      resolve,
      display ? backend.fileFacts.displayRead : backend.fileFacts.read,
      nodeId,
      path,
    );
    return this.recordedInputFactsForTab(tab, graphId, nodeId, path, chosen);
  }

  /** Supplement captured graph facts only with matching completed-run output. */
  recordedInputFactsForTab(
    tab: Tab,
    graphId: string,
    nodeId: string,
    path: string,
    chosen: ReturnType<NonNullable<ElaborateOptions["inputFacts"]>>,
  ): ReturnType<NonNullable<ElaborateOptions["inputFacts"]>> {
    if (chosen && !chosen.pending?.length) return chosen;
    const backend = this.backendForTab(tab);
    const execution = this.executionForTab(tab);
    if (execution?.status !== "completed" || !execution.artifact) return chosen;
    const recorded = execution.artifact;
    const source = editorInputSource(
      this,
      tab,
      { graphId, nodeId, inputId: path },
      undefined,
      () => {
        const registry = this.registryForTab(tab);
        if (!registry) return undefined;
        const generation = backend.lookupGeneration.get();
        const extensions = this.extensionRevision.get();
        const cached = this.videoFactCompiles.get(tab);
        if (
          cached?.document === tab.store.doc &&
          cached.registry === registry &&
          cached.connection === backend.id &&
          cached.generation === generation &&
          cached.extensions === extensions &&
          cached.recorded === recorded
        )
          return cached.result;
        const input = this.compileInputForTab(tab, recorded.scope);
        // Compare upstream recipes without asking these same incoming facts recursively.
        const compiled =
          input && compile({ ...input, inputFacts: () => undefined });
        // Prompt recipes omit native region bodies and seed bindings. Compare
        // those too, without invalidating sources when downstream controls change.
        const regions = (graph: DinksterGraphWire | undefined): string =>
          canonicalJson({
            nodes: Object.fromEntries(
              Object.entries(graph?.nodes ?? {}).filter(([, entry]) =>
                isDinksterRegionEntry(entry),
              ),
            ),
            seedFields: graph?.seedFields ?? {},
          });
        const result =
          compiled?.ok &&
          regions(compiled.artifact.dinksterGraph) !==
            regions(recorded.dinksterGraph)
            ? undefined
            : compiled;
        this.videoFactCompiles.set(tab, {
          document: tab.store.doc,
          registry,
          connection: backend.id,
          generation,
          extensions,
          recorded,
          result,
        });
        return result;
      },
    );
    if (source?.kind !== "producer") return chosen;
    const descriptor =
      execution.outputs[source.query.nodeId]?.[source.query.outputId];
    const picture = pictureDescriptorFacts(descriptor);
    if (picture) return picture;
    if (
      !workspaceRecord(descriptor) ||
      descriptor["typeId"] !== "VIDEO" ||
      !workspaceRecord(descriptor["meta"])
    )
      return chosen;
    const facts = videoTiming(descriptor["meta"]);
    const { frameCount, frameCountKind: _kind, ...numeric } = facts;
    return {
      ...numeric,
      ...(frameCount === undefined ? {} : { frames: frameCount }),
    };
  }

  private readonly videoFactCompiles = new WeakMap<
    Tab,
    {
      document: WorkflowDocument;
      registry: SchemaRegistry;
      connection: ConnectionId;
      generation: number;
      extensions: number;
      recorded: CompileArtifact;
      result: CompileResult | undefined;
    }
  >();

  /**
   * The shared CompileInput for a tab's TARGET backend: its registry
   * resolve, identity, schema hash, and capability-negotiated graph wire
   * features (e.g. $typed). Queue compiles (compileTab) and would-run scope
   * previews (CanvasHost's selection highlight) both build from HERE so
   * they can never disagree on capabilities - a $typed-lowered workflow
   * must not preview as an error closure while the actual queue succeeds.
   */
  /** The list counts the last run gives each producer whose recipe is unchanged, worked out for one document. */
  private readonly lastRunEstimates = new WeakMap<
    Tab,
    {
      readonly document: WorkflowDocument;
      readonly registry: SchemaRegistry;
      readonly connection: ConnectionId;
      readonly execution: ExecutionState | undefined;
      readonly extensions: number;
      readonly facts: number;
      readonly files: number;
      readonly counts: ReturnType<typeof lastRunListCounts>;
      readonly fallback: ReturnType<typeof lastRunListCountChoices>;
    }
  >();

  /**
   * Without `lastRunEstimates` the last run's list counts are left out: the workers work them out for each wired part,
   * where the page would compile the whole workflow for them.
   */
  compileInputForTab(
    tab: Tab,
    scope: ExecutionScope,
    lastRunEstimates = true,
  ): CompileInput | undefined {
    const backend = this.backendForTab(tab);
    const registry = backend.registry.get();
    if (!registry) return undefined;
    const input: CompileInput = {
      document: tab.store.doc,
      revision: tab.store.revision,
      resolve: this.resolverWithVirtualNodes(registry.resolve),
      scope,
      connection: backend.id,
      schemaHash: registry.hash,
      // Capability-negotiated graph wire forms (e.g. $typed) are gated on
      // the TARGET backend's advertised features, exactly like the registry.
      ...(registry.graphFeatures
        ? { graphFeatures: registry.graphFeatures }
        : {}),
      // An automatic lookup field copied into another node passes on the
      // answer its row shows; a frozen view of a run calls no lookups.
      ...(tab.execution === undefined
        ? {
            lookupAnswers: lookupAnswersOf(backend.lookups),
            fileFacts: backend.fileFacts.read,
            inputFacts: (graphId: string, nodeId: string, path: string) =>
              this.inputFactsForTab(tab, graphId, nodeId, path),
          }
        : {}),
    };
    if (tab.execution !== undefined)
      return {
        ...input,
        listCountChoices:
          this.executionForTab(tab)?.artifact?.listCountChoices ?? {},
      };
    if (!lastRunEstimates) return input;
    const execution = this.executionForTab(tab);
    const hasListCounts =
      execution?.artifact !== undefined &&
      (execution.artifact.listCountChoices !== undefined ||
        Object.values(execution.nodes).some((node) =>
          Object.values(node.outputs ?? {}).some(
            (output) =>
              output.typeId.startsWith("list<") && output.length !== undefined,
          ),
        ));
    if (!hasListCounts) return input;
    // Verify the producer recipe without last-run estimates; asking the comparison
    // cache here would recursively compile this same tab. Several readers build this
    // input after one edit, so the answer is kept while everything the compile reads is the same.
    const extensions = this.extensionRevision.get();
    const facts = backend.lookupGeneration.get(),
      files = backend.fileFacts.generation.get();
    let estimates = this.lastRunEstimates.get(tab);
    if (
      estimates === undefined ||
      !sameExecutionDocument(estimates.document, input.document) ||
      estimates.registry !== registry ||
      estimates.connection !== backend.id ||
      estimates.execution !== execution ||
      estimates.extensions !== extensions ||
      estimates.facts !== facts ||
      estimates.files !== files
    ) {
      const comparison = compile({ ...input, pickCandidate: () => 0 });
      estimates = {
        document: input.document,
        registry,
        connection: backend.id,
        execution,
        extensions,
        facts,
        files,
        counts: lastRunListCounts(
          comparison.ok ? comparison.artifact : undefined,
          execution,
        ),
        fallback: lastRunListCountChoices(
          comparison.ok ? comparison.artifact : undefined,
          execution,
        ),
      };
      this.lastRunEstimates.set(tab, estimates);
    }
    const { counts, fallback } = estimates;
    return {
      ...input,
      ...(fallback === undefined ? {} : { listCountFallback: fallback }),
      ...(counts === undefined
        ? {}
        : {
            listCountEstimateOf: (instancePath, node, port) =>
              counts[occurrenceKey({ instancePath, node })]?.[port],
          }),
    };
  }

  /** Compile against the tab's TARGET backend: its registry, its identity. */
  compileTab(
    tab: Tab,
    scope: ExecutionScope = { kind: "full" },
    choices?: readonly SelectorChoice[],
    placement?: Readonly<Record<string, string>>,
  ): CompileResult | undefined {
    // Same registry read compileInputForTab makes (signals are synchronous):
    // captured here so the retained-registry association below is exact.
    const registry = this.backendForTab(tab).registry.get();
    const input = this.compileInputForTab(tab, scope);
    if (!registry || !input) return undefined;
    const result = compile({
      ...input,
      ...(placement === undefined ? {} : { placement }),
      ...(choices === undefined
        ? {}
        : {
            candidateOverride: ({
              graph,
              selector,
            }: {
              graph: string;
              selector: string;
            }) =>
              choices.find(
                (choice) =>
                  choice.graph === graph && choice.selector === selector,
              )?.candidate,
          }),
      // Random selector policies roll HERE, at the app boundary - compile is
      // pure and records the exact outcome in the artifact's `choices`, so a
      // frozen view always shows the branch THIS execution took. A fresh
      // queue is a fresh compile and rolls again (that is what 'random'
      // means); only the recorded artifact is stable.
      pickCandidate: ({ count }) => Math.floor(Math.random() * count),
    });
    // Retain the exact compile-time registry against the artifact OBJECT so
    // a frozen view of the run this compile may become resolves with it even
    // after the backend's schemas move (or a same-hash layered replacement
    // lands). Compile-time association is authoritative; installRun only
    // fills in for artifacts registered around this path.
    if (result.ok) this.retainedRegistries.set(result.artifact, registry);
    return result;
  }

  /**
   * Comparison compiles (exact live companion values): one full-scope
   * compile per (tab, revision, registry) reused across overlay refreshes.
   * NOT the queue path - queue() must always compile fresh (random policies
   * re-roll per queue); this cache only feeds recipe COMPARISON, where
   * liveExactnessFor rejects any random roll outright, so a cached roll can
   * never leak into an exactness verdict. Keyed by the Tab OBJECT (WeakMap):
   * a same-lineage replacement session restarts at revision 0, so an
   * id-keyed entry could answer a fresh session with the OLD session's
   * compile. Validated identical authority promotion carries comparison proof
   * only; the originating store identity still forces full artifacts to refresh.
   * Closed tabs collect without bookkeeping.
   */
  private comparisonCompiles = new WeakMap<
    Tab,
    ComparisonCompileEntry<CompileResult>
  >();
  /** Live compiles from the comparison worker, which hold only what the readers of the current document's recipe use. */
  private liveRecipes = new WeakMap<
    Tab,
    ComparisonCompileEntry<LiveRecipeResult>
  >();

  readonly comparisonCompilesChanged = createSignal(0);
  private readonly comparisonCompileWorker = new WorkflowViewWorker<
    LiveRecipeInput,
    SentLiveRecipe
  >(
    () => {
      throw new Error("Comparison compile runs on the workflow thread");
    },
    (input, read) => liveRecipe(input, undefined, read).result,
    () => {
      if (!this.disposed)
        this.comparisonCompilesChanged.update((version) => version + 1);
    },
    {
      executionOnly: true,
      thread: {
        pool: this.workflowThreads,
        kind: "liveRecipe",
        priority: WORKFLOW_PRIORITY_COMPILES,
      },
    },
  );
  private readonly pendingComparisonCompiles = new Map<
    Tab,
    {
      readonly document: WorkflowDocument;
      readonly connection: ConnectionId;
      readonly registry: SchemaRegistry;
      readonly extensions: number;
      readonly facts: number;
      readonly execution: ExecutionState | undefined;
      frame?: number | undefined;
      timer?: ReturnType<typeof setTimeout> | undefined;
    }
  >();

  /** Whether the problems of nodes that cannot run are the same as for an earlier version of the workflow. */
  private readonly availabilityStandsWorker = new WorkflowViewWorker<
    AvailabilityStandsInput,
    boolean
  >(
    () => {
      throw new Error("Availability checks run on the workflow thread");
    },
    (input, read) =>
      input.beforeEdit !== undefined &&
      availabilityStands(input, input.beforeEdit, read),
    () => {
      if (!this.disposed)
        this.comparisonCompilesChanged.update((version) => version + 1);
    },
    {
      executionOnly: true,
      thread: {
        pool: this.workflowThreads,
        kind: "availabilityStands",
        priority: WORKFLOW_PRIORITY_COMPILES,
      },
    },
  );
  private readonly availabilityDocumentTokens = new WeakMap<
    WorkflowDocument,
    number
  >();
  private lastAvailabilityDocumentToken = 0;
  private readonly availabilityPreviews = new WeakMap<
    Tab,
    {
      readonly document: WorkflowDocument;
      readonly registry: SchemaRegistry;
      readonly connection: ConnectionId;
      readonly extensions: number;
      readonly facts: number;
      readonly execution: ExecutionState | undefined;
      readonly diagnostics: readonly Diagnostic[];
    }
  >();

  /** Live occurrence diagnostics do not depend on node title overrides. */
  previewAvailabilityDiagnostics(tab: Tab): readonly Diagnostic[] | undefined {
    const registry = this.registryForTab(tab);
    if (!registry || this.disposed) return undefined;
    const connection = this.backendForTab(tab).id;
    const extensions = this.extensionRevision.get();
    const facts = this.backendForTab(tab).lookupGeneration.get();
    const execution = this.executionForTab(tab);
    const document = tab.store.doc;
    const cached = this.availabilityPreviews.get(tab);
    if (
      cached &&
      cached.registry === registry &&
      cached.connection === connection &&
      cached.extensions === extensions &&
      cached.facts === facts &&
      cached.execution === execution &&
      (sameExecutionDocument(cached.document, document) ||
        workflowNodeTitlesOnlyChanged(cached.document, document))
    ) {
      if (cached.document !== document)
        this.availabilityPreviews.set(tab, { ...cached, document });
      return cached.diagnostics;
    }
    // After an edit a worker compiles only the wired parts that changed, and the last answer stands when they compile as before.
    if (
      cached &&
      cached.registry === registry &&
      cached.connection === connection &&
      cached.extensions === extensions &&
      cached.facts === facts &&
      cached.execution === execution &&
      execution === undefined &&
      typeof Worker !== "undefined"
    ) {
      const input = this.selectionScopesInput(
        tab,
        [],
        document,
        cached.document,
      );
      if (!input) return undefined;
      const { nodeIds: _nodeIds, ...compileInput } = input;
      const backend = this.backendForTab(tab);
      let token = this.availabilityDocumentTokens.get(cached.document);
      if (token === undefined)
        this.availabilityDocumentTokens.set(
          cached.document,
          (token = ++this.lastAvailabilityDocumentToken),
        );
      const snapshot = this.availabilityStandsWorker.snapshot(
        tab.id,
        { ...compileInput, beforeEdit: cached.document },
        JSON.stringify([
          connection,
          registry.hash,
          extensions,
          compileInput.locale,
          backend.lookupGeneration.get(),
          backend.fileFacts.generation.get(),
          tab.execution,
          token,
        ]),
        this.selectionScopesReads(tab),
      );
      if (snapshot.pending || snapshot.result === undefined) return undefined;
      if (snapshot.result) {
        this.availabilityPreviews.set(tab, { ...cached, document });
        return cached.diagnostics;
      }
    }
    const result = this.previewComparisonCompile(tab);
    if (result === undefined) return undefined;
    const diagnostics = result.ok
      ? []
      : result.diagnostics.filter(isAvailabilityProblem);
    this.availabilityPreviews.set(tab, {
      document,
      registry,
      connection,
      extensions,
      facts,
      execution,
      diagnostics,
    });
    return diagnostics;
  }

  /** Paint edits first; comparison-only diagnostics and previews wait for a pause. */
  previewComparisonCompile(tab: Tab): LiveRecipeResult | undefined {
    const registry = this.registryForTab(tab);
    if (!registry || this.disposed || this.workflowCatalogPending(tab))
      return undefined;
    const extensions = this.extensionRevision.get();
    const backend = this.backendForTab(tab);
    const connection = backend.id;
    const facts = backend.lookupGeneration.get();
    const execution = this.executionForTab(tab);
    for (const cached of [
      this.liveRecipes.get(tab),
      this.comparisonCompiles.get(tab),
    ]) {
      if (
        cached &&
        sameExecutionDocument(cached.document, tab.store.doc) &&
        cached.connection === connection &&
        cached.registry === registry &&
        cached.extensions === extensions &&
        cached.facts === facts &&
        cached.execution === execution
      )
        return cached.result;
    }
    if (typeof Worker !== "undefined") {
      const input = this.selectionScopesInput(tab, [], tab.store.doc);
      if (!input) return undefined;
      const { nodeIds: _nodeIds, ...compileInput } = input;
      const signature = JSON.stringify([
        connection,
        registry.hash,
        extensions,
        compileInput.locale,
        backend.lookupGeneration.get(),
        backend.fileFacts.generation.get(),
        tab.execution,
      ]);
      const snapshot = this.comparisonCompileWorker.snapshot(
        tab.id,
        { ...compileInput, signature },
        signature,
        this.selectionScopesReads(tab),
      );
      if (snapshot.pending || snapshot.result === undefined) return undefined;
      const sent = snapshot.result;
      const result: LiveRecipeResult = sent.ok
        ? {
            ok: true,
            artifact: Object.freeze({
              ...sent.artifact,
              snapshot: tab.store.doc,
              revision: tab.store.revision,
            }),
          }
        : sent;
      this.liveRecipes.set(tab, {
        store: tab.store,
        revision: tab.store.revision,
        document: tab.store.doc,
        connection,
        registry,
        extensions,
        facts,
        execution,
        result,
      });
      return result;
    }
    const pending = this.pendingComparisonCompiles.get(tab);
    if (
      pending &&
      sameExecutionDocument(pending.document, tab.store.doc) &&
      pending.connection === connection &&
      pending.registry === registry &&
      pending.extensions === extensions &&
      pending.facts === facts &&
      pending.execution === execution
    )
      return undefined;
    if (pending?.frame !== undefined) cancelAnimationFrame(pending.frame);
    if (pending?.timer !== undefined) clearTimeout(pending.timer);
    const request: NonNullable<typeof pending> = {
      document: tab.store.doc,
      connection,
      registry,
      extensions,
      facts,
      execution,
    };
    this.pendingComparisonCompiles.set(tab, request);
    request.frame = requestAnimationFrame(() => {
      request.frame = undefined;
      request.timer = setTimeout(() => {
        this.pendingComparisonCompiles.delete(tab);
        if (
          this.disposed ||
          !this.tabs.get().includes(tab) ||
          !sameExecutionDocument(request.document, tab.store.doc) ||
          this.backendForTab(tab).id !== connection ||
          this.registryForTab(tab) !== registry ||
          this.extensionRevision.get() !== extensions
        )
          return;
        if (this.compileTabCached(tab) !== undefined) {
          this.comparisonCompilesChanged.update((version) => version + 1);
        }
      }, 100);
    });
    return undefined;
  }

  compileTabCached(tab: Tab): CompileResult | undefined {
    const registry = this.registryForTab(tab);
    if (!registry || this.workflowCatalogPending(tab)) return undefined;
    const extensions = this.extensionRevision.get();
    const cached = this.comparisonCompiles.get(tab);
    const connection = this.backendForTab(tab).id;
    const facts = this.backendForTab(tab).lookupGeneration.get();
    const execution = this.executionForTab(tab);
    if (
      cached &&
      cached.store === tab.store &&
      cached.revision === tab.store.revision &&
      cached.connection === connection &&
      cached.registry === registry &&
      cached.extensions === extensions &&
      cached.facts === facts &&
      cached.execution === execution
    ) {
      return cached.result;
    }
    const result = this.compileTab(tab);
    if (result) {
      this.comparisonCompiles.set(tab, {
        store: tab.store,
        revision: tab.store.revision,
        document: tab.store.doc,
        connection,
        registry,
        extensions,
        facts,
        execution,
        result,
      });
    }
    return result;
  }

  /** One full would-run projection per execution document and compile target. */
  private readonly scopeClosureWorker = new WorkflowViewWorker<
    ComparisonCompileInput,
    ScopeClosure | null
  >(
    () => {
      throw new Error("Scope closure runs on the workflow thread");
    },
    fullScopeClosure,
    () => {
      if (!this.disposed)
        this.comparisonCompilesChanged.update((version) => version + 1);
    },
    {
      executionOnly: true,
      thread: {
        pool: this.workflowThreads,
        kind: "scopeClosure",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );
  private readonly scopeClosureExecutions = new WeakMap<
    Tab,
    {
      readonly execution: ExecutionState | undefined;
      readonly generation: number;
    }
  >();
  private scopeClosures = new WeakMap<
    Tab,
    {
      revision: number;
      document: WorkflowDocument;
      schemaHash: string;
      connection: ConnectionId;
      graphFeatures: string;
      resolve: CompileInput["resolve"];
      facts: number;
      execution: ExecutionState | undefined;
      closure?: ScopeClosure;
    }
  >();

  private readonly scopeClosuresGiven = new WeakMap<
    Tab,
    { readonly result: ScopeClosure; readonly closure: ScopeClosure }
  >();
  scopeClosureCached(tab: Tab): ScopeClosure | undefined {
    const input = this.compileInputForTab(tab, { kind: "full" });
    if (!input || this.disposed) return undefined;
    if (typeof Worker !== "undefined") {
      if (!documentHasLazySelector(input.document, input.resolve))
        return undefined;
      const workerInput = this.selectionScopesInput(tab, []);
      if (!workerInput) return undefined;
      const { nodeIds: _nodeIds, ...projection } = workerInput;
      const backend = this.backendForTab(tab);
      const execution = this.executionForTab(tab);
      let held = this.scopeClosureExecutions.get(tab);
      if (!held || held.execution !== execution) {
        held = { execution, generation: (held?.generation ?? 0) + 1 };
        this.scopeClosureExecutions.set(tab, held);
      }
      const snapshot = this.scopeClosureWorker.snapshot(
        tab.id,
        projection,
        JSON.stringify([
          input.connection,
          input.schemaHash,
          input.graphFeatures,
          this.extensionRevision.get(),
          projection.locale,
          backend.lookupGeneration.get(),
          backend.fileFacts.generation.get(),
          projection.path,
          projection.graphStack,
          tab.execution,
          held.generation,
        ]),
        this.selectionScopesReads(tab),
      );
      // A previous document's inactive branches must not paint while this one is pending.
      if (snapshot.pending || snapshot.result == null) return undefined;
      // The same object while the answer and the revision are the same, so a reader can tell that nothing changed.
      const given = this.scopeClosuresGiven.get(tab);
      if (
        given !== undefined &&
        given.result === snapshot.result &&
        given.closure.revision === tab.store.revision
      )
        return given.closure;
      const closure = { ...snapshot.result, revision: tab.store.revision };
      this.scopeClosuresGiven.set(tab, { result: snapshot.result, closure });
      return closure;
    }
    const graphFeatures = JSON.stringify(input.graphFeatures ?? []);
    const facts = this.backendForTab(tab).lookupGeneration.get();
    const execution = this.executionForTab(tab);
    const cached = this.scopeClosures.get(tab);
    if (
      cached &&
      sameExecutionDocument(cached.document, input.document) &&
      cached.schemaHash === input.schemaHash &&
      cached.connection === input.connection &&
      cached.graphFeatures === graphFeatures &&
      cached.facts === facts &&
      cached.execution === execution &&
      cached.resolve === input.resolve
    ) {
      return cached.closure && cached.revision !== tab.store.revision
        ? { ...cached.closure, revision: tab.store.revision }
        : cached.closure;
    }
    // A full would-run compile per revision is only worth paying when the
    // document can actually produce lazy-selector cones. Selector-less
    // documents (the common case, incl. large graphs) provably yield an
    // empty inactiveExclusive map, so skip the compile entirely.
    const closure = documentHasLazySelector(input.document, input.resolve)
      ? scopeClosure(input)
      : undefined;
    this.scopeClosures.set(tab, {
      revision: tab.store.revision,
      document: input.document,
      schemaHash: input.schemaHash,
      connection: input.connection,
      graphFeatures,
      resolve: input.resolve,
      facts,
      execution,
      ...(closure ? { closure } : {}),
    });
    return closure;
  }

  readonly selectionScopesChanged = createSignal(0);
  private readonly selectionScopePreviews = new WeakMap<
    Tab,
    {
      readonly document: WorkflowDocument;
      readonly registry: SchemaRegistry | undefined;
      readonly extensions: number;
      readonly locale: string;
      readonly keys: Set<string>;
      readonly lookupGeneration: number;
      readonly fileGeneration: number;
      readonly execution: ReturnType<AppState["executionForTab"]>;
      readonly backend: ReturnType<AppState["backendForTab"]>;
      readonly frozenExecution: Tab["execution"];
      readonly generation: number;
      readonly read: (query: ViewRead) => unknown;
    }
  >();
  private readonly selectionScopesWorker = new WorkflowViewWorker<
    SelectionScopesInput,
    Omit<SelectionExecutionScopes, "analysis">
  >(
    () => {
      throw new Error("Selection scopes run on the workflow thread");
    },
    (input, read) => {
      const { analysis: _analysis, ...result } = selectionExecutionScopes(
        input,
        read,
      ) ?? { analysis: undefined };
      return result;
    },
    () => {
      if (!this.disposed)
        this.selectionScopesChanged.update((version) => version + 1);
    },
    {
      executionOnly: true,
      thread: {
        pool: this.workflowThreads,
        kind: "selectionScopes",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );

  private selectionScopesInput(
    tab: Tab,
    nodeIds: readonly string[],
    document = tab.store.doc,
    beforeEdit?: WorkflowDocument,
  ): SelectionScopesInput | undefined {
    if (this.workflowCatalogPending(tab)) return undefined;
    const input = this.compileInputForTab(tab, { kind: "full" }, false);
    const registry = this.registryForTab(tab);
    if (!input || !registry) return undefined;
    const backend = this.backendForTab(tab);
    const execution =
      tab.execution === undefined && backend.protocol === "dinkster"
        ? this.executionForTab(tab)
        : undefined;
    const ran =
      execution?.status === "completed"
        ? this.lastRunInput(execution)
        : undefined;
    const virtualSchemas = this.virtualNodeSchemas();
    return {
      document,
      schemas: usedSchemasForMap(
        document,
        registry.schemas,
        virtualSchemas,
        beforeEdit,
      ),
      virtualSchemas,
      typeDisplayNames: registry.resolve.typeDisplayNames,
      typeAcceptance: registry.resolve.typeAcceptance?.(),
      revision: input.revision,
      connection: input.connection,
      schemaHash: input.schemaHash,
      graphFeatures: input.graphFeatures,
      nodeIds,
      locale: activeLocale.get().tag,
      ...(input.listCountChoices === undefined
        ? {}
        : { listCountChoices: input.listCountChoices }),
      heldFacts: tab.execution === undefined,
      graphStack: tab.graphStack.get(),
      path: viewInstancePath(tab),
      ...(ran === undefined ? {} : { execution: ran }),
    };
  }

  /**
   * The schemas of the virtual node kinds and what the workers read of a run, each one object until it changes: a worker
   * is sent again only what is a different object, and the comparison worker patches its last compile only while
   * everything but the document is the same object.
   */
  private virtualSchemaMap:
    | {
        readonly revision: number;
        readonly schemas: ReadonlyMap<string, NodeSchema>;
      }
    | undefined;
  virtualNodeSchemas(): ReadonlyMap<string, NodeSchema> {
    const revision = this.extensionRevision.get();
    if (this.virtualSchemaMap?.revision !== revision) {
      this.virtualSchemaMap = {
        revision,
        schemas: new Map(
          [...this.virtualNodeKinds].map(([type, kind]) => [type, kind.schema]),
        ),
      };
    }
    return this.virtualSchemaMap.schemas;
  }
  private readonly lastRunInputs = new WeakMap<
    ExecutionState,
    {
      readonly from: readonly unknown[];
      readonly input: NonNullable<SelectionScopesInput["execution"]>;
    }
  >();
  private lastRunInput(
    execution: ExecutionState,
  ): SelectionScopesInput["execution"] {
    if (execution.artifact === undefined) return undefined;
    const from = [
      execution.artifact,
      execution.ref.connection,
      execution.nodes,
      execution.outputs,
    ];
    const known = this.lastRunInputs.get(execution);
    if (
      known !== undefined &&
      known.from.every((value, index) => value === from[index])
    )
      return known.input;
    const input = {
      artifact: execution.artifact,
      connection: execution.ref.connection,
      runtimeIds: [
        ...Object.keys(execution.nodes),
        ...Object.keys(execution.outputs),
      ],
      outputs: execution.outputs,
      nodes: execution.nodes,
    };
    this.lastRunInputs.set(execution, { from, input });
    return input;
  }

  private selectionScopesReads(tab: Tab): (query: ViewRead) => unknown {
    const backend = this.backendForTab(tab);
    const lookup =
      tab.execution === undefined
        ? lookupAnswersOf({ entry: backend.lookups.snapshot() })
        : undefined;
    const file =
      tab.execution === undefined ? backend.fileFacts.snapshot() : undefined;
    return ({ method, args }) =>
      method === "lookup"
        ? lookup?.(
            ...(args as Parameters<NonNullable<CompileInput["lookupAnswers"]>>),
          )
        : method === "file"
          ? file?.(
              ...(args as Parameters<NonNullable<CompileInput["fileFacts"]>>),
            )
          : undefined;
  }

  /** Availability is advisory; queue actions still validate the current document. */
  previewSelectionExecutionScopes(
    tab: Tab,
    nodeIds: readonly string[],
  ): Omit<SelectionExecutionScopes, "analysis"> | undefined {
    const document = tab.store.doc;
    const registry = this.registryForTab(tab);
    const extensions = this.extensionRevision.get();
    const locale = activeLocale.get().tag;
    const backend = this.backendForTab(tab);
    const lookupGeneration = backend.lookupGeneration.get();
    const fileGeneration = backend.fileFacts.generation.get();
    const execution = this.executionForTab(tab);
    const selection = JSON.stringify([...nodeIds].sort());
    let cached = this.selectionScopePreviews.get(tab);
    // Node positions and styling cannot change an execution closure. Keep the
    // answer across view-only commands, but never across semantic changes.
    const sameDocument =
      cached !== undefined && sameExecutionDocument(cached.document, document);
    if (
      !cached ||
      !sameDocument ||
      cached.registry !== registry ||
      cached.extensions !== extensions ||
      cached.locale !== locale ||
      cached.lookupGeneration !== lookupGeneration ||
      cached.fileGeneration !== fileGeneration ||
      cached.backend !== backend ||
      cached.frozenExecution !== tab.execution ||
      cached.execution?.key !== execution?.key ||
      cached.execution?.status !== execution?.status ||
      cached.execution?.artifact !== execution?.artifact ||
      cached.execution?.outputs !== execution?.outputs ||
      JSON.stringify(Object.keys(cached.execution?.nodes ?? {})) !==
        JSON.stringify(Object.keys(execution?.nodes ?? {}))
    ) {
      cached = {
        document,
        registry,
        extensions,
        locale,
        keys: cached?.keys ?? new Set(),
        lookupGeneration,
        fileGeneration,
        backend,
        frozenExecution: tab.execution,
        execution,
        generation: (cached?.generation ?? 0) + 1,
        read: this.selectionScopesReads(tab),
      };
      this.selectionScopePreviews.set(tab, cached);
    }
    const input = this.selectionScopesInput(tab, nodeIds, cached.document);
    if (!input) return undefined;
    const key = JSON.stringify([tab.id, selection]);
    cached.keys.add(key);
    const snapshot = this.selectionScopesWorker.snapshot(
      key,
      input,
      JSON.stringify([
        cached.generation,
        extensions,
        locale,
        input.connection,
        input.schemaHash,
        input.graphFeatures,
        input.path,
        input.graphStack,
        tab.execution,
      ]),
      cached.read,
    );
    return snapshot.pending ? undefined : snapshot.result;
  }

  /**
   * Derive the executable scopes for the current root-graph selection. A
   * subgraph instance expands to its descendant output occurrences because
   * instances themselves do not survive prompt flattening.
   */
  selectionExecutionScopes(
    tab: Tab,
    nodeIds: readonly string[],
  ): SelectionExecutionScopes | undefined {
    const input = this.selectionScopesInput(tab, nodeIds);
    return (
      input && selectionExecutionScopes(input, this.selectionScopesReads(tab))
    );
  }

  /** Queue the union of upstream closures of the selection minima. */
  async queueSelection(tab: Tab, nodeIds: readonly string[]): Promise<void> {
    if (this.hasPendingQueueSettle(tab)) {
      const settled = await this.settleWorkflow(tab);
      if (settled === undefined) return;
      tab = settled;
    }
    const scope = this.selectionExecutionScopes(tab, nodeIds)?.upTo;
    if (scope) await this.queue(tab, scope);
  }

  /** Queue the direct in-selection sinks of a contiguous selected range. */
  async queueSelectionBetween(
    tab: Tab,
    nodeIds: readonly string[],
  ): Promise<void> {
    if (this.hasPendingQueueSettle(tab)) {
      const settled = await this.settleWorkflow(tab);
      if (settled === undefined) return;
      tab = settled;
    }
    const scope = this.selectionExecutionScopes(tab, nodeIds)?.between;
    if (scope) await this.queue(tab, scope);
  }

  /** Queue outputs downstream of the selection maxima. */
  async queueSelectionOnwards(
    tab: Tab,
    nodeIds: readonly string[],
  ): Promise<void> {
    if (this.hasPendingQueueSettle(tab)) {
      const settled = await this.settleWorkflow(tab);
      if (settled === undefined) return;
      tab = settled;
    }
    const scopes = this.selectionExecutionScopes(tab, nodeIds);
    if (scopes?.fromOnwards)
      await this.queue(tab, scopes.fromOnwards, scopes.analysis.last);
  }

  /** Completion targets the exact live document owner and preserves later input edits. */
  private readonly advancementPlans = new Map<
    string,
    AdvancementPlan | BoardAdvancementPlan
  >();

  private dropAdvancement(key: string): void {
    const plan = this.advancementPlans.get(key);
    this.advancementPlans.delete(key);
    if (plan && "dispose" in plan) plan.dispose();
  }

  private boardAdvancementPlan(
    entry: BoardEntry,
    cardId: string,
    artifact: CompileArtifact,
  ): BoardAdvancementPlan {
    const card = entry.session.doc.items[cardId]!;
    if (card.kind !== "workflow" && card.kind !== "blueprint")
      throw new Error("Card is no longer available");
    const registry = this.retainedRegistries.get(artifact)!;
    const rows = buildParamRows(
      artifact.snapshot,
      documentResolver(artifact.snapshot, registry.resolve),
    );
    const steps = controllerAdvancementPlan(artifact.snapshot, artifact).map(
      (step) => {
        const row = rows.find(
          (row) =>
            row.kind === "live" &&
            row.entry.graphId === step.graphId &&
            row.entry.nodeId === step.nodeId &&
            row.valueKey === step.inputId,
        );
        return row ? { ...step, inputId: row.entry.inputId } : step;
      },
    );
    const invalid = new Set<AdvancementStep>();
    let replaced = false;
    const dispose = entry.session.document.subscribe((document) => {
      const latest = document.items[cardId];
      if (
        !latest ||
        latest.kind !== card.kind ||
        !jsonSameValue(latest.source, card.source)
      ) {
        replaced = true;
        return;
      }
      for (const step of steps) {
        const key = exposedKey(step);
        if (
          !jsonSameValue(latest.values[key], card.values[key]) ||
          latest.controllers?.[key] !== card.controllers?.[key]
        )
          invalid.add(step);
      }
    });
    return {
      dispose,
      apply: () => {
        dispose();
        if (replaced || !this.boards.entries.get().includes(entry)) return;
        const latest = entry.session.doc.items[cardId];
        if (!latest || latest.kind !== card.kind) return;
        const values = { ...latest.values };
        for (const step of steps) {
          if (invalid.has(step)) continue;
          values[exposedKey(step)] = step.value;
        }
        if (!jsonSameValue(values, latest.values))
          entry.session.dispatch({
            command: "board.card.inputs",
            params: { id: cardId, values },
          });
      },
    };
  }

  /**
   * Latest mutation generation by document path. Value equality alone has
   * an ABA hole (manual + then - returns to the queued value), so an
   * after-generate plan snapshots value and effective-mode generations.
   * Explicitly storing the same default mode is not an intent change.
   */
  private readonly controllerMutations = new WeakMap<
    DocumentSession,
    ControllerMutationState
  >();

  private trackControllerMutations(
    session: DocumentSession,
    state: ControllerMutationState,
  ): void {
    session.document.subscribe((document) => {
      for (const input of state.inputs.values()) {
        const value = controllerStoredValue(document, input);
        if (!Object.is(value, input.value)) {
          input.value = value;
          input.generation = ++state.next;
        }
      }
      for (const controller of state.controllers.values()) {
        const { input } = controller;
        const { mode } = effectiveControllerState(
          document,
          input.sources,
          input.widget,
          input.optional,
        );
        if (mode !== controller.mode) {
          controller.mode = mode;
          controller.generation = ++state.next;
        }
      }
    });
  }

  /**
   * Continue mutation tracking across a store swap: plans hold generation
   * snapshots taken against the old session, whose publications stop at
   * promotion. The SAME tracker state (inputs and counter) must observe the
   * promoted session's edits, or an ABA edit made after promotion (change,
   * then restore the queue-time value) becomes invisible to the guard.
   */
  private adoptControllerMutations(
    previous: DocumentSession,
    session: DocumentSession,
  ): void {
    const state = this.controllerMutations.get(previous);
    if (!state || this.controllerMutations.has(session)) return;
    this.controllerMutations.set(session, state);
    this.trackControllerMutations(session, state);
  }

  private controllerMutationState(
    session: DocumentSession,
  ): ControllerMutationState {
    let state = this.controllerMutations.get(session);
    if (!state) {
      state = { next: 0, inputs: new Map(), controllers: new Map() };
      this.controllerMutations.set(session, state);
      this.trackControllerMutations(session, state);
    }
    return state;
  }

  private controllerModeMutationGeneration(
    session: DocumentSession,
    input: ControllerInputProvenance,
  ): number {
    const state = this.controllerMutationState(session);
    const key = controllerSemanticsKey(input);
    let controller = state.controllers.get(key);
    if (!controller) {
      const { mode } = effectiveControllerState(
        session.doc,
        input.sources,
        input.widget,
        input.optional,
      );
      controller = { input, mode, generation: state.next };
      state.controllers.set(key, controller);
    }
    return controller.generation;
  }

  private controllerMutationGeneration(
    session: DocumentSession,
    step: AdvancementInputLocation,
  ): number {
    const state = this.controllerMutationState(session);
    const key = advancementInputKey(step);
    let input = state.inputs.get(key);
    if (!input) {
      input = {
        ...step,
        value: controllerStoredValue(session.doc, step),
        generation: state.next,
      };
      state.inputs.set(key, input);
    }
    return input.generation;
  }

  /** Mutation token for async widget compare-and-set plans (closes ABA edits). */
  widgetValueMutationGeneration(
    tab: Tab,
    graphId: string,
    nodeId: string,
    inputId: string,
  ): number {
    return this.controllerMutationGeneration(tab.store, {
      graphId,
      nodeId,
      inputId,
    });
  }

  private readonly completedComboRefreshPlans = new WeakSet<ComboRefreshPlan>();

  prepareComboRefresh(tab: Tab, route: string): ComboRefreshPlan | undefined {
    if (isReadOnlyTab(tab) || !this.tabs.get().includes(tab)) return undefined;
    if (!this.settings.get<boolean>("features.seedController.enabled"))
      return undefined;
    const backend = this.backendForTab(tab);
    const registry = this.registryForTab(tab);
    return registry
      ? comboRefreshAdvancementPlan(tab.store, route, backend, registry)
      : undefined;
  }

  completeComboRefresh(
    plan: ComboRefreshPlan | undefined,
    options: readonly string[],
    random: () => number = Math.random,
  ): CommandOutcome | Promise<CommandOutcome> | undefined {
    if (!plan || this.completedComboRefreshPlans.has(plan)) return;
    this.completedComboRefreshPlans.add(plan);
    if (!this.settings.get<boolean>("features.seedController.enabled")) return;
    const tab = this.liveTabContinuing(plan.session);
    if (!tab) return;
    if (
      this.backendForTab(tab) !== plan.backend ||
      this.registryForTab(tab) !== plan.registry
    )
      return;
    const invocation = comboRefreshAdvancement(
      tab.store.doc,
      plan,
      options,
      plan.registry.resolve,
      random,
    );
    if (invocation)
      return this.dispatchTo(tab, invocation, undefined, "automatic");
  }

  /**
   * Register a submitted run and its queue-time advancement plan in one
   * step - the single door through which app-submitted runs enter the
   * execution store, so registration and plan capture cannot disagree.
   * Convenience over prepare+install for callers (and tests) that hold the
   * tab at registration time; queue() prepares its plan at COMPILE time
   * instead, before any await, from the artifact's occurrence provenance.
   */
  registerRun(
    tab: Tab,
    ref: ExecutionRef,
    artifact: CompileArtifact,
    timestamp?: number,
  ): void {
    const plan = isReadOnlyTab(tab)
      ? undefined
      : this.preparedAdvancement(tab.store, artifact);
    this.installRun(ref, artifact, plan, timestamp);
  }

  /**
   * The queue-time advancement plan for a compiled run, derived from the
   * artifact's frozen SNAPSHOT and compiled occurrence view (never the live
   * document - submission awaits must not move the compare-and-set baseline).
   */
  private preparedAdvancement(
    session: DocumentSession,
    artifact: CompileArtifact,
  ): AdvancementPlan | undefined {
    if (!this.settings.get<boolean>("features.seedController.enabled"))
      return undefined;
    const steps = controllerAdvancementPlan(artifact.snapshot, artifact);
    if (steps.length === 0) return undefined;
    const generations = new Map(
      steps.flatMap((step) =>
        step.valueSources.map((source) => {
          const location = controllerSourceLocation(source);
          return [
            advancementInputKey(location),
            this.controllerMutationGeneration(session, location),
          ] as const;
        }),
      ),
    );
    const modeGenerations = new Map(
      steps.flatMap((step) =>
        step.controllers.map(
          (controller) =>
            [
              controllerSemanticsKey(controller),
              this.controllerModeMutationGeneration(session, controller),
            ] as const,
        ),
      ),
    );
    return { session, artifact, steps, generations, modeGenerations };
  }

  /**
   * Install the plan FIRST, then register: register() synchronously
   * republishes an execution whose terminal event beat the submit response,
   * and the subscriber must find the plan (completed) or drop it
   * (error/interrupted) in that same publication.
   */
  private installRun(
    ref: ExecutionRef,
    artifact: CompileArtifact,
    plan: AdvancementPlan | BoardAdvancementPlan | undefined,
    timestamp?: number,
    identity?: {
      readonly jobRef?: string;
      readonly sourceDocument?: string;
      readonly workflowName?: string;
      readonly submittedBy?: ExecutionSubmitter;
    },
  ): void {
    if (plan) this.advancementPlans.set(executionKey(ref), plan);
    // Belt-and-braces retention for artifacts that did not come through
    // compileTab: if the run's backend
    // still holds the registry the artifact compiled against, associate it
    // now. NEVER overwrite a compile-time association - the current registry
    // may be a same-hash impostor (layered replacement) by registration time.
    if (!this.retainedRegistries.has(artifact)) {
      const registry = this.backendFor(ref.connection)?.registry.get();
      if (registry && registry.hash === artifact.schemaHash)
        this.retainedRegistries.set(artifact, registry);
    }
    this.store.register(ref, artifact, timestamp, identity);
    this.workspaceEvents?.postMessage({
      source: this.workspaceActorId,
      kind: "register",
      ref,
      artifact: projectWorkspaceCompileArtifact(artifact),
      ...(timestamp === undefined ? {} : { timestamp }),
      ...(identity?.jobRef === undefined ? {} : { jobRef: identity.jobRef }),
      ...(identity?.sourceDocument === undefined
        ? {}
        : { sourceDocument: identity.sourceDocument }),
      ...(identity?.workflowName === undefined
        ? {}
        : { workflowName: identity.workflowName }),
    } satisfies WorkspaceExecutionMessage);
  }

  private receiveWorkspaceExecution(raw: unknown): void {
    if (
      !workspaceRecord(raw) ||
      !workspaceString(raw["source"]) ||
      raw["source"] === this.workspaceActorId
    )
      return;
    if (raw["kind"] === "event") {
      const event = decodeWorkspaceExecutionEvent(raw["event"]);
      if (event === undefined) return;
      this.applyWorkspaceExecutionEvent(event);
      return;
    }
    if (raw["kind"] !== "register") return;
    const registration = decodeWorkspaceRegistration(
      raw,
      (type) => this.virtualNodeSchema(type)?.virtual === true,
    );
    if (registration === undefined) return;
    const key = executionKey(registration.ref);
    this.pendingWorkspaceRegistrations.delete(key);
    this.pendingWorkspaceRegistrations.set(key, registration);
    if (this.pendingWorkspaceRegistrations.size > 200) {
      const oldest = this.pendingWorkspaceRegistrations.keys().next().value as
        | string
        | undefined;
      if (oldest !== undefined)
        this.pendingWorkspaceRegistrations.delete(oldest);
    }
    this.flushWorkspaceRegistrations(registration.ref.connection);
  }

  private flushWorkspaceRegistrations(connection: ConnectionId): void {
    const backend =
      this.backendFor(connection) ?? this.retiredBackends.get(connection);
    const registry = backend?.registry.get();
    if (registry === undefined) return;
    for (const [key, registration] of this.pendingWorkspaceRegistrations) {
      if (
        registration.ref.connection !== connection ||
        registration.schemaHash !== registry.hash
      )
        continue;
      const choices = new Map(
        registration.choices.map((choice) => [
          JSON.stringify([choice.graph, choice.selector]),
          choice.candidate,
        ]),
      );
      const result = compile({
        document: registration.snapshot,
        revision: registration.revision,
        resolve: registry.resolve,
        scope: registration.scope,
        connection,
        schemaHash: registry.hash,
        listCountChoices: registration.artifact.listCountChoices ?? {},
        candidateOverride: ({ graph, selector, candidates }) => {
          const selected = choices.get(JSON.stringify([graph, selector]));
          return selected !== undefined && candidates.includes(selected)
            ? selected
            : undefined;
        },
        pickCandidate: () => 0,
        ...(registry.graphFeatures
          ? { graphFeatures: registry.graphFeatures }
          : {}),
      });
      if (!result.ok) continue;
      const artifact = projectWorkspaceCompileArtifact(result.artifact);
      if (canonicalJson(artifact) !== canonicalJson(registration.artifact))
        continue;
      // The lookup calls depend on this window's answers, so they are compared
      // nowhere; kept on the run, this window still asks again where it differs.
      const registered =
        result.artifact.automaticCalls === undefined
          ? artifact
          : { ...artifact, automaticCalls: result.artifact.automaticCalls };
      this.retainedRegistries.set(registered, registry);
      this.hydrated.delete(key);
      this.store.register(
        registration.ref,
        registered,
        registration.timestamp,
        {
          ...(registration.jobRef === undefined
            ? {}
            : { jobRef: registration.jobRef }),
          ...(registration.sourceDocument === undefined
            ? {}
            : { sourceDocument: registration.sourceDocument }),
          ...(registration.workflowName === undefined
            ? {}
            : { workflowName: registration.workflowName }),
        },
      );
      this.pendingWorkspaceRegistrations.delete(key);
    }
  }

  private applyWorkspaceExecutionEvent(
    event: NormalizedEvent,
    onApplied?: () => void,
  ): void {
    if (this.publishWorkspaceExecutionEvent(event)) onApplied?.();
  }

  private publishWorkspaceExecutionEvent(event: NormalizedEvent): boolean {
    // Append-only events (activity, log) must apply exactly once across the
    // multi-window broadcast; everything else is idempotent per-key state.
    if (event.kind !== "activity" && event.kind !== "log") {
      this.store.apply(event);
      return true;
    }
    // Log records carry a per-job envelope seq: the only identity stable
    // across windows and replays (each window stamps its own arrival
    // timestamp at normalization, so clock-derived keys would double-apply).
    const key =
      event.kind === "log"
        ? `${executionKey(event.execution)}:log:${event.seq}`
        : `${executionKey(event.execution)}:${event.timestamp}:${JSON.stringify(event.activity)}`;
    if (this.workspaceExecutionEvents.has(key)) return false;
    this.workspaceExecutionEvents.add(key);
    if (this.workspaceExecutionEvents.size > 2_000) {
      const oldest = this.workspaceExecutionEvents.values().next().value as
        | string
        | undefined;
      if (oldest !== undefined) this.workspaceExecutionEvents.delete(oldest);
    }
    this.store.apply(event);
    return true;
  }

  /**
   * Apply a captured advancement plan exactly once (the plan is consumed
   * before any dispatch). Steps whose input no longer holds the queue-time
   * stored value OR effective controller mode - edited, reparked, deleted,
   * or in a closed session - are skipped; the survivors dispatch as one
   * atomic, undoable batch.
   */
  private applyAdvancement(key: string): void {
    const plan = this.advancementPlans.get(key);
    if (!plan) return;
    this.advancementPlans.delete(key);
    if ("apply" in plan) {
      if (this.settings.get<boolean>("features.seedController.enabled"))
        plan.apply();
      else plan.dispose();
      return;
    }
    // Disabling the controller mid-run suppresses in-flight plans too.
    if (!this.settings.get<boolean>("features.seedController.enabled")) return;
    const tab = this.liveTabContinuing(plan.session);
    if (!tab) return; // no live tab continues the planned document: never advance another one
    const input = this.compileInputForTab(tab, plan.artifact.scope);
    if (!input) return;
    const choices = new Map(
      (plan.artifact.choices ?? []).map((choice) => [
        JSON.stringify([choice.graph, choice.selector]),
        choice.candidate,
      ]),
    );
    const current = compile({
      ...input,
      candidateOverride: ({ graph, selector, candidates }) => {
        const selected = choices.get(JSON.stringify([graph, selector]));
        return selected !== undefined && candidates.includes(selected)
          ? selected
          : undefined;
      },
      pickCandidate: () => 0,
    });
    if (!current.ok) return;
    const liveControllerInputs = new Map(
      (current.artifact.provenance.controllerInputs ?? []).map((controller) => [
        controllerInputKey(controller.runtimeId, controller.terminal),
        controller,
      ]),
    );
    const doc = tab.store.doc;
    const applicable = plan.steps.filter((step) => {
      const graph = doc.graphs[step.graphId];
      if (!graph?.nodes[step.nodeId]) return false;
      if (controllerStoredValue(doc, step) !== step.expected) return false;
      const liveController = step.controllers.flatMap((queued) => {
        const live = liveControllerInputs.get(
          controllerInputKey(queued.runtimeId, queued.terminal),
        );
        return live !== undefined &&
          controllerSemanticsKey(live) === controllerSemanticsKey(queued)
          ? [live]
          : [];
      })[0];
      if (liveController === undefined) return false;
      if (
        this.controllerModeMutationGeneration(plan.session, liveController) !==
        plan.modeGenerations.get(controllerSemanticsKey(liveController))
      )
        return false;
      if (
        step.valueSources.some((source) => {
          const location = controllerSourceLocation(source);
          return (
            this.controllerMutationGeneration(plan.session, location) !==
            plan.generations.get(advancementInputKey(location))
          );
        })
      )
        return false;
      const state = effectiveControllerState(
        doc,
        liveController.sources,
        liveController.widget,
        liveController.optional,
      );
      return state.mode === step.mode && Object.is(state.current, step.current);
    });
    const invocation = advancementInvocation(applicable);
    if (invocation) this.dispatchTo(tab, invocation, undefined, "automatic");
  }

  private queueRefusalDiagnostics(
    tab: Tab,
    diagnostics: readonly Diagnostic[],
  ): readonly Diagnostic[] {
    const backend = this.backendForTab(tab);
    return diagnostics.map((diagnostic) => {
      if (
        diagnostic.code !== "compile.schema.unknown" ||
        diagnostic.severity !== "error"
      )
        return diagnostic;
      const nodeType = diagnostic.data?.["nodeType"];
      const occurrence = diagnostic.anchor?.occurrence;
      if (typeof nodeType !== "string" || occurrence === undefined)
        return diagnostic;
      return {
        ...diagnostic,
        message: `${nodeType} is not installed on ${backend.label}`,
      };
    });
  }

  private refuseQueue(tab: Tab, diagnostics: readonly Diagnostic[]): void {
    this.replaceProblems(tab.id, diagnostics);
    this.queueRefusal.set(tab);
  }

  /**
   * The nodes of a compiled run whose `widgetType` input holds its own value:
   * not driven by a wire or by the subgraph around it. Each comes with the
   * place its value is kept, which for a promoted input is outside the node.
   */
  private queueCaptureTargets(
    document: WorkflowDocument,
    resolve: SchemaResolver,
    artifact: CompileArtifact,
    widgetType: string,
  ): {
    readonly node: CompileArtifact["prompt"][string];
    readonly input: ReturnType<typeof inputsOf>[number];
    readonly location: { readonly graphId: string };
    readonly nodeId: string;
    readonly owner: {
      readonly graphId: string;
      readonly nodeId: string;
      readonly valueKey: string;
    };
  }[] {
    return Object.entries(artifact.prompt).flatMap(([runtimeId, node]) => {
      const schema = resolve(node.class_type);
      const input =
        schema &&
        inputsOf(schema).find((item) => item.widget?.widgetType === widgetType);
      if (input === undefined || Array.isArray(node.inputs[input.id]))
        return [];
      const occurrence = parseOccurrenceKey(
        artifact.provenance.toSource[runtimeId]!,
      );
      const location = resolveNodeOccurrence(document, occurrence)!;
      const graph = document.graphs[location.graphId]!;
      const target = { node: occurrence.node, port: asPortId(input.id) };
      const definitionDriven =
        Object.values(graph.links).some(
          (link) =>
            isPortEndpoint(link.to) &&
            link.to.node === target.node &&
            link.to.port === target.port,
        ) ||
        Object.values(graph.nets).some((net) =>
          net.sinks.some(
            (sink) => sink.node === target.node && sink.port === target.port,
          ),
        );
      if (occurrence.instancePath.length === 0 && definitionDriven) return [];
      if (occurrence.instancePath.length > 0) {
        const topology = effectiveOccurrenceTopology(document, resolve, {
          instancePath: occurrence.instancePath.slice(0, -1),
          node: occurrence.instancePath.at(-1)!,
        });
        if (
          effectiveTopologyDrivesPort(
            topology,
            graph.id,
            occurrence.instancePath,
            target,
          )
        )
          return [];
      }
      const view = occurrenceDynamicView(
        document,
        resolve,
        occurrence.instancePath,
      );
      const owner = view.valueOwners.get(occurrence.node)?.get(input.id) ?? {
        graphId: location.graphId,
        nodeId: occurrence.node,
        valueKey: input.id,
      };
      return [{ node, input, location, nodeId: occurrence.node, owner }];
    });
  }

  /**
   * Takes what a run needs from the user's devices and views as it is queued:
   * a webcam frame where capture on queue is on, and the image, mask and
   * normal of each 3D view that changed since its pictures were taken. They
   * are stored on their nodes in one step before the run is sent.
   */
  private captureQueueViews(
    owner: {
      readonly document: WorkflowDocument;
      readonly backend: Backend;
      readonly resolve: SchemaResolver;
      readonly current: () => boolean;
      readonly commit: (
        invocations: readonly CommandInvocation[],
      ) => Promise<WorkflowDocument>;
      readonly tab?: Tab;
    },
    artifact: CompileArtifact,
    signal: AbortSignal,
  ): Promise<WorkflowDocument> | undefined {
    const { backend, document, resolve } = owner;
    const captures: {
      owner: { graphId: string; nodeId: string; valueKey: string };
      width: number;
      height: number;
    }[] = [];
    const capturedOwners = new Map<string, { width: number; height: number }>();
    for (const { node, input, owner } of this.queueCaptureTargets(
      document,
      resolve,
      artifact,
      webcamKind.type,
    )) {
      // Capture on queue is the row the webcam widget reads under that part; without one, it never captures.
      const captureRow = input.widget?.reads?.["capture_on_queue"];
      if (captureRow === undefined || node.inputs[captureRow] !== true)
        continue;
      const key = JSON.stringify(owner);
      // The capture size comes from the rows the webcam widget reads; a part it does not name is absent.
      const dimension = (part: "width" | "height"): number => {
        const row = input.widget?.reads?.[part];
        const value = row === undefined ? undefined : node.inputs[row];
        return typeof value === "number" ? value : 0;
      };
      const dimensions = {
        width: dimension("width"),
        height: dimension("height"),
      };
      const previous = capturedOwners.get(key);
      if (previous !== undefined) {
        if (
          previous.width !== dimensions.width ||
          (dimensions.width !== 0 && previous.height !== dimensions.height)
        ) {
          throw new Error(
            "Cameras sharing a saved frame require matching dimensions; promote their image inputs separately.",
          );
        }
        continue;
      }
      capturedOwners.set(key, dimensions);
      captures.push({ owner, ...dimensions });
    }
    // A 3D view on its own input gives pictures; one that writes a separate state row stores its view only.
    const models =
      backend.protocol !== "dinkster"
        ? []
        : this.queueCaptureTargets(document, resolve, artifact, "LOAD_3D")
            .filter(
              ({ input }) =>
                input.widget?.writes === undefined ||
                Object.keys(input.widget.writes).length === 0,
            )
            .filter(
              (target, index, all) =>
                all.findIndex(
                  (other) =>
                    JSON.stringify(other.owner) ===
                    JSON.stringify(target.owner),
                ) === index,
            );
    if (captures.length === 0 && models.length === 0) return undefined;
    return (async () => {
      const invocations: CommandInvocation[] = [];
      const current = (): void => {
        signal.throwIfAborted();
        if (!owner.current()) {
          throw new Error(
            "Workflow or machine changed while capturing; queue again.",
          );
        }
      };
      for (const { owner, width, height } of captures) {
        const file = await captureWebcamFrame({ width, height }, signal);
        const ref = await backend.connection.uploadMediaAsset(file, {
          scope: "local",
          kind: "media/image",
          name: file.name,
          signal,
        });
        current();
        invocations.push({
          command: "node.setValue",
          params: {
            graphId: owner.graphId,
            nodeId: owner.nodeId,
            inputId: owner.valueKey,
            value: { ...ref },
          },
        });
      }
      if (models.length > 0) {
        const [
          { openLoad3dSource, Load3dSourceError },
          { mountModel3dViewer },
        ] = await Promise.all([
          import("./load3d-source.js"),
          import("./model3d-viewer.js"),
        ]);
        for (const {
          node,
          input,
          location,
          nodeId,
          owner: valueOwner,
        } of models) {
          const stored = node.inputs[input.id];
          const value: Record<string, Json> =
            typeof stored === "object" &&
            stored !== null &&
            !Array.isArray(stored)
              ? { ...(stored as Record<string, Json>) }
              : {};
          const pictureKeys = ["image", "mask", "normal", "pictures_view"];
          // A model a wire brings is known only once this run brings it, so no pictures are stored
          // or sent for it, not even ones of an earlier model.
          const dropPictures = (): void => {
            if (!pictureKeys.some((name) => name in value)) return;
            const rest = Object.fromEntries(
              Object.entries(value).filter(
                ([name]) => !pictureKeys.includes(name),
              ),
            );
            invocations.push({
              command: "node.setValue",
              params: {
                graphId: valueOwner.graphId,
                nodeId: valueOwner.nodeId,
                inputId: valueOwner.valueKey,
                value: rest,
              },
            });
          };
          let source;
          try {
            source = await openLoad3dSource(
              this,
              owner.tab ?? { ...owner, inputs: node.inputs },
              {
                graphId: location.graphId,
                nodeId,
                parts: { writes: {}, reads: input.widget?.reads ?? {} },
              },
              signal,
            );
          } catch (error) {
            // No model, or one a wire brings in this same run: no pictures can be taken now.
            if (
              error instanceof Load3dSourceError &&
              error.problem !== "unavailable"
            ) {
              if (error.modelWired) dropPictures();
              continue;
            }
            throw error;
          }
          if (source.modelWired) {
            source.release();
            dropPictures();
            continue;
          }
          const size = (part: "width" | "height"): number => {
            const read = source.inputValue(part);
            return typeof read === "number" ? read : 1024;
          };
          // The view the pictures show, stored with them so a run (and a reopened workflow) can tell whether they still match.
          const view = (state: Record<string, Json>): Json => ({
            model_file: source.inputValue("model_file") ?? null,
            camera_info: state["camera_info"] ?? null,
            model_3d_info: state["model_3d_info"] ?? null,
            width: size("width"),
            height: size("height"),
          });
          const captured = ["image", "mask", "normal"].every(
            (name) =>
              value[name] !== undefined &&
              value[name] !== null &&
              value[name] !== "",
          );
          if (
            captured &&
            value["pictures_view"] !== undefined &&
            canonicalJson(value["pictures_view"]) === canonicalJson(view(value))
          ) {
            source.release();
            continue;
          }
          // The view is drawn off the screen at the node's width and height, as its stored camera shows it.
          const container = offscreenContainer(size("width"), size("height"));
          try {
            const models3d = value["model_3d_info"];
            const viewer = await mountModel3dViewer(
              container,
              source.src,
              source.mime,
              {
                ...source.options,
                ...(value["camera_info"]
                  ? {
                      camera: value[
                        "camera_info"
                      ] as unknown as Model3dCameraState,
                    }
                  : {}),
                ...(Array.isArray(models3d) && models3d[0]
                  ? { transform: models3d[0] as unknown as Model3dTransform }
                  : {}),
              },
            );
            try {
              const pictures = await viewer.capture(
                size("width"),
                size("height"),
              );
              const next: Record<string, Json> = {
                ...value,
                camera_info: {
                  ...((value["camera_info"] as
                    | Record<string, Json>
                    | undefined) ?? {}),
                  ...JSON.parse(JSON.stringify(viewer.cameraState())),
                },
                model_3d_info: [
                  {
                    ...(Array.isArray(models3d)
                      ? ((models3d[0] as Record<string, Json>) ?? {})
                      : {}),
                    ...JSON.parse(JSON.stringify(viewer.modelTransform())),
                  },
                  ...(Array.isArray(models3d) ? models3d.slice(1) : []),
                ],
                recording: value["recording"] ?? "",
              };
              for (const name of ["image", "mask", "normal"] as const) {
                const file = new File(
                  [pictures[name]],
                  `viewport-${name}.png`,
                  { type: "image/png" },
                );
                const ref = await backend.connection.uploadMediaAsset(file, {
                  scope: "local",
                  kind: "media/image",
                  name: file.name,
                  signal,
                });
                next[name] = JSON.parse(JSON.stringify(ref)) as Json;
              }
              next["pictures_view"] = view(next);
              current();
              invocations.push({
                command: "node.setValue",
                params: {
                  graphId: valueOwner.graphId,
                  nodeId: valueOwner.nodeId,
                  inputId: valueOwner.valueKey,
                  value: next,
                },
              });
            } finally {
              viewer.dispose();
            }
          } finally {
            container.remove();
            source.release();
          }
        }
      }
      current();
      if (invocations.length === 0) return document;
      return owner.commit(invocations);
    })();
  }

  currentCancellableExecution(): ExecutionState | undefined {
    const tab = this.activeTab();
    const executions = [
      ...(tab === undefined ? [] : this.executionsForTab(tab)),
      ...[...this.store.executions.get().values()].reverse(),
    ];
    return (
      executions.find((execution) => execution.status === "running") ??
      executions.find((execution) => execution.status === "queued")
    );
  }

  async cancelExecution(ref: ExecutionRef): Promise<void> {
    const key = executionKey(ref);
    if (this.cancellingExecutions.get().has(key)) return;
    const execution = this.store.get(ref);
    const subject = {
      icon: Workflow,
      name: execution?.workflowName ?? this.tabTitleFor(ref),
    };
    if (
      !execution ||
      (execution.status !== "running" && execution.status !== "queued")
    ) {
      this.showTransientStatus(
        t("execution.cancel.finished"),
        { tone: "info", subject },
        `cancel:${key}`,
      );
      return;
    }
    const backend = this.backendFor(ref.connection);
    if (!backend) {
      this.showTransientStatus(
        t("execution.cancel.unavailable"),
        { tone: "error", persistent: true, subject },
        `cancel:${key}`,
      );
      return;
    }
    this.cancellingExecutions.set(
      new Set([...this.cancellingExecutions.get(), key]),
    );
    try {
      const state = await backend.connection.cancel(ref);
      const current = this.store.get(ref)?.status;
      this.showTransientStatus(
        t(
          state === "completed" || state === "failed"
            ? "execution.cancel.finished"
            : state === "cancelled" || current === "cancelled"
              ? "execution.cancel.cancelled"
              : "execution.cancel.requested",
        ),
        {
          tone:
            state === "cancelled" || current === "cancelled"
              ? "success"
              : "info",
          subject,
        },
        `cancel:${key}`,
      );
    } catch {
      this.showTransientStatus(
        t("execution.cancel.unavailable"),
        { tone: "error", persistent: true, subject },
        `cancel:${key}`,
      );
    } finally {
      const pending = new Set(this.cancellingExecutions.get());
      pending.delete(key);
      this.cancellingExecutions.set(pending);
    }
  }

  boardCardKey(entry: BoardEntry, cardId: string): string {
    return JSON.stringify([entry.baseUrl, entry.id, cardId]);
  }

  /** Restore only a recorded compile, never a new interpretation of an older source. */
  async restoreBoardCardRun(
    entry: BoardEntry,
    cardId: string,
    run: HistoryRunRecord,
    stillCurrent: () => boolean,
  ): Promise<ExecutionRef | undefined> {
    const backend = this.backends
      .get()
      .find((backend) => backend.baseUrl === entry.baseUrl);
    const registry = backend?.registry.get();
    const jobRef = run.jobRef ?? run.runId;
    if (
      !backend ||
      !registry ||
      !run.sourceDocument ||
      run.scope !== LIBRARY_SCOPE ||
      entry.session.doc.runs?.[jobRef]?.card !== cardId
    )
      return undefined;
    const project = activeProjectId();
    const principal = backend.connection.principalGeneration.get();
    const current = () =>
      !this.disposed &&
      stillCurrent() &&
      this.backends.get().includes(backend) &&
      activeProjectId() === project &&
      backend.connection.principalGeneration.get() === principal &&
      backend.registry.get() === registry &&
      this.boards.entries.get().includes(entry) &&
      entry.session.doc.runs?.[jobRef]?.card === cardId;
    const job = await backend.connection.fetchHistoryJob(run);
    if (!job || !current()) return undefined;
    const text = await backend.connection.fetchAssetText(run.sourceDocument);
    if (text === undefined || !current()) return undefined;
    const document: unknown = JSON.parse(text);
    if (!workspaceRecord(document) || !workspaceRecord(document["ext"]))
      return undefined;
    const { ["dinkster.executionProof"]: proof, ...ext } = document["ext"];
    if (!workspaceRecord(proof)) return undefined;
    const snapshot = { ...document, ext };
    const ref = { connection: backend.id, prompt: asPromptId(run.jobId) };
    const registration = decodeWorkspaceRegistration(
      {
        ref,
        artifact: {
          ...proof,
          snapshot,
          connection: backend.id,
          diagnostics: [],
        },
      },
      (type) => this.virtualNodeSchema(type)?.virtual === true,
    );
    const origin = registration?.snapshot.ext?.["dinkster.boardCard"];
    if (
      !registration ||
      registration.schemaHash !== registry.hash ||
      !workspaceRecord(origin) ||
      origin["board"] !== entry.id ||
      origin["card"] !== cardId
    )
      return undefined;
    const choices = new Map(
      registration.choices.map((choice) => [
        JSON.stringify([choice.graph, choice.selector]),
        choice.candidate,
      ]),
    );
    const compiled = compile({
      document: registration.snapshot,
      revision: registration.revision,
      resolve: this.resolverWithVirtualNodes(registry.resolve),
      scope: registration.scope,
      connection: backend.id,
      schemaHash: registry.hash,
      listCountChoices: registration.artifact.listCountChoices ?? {},
      candidateOverride: ({ graph, selector, candidates }) => {
        const selected = choices.get(JSON.stringify([graph, selector]));
        return selected !== undefined && candidates.includes(selected)
          ? selected
          : undefined;
      },
      pickCandidate: () => 0,
      ...(registry.graphFeatures === undefined
        ? {}
        : { graphFeatures: registry.graphFeatures }),
    });
    if (
      !compiled.ok ||
      canonicalJson(persistedCompileProof(compiled.artifact)) !==
        canonicalJson({ ...proof, connection: backend.id }) ||
      !current()
    )
      return undefined;
    // Local job ids belong to a client; never replace another client's retained execution.
    const existing = this.store.get(ref);
    if (existing && existing.jobRef !== jobRef) return undefined;
    if (existing?.artifact) return ref;
    const artifact = compiled.artifact;
    this.retainedRegistries.set(artifact, registry);
    this.recordedRunValues.set(artifact, backend.connection.historyValues(run));
    batch(() => {
      this.store.register(ref, artifact, run.submittedAt * 1000, {
        jobRef,
        sourceDocument: run.sourceDocument!,
        ...(run.workflowName === undefined
          ? {}
          : { workflowName: run.workflowName }),
      });
      this.store.hydrateArtifacts(ref, job.artifacts ?? []);
      if (
        workspaceRecord(job.outputs) &&
        Object.values(job.outputs).every(workspaceRecord)
      )
        this.store.hydrateOutputs(
          ref,
          job.outputs as ExecutionState["outputs"],
        );
      if (job.submittedBy) this.store.hydrateSubmittedBy(ref, job.submittedBy);
      this.store.hydrateAutomaticValues(ref, automaticValuesOfJob(job));
      this.store.apply({
        kind: "nodeStates",
        execution: ref,
        timestamp: run.finishedAt * 1000,
        nodes: nodeStatesFromDinksterJob(job),
      });
      this.store.apply(
        run.state === "failed"
          ? {
              kind: "error",
              execution: ref,
              timestamp: run.finishedAt * 1000,
              detail: {
                exceptionType: run.error?.kind ?? "execution",
                exceptionMessage: run.error?.message ?? "job failed",
                traceback: [],
              },
            }
          : {
              kind: run.state,
              execution: ref,
              timestamp: run.finishedAt * 1000,
            },
      );
    });
    return ref;
  }

  executionsForBoardCard(
    entry: BoardEntry,
    cardId: string,
  ): readonly ExecutionState[] {
    const backend = this.backends
      .get()
      .find((backend) => backend.baseUrl === entry.baseUrl);
    if (!backend) return [];
    return [...this.store.executions.get().values()]
      .filter((execution) => {
        const origin = execution.artifact?.snapshot.ext?.["dinkster.boardCard"];
        return (
          execution.ref.connection === backend.id &&
          workspaceRecord(origin) &&
          origin["board"] === entry.id &&
          origin["card"] === cardId
        );
      })
      .sort((a, b) => b.queuedAt - a.queuedAt);
  }

  async stopBoardCard(entry: BoardEntry, cardId: string): Promise<void> {
    this.boardCardSubmissions
      .get()
      .get(this.boardCardKey(entry, cardId))
      ?.controller.abort("stop");
    const active = this.executionsForBoardCard(entry, cardId).find(
      (run) => run.status === "queued" || run.status === "running",
    );
    if (active) await this.cancelExecution(active.ref);
  }

  async stopBoardSection(entry: BoardEntry, sectionId: string): Promise<void> {
    const run = this.boardSectionRuns
      .get()
      .get(this.boardCardKey(entry, sectionId));
    if (!run) return;
    run.controller.abort("stop");
    for (const id of run.cards.slice(run.index))
      this.boardSectionCardStatus.update(
        (statuses) =>
          new Map([...statuses, [this.boardCardKey(entry, id), "Cancelled"]]),
      );
    const card = run.cards[run.index];
    if (card) await this.stopBoardCard(entry, card);
  }

  /** Run one dependency at a time so each consumer sees the newly delivered take. */
  async queueBoardSection(
    entry: BoardEntry,
    sectionId: string,
    all = false,
  ): Promise<void> {
    const key = this.boardCardKey(entry, sectionId);
    if (this.boardSectionRuns.get().has(key)) return;
    const { cards, dependencies } = boardSectionCards(
      entry.session.doc,
      sectionId,
    );
    if (
      cards.some(
        (card) =>
          this.boardCardSubmissions
            .get()
            .has(this.boardCardKey(entry, card.id)) ||
          this.executionsForBoardCard(entry, card.id).some(
            (run) => run.status === "queued" || run.status === "running",
          ) ||
          [...this.boardSectionRuns.get().values()].some(
            (run) => run.entry === entry && run.cards.includes(card.id),
          ),
      )
    )
      throw new Error("A card in this section is already running.");
    const backend = this.backends
      .get()
      .find((backend) => backend.baseUrl === entry.baseUrl);
    const registry = backend?.registry.get();
    if (!registry) throw new Error("This Board's machine is unavailable");
    const controller = new AbortController();
    const project = activeProjectId();
    const current = () =>
      !this.disposed &&
      !controller.signal.aborted &&
      activeProjectId() === project &&
      this.boards.entries.get().includes(entry) &&
      this.backends.get().includes(backend!) &&
      backend!.registry.get() === registry &&
      entry.session.doc.items[sectionId]?.kind === "section";
    const invalidate = () => {
      if (!current()) controller.abort();
    };
    const cleanups = [
      this.boards.changed.subscribe(invalidate),
      this.backendsTick.subscribe(invalidate),
    ];
    const setRun = (ids: readonly string[], index: number) =>
      this.boardSectionRuns.update(
        (runs) =>
          new Map([...runs, [key, { entry, controller, cards: ids, index }]]),
      );
    const status = (id: string, value?: string) =>
      this.boardSectionCardStatus.update((statuses) => {
        const next = new Map(statuses);
        if (value === undefined) next.delete(this.boardCardKey(entry, id));
        else next.set(this.boardCardKey(entry, id), value);
        return next;
      });
    setRun(
      cards.map((card) => card.id),
      0,
    );
    try {
      const selected = new Set<string>();
      for (const card of cards) {
        try {
          const snapshot = await this.boards.loadCard(
            entry.id,
            card.id,
            registry.resolve,
            current,
          );
          if (!current()) return;
          const last = Object.entries(entry.session.doc.runs ?? {})
            .reverse()
            .find(([, run]) => run.card === card.id);
          const live = this.executionsForBoardCard(entry, card.id)[0];
          const recorded =
            last && live?.jobRef !== last[0]
              ? await backend!.connection.getHistoryRun(last[0], LIBRARY_SCOPE)
              : undefined;
          const completed =
            live && (!recorded || live.queuedAt >= recorded.submittedAt * 1000)
              ? live.status === "completed"
              : recorded?.state === "completed";
          if (!current()) return;
          if (
            all ||
            !completed ||
            this.boardSectionCardStatus
              .get()
              .has(this.boardCardKey(entry, card.id)) ||
            last?.[1].values === undefined ||
            !jsonSameValue(
              last[1].values,
              boardTakeValues(snapshot, registry.resolve).values,
            ) ||
            dependencies.get(card.id)?.some((id) => selected.has(id))
          )
            selected.add(card.id);
        } catch {
          if (!current()) return;
          selected.add(card.id);
        }
      }
      const ids = cards
        .filter((card) => selected.has(card.id))
        .map((card) => card.id);
      if (!ids.length) {
        this.showTransientStatus("Nothing changed since the last run.");
        return;
      }
      setRun(ids, 0);
      ids.forEach((id) => status(id, "Queued"));
      const failed = new Set<string>();
      for (const [index, id] of ids.entries()) {
        if (!current()) break;
        setRun(ids, index);
        if (
          failed.has(id) ||
          dependencies.get(id)?.some((parent) => failed.has(parent))
        ) {
          failed.add(id);
          status(id, "Not run");
          continue;
        }
        status(id);
        try {
          const ref = await this.queueBoardCard(entry, id, controller.signal);
          if (!ref) {
            failed.add(id);
            status(id, "Not run");
            continue;
          }
          const execution = await new Promise<ExecutionState | undefined>(
            (resolve) => {
              let unsubscribe = () => {};
              const finish = (value?: ExecutionState) => {
                unsubscribe();
                controller.signal.removeEventListener("abort", aborted);
                resolve(value);
              };
              const aborted = () => finish();
              const check = () => {
                const run = this.store.get(ref);
                if (
                  run &&
                  !["queued", "running"].includes(run.status) &&
                  run.artifactsHydrated
                )
                  finish(run);
              };
              unsubscribe = this.store.executions.subscribe(check);
              controller.signal.addEventListener("abort", aborted, {
                once: true,
              });
              if (controller.signal.aborted) aborted();
              else check();
            },
          );
          if (!execution || !current()) break;
          if (execution.status !== "completed") {
            failed.add(id);
            continue;
          }
          const places = this.boardResultPlaces(entry, execution);
          await this.placeBoardCardResults(
            entry,
            ref,
            places[0] ?? { x: 0, y: 0 },
            controller.signal,
          );
          if (!current()) break;
          const delivered =
            execution.jobRef === undefined
              ? undefined
              : entry.session.doc.runs?.[execution.jobRef];
          for (const child of cards.filter(
            (card) =>
              selected.has(card.id) && dependencies.get(card.id)?.includes(id),
          )) {
            const latest = entry.session.doc.items[child.id];
            if (
              !latest ||
              !("continuedFrom" in latest) ||
              !latest.continuedFrom
            )
              continue;
            for (const reference of latest.continuedFrom) {
              const old = Object.values(entry.session.doc.runs ?? {}).find(
                (run) => run.items.includes(reference.itemId),
              );
              if (old?.card !== id) continue;
              const itemId =
                delivered?.items[old.items.indexOf(reference.itemId)];
              const item =
                itemId === undefined
                  ? undefined
                  : entry.session.doc.items[itemId];
              if (!item || !("asset" in item)) {
                failed.add(child.id);
                status(child.id, "Not run");
                continue;
              }
              await this.boards.wireResult(
                entry.id,
                item.id,
                child.id,
                reference.inputKey,
                registry.resolve,
                current,
              );
              if (!current()) break;
            }
          }
        } catch (reason) {
          if (!current()) break;
          failed.add(id);
          status(id, "Not run");
          this.boardResultErrors.update(
            (errors) =>
              new Map([
                ...errors,
                [
                  entry,
                  reason instanceof Error ? reason.message : String(reason),
                ],
              ]),
          );
        }
      }
    } finally {
      for (const unsubscribe of cleanups) unsubscribe();
      const run = this.boardSectionRuns.get().get(key);
      for (const id of run?.cards ?? []) {
        if (
          this.boardSectionCardStatus
            .get()
            .get(this.boardCardKey(entry, id)) === "Queued"
        )
          status(id, "Cancelled");
      }
      this.boardSectionRuns.update((runs) => {
        const next = new Map(runs);
        next.delete(key);
        return next;
      });
    }
  }

  /** Recorded geometry belongs to the submitted snapshot, not the card's current position. */
  boardResultPlaces(
    entry: BoardEntry,
    execution: ExecutionState,
  ): readonly BoardRect[] {
    const origin = execution.artifact?.snapshot.ext?.["dinkster.boardCard"];
    const backend = this.backendFor(execution.ref.connection);
    if (
      backend?.baseUrl !== entry.baseUrl ||
      !workspaceRecord(origin) ||
      origin["board"] !== entry.id ||
      !Array.isArray(origin["places"]) ||
      origin["places"].length > 8
    )
      return [];
    const places: BoardRect[] = [];
    for (const place of origin["places"]) {
      if (!workspaceRecord(place)) return [];
      const { x, y, width, height } = place;
      if (
        !(
          typeof x === "number" &&
          typeof y === "number" &&
          typeof width === "number" &&
          typeof height === "number" &&
          [x, y, width, height].every(
            (value) =>
              Number.isFinite(value) && Math.abs(value) <= BOARD_MAX_EXTENT,
          ) &&
          width >= BOARD_MIN_SIDE &&
          height >= BOARD_MIN_SIDE
        )
      )
        return [];
      places.push({ x, y, width, height });
    }
    return places;
  }

  private deliverBoardResults(): void {
    if (this.disposed) return;
    const entries = this.boards.entries.get();
    const executions = this.store.executions.get();
    for (const [key, delivery] of this.boardResultDeliveries) {
      if (entries.includes(delivery.entry) && executions.has(key)) continue;
      delivery.abort.abort();
      this.boardResultDeliveries.delete(key);
    }
    if (
      [...this.boardResultErrors.get().keys()].some(
        (entry) => !entries.includes(entry),
      )
    )
      this.boardResultErrors.set(
        new Map(
          [...this.boardResultErrors.get()].filter(([entry]) =>
            entries.includes(entry),
          ),
        ),
      );
    for (const execution of executions.values()) {
      if (
        !execution.jobRef ||
        !execution.artifactsHydrated ||
        this.store.isProvisionallyLost(execution.ref) ||
        !["completed", "error", "interrupted", "cancelled"].includes(
          execution.status,
        )
      )
        continue;
      const origin = execution.artifact?.snapshot.ext?.["dinkster.boardCard"];
      const backend = this.backendFor(execution.ref.connection);
      if (
        !workspaceRecord(origin) ||
        typeof origin["card"] !== "string" ||
        backend?.protocol !== "dinkster"
      )
        continue;
      const entry = entries.find(
        (entry) =>
          entry.id === origin["board"] && entry.baseUrl === backend.baseUrl,
      );
      if (
        !entry ||
        entry.session.doc.runs?.[execution.jobRef] ||
        !entry.session.doc.items[origin["card"]] ||
        (entry.shared && !entry.shared.session.canEdit.get())
      )
        continue;
      const places = this.boardResultPlaces(entry, execution);
      if (!places.length) continue;
      const key = executionKey(execution.ref);
      const previous = this.boardResultDeliveries.get(key);
      const generation = this.backendsTick.get();
      if (
        previous?.pending ||
        (previous?.execution === execution &&
          previous.generation === generation)
      )
        continue;
      const delivery = {
        entry,
        execution,
        generation,
        abort: new AbortController(),
        pending: true,
      };
      this.boardResultDeliveries.set(key, delivery);
      const current = () =>
        !this.disposed &&
        !delivery.abort.signal.aborted &&
        this.boards.entries.get().includes(entry);
      void this.placeBoardCardResults(
        entry,
        execution.ref,
        places[0]!,
        delivery.abort.signal,
      )
        .then(() => {
          if (current() && this.boardResultErrors.get().has(entry)) {
            const errors = new Map(this.boardResultErrors.get());
            errors.delete(entry);
            this.boardResultErrors.set(errors);
          }
        })
        .catch((reason: unknown) => {
          if (current())
            this.boardResultErrors.set(
              new Map([
                ...this.boardResultErrors.get(),
                [
                  entry,
                  reason instanceof Error ? reason.message : String(reason),
                ],
              ]),
            );
        })
        .finally(() => {
          delivery.pending = false;
          this.deliverBoardResults();
        });
    }
  }

  /** Place only a terminal run's recorded files, on its original Board/backend. */
  async placeBoardCardResults(
    entry: BoardEntry,
    ref: ExecutionRef,
    point: { readonly x: number; readonly y: number },
    signal: AbortSignal = new AbortController().signal,
  ): Promise<readonly string[]> {
    const execution = this.store.get(ref);
    const backend = this.backendFor(ref.connection);
    const origin = execution?.artifact?.snapshot.ext?.["dinkster.boardCard"];
    if (
      !this.boards.entries.get().includes(entry) ||
      backend?.protocol !== "dinkster" ||
      backend.baseUrl !== entry.baseUrl ||
      !workspaceRecord(origin) ||
      origin["board"] !== entry.id ||
      typeof origin["card"] !== "string"
    )
      throw new Error("Run does not belong to this Board and machine");
    const job = execution?.jobRef;
    if (
      !job ||
      !execution.artifactsHydrated ||
      !["completed", "error", "interrupted", "cancelled"].includes(
        execution.status,
      )
    )
      return [];
    if (entry.session.doc.runs?.[job]) return [];
    const assets = await Promise.all(
      execution.artifacts
        .filter((asset) => boardMediaKindOf(asset.mediaType))
        .map(async (asset) => ({
          digest: asset.digest,
          mediaType: asset.mediaType,
          name: asset.name.slice(0, BOARD_MAX_NAME),
          origin: { job, node: asset.nodeId },
          ...(await inspectBoardMediaMetadata(
            backend.connection.assetUrl(asset.digest),
            asset.mediaType,
            signal,
          )),
        })),
    );
    signal.throwIfAborted();
    if (
      !this.boards.entries.get().includes(entry) ||
      this.backendFor(ref.connection) !== backend
    )
      throw new Error("Run does not belong to this Board and machine");
    return this.boards.placeMedia(
      entry.id,
      {
        project: activeProjectId(),
        baseUrl: backend.baseUrl,
        run: {
          job,
          card: origin["card"],
          places: this.boardResultPlaces(entry, execution),
          ...(workspaceRecord(origin["values"])
            ? { values: origin["values"] as Record<string, Json> }
            : {}),
          ...(workspaceRecord(origin["names"]) &&
          Object.values(origin["names"]).every(
            (name) => typeof name === "string",
          )
            ? { names: origin["names"] as Record<string, string> }
            : {}),
        },
        assets,
      },
      point,
    );
  }

  /** Submit an independent full workflow; no editing session is opened or written. */
  async queueBoardCard(
    entry: BoardEntry,
    cardId: string,
    section?: AbortSignal,
  ): Promise<ExecutionRef | undefined> {
    const key = this.boardCardKey(entry, cardId);
    if (
      [...this.boardSectionRuns.get().values()].some(
        (run) =>
          run.entry === entry &&
          run.controller.signal !== section &&
          run.cards.includes(cardId),
      )
    )
      return undefined;
    if (
      this.boardCardSubmissions.get().has(key) ||
      this.executionsForBoardCard(entry, cardId).some(
        (run) => run.status === "queued" || run.status === "running",
      )
    )
      return undefined;
    this.boardSectionCardStatus.update((statuses) => {
      const next = new Map(statuses);
      next.delete(key);
      return next;
    });
    const backend = this.backends
      .get()
      .find((backend) => backend.baseUrl === entry.baseUrl);
    const registry = backend?.registry.get();
    const card = entry.session.doc.items[cardId];
    if (
      !backend ||
      !registry ||
      !card ||
      (card.kind !== "workflow" && card.kind !== "blueprint")
    )
      throw new Error("This card or its machine is unavailable");
    const project = activeProjectId();
    const controller = new AbortController();
    const principal = backend.connection.principalGeneration.get();
    const current = (): boolean => {
      const latest = entry.session.doc.items[cardId];
      return (
        !this.disposed &&
        !controller.signal.aborted &&
        activeProjectId() === project &&
        this.backends.get().includes(backend) &&
        backend.registry.get() === registry &&
        backend.connection.principalGeneration.get() === principal &&
        this.boards.entries.get().includes(entry) &&
        latest?.kind === card.kind &&
        jsonSameValue(latest.source, card.source)
      );
    };
    const invalidate = (): void => {
      if (!current()) controller.abort();
    };
    const subscriptions = [
      this.boards.changed.subscribe(invalidate),
      this.backendsTick.subscribe(invalidate),
    ];
    this.boardCardSubmissions.set(
      new Map([
        ...this.boardCardSubmissions.get(),
        [key, { controller, entry }],
      ]),
    );
    let releaseWorld: (() => void) | undefined;
    let advancement: BoardAdvancementPlan | undefined;
    let installed = false;
    try {
      const source = await this.boards.loadCard(
        entry.id,
        cardId,
        registry.resolve,
        current,
      );
      if (!current()) return undefined;
      const resolve = this.resolverWithVirtualNodes(registry.resolve);
      const previous = this.executionsForBoardCard(entry, cardId).find(
        (run) =>
          run.status !== "queued" &&
          run.status !== "running" &&
          run.jobRef &&
          entry.session.doc.runs?.[run.jobRef],
      );
      const occupied = [
        ...[...this.store.executions.get().values()]
          .filter((run) => run.status === "queued" || run.status === "running")
          .flatMap((run) => this.boardResultPlaces(entry, run)),
        ...[...this.boardCardSubmissions.get().values()]
          .filter((submission) => submission.entry === entry)
          .flatMap((submission) => submission.places ?? []),
      ];
      const sourceExt = { ...source.ext };
      delete sourceExt["dinkster.executionProof"];
      let document: WorkflowDocument = {
        ...source,
        lineage: asLineageId(`board-card:${entry.id}:${cardId}`),
        ext: {
          ...sourceExt,
          "dinkster.boardCard": {
            board: entry.id,
            card: cardId,
            source: card.source,
          },
        },
      };
      const stamp = stampEnvironment(document, {
        resolve,
        ...(registry.packs === undefined ? {} : { packs: registry.packs }),
        ...(registry.server === undefined ? {} : { server: registry.server }),
        frontendVersion: FRONTEND_VERSION,
      });
      if (stamp) document = { ...document, environment: stamp };
      await requestWithDeadline(
        () =>
          Promise.all(
            [
              ...new Set(
                workflowAssetOccurrences(document, resolve).map(
                  ({ asset }) => asset.digest,
                ),
              ),
            ].map((digest) => backend.fileFacts.ensure(digest)),
          ),
        undefined,
        controller.signal,
      );
      if (!current()) return undefined;
      const input: CompileInput = {
        document,
        revision: entry.session.revision,
        resolve,
        scope: { kind: "full" },
        connection: backend.id,
        schemaHash: registry.hash,
        ...(registry.graphFeatures === undefined
          ? {}
          : { graphFeatures: registry.graphFeatures }),
        lookupAnswers: lookupAnswersOf(backend.lookups),
        fileFacts: backend.fileFacts.read,
        pickCandidate: ({ count }) => Math.floor(Math.random() * count),
      };
      let result = compile(input);
      if (!result.ok)
        throw new Error(
          result.diagnostics.map((diagnostic) => diagnostic.message).join("; "),
        );
      const saves = (type: string) => {
        const schema = resolve(type);
        return schema !== undefined &&
          inputsOf(schema).some(
            (input) => canonicalTypeIdOf(input.type) === "SAVE_TARGET",
          )
          ? 1
          : 0;
      };
      const graphSaves = (graph: DinksterGraphWire): number =>
        Object.values(graph.nodes).reduce(
          (count, node) =>
            count +
            (isDinksterRegionEntry(node)
              ? graphSaves(node.region.body)
              : saves(node.nodeType)),
          0,
        );
      const savingNodes = result.artifact.dinksterGraph
        ? graphSaves(result.artifact.dinksterGraph)
        : Object.values(result.artifact.prompt).reduce(
            (count, node) => count + saves(node.class_type),
            0,
          );
      const places = this.boards.reserveResultPlaces(
        entry.id,
        cardId,
        savingNodes,
        occupied,
        previous?.jobRef,
      );
      this.boardCardSubmissions.set(
        new Map([
          ...this.boardCardSubmissions.get(),
          [key, { controller, entry, places }],
        ]),
      );
      document = {
        ...document,
        ext: {
          ...document.ext,
          "dinkster.boardCard": {
            board: entry.id,
            card: cardId,
            source: card.source,
            places: places.map((place) => ({ ...place })),
            ...boardTakeValues(document, resolve),
          },
        },
      };
      const choices = new Map(
        (result.artifact.choices ?? []).map((choice) => [
          JSON.stringify([choice.graph, choice.selector]),
          choice.candidate,
        ]),
      );
      const recompile = () =>
        compile({
          ...input,
          document,
          candidateOverride: ({ graph, selector, candidates }) => {
            const selected = choices.get(JSON.stringify([graph, selector]));
            return selected !== undefined && candidates.includes(selected)
              ? selected
              : undefined;
          },
        });
      result = recompile();
      if (!result.ok)
        throw new Error(
          result.diagnostics.map((diagnostic) => diagnostic.message).join("; "),
        );
      this.retainedRegistries.set(result.artifact, registry);
      if (this.settings.get<boolean>("features.seedController.enabled"))
        advancement = this.boardAdvancementPlan(entry, cardId, result.artifact);
      const lease = this.retainSubmissionWorld(undefined, result.artifact);
      releaseWorld = lease.release;
      const capture = this.captureQueueViews(
        {
          document,
          backend,
          resolve,
          current,
          commit: async (invocations) => {
            const store = new DocumentStore(
              document,
              coreCommandRegistry([], documentResolver(document, resolve)),
            );
            const outcome = store.dispatch({
              command: "batch",
              params: { invocations } as unknown as Json,
            });
            if (!outcome.ok)
              throw new Error("Could not save the pictures taken for the run.");
            return outcome.doc;
          },
        },
        result.artifact,
        controller.signal,
      );
      if (capture !== undefined) {
        const captured = await capture;
        if (!current()) return undefined;
        if (captured !== document) {
          document = {
            ...captured,
            ext: {
              ...captured.ext,
              "dinkster.boardCard": {
                board: entry.id,
                card: cardId,
                source: card.source,
                places: places.map((place) => ({ ...place })),
                ...boardTakeValues(captured, resolve),
              },
            },
          };
          result = recompile();
          if (!result.ok)
            throw new Error(
              result.diagnostics
                .map((diagnostic) => diagnostic.message)
                .join("; "),
            );
        }
      }
      const artifact = result.artifact;
      this.retainedRegistries.set(artifact, registry);
      const sourceDocument = await backend.connection.uploadAsset(
        JSON.stringify({
          ...document,
          ext: {
            ...document.ext,
            "dinkster.executionProof": persistedCompileProof(artifact),
          },
        }),
      );
      if (!current()) return undefined;
      const identity = {
        workflowName: card.name,
        ...(sourceDocument === undefined ? {} : { sourceDocument }),
      };
      lease.markPosted();
      const install = (
        ok: Extract<DinksterSubmitResult, { ok: true }>,
      ): ExecutionRef | undefined => {
        if (this.disposed) return undefined;
        installed = true;
        this.installRun(ok.execution, artifact, advancement, undefined, {
          ...identity,
          ...(ok.jobRef === undefined ? {} : { jobRef: ok.jobRef }),
          ...(ok.submittedBy === undefined
            ? {}
            : { submittedBy: ok.submittedBy }),
        });
        // Closing a Board does not cancel an accepted run; an explicit Stop does.
        if (controller.signal.aborted && controller.signal.reason === "stop")
          void this.cancelExecution(ok.execution);
        return ok.execution;
      };
      const modelReferences = workflowModelOccurrences(
        artifact.snapshot,
        registry.resolve,
        lookupAnswersOf(backend.lookups),
      ).flatMap((occurrence) =>
        occurrence.asset === undefined
          ? []
          : [
              {
                name: occurrence.name,
                kind: occurrence.kind,
                asset: occurrence.asset,
              },
            ],
      );
      const review = (
        submitted: Extract<DinksterSubmitResult, { assetsMissing: unknown }>,
      ) =>
        new Promise<ExecutionRef | undefined>((resolve, reject) => {
          installAssetConsent({
            result: submitted,
            workflowTitle: card.name,
            modelReferences,
            slot: this.assetConsent,
            signal: controller.signal,
            beforeRetry: current,
            onSettled: () => resolve(undefined),
            modelDownloads: {
              connection: backend.connection,
              controller: this.modelDownloadsFor(backend, project),
              providerConnection: backend.connection,
              backendUrl: backend.baseUrl,
              project,
            },
            enableLocation: async (location) => {
              await backend.connection.setModelLocationEnabled(location, true);
            },
            unhideModel: async (identity) => {
              await backend.connection.unhideModel(identity);
            },
            onSubmitted: (ok) => resolve(install(ok)),
            onRejected: (diagnostics) =>
              reject(
                new Error(
                  diagnostics
                    .map((diagnostic) => diagnostic.message)
                    .join("; "),
                ),
              ),
            onTransportError: (message) => reject(new Error(message)),
            onSuperseded: () =>
              reject(
                new Error(
                  "Assets are still missing; run the card again to review them",
                ),
              ),
          });
        });
      const submitted = await backend.connection.submit(artifact, {
        ...identity,
        previews: resolvePreviewPolicy(
          artifact.snapshot,
          artifact.provenance,
          this.settings.get<PreviewMode>("execution.previews"),
        ),
      });
      if (submitted.ok) return install(submitted);
      if (!current()) return undefined;
      if (!("assetsMissing" in submitted))
        throw new Error(
          submitted.diagnostics
            .map((diagnostic) => diagnostic.message)
            .join("; "),
        );
      return await review(submitted);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      return undefined;
    } finally {
      if (!installed) advancement?.dispose();
      for (const unsubscribe of subscriptions) unsubscribe();
      releaseWorld?.();
      const pending = new Map(this.boardCardSubmissions.get());
      pending.delete(key);
      this.boardCardSubmissions.set(pending);
    }
  }

  private readonly queueCatalogWaits = new Set<() => void>();

  private hasPendingQueueSettle(tab: Tab): boolean {
    return (
      this.workflowCatalogPending(tab) ||
      this.workspacePromotions.get(tab.id)?.tab === tab ||
      this.backgroundEdits.has(tab.store) ||
      this.pendingSchemaProcessing.has(tab.id) ||
      this.pendingStartStateProcessing.has(tab.id)
    );
  }

  /** Wait for catalog readiness, schema processing, promotion and edit corrections before consuming the completed workflow. */
  async settleWorkflow(tab: Tab): Promise<Tab | undefined> {
    while (true) {
      if (this.workflowCatalogPending(tab)) {
        await new Promise<void>((resolve) => {
          const subscriptions: (() => void)[] = [];
          const finish = (): void => {
            subscriptions.forEach((unsubscribe) => unsubscribe());
            this.queueCatalogWaits.delete(finish);
            resolve();
          };
          const check = (): void => {
            const current = this.liveTabContinuing(tab.store);
            if (this.disposed || current === undefined) {
              finish();
              return;
            }
            const backend = this.backendForTab(current);
            const state = backend.supervisor.get()?.state;
            if (
              !this.workflowCatalogPending(current) ||
              backend.schemaState.get().status === "error" ||
              state === "failed" ||
              state === "stopped"
            )
              finish();
          };
          this.queueCatalogWaits.add(finish);
          subscriptions.push(
            this.backendsTick.subscribe(check),
            this.backends.subscribe(check),
            this.tabs.subscribe(check),
            this.tabTargets.subscribe(check),
          );
          check();
        });
        if (this.disposed) return undefined;
        const current = this.liveTabContinuing(tab.store);
        if (current === undefined || this.workflowCatalogPending(current))
          return undefined;
        tab = current;
        continue;
      }
      const schemas =
        this.pendingStartStateProcessing.get(tab.id) ??
        this.pendingSchemaProcessing.get(tab.id);
      if (schemas !== undefined) {
        await schemas;
        if (this.disposed) return undefined;
        const current = this.liveTabContinuing(tab.store);
        if (current === undefined) return undefined;
        tab = current;
        continue;
      }
      const promotion = this.workspacePromotions.get(tab.id);
      if (promotion?.tab === tab) {
        await promotion.promise;
        if (this.disposed) return undefined;
        const promoted = this.liveTabContinuing(tab.store);
        if (promoted === undefined) return undefined;
        tab = promoted;
        continue;
      }
      const pending = this.backgroundEdits.get(tab.store);
      if (pending !== undefined) {
        await pending.catch(() => undefined);
        if (this.disposed) return undefined;
        const current = this.liveTabContinuing(tab.store);
        if (current === undefined) return undefined;
        tab = current;
        continue;
      }
      if (!this.workflowThreads.isSettled(tab.store.doc.lineage, WORKFLOW_PRIORITY_DISPLAYED_SCENE)) {
        await this.workflowThreads.whenSettled(tab.store.doc.lineage, WORKFLOW_PRIORITY_DISPLAYED_SCENE);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (this.disposed) return undefined;
        const current = this.liveTabContinuing(tab.store);
        if (current === undefined) return undefined;
        tab = current;
        continue;
      }
      break;
    }
    return this.tabs.get().includes(tab) && !isReadOnlyTab(tab)
      ? tab
      : undefined;
  }

  async queue(
    tab: Tab,
    scope: ExecutionScope = { kind: "full" },
    requiredRootNodes: readonly string[] = [],
  ): Promise<void> {
    if (this.disposed || isReadOnlyTab(tab)) return; // read-only views never queue
    this.queueRefusal.set(undefined);
    const recovery =
      this.backendForTab(tab).id === "local"
        ? this.homeRecovery?.state()
        : undefined;
    if (recovery !== undefined && recovery !== "ready") {
      this.refuseQueue(tab, [
        diag(
          "error",
          "validation",
          "submit.homeUnavailable",
          t(
            recovery === "restarting"
              ? "shell.run.restarting"
              : "shell.run.notAnswering",
          ),
        ),
      ]);
      return;
    }
    if (this.hasPendingQueueSettle(tab)) {
      const settled = await this.settleWorkflow(tab);
      if (settled === undefined) return;
      tab = settled;
    }
    // Exact-object liveness: a closed or same-lineage-replaced tab is a
    // different document lineage session - it must not queue, and its late
    // results must not touch the replacement's Problems entries.
    if (!this.tabs.get().includes(tab)) return;
    let compiledDocument = tab.store.doc;
    const registry = this.registryForTab(tab);
    let result = this.compileTab(tab, scope);
    if (!result || !registry) return;
    if (!result.ok) {
      // Queueing refreshes THIS tab's Problems entries (compile results
      // supersede open-time/previous-queue entries); other tabs' entries
      // and app-scoped entries are untouched.
      this.refuseQueue(
        tab,
        this.queueRefusalDiagnostics(tab, result.diagnostics),
      );
      return;
    }
    const initialArtifact = result.artifact;
    let modelReferences = workflowModelOccurrences(
      initialArtifact.snapshot,
      registry.resolve,
      lookupAnswersOf(this.backendForTab(tab).lookups),
    ).flatMap((occurrence) =>
      occurrence.asset === undefined
        ? []
        : [
            {
              name: occurrence.name,
              kind: occurrence.kind,
              asset: occurrence.asset,
            },
          ],
    );
    const missingRequired = requiredRootNodes.filter(
      (required) =>
        !Object.values(initialArtifact.provenance.toSource).some((key) => {
          const occurrence = parseOccurrenceKey(key);
          return (
            occurrence.instancePath[0] === required ||
            (occurrence.instancePath.length === 0 &&
              occurrence.node === required)
          );
        }),
    );
    if (missingRequired.length > 0) {
      this.refuseQueue(tab, [
        diag(
          "error",
          "compile",
          "compile.scope.inactiveSelection",
          `Selected nodes ${missingRequired.join(", ")}: no executable branch remains`,
        ),
      ]);
      return;
    }
    this.replaceProblems(tab.id, result.artifact.diagnostics);
    // The advancement plan is fixed HERE, synchronously with the compile:
    // artifact snapshot as the value baseline, compiled occurrence
    // provenance as the owner view, and feature setting as of the queue
    // action. Edits during the submission awaits below can no longer shape
    // what completion applies.
    let plan = this.preparedAdvancement(tab.store, result.artifact);
    const lease = this.retainSubmissionWorld(tab, result.artifact);
    let consentOwnsLease = false;
    try {
      const choices = result.artifact.choices;
      const captureBackend = this.backendForTab(tab);
      const captureRegistry = captureBackend.registry.get();
      let capturedDocument: WorkflowDocument;
      try {
        const capture = this.captureQueueViews(
          {
            document: tab.store.doc,
            backend: captureBackend,
            resolve: captureRegistry!.resolve,
            tab,
            current: () =>
              tab.store.doc === compiledDocument &&
              this.backendForTab(tab) === captureBackend &&
              captureBackend.registry.get() === captureRegistry,
            commit: async (invocations) => {
              const outcome = await this.dispatchTo(tab, {
                command: "batch",
                params: { invocations } as unknown as Json,
              });
              if (!outcome.ok)
                throw new Error(
                  "Could not save the pictures taken for the run.",
                );
              return outcome.doc;
            },
          },
          result.artifact,
          lease.signal,
        );
        capturedDocument =
          capture === undefined ? compiledDocument : await capture;
        if (
          tab.store.doc !== capturedDocument ||
          this.backendForTab(tab) !== captureBackend ||
          captureBackend.registry.get() !== captureRegistry
        ) {
          throw new Error(
            "Workflow or machine changed while capturing; queue again.",
          );
        }
      } catch (error) {
        if (!lease.signal.aborted && this.tabs.get().includes(tab)) {
          this.refuseQueue(tab, [
            diag(
              "error",
              "validation",
              "submit.webcamCaptureFailed",
              webcamError(error),
            ),
          ]);
        }
        return;
      }
      if (capturedDocument !== compiledDocument) {
        compiledDocument = capturedDocument;
        result = this.compileTab(tab, scope, choices);
        if (result === undefined || lease.signal.aborted) return;
        if (!result.ok) {
          this.refuseQueue(
            tab,
            this.queueRefusalDiagnostics(tab, result.diagnostics),
          );
          return;
        }
        this.replaceProblems(tab.id, result.artifact.diagnostics);
        plan = this.preparedAdvancement(tab.store, result.artifact);
        const compiledRegistry = this.retainedRegistries.get(result.artifact)!;
        modelReferences = workflowModelOccurrences(
          result.artifact.snapshot,
          compiledRegistry.resolve,
          lookupAnswersOf(this.backendForTab(tab).lookups),
        ).flatMap((occurrence) =>
          occurrence.asset === undefined
            ? []
            : [
                {
                  name: occurrence.name,
                  kind: occurrence.kind,
                  asset: occurrence.asset,
                },
              ],
        );
      }
      if (lease.signal.aborted) return;
      // The artifact records its target connection; submit() cross-checks it.
      // Native backends get the advisory sourceDocument stamp: the exact
      // producing document (environment stamp inside) as a content-addressed
      // asset, so history can answer "which document made this run".
      const backend = this.backendForTab(tab);
      const originalWorkflow =
        result.artifact.snapshot.ext?.["importer.comfyWorkflow"];
      const originalPrompt =
        result.artifact.snapshot.ext?.["importer.comfyPrompt"];
      const hasWorkflow = workspaceRecord(originalWorkflow);
      const hasPrompt = workspaceRecord(originalPrompt);
      const exportSnapshot =
        hasWorkflow || hasPrompt
          ? {
              ...(hasPrompt ? { prompt: originalPrompt as JsonObject } : {}),
              ...(hasWorkflow
                ? { extraPnginfo: { workflow: originalWorkflow } as JsonObject }
                : {}),
            }
          : undefined;
      const sourceDocument = await this.sourceDocumentFor(tab, backend);
      // The name the run is recorded under, as the tab read when it was sent.
      const workflowName = tab.title;
      if (lease.signal.aborted) return;
      // Shared authority can adopt this editing session after queue entry.
      // Independent replacements do not have a recorded continuation.
      const current = this.liveTabContinuing(tab.store);
      if (current === undefined) return;
      tab = current;
      // The advisory source-document upload is an await between compile and
      // POST. If the document changed there, re-run only the conservative
      // wire-15 mode gate against current state; identical document objects
      // stay on the zero-work fast path. Never send the captured artifact
      // once the current document has entered the unsupported combination.
      if (this.wire15ModeChangeBlocksSubmission(tab, scope, compiledDocument))
        return;
      lease.markPosted();
      const submitted = await backend.connection.submit(result.artifact, {
        ...(sourceDocument === undefined
          ? {}
          : { sourceDocument: sourceDocument.sourceDocument }),
        workflowName,
        ...(exportSnapshot !== undefined ? { exportSnapshot } : {}),
        // Overrides come from the artifact snapshot (the exact document
        // that compiled), layered global < workflow < node.
        previews: resolvePreviewPolicy(
          result.artifact.snapshot,
          result.artifact.provenance,
          this.settings.get<PreviewMode>("execution.previews"),
        ),
      });
      if (this.disposed) return;
      if (!submitted.ok) {
        if ("assetsMissing" in submitted) {
          // Exact-object check after the await: a closed/replaced tab's late
          // assetsMissing response must not install a consent dialog for a
          // dead session (or clobber one the replacement tab installed).
          if (!this.tabs.get().includes(tab)) return;
          this.openAssetConsent(
            tab,
            submitted,
            result.artifact,
            plan,
            scope,
            compiledDocument,
            modelReferences,
            backend,
            sourceDocument,
            workflowName,
            lease,
          );
          consentOwnsLease = true;
          return;
        }
        // Exact-object check after the await: a replaced/closed tab's late
        // rejection must not clobber (or resurrect entries under) the
        // replacement session that reuses this tab id.
        if (this.tabs.get().includes(tab)) {
          this.refuseQueue(tab, [
            ...result.artifact.diagnostics,
            ...submitted.diagnostics,
          ]);
        }
        return;
      }
      this.installRun(submitted.execution, result.artifact, plan, undefined, {
        ...(submitted.jobRef === undefined ? {} : { jobRef: submitted.jobRef }),
        ...(submitted.submittedBy === undefined
          ? {}
          : { submittedBy: submitted.submittedBy }),
        ...(sourceDocument?.sourceDocument === undefined
          ? {}
          : { sourceDocument: sourceDocument.sourceDocument }),
        workflowName,
      });
      this.log(
        "info",
        backend.label,
        `job submitted: ${submitted.execution.prompt}`,
      );
    } catch (e) {
      // Network/transport failures must land in Problems, never vanish -
      // unless the tab is gone (exact object), in which case there is no
      // session left to own the report.
      if (!this.tabs.get().includes(tab)) return;
      this.reportProblems(tab.id, [
        {
          severity: "error",
          origin: "validation",
          code: "submit.transportFailed",
          message: failureMessage(e, "The run could not be submitted."),
        },
      ]);
      this.queueRefusal.set(tab);
    } finally {
      if (!consentOwnsLease) lease.release();
    }
  }

  /**
   * Refuse a stale captured submission only when current state now hits the
   * recursive wire-15 bypass/mute safety gate. Other edits retain the queue
   * path's established snapshot semantics. The common unchanged-document
   * path performs no compile.
   */
  private wire15ModeChangeBlocksSubmission(
    tab: Tab,
    scope: ExecutionScope,
    compiledDocument: WorkflowDocument,
  ): boolean {
    // A replacement session may reuse the lineage id, and a collaborative
    // rebase can change content while confirmed+pending keeps the same
    // numeric revision. Exact ownership and document object identity are the
    // only safe fast paths for the captured artifact/body.
    if (!this.tabs.get().includes(tab)) return true;
    if (tab.store.doc === compiledDocument) return false;
    const current = this.compileTab(tab, scope);
    if (current === undefined || current.ok) return false;
    const gate = current.diagnostics.filter(
      (diagnostic) => diagnostic.code === "compile.wire15.modesUnsupported",
    );
    if (gate.length === 0) return false;
    this.refuseQueue(tab, gate);
    return true;
  }

  private openAssetConsent(
    tab: Tab,
    submitted: Extract<DinksterSubmitResult, { assetsMissing: unknown }>,
    artifact: CompileArtifact,
    plan: AdvancementPlan | undefined,
    scope: ExecutionScope,
    compiledDocument: WorkflowDocument,
    modelReferences: readonly ModelDownloadRequirement[],
    backend: Backend,
    sourceDocument: Awaited<ReturnType<AppState["sourceDocumentFor"]>>,
    workflowName: string,
    lease: { readonly signal: AbortSignal; readonly release: () => void },
  ): void {
    // Problems callbacks re-prove exact-object tab liveness at fire time: a
    // retried submit that reached the server still installs its run, but a
    // closed/replaced tab owns no further diagnostics.
    const project = activeProjectId();
    const tabLive = (): boolean => this.tabs.get().includes(tab);
    // The whole retry conversation is owner-checked - a superseded
    // chain (newer submit claimed the dialog, or the user dismissed it)
    // stops touching the slot. A retried submit that reached the server
    // still installs its run; a superseded still-missing outcome lands in
    // Problems instead of reopening over the newer owner's dialog.
    installAssetConsent({
      result: submitted,
      workflowTitle: tab.title,
      modelReferences,
      slot: this.assetConsent,
      modelDownloads: {
        connection: backend.connection,
        controller: this.modelDownloadsFor(backend, project),
        providerConnection: backend.connection,
        backendUrl: backend.baseUrl,
        project,
      },
      enableLocation: async (location) => {
        await backend.connection.setModelLocationEnabled(location, true);
      },
      unhideModel: async (identity) => {
        await backend.connection.unhideModel(identity);
      },
      locateModel: (requirement, status) =>
        this.locateModelDownload(tab, backend, requirement, status),
      signal: lease.signal,
      onSettled: lease.release,
      // retryWithAssets re-POSTs the body captured by the first submit. Apply
      // the same document safety gates before every retry stage.
      beforeRetry: () =>
        activeProjectId() === project &&
        tabLive() &&
        this.backendForTab(tab) === backend &&
        this.backends.get().includes(backend) &&
        ((submitted.assetsMissing.models === undefined &&
          modelReferences.length === 0) ||
          tab.store.doc === compiledDocument) &&
        !this.wire15ModeChangeBlocksSubmission(tab, scope, compiledDocument),
      onSubmitted: (ok) => {
        if (this.disposed) return;
        this.installRun(ok.execution, artifact, plan, undefined, {
          ...(ok.jobRef === undefined ? {} : { jobRef: ok.jobRef }),
          ...(ok.submittedBy === undefined
            ? {}
            : { submittedBy: ok.submittedBy }),
          ...(sourceDocument === undefined
            ? {}
            : { sourceDocument: sourceDocument.sourceDocument }),
          workflowName,
        });
        this.log(
          "info",
          this.backendFor(ok.execution.connection)?.label ??
            String(ok.execution.connection),
          `job submitted: ${ok.execution.prompt}`,
        );
      },
      onRejected: (diagnostics) => {
        if (tabLive())
          this.replaceProblems(tab.id, [
            ...artifact.diagnostics,
            ...diagnostics,
          ]);
      },
      onTransportError: (message) => {
        if (tabLive())
          this.reportProblems(tab.id, [
            diag(
              "error",
              "validation",
              "submit.transportFailed",
              `failed to submit prompt: ${message}`,
            ),
          ]);
      },
      onSuperseded: (assets) => {
        if (tabLive())
          this.reportProblems(tab.id, [
            diag(
              "warning",
              "validation",
              "submit.assetsStillMissing",
              `submission still missing ${assets.length} asset(s); its consent dialog was superseded - queue again to retry`,
            ),
          ]);
      },
    });
  }

  /** Keys already hydrated (or being hydrated) from /history. */
  private readonly hydrated = new Set<string>();
  private pendingExecutionHydrations = 0;

  private prepareExecutionHydration(
    backend: Backend,
  ): PrepareExecutionHydration {
    const connection = backend.connection;
    return (ref) => {
      const generation = this.assetConnectionGenerations.get(connection);
      const held = this.store.get(ref);
      if (held === undefined) return async () => false;
      const project = activeProjectId();
      const current = (): boolean => {
        const state = this.store.get(ref);
        return (
          !this.disposed &&
          activeProjectId() === project &&
          generation === this.assetConnectionGenerations.get(connection) &&
          this.backendFor(backend.id) === backend &&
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
  private hydrateCachedOutputs(
    execs: ReadonlyMap<string, ExecutionState>,
  ): void {
    if (this.disposed) return;
    for (const state of execs.values()) {
      if (
        !["completed", "error", "cancelled"].includes(state.status) ||
        state.artifactsHydrated
      )
        continue;
      if (this.hydrated.has(state.key)) continue;
      // Route by the execution's OWN connection; a removed backend's runs
      // simply stay unhydrated (retried if it is ever re-added).
      const backend = this.backendFor(state.ref.connection);
      if (!backend) continue;
      this.hydrated.add(state.key);
      this.pendingExecutionHydrations += 1;
      void hydrateDinksterTerminalExecution(
        backend.connection,
        this.store,
        state.ref,
        this.prepareExecutionHydration(backend),
      )
        .then(() => {
          if (!this.store.get(state.ref)?.artifactsHydrated)
            this.hydrated.delete(state.key);
        })
        .catch(() => this.hydrated.delete(state.key))
        .finally(() => {
          this.pendingExecutionHydrations -= 1;
        });
    }
  }

  /**
   * Latest execution belonging to a document lineage. Matching is by the
   * artifact's snapshot lineage - executions render on the right tab no
   * matter which tab is active.
   */
  latestExecutionFor(lineage: LineageId): ExecutionState | undefined {
    let latest: ExecutionState | undefined;
    for (const state of this.store.executions.get().values()) {
      if (state.artifact?.snapshot.lineage !== lineage) continue;
      if (!latest || state.queuedAt > latest.queuedAt) latest = state;
    }
    return latest;
  }

  executionList(): readonly ExecutionState[] {
    return [...this.store.executions.get().values()].sort(
      (a, b) => b.queuedAt - a.queuedAt,
    );
  }

  /**
   * Executions owned by one workflow tab, newest first. The compile
   * artifact's snapshot lineage is the existing ownership contract: foreign
   * jobs without an artifact cannot be attributed and are never guessed into
   * a workflow queue.
   */
  executionsForTab(tab: Tab): readonly ExecutionState[] {
    if (tab.readOnlyDocument) return [];
    if (tab.execution) {
      const state = this.store.get(tab.execution);
      return state ? [state] : [];
    }
    const lineage = tab.store.doc.lineage;
    return this.executionList().filter(
      (state) => state.artifact?.snapshot.lineage === lineage,
    );
  }

  private lastEndedExecutionForTab(tab: Tab): ExecutionState | undefined {
    return this.executionsForTab(tab)
      .filter((run) => run.status !== "queued" && run.status !== "running")
      .sort((a, b) => (b.endedAt ?? b.queuedAt) - (a.endedAt ?? a.queuedAt))[0];
  }

  tabRunState(tab: Tab): "idle" | "queued" | "running" | "finished" | "failed" {
    const runs = this.executionsForTab(tab);
    if (runs.some((run) => run.status === "running")) return "running";
    if (runs.some((run) => run.status === "queued")) return "queued";
    const latest = this.lastEndedExecutionForTab(tab);
    if (
      latest === undefined ||
      this.clearedTabResults.get().get(tab.id) === latest.key
    )
      return "idle";
    if (latest.status === "completed") return "finished";
    if (latest.status === "error" || latest.status === "interrupted")
      return "failed";
    return "idle";
  }

  /**
   * The execution a tab's overlay shows: frozen tabs show EXACTLY their
   * execution; live tabs show their pinned execution when one is pinned (and
   * still valid), otherwise the latest execution of their lineage.
   */
  executionForTab(tab: Tab): ExecutionState | undefined {
    if (tab.boardCard)
      return this.executionsForBoardCard(
        tab.boardCard.entry,
        tab.boardCard.cardId,
      )[0];
    if (tab.readOnlyDocument) return undefined;
    if (tab.execution) return this.store.get(tab.execution);
    const execution =
      this.pinnedExecutionFor(tab) ??
      this.latestExecutionFor(tab.store.doc.lineage);
    if (!execution?.resolvedSecretErrors?.length) return execution;
    const resolved = new Set(execution.resolvedSecretErrors);
    const errors = execution.errors.filter((error) => !resolved.has(error));
    const repairedNodes = new Set(
      execution.resolvedSecretErrors.map((error) => error.data?.["runtimeId"]),
    );
    for (const error of errors) repairedNodes.delete(error.data?.["runtimeId"]);
    return {
      ...execution,
      errors,
      nodes: Object.fromEntries(
        Object.entries(execution.nodes).filter(
          ([id, progress]) =>
            progress.state !== "error" || !repairedNodes.has(id),
        ),
      ),
    };
  }

  /**
   * Resolve a live tab's pin to a real execution of ITS lineage. A pin whose
   * execution vanished (history eviction) or never matched the tab's lineage
   * resolves to nothing, so the tab silently falls back to follow-latest
   * rather than showing a foreign or empty overlay.
   */
  private pinnedExecutionFor(tab: Tab): ExecutionState | undefined {
    if (isReadOnlyTab(tab)) return undefined;
    const ref = this.overlayPins.get().get(tab.id);
    if (!ref) return undefined;
    const state = this.store.get(ref);
    if (state?.artifact?.snapshot.lineage !== tab.store.doc.lineage)
      return undefined;
    return state;
  }

  /** Whether a live tab's overlay follows the newest run or a pinned one. */
  overlayModeForTab(tab: Tab): "latest" | "pinned" {
    return this.pinnedExecutionFor(tab) ? "pinned" : "latest";
  }

  /**
   * Pin a live tab's execution overlay to one explicit run. VIEW state:
   * never serialized, never routed through document commands. Rejects
   * frozen tabs and executions from another lineage - an execution may only
   * overlay the live tab it was submitted from.
   */
  pinExecutionOverlay(tabId: string, ref: ExecutionRef): boolean {
    const tab = this.tabs.get().find((t) => t.id === tabId);
    if (!tab || isReadOnlyTab(tab)) return false;
    const state = this.store.get(ref);
    if (state?.artifact?.snapshot.lineage !== tab.store.doc.lineage)
      return false;
    this.overlayPins.update((pins) => new Map(pins).set(tabId, ref));
    return true;
  }

  /** Return a live tab's overlay to following its lineage's newest run. */
  followLatestExecution(tabId: string): void {
    if (!this.overlayPins.get().has(tabId)) return;
    this.overlayPins.update((pins) => {
      const next = new Map(pins);
      next.delete(tabId);
      return next;
    });
  }

  /** The live (editable) tab of a lineage, if it is open. */
  liveTabFor(lineage: LineageId): Tab | undefined {
    return this.tabs
      .get()
      .find((t) => !isReadOnlyTab(t) && t.store.doc.lineage === lineage);
  }

  /**
   * Session-identity forwarding for store swaps that CONTINUE an editing
   * session (workspace-authority promotion adopts the document and its
   * history). Re-opening a document is deliberately NOT a continuation:
   * plans captured against the closed session must never advance the
   * fresh one, even though the lineage matches.
   */
  private readonly sessionContinuations = new WeakMap<
    DocumentSession,
    {
      readonly session: DocumentSession;
      readonly previous?: WorkflowDocument;
      readonly adopted?: WorkflowDocument;
    }
  >();

  /**
   * The live tab whose editing session continues `session`: the tab still
   * holding it as its store, or the one holding its recorded continuation
   * after a store swap landed while a plan was in flight. Callers
   * re-validate per-step against the found tab's current document.
   */
  liveTabContinuing(session: DocumentSession): Tab | undefined {
    let current = session;
    for (
      let next = this.sessionContinuations.get(current);
      next;
      next = this.sessionContinuations.get(current)
    ) {
      current = next.session;
    }
    return this.tabs
      .get()
      .find((tab) => !isReadOnlyTab(tab) && tab.store === current);
  }

  /** View-only edits and identical-document authority swaps preserve execution answers. */
  isContinuingExecutionDocument(
    session: DocumentSession,
    document: WorkflowDocument,
    current: Tab,
  ): boolean {
    for (
      let next = this.sessionContinuations.get(session);
      next;
      next = this.sessionContinuations.get(session)
    ) {
      if (
        next.previous === undefined ||
        next.adopted === undefined ||
        !sameExecutionDocument(document, next.previous)
      )
        return false;
      document = next.adopted;
      session = next.session;
    }
    return (
      session === current.store &&
      sameExecutionDocument(document, current.store.doc)
    );
  }

  /** Follow node identity only through an identical-document authority swap. */
  isContinuingNode(
    session: DocumentSession,
    graphId: string,
    source: GraphDef["nodes"][string],
    current: GraphDef["nodes"][string] | undefined,
  ): boolean {
    let node = source;
    for (
      let next = this.sessionContinuations.get(session);
      next;
      next = this.sessionContinuations.get(session)
    ) {
      if (next.previous?.graphs[graphId]?.nodes[node.id] !== node) return false;
      const adopted = next.adopted?.graphs[graphId]?.nodes[node.id];
      if (adopted === undefined) return false;
      node = adopted;
      session = next.session;
    }
    return node === current;
  }

  /**
   * Cached semantic hash per tab SESSION (WeakMap: a same-lineage
   * replacement restarts at revision 0 and must never see the old
   * session's hash; closed tabs collect without bookkeeping), validated
   * by document revision.
   */
  private readonly hashCache = new WeakMap<
    Tab,
    { revision: number; hash: string }
  >();

  private semanticHashOfTab(tab: Tab): string {
    const cached = this.hashCache.get(tab);
    if (cached && cached.revision === tab.store.revision) return cached.hash;
    const hash = semanticHashOf(
      tab.store.doc,
      (type) => this.virtualNodeSchema(type)?.virtual === true,
    );
    this.hashCache.set(tab, { revision: tab.store.revision, hash });
    return hash;
  }

  /**
   * Does a frozen tab's snapshot still match the live document? Semantic
   * hashes compare graph content only (positions/pan don't count), so
   * "in-sync" means the execution truthfully reflects the live workflow.
   */
  frozenSyncStatus(tab: Tab): FrozenSyncStatus | undefined {
    if (!tab.execution) return undefined;
    const artifact = this.store.get(tab.execution)?.artifact;
    if (!artifact) return undefined;
    const live = this.liveTabFor(tab.store.doc.lineage);
    if (!live) return "no-live-tab";
    return this.semanticHashOfTab(live) === artifact.semanticHash
      ? "in-sync"
      : "diverged";
  }

  /** A frozen tab is named by its workflow and the time the run was queued, such as "Portrait, 14:02". */
  private frozenTitleSuffix(ref: ExecutionRef): string {
    const state = this.store.get(ref);
    return state === undefined ? "" : `, ${runClock(state.queuedAt)}`;
  }

  tabTitleFor(ref: ExecutionRef): string {
    const state = this.store.executions.get().get(executionKey(ref));
    const snapshot = state?.artifact?.snapshot;
    if (snapshot?.ext?.["dinkster.boardCard"] !== undefined)
      return (
        state?.workflowName ??
        snapshot.graphs[snapshot.root]?.name ??
        "Untitled"
      );
    return (
      (snapshot && this.liveTabFor(snapshot.lineage)?.title) ?? "(external)"
    );
  }
}

/**
 * True when any node in any graph resolves to a schema with a lazy-switch
 * `selector`. Cheap O(nodes) scan with per-type memoization; gates the full
 * would-run closure compile in scopeClosureCached.
 */
export function documentHasLazySelector(
  document: WorkflowDocument,
  resolve: CompileInput["resolve"],
): boolean {
  const byType = new Map<string, boolean>();
  for (const graph of Object.values(document.graphs)) {
    for (const node of Object.values(graph.nodes)) {
      let has = byType.get(node.type);
      if (has === undefined) {
        has = resolve(node.type)?.selector !== undefined;
        byType.set(node.type, has);
      }
      if (has) return true;
    }
  }
  return false;
}

function workflowNodeTitlesOnlyChanged(
  current: WorkflowDocument,
  candidate: WorkflowDocument,
): boolean {
  const sameExcept = (left: object, right: object, key: string): boolean => {
    const before = Object.entries(left).filter(([name]) => name !== key);
    const after = Object.entries(right).filter(([name]) => name !== key);
    return (
      before.length === after.length &&
      after.every(
        ([name, value]) =>
          Object.hasOwn(left, name) &&
          value === (left as Record<string, unknown>)[name],
      )
    );
  };
  if (!sameExcept(current, candidate, "graphs")) return false;
  if (
    Object.keys(current.graphs).length !== Object.keys(candidate.graphs).length
  )
    return false;
  return Object.entries(candidate.graphs).every(([id, graph]) => {
    const before = current.graphs[id];
    if (before === graph) return true;
    if (
      !before ||
      !sameExcept(before, graph, "nodes") ||
      Object.keys(before.nodes).length !== Object.keys(graph.nodes).length
    )
      return false;
    return Object.entries(graph.nodes).every(([nodeId, node]) => {
      const previous = before.nodes[nodeId];
      return (
        previous === node ||
        (previous !== undefined &&
          (previous.title === undefined ||
            typeof previous.title === "string") &&
          (node.title === undefined || typeof node.title === "string") &&
          sameExcept(previous, node, "title"))
      );
    });
  });
}

function sameExecutionDocument(
  left: WorkflowDocument,
  right: WorkflowDocument,
): boolean {
  return (
    Object.keys(left).length === Object.keys(right).length &&
    Object.entries(right).every(
      ([key, value]) =>
        key === "view" || value === left[key as keyof WorkflowDocument],
    )
  );
}

export type { ReadonlySignal };
