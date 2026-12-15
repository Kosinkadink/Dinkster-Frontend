/**
 * DinksterConnection: one native Dinkster server = one connection.
 *
 * Owns the quarantined native protocol surface:
 *   GET    /api/nodes                        schema wire v3 -> SchemaRegistry
 *   GET    /api/workers                      execution-location catalog
 *   POST   /api/jobs                         {clientId, jobId, targets, graph, previews?, placement?}
 *   GET    /api/jobs/{clientId}/{jobId}      job_to_wire (hydration/reconcile)
 *   DELETE /api/jobs/{clientId}/{jobId}      cancel
 *   GET    /api/events?clientId=...          WS, normalized by DinksterNormalizer
 *
 * Everything downstream sees the SAME normalized models and NormalizedEvents
 * as the Comfy-v1 path - protocol choice never leaks past this module.
 *
 * Identity: the client OWNS job ids (server requires a client-supplied
 * jobId); ExecutionRef.prompt = jobId, so submission knows its execution
 * identity before the server responds and WS routing needs no round trip.
 *
 * Prompt lowering: the compiler's artifact carries the flat V1 prompt shape
 * (class_type + [nodeId, outputIndex] link tuples). promptToDinksterGraph
 * converts that to the native graph wire ({nodeType, inputs with $link by
 * OUTPUT ID}) using compiler-owned outputIds, or the schema registry for
 * legacy prompts without them. Region artifacts carry a native graph directly.
 */

import {
  credentialFetch,
  mintDelegation,
  type CollabCredentials,
  type Delegation,
  type MintDelegation,
} from "./credentials.js";
import { requestWithDeadline } from "./request-deadline.js";
import { registryFetch } from "./registry-fetch.js";
import {
  fetchRequest,
  RequestFailure,
  requestFetch,
  requestFailure,
  requestFailureReason,
} from "./request-failure.js";
import {
  decodeModelLicenseDecision,
  decodeModelLicenseSettings,
  type ModelLicenseDecision,
  type ModelLicenseSettings,
} from "./model-licenses.js";
import {
  decodeModelProviderStatus,
  decodeModelProviderSignIn,
  decodeModelProviderPoll,
  type ModelProviderStatus,
  type ModelProviderSignIn,
  type ModelProviderPoll,
} from "./model-provider.js";
import {
  decodeModelDownloadPlan,
  decodeModelDownloadJob,
  decodeModelDownloadJobs,
  decodeModelPresence,
  ModelDownloadBusyError,
  type ModelRequirement,
  type ModelDownloadRequirement,
  type ModelDownloadPlan,
  type ModelDownloadJob,
  type ModelDownloadSpace,
  type ModelPresence,
} from "./model-downloads.js";
import {
  asPromptId,
  uuidv4,
  createSignal,
  canonicalJson,
  decodeEffectiveExtensionSnapshot,
  decodeReplacementRulesPayload,
  diag,
  DINKSTER_SCHEMA_WIRE_VERSION,
  DINKSTER_GRAPH_FEATURE_REGIONS,
  DinksterNormalizer,
  decodeDinksterBinaryFrame,
  fnv1a64,
  nodeStatesFromDinksterJob,
  inputsOf,
  outputsOf,
  packsFromDinksterWire,
  parseDinksterNodes,
  parseDinksterSchema,
  isImportRule,
  isReplacementRule,
  sha256Hex,
  graphFeaturesFromDinksterWire,
  mergeableTypesFromDinksterWire,
  typeOwnersFromDinksterWire,
  typeDisplayNamesForCatalog,
  typeAcceptanceFromDinksterWire,
  serverInfoFromDinksterWire,
  replacementsHeaderFromDinksterWire,
  uploadLimitsFromDinksterWire,
  parseOccurrenceKey,
  schemaForEditorRole,
  validateDinksterGraph,
  type CompileArtifact,
  type ComfyTranslation,
  type CallAnswer,
  type CallRequest,
  type ConnectionId,
  type DecodedReplacementRules,
  type Diagnostic,
  type ExecutionArm,
  type DinksterGraphWire,
  type DinksterInputWire,
  type DinksterJobWire,
  type DinksterNodesPayload,
  type DinksterWireSchema,
  type DinksterRawJson,
  type DinksterRawMessage,
  type ExecutionRef,
  type EffectiveExtensionSnapshot,
  type Json,
  type JsonObject,
  type NodeSchema,
  type NormalizedEvent,
  type PreviewMode,
  type Prompt,
  type ReadonlySignal,
  type SchemaResolver,
  type WorkflowDocument,
  loadDocument,
} from "@dinkster/core";
import type {
  FetchLike,
  SchemaRegistry,
  SubmitResult,
} from "./connection-contract.js";
import type {
  ExecutionArtifact,
  ExecutionSubmitter,
} from "./execution-store.js";
import { EngineNotReadyError, parseEngineNotReady } from "./supervisor.js";
import {
  ReconnectingSocket,
  type CancelFn,
  type ConnectionStatus,
  type ScheduleFn,
  type WebSocketFactory,
} from "./reconnecting-socket.js";
import { DinksterValuesClient } from "./values.js";
import { expandDynamicPrompt } from "./dynamic-prompts.js";
import { callPackFunction } from "./pack-functions.js";
import { createLookupClient, type LookupClient } from "./lookups.js";
import {
  parseResultAssetOffer,
  type ResultAssetOffer,
} from "./result-asset-offer.js";

import {
  classifyLibraryChange,
  DINKSTER_GRAPH_FEATURE_PLACEMENT,
  promptToDinksterGraph,
  expandDynamicPromptsInGraph,
  dynamicPromptInputsForArtifact,
  targetsForArtifact,
  SchemaVersionMismatchError,
  PackSnapshotError,
  RuntimeSettingsError,
  PrincipalsError,
  ExecutionRequestError,
  runJournalIdentity,
  PackInstallError,
  PackPreparationError,
  parseAssetsMissingRejection,
  ProjectRevisionConflictError,
  IMAGE_DOCUMENT_MEDIA_TYPE,
  IMAGE_DOCUMENT_RENDER_PROFILE,
  IMAGE_DOCUMENT_RENDER_ENCODING,
  HISTORY_STATES,
  emptyDiagnostics,
  readUnavailableInference,
  decodePackSettings,
  record,
  requiredAndOptionalKeys,
  decodeMemoryStatus,
  decodeRuntimeSettingsError,
  decodePermissionCategories,
  decodePrincipalSummary,
  isReplacementProblem,
  isCompatSkip,
  decodeJobArtifacts,
  responseDiagnostic,
  responsePayload,
  decodeMachine,
  decodeWorkers,
  decodeExecutionSubmitter,
  RUN_JOURNAL_PAGE_LIMIT,
  RUN_JOURNAL_MAX_PAGES,
  validFolderSize,
  decodeModelLocationChildren,
  decodeModelFolderInspection,
  decodeModelSettingsState,
  uploadedAssetRef,
  parseAssetGuessMatches,
  libraryStorage,
  decodeRemovalFolder,
  decodeAssetCatalogEntry,
  decodeLibraryProject,
  decodeAccountStatus,
  imageDocumentDependencies,
  adoptedImageDocument,
  renderedImageDocument,
  isLibraryRecord,
  templateDescriptor,
  DOCS_PAGE_CACHE_MAX,
  docsDescriptor,
  decodeHistoryRun,
  type PromptToGraphResult,
  type ReplacementProblem,
  type CompatSkip,
  type DinksterDiagnostics,
  type PackInferenceUnavailable,
  type DinksterPackFailure,
  type RuntimeSettingSource,
  type RuntimeSettingMutability,
  type RuntimeSettingSection,
  type RuntimeSettings,
  type SecretScope,
  type SecretPresence,
  type PackSettingSchema,
  type PackSettings,
  type MemoryMeasurement,
  type MemoryGovernorDevice,
  type MemoryConsumerItem,
  type MemoryStatus,
  type RuntimeSettingsErrorBody,
  type PrincipalSummary,
  type DinksterConnectionConfig,
  type MachineInfo,
  type MachineTrustSource,
  type WorkerInfo,
  type DinksterJobRecord,
  type TerminalResultAssets,
  type RunJournalRecord,
  type RunJournalPage,
  type MissingAsset,
  type PackPreparationProgress,
  type PackInstallPlan,
  type PackInstallResult,
  type AssetSelectionOption,
  type MountDescriptor,
  type MountGrantOptions,
  type MountLocations,
  type AssetLocation,
  type MountSettings,
  type ModelFolderVisibility,
  type ModelLocation,
  type ModelSettings,
  type ModelFolderChildren,
  type ModelLocationChildren,
  type ModelFolderInspection,
  type ModelSettingsState,
  type MountScanProgress,
  type MountEntry,
  type MountEntryPage,
  type MountFolderEntry,
  type AssetGuessConfidence,
  type AssetGuessCandidate,
  type AssetGuessMatch,
  type MediaAssetRef,
  type AssetUploadDestination,
  type AssetUploadProgress,
  type AssetObservation,
  type LocalAssetCatalogEntry,
  type LocalAssetCatalogPage,
  type AssetAvailability,
  type AssetsMissingRejection,
  type DinksterSubmitResult,
  type LibraryStorage,
  type LibraryStorageCleanup,
  type ProjectNeeds,
  type AccountProjectLink,
  type AccountProjectChoices,
  type ProjectCreation,
  type LibraryProject,
  type FolderRemovalPreview,
  type ProjectRemoval,
  type FolderDeletion,
  type ProjectDeletion,
  type AccountStatus,
  type LibraryRecord,
  type ImageDocumentDependency,
  type AdoptedImageDocument,
  type ImageDocumentRenderProvenance,
  type RenderedImageDocument,
  type LibraryPage,
  type TemplateDescriptor,
  type TemplatePage,
  type DocsAssetDescriptor,
  type DocsLocaleDescriptor,
  type DocsDescriptor,
  type DocsPage,
  type HistoryRunRecord,
  type NodeExecutionReceipt,
  type HistoryPage,
} from "./dinkster-wire.js";
export {
  uuidv4,
  classifyLibraryChange,
  DINKSTER_GRAPH_FEATURE_PLACEMENT,
  promptToDinksterGraph,
  expandDynamicPromptsInGraph,
  dynamicPromptInputsForArtifact,
  targetsForArtifact,
  SchemaVersionMismatchError,
  PackSnapshotError,
  RuntimeSettingsError,
  PrincipalsError,
  ExecutionRequestError,
  runJournalIdentity,
  PackInstallError,
  PackPreparationError,
  parseAssetsMissingRejection,
  ProjectRevisionConflictError,
  IMAGE_DOCUMENT_MEDIA_TYPE,
  IMAGE_DOCUMENT_RENDER_PROFILE,
  IMAGE_DOCUMENT_RENDER_ENCODING,
  HISTORY_STATES,
  type PromptToGraphResult,
  type ReplacementProblem,
  type CompatSkip,
  type DinksterDiagnostics,
  type PackInferenceUnavailable,
  type DinksterPackFailure,
  type RuntimeSettingSource,
  type RuntimeSettingMutability,
  type RuntimeSettingSection,
  type RuntimeSettings,
  type SecretScope,
  type SecretPresence,
  type PackSettingSchema,
  type PackSettings,
  type MemoryMeasurement,
  type MemoryGovernorDevice,
  type MemoryConsumerItem,
  type MemoryStatus,
  type RuntimeSettingsErrorBody,
  type PrincipalSummary,
  type DinksterConnectionConfig,
  type MachineInfo,
  type MachineTrustSource,
  type WorkerInfo,
  type DinksterJobRecord,
  type TerminalResultAssets,
  type RunJournalRecord,
  type RunJournalPage,
  type MissingAsset,
  type PackPreparationProgress,
  type PackInstallPlan,
  type PackInstallResult,
  type AssetSelectionOption,
  type MountDescriptor,
  type MountGrantOptions,
  type MountLocations,
  type AssetLocation,
  type MountSettings,
  type ModelFolderVisibility,
  type ModelLocation,
  type ModelSettings,
  type ModelFolderChildren,
  type ModelLocationChildren,
  type ModelFolderInspection,
  type ModelSettingsState,
  type MountScanProgress,
  type MountEntry,
  type MountEntryPage,
  type MountFolderEntry,
  type AssetGuessConfidence,
  type AssetGuessCandidate,
  type AssetGuessMatch,
  type MediaAssetRef,
  type AssetUploadDestination,
  type AssetUploadProgress,
  type AssetObservation,
  type LocalAssetCatalogEntry,
  type LocalAssetCatalogPage,
  type AssetAvailability,
  type AssetsMissingRejection,
  type DinksterSubmitResult,
  type LibraryStorage,
  type LibraryStorageCleanup,
  type ProjectNeeds,
  type AccountProjectLink,
  type AccountProjectChoices,
  type ProjectCreation,
  type LibraryProject,
  type FolderRemovalPreview,
  type ProjectRemoval,
  type FolderDeletion,
  type ProjectDeletion,
  type AccountStatus,
  type LibraryRecord,
  type ImageDocumentDependency,
  type AdoptedImageDocument,
  type ImageDocumentRenderProvenance,
  type RenderedImageDocument,
  type LibraryPage,
  type TemplateDescriptor,
  type TemplatePage,
  type DocsAssetDescriptor,
  type DocsLocaleDescriptor,
  type DocsDescriptor,
  type DocsPage,
  type HistoryRunRecord,
  type NodeExecutionReceipt,
  type HistoryPage,
} from "./dinkster-wire.js";
export { type PreviewMode } from "@dinkster/core";
import {
  buildDinksterRegistry,
  fetchProvisionalNodesPayload,
  recordProjectOpened,
  sha256Digest,
} from "./dinkster-registry.js";
export {
  buildDinksterRegistry,
  fetchProvisionalNodesPayload,
  recordProjectOpened,
} from "./dinkster-registry.js";
import {
  cancelModelDownloadApi,
  cancelModelProviderSignInApi,
  checkModelPresenceApi,
  fetchModelDownloadApi,
  fetchModelDownloadsApi,
  fetchModelLicenseSettingsApi,
  fetchModelLocationChildrenApi,
  fetchModelProviderApi,
  forgetModelProviderApi,
  inspectModelFolderApi,
  modelVisibilityRequestApi,
  planModelDownloadApi,
  pollModelProviderSignInApi,
  reviewModelLicensesApi,
  saveModelProviderTokenApi,
  setModelLocationEnabledApi,
  startModelDownloadApi,
  startModelProviderSignInApi,
  updateModelLicenseSettingsApi,
  updateModelSettingsApi,
  type DinksterModelsContext,
} from "./dinkster-models-api.js";
import {
  clearHistoryApi,
  createLibraryRecordApi,
  deleteHistoryRunApi,
  deleteLibraryRecordApi,
  fetchBlueprintBodyApi,
  fetchDocsPageApi,
  fetchPackLocaleCatalogApi,
  fetchPackMediaApi,
  fetchTemplateBodyApi,
  getHistoryRunApi,
  getLibraryRecordApi,
  listDocsApi,
  listHistoryApi,
  listLibraryApi,
  listTemplatesApi,
  patchLibraryRecordApi,
  type DinksterLibraryContext,
} from "./dinkster-library-api.js";

export class DinksterConnection {
  readonly id: ConnectionId;
  readonly baseUrl: string;
  private readonly clientId: string;
  readonly project: string | undefined;
  private readonly keepSchemas:
    | ((payload: DinksterNodesPayload) => void)
    | undefined;
  private readonly fetchFn: FetchLike;
  private readonly browserUploadProgress: boolean;
  private readonly registryFetchFn: FetchLike;
  private readonly registryStaticUrl: () => string;
  private readonly normalizer: DinksterNormalizer;
  private readonly extensionSnapshots = new Map<
    string,
    EffectiveExtensionSnapshot
  >();
  private readonly listeners = new Set<(e: NormalizedEvent) => void>();
  private readonly resumedListeners = new Set<() => void>();
  private readonly problemListeners = new Set<(problem: Diagnostic) => void>();
  private readonly liveTerminalListeners = new Set<
    (execution: ExecutionRef) => void
  >();
  private readonly memoryListeners = new Set<(status: MemoryStatus) => void>();
  private readonly mountListeners = new Set<(progressOnly?: boolean) => void>();
  private readonly mountWriteListeners = new Set<() => void>();
  private readonly modelDownloadListeners = new Set<() => void>();
  private readonly libraryListeners = new Set<
    (kinds: readonly string[] | undefined) => void
  >();
  private readonly lookupListeners = new Set<
    (functions: readonly string[]) => void
  >();
  private readonly socket: ReconnectingSocket;
  private readonly jobIdFactory: () => string;
  private protocolErrors = 0;
  /**
   * The registry from this connection's last fetchSchemas(): submit resolves
   * link output ids against it, and artifact.schemaHash must match it (the
   * artifact contract: prompts are only valid against the registry they
   * compiled with).
   */
  private registry: SchemaRegistry | undefined;
  private schemaBody: string | undefined;
  private decodedSchemas: SchemaRegistry | undefined;
  private lastSchemasEtag: string | undefined;
  private lastProjectsEtag: string | undefined;
  private readonly projectEtags = new Map<string, string>();
  private schemaRequestGeneration = 0;
  private newestSchemaFetch:
    | { generation: number; promise: Promise<SchemaRegistry> }
    | undefined;
  readonly usesSharedTransport: boolean;
  private localUploadSupported = false;
  private localUploadRefused = false;
  private localUploadWasConnected = false;
  private localUploadSession: string | undefined;
  private localUploadCapability:
    | { readonly value: string; readonly expires: number }
    | undefined;
  private localUploadAttempt: Promise<void> | undefined;
  private localUploadRequests = new AbortController();
  private localUploadTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly uploadPolicyChanges = createSignal(0);
  readonly uploadPolicyGeneration: ReadonlySignal<number> =
    this.uploadPolicyChanges;
  /** Lazy: the peek client shares this connection's identity + fetch, and
   * its immutable rendition cache lives as long as the connection does. */
  private valuesClient: DinksterValuesClient | undefined;
  /** Jobs whose live events this connection has seen at least once. */
  private readonly seenLiveJobs = new Set<string>();
  /** In-flight journal backfills, keyed by runId: concurrent triggers coalesce. */
  private readonly runLogBackfills = new Map<string, Promise<void>>();
  /** Highest journal seq already replayed per runId; the next pass resumes past it. */
  private readonly runLogCursors = new Map<string, number>();
  /** Pack-scoped immutable Markdown bodies; promises coalesce concurrent readers. */
  private readonly docsPages = new Map<string, Promise<string | undefined>>();
  /** Pack-scoped immutable locale catalogs; promises coalesce concurrent readers. */
  private readonly packLocaleCatalogs = new Map<
    string,
    Promise<unknown | undefined>
  >();

  readonly status: ReadonlySignal<ConnectionStatus>;
  private readonly principalChanges = createSignal(0);
  readonly principalGeneration: ReadonlySignal<number> = this.principalChanges;
  private readonly secretChanges = createSignal(0);
  readonly secretRevision: ReadonlySignal<number> = this.secretChanges;
  private principalRevision: string | undefined;
  private principalRequests = new AbortController();
  private accountRequestGeneration = 0;
  private readonly memoryReads = new Map<
    boolean,
    { principal: AbortSignal; promise: Promise<MemoryStatus> }
  >();
  private readonly mountErrors = createSignal<string | undefined>(undefined);
  readonly mountError: ReadonlySignal<string | undefined> = this.mountErrors;
  private readonly folderReads = new Map<
    string,
    { readonly controller: AbortController; readonly promise: Promise<unknown> }
  >();
  private mountRequestGeneration = 0;
  private newestMountFetch:
    | { generation: number; promise: Promise<MountSettings> }
    | undefined;
  private lastMountSettingsEtag: string | undefined;
  private lastMountLocationsEtag: string | undefined;
  private lastModelSettingsEtag: string | undefined;

  constructor(config: DinksterConnectionConfig) {
    this.id = config.id;
    this.baseUrl = config.baseUrl;
    this.clientId = config.clientId;
    this.project = config.project;
    this.keepSchemas = config.keepSchemas;
    const fetchFn =
      config.fetchFn === undefined
        ? fetchRequest
        : requestFetch(config.fetchFn);
    this.registryFetchFn = requestFetch(registryFetch(config.fetchFn));
    this.registryStaticUrl = config.registryStaticUrl ?? (() => "");
    const authenticatedFetch =
      config.token !== undefined || config.actorKind !== undefined
        ? credentialFetch(config, fetchFn)
        : fetchFn;
    // XHR cannot enforce redirect:error or replace a caller's transport.
    this.browserUploadProgress =
      config.fetchFn === undefined &&
      config.token === undefined &&
      config.actorKind === undefined;
    this.usesSharedTransport = this.browserUploadProgress;
    this.fetchFn = async (url, init) => {
      const principal = this.principalRequests.signal;
      const signal =
        init?.signal === undefined || init.signal === null
          ? principal
          : AbortSignal.any([principal, init.signal]);
      const response = await authenticatedFetch(
        url,
        this.principalRevision === undefined ? init : { ...init, signal },
      );
      principal.throwIfAborted();
      return response;
    };
    this.jobIdFactory = config.jobIdFactory ?? uuidv4;
    // Malformed KNOWN events (recognized type, missing required fields) are
    // protocol errors, never silent drops; unknown kinds and uncorrelated
    // runId-only stragglers stay silent (forward compatibility).
    this.normalizer = new DinksterNormalizer(
      config.id,
      undefined,
      (detail) => this.reportProtocolError(detail),
      (digest) => this.extensionSnapshots.get(digest),
    );
    const wsUrl =
      config.wsUrl ??
      `${config.baseUrl.replace(/^http/, "ws")}/api/events?clientId=${encodeURIComponent(config.clientId)}`;
    const eventsUrl = `${config.baseUrl}/api/events?clientId=${encodeURIComponent(config.clientId)}`;
    this.socket = new ReconnectingSocket({
      url: wsUrl,
      ...((config.token !== undefined || config.actorKind === "agent") && {
        resolveUrl: async () => {
          if (config.token === undefined && config.actorKind !== "agent")
            return wsUrl;
          const preflight = await this.fetchFn(eventsUrl);
          if (preflight.status === 401 || preflight.status === 403) {
            throw await this.failExecutionRequest(preflight, "events");
          }
          const response = await this.fetchFn(
            `${this.baseUrl}/api/auth/ws-ticket`,
            { method: "POST" },
          );
          if (response.status === 401 || response.status === 403) {
            throw await this.failExecutionRequest(response, "ws-ticket");
          }
          if (!response.ok) throw await requestFailure(response);
          const body = (await response.json()) as { ticket?: unknown };
          if (typeof body.ticket !== "string")
            throw new Error("WebSocket authentication returned no ticket");
          return `${wsUrl}${wsUrl.includes("?") ? "&" : "?"}ticket=${encodeURIComponent(body.ticket)}`;
        },
      }),
      ...(config.webSocketFactory
        ? { webSocketFactory: config.webSocketFactory }
        : {}),
      ...(config.scheduleFn ? { scheduleFn: config.scheduleFn } : {}),
      ...(config.cancelFn ? { cancelFn: config.cancelFn } : {}),
      onData: (data) => this.handleWsData(data),
      onResumed: () => {
        for (const listener of [...this.resumedListeners]) listener();
      },
    });
    this.status = this.socket.status;
    this.status.subscribe((status) => {
      this.valuesClient = undefined;
      this.invalidateMountSettings();
      if (status === "connected") {
        if (this.localUploadWasConnected) this.localUploadRefused = false;
        this.localUploadWasConnected = true;
      }
    });
  }

  /** Subscribe to normalized events. Returns unsubscribe. */
  onEvent(listener: (e: NormalizedEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Catch up after a planned stream gap without retiring admitted asset readers. */
  onStreamResumed(listener: () => void): () => void {
    this.resumedListeners.add(listener);
    return () => {
      this.resumedListeners.delete(listener);
    };
  }

  onProblem(listener: (problem: Diagnostic) => void): () => void {
    this.problemListeners.add(listener);
    return () => {
      this.problemListeners.delete(listener);
    };
  }

  private emitProblem(problem: Diagnostic): void {
    for (const listener of this.problemListeners) listener(problem);
  }

  private async failExecutionRequest(
    response: Response,
    operation: string,
  ): Promise<ExecutionRequestError> {
    const payload = await responsePayload(response);
    const problem = responseDiagnostic(response.status, payload, operation);
    this.emitProblem(problem);
    if (operation === "events" || operation === "ws-ticket")
      this.socket.disconnect();
    return new ExecutionRequestError(problem, response.status, payload);
  }

  /** Subscribe to persisted terminal job_state messages, excluding fetched replays. */
  onLiveTerminal(listener: (execution: ExecutionRef) => void): () => void {
    this.liveTerminalListeners.add(listener);
    return () => this.liveTerminalListeners.delete(listener);
  }

  /** Subscribe to the server's droppable memory telemetry stream. */
  onMemoryStatus(listener: (status: MemoryStatus) => void): () => void {
    this.memoryListeners.add(listener);
    return () => this.memoryListeners.delete(listener);
  }

  /** Progress refreshes storage displays without retiring reads or changing authority. */
  onMountsChanged(listener: (progressOnly?: boolean) => void): () => void {
    this.mountListeners.add(listener);
    return () => this.mountListeners.delete(listener);
  }

  /** Download start, completion, failure, or cancellation pings so idle clients avoid polling. */
  onModelDownloadsChanged(listener: () => void): () => void {
    this.modelDownloadListeners.add(listener);
    return () => this.modelDownloadListeners.delete(listener);
  }

  /** Subscribe to local mount and model-folder write invalidations on this connection. */
  onMountWriteInvalidated(listener: () => void): () => void {
    this.mountWriteListeners.add(listener);
    return () => this.mountWriteListeners.delete(listener);
  }

  /** Drop in-flight folder metadata reads so the next read fetches fresh mount state. */
  invalidateMountSettings(): void {
    for (const read of this.folderReads.values()) read.controller.abort();
    this.folderReads.clear();
    for (const listener of [...this.mountWriteListeners]) listener();
  }

  private readFolderMetadata<T>(
    key: string,
    read: (signal: AbortSignal) => Promise<T>,
    fresh = false,
  ): Promise<T> {
    const previous = this.folderReads.get(key);
    if (previous && !fresh) return previous.promise as Promise<T>;
    previous?.controller.abort();
    const controller = new AbortController();
    const promise = requestWithDeadline(
      read,
      undefined,
      AbortSignal.any([this.principalRequests.signal, controller.signal]),
    );
    const current = { controller, promise };
    this.folderReads.set(key, current);
    const settle = (): void => {
      if (this.folderReads.get(key) === current) this.folderReads.delete(key);
    };
    void promise.then(settle, settle);
    return promise;
  }

  /** Change kinds carry no record identities; missing kinds require a full refresh. */
  onLibraryChanged(
    listener: (kinds: readonly string[] | undefined) => void,
  ): () => void {
    this.libraryListeners.add(listener);
    return () => this.libraryListeners.delete(listener);
  }

  /** The declared lookups whose kept answers a host event made old, by wire name. */
  onLookupsChanged(
    listener: (functions: readonly string[]) => void,
  ): () => void {
    this.lookupListeners.add(listener);
    return () => this.lookupListeners.delete(listener);
  }

  private emit(events: readonly NormalizedEvent[]): void {
    for (const e of events) for (const l of [...this.listeners]) l(e);
  }

  private emitRaw(raw: DinksterRawMessage, live: boolean): void {
    if (
      live &&
      !(raw instanceof ArrayBuffer) &&
      (raw.type === "mounts_changed" || raw.type === "library_changed")
    ) {
      if (raw.type === "mounts_changed") {
        const progressOnly = raw["progressOnly"] === true;
        for (const listener of [...this.mountListeners]) listener(progressOnly);
      } else {
        const kinds = raw["kinds"];
        const checked =
          Array.isArray(kinds) &&
          kinds.length > 0 &&
          kinds.every((kind): kind is string => typeof kind === "string")
            ? kinds
            : undefined;
        if (classifyLibraryChange(checked) === "authority") {
          this.invalidateMountSettings();
          for (const listener of [...this.mountListeners]) listener(false);
        }
        for (const listener of [...this.libraryListeners]) listener(checked);
      }
      return;
    }
    if (
      live &&
      !(raw instanceof ArrayBuffer) &&
      raw.type === "model_downloads_changed"
    ) {
      for (const listener of [...this.modelDownloadListeners]) listener();
      return;
    }
    if (
      live &&
      !(raw instanceof ArrayBuffer) &&
      raw.type === "lookups_changed"
    ) {
      const functions = Array.isArray(raw["functions"])
        ? raw["functions"].filter((name) => typeof name === "string")
        : [];
      if (functions.length > 0)
        for (const listener of [...this.lookupListeners]) listener(functions);
      return;
    }
    if (live && !(raw instanceof ArrayBuffer)) this.noteLiveJobEvent(raw);
    const events = this.normalizer.normalize(raw);
    this.emit(events);
    if (
      !live ||
      raw instanceof ArrayBuffer ||
      raw.type !== "job_state" ||
      (raw["state"] !== "completed" &&
        raw["state"] !== "failed" &&
        raw["state"] !== "cancelled")
    )
      return;
    const jobId = raw["jobId"];
    if (typeof jobId !== "string" || jobId === "") return;
    for (const listener of [...this.liveTerminalListeners])
      listener(this.executionFor(jobId));
  }

  // -- Schemas ----------------------------------------------------------------

  private localUploadHeaders(): Record<string, string> {
    const capability = this.localUploadCapability;
    return capability !== undefined &&
      capability.expires > Date.now() &&
      this.localUploadSession !== undefined
      ? {
          "X-Dinkster-Upload-Session": this.localUploadSession,
          "X-Dinkster-Local-Upload": capability.value,
          "X-Dinkster-Upload-Origin": window.location.origin,
        }
      : {};
  }

  private cancelLocalUpload(): void {
    this.localUploadRequests.abort();
    this.localUploadRequests = new AbortController();
    this.localUploadAttempt = undefined;
    clearTimeout(this.localUploadTimer);
    this.localUploadCapability = undefined;
    this.localUploadRefused = false;
  }

  private async proveLocalUpload(): Promise<void> {
    if (
      !this.localUploadSupported ||
      this.localUploadRefused ||
      typeof window === "undefined" ||
      window.top !== window.self ||
      (this.localUploadCapability?.expires ?? 0) > Date.now() + 30000
    )
      return;
    if (this.localUploadAttempt) return this.localUploadAttempt;
    const principal = this.principalRequests.signal;
    const lifetime = this.localUploadRequests.signal;
    this.localUploadCapability = undefined;
    this.localUploadAttempt = (async () => {
      try {
        this.localUploadSession ??= Array.from(
          crypto.getRandomValues(new Uint8Array(32)),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join("");
        const headers = {
          "Content-Type": "application/json",
          "X-Dinkster-Upload-Session": this.localUploadSession,
          "X-Dinkster-Upload-Origin": window.location.origin,
        };
        const signal = AbortSignal.any([
          principal,
          lifetime,
          AbortSignal.timeout(3000),
        ]);
        const response = await this.fetchFn(
          `${this.baseUrl}/api/assets/local-upload-challenge`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ origin: window.location.origin }),
            signal,
            expectedStatuses: [400, 403],
          },
        );
        if (response.status === 400 || response.status === 403) {
          if (!lifetime.aborted) this.localUploadRefused = true;
          return;
        }
        if (!response.ok) return;
        const challenge = (await response.json()) as {
          challenge?: unknown;
          port?: unknown;
        };
        if (
          typeof challenge.challenge !== "string" ||
          typeof challenge.port !== "number" ||
          !Number.isInteger(challenge.port) ||
          challenge.port < 1 ||
          challenge.port > 65535
        )
          return;
        // This request must bypass every engine/frontend proxy and credential wrapper.
        const proofResponse = await fetch(
          `http://127.0.0.1:${challenge.port}/prove`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ challenge: challenge.challenge }),
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
            mode: "cors",
            signal,
          },
        );
        if (!proofResponse.ok) return;
        const proof = (await proofResponse.json()) as { proof?: unknown };
        if (typeof proof.proof !== "string") return;
        const redemption = await this.fetchFn(
          `${this.baseUrl}/api/assets/local-upload-redeem`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              challenge: challenge.challenge,
              proof: proof.proof,
            }),
            signal,
          },
        );
        if (!redemption.ok) return;
        const lease = (await redemption.json()) as {
          capability?: unknown;
          expiresIn?: unknown;
        };
        if (
          typeof lease.capability !== "string" ||
          typeof lease.expiresIn !== "number" ||
          !Number.isFinite(lease.expiresIn) ||
          lease.expiresIn <= 0 ||
          lease.expiresIn > 300
        )
          return;
        signal.throwIfAborted();
        this.localUploadCapability = {
          value: lease.capability,
          expires: Date.now() + lease.expiresIn * 1000,
        };
        clearTimeout(this.localUploadTimer);
        // Renewal keeps the limits already shown, so only a failed renewal is a policy change.
        this.localUploadTimer = setTimeout(
          () => {
            void this.proveLocalUpload().then(() => {
              if (
                this.localUploadCapability === undefined &&
                !lifetime.aborted
              ) {
                this.uploadPolicyChanges.update((value) => value + 1);
              }
            });
          },
          Math.max(1, lease.expiresIn - 30) * 1000,
        );
      } catch {
        // Browser network restrictions, an absent listener or stale proof keep ordinary caps.
        if (!lifetime.aborted) this.localUploadCapability = undefined;
      }
    })().finally(() => {
      if (!lifetime.aborted) this.localUploadAttempt = undefined;
    });
    return this.localUploadAttempt;
  }

  get schemasEtag(): string | undefined {
    return this.lastSchemasEtag;
  }

  async fetchSchemas(options?: {
    readonly ifNoneMatch?: string | undefined;
    readonly cached?: SchemaRegistry | undefined;
  }): Promise<SchemaRegistry> {
    const generation = ++this.schemaRequestGeneration;
    const promise = requestWithDeadline((signal) =>
      this.fetchSchemasPass(generation, signal, 3, false, options),
    );
    this.newestSchemaFetch = { generation, promise };
    // A superseded invocation must hand back the registry the connection
    // actually committed, not its own stale decode: follow the newest fetch
    // until this invocation IS the newest. A stale fetch's failure is
    // likewise answered by the newer fetch.
    let current = { generation, promise };
    for (;;) {
      const newest = (): {
        generation: number;
        promise: Promise<SchemaRegistry>;
      } => this.newestSchemaFetch ?? current;
      try {
        const registry = await current.promise;
        if (newest().generation === current.generation) {
          if (current.generation !== this.schemaRequestGeneration) {
            throw new Error("schema fetch invalidated by server reconnect");
          }
          return registry;
        }
      } catch (error) {
        if (newest().generation === current.generation) throw error;
      }
      current = newest();
    }
  }

  private async fetchSchemasPass(
    generation: number,
    signal: AbortSignal,
    pairingAttempts = 3,
    localityAttempted = false,
    options?: {
      readonly ifNoneMatch?: string | undefined;
      readonly cached?: SchemaRegistry | undefined;
    },
  ): Promise<SchemaRegistry> {
    if (!localityAttempted && this.localUploadSupported)
      await this.proveLocalUpload();
    const query =
      this.project === undefined
        ? ""
        : `?${new URLSearchParams({ project: this.project })}`;
    const conditionalHeaders =
      !localityAttempted && options?.ifNoneMatch !== undefined
        ? { "If-None-Match": options.ifNoneMatch }
        : {};
    const res = await this.fetchFn(`${this.baseUrl}/api/nodes${query}`, {
      signal,
      headers: { ...this.localUploadHeaders(), ...conditionalHeaders },
    });
    if (res.status === 304) {
      const held = this.decodedSchemas ?? options?.cached;
      if (held !== undefined) {
        if (generation === this.schemaRequestGeneration) {
          this.registry = held;
          this.decodedSchemas = held;
          this.lastSchemasEtag =
            res.headers.get("etag") ??
            options?.ifNoneMatch ??
            this.lastSchemasEtag;
          const pair = held.extensionSnapshotPair;
          if (pair) this.extensionSnapshots.set(pair.digest, pair.snapshot);
        }
        return held;
      }
      return this.fetchSchemasPass(
        generation,
        signal,
        pairingAttempts,
        localityAttempted,
      );
    }
    if (res.status === 503) {
      // A supervisor gates every proxied route with 503 engine-not-ready
      // until the engine answers healthy. Surface that as its own error so
      // the app renders "starting", never a connection failure.
      const gate = parseEngineNotReady(
        await res
          .clone()
          .json()
          .catch(() => undefined),
      );
      if (gate) throw new EngineNotReadyError(gate.state);
    }
    if (!res.ok) throw await requestFailure(res);
    const etag = res.headers.get("etag") ?? undefined;
    const body = await res.text();
    signal.throwIfAborted();
    if (body === this.schemaBody && this.decodedSchemas !== undefined) {
      const registry = this.decodedSchemas;
      if (generation === this.schemaRequestGeneration) {
        this.registry = registry;
        if (etag !== undefined) this.lastSchemasEtag = etag;
        const pair = registry.extensionSnapshotPair;
        if (pair) this.extensionSnapshots.set(pair.digest, pair.snapshot);
      }
      return registry;
    }
    const raw: unknown = JSON.parse(body);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("GET /api/nodes: malformed schema payload");
    }
    const payload = raw as DinksterNodesPayload;
    const header = payload.dinkster as
      | {
          localUploadProof?: unknown;
          uploadLimitsPartial?: unknown;
          schemaWire?: unknown;
          version?: unknown;
        }
      | undefined;
    this.localUploadSupported = header?.localUploadProof === true;
    if (header?.uploadLimitsPartial !== true)
      this.localUploadCapability = undefined;
    if (!localityAttempted && this.localUploadSupported) {
      await this.proveLocalUpload();
      if (this.localUploadCapability !== undefined)
        return this.fetchSchemasPass(generation, signal, pairingAttempts, true);
    }
    // Wire version rides the dinkster header (schemaWire) on current backends;
    // top-level schemaVersion is the API surface version there. Older shapes
    // carry the wire version top-level. Same resolution as parseDinksterNodes.
    const wireVersion =
      serverInfoFromDinksterWire(payload)?.schemaWire ?? payload.schemaVersion;
    if (wireVersion !== DINKSTER_SCHEMA_WIRE_VERSION) {
      throw new SchemaVersionMismatchError(
        header?.schemaWire ?? wireVersion,
        typeof header?.version === "string" ? header.version : undefined,
        header?.schemaWire !== undefined,
      );
    }
    if (
      typeof payload.nodes !== "object" ||
      payload.nodes === null ||
      Array.isArray(payload.nodes)
    ) {
      throw new Error(
        "GET /api/nodes: malformed or unsupported schema payload",
      );
    }
    // A partial catalog cannot establish that a node is missing. The composition
    // event retries this read; all consumers keep the last complete table meanwhile.
    if (payload.composing === true) throw new EngineNotReadyError("starting");
    let extensionSnapshotPair:
      | {
          readonly digest: string;
          readonly snapshot: EffectiveExtensionSnapshot;
        }
      | undefined;
    if (payload.extensionSnapshotDigest !== undefined) {
      try {
        if (
          typeof payload.extensionSnapshotDigest !== "string" ||
          !/^sha256:[0-9a-f]{64}$/.test(payload.extensionSnapshotDigest)
        ) {
          throw new Error("GET /api/nodes: malformed extensionSnapshotDigest");
        }
        const extensionSnapshotDigest = payload.extensionSnapshotDigest;
        const snapshotResponse = await this.fetchFn(
          `${this.baseUrl}/api/extensions/snapshot`,
          { signal },
        );
        if (!snapshotResponse.ok) throw await requestFailure(snapshotResponse);
        const snapshotBuffer = await snapshotResponse.arrayBuffer();
        const snapshotBytes = new Uint8Array(snapshotBuffer);
        const actualDigest = await sha256Digest(snapshotBuffer);
        if (actualDigest !== extensionSnapshotDigest) {
          if (pairingAttempts > 1) {
            return this.fetchSchemasPass(
              generation,
              signal,
              pairingAttempts - 1,
              true,
            );
          }
          throw new Error(
            `schema/snapshot pairing failed: schema names '${extensionSnapshotDigest}', snapshot hashes to '${actualDigest}'`,
          );
        }
        let snapshotValue: unknown;
        try {
          const snapshotText = new TextDecoder("utf-8", { fatal: true }).decode(
            snapshotBytes,
          );
          snapshotValue = JSON.parse(snapshotText);
        } catch {
          throw new Error("GET /api/extensions/snapshot: malformed JSON");
        }
        const decoded = decodeEffectiveExtensionSnapshot(snapshotValue);
        if (decoded.snapshot === undefined)
          throw new Error(
            `GET /api/extensions/snapshot: ${decoded.diagnostics.map((item) => item.message).join("; ")}`,
          );
        extensionSnapshotPair = {
          digest: extensionSnapshotDigest,
          snapshot: decoded.snapshot,
        };
      } catch (error) {
        throw new PackSnapshotError(error);
      }
    }
    const registry = buildDinksterRegistry(
      this.id,
      payload,
      extensionSnapshotPair,
    );
    if (
      registry.diagnostics.some(
        (entry) => entry.code === "schema.dinkster.wireVersion",
      )
    ) {
      const selected =
        serverInfoFromDinksterWire(payload)?.schemaWire ??
        payload.schemaVersion;
      throw new SchemaVersionMismatchError(
        header?.schemaWire ?? selected,
        typeof header?.version === "string" ? header.version : undefined,
        header?.schemaWire !== undefined,
      );
    }
    signal.throwIfAborted();
    if (generation === this.schemaRequestGeneration) {
      this.registry = registry;
      this.schemaBody = body;
      this.decodedSchemas = registry;
      this.lastSchemasEtag = etag;
      if (extensionSnapshotPair)
        this.extensionSnapshots.set(
          extensionSnapshotPair.digest,
          extensionSnapshotPair.snapshot,
        );
      const persistentHeader = payload.dinkster as
        | Record<string, unknown>
        | undefined;
      this.keepSchemas?.(
        persistentHeader?.["uploadLimitsPartial"] === true
          ? {
              ...payload,
              dinkster: {
                ...persistentHeader,
                uploadLimits: persistentHeader["uploadLimitsDefault"],
                uploadLimitsPartial: false,
              },
            }
          : payload,
      );
    }
    return registry;
  }

  /**
   * The node table the always-on process recorded from this project's engine
   * at its last run, served whatever the engine's state; undefined when there
   * is none or the backend does not serve one.
   */
  async fetchProvisionalSchemas(): Promise<DinksterNodesPayload | undefined> {
    const query =
      this.project === undefined
        ? ""
        : `?${new URLSearchParams({ project: this.project })}`;
    try {
      const res = await this.fetchFn(
        `${this.baseUrl}/api/nodes/provisional${query}`,
      );
      if (!res.ok) return undefined;
      const raw: unknown = await res.json();
      return typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as DinksterNodesPayload)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Conditional `/api/nodes/provisional` read supporting `If-None-Match` (304) and explicit project scoping. */
  async fetchProvisionalSchemasConditional(options?: {
    readonly project?: string | undefined;
    readonly ifNoneMatch?: string | undefined;
    readonly swallowErrors?: boolean | undefined;
  }): Promise<
    | { readonly kind: "not-modified"; readonly etag?: string | undefined }
    | { readonly kind: "absent" }
    | {
        readonly kind: "fresh";
        readonly payload: DinksterNodesPayload;
        readonly etag?: string | undefined;
      }
  > {
    return fetchProvisionalNodesPayload(this.baseUrl, {
      project: options?.project ?? this.project,
      ifNoneMatch: options?.ifNoneMatch,
      swallowErrors: options?.swallowErrors,
      fetchFn: this.fetchFn,
    });
  }

  private readonly replacementRulesByHash = new Map<
    string,
    Promise<DecodedReplacementRules>
  >();

  /** Fetch `/api/nodes/replacements/{hash}` at most once per hash and keep the decoded rules in memory. */
  fetchReplacementRules(hash: string): Promise<DecodedReplacementRules> {
    const cached = this.replacementRulesByHash.get(hash);
    if (cached !== undefined) return cached;
    const request = (async (): Promise<DecodedReplacementRules> => {
      const res = await this.fetchFn(
        `${this.baseUrl}/api/nodes/replacements/${encodeURIComponent(hash)}`,
      );
      if (!res.ok) throw await requestFailure(res);
      return decodeReplacementRulesPayload(await res.json());
    })().catch((error: unknown) => {
      if (this.replacementRulesByHash.get(hash) === request)
        this.replacementRulesByHash.delete(hash);
      throw error;
    });
    this.replacementRulesByHash.set(hash, request);
    return request;
  }

  /** The registry the connection currently submits against (last committed
   * fetchSchemas result; a superseded fetch never overwrites a fresher one). */
  get currentRegistry(): SchemaRegistry | undefined {
    return this.registry;
  }

  /** Fetch the complete current execution-location catalog. */
  async fetchWorkers(): Promise<readonly WorkerInfo[]> {
    const res = await this.fetchFn(`${this.baseUrl}/api/workers`);
    if (!res.ok) throw await requestFailure(res);
    const workers = decodeWorkers(await res.json());
    if (workers === undefined)
      throw new Error("GET /api/workers: malformed response");
    return workers;
  }

  /** The machines this engine can run on, this engine first, with this account's trust in each. */
  async fetchMachines(): Promise<readonly MachineInfo[]> {
    const res = await this.fetchFn(`${this.baseUrl}/api/machines`, {
      cache: "no-store",
    });
    if (!res.ok) throw await requestFailure(res, "error");
    const raw: unknown = await res.json();
    const machines =
      record(raw) && Array.isArray(raw["machines"])
        ? raw["machines"].map(decodeMachine)
        : undefined;
    if (
      machines === undefined ||
      machines.some((machine) => machine === undefined)
    ) {
      throw new Error("GET /api/machines: malformed response");
    }
    return machines as MachineInfo[];
  }

  /**
   * Trust or stop trusting a machine for this account's secrets. `machineId`
   * is the identity the person was shown; the engine answers 409 when the
   * machine under that name has changed since.
   */
  async setMachineTrust(
    name: string,
    machineId: string,
    trusted: boolean,
  ): Promise<MachineInfo> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/machines/${encodeURIComponent(name)}/trust`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ machineId, trusted }),
      },
    );
    if (!res.ok) throw await requestFailure(res, "error");
    const machine = decodeMachine(await res.json());
    if (machine === undefined)
      throw new Error("PUT /api/machines trust: malformed response");
    return machine;
  }

  /**
   * Stop trusting a machine signed in to this person's own account: the engine
   * revokes that machine's sign-in at the account service. Answers the
   * machine as it is afterwards; 409 when the machine changed or is no longer
   * signed in to the account.
   */
  async stopMachineTrust(
    name: string,
    machineId: string,
  ): Promise<MachineInfo> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/machines/${encodeURIComponent(name)}/stop-trust`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ machineId }),
      },
    );
    if (!res.ok) throw await requestFailure(res, "error");
    const machine = decodeMachine(await res.json());
    if (machine === undefined)
      throw new Error("POST /api/machines stop-trust: malformed response");
    return machine;
  }

  /** A connected transition starts a new server lifetime; old extension authority is invalid immediately. */
  invalidateExtensionSnapshotPair(): void {
    // A fetch issued under the previous server lifetime may still resolve.
    // Supersede it even when no pair is currently held so it cannot publish
    // stale authority after this boundary.
    this.schemaRequestGeneration += 1;
    this.extensionSnapshots.clear();
    if (this.registry?.extensionSnapshotPair === undefined) return;
    const registry = { ...this.registry };
    delete registry.extensionSnapshotPair;
    this.registry = registry;
  }

  /**
   * GET /api/diagnostics: the server's startup validation of replacement
   * rules against the COMPLETE installed schema mapping (cross-pack refs
   * are only checkable there; a pack's own doctor sees one pack at a time).
   * Strictly advisory - a problem never makes a schema unloadable - so
   * every failure mode (older backend without the endpoint, transport
   * error, malformed entry) degrades to an empty diagnostics snapshot,
   * never an exception. The response grows additively; unknown fields pass
   * through unread and non-conforming entries are skipped.
   */
  async fetchDiagnostics(): Promise<DinksterDiagnostics> {
    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/diagnostics`);
      if (!res.ok) return emptyDiagnostics();
      const raw = (await res.json()) as {
        replacementProblems?: unknown;
        compatSkips?: unknown;
        packInferenceUnavailable?: unknown;
      };
      const packInferenceUnavailable: PackInferenceUnavailable[] = [];
      if (Array.isArray(raw.packInferenceUnavailable)) {
        for (const value of raw.packInferenceUnavailable) {
          if (
            typeof value !== "object" ||
            value === null ||
            Array.isArray(value)
          ) {
            continue;
          }
          const pack = (value as Record<string, unknown>)["packId"];
          const payload = readUnavailableInference(value);
          if (
            payload !== undefined &&
            typeof pack === "string" &&
            pack !== ""
          ) {
            packInferenceUnavailable.push({ pack, ...payload });
          }
        }
      }
      return {
        replacementProblems: Array.isArray(raw.replacementProblems)
          ? raw.replacementProblems.filter(isReplacementProblem)
          : [],
        compatSkips: Array.isArray(raw.compatSkips)
          ? raw.compatSkips.filter(isCompatSkip)
          : [],
        packInferenceUnavailable,
      };
    } catch {
      return emptyDiagnostics();
    }
  }

  /**
   * Read current process-lifetime pack failures. Absence, transport failure,
   * and malformed snapshots are not authoritative and must not clear a
   * previously observed failure.
   */
  async fetchCompositionFailures(): Promise<
    readonly DinksterPackFailure[] | undefined
  > {
    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/composition`);
      if (!res.ok) return undefined;
      const raw: unknown = await res.json();
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        return undefined;
      const packs = (raw as Record<string, unknown>)["packs"];
      if (typeof packs !== "object" || packs === null || Array.isArray(packs))
        return undefined;
      const failures: DinksterPackFailure[] = [];
      for (const [pack, value] of Object.entries(packs)) {
        if (
          pack === "" ||
          typeof value !== "object" ||
          value === null ||
          Array.isArray(value)
        )
          return undefined;
        const row = value as Record<string, unknown>;
        if (row["state"] === "failed") {
          if (typeof row["error"] !== "string" || row["error"] === "")
            return undefined;
          failures.push({ pack, error: row["error"] });
          continue;
        }
        if (
          row["state"] !== "pending" &&
          row["state"] !== "announced" &&
          row["state"] !== "removed"
        ) {
          return undefined;
        }
      }
      return failures;
    } catch {
      return undefined;
    }
  }

  /** Read the server-discovered runtime settings surface. */
  async fetchRuntimeSettings(): Promise<RuntimeSettings> {
    const res = await this.fetchFn(`${this.baseUrl}/api/settings`);
    if (!res.ok) throw new RuntimeSettingsError(res.status, undefined);
    return (await res.json()) as RuntimeSettings;
  }

  async fetchSecretNames(): Promise<{
    names: readonly string[];
    canManageDeployment: boolean;
  }> {
    try {
      const response = await this.fetchFn(`${this.baseUrl}/api/secrets`, {
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok) throw new Error();
      const raw: unknown = await response.json();
      if (
        !record(raw) ||
        !requiredAndOptionalKeys(raw, ["names", "canManageDeployment"], []) ||
        typeof raw["canManageDeployment"] !== "boolean" ||
        !Array.isArray(raw["names"]) ||
        !raw["names"].every(
          (name: unknown) =>
            typeof name === "string" &&
            name.length <= 128 &&
            /^[A-Za-z_]/.test(name) &&
            !/[^A-Za-z0-9_.-]/.test(name),
        )
      )
        throw new Error();
      return {
        names: raw["names"] as string[],
        canManageDeployment: raw["canManageDeployment"],
      };
    } catch {
      throw new Error("Cannot access secret. Try again");
    }
  }

  /** Presence is never cached: it belongs to the current host and signed-in account. */
  async fetchSecretPresence(
    name: string,
    signal?: AbortSignal,
  ): Promise<SecretPresence> {
    return this.requestSecret(name, "", {
      method: "GET",
      ...(signal === undefined ? {} : { signal }),
    });
  }

  async saveSecret(
    name: string,
    value: string,
    scope: SecretScope = "account",
  ): Promise<SecretPresence> {
    const presence = await this.requestSecret(name, "", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value, scope }),
    });
    this.secretChanges.update((revision) => revision + 1);
    return presence;
  }

  async removeSecret(
    name: string,
    scope: SecretScope = "account",
  ): Promise<SecretPresence> {
    const presence = await this.requestSecret(
      name,
      `?scope=${encodeURIComponent(scope)}`,
      { method: "DELETE" },
    );
    this.secretChanges.update((revision) => revision + 1);
    return presence;
  }

  private async requestSecret(
    name: string,
    query: string,
    init: RequestInit,
  ): Promise<SecretPresence> {
    if (
      name.length > 128 ||
      !/^[A-Za-z_]/.test(name) ||
      /[^A-Za-z0-9_.-]/.test(name)
    ) {
      throw new Error("Choose a secret name");
    }
    try {
      init.signal?.throwIfAborted();
      const response = await this.fetchFn(
        `${this.baseUrl}/api/secrets/${encodeURIComponent(name)}${query}`,
        {
          ...init,
          cache: "no-store",
          redirect: "error",
        },
      );
      if (!response.ok) throw new Error();
      const raw: unknown = await response.json();
      init.signal?.throwIfAborted();
      if (
        !record(raw) ||
        !requiredAndOptionalKeys(
          raw,
          ["name", "set", "source", "fallback"],
          ["canManageDeployment"],
        ) ||
        (raw["canManageDeployment"] !== undefined &&
          typeof raw["canManageDeployment"] !== "boolean") ||
        raw["name"] !== name ||
        typeof raw["set"] !== "boolean" ||
        typeof raw["fallback"] !== "boolean" ||
        (raw["source"] !== null &&
          raw["source"] !== "account" &&
          raw["source"] !== "deployment") ||
        raw["set"] !== (raw["source"] !== null) ||
        (raw["fallback"] && raw["source"] !== "account")
      ) {
        throw new Error();
      }
      return {
        name,
        set: raw["set"],
        source: raw["source"],
        fallback: raw["fallback"],
        canManageDeployment: raw["canManageDeployment"] === true,
      };
    } catch {
      // Neither backend error bodies nor transport exceptions may reflect a submitted value.
      throw new Error("Cannot access secret. Try again");
    }
  }

  async fetchPackSettings(packId: string): Promise<PackSettings> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/packs/${encodeURIComponent(packId)}/settings`,
    );
    if (!res.ok) throw await requestFailure(res);
    const decoded = decodePackSettings(await res.json());
    if (decoded === undefined)
      throw new Error("pack settings response is malformed");
    return decoded;
  }

  async updatePackSettings(
    packId: string,
    values: Readonly<Record<string, string | number | boolean>>,
  ): Promise<PackSettings> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/packs/${encodeURIComponent(packId)}/settings`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      },
    );
    if (!res.ok) throw await requestFailure(res, "error");
    const decoded = decodePackSettings(await res.json());
    if (decoded === undefined)
      throw new Error("pack settings response is malformed");
    return decoded;
  }

  /** Read memory telemetry. Item-level consumer details are opt-in. */
  async fetchMemoryStatus(details = false): Promise<MemoryStatus> {
    const principal = this.principalRequests.signal;
    const pending = this.memoryReads.get(details);
    if (pending?.principal === principal) return pending.promise;
    const promise = requestWithDeadline(
      async (signal) => {
        const res = await this.fetchFn(
          `${this.baseUrl}/memory/status${details ? "?details=1" : ""}`,
          { signal },
        );
        if (!res.ok) throw await requestFailure(res);
        const status = decodeMemoryStatus(await res.json());
        if (status === undefined)
          throw new Error("GET /memory/status: malformed response");
        return status;
      },
      undefined,
      principal,
    );
    this.memoryReads.set(details, { principal, promise });
    try {
      return await promise;
    } finally {
      if (this.memoryReads.get(details)?.promise === promise)
        this.memoryReads.delete(details);
    }
  }

  async resetMemoryPeak(device: string): Promise<void> {
    const res = await this.fetchFn(`${this.baseUrl}/memory/reset-peak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device }),
    });
    if (!res.ok) throw await requestFailure(res);
  }

  async unloadMemory(
    device: string,
    consumer?: string,
    item?: string,
  ): Promise<{ readonly requestedBytes: number; readonly freedBytes: number }> {
    const res = await this.fetchFn(`${this.baseUrl}/cache/trim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device,
        ...(consumer === undefined ? {} : { consumers: [consumer] }),
        ...(item === undefined ? {} : { items: [item] }),
      }),
    });
    if (!res.ok) throw await requestFailure(res);
    const result: unknown = await res.json();
    if (
      !record(result) ||
      typeof result["requestedBytes"] !== "number" ||
      typeof result["freedBytes"] !== "number"
    )
      throw new Error("POST /cache/trim: malformed response");
    return {
      requestedBytes: result["requestedBytes"],
      freedBytes: result["freedBytes"],
    };
  }

  /** Update one discovered category; the server owns validation and gating. */
  async updateRuntimeSetting(
    category: string,
    value: unknown,
  ): Promise<RuntimeSettingSection> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/settings/${encodeURIComponent(category)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      },
    );
    if (!res.ok) {
      const raw: unknown = await res.json().catch(() => undefined);
      throw new RuntimeSettingsError(
        res.status,
        decodeRuntimeSettingsError(res.status, raw),
      );
    }
    return (await res.json()) as RuntimeSettingSection;
  }

  /** Remove a category or field override; defaults and permissions belong to the engine. */
  async clearRuntimeSetting(
    category: string,
    field?: string,
  ): Promise<RuntimeSettingSection> {
    const query =
      field === undefined ? "" : `?field=${encodeURIComponent(field)}`;
    const res = await this.fetchFn(
      `${this.baseUrl}/api/settings/${encodeURIComponent(category)}${query}`,
      {
        method: "DELETE",
      },
    );
    if (!res.ok) {
      const raw: unknown = await res.json().catch(() => undefined);
      throw new RuntimeSettingsError(
        res.status,
        decodeRuntimeSettingsError(res.status, raw),
      );
    }
    return (await res.json()) as RuntimeSettingSection;
  }

  async fetchPrincipals(): Promise<readonly PrincipalSummary[]> {
    const res = await this.fetchFn(`${this.baseUrl}/api/principals`);
    if (!res.ok) throw new PrincipalsError(res.status);
    const value: unknown = await res.json();
    return Array.isArray(value)
      ? value
          .map(decodePrincipalSummary)
          .filter(
            (principal): principal is PrincipalSummary =>
              principal !== undefined,
          )
      : [];
  }

  mintDelegation(options: MintDelegation): ReturnType<typeof mintDelegation> {
    return mintDelegation(this.baseUrl, options, this.fetchFn);
  }

  async fetchDelegations(): Promise<readonly Delegation[]> {
    const response = await this.fetchFn(`${this.baseUrl}/api/auth/delegations`);
    if (!response.ok) throw new PrincipalsError(response.status);
    return response.json();
  }

  async revokeDelegation(id: string): Promise<void> {
    const response = await this.fetchFn(
      `${this.baseUrl}/api/auth/delegations/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    if (!response.ok) throw new PrincipalsError(response.status);
  }

  async updatePrincipalPermissions(
    principalId: string,
    changes: Readonly<Record<string, boolean>>,
  ): Promise<Readonly<Record<string, boolean>>> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/principals/${encodeURIComponent(principalId)}/permissions`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes),
      },
    );
    if (!res.ok) {
      const value: unknown = await res.json().catch(() => undefined);
      const serverError =
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        typeof (value as Record<string, unknown>)["error"] === "string"
          ? (value as Record<string, string>)["error"]
          : undefined;
      throw new PrincipalsError(res.status, serverError);
    }
    return decodePermissionCategories(await res.json());
  }

  // -- Job submission -----------------------------------------------------------

  async submit(
    artifact: CompileArtifact,
    options?: {
      /**
       * blake3:<64 hex> asset digest of the producing workflow document
       * (uploaded via uploadAsset). Advisory reproduction record: echoed on
       * the job wire and history, never part of execution identity.
       */
      readonly sourceDocument?: string;
      /** The workflow's name as the person sees it, kept with the run's record. */
      readonly workflowName?: string;
      /**
       * Retained original import metadata, not a representation of native
       * edits. An absent original prompt stays absent, distinct from {}.
       */
      readonly exportSnapshot?: {
        readonly prompt?: JsonObject;
        readonly extraPnginfo?: JsonObject;
      };
      /**
       * Live sampling preview policy for this run. Sent verbatim as the
       * submit body's `previews` field; servers without preview support
       * ignore it. Omitted, the server applies its own default. `nodes`
       * carries per-node overrides keyed by runtime node id.
       */
      readonly previews?: {
        readonly mode: PreviewMode;
        readonly nodes?: Readonly<Record<string, PreviewMode>>;
      };
      /** Transient top-level node placement by configured worker name. */
      readonly placement?: Readonly<Record<string, string>>;
    },
  ): Promise<DinksterSubmitResult> {
    if (artifact.connection !== this.id) {
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "compile",
            "submit.wrongConnection",
            `artifact compiled for connection '${artifact.connection}', submitted to '${this.id}'`,
          ),
        ],
      };
    }
    const registry = this.registry;
    if (registry === undefined || registry.hash !== artifact.schemaHash) {
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "compile",
            "submit.staleSchemas",
            registry === undefined
              ? "schemas have not been fetched on this connection"
              : `Compiled workflow: engine ${this.id} schemas have changed`,
          ),
        ],
      };
    }
    const placement =
      options?.placement === undefined ? undefined : { ...options.placement };
    const placementNodeIds =
      placement === undefined ? [] : Object.keys(placement);
    if (
      placementNodeIds.length > 0 &&
      !registry.graphFeatures?.includes(DINKSTER_GRAPH_FEATURE_PLACEMENT)
    ) {
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "compile",
            "submit.placementUnsupported",
            "this engine does not advertise manual worker placement support",
          ),
        ],
      };
    }
    if (
      artifact.dinksterGraph !== undefined &&
      !registry.graphFeatures?.includes(DINKSTER_GRAPH_FEATURE_REGIONS)
    ) {
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "compile",
            "compile.region.backendUnsupported",
            "this engine no longer advertises first-class region execution support",
          ),
        ],
      };
    }
    const converted =
      artifact.dinksterGraph === undefined
        ? promptToDinksterGraph(artifact.prompt, registry.resolve)
        : { ok: true as const, graph: artifact.dinksterGraph };
    if (!converted.ok) return { ok: false, diagnostics: converted.diagnostics };
    // Pre-flight structural validation of the lowered wire (same checks the
    // server runs at admission: id grammar, region shape, cycles). Compiled
    // prompts satisfy these by construction, so a hit here is a lowering bug
    // caught before it becomes a confusing server-side job failure.
    const graph = expandDynamicPromptsInGraph(
      converted.graph,
      registry.resolve,
      Math.random,
      dynamicPromptInputsForArtifact(artifact),
    );
    const structural = validateDinksterGraph(graph);
    if (structural.some((d) => d.severity === "error")) {
      return { ok: false, diagnostics: structural };
    }
    const missingPlacementNodes = placementNodeIds.filter(
      (nodeId) => !Object.hasOwn(graph.nodes, nodeId),
    );
    if (missingPlacementNodes.length > 0) {
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "compile",
            "submit.placementInvalid",
            `Worker placement: nodes ${missingPlacementNodes.join(", ")} are not active at the root`,
          ),
        ],
      };
    }
    const targets = targetsForArtifact(artifact, registry.resolve);
    if (targets.length === 0) {
      return {
        ok: false,
        diagnostics: [
          diag(
            "error",
            "compile",
            "submit.noTargets",
            "nothing to execute: the graph has no output nodes and no partial targets",
          ),
        ],
      };
    }
    const jobId = this.jobIdFactory();
    const body = {
      clientId: this.clientId,
      ...(this.project !== undefined ? { project: this.project } : {}),
      jobId,
      targets,
      graph: graph as unknown as Json,
      imageStorageFloat16: artifact.snapshot.imageStorageFloat16 === true,
      ...(options?.sourceDocument !== undefined
        ? { sourceDocument: options.sourceDocument }
        : {}),
      ...(options?.workflowName !== undefined
        ? { workflowName: options.workflowName }
        : {}),
      ...(options?.exportSnapshot !== undefined
        ? { exportSnapshot: options.exportSnapshot }
        : {}),
      ...(options?.previews !== undefined
        ? { previews: options.previews }
        : {}),
      ...(placementNodeIds.length > 0 ? { placement } : {}),
    };
    const principal = this.principalRequests.signal;
    const post = async (
      acquireAssets?: readonly string[],
      jobId = body.jobId,
    ): Promise<DinksterSubmitResult> => {
      principal.throwIfAborted();
      const res = await this.fetchFn(`${this.baseUrl}/api/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...body,
          jobId,
          ...(acquireAssets !== undefined ? { acquireAssets } : {}),
        }),
      });
      if (!res.ok) {
        const rejection = await rejectionDetails(res, artifact);
        if (res.status === 401 || res.status === 403) {
          for (const problem of rejection.diagnostics)
            this.emitProblem(problem);
        }
        if (rejection.assetsMissing !== undefined) {
          return {
            ok: false,
            diagnostics: rejection.diagnostics,
            assetsMissing: rejection.assetsMissing,
            retryWithAssets: (digests) => post(digests, jobId),
          };
        }
        return { ok: false, diagnostics: rejection.diagnostics };
      }
      // jobRef (Dinkster 258382e): server-assigned global job identity on the
      // 202 body. Same value as runId (promoted run_id); a rerun of the same
      // (clientId, jobId) key mints a NEW jobRef. Optional: absent on
      // pre-jobRef servers, and a malformed body never fails an accepted job.
      const accepted = (await res.json().catch(() => undefined)) as
        | Record<string, unknown>
        | undefined;
      const jobRef =
        typeof accepted?.["jobRef"] === "string"
          ? accepted["jobRef"]
          : undefined;
      const submittedBy = decodeExecutionSubmitter(accepted?.["submittedBy"]);
      return {
        ok: true,
        execution: this.executionFor(jobId),
        ...(jobRef !== undefined ? { jobRef } : {}),
        ...(submittedBy !== undefined ? { submittedBy } : {}),
      };
    };
    return post();
    // Native validation runs when the job is admitted and fails the JOB (a
    // job_state 'failed' event with diagnostics) - acceptance here is only
    // "queued", exactly what an ExecutionRef means.
  }

  private executionFor(jobId: string): ExecutionRef {
    // Same convention as DinksterNormalizer: ExecutionRef.prompt = jobId.
    return { connection: this.id, prompt: asPromptId(jobId) };
  }

  /** Cancel one job (the native protocol has no global interrupt). */
  async cancel(execution: ExecutionRef): Promise<DinksterJobRecord["state"]> {
    if (execution.connection !== this.id)
      throw new Error(
        `cannot cancel execution from connection '${execution.connection}' on '${this.id}'`,
      );
    return requestWithDeadline(async (signal) => {
      const res = await this.fetchFn(this.jobUrl(execution.prompt), {
        method: "DELETE",
        signal,
      });
      if (!res.ok) throw await this.failExecutionRequest(res, "cancel");
      const job = this.decodeJobRecord(await res.json(), execution.prompt);
      this.replayJob(execution.prompt, job);
      return job.state;
    });
  }

  // -- Job hydration --------------------------------------------------------------

  private jobUrl(jobId: string): string {
    return `${this.baseUrl}/api/jobs/${encodeURIComponent(this.clientId)}/${encodeURIComponent(jobId)}`;
  }

  /**
   * Fetch one job record, or undefined when the server has none (bounded
   * history eviction or a restart).
   */
  async fetchJob(
    jobId: string,
    operation = "inspect",
  ): Promise<DinksterJobRecord | undefined> {
    const res = await this.fetchFn(this.jobUrl(jobId), {
      expectedStatuses: [404, 410],
    });
    if (res.status === 404 || res.status === 410) return undefined;
    if (!res.ok) throw await this.failExecutionRequest(res, operation);
    return this.decodeJobRecord(await res.json(), jobId);
  }

  /** Inspect a stored run without changing this connection's submission identity. */
  async fetchHistoryJob(
    run: HistoryRunRecord,
  ): Promise<DinksterJobRecord | undefined> {
    const jobRef = run.jobRef ?? run.runId;
    const res = await this.fetchFn(
      `${this.baseUrl}/api/jobs/by-ref/${encodeURIComponent(jobRef)}`,
      { expectedStatuses: [404, 410] },
    );
    if (res.status === 404 || res.status === 410) return undefined;
    if (!res.ok) throw await this.failExecutionRequest(res, "inspect");
    const job = this.decodeJobRecord(await res.json(), run.jobId, run.clientId);
    if (
      job.clientId !== run.clientId ||
      job.jobId !== run.jobId ||
      job.jobRef !== jobRef ||
      job.sourceDocument !== run.sourceDocument ||
      (run.state !== "interrupted" && job.state !== run.state)
    ) {
      throw new Error("GET stored job: response run identity mismatch");
    }
    return job;
  }

  private decodeJobRecord(
    payload: unknown,
    jobId: string,
    clientId = this.clientId,
  ): DinksterJobRecord {
    const state = (payload as { state?: unknown } | null)?.state;
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload) ||
      typeof state !== "string" ||
      !["queued", "running", "completed", "failed", "cancelled"].includes(state)
    ) {
      throw new Error("GET job: malformed response");
    }
    const record = payload as DinksterJobWire & {
      readonly clientId?: unknown;
      readonly jobId?: unknown;
      readonly artifacts?: unknown;
    };
    // Identity check: a record carrying a DIFFERENT identity than the one
    // requested must never reconcile this job (e.g. a proxy or cache slip).
    // Absent identity fields are fine - the URL is the request's identity.
    if (record.jobId !== undefined && record.jobId !== jobId) {
      throw new Error(
        `GET job: response identity mismatch (expected ${jobId})`,
      );
    }
    if (record.clientId !== undefined && record.clientId !== clientId) {
      throw new Error("GET job: response clientId mismatch");
    }
    const artifacts = decodeJobArtifacts(record.artifacts);
    const submittedBy = decodeExecutionSubmitter(
      (record as Record<string, unknown>)["submittedBy"],
    );
    const sourceDocument =
      typeof record.sourceDocument === "string"
        ? record.sourceDocument
        : undefined;
    const {
      artifacts: _wireArtifacts,
      submittedBy: _wireSubmittedBy,
      sourceDocument: _wireSourceDocument,
      ...withoutOptionalFields
    } = record as DinksterJobRecord & { readonly submittedBy?: unknown };
    return {
      ...withoutOptionalFields,
      ...(artifacts !== undefined ? { artifacts } : {}),
      ...(submittedBy !== undefined ? { submittedBy } : {}),
      ...(sourceDocument !== undefined ? { sourceDocument } : {}),
    };
  }

  /**
   * Replay a fetched job record into the normalized event stream - the
   * reconnect/hydration path (a frozen view must survive a page reload).
   * Node states go through nodeStatesFromDinksterJob; the terminal transition
   * re-enters through the normalizer as the job_state wire message it IS,
   * so error mapping/dedupe stay in one place.
   */
  replayJob(jobId: string, job: DinksterJobRecord): void {
    const timestamp = Date.now();
    const nodes = nodeStatesFromDinksterJob(job);
    if (Object.keys(nodes).length > 0) {
      // snapshot: the fetched record may be OLDER than live events that
      // raced past the fetch - the store merges it conservatively.
      this.emit([
        {
          kind: "nodeStates",
          execution: this.executionFor(jobId),
          timestamp,
          nodes,
          snapshot: true,
        },
      ]);
    }
    if (
      job.state === "completed" ||
      job.state === "failed" ||
      job.state === "cancelled"
    ) {
      this.emitRaw(
        {
          type: "job_state",
          jobId,
          state: job.state,
          ...(job.error !== undefined && job.error !== null
            ? { error: job.error }
            : {}),
        },
        false,
      );
    }
  }

  // -- Run journal backfill ---------------------------------------------------

  /**
   * One page of the run's persisted event journal, or undefined when the
   * server has none (no journal configured, unknown run, or wrong scope -
   * indistinguishable by design). Malformed pages throw; individual records
   * missing a numeric seq are dropped (forward compatibility).
   */
  async fetchRunJournal(
    runId: string,
    scope: string,
    after = 0,
    limit = RUN_JOURNAL_PAGE_LIMIT,
  ): Promise<RunJournalPage | undefined> {
    const url = `${this.baseUrl}/api/runs/${encodeURIComponent(runId)}/journal?scope=${encodeURIComponent(scope)}&after=${after}&limit=${limit}`;
    const res = await this.fetchFn(url);
    if (res.status === 404) return undefined;
    if (!res.ok) throw await requestFailure(res);
    const payload: unknown = await res.json();
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    ) {
      throw new Error("GET run journal: malformed response");
    }
    const page = payload as {
      records?: unknown;
      latestSeq?: unknown;
      coalescedBelow?: unknown;
    };
    if (!Array.isArray(page.records) || typeof page.latestSeq !== "number") {
      throw new Error("GET run journal: malformed response");
    }
    const records: RunJournalRecord[] = [];
    for (const entry of page.records) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry))
        continue;
      const record = entry as {
        seq?: unknown;
        name?: unknown;
        payload?: unknown;
      };
      if (typeof record.seq !== "number") continue;
      const wire = record.payload;
      records.push({
        seq: record.seq,
        name: typeof record.name === "string" ? record.name : "",
        ...(typeof wire === "object" && wire !== null && !Array.isArray(wire)
          ? { payload: wire as Readonly<Record<string, unknown>> }
          : {}),
      });
    }
    return {
      records,
      latestSeq: page.latestSeq,
      coalescedBelow:
        typeof page.coalescedBelow === "number" ? page.coalescedBelow : 0,
    };
  }

  /**
   * Replay the run journal's log records into the normalized event stream -
   * the reconnect/reload path for the execution log. Only `log` records are
   * replayed: node states and terminal transitions already reconcile through
   * replayJob, and the store dedupes log rows by per-job seq, so replaying
   * over live-received rows is safe. Concurrent calls for one run coalesce,
   * and a per-run cursor makes repeat calls fetch only newer records.
   */
  backfillRunLog(runId: string, scope: string): Promise<void> {
    const inFlight = this.runLogBackfills.get(runId);
    if (inFlight !== undefined) return inFlight;
    const pass = this.backfillRunLogPass(runId, scope).finally(() => {
      if (this.runLogBackfills.get(runId) === pass)
        this.runLogBackfills.delete(runId);
    });
    this.runLogBackfills.set(runId, pass);
    return pass;
  }

  private async backfillRunLogPass(
    runId: string,
    scope: string,
  ): Promise<void> {
    const principal = this.principalGeneration.get();
    let after = this.runLogCursors.get(runId) ?? 0;
    for (let pages = 0; pages < RUN_JOURNAL_MAX_PAGES; pages++) {
      const page = await this.fetchRunJournal(runId, scope, after);
      if (principal !== this.principalGeneration.get() || page === undefined)
        return;
      for (const record of page.records) {
        if (record.name !== "log") continue;
        const wire = record.payload;
        if (wire === undefined || typeof wire["type"] !== "string") continue;
        this.emitRaw(wire as DinksterRawJson, false);
      }
      const tail = page.records[page.records.length - 1];
      if (tail !== undefined && tail.seq > after) {
        after = tail.seq;
        this.runLogCursors.set(runId, after);
      }
      if (tail === undefined || after >= page.latestSeq) return;
    }
  }

  /**
   * First live sight of a job whose wire seq is past 1 means earlier events
   * were never delivered here (page reload mid-run, a WS that connected
   * late). The run journal, when the server keeps one, holds those events -
   * fetch the job record for the run identity and replay the journal's log
   * records. Fire-and-forget: the journal is an optional server capability
   * and a miss never disturbs the live stream.
   */
  private noteLiveJobEvent(raw: DinksterRawJson): void {
    const jobId = raw["jobId"];
    if (
      typeof jobId !== "string" ||
      jobId === "" ||
      this.seenLiveJobs.has(jobId)
    )
      return;
    this.seenLiveJobs.add(jobId);
    const seq = raw["seq"];
    if (typeof seq !== "number" || seq <= 1) return;
    void this.backfillJobRunLog(jobId);
  }

  private async backfillJobRunLog(jobId: string): Promise<void> {
    try {
      const job = await this.fetchJob(jobId);
      if (job === undefined) return;
      const identity = runJournalIdentity(job);
      if (identity === undefined) return;
      await this.backfillRunLog(identity.runId, identity.scope);
    } catch {
      // Journal-less or older servers: the live stream stays authoritative.
    }
  }

  /**
   * Job outputs recorded on the server for one job: value DESCRIPTORS
   * (typeId/fingerprint/meta/length), never raw payloads. Keyed
   * outputs[nodeId][outputId]. Returns {} when missing or malformed.
   */
  async fetchJobOutputs(
    jobId: string,
  ): Promise<Readonly<Record<string, Readonly<Record<string, unknown>>>>> {
    const job = await this.fetchJob(jobId, "outputs");
    const outputs = job?.outputs;
    return typeof outputs === "object" &&
      outputs !== null &&
      !Array.isArray(outputs)
      ? (outputs as Record<string, Readonly<Record<string, unknown>>>)
      : {};
  }

  // -- Workflow library (POST /api/assets + /api/library) --------------------

  async fetchLibraryStorage(signal?: AbortSignal): Promise<LibraryStorage> {
    const read = async (fetchFn: FetchLike): Promise<LibraryStorage> => {
      const res = await fetchFn(`${this.baseUrl}/api/library/storage`, {
        method: "GET",
        cache: "no-store",
        ...(signal !== undefined ? { signal } : {}),
      });
      if (!res.ok) throw await requestFailure(res);
      return libraryStorage(await res.json());
    };
    return read(this.fetchFn);
  }

  async updateLibraryStorageLimit(limitBytes: number | null): Promise<void> {
    if (
      limitBytes !== null &&
      (!Number.isSafeInteger(limitBytes) || limitBytes <= 0)
    ) {
      throw new Error("Storage limit must be a positive safe integer or null");
    }
    const res = await this.fetchFn(
      `${this.baseUrl}/api/library/storage/policy`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limitBytes }),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const value: unknown = await res.json();
    if (
      !record(value) ||
      value["limitBytes"] !== limitBytes ||
      value["collectionEnabled"] !== false
    ) {
      throw new Error(
        "Storage policy acknowledgment differs from the requested limit",
      );
    }
  }

  private lookupClient: LookupClient | undefined;

  /** This backend's one lookup client: its answers are shared by fields, notes and button presses. */
  get lookups(): LookupClient {
    this.lookupClient ??= createLookupClient({
      baseUrl: this.baseUrl,
      fetchFn: this.fetchFn,
    });
    return this.lookupClient;
  }

  /** Run a node's declared pack function for a button press, with this backend's authority. */
  callPackFunction(
    request: CallRequest,
    progress: (fraction: number, text: string) => void,
    signal: AbortSignal,
  ): Promise<CallAnswer> {
    return callPackFunction(
      { baseUrl: this.baseUrl, fetchFn: this.fetchFn },
      request,
      progress,
      signal,
    );
  }

  clearLibraryStorage(): Promise<LibraryStorageCleanup> {
    return this.clearLibraryStorageUsing(this.fetchFn);
  }

  private async clearLibraryStorageUsing(
    fetchFn: FetchLike,
  ): Promise<LibraryStorageCleanup> {
    const res = await fetchFn(`${this.baseUrl}/api/library/storage/clear`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!res.ok && res.status !== 409) throw await requestFailure(res);
    const value: unknown = await res.json();
    if (
      !record(value) ||
      typeof value["collectionEnabled"] !== "boolean" ||
      !Array.isArray(value["blocked"]) ||
      !value["blocked"].every(
        (reason: unknown) => typeof reason === "string",
      ) ||
      !["reclaimedBytes", "reclaimedFiles"].every(
        (key) =>
          typeof value[key] === "number" &&
          Number.isSafeInteger(value[key]) &&
          value[key] >= 0,
      ) ||
      value["collectionEnabled"] !== (res.status === 200) ||
      value["collectionEnabled"] !== (value["blocked"].length === 0)
    ) {
      throw new Error("Library cleanup response is malformed");
    }
    return value as unknown as LibraryStorageCleanup;
  }

  async fetchResultAssetOffer(
    scope: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<ResultAssetOffer | undefined> {
    if (token.length !== 32 || !/^[0-9a-f]{32}$/.test(token))
      throw new Error("Invalid result offer token");
    const res = await this.fetchFn(
      `${this.baseUrl}/api/library/result-offers/${token}?scope=${encodeURIComponent(scope)}`,
      {
        method: "GET",
        cache: "no-store",
        ...(signal !== undefined ? { signal } : {}),
      },
    );
    if (res.status === 404) return undefined;
    if (!res.ok) throw await requestFailure(res);
    const offer = parseResultAssetOffer(await res.json());
    if (offer === undefined || offer.scope !== scope || offer.token !== token) {
      throw new Error(
        "Result asset offer is malformed or belongs to another source",
      );
    }
    return offer;
  }

  /** Sealed publication authority is independent of queue history and cache eviction. */
  async fetchTerminalResultAssets(
    jobRef: string,
    jobId: string,
    scope = "local",
  ): Promise<TerminalResultAssets | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/library/terminal-results/${encodeURIComponent(jobRef)}?scope=${encodeURIComponent(scope)}`,
      {
        method: "GET",
        cache: "no-store",
      },
    );
    if (res.status === 404) return undefined;
    if (!res.ok) throw await requestFailure(res);
    const value: unknown = await res.json();
    const invalid = (): never => {
      throw new Error(
        "Terminal result assets are malformed or belong to another source",
      );
    };
    if (
      !record(value) ||
      value["scope"] !== scope ||
      value["jobRef"] !== jobRef ||
      !Number.isSafeInteger(value["attemptId"]) ||
      (value["attemptId"] as number) < 1 ||
      !["completed", "failed", "cancelled"].includes(
        value["state"] as string,
      ) ||
      typeof value["complete"] !== "boolean" ||
      !record(value["identity"]) ||
      value["identity"]["clientId"] !== this.clientId ||
      value["identity"]["jobId"] !== jobId ||
      !record(value["resultOffers"]) ||
      (value["artifacts"] !== null && !Array.isArray(value["artifacts"]))
    )
      return invalid();
    const offers: ResultAssetOffer[] = [];
    const tokens = new Set<string>();
    const add = (raw: unknown): ResultAssetOffer => {
      const offer = parseResultAssetOffer(raw);
      if (
        offer === undefined ||
        offer.scope !== scope ||
        offer.jobRef !== jobRef ||
        offer.attemptId !== value["attemptId"] ||
        tokens.has(offer.token) ||
        (value["complete"] && !offer.complete)
      )
        return invalid();
      tokens.add(offer.token);
      offers.push(offer);
      return offer;
    };
    for (const [nodeId, outputs] of Object.entries(value["resultOffers"])) {
      if (!record(outputs)) return invalid();
      for (const [outputId, raw] of Object.entries(outputs)) {
        const offer = add(raw);
        if (offer.nodeId !== nodeId || offer.outputId !== outputId)
          return invalid();
      }
    }
    if (value["artifacts"] === null) {
      if (value["complete"]) return invalid();
    } else {
      for (const [index, raw] of value["artifacts"].entries()) {
        if (add(raw).artifact?.index !== index) return invalid();
      }
    }
    if (value["complete"] && value["state"] !== "completed") return invalid();
    return {
      scope,
      jobRef,
      attemptId: value["attemptId"] as number,
      state: value["state"] as TerminalResultAssets["state"],
      complete: value["complete"],
      offers,
    };
  }

  /**
   * Upload opaque bytes to the content-addressed vault. Idempotent (201 new,
   * 200 already-held). Returns the canonical "blake3:<64 hex>" digest.
   * Throws on any failure - including 404 when the server runs without
   * --library-root - so callers decide whether absence is an error.
   * An optional AbortSignal cancels the request: an upload UI that locks
   * dismissal while a POST is pending needs a recovery path when the
   * server never answers (the fetch is otherwise unbounded).
   */
  async uploadAsset(
    bytes: Blob | ArrayBuffer | Uint8Array | string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (this.localUploadSupported) await this.proveLocalUpload();
    const res = await this.fetchFn(`${this.baseUrl}/api/assets`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        ...this.localUploadHeaders(),
      },
      // Uint8Array is accepted by Fetch at runtime but older DOM typings omit
      // it from BodyInit; preserve the caller's exact view rather than copy.
      body: bytes as BodyInit,
      ...(signal !== undefined ? { signal } : {}),
    });
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as { digest?: unknown };
    if (typeof payload.digest !== "string")
      throw new Error("POST /api/assets: malformed response");
    return payload.digest;
  }

  /** Browse recorded content identities in this connection's project. */
  async listLocalAssets(options: {
    readonly scope: string;
    readonly q?: string;
    readonly kind?: string;
    readonly origin?: string;
    readonly since?: number;
    readonly until?: number;
    readonly limit?: number;
    readonly cursor?: string;
    readonly signal?: AbortSignal;
  }): Promise<LocalAssetCatalogPage> {
    const endpoint = "GET /api/assets/catalog";
    const project = this.project ?? "default";
    const query = new URLSearchParams({ scope: options.scope, project });
    for (const field of [
      "q",
      "kind",
      "origin",
      "since",
      "until",
      "limit",
      "cursor",
    ] as const) {
      if (options[field] !== undefined)
        query.set(field, String(options[field]));
    }
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/catalog?${query}`,
      {
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as {
      assets?: unknown;
      cursor?: unknown;
    } | null;
    if (
      !payload ||
      !Array.isArray(payload.assets) ||
      (payload.cursor !== undefined &&
        (typeof payload.cursor !== "string" || payload.cursor === ""))
    ) {
      throw new Error(`${endpoint}: malformed response`);
    }
    const assets = payload.assets.map((raw) =>
      decodeAssetCatalogEntry(raw, [project, ""], endpoint),
    );
    return {
      assets,
      ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
    };
  }

  /** What one project's runs produced, newest first: the projects page's latest outputs. */
  async listProjectOutputs(
    project: string,
    options: {
      readonly limit?: number;
      readonly cursor?: string;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<LocalAssetCatalogPage> {
    const endpoint = "GET /api/projects/{id}/outputs";
    const query = new URLSearchParams();
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    if (options.cursor !== undefined) query.set("cursor", options.cursor);
    const res = await this.fetchFn(
      `${this.baseUrl}/api/projects/${encodeURIComponent(project)}/outputs?${query}`,
      {
        cache: "no-store",
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as {
      assets?: unknown;
      cursor?: unknown;
    } | null;
    // The last page carries a null cursor.
    if (
      !payload ||
      !Array.isArray(payload.assets) ||
      (payload.cursor !== null &&
        (typeof payload.cursor !== "string" || payload.cursor === ""))
    ) {
      throw new Error(`${endpoint}: malformed response`);
    }
    const assets = payload.assets.map((raw) =>
      decodeAssetCatalogEntry(raw, [project], endpoint),
    );
    return {
      assets,
      ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
    };
  }

  /** Read local byte presence by exact identity, without acquisition or catalog recovery. */
  async checkAssetAvailability(
    digests: readonly string[],
    options: { readonly scope: string; readonly signal?: AbortSignal },
  ): Promise<readonly AssetAvailability[]> {
    const requested = [...new Set(digests)];
    if (requested.length === 0) return [];
    const endpoint = "GET /api/assets/availability";
    const query = new URLSearchParams({ scope: options.scope });
    for (const digest of requested) query.append("digest", digest);
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/availability?${query}`,
      {
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as { assets?: unknown } | null;
    if (!payload || !Array.isArray(payload.assets))
      throw new Error(`${endpoint}: malformed response`);
    const assets = new Map<string, AssetAvailability>();
    for (const value of payload.assets) {
      const row = value as Record<string, unknown> | null;
      if (
        !row ||
        typeof row["digest"] !== "string" ||
        !requested.includes(row["digest"]) ||
        assets.has(row["digest"]) ||
        (row["status"] !== "available" && row["status"] !== "missing")
      ) {
        throw new Error(`${endpoint}: malformed response`);
      }
      assets.set(row["digest"], {
        digest: row["digest"],
        status: row["status"],
      });
    }
    if (assets.size !== requested.length)
      throw new Error(`${endpoint}: incomplete response`);
    return requested.map((digest) => assets.get(digest)!);
  }

  private async uploadAssetBytes(
    url: string,
    file: File,
    headers: HeadersInit,
    options: {
      readonly signal?: AbortSignal;
      readonly onProgress?: (progress: AssetUploadProgress) => void;
    },
  ): Promise<Response> {
    options.signal?.throwIfAborted();
    const principal = this.principalRequests.signal;
    if (this.localUploadSupported) await this.proveLocalUpload();
    principal.throwIfAborted();
    options.signal?.throwIfAborted();
    const uploadHeaders = new Headers(headers);
    for (const [name, value] of Object.entries(this.localUploadHeaders()))
      uploadHeaders.set(name, value);
    headers = uploadHeaders;
    if (
      !options.onProgress ||
      !this.browserUploadProgress ||
      typeof XMLHttpRequest === "undefined"
    ) {
      return this.fetchFn(url, {
        method: "POST",
        headers,
        body: file,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      });
    }
    const signal = options.signal
      ? AbortSignal.any([principal, options.signal])
      : principal;
    return new Promise<Response>((resolve, reject) => {
      const request = new XMLHttpRequest();
      const abort = () => request.abort();
      const cleanup = () => {
        signal.removeEventListener("abort", abort);
        request.onload = request.onerror = request.onabort = null;
        request.upload.onprogress = null;
      };
      const fail = (error: unknown) => {
        cleanup();
        reject(error);
      };
      request.onload = () => {
        try {
          signal.throwIfAborted();
          const response = new Response(request.responseText || null, {
            status: request.status,
            headers: {
              "Content-Type":
                request.getResponseHeader("Content-Type") ?? "application/json",
            },
          });
          cleanup();
          resolve(response);
        } catch (error) {
          fail(error);
        }
      };
      request.onerror = () => fail(new Error("File upload failed"));
      request.onabort = () =>
        fail(
          signal.reason ??
            new DOMException("File upload cancelled", "AbortError"),
        );
      request.upload.onprogress = (event) => {
        if (signal.aborted) return;
        try {
          options.onProgress?.({
            sent: event.loaded,
            total: event.lengthComputable ? event.total : null,
          });
        } catch (error) {
          fail(error);
          request.abort();
        }
      };
      try {
        request.open("POST", url);
        new Headers(headers).forEach((value, name) =>
          request.setRequestHeader(name, value),
        );
        signal.addEventListener("abort", abort, { once: true });
        signal.throwIfAborted();
        request.send(file);
      } catch (error) {
        fail(error);
      }
    });
  }

  /** Import a named file into the current project's writable folder, not the workflow vault. */
  async uploadNamedAsset(
    file: File,
    options: AssetUploadDestination & {
      readonly scope: string;
      readonly name: string;
      readonly signal?: AbortSignal;
      /** Available on the default browser transport; absent events mean indeterminate progress. */
      readonly onProgress?: (progress: AssetUploadProgress) => void;
    },
  ): Promise<MediaAssetRef> {
    const query = new URLSearchParams({
      scope: options.scope,
      name: options.name,
      ...(this.project !== undefined ? { project: this.project } : {}),
      ...(options.mount !== undefined ? { mount: options.mount } : {}),
      ...(options.folder !== undefined ? { folder: options.folder } : {}),
    });
    const res = await this.uploadAssetBytes(
      `${this.baseUrl}/api/assets?${query}`,
      file,
      { "Content-Type": file.type || "application/octet-stream" },
      options,
    );
    if (!res.ok) throw await requestFailure(res);
    const payload: unknown = await res.json();
    const asset = uploadedAssetRef(payload, undefined, "POST /api/assets");
    if ((payload as Record<string, unknown>)["digest"] !== asset.digest)
      throw new Error("POST /api/assets: malformed response");
    this.invalidateMountSettings();
    return asset;
  }

  /** Validate and adopt canonical ImageDocument bytes plus their scoped dependencies. */
  async adoptImageDocument(
    bytes: Blob | ArrayBuffer | Uint8Array | string,
    options: {
      readonly scope: string;
      readonly expectedDigest?: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<AdoptedImageDocument> {
    const headers = new Headers({ "Content-Type": IMAGE_DOCUMENT_MEDIA_TYPE });
    if (options.expectedDigest !== undefined)
      headers.set("X-Dinkster-Digest", options.expectedDigest);
    const query = new URLSearchParams({ scope: options.scope });
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/image-document?${query}`,
      {
        method: "POST",
        headers,
        body: bytes as BodyInit,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const adopted = adoptedImageDocument(await res.json());
    if (
      adopted === undefined ||
      (options.expectedDigest !== undefined &&
        adopted.digest !== options.expectedDigest)
    ) {
      throw new Error("POST /api/assets/image-document: malformed response");
    }
    return adopted;
  }

  /** Read an adopted asset's immutable dependency manifest. */
  async fetchImageDocumentDependencies(
    digest: string,
    signal?: AbortSignal,
  ): Promise<readonly ImageDocumentDependency[] | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/${encodeURIComponent(digest)}/dependencies`,
      signal !== undefined ? { signal } : undefined,
    );
    if (res.status === 404 || res.status === 410) return undefined;
    if (!res.ok) throw await requestFailure(res);
    const payload: unknown = await res.json();
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    ) {
      throw new Error("GET ImageDocument dependencies: malformed response");
    }
    const row = payload as Record<string, unknown>;
    const dependencies = imageDocumentDependencies(row["dependencies"]);
    if (row["digest"] !== digest || dependencies === undefined) {
      throw new Error("GET ImageDocument dependencies: malformed response");
    }
    return dependencies;
  }

  /** Render one adopted ImageDocument through the backend CPU reference profile. */
  async renderImageDocument(
    digest: string,
    options: {
      readonly scope: string;
      readonly selector?: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<RenderedImageDocument> {
    const query = new URLSearchParams({ scope: options.scope });
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/${encodeURIComponent(digest)}/render?${query}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selector: options.selector ?? "composite",
          profile: IMAGE_DOCUMENT_RENDER_PROFILE,
        }),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const rendered = renderedImageDocument(await res.json());
    if (
      rendered === undefined ||
      rendered.provenance.documentDigest !== digest ||
      rendered.provenance.selector !== (options.selector ?? "composite")
    ) {
      throw new Error("POST ImageDocument render: malformed response");
    }
    return rendered;
  }

  /** Upload classified source media and return only the server-authored AssetRef. */
  async uploadMediaAsset(
    file: File,
    options: AssetUploadDestination & {
      readonly scope: string;
      readonly kind:
        | "media/image"
        | "media/audio"
        | "media/video"
        | "media/model3d";
      readonly mediaType?: string;
      readonly name: string;
      readonly expectedDigest?: string;
      readonly signal?: AbortSignal;
      /** Available on the default browser transport; absent events mean indeterminate progress. */
      readonly onProgress?: (progress: AssetUploadProgress) => void;
    },
  ): Promise<MediaAssetRef> {
    const query = new URLSearchParams({
      scope: options.scope,
      kind: options.kind,
      name: options.name,
      ...(this.project !== undefined ? { project: this.project } : {}),
      ...(options.mount !== undefined ? { mount: options.mount } : {}),
      ...(options.folder !== undefined ? { folder: options.folder } : {}),
    });
    const headers = new Headers({
      "Content-Type": options.mediaType ?? file.type,
    });
    if (options.expectedDigest !== undefined)
      headers.set("X-Dinkster-Digest", options.expectedDigest);
    const res = await this.uploadAssetBytes(
      `${this.baseUrl}/api/assets/media?${query}`,
      file,
      headers,
      options,
    );
    if (!res.ok) throw await requestFailure(res);
    const asset = uploadedAssetRef(
      await res.json(),
      options.kind,
      "POST /api/assets/media",
    );
    this.invalidateMountSettings();
    return asset;
  }

  /** Upload a validated safetensors latent and adopt the server-authored AssetRef. */
  async uploadLatentAsset(
    file: File,
    options: {
      readonly scope: string;
      readonly name: string;
      readonly signal?: AbortSignal;
      /** Available on the default browser transport; absent events mean indeterminate progress. */
      readonly onProgress?: (progress: AssetUploadProgress) => void;
    },
  ): Promise<MediaAssetRef> {
    const query = new URLSearchParams({
      scope: options.scope,
      name: options.name,
    });
    const res = await this.uploadAssetBytes(
      `${this.baseUrl}/api/assets/latent?${query}`,
      file,
      { "Content-Type": "application/x-comfy-latent" },
      options,
    );
    if (!res.ok) throw await requestFailure(res);
    return uploadedAssetRef(
      await res.json(),
      "data/latent",
      "POST /api/assets/latent",
    );
  }

  async resolveAssetPath(
    path: string,
    scope: string,
  ): Promise<MediaAssetRef | undefined> {
    const res = await this.fetchFn(`${this.baseUrl}/api/mounts/resolve-path`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, scope, project: this.project ?? "default" }),
    });
    if (!res.ok) throw await requestFailure(res);
    const payload = await responsePayload(res);
    if (
      payload?.["status"] === "refused" &&
      payload["reason"] === "not-resolvable"
    )
      return undefined;
    if (payload?.["status"] !== "resolved")
      throw new Error("POST /api/mounts/resolve-path: malformed response");
    return uploadedAssetRef(
      payload,
      undefined,
      "POST /api/mounts/resolve-path",
    );
  }

  /** Resolve legacy asset names without acquiring bytes or changing a document. */
  async guessAssets(
    names: readonly string[],
    digestHints?: Readonly<Record<string, string>>,
  ): Promise<readonly AssetGuessMatch[]> {
    const matches: AssetGuessMatch[] = [];
    for (let offset = 0; offset < names.length; offset += 64) {
      const batch = names.slice(offset, offset + 64);
      const batchNames = new Set(batch);
      const batchHints = Object.fromEntries(
        Object.entries(digestHints ?? {})
          .filter(
            ([name, digest]) =>
              batchNames.has(name) && /^blake3:[0-9a-f]{64}$/i.test(digest),
          )
          .map(([name, digest]) => [name, digest.toLowerCase()]),
      );
      const hinted = Object.keys(batchHints).length > 0;
      const request = (includeHints: boolean) =>
        this.fetchFn(`${this.baseUrl}/api/assets/guess`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            names: batch,
            project: this.project ?? "default",
            ...(includeHints ? { digestHints: batchHints } : {}),
          }),
        });
      let res = await request(hinted);
      if (hinted && res.status === 400) res = await request(false);
      if (!res.ok) throw await requestFailure(res);
      matches.push(...parseAssetGuessMatches(await res.json()));
    }
    return matches;
  }

  private async packInstallRequest(
    action: "prepare" | "preparation/status" | "preparation/cancel" | "apply",
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const response = await this.fetchFn(
      `${this.baseUrl}/api/packs/install/${action}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    const payload = await responsePayload(response);
    if (!response.ok) throw new PackInstallError(response.status, payload);
    if (payload === undefined)
      throw new Error(`Malformed pack installation ${action} response`);
    return payload;
  }

  private comfyTranslationCache:
    | {
        readonly url: string;
        readonly etag: string | null;
        readonly records: readonly ComfyTranslation[];
      }
    | undefined;
  private comfyTranslationRequestGeneration = 0;

  /** Import-only metadata; never adds schemas to the executable registry. */
  async fetchComfyTranslations(): Promise<readonly ComfyTranslation[]> {
    const generation = ++this.comfyTranslationRequestGeneration;
    const prefix = this.registryStaticUrl().trim().replace(/\/+$/, "");
    if (!prefix) throw new Error("No registry static prefix configured");
    const url = `${prefix}/replacements/index.json`;
    const cached =
      this.comfyTranslationCache?.url === url
        ? this.comfyTranslationCache
        : undefined;
    return requestWithDeadline(async (signal) => {
      const response = await this.registryFetchFn(url, {
        signal,
        credentials: "omit",
        ...(cached?.etag ? { headers: { "If-None-Match": cached.etag } } : {}),
      });
      if (response.status !== 304 && !response.ok)
        throw await requestFailure(response);
      const responseEtag =
        response.status === 304
          ? (cached?.etag ?? null)
          : response.headers.get("ETag");
      if (
        cached &&
        (response.status === 304 ||
          (cached.etag !== null && responseEtag === cached.etag))
      ) {
        return cached.records;
      }
      const raw: unknown = await response.json();
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        throw new Error("Malformed ComfyUI translation index");
      const index = raw as Record<string, unknown>;
      if (index["schemaVersion"] !== 1 || !Array.isArray(index["items"]))
        throw new Error("Malformed ComfyUI translation index");
      const sources = new Set<string>();
      const packs = new Map<string, Promise<readonly NodeSchema[]>>();
      const interfaces = (
        pack: string,
        version: string,
      ): Promise<readonly NodeSchema[]> => {
        const path = `${prefix}/packs/${encodeURIComponent(pack)}/${encodeURIComponent(version)}/schemas.json`;
        let pending = packs.get(path);
        if (!pending) {
          pending = (async () => {
            const result = await this.registryFetchFn(path, {
              signal,
              credentials: "omit",
            });
            if (!result.ok) throw await requestFailure(result);
            const envelope = (await result.json()) as Record<string, unknown>;
            if (
              envelope["packName"] !== pack ||
              envelope["version"] !== version ||
              !Array.isArray(envelope["schemas"])
            )
              throw new Error("Invalid registry schema envelope");
            return envelope["schemas"].map((entry: Record<string, unknown>) => {
              if (
                typeof entry["nodeType"] !== "string" ||
                entry["schemaWireVersion"] !== DINKSTER_SCHEMA_WIRE_VERSION ||
                typeof entry["schema"] !== "object" ||
                entry["schema"] === null
              )
                throw new Error("Invalid registry schema entry");
              const decoded = parseDinksterSchema(entry["nodeType"], {
                ...entry["schema"],
                pack,
              } as DinksterWireSchema);
              if (!decoded.schema)
                throw new Error(
                  `Invalid ComfyUI import interface: ${entry["nodeType"]}`,
                );
              return decoded.schema;
            });
          })();
          packs.set(path, pending);
        }
        return pending;
      };
      const records = (
        await Promise.all(
          index["items"].map(
            async (item: unknown): Promise<ComfyTranslation[]> => {
              if (
                typeof item !== "object" ||
                item === null ||
                Array.isArray(item)
              )
                throw new Error("Malformed ComfyUI translation record");
              const row = item as Record<string, unknown>;
              if (
                typeof row["from"] !== "string" ||
                !row["from"] ||
                sources.has(row["from"]) ||
                !Array.isArray(row["candidates"])
              )
                throw new Error("Ambiguous ComfyUI translation identity");
              sources.add(row["from"]);
              const source = row["from"];
              return Promise.all(
                row["candidates"].map(
                  async (
                    candidate: Record<string, unknown>,
                  ): Promise<ComfyTranslation> => {
                    if (
                      typeof candidate["pack"] !== "string" ||
                      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(candidate["pack"]) ||
                      typeof candidate["version"] !== "string" ||
                      !/^[0-9][a-zA-Z0-9.!+_-]*$/.test(candidate["version"]) ||
                      typeof candidate["target"] !== "string" ||
                      (!isReplacementRule(candidate["rule"]) &&
                        !isImportRule(candidate["rule"]))
                    )
                      throw new Error(
                        "Malformed ComfyUI translation candidate",
                      );
                    const schemas = await interfaces(
                      candidate["pack"],
                      candidate["version"],
                    );
                    const schema = schemas.find(
                      (schema) => schema.type === candidate["target"],
                    );
                    if (!schema)
                      throw new Error(
                        `Missing ComfyUI import interface: ${candidate["target"]}`,
                      );
                    return {
                      source,
                      pack: candidate["pack"],
                      version: candidate["version"],
                      rule: candidate["rule"],
                      schema,
                      interfaces: schemas,
                    };
                  },
                ),
              );
            },
          ),
        )
      ).flat();
      signal.throwIfAborted();
      if (generation === this.comfyTranslationRequestGeneration) {
        this.comfyTranslationCache = { url, etag: responseEtag, records };
      }
      return records;
    });
  }

  /** Request a review with terminal commands or a gateway confirmation; never apply. */
  async planPackInstall(
    packs: readonly { readonly pack: string; readonly version: string }[],
    signal?: AbortSignal,
    onProgress?: (progress: PackPreparationProgress) => void,
    scope?: "every-project" | "only-project",
  ): Promise<PackInstallPlan> {
    let preparation: string | undefined;
    let abandoned = false;
    let cancelSent = false;
    const cancel = () => {
      if (!preparation || cancelSent) return;
      cancelSent = true;
      void requestWithDeadline(
        (deadline) =>
          this.packInstallRequest(
            "preparation/cancel",
            { preparation },
            deadline,
          ),
        "Pack preparation cancellation could not be acknowledged. Read-only cleanup may still be running.",
      ).catch(() => undefined);
    };
    let body: Record<string, unknown>;
    try {
      let snapshot = await requestWithDeadline(
        async (deadline) => {
          const started = await this.packInstallRequest(
            "prepare",
            {
              packs: packs.map(({ pack, version }) => ({ pack, version })),
              ...(scope === undefined ? {} : { scope }),
            },
            deadline,
          );
          if (typeof started["preparation"] === "string")
            preparation = started["preparation"];
          if (abandoned || signal?.aborted) cancel();
          return started;
        },
        "Pack preparation could not be acknowledged within 30 seconds. No installation was confirmed.",
        signal,
      );
      while (true) {
        signal?.throwIfAborted();
        if (!preparation || snapshot["preparation"] !== preparation)
          throw new Error("Malformed pack preparation identity");
        const raw = snapshot["progress"];
        if (typeof raw !== "object" || raw === null || Array.isArray(raw))
          throw new Error("Malformed pack preparation progress");
        const progress = raw as Record<string, unknown>;
        if (
          typeof progress["stage"] !== "string" ||
          !["sequence", "completed", "total"].every(
            (key) =>
              Number.isSafeInteger(progress[key]) &&
              (progress[key] as number) >= 0,
          )
        )
          throw new Error("Malformed pack preparation progress");
        onProgress?.(progress as unknown as PackPreparationProgress);
        signal?.throwIfAborted();
        if (snapshot["state"] === "ready") {
          const result = snapshot["result"];
          if (
            typeof result !== "object" ||
            result === null ||
            Array.isArray(result)
          )
            throw new Error("Malformed pack preparation result");
          body = result as Record<string, unknown>;
          break;
        }
        if (snapshot["state"] === "failed") {
          const error = snapshot["error"];
          throw new PackPreparationError(
            error === "preparation-stalled"
              ? "Pack preparation reported no progress for 120 seconds. No installation was confirmed."
              : error === "preparation-expired"
                ? "Pack preparation exceeded 30 minutes. No installation was confirmed."
                : "Pack preparation failed. No installation was confirmed. Request a new review after checking the host diagnostics.",
          );
        }
        if (snapshot["state"] === "cancelled")
          throw new PackPreparationError(
            "Pack preparation was cancelled. No installation was confirmed.",
          );
        if (snapshot["state"] !== "preparing")
          throw new Error("Malformed pack preparation state");
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            clearTimeout(timer);
            reject(signal!.reason);
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            resolve();
          }, 1000);
          signal?.addEventListener("abort", abort, { once: true });
          if (signal?.aborted) abort();
        });
        snapshot = await requestWithDeadline(
          (deadline) =>
            this.packInstallRequest(
              "preparation/status",
              { preparation },
              deadline,
            ),
          "Pack preparation status is unavailable after 30 seconds. No installation was confirmed; read-only cleanup may still be running.",
          signal,
        );
      }
    } catch (error) {
      abandoned = true;
      cancel();
      throw error;
    }
    const plan = body["plan"];
    const confirmation = body["confirmation"];
    const commands = body["commands"];
    const terminal =
      Array.isArray(commands) &&
      commands.length > 0 &&
      commands.every(
        (command): command is string =>
          typeof command === "string" && command.trim().length > 0,
      );
    const gateway = typeof confirmation === "string" && confirmation.length > 0;
    if (
      !(
        (terminal && confirmation === undefined) ||
        (gateway && commands === undefined)
      ) ||
      typeof body["review"] !== "string" ||
      !Number.isSafeInteger(body["expiresInSeconds"]) ||
      (body["expiresInSeconds"] as number) <= 0 ||
      typeof plan !== "object" ||
      plan === null ||
      Array.isArray(plan)
    ) {
      cancel();
      throw new Error("Malformed pack installation plan response");
    }
    const changes = (plan as Record<string, unknown>)["packChanges"];
    if (
      changes !== undefined &&
      changes !== null &&
      (!Array.isArray(changes) ||
        changes.some((raw: unknown) => {
          if (typeof raw !== "object" || raw === null || Array.isArray(raw))
            return true;
          const row = raw as Record<string, unknown>;
          return (
            typeof row["pack"] !== "string" ||
            row["pack"].length === 0 ||
            typeof row["kind"] !== "string" ||
            !["added", "removed", "changed"].includes(row["kind"]) ||
            typeof row["sourceChanged"] !== "boolean" ||
            typeof row["dependenciesChanged"] !== "boolean"
          );
        }) ||
        new Set(changes.map((row: { pack: string }) => row.pack)).size !==
          changes.length)
    ) {
      cancel();
      throw new Error("Malformed pack installation impact");
    }
    return {
      ...(terminal
        ? { commands: commands as string[] }
        : { confirmation: confirmation as string }),
      plan: plan as PackInstallPlan["plan"],
      review: body["review"],
      expiresInSeconds: body["expiresInSeconds"] as number,
    };
  }

  /** Apply only a human-confirmed token, without retrying a possibly completed mutation. */
  async applyPackInstall(
    confirmation: string,
    signal?: AbortSignal,
  ): Promise<PackInstallResult> {
    const body = await this.packInstallRequest(
      "apply",
      { confirmation },
      signal,
    );
    const raw = body["activation"];
    const invalid = () =>
      new Error("Malformed pack installation activation response");
    if (
      !Number.isSafeInteger(body["generation"]) ||
      (body["generation"] as number) < 1 ||
      typeof raw !== "object" ||
      raw === null ||
      Array.isArray(raw)
    )
      throw invalid();
    const activation = raw as Record<string, unknown>;
    const failed = activation["failed"];
    if (
      !Number.isSafeInteger(activation["epoch"]) ||
      (activation["epoch"] as number) < 0 ||
      activation["generation"] !== body["generation"] ||
      activation["rolledBack"] !== false ||
      typeof failed !== "object" ||
      failed === null ||
      Array.isArray(failed) ||
      Object.keys(failed).length !== 0 ||
      !["added", "removed", "reloaded", "unchanged"].every(
        (key) =>
          Array.isArray(activation[key]) &&
          (activation[key] as unknown[]).every(
            (pack) => typeof pack === "string",
          ),
      )
    )
      throw invalid();
    return {
      generation: body["generation"] as number,
      activation: {
        epoch: activation["epoch"] as number,
        added: activation["added"] as string[],
        removed: activation["removed"] as string[],
        reloaded: activation["reloaded"] as string[],
        unchanged: activation["unchanged"] as string[],
      },
    };
  }

  /** Fetch asset bytes as text; undefined when not held (or no library). */
  async fetchAssetText(digest: string): Promise<string | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/${encodeURIComponent(digest)}`,
    );
    if (res.status === 404 || res.status === 410) return undefined;
    if (!res.ok) throw await requestFailure(res);
    return res.text();
  }

  /** Probe the selected asset without caching or losing the caller's cancellation. */
  probeOutputProfile(
    kind: string,
    digest: string,
    revision: string,
    signal: AbortSignal,
  ): Promise<Response> {
    const query = new URLSearchParams({ digest, revision });
    return this.fetchFn(
      `${this.baseUrl}/api/output-profiles/${encodeURIComponent(kind)}?${query}`,
      { signal },
    );
  }

  /** Keep encoded previews in browser-owned storage rather than a whole-file JS buffer. */
  async fetchAssetBlob(
    digest: string,
    signal?: AbortSignal,
  ): Promise<Blob | undefined> {
    // Large binary previews must not depend on the browser's HTTP cache capacity.
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/${encodeURIComponent(digest)}`,
      {
        cache: "no-store",
        ...(signal ? { signal } : {}),
      },
    );
    if (res.status === 404 || res.status === 410) return undefined;
    if (!res.ok) throw await requestFailure(res);
    return res.blob();
  }

  /** Fetch opaque asset bytes for consumers that parse the contents. */
  async fetchAssetBytes(
    digest: string,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer | undefined> {
    return (await this.fetchAssetBlob(digest, signal))?.arrayBuffer();
  }

  /** Read a host-granted revision without caching or claiming content identity. */
  async fetchLocalAssetBytes(
    binding: string,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/local/${encodeURIComponent(binding)}`,
      {
        cache: "no-store",
        ...(signal ? { signal } : {}),
      },
    );
    if (res.status === 404) return undefined;
    if (!res.ok) throw await requestFailure(res);
    return res.arrayBuffer();
  }

  assetUrl(digest: string): string {
    return `${this.baseUrl}/api/assets/${encodeURIComponent(digest)}`;
  }

  /** Observe local model names without looking up sources or creating download plans. */
  private modelsContext(): DinksterModelsContext {
    return {
      baseUrl: this.baseUrl,
      project: this.project,
      fetchFn: this.fetchFn,
      invalidateMountSettings: () => this.invalidateMountSettings(),
    };
  }

  checkModelPresence(
    models: readonly ModelRequirement[],
    signal?: AbortSignal,
  ): Promise<readonly ModelPresence[]> {
    return checkModelPresenceApi(this.modelsContext(), models, signal);
  }

  planModelDownload(
    requirement: ModelDownloadRequirement,
    signal?: AbortSignal,
    source?: string,
    location?: string,
  ): Promise<ModelDownloadPlan> {
    return planModelDownloadApi(this.modelsContext(), requirement, signal, source, location);
  }

  startModelDownload(planId: string, signal?: AbortSignal): Promise<ModelDownloadJob> {
    return startModelDownloadApi(this.modelsContext(), planId, signal);
  }

  fetchModelDownloads(signal?: AbortSignal): Promise<{
    readonly instance: string;
    readonly jobs: readonly ModelDownloadJob[];
  }> {
    return fetchModelDownloadsApi(this.modelsContext(), signal);
  }

  fetchModelDownload(jobId: string, signal?: AbortSignal): Promise<ModelDownloadJob | undefined> {
    return fetchModelDownloadApi(this.modelsContext(), jobId, signal);
  }

  cancelModelDownload(jobId: string, signal?: AbortSignal): Promise<ModelDownloadJob> {
    return cancelModelDownloadApi(this.modelsContext(), jobId, signal);
  }

  fetchModelProvider(signal?: AbortSignal): Promise<ModelProviderStatus> {
    return fetchModelProviderApi(this.modelsContext(), signal);
  }

  saveModelProviderToken(token: string, signal?: AbortSignal): Promise<ModelProviderStatus> {
    return saveModelProviderTokenApi(this.modelsContext(), token, signal);
  }

  forgetModelProvider(signal?: AbortSignal): Promise<ModelProviderStatus> {
    return forgetModelProviderApi(this.modelsContext(), signal);
  }

  startModelProviderSignIn(
    method: "pkce" | "device",
    signal?: AbortSignal,
  ): Promise<ModelProviderSignIn> {
    return startModelProviderSignInApi(this.modelsContext(), method, signal);
  }

  pollModelProviderSignIn(flowId: string, signal?: AbortSignal): Promise<ModelProviderPoll> {
    return pollModelProviderSignInApi(this.modelsContext(), flowId, signal);
  }

  cancelModelProviderSignIn(flowId: string): Promise<ModelProviderPoll> {
    return cancelModelProviderSignInApi(this.modelsContext(), flowId);
  }

  fetchModelLicenseSettings(): Promise<ModelLicenseSettings> {
    return fetchModelLicenseSettingsApi(this.modelsContext());
  }

  updateModelLicenseSettings(settings: ModelLicenseSettings): Promise<ModelLicenseSettings> {
    return updateModelLicenseSettingsApi(this.modelsContext(), settings);
  }

  reviewModelLicenses(
    models: readonly ModelRequirement[],
  ): Promise<readonly ModelLicenseDecision[]> {
    return reviewModelLicensesApi(this.modelsContext(), models);
  }

  get modelSettingsEtag(): string | undefined {
    return this.lastModelSettingsEtag;
  }

  async fetchModelSettings(options?: {
    readonly ifNoneMatch?: string | undefined;
    readonly cached?: ModelSettingsState | undefined;
  }): Promise<ModelSettingsState> {
    const conditional =
      options?.ifNoneMatch !== undefined && options.cached !== undefined;
    return this.readFolderMetadata("model-settings", async (signal) => {
      const query = new URLSearchParams({ project: this.project ?? "default" });
      const res = await this.fetchFn(
        `${this.baseUrl}/api/models/settings?${query}`,
        {
          signal,
          cache: "no-store",
          ...(conditional
            ? { headers: { "If-None-Match": options.ifNoneMatch! } }
            : {}),
        },
      );
      if (conditional && res.status === 304) {
        this.lastModelSettingsEtag =
          res.headers.get("etag") ??
          options.ifNoneMatch ??
          this.lastModelSettingsEtag;
        return options.cached!;
      }
      if (!res.ok) throw await requestFailure(res);
      this.lastModelSettingsEtag = res.headers.get("etag") ?? undefined;
      return decodeModelSettingsState(await res.json());
    });
  }


  fetchModelLocationChildren(
    location: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<ModelLocationChildren> {
    return fetchModelLocationChildrenApi(this.modelsContext(), location, revision, signal);
  }

  inspectModelFolder(path: string, signal?: AbortSignal): Promise<ModelFolderInspection> {
    return inspectModelFolderApi(this.modelsContext(), path, signal);
  }

  updateModelSettings(settings: ModelSettings, revision: string): Promise<ModelSettingsState> {
    return updateModelSettingsApi(this.modelsContext(), settings, revision);
  }

  setModelLocationEnabled(location: string, enabled: boolean): Promise<ModelSettingsState> {
    return setModelLocationEnabledApi(this.modelsContext(), location, enabled);
  }

  hideModel(asset: Readonly<Record<string, unknown>>, kind: string): Promise<ModelSettingsState> {
    return modelVisibilityRequestApi(this.modelsContext(), "PUT", { asset, kind });
  }

  unhideModel(identity: string): Promise<ModelSettingsState> {
    return modelVisibilityRequestApi(this.modelsContext(), "DELETE", { identity });
  }

  get mountSettingsEtag(): string | undefined {
    return this.lastMountSettingsEtag;
  }

  get mountLocationsEtag(): string | undefined {
    return this.lastMountLocationsEtag;
  }

  async fetchMountSettings(
    options: {
      readonly fresh?: boolean;
      readonly ifNoneMatch?: string | undefined;
      readonly cached?: MountSettings | undefined;
    } = {},
  ): Promise<MountSettings> {
    const principal = this.principalRequests.signal;
    const generation = ++this.mountRequestGeneration;
    const rawPromise = this.readFolderMetadata(
      "mount-settings",
      (signal) => this.readMountSettings(signal, options),
      options.fresh === true,
    );
    this.newestMountFetch = { generation, promise: rawPromise };
    // Every consumer must see the newest snapshot, including callers whose
    // earlier response arrives after another consumer has refreshed mounts.
    let current = { generation, promise: rawPromise };
    for (;;) {
      const newest = (): {
        generation: number;
        promise: Promise<MountSettings>;
      } => this.newestMountFetch ?? current;
      try {
        const settings = await current.promise;
        principal.throwIfAborted();
        if (newest().generation === current.generation) {
          this.mountErrors.set(undefined);
          return settings;
        }
      } catch (error) {
        principal.throwIfAborted();
        if (newest().generation === current.generation) {
          if (!(error instanceof DOMException && error.name === "AbortError")) {
            this.mountErrors.set(
              requestFailureReason(error) ?? "Folders could not be loaded.",
            );
          }
          throw error;
        }
      }
      current = newest();
    }
  }

  private async readMountSettings(
    signal: AbortSignal,
    options?: {
      readonly ifNoneMatch?: string | undefined;
      readonly cached?: MountSettings | undefined;
    },
  ): Promise<MountSettings> {
    const query =
      this.project && this.project !== "default"
        ? `?${new URLSearchParams({ project: this.project })}`
        : "";
    const conditional =
      options?.ifNoneMatch !== undefined && options.cached !== undefined;
    const res = await this.fetchFn(`${this.baseUrl}/api/mounts${query}`, {
      signal,
      ...(conditional
        ? { headers: { "If-None-Match": options.ifNoneMatch! } }
        : {}),
    });
    if (conditional && res.status === 304) {
      this.lastMountSettingsEtag =
        res.headers.get("etag") ??
        options.ifNoneMatch ??
        this.lastMountSettingsEtag;
      return options.cached!;
    }
    if (!res.ok) throw await requestFailure(res);
    this.lastMountSettingsEtag = res.headers.get("etag") ?? undefined;
    const payload = (await res.json()) as {
      mounts?: unknown;
      importMount?: unknown;
      revision?: unknown;
      outputMount?: unknown;
      activeOutputMount?: unknown;
      mountChangesAllowed?: unknown;
      restartRequired?: unknown;
      pendingRemovals?: unknown;
    };
    // Compatibility: a response without the field (older backend) decodes
    // as false - read-only; a present non-boolean is a protocol error.
    if (
      payload.mountChangesAllowed !== undefined &&
      typeof payload.mountChangesAllowed !== "boolean"
    ) {
      throw new Error("GET /api/mounts: malformed mountChangesAllowed");
    }
    const rows = payload.mounts;
    if (!Array.isArray(rows))
      throw new Error("GET /api/mounts: malformed response");
    const mounts = rows.filter((value): value is MountDescriptor => {
      if (typeof value !== "object" || value === null) return false;
      const row = value as Record<string, unknown>;
      const validSize = validFolderSize(row["folderSize"]);
      const scanProgress = row["scanProgress"];
      const progress =
        typeof scanProgress === "object" && scanProgress !== null
          ? (scanProgress as Record<string, unknown>)
          : undefined;
      const validProgress =
        scanProgress === undefined ||
        (progress !== undefined &&
          (progress["waitingForRun"] === undefined ||
            typeof progress["waitingForRun"] === "boolean") &&
          ["filesDone", "filesTotal", "bytesDone", "bytesTotal"].every(
            (field) => {
              const number = progress[field];
              return (
                typeof number === "number" &&
                Number.isSafeInteger(number) &&
                number >= 0
              );
            },
          ) &&
          typeof progress["elapsedSeconds"] === "number" &&
          Number.isFinite(progress["elapsedSeconds"]) &&
          progress["elapsedSeconds"] >= 0 &&
          (progress["filesDone"] as number) <=
            (progress["filesTotal"] as number) &&
          (progress["bytesDone"] as number) <=
            (progress["bytesTotal"] as number));
      return (
        typeof row["id"] === "string" &&
        (row["mode"] === "read" || row["mode"] === "readwrite") &&
        typeof row["state"] === "string" &&
        (row["path"] === undefined || typeof row["path"] === "string") &&
        (row["name"] === undefined || typeof row["name"] === "string") &&
        (row["error"] === undefined || typeof row["error"] === "string") &&
        (row["saveError"] === undefined ||
          typeof row["saveError"] === "string") &&
        (row["kind"] === undefined || typeof row["kind"] === "string") &&
        (row["source"] === undefined || typeof row["source"] === "string") &&
        (row["entryCount"] === undefined ||
          (typeof row["entryCount"] === "number" &&
            Number.isSafeInteger(row["entryCount"]) &&
            row["entryCount"] >= 0)) &&
        (row["kinds"] === undefined ||
          (Array.isArray(row["kinds"]) &&
            row["kinds"].every((kind) => typeof kind === "string"))) &&
        validSize &&
        validProgress
      );
    });
    if (
      payload.importMount !== undefined &&
      (typeof payload.importMount !== "string" || payload.importMount === "")
    )
      throw new Error("GET /api/mounts: malformed import mount");
    if (payload.revision !== undefined && typeof payload.revision !== "string")
      throw new Error("GET /api/mounts: malformed revision");
    if (payload.outputMount != null && typeof payload.outputMount !== "string")
      throw new Error("GET /api/mounts: malformed output mount");
    if (
      payload.activeOutputMount != null &&
      typeof payload.activeOutputMount !== "string"
    )
      throw new Error("GET /api/mounts: malformed active output mount");
    if (
      payload.restartRequired !== undefined &&
      typeof payload.restartRequired !== "boolean"
    )
      throw new Error("GET /api/mounts: malformed restartRequired");
    if (
      payload.pendingRemovals !== undefined &&
      (!Array.isArray(payload.pendingRemovals) ||
        !payload.pendingRemovals.every((id) => typeof id === "string"))
    )
      throw new Error("GET /api/mounts: malformed pendingRemovals");
    return {
      mounts,
      ...(typeof payload.revision === "string"
        ? { revision: payload.revision }
        : {}),
      mountChangesAllowed:
        payload.mountChangesAllowed === undefined
          ? false
          : payload.mountChangesAllowed,
      ...(typeof payload.importMount === "string"
        ? { importMount: payload.importMount }
        : {}),
      ...(typeof payload.outputMount === "string"
        ? { outputMount: payload.outputMount }
        : {}),
      ...(typeof payload.activeOutputMount === "string"
        ? { activeOutputMount: payload.activeOutputMount }
        : {}),
      ...(typeof payload.restartRequired === "boolean"
        ? { restartRequired: payload.restartRequired }
        : {}),
      ...(Array.isArray(payload.pendingRemovals)
        ? { pendingRemovals: payload.pendingRemovals as string[] }
        : {}),
    };
  }

  private decodeAssetLocation(value: unknown, label: string): AssetLocation {
    if (
      typeof value !== "object" ||
      value === null ||
      typeof (value as Record<string, unknown>)["path"] !== "string"
    ) {
      throw new Error(`${label}: malformed location`);
    }
    const row = value as Record<string, unknown>;
    const path = row["path"] as string;
    if (row["storage"] === "vault") return { storage: "vault", path };
    if (
      row["storage"] === "mount" &&
      typeof row["mount"] === "string" &&
      typeof row["virtualPath"] === "string" &&
      row["virtualPath"].startsWith(`mounts/${row["mount"]}/`)
    ) {
      return {
        storage: "mount",
        path,
        mount: row["mount"],
        virtualPath: row["virtualPath"],
      };
    }
    throw new Error(`${label}: malformed location`);
  }

  async fetchAssetLocations(
    digest: string,
    signal?: AbortSignal,
  ): Promise<readonly string[]> {
    return (await this.fetchAssetLocationDetails(digest, signal)).map(
      (location) => location.path,
    );
  }

  async fetchAssetLocationDetails(
    digest: string,
    signal?: AbortSignal,
  ): Promise<readonly AssetLocation[]> {
    const query = new URLSearchParams({
      digest,
      scope: "local",
      project: this.project ?? "default",
    });
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/locations?${query}`,
      signal === undefined ? undefined : { signal },
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as { locations?: unknown };
    if (!Array.isArray(payload.locations))
      throw new Error("GET asset locations: malformed response");
    return payload.locations.map(
      (value: unknown): AssetLocation =>
        this.decodeAssetLocation(value, "GET asset locations"),
    );
  }

  async fetchAssetLocationsBatch(
    digests: readonly string[],
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, readonly AssetLocation[]>> {
    const unique = [...new Set(digests)];
    const result = new Map<string, readonly AssetLocation[]>();
    if (unique.length === 0) return result;
    const project = this.project ?? "default";
    for (let offset = 0; offset < unique.length; offset += 500) {
      const chunk = unique.slice(offset, offset + 500);
      const res = await this.fetchFn(`${this.baseUrl}/api/mounts/locations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ digests: chunk, scope: "local", project }),
        ...(signal === undefined ? {} : { signal }),
      });
      if (res.status === 404 || res.status === 405) {
        await Promise.all(
          chunk.map(async (digest) => {
            const details = await this.fetchAssetLocationDetails(
              digest,
              signal,
            );
            result.set(digest, details);
          }),
        );
        continue;
      }
      if (!res.ok) throw await requestFailure(res);
      const payload = (await res.json()) as { locationsByDigest?: unknown };
      if (
        typeof payload.locationsByDigest !== "object" ||
        payload.locationsByDigest === null ||
        Array.isArray(payload.locationsByDigest)
      ) {
        throw new Error("POST asset locations: malformed response");
      }
      const map = payload.locationsByDigest as Record<string, unknown>;
      for (const digest of chunk) {
        const rows = map[digest];
        if (rows === undefined) {
          result.set(digest, []);
          continue;
        }
        if (!Array.isArray(rows))
          throw new Error("POST asset locations: malformed response");
        result.set(
          digest,
          rows.map((value: unknown) =>
            this.decodeAssetLocation(value, "POST asset locations"),
          ),
        );
      }
    }
    return result;
  }

  async folderRemovals(id?: string): Promise<{
    readonly folders: readonly FolderRemovalPreview[];
    readonly revision: number;
  }> {
    return this.readFolderMetadata(
      `folder-removals:${id ?? ""}`,
      async (signal) => {
        const res = await this.fetchFn(
          `${this.baseUrl}/api/mounts/${id === undefined ? "" : `${encodeURIComponent(id)}/`}removal`,
          { cache: "no-store", signal },
        );
        if (!res.ok) throw await requestFailure(res);
        const raw = (await res.json()) as {
          folders?: unknown;
          revision?: unknown;
        } | null;
        if (
          !raw ||
          !Array.isArray(raw.folders) ||
          !Number.isSafeInteger(raw.revision) ||
          Number(raw.revision) < 0
        )
          throw new Error("Malformed folder removal preview");
        return {
          folders: raw.folders.map(decodeRemovalFolder),
          revision: raw.revision as number,
        };
      },
    );
  }

  async deleteFolder(
    id: string,
    revision: number,
    confirmation?: string,
  ): Promise<FolderDeletion> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/${encodeURIComponent(id)}/removal`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision,
          ...(confirmation === undefined ? {} : { confirmation }),
        }),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const raw = (await res.json()) as FolderDeletion | null;
    if (
      !raw ||
      typeof raw.removed !== "boolean" ||
      !Number.isSafeInteger(raw.remainingFiles) ||
      raw.remainingFiles < 0
    )
      throw new Error("Malformed folder deletion result");
    this.invalidateMountSettings();
    return raw;
  }

  async forgetFolder(
    id: string,
    revision: number,
    location?: string,
  ): Promise<FolderDeletion> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/${encodeURIComponent(id)}/removal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision,
          ...(location === undefined ? {} : { location }),
        }),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    this.invalidateMountSettings();
    return { removed: true, remainingFiles: 0 };
  }

  async fetchMountLocations(options?: {
    readonly ifNoneMatch?: string | undefined;
    readonly cached?: MountLocations | undefined;
  }): Promise<MountLocations> {
    return this.readFolderMetadata("mount-locations", (signal) =>
      this.readMountLocations(signal, options),
    );
  }

  private async readMountLocations(
    signal: AbortSignal,
    options?: {
      readonly ifNoneMatch?: string | undefined;
      readonly cached?: MountLocations | undefined;
    },
  ): Promise<MountLocations> {
    const query =
      this.project && this.project !== "default"
        ? `?${new URLSearchParams({ project: this.project })}`
        : "";
    const conditional =
      options?.ifNoneMatch !== undefined && options.cached !== undefined;
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/locations${query}`,
      {
        signal,
        ...(conditional
          ? { headers: { "If-None-Match": options.ifNoneMatch! } }
          : {}),
      },
    );
    if (conditional && res.status === 304) {
      this.lastMountLocationsEtag =
        res.headers.get("etag") ??
        options.ifNoneMatch ??
        this.lastMountLocationsEtag;
      return options.cached!;
    }
    if (!res.ok) throw await requestFailure(res);
    this.lastMountLocationsEtag = res.headers.get("etag") ?? undefined;
    const payload = (await res.json()) as {
      mounts?: unknown;
      activeMounts?: unknown;
      importMount?: unknown;
    };
    if (!Array.isArray(payload.mounts))
      throw new Error("GET /api/mounts/locations: malformed response");
    if (
      payload.importMount !== undefined &&
      payload.importMount !== null &&
      (typeof payload.importMount !== "string" || payload.importMount === "")
    )
      throw new Error("GET /api/mounts/locations: malformed import mount");
    const location = (value: unknown): MountLocations["mounts"][number] => {
      const row = value as Record<string, unknown> | null;
      if (
        row === null ||
        typeof row !== "object" ||
        typeof row["id"] !== "string" ||
        typeof row["path"] !== "string"
      )
        throw new Error("GET /api/mounts/locations: malformed location");
      if (
        (row["mode"] !== undefined &&
          row["mode"] !== "read" &&
          row["mode"] !== "readwrite") ||
        ["name", "state", "source", "kind", "error", "saveError"].some(
          (key) => row[key] !== undefined && typeof row[key] !== "string",
        ) ||
        !validFolderSize(row["folderSize"]) ||
        (row["entryCount"] !== undefined &&
          (typeof row["entryCount"] !== "number" ||
            !Number.isSafeInteger(row["entryCount"]) ||
            row["entryCount"] < 0))
      ) {
        throw new Error("GET /api/mounts/locations: malformed location facts");
      }
      return {
        id: row["id"],
        path: row["path"],
        ...(typeof row["name"] === "string" ? { name: row["name"] } : {}),
        ...(row["mode"] === "read" || row["mode"] === "readwrite"
          ? { mode: row["mode"] }
          : {}),
        ...(typeof row["state"] === "string" ? { state: row["state"] } : {}),
        ...(typeof row["error"] === "string" ? { error: row["error"] } : {}),
        ...(typeof row["saveError"] === "string"
          ? { saveError: row["saveError"] }
          : {}),
        ...(typeof row["source"] === "string" ? { source: row["source"] } : {}),
        ...(typeof row["kind"] === "string" ? { kind: row["kind"] } : {}),
        ...(typeof row["entryCount"] === "number"
          ? { entryCount: row["entryCount"] }
          : {}),
        ...(row["folderSize"] !== undefined
          ? {
              folderSize: row["folderSize"] as NonNullable<
                MountDescriptor["folderSize"]
              >,
            }
          : {}),
      };
    };
    if (
      payload.activeMounts !== undefined &&
      !Array.isArray(payload.activeMounts)
    )
      throw new Error("GET /api/mounts/locations: malformed active mounts");
    const activeMounts = (payload.activeMounts as unknown[] | undefined)?.map(
      (value): MountDescriptor & { readonly path: string } => {
        const row = value as Record<string, unknown> | null;
        if (
          row === null ||
          typeof row !== "object" ||
          (row["mode"] !== "read" && row["mode"] !== "readwrite") ||
          typeof row["state"] !== "string"
        )
          throw new Error("GET /api/mounts/locations: malformed active mount");
        return { ...location(value), mode: row["mode"], state: row["state"] };
      },
    );
    return {
      mounts: payload.mounts.map(location),
      ...(activeMounts !== undefined ? { activeMounts } : {}),
      ...(payload.importMount !== undefined
        ? { importMount: payload.importMount as string | null }
        : {}),
    };
  }

  /** `inputMount` names the folder files added to this project are copied to; omitted keeps it. */
  async updateProjectFolders(
    mounts: readonly string[],
    outputMount: string | null,
    inputMount?: string,
  ): Promise<void> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/projects/${encodeURIComponent(this.project ?? "default")}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mounts,
          outputMount,
          ...(inputMount === undefined ? {} : { inputMount }),
        }),
      },
    );
    if (!res.ok) throw await requestFailure(res, "error");
    this.invalidateMountSettings();
  }

  async retryMount(id: string): Promise<void> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/${encodeURIComponent(id)}/retry`,
      { method: "POST" },
    );
    if (!res.ok) throw await requestFailure(res);
    this.invalidateMountSettings();
  }

  async listMounts(): Promise<readonly MountDescriptor[]> {
    return (await this.fetchMountSettings()).mounts;
  }

  async listAssetSelections(
    kind: string,
    signal?: AbortSignal,
    project = this.project,
  ): Promise<readonly AssetSelectionOption[]> {
    if (
      ![
        "model/vae",
        "model/diffusers",
        "directory/input",
        "directory/dataset",
      ].includes(kind)
    ) {
      throw new Error("Unsupported asset selection kind");
    }
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/selections?${new URLSearchParams({ kind, ...(project === undefined ? {} : { project }) })}`,
      signal === undefined ? undefined : { signal },
    );
    if (!res.ok) throw await requestFailure(res);
    const payload: unknown = await res.json();
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    )
      throw new Error("Malformed asset selections");
    const body = payload as Record<string, unknown>;
    if (
      Object.keys(body).some((key) => key !== "kind" && key !== "options") ||
      body["kind"] !== kind ||
      !Array.isArray(body["options"])
    ) {
      throw new Error("Malformed asset selections");
    }
    const names = new Set<string>();
    return body["options"].map((value: unknown) => {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error("Malformed asset selection option");
      const option = value as Record<string, unknown>;
      const shapes =
        kind === "model/vae" ? ["file", "pair", "literal"] : ["directory"];
      if (
        Object.keys(option).some((key) => key !== "name" && key !== "shape") ||
        typeof option["name"] !== "string" ||
        option["name"] === "" ||
        names.has(option["name"]) ||
        typeof option["shape"] !== "string" ||
        !shapes.includes(option["shape"])
      )
        throw new Error("Malformed asset selection option");
      names.add(option["name"]);
      return {
        name: option["name"],
        shape: option["shape"] as AssetSelectionOption["shape"],
      };
    });
  }

  async selectOutputMount(id: string): Promise<void> {
    const settings = await this.fetchMountSettings();
    if (this.project === undefined || this.project === "default") {
      const res = await this.fetchFn(`${this.baseUrl}/api/mounts/output`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) throw await requestFailure(res, "error");
      this.invalidateMountSettings();
    }
    // Folder ordering can already have pinned the default project's output.
    // Keep that override in sync with the persisted library default.
    await this.updateProjectFolders(
      settings.mounts.map((mount) => mount.id),
      id,
    );
  }

  async addMount(
    id: string,
    path: string,
    mode: "read" | "readwrite" = "read",
    options: MountGrantOptions = {},
  ): Promise<MountDescriptor> {
    const res = await this.fetchFn(`${this.baseUrl}/api/mounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id,
        path,
        mode,
        ...(this.project !== undefined ? { project: this.project } : {}),
        ...options,
      }),
    });
    if (!res.ok) throw await requestFailure(res, "error");
    const value = (await res.json()) as Record<string, unknown>;
    if (
      typeof value["id"] !== "string" ||
      (value["mode"] !== "read" && value["mode"] !== "readwrite") ||
      typeof value["state"] !== "string"
    )
      throw new Error("POST /api/mounts: malformed response");
    this.invalidateMountSettings();
    return value as unknown as MountDescriptor;
  }

  async updateMountAccess(
    id: string,
    mode: "read" | "readwrite",
    revision: string,
  ): Promise<void> {
    const query = new URLSearchParams({ project: this.project ?? "default" });
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/${encodeURIComponent(id)}/access?${query}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, revision }),
      },
    );
    if (!res.ok) throw await requestFailure(res, "error");
    this.invalidateMountSettings();
  }

  async removeMount(id: string): Promise<void> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    if (!res.ok) throw await requestFailure(res);
    this.invalidateMountSettings();
  }

  /**
   * `kind` is exact, or `namespace/*` for every kind under it. `folders` asks
   * a first page for folder rows even when it is recursive: a single mount's
   * immediate folders, or with `q` the folders whose own name matches.
   */
  async listMountEntries(
    mountId: string | undefined,
    req: {
      readonly mountIds?: readonly string[];
      readonly q?: string;
      readonly path?: string;
      readonly recursive?: boolean;
      readonly sort?: "path" | "name" | "newest";
      readonly cursor?: string;
      readonly limit?: number;
      readonly kind?: string;
      readonly folders?: boolean;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<MountEntryPage> {
    if (req.mountIds?.length === 0) return { entries: [], total: 0 };
    const params = new URLSearchParams({ project: this.project ?? "default" });
    for (const id of req.mountIds ?? []) params.append("mount", id);
    if (req.q) params.set("q", req.q);
    if (req.path !== undefined) params.set("path", req.path);
    if (req.recursive !== undefined)
      params.set("recursive", req.recursive ? "true" : "false");
    if (req.sort !== undefined) params.set("sort", req.sort);
    if (req.cursor) params.set("cursor", req.cursor);
    if (req.limit !== undefined) params.set("limit", String(req.limit));
    if (req.kind) params.set("kind", req.kind);
    if (req.folders === true) params.set("folders", "true");
    const route =
      mountId === undefined
        ? "/api/mounts/entries"
        : `/api/mounts/${encodeURIComponent(mountId)}/entries`;
    const res = await this.fetchFn(
      `${this.baseUrl}${route}?${params}`,
      req.signal !== undefined ? { signal: req.signal } : undefined,
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as {
      entries?: unknown;
      folders?: unknown;
      folderCounts?: unknown;
      cursor?: unknown;
      total?: unknown;
    };
    const entries = Array.isArray(payload.entries)
      ? payload.entries.filter((value): value is MountEntry => {
          if (typeof value !== "object" || value === null) return false;
          const row = value as Record<string, unknown>;
          return (
            typeof row["virtualPath"] === "string" &&
            typeof row["name"] === "string" &&
            typeof row["digest"] === "string" &&
            typeof row["size"] === "number" &&
            typeof row["mediaType"] === "string" &&
            (row["kind"] === undefined || typeof row["kind"] === "string") &&
            (row["modifiedAt"] === undefined ||
              (typeof row["modifiedAt"] === "number" &&
                Number.isFinite(row["modifiedAt"])))
          );
        })
      : [];
    const folders = Array.isArray(payload.folders)
      ? payload.folders.filter(
          (value): value is string => typeof value === "string",
        )
      : undefined;
    const folderCounts =
      typeof payload.folderCounts === "object" &&
      payload.folderCounts !== null &&
      !Array.isArray(payload.folderCounts)
        ? Object.fromEntries(
            Object.entries(payload.folderCounts).filter(
              (pair): pair is [string, number] =>
                Number.isSafeInteger(pair[1]) && pair[1] >= 0,
            ),
          )
        : undefined;
    return {
      entries,
      ...(folders !== undefined ? { folders } : {}),
      ...(folderCounts !== undefined ? { folderCounts } : {}),
      ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
      ...(typeof payload.total === "number" ? { total: payload.total } : {}),
    };
  }

  async listMountFolder(
    mountId: string,
    path = "",
  ): Promise<readonly MountFolderEntry[]> {
    const params = new URLSearchParams({
      path,
      project: this.project ?? "default",
    });
    const res = await this.fetchFn(
      `${this.baseUrl}/api/mounts/${encodeURIComponent(mountId)}/list?${params}`,
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as { entries?: unknown };
    return Array.isArray(payload.entries)
      ? payload.entries.flatMap((value): MountFolderEntry[] => {
          if (typeof value !== "object" || value === null) return [];
          const row = value as Record<string, unknown>;
          const name =
            typeof row["name"] === "string" ? row["name"] : undefined;
          const virtualPath =
            typeof row["virtualPath"] === "string"
              ? row["virtualPath"]
              : typeof row["path"] === "string"
                ? row["path"]
                : undefined;
          const folder =
            row["folder"] === true ||
            row["type"] === "folder" ||
            row["kind"] === "folder";
          return name && virtualPath
            ? [
                {
                  name,
                  virtualPath,
                  folder,
                  ...(typeof row["childCount"] === "number"
                    ? { childCount: row["childCount"] }
                    : {}),
                },
              ]
            : [];
        })
      : [];
  }

  async fetchAssetMetadata(
    digest: string,
    options?: { readonly scope: string; readonly signal?: AbortSignal },
  ): Promise<unknown | undefined> {
    options?.signal?.throwIfAborted();
    const query =
      options === undefined
        ? ""
        : `?${new URLSearchParams({ scope: options.scope })}`;
    const res = await this.fetchFn(
      `${this.baseUrl}/api/assets/${encodeURIComponent(digest)}/metadata${query}`,
      options === undefined
        ? undefined
        : {
            cache: "no-store",
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          },
    );
    if (res.status === 404 || res.status === 415 || res.status === 501)
      return undefined;
    if (!res.ok) throw await requestFailure(res);
    return res.json();
  }

  /**
   * One page of library records. Query-first: the SERVER owns filtering
   * and ranking; the cursor is bound to (scope, query, label) and a
   * mismatched reuse is a server-side 400 (surfaces as a throw - restart
   * from page one). Malformed entries are skipped, never surfaced.
   */
  private libraryContext(): DinksterLibraryContext {
    return {
      baseUrl: this.baseUrl,
      project: this.project,
      fetchFn: this.fetchFn,
      docsPages: this.docsPages,
      packLocaleCatalogs: this.packLocaleCatalogs,
      principalSignal: this.principalRequests.signal,
    };
  }

  listLibrary(req: {
    readonly scope: string;
    readonly query?: string;
    readonly label?: string;
    readonly mediaType?: string;
    readonly project?: string;
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<LibraryPage> {
    return listLibraryApi(this.libraryContext(), req);
  }

  listTemplates(
    req: {
      readonly q?: string;
      readonly tag?: string;
      readonly pack?: string;
      readonly limit?: number;
      readonly cursor?: string;
    } = {},
  ): Promise<TemplatePage> {
    return listTemplatesApi(this.libraryContext(), req);
  }

  fetchBlueprintBody(
    packId: string,
    blueprintId: string,
    expectedDigest?: string,
  ): Promise<WorkflowDocument | undefined> {
    return fetchBlueprintBodyApi(this.libraryContext(), packId, blueprintId, expectedDigest);
  }

  fetchPackIcon(packId: string, signal: AbortSignal): Promise<Blob> {
    return fetchPackMediaApi(this.libraryContext(), `/api/packs/${encodeURIComponent(packId)}/icon`, signal);
  }

  fetchTemplateThumbnail(packId: string, templateId: string, signal: AbortSignal): Promise<Blob> {
    return fetchPackMediaApi(
      this.libraryContext(),
      `/api/packs/${encodeURIComponent(packId)}/templates/${encodeURIComponent(templateId)}/thumbnail`,
      signal,
    );
  }

  fetchDocsAsset(packId: string, digest: string, signal: AbortSignal): Promise<Blob> {
    return fetchPackMediaApi(
      this.libraryContext(),
      `/api/packs/${encodeURIComponent(packId)}/docs/assets/${encodeURIComponent(digest)}`,
      signal,
    );
  }

  fetchTemplateBody(packId: string, templateId: string): Promise<WorkflowDocument | undefined> {
    return fetchTemplateBodyApi(this.libraryContext(), packId, templateId);
  }

  listDocs(
    req: {
      readonly q?: string;
      readonly kind?: "node" | "guide";
      readonly pack?: string;
      readonly id?: string;
      readonly limit?: number;
      readonly cursor?: string;
    } = {},
  ): Promise<DocsPage> {
    return listDocsApi(this.libraryContext(), req);
  }

  fetchDocsPage(packId: string, digest: string): Promise<string | undefined> {
    return fetchDocsPageApi(this.libraryContext(), packId, digest);
  }

  fetchPackLocaleCatalog(packId: string, digest: string): Promise<unknown | undefined> {
    return fetchPackLocaleCatalogApi(this.libraryContext(), packId, digest);
  }

  /** Browser-safe URL for a descriptor-validated immutable docs asset. */
  docsAssetUrl(packId: string, digest: string): string {
    return `${this.baseUrl}/api/packs/${encodeURIComponent(packId)}/docs/assets/${encodeURIComponent(digest)}`;
  }

  async activeEnvironment(
    signal?: AbortSignal,
  ): Promise<{ readonly id: string; readonly snapshot: string } | null> {
    const res = await this.fetchFn(`${this.baseUrl}/api/environment`, {
      cache: "no-store",
      ...(signal === undefined ? {} : { signal }),
    });
    if (!res.ok) throw await requestFailure(res);
    const payload: unknown = await res.json();
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    )
      throw new Error("Malformed active environment");
    const value = (payload as Record<string, unknown>)["environment"];
    if (value === null) return null;
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new Error("Malformed active environment");
    const row = value as Record<string, unknown>;
    if (
      typeof row["id"] !== "string" ||
      !/^[0-9a-f]{32}$/.test(row["id"]) ||
      typeof row["snapshot"] !== "string" ||
      !/^[1-9][0-9]*$/.test(row["snapshot"])
    )
      throw new Error("Malformed active environment");
    return { id: row["id"], snapshot: row["snapshot"] };
  }

  get projectsEtag(): string | undefined {
    return this.lastProjectsEtag;
  }

  projectEtag(id: string): string | undefined {
    return this.projectEtags.get(id);
  }

  /** One page of live projects. */
  async listProjects(
    cursor?: string,
    signal?: AbortSignal,
    options?: { readonly ifNoneMatch?: string | undefined },
  ): Promise<{
    readonly items: readonly LibraryProject[];
    readonly cursor: string | null;
    readonly notModified?: boolean;
  }> {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor !== undefined) query.set("cursor", cursor);
    const conditional =
      cursor === undefined && options?.ifNoneMatch !== undefined;
    const res = await this.fetchFn(`${this.baseUrl}/api/projects?${query}`, {
      ...(conditional
        ? { headers: { "If-None-Match": options.ifNoneMatch! } }
        : { cache: "no-store" as const }),
      ...(signal === undefined ? {} : { signal }),
    });
    if (conditional && res.status === 304) {
      this.lastProjectsEtag =
        res.headers.get("etag") ??
        options?.ifNoneMatch ??
        this.lastProjectsEtag;
      return { items: [], cursor: null, notModified: true };
    }
    if (!res.ok) throw await requestFailure(res);
    if (cursor === undefined) {
      this.lastProjectsEtag = res.headers.get("etag") ?? undefined;
    }
    const payload = (await res.json()) as Record<string, unknown> | null;
    if (
      !payload ||
      !Array.isArray(payload["items"]) ||
      !(
        payload["cursor"] === null ||
        (typeof payload["cursor"] === "string" && payload["cursor"].length > 0)
      )
    ) {
      throw new Error("Malformed library project page");
    }
    return {
      items: payload["items"].map(decodeLibraryProject),
      cursor: payload["cursor"] as string | null,
    };
  }

  /** Registration is idempotent: the library's existing record wins. */
  async registerProject(
    id: string,
    name: string,
    creation: ProjectCreation = {},
    signal?: AbortSignal,
  ): Promise<LibraryProject> {
    const res = await this.fetchFn(`${this.baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, name, ...creation }),
      ...(signal === undefined ? {} : { signal }),
    });
    if (res.status === 503) {
      const gate = parseEngineNotReady(
        await res
          .clone()
          .json()
          .catch(() => undefined),
      );
      if (gate) throw new EngineNotReadyError(gate.state);
    }
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as { project?: unknown } | null;
    const project = decodeLibraryProject(payload?.project);
    if (project.id !== id) throw new Error("Library returned another project");
    return project;
  }

  async getProject(
    id: string,
    signal?: AbortSignal,
    options?: {
      readonly ifNoneMatch?: string | undefined;
      readonly cached?: LibraryProject | undefined;
    },
  ): Promise<LibraryProject> {
    const conditional =
      options?.ifNoneMatch !== undefined && options.cached !== undefined;
    const res = await this.fetchFn(
      `${this.baseUrl}/api/projects/${encodeURIComponent(id)}`,
      {
        ...(conditional
          ? { headers: { "If-None-Match": options.ifNoneMatch! } }
          : { cache: "no-store" as const }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (conditional && res.status === 304) {
      const etag = res.headers.get("etag") ?? options.ifNoneMatch;
      if (etag !== undefined) this.projectEtags.set(id, etag);
      return options.cached!;
    }
    if (!res.ok) throw await requestFailure(res);
    const etag = res.headers.get("etag") ?? undefined;
    const payload = (await res.json()) as { project?: unknown } | null;
    if (payload?.project === null)
      throw new RequestFailure(
        "GET",
        `/api/projects/${encodeURIComponent(id)}`,
        404,
        "Project is unavailable",
      );
    const project = decodeLibraryProject(payload?.project);
    if (project.id !== id) throw new Error("Library returned another project");
    if (project.deleted) throw new Error("Project is unavailable");
    if (etag !== undefined) this.projectEtags.set(id, etag);
    else this.projectEtags.delete(id);
    return project;
  }

  /** `GET /api/projects/{id}/usage` returning project output counts and byte totals. */
  async fetchProjectUsage(
    id: string,
    signal?: AbortSignal,
  ): Promise<{ readonly outputs: number; readonly bytes: number } | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/projects/${encodeURIComponent(id)}/usage`,
      { cache: "no-store", ...(signal === undefined ? {} : { signal }) },
    );
    if (!res.ok) throw await requestFailure(res);
    const body = (await res.json()) as {
      outputs?: unknown;
      bytes?: unknown;
    };
    return typeof body.outputs === "number" && typeof body.bytes === "number"
      ? { outputs: body.outputs, bytes: body.bytes }
      : undefined;
  }

  async projectNeeds(id: string, signal?: AbortSignal): Promise<ProjectNeeds> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/projects/${encodeURIComponent(id)}/needs`,
      { cache: "no-store", ...(signal === undefined ? {} : { signal }) },
    );
    if (!res.ok) throw await requestFailure(res);
    const invalid = () => new Error("Malformed project needs");
    const raw: unknown = await res.json();
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw invalid();
    const body = raw as Record<string, unknown>;
    if (
      !Array.isArray(body["packs"]) ||
      !Array.isArray(body["extra"]) ||
      !body["extra"].every(
        (pack) => typeof pack === "string" && pack.length > 0,
      ) ||
      !Array.isArray(body["unknown"])
    )
      throw invalid();
    const readPacks = (rows: unknown): ProjectNeeds["packs"] => {
      if (!Array.isArray(rows)) throw invalid();
      return rows.map((raw: unknown) => {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw))
          throw invalid();
        const pack = raw as Record<string, unknown>;
        if (
          typeof pack["pack"] !== "string" ||
          pack["pack"].length === 0 ||
          !(
            pack["version"] === null ||
            (typeof pack["version"] === "string" && pack["version"].length > 0)
          )
        )
          throw invalid();
        return {
          pack: pack["pack"],
          version: pack["version"] as string | null,
        };
      });
    };
    const packs = readPacks(body["packs"]);
    const installed =
      body["installed"] === undefined
        ? undefined
        : readPacks(body["installed"]);
    if (
      installed !== undefined &&
      new Set(installed.map(({ pack }) => pack)).size !== installed.length
    )
      throw invalid();
    const unknown = body["unknown"].map((raw: unknown) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        throw invalid();
      const record = raw as Record<string, unknown>;
      if (
        typeof record["scope"] !== "string" ||
        record["scope"].length === 0 ||
        typeof record["id"] !== "string" ||
        record["id"].length === 0
      )
        throw invalid();
      return { scope: record["scope"], id: record["id"] };
    });
    for (const field of ["canWrite", "hasInstalledNodes"]) {
      if (body[field] !== undefined && typeof body[field] !== "boolean")
        throw invalid();
    }
    return {
      packs,
      ...(installed === undefined ? {} : { installed }),
      extra: body["extra"] as string[],
      unknown,
      ...(body["canWrite"] === undefined
        ? {}
        : { canWrite: body["canWrite"] as boolean }),
      ...(body["hasInstalledNodes"] === undefined
        ? {}
        : { hasInstalledNodes: body["hasInstalledNodes"] as boolean }),
    };
  }

  private acceptAccountStatus(
    payload: unknown,
    generation: number,
  ): AccountStatus {
    if (generation !== this.accountRequestGeneration)
      throw new DOMException("Account request superseded", "AbortError");
    const status = decodeAccountStatus(payload);
    // The first status identifies the current account; it does not change it.
    if (this.principalRevision === undefined)
      this.principalRevision = status.principalRevision;
    if (
      status.principalRevision !== undefined &&
      status.principalRevision !== this.principalRevision
    ) {
      const reconnect = this.status.get() !== "disconnected";
      this.principalRevision = status.principalRevision;
      const previousRequests = this.principalRequests;
      this.principalRequests = new AbortController();
      previousRequests.abort(new DOMException("Account changed", "AbortError"));
      this.cancelLocalUpload();
      this.localUploadSession = undefined;
      this.valuesClient = undefined;
      this.mountErrors.set(undefined);
      this.invalidateExtensionSnapshotPair();
      this.registry = undefined;
      this.docsPages.clear();
      this.packLocaleCatalogs.clear();
      this.seenLiveJobs.clear();
      this.runLogBackfills.clear();
      this.runLogCursors.clear();
      this.normalizer.reset();
      this.lastMountSettingsEtag = undefined;
      this.lastMountLocationsEtag = undefined;
      this.lastModelSettingsEtag = undefined;
      this.invalidateMountSettings();
      this.principalChanges.update((value) => value + 1);
      this.socket.disconnect();
      if (reconnect) this.socket.connect();
    }
    return status;
  }

  async accountStatus(signal?: AbortSignal): Promise<AccountStatus> {
    const generation = ++this.accountRequestGeneration;
    return this.acceptAccountStatus(
      await this.accountRequest("GET", "/api/account", signal),
      generation,
    );
  }

  /** Starts native sign-in; the browser on the engine's machine opens `authorizationUrl`. */
  async startAccountSignIn(
    signal?: AbortSignal,
  ): Promise<AccountStatus & { readonly authorizationUrl: string }> {
    const generation = ++this.accountRequestGeneration;
    const payload = (await this.accountRequest(
      "POST",
      "/api/account/sign-in",
      signal,
    )) as Record<string, unknown> | null;
    const url = payload?.["authorizationUrl"];
    if (typeof url !== "string" || !/^https?:\/\//.test(url))
      throw new Error("Malformed account sign-in");
    return {
      ...this.acceptAccountStatus(payload, generation),
      authorizationUrl: url,
    };
  }

  async cancelAccountSignIn(signal?: AbortSignal): Promise<AccountStatus> {
    const generation = ++this.accountRequestGeneration;
    return this.acceptAccountStatus(
      await this.accountRequest("DELETE", "/api/account/sign-in", signal),
      generation,
    );
  }

  /**
   * The single-use code a machine sign-in's browser page may ask for. Read
   * only when the person says the page asks for it; status never carries it.
   */
  async accountSignInCode(signal?: AbortSignal): Promise<string> {
    const payload = (await this.accountRequest(
      "POST",
      "/api/account/sign-in/code",
      signal,
    )) as Record<string, unknown> | null;
    const code = payload?.["code"];
    if (typeof code !== "string" || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(code))
      throw new Error("Malformed account sign-in code");
    return code;
  }

  async signOutAccount(signal?: AbortSignal): Promise<AccountStatus> {
    const generation = ++this.accountRequestGeneration;
    return this.acceptAccountStatus(
      await this.accountRequest("POST", "/api/account/sign-out", signal),
      generation,
    );
  }

  async accountProjects(signal?: AbortSignal): Promise<AccountProjectChoices> {
    const raw = await this.accountRequest(
      "GET",
      "/api/account/projects",
      signal,
    );
    const invalid = () => new Error("Malformed account project choices");
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw invalid();
    const row = raw as Record<string, unknown>;
    if (
      typeof row["issuer"] !== "string" ||
      !/^https?:\/\/[^\s]+$/.test(row["issuer"]) ||
      !Array.isArray(row["projects"])
    )
      throw invalid();
    const projects = row["projects"].map((raw: unknown) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        throw invalid();
      const project = raw as Record<string, unknown>;
      if (
        typeof project["id"] !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          project["id"],
        ) ||
        !(
          project["displayName"] === null ||
          (typeof project["displayName"] === "string" &&
            project["displayName"].trim().length > 0)
        )
      )
        throw invalid();
      return { id: project["id"], displayName: project["displayName"] };
    });
    return { issuer: row["issuer"], projects };
  }

  async setProjectAccountLink(
    id: string,
    accountProject: string | null,
    revision: number,
    signal?: AbortSignal,
  ): Promise<LibraryProject> {
    const payload = (await this.accountRequest(
      "PUT",
      `/api/account/projects/${encodeURIComponent(id)}`,
      signal,
      { revision, accountProject },
    )) as { project?: unknown } | null;
    const project = decodeLibraryProject(payload?.project);
    if (project.id !== id) throw new Error("Library returned another project");
    if (project.deleted) throw new Error("Project is unavailable");
    if (
      project.accountProject === undefined ||
      (accountProject === null
        ? project.accountProject !== null
        : project.accountProject?.id !== accountProject)
    ) {
      throw new Error("Library returned another account link");
    }
    return project;
  }

  private async accountRequest(
    method: "GET" | "POST" | "DELETE" | "PUT",
    path: string,
    signal?: AbortSignal,
    body: Readonly<Record<string, unknown>> = {},
  ): Promise<unknown> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      cache: "no-store",
      ...(method === "POST" || method === "PUT"
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
      ...(signal === undefined ? {} : { signal }),
    });
    if (!res.ok) throw await requestFailure(res);
    return (await res.json().catch(() => undefined)) as unknown;
  }

  renameProject(
    id: string,
    name: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<LibraryProject> {
    return this.patchProject(id, revision, { name }, signal);
  }

  async projectRemoval(
    id: string,
    signal?: AbortSignal,
  ): Promise<ProjectRemoval> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/projects/${encodeURIComponent(id)}/removal`,
      {
        cache: "no-store",
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const raw: unknown = await res.json();
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new Error("Malformed project removal preview");
    const row = raw as Record<string, unknown>;
    const project = decodeLibraryProject(row["project"]);
    if (
      project.id !== id ||
      project.deleted ||
      ![
        "workflows",
        "history",
        "runs",
        "folderRevision",
        "projectFoldersRevision",
      ].every(
        (key) => Number.isSafeInteger(row[key]) && Number(row[key]) >= 0,
      ) ||
      !Array.isArray(row["folders"])
    )
      throw new Error("Malformed project removal preview");
    const folders = row["folders"].map(decodeRemovalFolder);
    if (folders.some((folder) => typeof folder.canDelete !== "boolean"))
      throw new Error("Malformed project removal preview");
    return { ...row, project, folders } as unknown as ProjectRemoval;
  }

  /** Permanently removes the project. Files stay unless the reviewed folder revisions are supplied. */
  async deleteProject(
    id: string,
    revision: number,
    folders?: Pick<ProjectRemoval, "folderRevision" | "projectFoldersRevision">,
    signal?: AbortSignal,
  ): Promise<ProjectDeletion> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/projects/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision,
          ...(folders
            ? {
                deleteFolders: true,
                folderRevision: folders.folderRevision,
                projectFoldersRevision: folders.projectFoldersRevision,
              }
            : {}),
        }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (res.status === 409)
      throw new Error("Project changed elsewhere. Refresh before deleting.");
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as ProjectDeletion | null;
    if (
      !payload ||
      payload.deleted !== true ||
      (payload.folders !== undefined &&
        (!Array.isArray(payload.folders) ||
          payload.folders.some(
            (folder) =>
              !folder ||
              typeof folder.id !== "string" ||
              typeof folder.path !== "string" ||
              typeof folder.removed !== "boolean" ||
              !Number.isSafeInteger(folder.remainingFiles) ||
              folder.remainingFiles < 0,
          )))
    )
      throw new Error("Library did not delete the project");
    return payload;
  }

  setProjectExtraPacks(
    id: string,
    extra: readonly string[],
    revision: number,
    signal?: AbortSignal,
  ): Promise<LibraryProject> {
    return this.patchProject(id, revision, { packs: { extra } }, signal);
  }

  enableAllInstalledProjectPacks(
    id: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<LibraryProject> {
    return this.patchProject(
      id,
      revision,
      { packs: { extra: [], allInstalled: true } },
      signal,
    );
  }

  private async patchProject(
    id: string,
    revision: number,
    patch: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<LibraryProject> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/projects/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision, patch }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (res.status === 409) {
      const failure: unknown = await res.json().catch(() => undefined);
      const reason =
        typeof failure === "object" && failure !== null && "error" in failure
          ? failure.error
          : undefined;
      throw new ProjectRevisionConflictError(
        `Project changed elsewhere. Refresh before saving.${typeof reason === "string" ? ` ${reason}` : ""}`,
      );
    }
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as { project?: unknown } | null;
    const project = decodeLibraryProject(payload?.project);
    if (project.id !== id) throw new Error("Library returned another project");
    return project;
  }


  getLibraryRecord(id: string, scope: string): Promise<LibraryRecord | undefined> {
    return getLibraryRecordApi(this.libraryContext(), id, scope);
  }

  createLibraryRecord(args: {
    readonly scope: string;
    readonly name: string;
    readonly digest: string;
    readonly mediaType: string;
    readonly labels?: readonly string[];
    readonly folder?: string;
    readonly project?: string;
  }): Promise<LibraryRecord> {
    return createLibraryRecordApi(this.libraryContext(), args);
  }

  patchLibraryRecord(
    id: string,
    patch: {
      readonly scope: string;
      readonly revision: number;
      readonly name?: string;
      readonly digest?: string;
      readonly mediaType?: string;
      readonly labels?: readonly string[];
      readonly folder?: string;
    },
  ): Promise<{ ok: true; record: LibraryRecord } | { ok: false; conflict: boolean }> {
    return patchLibraryRecordApi(this.libraryContext(), id, patch);
  }

  deleteLibraryRecord(id: string, scope: string): Promise<boolean> {
    return deleteLibraryRecordApi(this.libraryContext(), id, scope);
  }

  listHistory(req: {
    readonly scope: string;
    readonly clientId?: string;
    readonly sourceDocument?: string;
    readonly state?: string;
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<HistoryPage> {
    return listHistoryApi(this.libraryContext(), req);
  }

  getHistoryRun(runId: string, scope: string): Promise<HistoryRunRecord | undefined> {
    return getHistoryRunApi(this.libraryContext(), runId, scope);
  }

  deleteHistoryRun(runId: string, scope: string): Promise<boolean> {
    return deleteHistoryRunApi(this.libraryContext(), runId, scope);
  }

  clearHistory(req: {
    readonly scope: string;
    readonly clientId?: string;
    readonly sourceDocument?: string;
    readonly state?: string;
    readonly before?: number;
  }): Promise<number> {
    return clearHistoryApi(this.libraryContext(), req);
  }

  // -- Value peeks (GET /api/values) -----------------------------------------

  /**
   * Client for retrieving a completed job's output values and renditions
   * (jobId = ExecutionRef.prompt; nodeId is the runtime id from events).
   */
  values(): DinksterValuesClient {
    this.valuesClient ??= new DinksterValuesClient({
      baseUrl: this.baseUrl,
      clientId: this.clientId,
      fetchFn: this.fetchFn,
      lifetime: this.principalRequests.signal,
    });
    return this.valuesClient;
  }

  /** Values keep the selected history record's original client identity. */
  historyValues(run: HistoryRunRecord): DinksterValuesClient {
    return new DinksterValuesClient({
      baseUrl: this.baseUrl,
      clientId: run.clientId,
      fetchFn: this.fetchFn,
      lifetime: this.principalRequests.signal,
    });
  }

  // -- WebSocket -----------------------------------------------------------------

  connect(): void {
    this.socket.connect();
  }

  disconnect(): void {
    this.valuesClient = undefined;
    this.localUploadWasConnected = false;
    this.cancelLocalUpload();
    this.socket.disconnect();
  }

  /** See ReconnectingSocket.simulateConnectionLoss. */
  simulateConnectionLoss(): void {
    this.socket.simulateConnectionLoss();
  }

  /** Feed one raw WS message through the normalizer (used by tests/replays too). */
  ingest(raw: DinksterRawMessage): void {
    this.emitRaw(raw, true);
  }

  private handleWsData(data: unknown): void {
    if (typeof data === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        this.reportProtocolError("malformed JSON WebSocket frame");
        return;
      }
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof (parsed as { type?: unknown }).type === "string"
      ) {
        if ((parsed as { type: string }).type === "memory_status") {
          const { type: _type, ...status } = parsed as {
            type: string;
          } & MemoryStatus;
          const decoded = decodeMemoryStatus(status);
          if (decoded === undefined) {
            this.reportProtocolError("malformed memory_status event");
            return;
          }
          for (const listener of [...this.memoryListeners]) listener(decoded);
          return;
        }
        this.ingest(parsed as DinksterRawMessage);
        return;
      }
      this.reportProtocolError("malformed WebSocket envelope");
      return;
    }
    // Binary frames are self-describing (length-prefixed header + blob); the
    // normalizer decodes them whole - never pair with a preceding text frame.
    // An undecodable frame is a protocol error, not a silent no-op.
    if (data instanceof ArrayBuffer) {
      if (decodeDinksterBinaryFrame(data) === undefined) {
        this.reportProtocolError("malformed binary WebSocket frame");
        return;
      }
      this.ingest(data);
    } else this.reportProtocolError("unsupported WebSocket frame");
  }

  private reportProtocolError(message: string): void {
    if (this.protocolErrors++ < 10)
      console.warn(`[${this.id}] protocol error: ${message}`);
  }
}

function regionSourceKeys(
  graph: DinksterGraphWire | undefined,
  runtimeId: string,
): { readonly exact?: string; readonly enclosingRegion?: string } {
  if (graph === undefined || !runtimeId.includes("/")) return {};
  const segments = runtimeId.split("/");
  if (segments.some((segment) => segment.length === 0)) return {};
  let scope = graph;
  let enclosingRegion: string | undefined;
  for (let index = 0; index < segments.length; index += 1) {
    const entry = scope.nodes[segments[index]!];
    if (entry === undefined) return {};
    const exact = segments.slice(0, index + 1).join(".");
    if (index === segments.length - 1) {
      return {
        exact,
        ...(enclosingRegion === undefined ? {} : { enclosingRegion }),
      };
    }
    if (!("region" in entry)) return {};
    enclosingRegion = exact;
    scope = entry.region.body;
  }
  return {};
}

/** Map a POST /api/jobs rejection body to diagnostics. */
async function rejectionDetails(
  res: Response,
  artifact: CompileArtifact,
): Promise<{
  diagnostics: readonly Diagnostic[];
  assetsMissing?: AssetsMissingRejection;
}> {
  let payload: Record<string, unknown> | undefined;
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = undefined;
  }
  if (
    res.status === 409 &&
    payload?.["error"] === "model-license-required" &&
    Array.isArray(payload["models"])
  ) {
    return {
      diagnostics: payload["models"].map((raw) => {
        const decision = decodeModelLicenseDecision(raw);
        const category = {
          commercial: "Commercial use allowed",
          "non-commercial": "Non-commercial only",
          unknown: "Unknown",
        }[decision.category];
        return diag(
          "error",
          "validation",
          "submit.modelLicenseRequired",
          `${decision.name ?? "This model"} cannot be used. Its license is ${category}, which is set to Refuse in Model license rules.`,
        );
      }),
    };
  }
  const assetsMissing =
    res.status === 409 ? parseAssetsMissingRejection(payload) : undefined;
  if (assetsMissing !== undefined && assetsMissing.assets.length > 0) {
    const lines = assetsMissing.assets.map((asset) => {
      const digest = asset.digest.includes(":")
        ? asset.digest.split(":", 2)[1]!
        : asset.digest;
      const sourceNote =
        asset.packagedFrom !== undefined && asset.packagedFrom.length > 0
          ? ` - ships with pack ${asset.packagedFrom.join(", ")}`
          : asset.fetchable && asset.sources.length > 0
            ? ` - ${asset.sources.length} known download source${asset.sources.length === 1 ? "" : "s"}`
            : "";
      const details = [digest.slice(0, 12), asset.status, asset.kind]
        .filter(Boolean)
        .join(", ");
      return `${asset.name} (${details})${sourceNote}`;
    });
    return {
      assetsMissing,
      diagnostics: [
        diag(
          "error",
          "validation",
          "submit.assetsMissing",
          `job not queued because required assets are unavailable:\n${lines.map((line) => `- ${line}`).join("\n")}`,
          { data: { assets: assetsMissing.assets } },
        ),
      ],
    };
  }
  // Preserve source anchors while planning names separately from exact assets.
  const nameRefusals =
    res.status === 409 &&
    payload?.["error"] === "assets-missing" &&
    Array.isArray(payload["assets"])
      ? payload["assets"].flatMap((raw: unknown) => {
          if (typeof raw !== "object" || raw === null) return [];
          const asset = raw as Record<string, unknown>;
          if (
            typeof asset["name"] !== "string" ||
            typeof asset["kind"] !== "string" ||
            asset["digest"] !== undefined
          )
            return [];
          return [
            {
              code: "asset.nameUnavailable",
              message: `Required asset '${asset["name"]}' (${asset["kind"]}) is unavailable through a mounted folder. Grant the folder containing the original file or select an available source.`,
              remedy: `Grant a mounted folder containing '${asset["name"]}' (${asset["kind"]}) or select an available source.`,
              nodeId: asset["nodeId"],
              inputId: asset["inputId"],
            },
          ];
        })
      : [];
  // A refusal over secrets names the node and input of each secret it refused.
  const secretRefusals =
    res.status === 409 &&
    payload?.["error"] === "secrets-not-ready" &&
    Array.isArray(payload["problems"])
      ? payload["problems"]
      : [];
  // Structured diagnostics (validation-shaped errors), anchored via provenance.
  const rawDiags =
    nameRefusals.length > 0
      ? nameRefusals
      : secretRefusals.length > 0
        ? secretRefusals
        : payload?.["diagnostics"];
  if (Array.isArray(rawDiags) && rawDiags.length > 0) {
    return {
      ...(assetsMissing === undefined ? {} : { assetsMissing }),
      diagnostics: rawDiags.map((d) => {
        const entry = (typeof d === "object" && d !== null ? d : {}) as Record<
          string,
          unknown
        >;
        const runtimeId =
          typeof entry["nodeId"] === "string" ? entry["nodeId"] : undefined;
        // Consumer-side input id the diagnostic anchors to (a link is addressed
        // as (nodeId, inputId) - the native wire has no link ids).
        const inputId =
          typeof entry["inputId"] === "string" ? entry["inputId"] : undefined;
        const sourceKeys =
          runtimeId === undefined
            ? {}
            : regionSourceKeys(artifact.dinksterGraph, runtimeId);
        const provenanceKey =
          runtimeId === undefined
            ? undefined
            : artifact.provenance.toSource[runtimeId] !== undefined
              ? runtimeId
              : sourceKeys.exact !== undefined &&
                  artifact.provenance.toSource[sourceKeys.exact] !== undefined
                ? sourceKeys.exact
                : sourceKeys.enclosingRegion;
        const occKey =
          provenanceKey === undefined
            ? undefined
            : artifact.provenance.toSource[provenanceKey];
        const occurrence =
          occKey === undefined ? undefined : parseOccurrenceKey(occKey);
        const port =
          provenanceKey === undefined || inputId === undefined
            ? undefined
            : artifact.provenance.inputSources?.[provenanceKey]?.[inputId];
        const data = {
          ...(runtimeId !== undefined ? { runtimeId } : {}),
          ...(inputId !== undefined ? { inputId } : {}),
          ...(typeof entry["nodeType"] === "string"
            ? { nodeType: entry["nodeType"] }
            : {}),
          ...(typeof entry["title"] === "string"
            ? { title: entry["title"] }
            : {}),
          ...(typeof entry["capability"] === "string"
            ? { capability: entry["capability"] }
            : {}),
          ...(typeof entry["remedy"] === "string"
            ? { remedy: entry["remedy"] }
            : {}),
          ...(typeof entry["machine"] === "string"
            ? { machine: entry["machine"] }
            : {}),
          ...(typeof entry["action"] === "string"
            ? { action: entry["action"] }
            : {}),
        };
        return diag(
          entry["severity"] === "warning" ? "warning" : "error",
          "validation",
          `validation.${typeof entry["code"] === "string" ? entry["code"] : "unknown"}`,
          typeof entry["message"] === "string"
            ? entry["message"]
            : "job rejected",
          {
            ...(occurrence !== undefined
              ? {
                  anchor: {
                    occurrence,
                    ...(port === undefined ? {} : { port }),
                  },
                }
              : {}),
            ...(Object.keys(data).length > 0 ? { data } : {}),
          },
        );
      }),
    };
  }
  const message =
    typeof payload?.["message"] === "string"
      ? payload["message"]
      : typeof payload?.["error"] === "string"
        ? payload["error"]
        : undefined;
  const problem = responseDiagnostic(res.status, payload, "submit");
  return {
    diagnostics: [message === undefined ? problem : { ...problem, message }],
  };
}

