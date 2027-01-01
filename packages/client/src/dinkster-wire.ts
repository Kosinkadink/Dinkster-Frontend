import {
  credentialFetch,
  type CollabCredentials,
  type Delegation,
  type MintDelegation,
} from "./credentials.js";
import { requestWithDeadline } from "./request-deadline.js";
import { registryFetch } from "./registry-fetch.js";
import { routeLabel } from "./http-endpoint.js";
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
  type DinksterNodeEntryWire,
  nativeNodeEntry,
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
import { createLookupClient, type LookupClient } from "./lookups.js";
import {
  parseResultAssetOffer,
  type ResultAssetOffer,
} from "./result-asset-offer.js";


/** Only additions preserve existing byte authority; unknown changes must retire held answers. */
export function classifyLibraryChange(
  kinds: readonly string[] | undefined,
): "view" | "additions" | "authority" {
  if (kinds === undefined || kinds.length === 0) return "authority";
  const view = new Set([
    "project",
    "record",
    "workflow",
    "history",
    "acquisition-receipt",
    "provenance",
    "derivation",
    "dependencies",
    "policy",
  ]);
  const files = kinds.filter((kind) => !view.has(kind));
  if (files.length === 0) return "view";
  return files.every((kind) => kind === "grant" || kind === "observation")
    ? "additions"
    : "authority";
}

/** Existing /api/nodes capability flag for the placement submission sidecar. */
export const DINKSTER_GRAPH_FEATURE_PLACEMENT = "placement";

// ---------------------------------------------------------------------------
// Prompt -> native graph wire
// ---------------------------------------------------------------------------

export type PromptToGraphResult =
  | { readonly ok: true; readonly graph: DinksterGraphWire }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/** A V1 link is exactly a [producerId, outputIndex] tuple (compiler output). */
const asLinkTuple = (v: unknown): readonly [string, number] | undefined =>
  Array.isArray(v) &&
  v.length === 2 &&
  typeof v[0] === "string" &&
  typeof v[1] === "number"
    ? (v as [string, number])
    : undefined;

/**
 * Convert a compiled V1 prompt to the native Dinkster graph wire. Link tuples
 * become {$link: {node, output}} by indexing compiler-owned outputIds; only
 * legacy prompts use the catalog's declared outputs. Choice keys travel in
 * slotVariants, never as inputs.
 */
export function promptToDinksterGraph(
  prompt: Prompt,
  resolve: SchemaResolver,
): PromptToGraphResult {
  const nodes: Record<string, DinksterNodeEntryWire> = {};
  const diagnostics: Diagnostic[] = [];
  const compilerOutputs = new Map<string, readonly string[]>();
  for (const [nodeId, node] of Object.entries(prompt)) {
    if (node.outputIds === undefined) continue;
    const ids: unknown = node.outputIds;
    if (
      !Array.isArray(ids) ||
      Array.from(ids).some(
        (id) => typeof id !== "string" || id.trim().length === 0,
      ) ||
      new Set(ids).size !== ids.length
    ) {
      diagnostics.push(
        diag(
          "error",
          "compile",
          "submit.invalidOutputIds",
          `node '${nodeId}' has malformed compiler outputIds; expected unique non-empty strings`,
        ),
      );
    } else {
      compilerOutputs.set(nodeId, ids);
    }
  }
  if (diagnostics.length > 0) return { ok: false, diagnostics };
  for (const [nodeId, node] of Object.entries(prompt)) {
    const inputs: Record<string, DinksterInputWire> = {};
    for (const [inputId, value] of Object.entries(node.inputs)) {
      const link = asLinkTuple(value);
      if (link === undefined) {
        inputs[inputId] = value;
        continue;
      }
      const [producerId, outputIndex] = link;
      const producer = prompt[producerId];
      const schema = producer ? resolve(producer.class_type) : undefined;
      const outputIds =
        compilerOutputs.get(producerId) ??
        (schema === undefined || producer === undefined
          ? []
          : outputsOf(schema).flatMap((output) => {
              const members = producer.outputMembers?.[output.id];
              return members === undefined
                ? [output.id]
                : members.map((suffix) => `${output.id}.${suffix}`);
            }));
      const outputId =
        Number.isSafeInteger(outputIndex) && outputIndex >= 0
          ? outputIds[outputIndex]
          : undefined;
      if (producer === undefined || outputId === undefined) {
        diagnostics.push(
          diag(
            "error",
            "compile",
            "submit.unresolvedLink",
            producer === undefined
              ? `node '${nodeId}' input '${inputId}' links to missing node '${producerId}'`
              : `${nodeId}.${inputId}: ${producer.class_type} has no output #${outputIndex}`,
          ),
        );
        continue;
      }
      inputs[inputId] = { $link: { node: producerId, output: outputId } };
    }
    nodes[nodeId] = nativeNodeEntry(node, inputs);
  }
  return diagnostics.length > 0
    ? { ok: false, diagnostics }
    : { ok: true, graph: { nodes } };
}

export function expandDynamicPromptsInGraph(
  graph: DinksterGraphWire,
  resolve: SchemaResolver,
  random: () => number = Math.random,
  enabledInputs?: ReadonlySet<string>,
  prefix: readonly string[] = [],
): DinksterGraphWire {
  const nodes = Object.fromEntries(
    Object.entries(graph.nodes).map(([nodeId, entry]) => {
      const runtimeId = [...prefix, nodeId].join(".");
      const expandInputs = (
        inputs: Readonly<Record<string, DinksterInputWire>>,
        dynamicInputs: ReadonlySet<string>,
      ): Record<string, DinksterInputWire> =>
        Object.fromEntries(
          Object.entries(inputs).map(([inputId, value]) => [
            inputId,
            (enabledInputs?.has(`${runtimeId}\u0000${inputId}`) ??
              dynamicInputs.has(inputId)) &&
            typeof value === "string"
              ? expandDynamicPrompt(value, random)
              : value,
          ]),
        );
      if ("region" in entry)
        return [
          nodeId,
          {
            ...entry,
            region: {
              ...entry.region,
              inputs: expandInputs(entry.region.inputs, new Set()),
              body: expandDynamicPromptsInGraph(
                entry.region.body,
                resolve,
                random,
                enabledInputs,
                [...prefix, nodeId],
              ),
            },
          },
        ];
      const schema = resolve(entry.nodeType);
      if (schema === undefined) return [nodeId, entry];
      const dynamicInputs = new Set(
        inputsOf(schema)
          .filter((input) => input.widget?.options["dynamicPrompts"] === true)
          .map((input) => input.id),
      );
      if (dynamicInputs.size === 0 && enabledInputs === undefined)
        return [nodeId, entry];
      const inputs = expandInputs(entry.inputs, dynamicInputs);
      return [nodeId, { ...entry, inputs }];
    }),
  );
  return { ...graph, nodes };
}

export function dynamicPromptInputsForArtifact(
  artifact: CompileArtifact,
): ReadonlySet<string> {
  const enabled = new Set<string>();
  for (const [runtimeId, inputs] of Object.entries(
    artifact.provenance.dynamicPromptInputs ?? {},
  )) {
    for (const input of inputs) enabled.add(`${runtimeId}\u0000${input}`);
  }
  return enabled;
}

/**
 * Execution targets for a submit: explicit partial targets when the scope is
 * partial, otherwise every runtime node whose schema is an output node
 * (Dinkster requires explicit, non-empty targets - there is no "run whatever
 * looks terminal" server heuristic).
 */
export function targetsForArtifact(
  artifact: CompileArtifact,
  resolve: SchemaResolver,
): readonly string[] {
  if (artifact.dinksterTargets !== undefined) return artifact.dinksterTargets;
  if (artifact.partialTargets !== undefined) return artifact.partialTargets;
  return Object.entries(artifact.prompt)
    .filter(([, node]) => resolve(node.class_type)?.isOutputNode === true)
    .map(([id]) => id);
}

// ---------------------------------------------------------------------------
// Diagnostics (GET /api/diagnostics)
// ---------------------------------------------------------------------------

/**
 * Live sampling preview spend for a run (backend PR #407). Defined in
 * @dinkster/core beside the document override fields; re-exported here because
 * this module owns the wire that carries it.
 */
export type { PreviewMode } from "@dinkster/core";

/**
 * One replacement rule the server could not validate against its installed
 * schemas (backend commit 10fd519). Advisory: the rule still ships on the
 * wire and schemas stay loadable; this explains WHY planning against this
 * environment will fail.
 */
export interface ReplacementProblem {
  /** Schema whose wire entry carries the rule. */
  readonly carrier: string;
  /** The rule's predecessor type (rule "from"). */
  readonly from: string;
  readonly caseIndex: number;
  /** The invalid static interface id. */
  readonly ref: string;
  /** Which id namespace was checked. */
  readonly refKind: "input" | "output";
  /** Schema the ref was checked against (predecessor or the case's "to"). */
  readonly target: string;
  /** Full human-readable explanation. */
  readonly message: string;
}

/**
 * One ComfyUI compatibility node the server refused to translate into the
 * native catalog. Advisory: the source node is absent from the catalog, and
 * reason is presentation text rather than a client-side parse contract.
 */
export interface CompatSkip {
  readonly packId: string;
  readonly nodeId: string;
  readonly reason: string;
}

export interface DinksterDiagnostics {
  readonly replacementProblems: readonly ReplacementProblem[];
  readonly compatSkips: readonly CompatSkip[];
  readonly packInferenceUnavailable: readonly PackInferenceUnavailable[];
}

/**
 * A pack whose declared inference entries could not bind: its nodes, routes
 * and events composed normally, but no native sampling worker was live at
 * composition, so plan-time use of its sampler/scheduler ids is refused at
 * composition time (the server's inference.worker-required doctor finding).
 * Decoded from /api/diagnostics' packInferenceUnavailable list; each row names
 * its pack in its own ``packId`` field.
 */
export interface PackInferenceUnavailable {
  readonly pack: string;
  readonly reason: string;
  readonly entry?: string;
  readonly worker?: string;
  readonly providers: readonly {
    readonly registry: string;
    readonly id: string;
  }[];
}

export function emptyDiagnostics(): DinksterDiagnostics {
  return {
    replacementProblems: [],
    compatSkips: [],
    packInferenceUnavailable: [],
  };
}

export function readUnavailableInference(
  value: unknown,
): Omit<PackInferenceUnavailable, "pack"> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record["reason"] !== "string") return undefined;
  if (record["entry"] !== undefined && typeof record["entry"] !== "string")
    return undefined;
  if (record["worker"] !== undefined && typeof record["worker"] !== "string")
    return undefined;
  const providers = record["providers"];
  if (!Array.isArray(providers)) return undefined;
  const readable = providers.every((provider) => {
    if (
      typeof provider !== "object" ||
      provider === null ||
      Array.isArray(provider)
    )
      return false;
    const row = provider as Record<string, unknown>;
    return typeof row["registry"] === "string" && typeof row["id"] === "string";
  });
  if (!readable) return undefined;
  return {
    reason: record["reason"],
    ...(typeof record["entry"] === "string" ? { entry: record["entry"] } : {}),
    ...(typeof record["worker"] === "string"
      ? { worker: record["worker"] }
      : {}),
    providers: providers.map((provider) => {
      const row = provider as { registry: string; id: string };
      return { registry: row.registry, id: row.id };
    }),
  };
}

/** One process-lifetime pack failure retained by GET /api/composition. */
export interface DinksterPackFailure {
  readonly pack: string;
  readonly error: string;
}

export type RuntimeSettingSource =
  | "cli"
  | "persisted"
  | "config"
  | "default"
  | "runtime";
export type RuntimeSettingMutability = "live" | "on-worker-restart";

export interface RuntimeSettingSection {
  readonly value: unknown;
  readonly default?: unknown;
  readonly source: RuntimeSettingSource;
  readonly mutability: RuntimeSettingMutability;
  readonly writable: boolean;
  readonly persistence: {
    readonly available: boolean;
    readonly persisted: boolean;
  };
}

export interface RuntimeSettings {
  readonly features?: {
    readonly templates?: { readonly enabled: boolean };
  };
  readonly categories: {
    readonly granted: readonly string[];
    readonly available: readonly string[];
  };
  readonly settings: Readonly<Record<string, RuntimeSettingSection>>;
}

export type SecretScope = "account" | "deployment";

/** Authorized presence only; credential values never come back from the host. */
export interface SecretPresence {
  readonly name: string;
  readonly set: boolean;
  readonly source: SecretScope | null;
  readonly fallback: boolean;
  /** Only the authenticated host decides whether this caller can set deployment values. */
  readonly canManageDeployment: boolean;
}

export interface PackSettingSchema {
  readonly type: "string" | "integer" | "number" | "boolean";
  readonly title: string;
  readonly description?: string;
  readonly default: string | number | boolean;
  readonly enum?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly multipleOf?: number;
}

export interface PackSettings {
  readonly packId: string;
  readonly displayName: string;
  readonly schema: {
    readonly type: "object";
    readonly additionalProperties: false;
    readonly properties: Readonly<Record<string, PackSettingSchema>>;
    readonly required: readonly string[];
  };
  readonly values: Readonly<Record<string, string | number | boolean>>;
}

function validPackSettingValue(
  field: PackSettingSchema,
  value: unknown,
): value is string | number | boolean {
  if (field.type === "string")
    return (
      typeof value === "string" &&
      (field.enum === undefined || field.enum.includes(value))
    );
  if (field.type === "boolean") return typeof value === "boolean";
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    (field.type === "integer" && !Number.isSafeInteger(value))
  )
    return false;
  return (
    (field.minimum === undefined || value >= field.minimum) &&
    (field.maximum === undefined || value <= field.maximum) &&
    (field.multipleOf === undefined ||
      Math.abs(
        value / field.multipleOf - Math.round(value / field.multipleOf),
      ) <= 1e-12)
  );
}

export function decodePackSettings(raw: unknown): PackSettings | undefined {
  if (
    !record(raw) ||
    !exactKeys(raw, ["packId", "displayName", "schema", "values"]) ||
    typeof raw["packId"] !== "string" ||
    raw["packId"] === "" ||
    typeof raw["displayName"] !== "string" ||
    raw["displayName"] === "" ||
    !record(raw["schema"]) ||
    !record(raw["values"])
  )
    return undefined;
  const schema = raw["schema"];
  if (
    !exactKeys(schema, [
      "type",
      "additionalProperties",
      "properties",
      "required",
    ]) ||
    schema["type"] !== "object" ||
    schema["additionalProperties"] !== false ||
    !record(schema["properties"]) ||
    !Array.isArray(schema["required"])
  )
    return undefined;
  const schemaProperties = schema["properties"];
  const required = schema["required"];
  if (
    !required.every((name): name is string => typeof name === "string") ||
    required.length !== Object.keys(schemaProperties).length ||
    required.some(
      (name, index) => name !== Object.keys(schemaProperties)[index],
    )
  )
    return undefined;
  const properties: Record<string, PackSettingSchema> = {};
  for (const [name, candidate] of Object.entries(schemaProperties)) {
    if (
      !record(candidate) ||
      !requiredAndOptionalKeys(
        candidate,
        ["type", "title", "default"],
        ["description", "enum", "minimum", "maximum", "multipleOf"],
      ) ||
      typeof candidate["title"] !== "string" ||
      candidate["title"] === "" ||
      !["string", "integer", "number", "boolean"].includes(
        String(candidate["type"]),
      ) ||
      !Object.hasOwn(candidate, "default")
    )
      return undefined;
    const type = candidate["type"] as PackSettingSchema["type"];
    if (
      (candidate["description"] !== undefined &&
        typeof candidate["description"] !== "string") ||
      (candidate["enum"] !== undefined &&
        (!Array.isArray(candidate["enum"]) ||
          !candidate["enum"].every((value) => typeof value === "string"))) ||
      (candidate["enum"] !== undefined &&
        (type !== "string" ||
          new Set(candidate["enum"]).size !== candidate["enum"].length)) ||
      ["minimum", "maximum", "multipleOf"].some(
        (key) =>
          candidate[key] !== undefined &&
          (typeof candidate[key] !== "number" ||
            !Number.isFinite(candidate[key])),
      ) ||
      ((type === "string" || type === "boolean") &&
        ["minimum", "maximum", "multipleOf"].some(
          (key) => candidate[key] !== undefined,
        )) ||
      (typeof candidate["multipleOf"] === "number" &&
        candidate["multipleOf"] <= 0) ||
      (typeof candidate["minimum"] === "number" &&
        typeof candidate["maximum"] === "number" &&
        candidate["minimum"] > candidate["maximum"])
    )
      return undefined;
    const field = candidate as unknown as PackSettingSchema;
    if (!validPackSettingValue(field, candidate["default"])) return undefined;
    properties[name] = field;
  }
  const values: Record<string, string | number | boolean> = {};
  if (Object.keys(raw["values"]).length !== required.length) return undefined;
  for (const name of required) {
    const field = properties[name];
    const value = raw["values"][name];
    if (field === undefined || !validPackSettingValue(field, value))
      return undefined;
    values[name] = value;
  }
  return {
    packId: raw["packId"],
    displayName: raw["displayName"],
    schema: {
      type: "object",
      additionalProperties: false,
      properties,
      required,
    },
    values,
  };
}

export const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finiteNonnegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const integerNonnegative = (value: unknown): value is number =>
  finiteNonnegative(value) && Number.isInteger(value);
const oneOf = <T extends string>(
  value: unknown,
  values: readonly T[],
): value is T => typeof value === "string" && values.includes(value as T);
const exactKeys = (
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
export const requiredAndOptionalKeys = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean =>
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every(
    (key) => required.includes(key) || optional.includes(key),
  );
const nonemptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export interface MemoryMeasurement {
  readonly freeBytes: number;
  readonly totalBytes: number;
  readonly driverFreeBytes?: number;
  readonly torchAllocatedBytes?: number;
  readonly torchReservedBytes?: number;
  readonly processRssBytes?: number;
  readonly pinnedHostBytes?: number;
  readonly gpuName?: string;
  readonly gpuUtilizationPercent?: number;
  readonly gpuTemperatureCelsius?: number;
  readonly gpuPowerMilliwatts?: number;
  readonly gpuPowerLimitMilliwatts?: number;
}

export interface MemoryGovernorDevice {
  readonly budgetBytes: number | null;
  readonly reservedBytes: number;
  readonly consumerFootprintBytes: number;
  readonly availableBytes: number | null;
  readonly measured: MemoryMeasurement | null;
  readonly peakUsedBytes?: number | null;
  readonly consumers: Readonly<Record<string, number>>;
}

export interface MemoryConsumerItem {
  readonly itemId: string;
  readonly displayName: string;
  readonly bytesByResidency: Readonly<Record<string, number>>;
  readonly inUse?: boolean;
  readonly pages?: {
    readonly pageBytes: number;
    readonly pageCount: number;
    readonly flags: readonly number[];
  };
}

export interface MemoryStatus {
  readonly devices: Readonly<
    Record<
      string,
      { readonly executionCapacity: number; readonly executionInUse: number }
    >
  >;
  readonly queue: {
    readonly queued: number;
    readonly running: readonly string[];
    readonly maxRunningJobs: number;
    readonly paused: boolean;
  };
  readonly memoryGovernor: Readonly<
    Record<string, MemoryGovernorDevice>
  > | null;
  readonly leases:
    | readonly {
        readonly reservationId: string;
        readonly device: string;
        readonly bytes: number;
        readonly expiresInSeconds: number;
      }[]
    | null;
  readonly consumerDetails?: Readonly<
    Record<string, readonly MemoryConsumerItem[]>
  >;
  /** The execution result cache's RAM, optional RAM cap, and disk layer. */
  readonly executionCache?: {
    readonly ramBytes: number;
    readonly capBytes: number | null;
    readonly disk: {
      readonly enabled: boolean;
      readonly budgetBytes: number | null;
      readonly usedBytes: number | null;
    };
  };
  /** Available-RAM thresholds the engine sheds cached results to, with the reading they apply to. */
  readonly ramHeadroom?: {
    readonly activeBytes: number;
    readonly inactiveBytes: number;
    readonly availableBytes: number;
    readonly totalBytes: number;
  } | null;
  readonly acceleratorPolicy?: {
    readonly physicalHeadroomBytes: number;
    readonly aimdoConfiguredPolicy?: string;
    readonly aimdoPoliciesByWorker?: Readonly<Record<string, string>>;
    readonly devices: Readonly<
      Record<
        string,
        {
          readonly governorAdmission: {
            readonly budgetBytes: number | null;
            readonly effectiveBudgetBytes?: number;
          };
          readonly residencyApplied: {
            readonly budgetsByWorker: Readonly<Record<string, number | null>>;
          };
        }
      >
    >;
  };
}

export function decodeMemoryStatus(value: unknown): MemoryStatus | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const status = value as Record<string, unknown>;
  const queue = status["queue"] as Record<string, unknown> | undefined;
  const record = (item: unknown): item is Record<string, unknown> =>
    typeof item === "object" && item !== null && !Array.isArray(item);
  const finite = (item: unknown): item is number =>
    typeof item === "number" && Number.isFinite(item);
  const numberRecord = (item: unknown): boolean =>
    record(item) && Object.values(item).every(finite);
  if (
    typeof status["devices"] !== "object" ||
    status["devices"] === null ||
    Array.isArray(status["devices"]) ||
    typeof queue !== "object" ||
    queue === null ||
    typeof queue["queued"] !== "number" ||
    !Array.isArray(queue["running"]) ||
    !queue["running"].every((item) => typeof item === "string") ||
    typeof queue["maxRunningJobs"] !== "number" ||
    typeof queue["paused"] !== "boolean" ||
    (status["memoryGovernor"] !== null &&
      (typeof status["memoryGovernor"] !== "object" ||
        Array.isArray(status["memoryGovernor"]))) ||
    (status["leases"] !== null && !Array.isArray(status["leases"]))
  )
    return undefined;
  if (
    !Object.values(status["devices"]).every(
      (device) =>
        record(device) &&
        finite(device["executionCapacity"]) &&
        finite(device["executionInUse"]),
    )
  )
    return undefined;
  if (
    record(status["memoryGovernor"]) &&
    !Object.values(status["memoryGovernor"]).every((device) => {
      if (
        !record(device) ||
        (device["budgetBytes"] !== null && !finite(device["budgetBytes"])) ||
        !finite(device["reservedBytes"]) ||
        !finite(device["consumerFootprintBytes"]) ||
        (device["availableBytes"] !== null &&
          !finite(device["availableBytes"])) ||
        !numberRecord(device["consumers"])
      )
        return false;
      if (
        device["peakUsedBytes"] !== undefined &&
        device["peakUsedBytes"] !== null &&
        !finite(device["peakUsedBytes"])
      )
        return false;
      const measured = device["measured"];
      return (
        measured === null ||
        (record(measured) &&
          finite(measured["freeBytes"]) &&
          finite(measured["totalBytes"]) &&
          [
            "driverFreeBytes",
            "torchAllocatedBytes",
            "torchReservedBytes",
            "processRssBytes",
            "pinnedHostBytes",
            "gpuUtilizationPercent",
            "gpuTemperatureCelsius",
            "gpuPowerMilliwatts",
            "gpuPowerLimitMilliwatts",
          ].every(
            (key) =>
              measured[key] === undefined ||
              (finite(measured[key]) && measured[key] >= 0),
          ) &&
          (measured["gpuName"] === undefined ||
            typeof measured["gpuName"] === "string"))
      );
    })
  )
    return undefined;
  if (
    Array.isArray(status["leases"]) &&
    !status["leases"].every(
      (lease) =>
        record(lease) &&
        typeof lease["reservationId"] === "string" &&
        typeof lease["device"] === "string" &&
        finite(lease["bytes"]) &&
        finite(lease["expiresInSeconds"]),
    )
  )
    return undefined;
  const cache = status["executionCache"];
  const nullableFinite = (item: unknown): boolean =>
    item === null || finite(item);
  if (
    cache !== undefined &&
    (!record(cache) ||
      !finite(cache["ramBytes"]) ||
      !nullableFinite(cache["capBytes"]) ||
      !record(cache["disk"]) ||
      typeof cache["disk"]["enabled"] !== "boolean" ||
      !nullableFinite(cache["disk"]["budgetBytes"]) ||
      !nullableFinite(cache["disk"]["usedBytes"]))
  )
    return undefined;
  const headroom = status["ramHeadroom"];
  if (
    headroom !== undefined &&
    headroom !== null &&
    (!record(headroom) ||
      !["activeBytes", "inactiveBytes", "availableBytes", "totalBytes"].every(
        (key) => finite(headroom[key]),
      ))
  )
    return undefined;
  const policy = status["acceleratorPolicy"];
  if (
    policy !== undefined &&
    (!record(policy) ||
      !finite(policy["physicalHeadroomBytes"]) ||
      !record(policy["devices"]) ||
      (policy["aimdoConfiguredPolicy"] !== undefined &&
        typeof policy["aimdoConfiguredPolicy"] !== "string") ||
      (policy["aimdoPoliciesByWorker"] !== undefined &&
        (!record(policy["aimdoPoliciesByWorker"]) ||
          !Object.values(policy["aimdoPoliciesByWorker"]).every(
            (value) => typeof value === "string",
          ))) ||
      !Object.values(policy["devices"]).every(
        (device) =>
          record(device) &&
          record(device["governorAdmission"]) &&
          (device["governorAdmission"]["budgetBytes"] === null ||
            finite(device["governorAdmission"]["budgetBytes"])) &&
          (device["governorAdmission"]["effectiveBudgetBytes"] === undefined ||
            finite(device["governorAdmission"]["effectiveBudgetBytes"])) &&
          record(device["residencyApplied"]) &&
          record(device["residencyApplied"]["budgetsByWorker"]) &&
          Object.values(device["residencyApplied"]["budgetsByWorker"]).every(
            (budget) => budget === null || finite(budget),
          ),
      ))
  )
    return undefined;
  if (
    status["consumerDetails"] !== undefined &&
    (!record(status["consumerDetails"]) ||
      !Object.values(status["consumerDetails"]).every(
        (items) =>
          Array.isArray(items) &&
          items.every((item) => {
            if (
              !record(item) ||
              typeof item["itemId"] !== "string" ||
              typeof item["displayName"] !== "string" ||
              !numberRecord(item["bytesByResidency"])
            )
              return false;
            if (
              item["inUse"] !== undefined &&
              typeof item["inUse"] !== "boolean"
            )
              return false;
            const pages = item["pages"];
            return (
              pages === undefined ||
              (record(pages) &&
                finite(pages["pageBytes"]) &&
                finite(pages["pageCount"]) &&
                Array.isArray(pages["flags"]) &&
                pages["flags"].every(finite) &&
                pages["flags"].length === pages["pageCount"])
            );
          }),
      ))
  )
    return undefined;
  return value as MemoryStatus;
}

export type RuntimeSettingsErrorBody =
  | {
      readonly error: "settings-changes-disabled";
      readonly category: string;
      readonly granted: readonly string[];
    }
  | {
      readonly error: "invalid-settings";
      readonly category: string;
      readonly message: string;
      readonly offendingFlag?: string;
      readonly owner?: string;
    };

export function decodeRuntimeSettingsError(
  status: number,
  value: unknown,
): RuntimeSettingsErrorBody | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const body = value as Record<string, unknown>;
  if (
    status === 400 &&
    body["error"] === "invalid-settings" &&
    typeof body["category"] === "string" &&
    typeof body["message"] === "string"
  )
    return {
      error: "invalid-settings",
      category: body["category"],
      message: body["message"],
      ...(typeof body["offendingFlag"] === "string"
        ? { offendingFlag: body["offendingFlag"] }
        : {}),
      ...(typeof body["owner"] === "string" ? { owner: body["owner"] } : {}),
    };
  if (
    status === 403 &&
    body["error"] === "settings-changes-disabled" &&
    typeof body["category"] === "string" &&
    Array.isArray(body["granted"]) &&
    body["granted"].every((category) => typeof category === "string")
  )
    return {
      error: "settings-changes-disabled",
      category: body["category"],
      granted: body["granted"] as string[],
    };
  return undefined;
}

export class SchemaVersionMismatchError extends Error {
  readonly clientWire = DINKSTER_SCHEMA_WIRE_VERSION;

  constructor(
    readonly serverWire: unknown,
    readonly serverVersion?: string,
    readonly hasVersionHeader = true,
  ) {
    super(
      `schema wire version mismatch: this build decodes 2 through ${DINKSTER_SCHEMA_WIRE_VERSION}; the server encodes ${String(serverWire)}; engine version ${serverVersion ?? "unknown"}`,
    );
    this.name = "SchemaVersionMismatchError";
  }
}

export class PackSnapshotError extends Error {
  constructor(cause: unknown) {
    super(
      cause instanceof Error
        ? cause.message
        : "Pack snapshot could not be loaded",
      { cause },
    );
    this.name = "PackSnapshotError";
  }
}

export class RuntimeSettingsError extends Error {
  readonly offendingFlag?: string;
  readonly owner?: string;

  constructor(
    readonly status: number,
    readonly body: RuntimeSettingsErrorBody | undefined,
  ) {
    super(
      body?.error === "invalid-settings"
        ? body.message
        : body?.error === "settings-changes-disabled"
          ? `Changes to ${body.category} are not granted (granted: ${body.granted.join(", ") || "none"})`
          : `runtime settings request failed: ${status}`,
    );
    if (body?.error === "invalid-settings") {
      if (body.offendingFlag !== undefined)
        this.offendingFlag = body.offendingFlag;
      if (body.owner !== undefined) this.owner = body.owner;
    }
  }
}

export interface PrincipalSummary {
  readonly principalId: string;
  readonly kind: string;
  readonly local?: boolean;
  readonly categories: Readonly<Record<string, boolean>>;
  readonly scopes?: readonly string[];
  readonly self?: boolean;
  /** The human whose authority an agent uses; set on agent rows only. */
  readonly ownerId?: string;
  /** The name the owner gave a delegated agent. */
  readonly displayName?: string;
}

export function decodePermissionCategories(
  value: unknown,
): Readonly<Record<string, boolean>> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
    ),
  );
}

export function decodePrincipalSummary(value: unknown): PrincipalSummary | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const principal = value as Record<string, unknown>;
  if (
    typeof principal["principalId"] !== "string" ||
    typeof principal["kind"] !== "string" ||
    typeof principal["categories"] !== "object" ||
    principal["categories"] === null ||
    Array.isArray(principal["categories"])
  )
    return undefined;
  return {
    principalId: principal["principalId"],
    kind: principal["kind"],
    ...(typeof principal["local"] === "boolean"
      ? { local: principal["local"] }
      : {}),
    categories: decodePermissionCategories(principal["categories"]),
    ...(Array.isArray(principal["scopes"])
      ? {
          scopes: principal["scopes"].filter(
            (scope): scope is string => typeof scope === "string",
          ),
        }
      : {}),
    ...(typeof principal["self"] === "boolean"
      ? { self: principal["self"] }
      : {}),
    ...(typeof principal["ownerId"] === "string"
      ? { ownerId: principal["ownerId"] }
      : {}),
    ...(typeof principal["displayName"] === "string"
      ? { displayName: principal["displayName"] }
      : {}),
  };
}

export function isReplacementProblem(v: unknown): v is ReplacementProblem {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p["carrier"] === "string" &&
    typeof p["from"] === "string" &&
    typeof p["caseIndex"] === "number" &&
    typeof p["ref"] === "string" &&
    (p["refKind"] === "input" || p["refKind"] === "output") &&
    typeof p["target"] === "string" &&
    typeof p["message"] === "string"
  );
}

export function isCompatSkip(v: unknown): v is CompatSkip {
  if (typeof v !== "object" || v === null) return false;
  const skip = v as Record<string, unknown>;
  return (
    typeof skip["packId"] === "string" &&
    typeof skip["nodeId"] === "string" &&
    typeof skip["reason"] === "string"
  );
}

const JOB_ARTIFACT_NODE_ID_CAP = 512;
const JOB_ARTIFACT_NAME_CAP = 1024;
const JOB_ARTIFACT_MEDIA_TYPE_CAP = 255;
const JOB_ARTIFACT_VIRTUAL_PATH_CAP = 4096;
const JOB_ARTIFACT_KEYS = [
  "nodeId",
  "digest",
  "name",
  "size",
  "mediaType",
  "virtualPath",
] as const;
const JOB_ARTIFACT_DIGEST = /^blake3:[0-9a-f]{64}$/;
const JOB_ARTIFACT_MEDIA_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/;
const hasControlCharacter = (value: string): boolean =>
  /[\u0000-\u001f\u007f]/.test(value);

function decodeArtifactFile(
  row: Record<string, unknown>,
): ExecutionArtifact["preview"] {
  const digest = row["digest"];
  const name = row["name"];
  const size = row["size"];
  const mediaType = row["mediaType"];
  const virtualPath = row["virtualPath"];
  if (
    typeof digest !== "string" ||
    !JOB_ARTIFACT_DIGEST.test(digest) ||
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > JOB_ARTIFACT_NAME_CAP ||
    hasControlCharacter(name) ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    typeof mediaType !== "string" ||
    mediaType.length === 0 ||
    mediaType.length > JOB_ARTIFACT_MEDIA_TYPE_CAP ||
    !JOB_ARTIFACT_MEDIA_TYPE.test(mediaType) ||
    typeof virtualPath !== "string" ||
    virtualPath.length > JOB_ARTIFACT_VIRTUAL_PATH_CAP ||
    hasControlCharacter(virtualPath)
  )
    return undefined;
  return { digest, name, size, mediaType, virtualPath };
}

/** Malformed required file metadata discards the list; optional previews are isolated. */
export function decodeJobArtifacts(
  value: unknown,
): readonly ExecutionArtifact[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  const decoded: ExecutionArtifact[] = [];
  for (const candidate of value) {
    if (
      typeof candidate !== "object" ||
      candidate === null ||
      Array.isArray(candidate)
    )
      return undefined;
    const row = candidate as Record<string, unknown>;
    if (
      Object.keys(row).some(
        (key) =>
          key !== "preview" &&
          !JOB_ARTIFACT_KEYS.includes(
            key as (typeof JOB_ARTIFACT_KEYS)[number],
          ),
      ) ||
      JOB_ARTIFACT_KEYS.some((key) => !Object.hasOwn(row, key))
    )
      return undefined;
    const nodeId = row["nodeId"];
    const file = decodeArtifactFile(row);
    if (
      typeof nodeId !== "string" ||
      nodeId.length === 0 ||
      nodeId.length > JOB_ARTIFACT_NODE_ID_CAP ||
      hasControlCharacter(nodeId) ||
      file === undefined
    )
      return undefined;
    let preview: ExecutionArtifact["preview"];
    const rawPreview = row["preview"];
    if (
      typeof rawPreview === "object" &&
      rawPreview !== null &&
      !Array.isArray(rawPreview)
    ) {
      const fields = rawPreview as Record<string, unknown>;
      if (
        Object.keys(fields).length === JOB_ARTIFACT_KEYS.length - 1 &&
        JOB_ARTIFACT_KEYS.slice(1).every((key) => Object.hasOwn(fields, key))
      ) {
        const attachment = decodeArtifactFile(fields);
        if (
          attachment !== undefined &&
          attachment.size > 0 &&
          attachment.size <= 16 * 1024 * 1024 &&
          !/[\\/]/.test(attachment.name) &&
          attachment.name !== "." &&
          attachment.name !== ".." &&
          attachment.virtualPath ===
            `previews/${attachment.digest.slice(7)}/${attachment.name}`
        )
          preview = attachment;
      }
    }
    decoded.push({
      nodeId,
      ...file,
      ...(preview === undefined ? {} : { preview }),
    });
  }
  return decoded;
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

export interface DinksterConnectionConfig extends CollabCredentials {
  readonly id: ConnectionId;
  /** HTTP base, no trailing slash. '' = same origin (dev proxy). */
  readonly baseUrl: string;
  /** Public registry static prefix; backend credentials never accompany these reads. */
  readonly registryStaticUrl?: () => string;
  /** Stable per-session client id; jobs and WS routing are keyed by it. */
  readonly clientId: string;
  /** Immutable window project; folder preferences never change global priorities. */
  readonly project?: string;
  /** Receives each committed /api/nodes body once the backend has finished composing it. */
  readonly keepSchemas?: (payload: DinksterNodesPayload) => void;
  /** WS endpoint override; defaults to baseUrl with ws(s) scheme + /api/events. */
  readonly wsUrl?: string;
  readonly fetchFn?: FetchLike;
  readonly webSocketFactory?: WebSocketFactory;
  readonly scheduleFn?: ScheduleFn;
  readonly cancelFn?: CancelFn;
  /** Job id allocator; injectable so tests are deterministic. */
  readonly jobIdFactory?: () => string;
}

export class ExecutionRequestError extends Error {
  constructor(
    readonly diagnostic: Diagnostic,
    readonly status: number,
    readonly body?: Record<string, unknown>,
  ) {
    super(diagnostic.message);
  }
}

export const responseDiagnostic = (
  status: number,
  payload: Record<string, unknown> | undefined,
  operation: string,
): Diagnostic => {
  const serverCode =
    typeof payload?.["error"] === "string" && payload["error"].length <= 128
      ? payload["error"]
      : `http-${status}`;
  const message =
    typeof payload?.["message"] === "string"
      ? payload["message"]
      : (requestFailureReason(new RequestFailure("", "", status)) ??
        "The request could not be completed.");
  return diag(
    "error",
    "runtime",
    `execution.${operation}.${serverCode}`,
    message,
    {
      data: {
        status,
        code: serverCode,
        operation,
        ...(typeof payload?.["capability"] === "string"
          ? { capability: payload["capability"] }
          : {}),
        ...(typeof payload?.["scope"] === "string"
          ? { scope: payload["scope"] }
          : {}),
      },
    },
  );
};

export const responsePayload = async (
  response: Response,
): Promise<Record<string, unknown> | undefined> => {
  const value: unknown = await response.json().catch(() => undefined);
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
};

/**
 * One machine reported by GET /api/machines and whether this account trusts
 * it with secrets. `machineId` is null for a machine without an authenticated
 * identity, which cannot be trusted.
 */
export interface MachineInfo {
  readonly name: string;
  readonly status: string;
  readonly machineId: string | null;
  readonly trusted: boolean;
  readonly canChangeTrust: boolean;
  /**
   * Why the machine is trusted: it is the engine itself ("local"), the person
   * marked it ("marked"), it is signed in to the person's own account
   * ("account"), or it is a Dinkster service ("service"); null when it is not
   * trusted or the engine does not say.
   */
  readonly trustSource: MachineTrustSource | null;
  /**
   * True for a machine trusted because it is signed in to this person's own
   * account, which this person may stop trusting by revoking that sign-in.
   */
  readonly canStopTrust: boolean;
}

export type MachineTrustSource = "local" | "marked" | "account" | "service";

const machineTrustSources: readonly unknown[] = [
  "local",
  "marked",
  "account",
  "service",
] satisfies readonly MachineTrustSource[];

export const decodeMachine = (value: unknown): MachineInfo | undefined => {
  if (!record(value)) return undefined;
  const { name, status, machineId, trusted, canChangeTrust } = value;
  const trustSource = machineTrustSources.includes(value["trustSource"])
    ? (value["trustSource"] as MachineTrustSource)
    : null;
  return typeof name === "string" &&
    typeof status === "string" &&
    (machineId === null || typeof machineId === "string") &&
    typeof trusted === "boolean" &&
    typeof canChangeTrust === "boolean"
    ? {
        name,
        status,
        machineId,
        trusted,
        canChangeTrust,
        trustSource,
        canStopTrust: value["canStopTrust"] === true,
      }
    : undefined;
};

/** One execution location reported by GET /api/workers. */
export interface WorkerInfo {
  readonly name: string;
  readonly status: string;
  readonly routedNodeTypes: readonly string[];
  /** Loader types resolved by the lender, not evidence that it holds a model. */
  readonly borrowedModelLoaders?: readonly string[];
  readonly deviceQualifiers: readonly string[];
}

export const decodeWorkers = (value: unknown): readonly WorkerInfo[] | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const workers = (value as Record<string, unknown>)["workers"];
  if (!Array.isArray(workers)) return undefined;
  const decoded: WorkerInfo[] = [];
  const names = new Set<string>();
  for (const candidate of workers) {
    if (
      typeof candidate !== "object" ||
      candidate === null ||
      Array.isArray(candidate)
    )
      return undefined;
    const worker = candidate as Record<string, unknown>;
    const name = worker["name"];
    const status = worker["status"];
    const routedNodeTypes = worker["routedNodeTypes"];
    const loaders = worker["borrowedModelLoaders"];
    const deviceQualifiers = worker["deviceQualifiers"];
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      names.has(name) ||
      typeof status !== "string" ||
      status.length === 0 ||
      !Array.isArray(routedNodeTypes) ||
      !routedNodeTypes.every((entry) => typeof entry === "string") ||
      (loaders !== undefined &&
        (!Array.isArray(loaders) ||
          !loaders.every((type) => routedNodeTypes.includes(type)))) ||
      !Array.isArray(deviceQualifiers) ||
      !deviceQualifiers.every((entry) => typeof entry === "string")
    )
      return undefined;
    names.add(name);
    decoded.push({
      name,
      status,
      ...(loaders === undefined ? {} : { borrowedModelLoaders: loaders }),
      routedNodeTypes: routedNodeTypes as string[],
      deviceQualifiers: deviceQualifiers as string[],
    });
  }
  return decoded;
};

/** One job's wire record plus the identity it is keyed by. */
export interface DinksterJobRecord extends DinksterJobWire {
  readonly clientId?: unknown;
  readonly jobId?: unknown;
  readonly attemptId?: unknown;
  readonly outputs?: unknown;
  readonly artifacts?: readonly ExecutionArtifact[];
  readonly submittedBy?: ExecutionSubmitter;
  readonly sourceDocument?: string;
}

export interface TerminalResultAssets {
  readonly scope: string;
  readonly jobRef: string;
  readonly attemptId: number;
  readonly state: "completed" | "failed" | "cancelled";
  readonly complete: boolean;
  readonly offers: readonly ResultAssetOffer[];
}

export const decodeExecutionSubmitter = (
  value: unknown,
): ExecutionSubmitter | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record["principalId"] !== "string" ||
    (record["kind"] !== "human" && record["kind"] !== "agent")
  )
    return undefined;
  return { principalId: record["principalId"], kind: record["kind"] };
};

/** One record from GET /api/runs/{runId}/journal: the exact published wire dict. */
export interface RunJournalRecord {
  readonly seq: number;
  readonly name: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export interface RunJournalPage {
  readonly records: readonly RunJournalRecord[];
  readonly latestSeq: number;
  readonly coalescedBelow: number;
}

/**
 * The run identity + scope the journal endpoint is keyed by, read off a
 * fetched job record. Undefined when the record carries no jobRef.
 */
export function runJournalIdentity(
  job: DinksterJobRecord,
): { readonly runId: string; readonly scope: string } | undefined {
  if (typeof job.jobRef !== "string" || job.jobRef === "") return undefined;
  return {
    runId: job.jobRef,
    scope:
      typeof job.scope === "string" && job.scope !== "" ? job.scope : "local",
  };
}

/** Server caps journal pages at 1000 records; ask for full pages. */
export const RUN_JOURNAL_PAGE_LIMIT = 1000;
/** Upper bound on pages per backfill pass; the cursor resumes on the next pass. */
export const RUN_JOURNAL_MAX_PAGES = 20;

export interface MissingAsset {
  readonly digest: string;
  readonly name: string;
  readonly status: "missing" | "failed";
  readonly sources: readonly string[];
  readonly fetchable: boolean;
  readonly worker?: string;
  readonly review?: string;
  readonly destination?: string;
  readonly disabledLocations?: readonly string[];
  readonly detail?: string;
  readonly kind?: string;
  readonly size?: number;
  readonly packagedFrom?: readonly string[];
}

export interface PackPreparationProgress {
  readonly stage: string;
  readonly completed: number;
  readonly total: number | null;
}

export interface PackInstallSelection {
  readonly project: string;
  readonly revision: number;
  readonly scope: "every-project" | "only-project";
}

export type PackInstallPlan = {
  readonly preparation: string;
  readonly confirmation: string;
  readonly scope: PackInstallSelection["scope"];
  readonly plan: Readonly<Record<string, unknown>> & {
    readonly sources?: {
      readonly packs: readonly { readonly pack: string; readonly version: string | null }[];
    };
    readonly packChanges?:
      | readonly {
          readonly pack: string;
          readonly kind: "added" | "removed" | "changed";
          readonly sourceChanged: boolean;
          readonly dependenciesChanged: boolean;
        }[]
      | null;
  };
  readonly review: string;
  readonly expiresInSeconds: number;
};

export interface PackInstallResult {
  readonly current: number;
  readonly preferredEnvironmentId?: string;
  readonly environment?: { readonly id: string; readonly snapshot: string };
  readonly project?: LibraryProject;
  readonly destination?: string;
}

export class PackInstallError extends Error {
  constructor(
    readonly status: number,
    readonly body: Readonly<Record<string, unknown>> | undefined,
  ) {
    super(
      typeof body?.["message"] === "string" && body["message"] !== ""
        ? body["message"]
        : `Pack installation request failed: ${status}`,
    );
  }
}

export class PackPreparationError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export interface AssetSelectionOption {
  readonly name: string;
  readonly shape: "file" | "pair" | "directory" | "literal";
}

export interface MountDescriptor {
  readonly id: string;
  readonly name?: string;
  /**
   * Server vocabulary (dinkster_assets MOUNT_MODES): 'read' | 'readwrite'.
   * The frontend briefly invented 'readonly' here, which silently hid
   * every read mount the real server returned - the decoder is now the
   * single owner of this vocabulary and tests pin the server's words.
   */
  readonly mode: "read" | "readwrite";
  readonly state: string;
  readonly source?: string;
  readonly path?: string;
  /** Optional semantic scope for homogeneous mounts (for example model/checkpoint). */
  readonly kind?: string;
  /** Server-reported catalog size when the mount index provides it. */
  readonly entryCount?: number;
  /** The kinds of the files a ready mount holds, such as media/image. */
  readonly kinds?: readonly string[];
  readonly folderSize?:
    | {
        readonly status: "available";
        readonly bytes: number;
        readonly files?: number;
        readonly folder: string;
        readonly hardlinks?: Readonly<Record<string, number>>;
      }
    | { readonly status: "unavailable" };
  readonly scanProgress?: MountScanProgress;
  readonly error?: string;
  readonly errorCode?: string;
  readonly saveError?: string;
  readonly saveErrorCode?: string;
}

export function validFolderSize(
  value: unknown,
): value is MountDescriptor["folderSize"] {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const size = value as Record<string, unknown>;
  if (size["status"] === "unavailable")
    return (
      size["bytes"] === undefined &&
      size["files"] === undefined &&
      size["folder"] === undefined
    );
  return (
    size["status"] === "available" &&
    typeof size["bytes"] === "number" &&
    Number.isSafeInteger(size["bytes"]) &&
    size["bytes"] >= 0 &&
    (size["files"] === undefined ||
      (typeof size["files"] === "number" &&
        Number.isSafeInteger(size["files"]) &&
        size["files"] >= 0)) &&
    typeof size["folder"] === "string" &&
    size["folder"] !== "" &&
    (size["hardlinks"] === undefined ||
      (typeof size["hardlinks"] === "object" &&
        size["hardlinks"] !== null &&
        !Array.isArray(size["hardlinks"]) &&
        Object.entries(size["hardlinks"]).every(
          ([file, bytes]) =>
            file !== "" &&
            typeof bytes === "number" &&
            Number.isSafeInteger(bytes) &&
            bytes >= 0 &&
            bytes <= (size["bytes"] as number),
        )))
  );
}

export interface MountGrantOptions {
  readonly project?: string;
  readonly shared?: boolean;
  readonly kind?: string;
}

export interface MountLocations {
  readonly mounts: readonly ({
    readonly id: string;
    readonly path: string;
  } & Partial<MountDescriptor>)[];
  readonly activeMounts?: readonly (MountDescriptor & {
    readonly path: string;
  })[];
  readonly importMount?: string | null;
}

export type AssetLocation =
  | { readonly storage: "vault"; readonly path: string }
  | {
      readonly storage: "mount";
      readonly path: string;
      readonly mount: string;
      readonly virtualPath: string;
    };

export interface MountSettings {
  readonly mounts: readonly MountDescriptor[];
  readonly importMount?: string;
  readonly revision?: string;
  readonly outputMount?: string;
  readonly activeOutputMount?: string;
  readonly restartRequired?: boolean;
  readonly pendingRemovals?: readonly string[];
  /**
   * Server's gate on mutating mount configuration (add/remove grants,
   * select the output mount). A response without a boolean here is
   * malformed.
   */
  readonly mountChangesAllowed: boolean;
}

export type ModelFolderVisibility = "always-on" | "default-on" | "opt-in";

export interface ModelLocation {
  readonly id: string;
  readonly path: string;
  readonly mode: "read" | "readwrite";
  readonly visibility: ModelFolderVisibility;
  readonly kind?: string;
}

export interface ModelSettings {
  readonly version: 1;
  readonly downloadLocation: string | null;
  readonly locations: readonly ModelLocation[];
  readonly readFoldersWhileRunning?: boolean;
}

/** Names only: a truncated list cannot establish absence, and links are not traversed. */
export type ModelFolderChildren =
  | {
      readonly status: "available" | "truncated";
      readonly entries: readonly {
        readonly name: string;
        readonly kinds: readonly string[];
        readonly state: "available" | "unavailable" | "symlink";
      }[];
    }
  | {
      readonly status: "unavailable";
      readonly reason:
        | "changed"
        | "missing"
        | "permission-denied"
        | "read-failed"
        | "unsupported";
    };

export interface ModelLocationChildren {
  readonly location: string;
  readonly revision: string;
  readonly knownKinds: readonly string[];
  readonly children: ModelFolderChildren;
}

/** One level of a folder the operator is about to add, read before it is saved. */
export interface ModelFolderInspection {
  readonly path: string;
  readonly knownKinds: readonly string[];
  readonly children: ModelFolderChildren;
}

function decodeFolderChildren(value: Record<string, unknown>): {
  knownKinds: string[];
  children: ModelFolderChildren;
} {
  const invalid = (): never => {
    throw new Error("Malformed model folder children");
  };
  if (
    !record(value["children"]) ||
    !Array.isArray(value["knownKinds"]) ||
    !value["knownKinds"].every(
      (kind: unknown) => nonemptyString(kind) && kind.startsWith("model/"),
    )
  )
    return invalid();
  const knownKinds = [...new Set(value["knownKinds"] as string[])];
  const children = value["children"];
  if (children["status"] === "unavailable") {
    if (
      !oneOf(children["reason"], [
        "changed",
        "missing",
        "permission-denied",
        "read-failed",
        "unsupported",
      ])
    )
      return invalid();
    return {
      knownKinds,
      children: { status: "unavailable", reason: children["reason"] },
    };
  }
  if (
    !oneOf(children["status"], ["available", "truncated"]) ||
    !Array.isArray(children["entries"])
  )
    return invalid();
  const entries = children["entries"].map((raw: unknown) => {
    if (
      !record(raw) ||
      !nonemptyString(raw["name"]) ||
      !Array.isArray(raw["kinds"]) ||
      !raw["kinds"].every(
        (kind: unknown) => nonemptyString(kind) && kind.startsWith("model/"),
      ) ||
      !oneOf(raw["state"], ["available", "unavailable", "symlink"])
    )
      return invalid();
    return {
      name: raw["name"],
      kinds: raw["kinds"] as string[],
      state: raw["state"],
    };
  });
  if (new Set(entries.map((row) => row.name)).size !== entries.length)
    return invalid();
  return { knownKinds, children: { status: children["status"], entries } };
}

export function decodeModelLocationChildren(
  value: unknown,
  location: string,
  revision: string,
): ModelLocationChildren {
  if (
    !record(value) ||
    value["location"] !== location ||
    value["revision"] !== revision
  )
    throw new Error("Malformed model folder children");
  return { location, revision, ...decodeFolderChildren(value) };
}

export function decodeModelFolderInspection(value: unknown): ModelFolderInspection {
  if (!record(value) || !nonemptyString(value["path"]))
    throw new Error("Malformed model folder children");
  return { path: value["path"], ...decodeFolderChildren(value) };
}

export interface ModelSettingsState {
  readonly settings: ModelSettings;
  readonly locations: readonly (ModelLocation & {
    readonly mounts: readonly string[];
    readonly enabled: boolean;
    readonly active: boolean;
    readonly space?: ModelDownloadSpace;
    readonly readError?: string;
    readonly readErrorCode?: string;
  })[];
  readonly revision: string;
  readonly project: string;
  readonly changesAllowed: boolean;
  /** True when saved folder changes wait for an engine restart (pack sandboxing is on). */
  readonly changesNeedRestart?: boolean;
  readonly restartRequired: boolean;
  readonly pendingRemovals: readonly string[];
  readonly hiddenModels?: readonly {
    readonly name: string;
    readonly kind: string;
    readonly identities: readonly string[];
  }[];
}

export function decodeModelSettingsState(value: unknown): ModelSettingsState {
  const invalid = (): never => {
    throw new Error("Malformed model settings");
  };
  if (!record(value) || !record(value["settings"])) return invalid();
  const settings = value["settings"];
  const location = (raw: unknown): ModelLocation => {
    if (
      !record(raw) ||
      !nonemptyString(raw["id"]) ||
      !nonemptyString(raw["path"]) ||
      !oneOf(raw["mode"], ["read", "readwrite"]) ||
      !oneOf(raw["visibility"], ["always-on", "default-on", "opt-in"]) ||
      (raw["kind"] !== undefined && typeof raw["kind"] !== "string")
    )
      return invalid();
    return {
      id: raw["id"],
      path: raw["path"],
      mode: raw["mode"],
      visibility: raw["visibility"],
      ...(typeof raw["kind"] === "string" ? { kind: raw["kind"] } : {}),
    };
  };
  if (
    settings["version"] !== 1 ||
    (settings["downloadLocation"] !== null &&
      !nonemptyString(settings["downloadLocation"])) ||
    (settings["readFoldersWhileRunning"] !== undefined &&
      typeof settings["readFoldersWhileRunning"] !== "boolean") ||
    !Array.isArray(settings["locations"]) ||
    !Array.isArray(value["locations"]) ||
    !nonemptyString(value["revision"]) ||
    !nonemptyString(value["project"]) ||
    typeof value["changesAllowed"] !== "boolean" ||
    typeof value["restartRequired"] !== "boolean" ||
    (value["changesNeedRestart"] !== undefined &&
      typeof value["changesNeedRestart"] !== "boolean") ||
    !Array.isArray(value["pendingRemovals"]) ||
    !value["pendingRemovals"].every((id) => typeof id === "string")
  )
    return invalid();
  const locations = settings["locations"].map(location);
  if (
    new Set(locations.map((row) => row.id)).size !== locations.length ||
    (settings["downloadLocation"] !== null &&
      !locations.some(
        (row) =>
          row.id === settings["downloadLocation"] && row.mode === "readwrite",
      ))
  )
    return invalid();
  const facts = value["locations"].map((raw: unknown) => {
    const parsed = location(raw);
    if (
      !record(raw) ||
      !Array.isArray(raw["mounts"]) ||
      !raw["mounts"].every(nonemptyString) ||
      typeof raw["enabled"] !== "boolean" ||
      typeof raw["active"] !== "boolean" ||
      (raw["readError"] !== undefined && typeof raw["readError"] !== "string")
    )
      return invalid();
    const configured = locations.find((row) => row.id === parsed.id);
    if (
      configured === undefined ||
      configured.path !== parsed.path ||
      configured.mode !== parsed.mode ||
      configured.visibility !== parsed.visibility ||
      configured.kind !== parsed.kind
    )
      return invalid();
    const space = raw["space"];
    let measured: ModelDownloadSpace | undefined;
    if (space !== undefined) {
      if (!record(space)) return invalid();
      if (space["status"] === "unavailable")
        measured = { status: "unavailable" };
      else if (
        space["status"] === "available" &&
        nonemptyString(space["filesystem"]) &&
        integerNonnegative(space["freeBytes"])
      )
        measured = {
          status: "available",
          filesystem: space["filesystem"],
          freeBytes: space["freeBytes"],
        };
      else return invalid();
    }
    return {
      ...parsed,
      mounts: raw["mounts"],
      enabled: raw["enabled"],
      active: raw["active"],
      ...(measured === undefined ? {} : { space: measured }),
      ...(typeof raw["readError"] === "string"
        ? { readError: raw["readError"] }
        : {}),
      ...(typeof raw["readErrorCode"] === "string"
        ? { readErrorCode: raw["readErrorCode"] }
        : {}),
    };
  });
  if (
    facts.length !== locations.length ||
    new Set(facts.map((row) => row.id)).size !== facts.length
  )
    return invalid();
  const hiddenModels = value["hiddenModels"] ?? [];
  if (!Array.isArray(hiddenModels)) return invalid();
  const hidden = hiddenModels.map((raw: unknown) => {
    if (
      !record(raw) ||
      !nonemptyString(raw["name"]) ||
      typeof raw["kind"] !== "string" ||
      !raw["kind"].startsWith("model/") ||
      !Array.isArray(raw["identities"]) ||
      raw["identities"].length === 0 ||
      !raw["identities"].every(nonemptyString)
    )
      return invalid();
    return {
      name: raw["name"],
      kind: raw["kind"],
      identities: raw["identities"] as string[],
    };
  });
  return {
    settings: {
      version: 1,
      downloadLocation: settings["downloadLocation"],
      locations,
      ...(typeof settings["readFoldersWhileRunning"] === "boolean"
        ? { readFoldersWhileRunning: settings["readFoldersWhileRunning"] }
        : {}),
    },
    locations: facts,
    revision: value["revision"],
    project: value["project"],
    changesAllowed: value["changesAllowed"],
    changesNeedRestart: value["changesNeedRestart"] === true,
    restartRequired: value["restartRequired"],
    pendingRemovals: value["pendingRemovals"],
    hiddenModels: hidden,
  };
}

export interface MountScanProgress {
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly bytesDone: number;
  readonly bytesTotal: number;
  readonly elapsedSeconds: number;
  readonly waitingForRun?: boolean;
}

export interface MountEntry {
  readonly virtualPath: string;
  readonly name: string;
  readonly digest: string;
  readonly size: number;
  readonly mediaType: string;
  /** Filesystem modification time in Unix seconds. */
  readonly modifiedAt?: number;
  readonly kind?: string;
}

export interface MountEntryPage {
  readonly entries: readonly MountEntry[];
  /** Folder paths, present only on a first page: see listMountEntries. */
  readonly folders?: readonly string[];
  readonly folderCounts?: Readonly<Record<string, number>>;
  readonly cursor?: string;
  readonly total?: number;
}

export interface MountFolderEntry {
  readonly name: string;
  readonly virtualPath: string;
  readonly folder: boolean;
  readonly childCount?: number;
}

export type AssetGuessConfidence =
  | "digest"
  | "path"
  | "name"
  | "name-insensitive"
  | "stem"
  | "other";

export interface AssetGuessCandidate {
  readonly digest: string;
  readonly name: string;
  readonly confidence: AssetGuessConfidence;
  readonly held: boolean;
  readonly virtualPath?: string;
  readonly mountId?: string;
  readonly size?: number;
  readonly mediaType?: string;
  readonly declaredBy?: readonly string[];
  readonly kind?: string;
}

export interface AssetGuessMatch {
  readonly query: string;
  readonly candidates: readonly AssetGuessCandidate[];
}

export interface MediaAssetRef extends JsonObject {
  readonly digest: string;
  readonly name: string;
  readonly size: number;
  readonly mediaType: string;
  readonly virtualPath: string;
}

export interface AssetUploadDestination {
  readonly mount?: string;
  readonly folder?: string;
}

/** Browser-transmitted bytes, not server validation or publication progress. */
export interface AssetUploadProgress {
  readonly sent: number;
  readonly total: number | null;
}

/** Ingest history is advisory metadata, not authority to resolve a location. */
export interface AssetObservation {
  readonly id: string;
  readonly asset: MediaAssetRef;
  readonly originalName: string;
  readonly kind: string;
  readonly origin: Readonly<Record<string, string>>;
  readonly project: string;
  readonly created: number;
}

export interface LocalAssetCatalogEntry {
  readonly asset: MediaAssetRef;
  readonly aliases: readonly string[];
  readonly observations: readonly AssetObservation[];
}

export interface LocalAssetCatalogPage {
  readonly assets: readonly LocalAssetCatalogEntry[];
  readonly cursor?: string;
}

export interface AssetAvailability {
  readonly digest: string;
  readonly status: "available" | "missing";
}

export const uploadedAssetRef = (
  payload: unknown,
  kind: string | undefined,
  endpoint: string,
): MediaAssetRef => {
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw new Error(`${endpoint}: malformed response`);
  }
  const body = payload as Record<string, unknown>;
  const asset = body["asset"];
  if (
    (kind !== undefined && body["kind"] !== kind) ||
    typeof asset !== "object" ||
    asset === null ||
    Array.isArray(asset)
  ) {
    throw new Error(`${endpoint}: malformed response`);
  }
  const value = asset as Record<string, unknown>;
  if (
    typeof value["digest"] !== "string" ||
    !/^blake3:[0-9a-f]{64}$/.test(value["digest"]) ||
    typeof value["name"] !== "string" ||
    value["name"] === "" ||
    typeof value["size"] !== "number" ||
    !Number.isSafeInteger(value["size"]) ||
    value["size"] < 0 ||
    typeof value["mediaType"] !== "string" ||
    value["mediaType"] === "" ||
    typeof value["virtualPath"] !== "string"
  ) {
    throw new Error(`${endpoint}: malformed response`);
  }
  return {
    digest: value["digest"],
    name: value["name"],
    size: value["size"],
    mediaType: value["mediaType"],
    virtualPath: value["virtualPath"],
  };
};

const GUESS_CONFIDENCE = new Set<AssetGuessConfidence>([
  "digest",
  "path",
  "name",
  "name-insensitive",
  "stem",
]);

export function parseAssetGuessMatches(value: unknown): readonly AssetGuessMatch[] {
  if (
    typeof value !== "object" ||
    value === null ||
    !Array.isArray((value as Record<string, unknown>)["matches"])
  )
    throw new Error(`${routeLabel("assetGuess", "guess")}: malformed response`);
  return (value as { matches: unknown[] }).matches.map((raw) => {
    if (typeof raw !== "object" || raw === null)
      throw new Error(`${routeLabel("assetGuess", "guess")}: malformed match`);
    const match = raw as Record<string, unknown>;
    if (
      typeof match["query"] !== "string" ||
      !Array.isArray(match["candidates"])
    )
      throw new Error(`${routeLabel("assetGuess", "guess")}: malformed match`);
    const candidates = match["candidates"].map((entry): AssetGuessCandidate => {
      if (typeof entry !== "object" || entry === null)
        throw new Error(`${routeLabel("assetGuess", "guess")}: malformed candidate`);
      const c = entry as Record<string, unknown>;
      if (
        typeof c["digest"] !== "string" ||
        typeof c["name"] !== "string" ||
        typeof c["confidence"] !== "string" ||
        typeof c["held"] !== "boolean"
      )
        throw new Error(`${routeLabel("assetGuess", "guess")}: malformed candidate`);
      const optionalString = (key: string) =>
        c[key] === undefined || typeof c[key] === "string";
      if (
        !optionalString("virtualPath") ||
        !optionalString("mountId") ||
        !optionalString("mediaType") ||
        !optionalString("kind") ||
        (c["size"] !== undefined &&
          (typeof c["size"] !== "number" ||
            !Number.isInteger(c["size"]) ||
            c["size"] < 0)) ||
        (c["declaredBy"] !== undefined &&
          (!Array.isArray(c["declaredBy"]) ||
            !c["declaredBy"].every((id) => typeof id === "string")))
      )
        throw new Error(`${routeLabel("assetGuess", "guess")}: malformed candidate`);
      return {
        digest: c["digest"],
        name: c["name"],
        held: c["held"],
        confidence: GUESS_CONFIDENCE.has(
          c["confidence"] as AssetGuessConfidence,
        )
          ? (c["confidence"] as AssetGuessConfidence)
          : "other",
        ...(typeof c["virtualPath"] === "string"
          ? { virtualPath: c["virtualPath"] }
          : {}),
        ...(typeof c["mountId"] === "string" ? { mountId: c["mountId"] } : {}),
        ...(typeof c["size"] === "number" ? { size: c["size"] } : {}),
        ...(typeof c["mediaType"] === "string"
          ? { mediaType: c["mediaType"] }
          : {}),
        ...(Array.isArray(c["declaredBy"])
          ? { declaredBy: c["declaredBy"] as string[] }
          : {}),
        ...(typeof c["kind"] === "string" ? { kind: c["kind"] } : {}),
      };
    });
    return { query: match["query"], candidates };
  });
}

export interface AssetsMissingRejection {
  readonly error: "assets-missing";
  readonly assets: readonly MissingAsset[];
  /** Source names are requirements, not unverified asset identities. */
  readonly models?: readonly ModelDownloadRequirement[];
}

export type DinksterSubmitResult =
  | SubmitResult
  | {
      readonly ok: false;
      /** Retained for headless consumers that surface submission diagnostics. */
      readonly diagnostics: readonly Diagnostic[];
      readonly assetsMissing: AssetsMissingRejection;
      /** Retry the exact rejected job body with per-digest acquisition consent. */
      readonly retryWithAssets: (
        digests: readonly string[],
      ) => Promise<DinksterSubmitResult>;
    };

/** Strictly decode the machine-readable job preflight rejection. */
export function parseAssetsMissingRejection(
  value: unknown,
): AssetsMissingRejection | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const body = value as Record<string, unknown>;
  if (body["error"] !== "assets-missing" || !Array.isArray(body["assets"]))
    return undefined;
  const assets: MissingAsset[] = [];
  const models: ModelDownloadRequirement[] = [];
  for (const raw of body["assets"]) {
    if (typeof raw !== "object" || raw === null) return undefined;
    const asset = raw as Record<string, unknown>;
    if (
      asset["digest"] === undefined &&
      typeof asset["name"] === "string" &&
      asset["name"].length > 0 &&
      !asset["name"].startsWith("/") &&
      !asset["name"].includes("\\") &&
      !asset["name"].split("/").includes("..") &&
      typeof asset["kind"] === "string" &&
      /^model\/[a-z][a-z0-9-]*$/.test(asset["kind"]) &&
      asset["status"] === "missing"
    ) {
      const sources = asset["sources"];
      if (
        sources !== undefined &&
        (!Array.isArray(sources) ||
          !sources.every((source) => typeof source === "string"))
      )
        return undefined;
      if (
        !models.some(
          (entry) =>
            entry.name === asset["name"] && entry.kind === asset["kind"],
        )
      )
        models.push({
          name: asset["name"],
          kind: asset["kind"],
          ...(Array.isArray(sources) && sources.length
            ? { sources: sources as string[] }
            : {}),
        });
      continue;
    }
    if (
      typeof asset["digest"] !== "string" ||
      typeof asset["name"] !== "string" ||
      (asset["status"] !== "missing" && asset["status"] !== "failed") ||
      !Array.isArray(asset["sources"]) ||
      !asset["sources"].every((source) => typeof source === "string") ||
      typeof asset["fetchable"] !== "boolean" ||
      (asset["worker"] !== undefined && typeof asset["worker"] !== "string") ||
      (asset["destination"] !== undefined &&
        typeof asset["destination"] !== "string") ||
      (asset["disabledLocations"] !== undefined &&
        (!Array.isArray(asset["disabledLocations"]) ||
          asset["disabledLocations"].length === 0 ||
          asset["fetchable"] !== false ||
          !asset["disabledLocations"].every(
            (id) => typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id),
          ))) ||
      (asset["detail"] !== undefined && typeof asset["detail"] !== "string") ||
      (asset["kind"] !== undefined && typeof asset["kind"] !== "string") ||
      (asset["size"] !== undefined &&
        (typeof asset["size"] !== "number" ||
          !Number.isInteger(asset["size"]) ||
          asset["size"] < 0)) ||
      (asset["packagedFrom"] !== undefined &&
        (!Array.isArray(asset["packagedFrom"]) ||
          !asset["packagedFrom"].every((pack) => typeof pack === "string")))
    )
      return undefined;
    assets.push({
      digest: asset["digest"],
      name: asset["name"],
      status: asset["status"],
      sources: asset["sources"] as string[],
      fetchable: asset["fetchable"],
      ...(typeof asset["worker"] === "string" ? { worker: asset["worker"] } : {}),
      ...(typeof asset["review"] === "string" ? { review: asset["review"] } : {}),
      ...(typeof asset["destination"] === "string"
        ? { destination: asset["destination"] }
        : {}),
      ...(Array.isArray(asset["disabledLocations"])
        ? { disabledLocations: asset["disabledLocations"] as string[] }
        : {}),
      ...(typeof asset["detail"] === "string"
        ? { detail: asset["detail"] }
        : {}),
      ...(typeof asset["kind"] === "string" ? { kind: asset["kind"] } : {}),
      ...(typeof asset["size"] === "number" ? { size: asset["size"] } : {}),
      ...(Array.isArray(asset["packagedFrom"])
        ? { packagedFrom: asset["packagedFrom"] as string[] }
        : {}),
    });
  }
  return {
    error: "assets-missing",
    assets,
    ...(models.length ? { models } : {}),
  };
}

// ---------------------------------------------------------------------------
// Workflow library wire (POST /api/assets + /api/library, additive d41fbd3)
// ---------------------------------------------------------------------------

export interface LibraryStorage {
  readonly temporaryBytes: number | null;
  readonly vaultBytes: number | null;
  readonly adoptedBytes: number | null;
  readonly reclaimableBytes: number | null;
  readonly collectionEnabled: boolean;
  readonly blocked: readonly string[];
  readonly policyAvailable: boolean;
  readonly limitBytes: number | null;
}

export interface LibraryStorageCleanup {
  readonly collectionEnabled: boolean;
  readonly blocked: readonly string[];
  readonly reclaimedBytes: number;
  readonly reclaimedFiles: number;
}

export function libraryStorage(value: unknown): LibraryStorage {
  if (
    !record(value) ||
    ![
      "temporaryBytes",
      "vaultBytes",
      "adoptedBytes",
      "reclaimableBytes",
      "limitBytes",
    ].every(
      (key) =>
        value[key] === null ||
        (typeof value[key] === "number" &&
          Number.isSafeInteger(value[key]) &&
          value[key] >= 0),
    ) ||
    typeof value["collectionEnabled"] !== "boolean" ||
    typeof value["policyAvailable"] !== "boolean" ||
    !Array.isArray(value["blocked"]) ||
    !value["blocked"].every((reason: unknown) => typeof reason === "string") ||
    value["limitBytes"] === 0 ||
    (!value["policyAvailable"] && value["limitBytes"] !== null)
  ) {
    throw new Error("Library storage response is malformed");
  }
  return value as unknown as LibraryStorage;
}

export interface ProjectNeeds {
  readonly canWrite?: boolean;
  readonly hasInstalledNodes?: boolean;
  /** Live saved-node facts; absent providers are distinct from unreadable records. */
  readonly nodeNeeds?: readonly {
    readonly node: string;
    readonly pack: string | null;
    readonly status: "available" | "incompatible" | "unknown";
    readonly reasons: readonly string[];
  }[];
  readonly packs: readonly {
    readonly pack: string;
    readonly version: string | null;
  }[];
  /** Installation facts are supplied only by a running engine. */
  readonly installed?: readonly {
    readonly pack: string;
    readonly version: string | null;
  }[];
  readonly extra: readonly string[];
  readonly unknown: readonly { readonly scope: string; readonly id: string }[];
  /** With nodeNeeds, separates unreadable records from readable missing attribution. */
  readonly unreadable?: readonly { readonly scope: string; readonly id: string }[];
}

export interface AccountProjectLink {
  readonly issuer: string;
  readonly id: string;
  readonly displayName?: string;
}

export interface AccountProjectChoices {
  readonly issuer: string;
  readonly projects: readonly {
    readonly id: string;
    readonly displayName: string | null;
  }[];
}

export interface ProjectCreation {
  readonly filesFolder?: string;
  /** Only an automatically proposed Files directory may be removed when empty. */
  readonly defaultFilesFolder?: boolean;
  readonly startWith?:
    | { readonly kind: "empty" }
    | {
        readonly kind: "workflow";
        readonly name: string;
        readonly content: string;
      }
    | { readonly kind: "project"; readonly project: string };
}

export class ProjectRevisionConflictError extends Error {
  readonly status = 409;
  readonly serverError = this.message;
}

export interface LibraryProject {
  readonly accountProject?: AccountProjectLink | null;
  readonly id: string;
  readonly uid?: string;
  readonly name: string;
  readonly created: string;
  /** Last successful opening, independent of the project's revision. */
  readonly lastOpenedAt?: string | null;
  readonly revision: number;
  readonly deleted: boolean;
  /** When the record last changed; for a deleted project, when it was deleted. */
  readonly modified?: string;
  /** The project's selected output folder, an absolute path; null when the process has none to name. */
  readonly folder?: string | null;
  /** The parent of the input and output folders chosen when the project was made. */
  readonly filesFolder?: string;
  readonly environment?:
    | ({ readonly id: string } & (
        | { readonly lastSnapshot: string; readonly lastRunAt: string }
        | { readonly lastSnapshot: null; readonly lastRunAt: null }
      ))
    | null;
}

export interface FolderRemovalPreview {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly writable: boolean;
  readonly createdByProject: string | null;
  readonly usedBy: readonly { readonly id: string; readonly name: string }[];
  readonly files: number | null;
  readonly bytes: number | null;
  readonly available: boolean;
  readonly canDelete?: boolean;
}

export interface ProjectRemoval {
  readonly project: LibraryProject;
  readonly workflows: number;
  readonly history: number;
  readonly runs: number;
  readonly folders: readonly FolderRemovalPreview[];
  readonly folderRevision: number;
  readonly projectFoldersRevision: number;
}

export interface FolderDeletion {
  readonly removed: boolean;
  readonly remainingFiles: number;
}

export interface ProjectDeletion {
  readonly deleted: true;
  readonly folders?: readonly (FolderDeletion & {
    readonly id: string;
    readonly path: string;
    readonly error?: string;
  })[];
}

export function decodeRemovalFolder(value: unknown): FolderRemovalPreview {
  const invalid = () => new Error("Malformed folder removal preview");
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw invalid();
  const row = value as Record<string, unknown>;
  if (
    !["id", "path", "name"].every(
      (key) => typeof row[key] === "string" && row[key] !== "",
    ) ||
    typeof row["writable"] !== "boolean" ||
    typeof row["available"] !== "boolean" ||
    !(
      row["createdByProject"] === null ||
      typeof row["createdByProject"] === "string"
    ) ||
    !["files", "bytes"].every(
      (key) =>
        row[key] === null ||
        (Number.isSafeInteger(row[key]) && Number(row[key]) >= 0),
    ) ||
    !Array.isArray(row["usedBy"]) ||
    !row["usedBy"].every(
      (owner: unknown) =>
        typeof owner === "object" &&
        owner !== null &&
        typeof (owner as Record<string, unknown>)["id"] === "string" &&
        typeof (owner as Record<string, unknown>)["name"] === "string",
    ) ||
    (row["canDelete"] !== undefined && typeof row["canDelete"] !== "boolean")
  )
    throw invalid();
  return row as unknown as FolderRemovalPreview;
}

/** One row of an asset list: an identity with its aliases and observations from permitted projects. */
export function decodeAssetCatalogEntry(
  raw: unknown,
  projects: readonly string[],
  endpoint: string,
): LocalAssetCatalogEntry {
  const asset = uploadedAssetRef(raw, undefined, endpoint);
  const row = raw as Record<string, unknown>;
  if (
    !Array.isArray(row["aliases"]) ||
    !row["aliases"].every((alias) => typeof alias === "string") ||
    !Array.isArray(row["observations"])
  )
    throw new Error(`${endpoint}: malformed response`);
  const observations = row["observations"].map((value): AssetObservation => {
    const ref = uploadedAssetRef(value, undefined, endpoint);
    const observation = value as Record<string, unknown>;
    const origin = observation["origin"];
    if (
      ref.digest !== asset.digest ||
      typeof observation["id"] !== "string" ||
      typeof observation["originalName"] !== "string" ||
      typeof observation["kind"] !== "string" ||
      typeof observation["project"] !== "string" ||
      !projects.includes(observation["project"]) ||
      typeof observation["created"] !== "number" ||
      !Number.isFinite(observation["created"]) ||
      observation["created"] < 0 ||
      typeof origin !== "object" ||
      origin === null ||
      Array.isArray(origin) ||
      !Object.values(origin).every((field) => typeof field === "string")
    ) {
      throw new Error(`${endpoint}: malformed observation`);
    }
    return {
      id: observation["id"],
      asset: ref,
      originalName: observation["originalName"],
      kind: observation["kind"],
      origin: { ...origin } as Record<string, string>,
      project: observation["project"],
      created: observation["created"],
    };
  });
  return { asset, aliases: [...row["aliases"]] as string[], observations };
}

export function decodeLibraryProject(value: unknown): LibraryProject {
  if (typeof value !== "object" || value === null)
    throw new Error("Malformed library project");
  const row = value as Record<string, unknown>;
  if (
    typeof row["id"] !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,63}$/.test(row["id"]) ||
    typeof row["name"] !== "string" ||
    row["name"].trim().length === 0 ||
    typeof row["created"] !== "string" ||
    !Number.isFinite(Date.parse(row["created"])) ||
    !Number.isSafeInteger(row["revision"]) ||
    Number(row["revision"]) < 1 ||
    typeof row["deleted"] !== "boolean"
  ) {
    throw new Error("Malformed library project");
  }
  const uid = row["uid"];
  if (
    uid !== undefined &&
    (typeof uid !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        uid,
      ))
  ) {
    throw new Error("Malformed library project identity");
  }
  const environment = row["environment"];
  if (environment !== undefined && environment !== null) {
    if (typeof environment !== "object" || Array.isArray(environment)) {
      throw new Error("Malformed library project environment");
    }
    const binding = environment as Record<string, unknown>;
    if (
      typeof binding["id"] !== "string" ||
      binding["id"].length === 0 ||
      !(
        (binding["lastSnapshot"] === null && binding["lastRunAt"] === null) ||
        (typeof binding["lastSnapshot"] === "string" &&
          binding["lastSnapshot"].length > 0 &&
          typeof binding["lastRunAt"] === "string" &&
          binding["lastRunAt"].length > 0)
      )
    ) {
      throw new Error("Malformed library project environment");
    }
  }
  const accountProject = row["accountProject"];
  let link: AccountProjectLink | null | undefined;
  if (accountProject === null) link = null;
  else if (accountProject !== undefined) {
    if (typeof accountProject !== "object" || Array.isArray(accountProject))
      throw new Error("Malformed library project account link");
    const record = accountProject as Record<string, unknown>;
    if (
      typeof record["issuer"] !== "string" ||
      !/^https?:\/\/[^\s]+$/.test(record["issuer"]) ||
      typeof record["id"] !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        record["id"],
      )
    ) {
      throw new Error("Malformed library project account link");
    }
    const displayName = record["displayName"];
    if (
      displayName !== undefined &&
      (typeof displayName !== "string" ||
        !displayName.trim() ||
        displayName.length > 2048)
    ) {
      throw new Error("Malformed library project account link");
    }
    link = {
      issuer: record["issuer"],
      id: record["id"],
      ...(displayName !== undefined ? { displayName } : {}),
    };
  }
  const folder = row["folder"];
  if (
    folder !== undefined &&
    folder !== null &&
    (typeof folder !== "string" || folder.length === 0)
  ) {
    throw new Error("Malformed library project folder");
  }
  const filesFolder = row["filesFolder"];
  if (
    filesFolder !== undefined &&
    (typeof filesFolder !== "string" || filesFolder.length === 0)
  ) {
    throw new Error("Malformed library project files folder");
  }
  const modified = row["modified"];
  if (
    modified !== undefined &&
    (typeof modified !== "string" || !Number.isFinite(Date.parse(modified)))
  ) {
    throw new Error("Malformed library project modification time");
  }
  const lastOpenedAt = row["lastOpenedAt"];
  if (
    lastOpenedAt !== undefined &&
    lastOpenedAt !== null &&
    (typeof lastOpenedAt !== "string" ||
      !Number.isFinite(Date.parse(lastOpenedAt)))
  ) {
    throw new Error("Malformed library project opening time");
  }
  return {
    ...(link === undefined ? {} : { accountProject: link }),
    id: row["id"],
    name: row["name"],
    created: row["created"],
    revision: row["revision"] as number,
    deleted: row["deleted"],
    ...(uid === undefined ? {} : { uid: uid as string }),
    ...(environment === undefined
      ? {}
      : {
          environment: environment as Exclude<
            LibraryProject["environment"],
            undefined
          >,
        }),
    ...(folder === undefined ? {} : { folder: folder as string | null }),
    ...(filesFolder === undefined
      ? {}
      : { filesFolder: filesFolder as string }),
    ...(modified === undefined ? {} : { modified: modified as string }),
    ...(lastOpenedAt === undefined
      ? {}
      : { lastOpenedAt: lastOpenedAt as string | null }),
  };
}

/** The engine's native account session (`GET /api/account`), not a collaboration session. */
export interface AccountStatus {
  /** False when hosted account services are not configured for this engine. */
  readonly available: boolean;
  readonly canStartSignIn: boolean;
  readonly signInUnavailableReason:
    | "account-unavailable"
    | "account-sign-in-requires-engine-machine"
    | null;
  readonly signedIn: boolean;
  /** Browser account page for ending computer sign-ins, never a credential. */
  readonly machinesUrl?: string;
  /** Non-secret revision of the engine-verified browser binding, absent on older engines. */
  readonly principalRevision?: string;
  readonly profile: {
    readonly displayName: string | null;
    readonly email: string | null;
  } | null;
  readonly signIn: "idle" | "pending" | "failed";
  /** A pending sign-in that will trust this engine's computer with the account's secrets. */
  readonly machineSignIn?: { readonly computerName: string };
  /** Why the last attempt failed, such as `account-sign-in-denied` or `account-sign-in-expired`. */
  readonly signInError?: string;
}

export function decodeAccountStatus(value: unknown): AccountStatus {
  const invalid = () => new Error("Malformed account status");
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw invalid();
  const row = value as Record<string, unknown>;
  const reason = row["signInUnavailableReason"];
  const profile = row["profile"];
  const signIn = row["signIn"] as Record<string, unknown> | null | undefined;
  const text = (field: unknown): string | null => {
    if (field !== null && typeof field !== "string") throw invalid();
    return field;
  };
  if (
    typeof row["available"] !== "boolean" ||
    typeof row["canStartSignIn"] !== "boolean" ||
    typeof row["signedIn"] !== "boolean" ||
    !(
      row["principalRevision"] === undefined ||
      (typeof row["principalRevision"] === "string" &&
        row["principalRevision"].length > 0)
    ) ||
    !(
      reason === null ||
      reason === "account-unavailable" ||
      reason === "account-sign-in-requires-engine-machine"
    ) ||
    !(
      profile === null ||
      (typeof profile === "object" && !Array.isArray(profile))
    ) ||
    typeof signIn !== "object" ||
    signIn === null ||
    !(
      signIn["state"] === "idle" ||
      signIn["state"] === "pending" ||
      signIn["state"] === "failed"
    )
  )
    throw invalid();
  const person = profile as Record<string, unknown> | null;
  const machinesUrl = row["machinesUrl"];
  if (machinesUrl !== undefined) {
    if (typeof machinesUrl !== "string") throw invalid();
    const address = new URL(machinesUrl);
    if (
      !["https:", "http:"].includes(address.protocol) ||
      address.username ||
      address.password
    )
      throw invalid();
  }
  return {
    available: row["available"],
    canStartSignIn: row["canStartSignIn"],
    signInUnavailableReason: reason,
    signedIn: row["signedIn"],
    ...(typeof machinesUrl === "string" ? { machinesUrl } : {}),
    ...(row["principalRevision"] === undefined
      ? {}
      : { principalRevision: row["principalRevision"] as string }),
    profile:
      person === null
        ? null
        : {
            displayName: text(person["displayName"]),
            email: text(person["email"]),
          },
    signIn: signIn["state"],
    ...(signIn["state"] === "pending" &&
    signIn["machineSignIn"] === true &&
    typeof signIn["computerName"] === "string"
      ? { machineSignIn: { computerName: signIn["computerName"] } }
      : {}),
    ...(signIn["state"] === "failed" && typeof signIn["error"] === "string"
      ? { signInError: signIn["error"] }
      : {}),
  };
}

/**
 * One scoped library record: mutable browse metadata (name/labels/folder)
 * pointing at immutable content bytes by digest. Renames never change
 * content identity; `revision` is the optimistic-concurrency token every
 * PATCH must present.
 */
export interface LibraryRecord {
  readonly id: string;
  readonly scope: string;
  readonly project?: string;
  readonly name: string;
  /** blake3:<64 hex> content digest; the bytes live at /api/assets/{digest}. */
  readonly digest: string;
  readonly mediaType: string;
  readonly labels: readonly string[];
  readonly created: number;
  readonly modified: number;
  readonly revision: number;
  readonly folder?: string;
}

export const IMAGE_DOCUMENT_MEDIA_TYPE =
  "application/vnd.dinkster.image-document+json";

export interface ImageDocumentDependency {
  readonly resourceId: string;
  readonly digest: string;
  readonly byteSize: number;
  readonly mediaType: "image/png" | "image/jpeg" | "image/webp";
  readonly width: number;
  readonly height: number;
  readonly colorSpace: "srgb";
  readonly channelDepth: 8;
  readonly alphaMode: "straight" | "premultiplied" | "opaque";
}

export interface AdoptedImageDocument {
  readonly digest: string;
  readonly mediaType: typeof IMAGE_DOCUMENT_MEDIA_TYPE;
  readonly byteSize: number;
  readonly dependencies: readonly ImageDocumentDependency[];
}

export const IMAGE_DOCUMENT_RENDER_PROFILE =
  "dinkster-image-document-v2-cpu-reference";
export const IMAGE_DOCUMENT_RENDER_ENCODING = "image/png;dinkster-canonical=1";

export interface ImageDocumentRenderProvenance {
  readonly documentDigest: string;
  readonly selector: string;
  readonly profile: typeof IMAGE_DOCUMENT_RENDER_PROFILE;
  readonly rendererContract: string;
  readonly encoding: typeof IMAGE_DOCUMENT_RENDER_ENCODING;
  readonly source: {
    readonly digest: string;
    readonly mediaType: typeof IMAGE_DOCUMENT_MEDIA_TYPE;
    readonly dependencies: readonly ImageDocumentDependency[];
  };
  readonly output: {
    readonly digest: string;
    readonly byteSize: number;
    readonly mediaType: "image/png";
    readonly width: number;
    readonly height: number;
    readonly encoding: typeof IMAGE_DOCUMENT_RENDER_ENCODING;
  };
}

export interface RenderedImageDocument {
  readonly cacheKey: string;
  readonly cached: boolean;
  readonly asset: MediaAssetRef;
  readonly provenance: ImageDocumentRenderProvenance;
}

const IMAGE_DOCUMENT_DIGEST = /^blake3:[0-9a-f]{64}$/;
const IMAGE_DOCUMENT_RESOURCE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const IMAGE_DOCUMENT_ALPHA_MODES = new Set([
  "straight",
  "premultiplied",
  "opaque",
]);

export function imageDocumentDependencies(
  value: unknown,
): readonly ImageDocumentDependency[] | undefined {
  if (!Array.isArray(value) || value.length > 8_192) return undefined;
  const decoded: ImageDocumentDependency[] = [];
  const resourceIds = new Set<string>();
  for (const candidate of value) {
    if (
      typeof candidate !== "object" ||
      candidate === null ||
      Array.isArray(candidate)
    )
      return undefined;
    const row = candidate as Record<string, unknown>;
    const resourceId = row["resourceId"];
    const digest = row["digest"];
    const byteSize = row["byteSize"];
    const mediaType = row["mediaType"];
    const width = row["width"];
    const height = row["height"];
    const alphaMode = row["alphaMode"];
    if (
      typeof resourceId !== "string" ||
      resourceId === "" ||
      resourceIds.has(resourceId) ||
      typeof digest !== "string" ||
      !IMAGE_DOCUMENT_DIGEST.test(digest) ||
      typeof byteSize !== "number" ||
      !Number.isSafeInteger(byteSize) ||
      byteSize < 1 ||
      typeof mediaType !== "string" ||
      !IMAGE_DOCUMENT_RESOURCE_TYPES.has(mediaType) ||
      typeof width !== "number" ||
      !Number.isSafeInteger(width) ||
      width < 1 ||
      width > 16_384 ||
      typeof height !== "number" ||
      !Number.isSafeInteger(height) ||
      height < 1 ||
      height > 16_384 ||
      width * height > 100_000_000 ||
      row["colorSpace"] !== "srgb" ||
      row["channelDepth"] !== 8 ||
      typeof alphaMode !== "string" ||
      !IMAGE_DOCUMENT_ALPHA_MODES.has(alphaMode)
    )
      return undefined;
    resourceIds.add(resourceId);
    decoded.push({
      resourceId,
      digest,
      byteSize,
      mediaType: mediaType as ImageDocumentDependency["mediaType"],
      width,
      height,
      colorSpace: "srgb",
      channelDepth: 8,
      alphaMode: alphaMode as ImageDocumentDependency["alphaMode"],
    });
  }
  return decoded;
}

export function adoptedImageDocument(
  value: unknown,
): AdoptedImageDocument | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const row = value as Record<string, unknown>;
  const dependencies = imageDocumentDependencies(row["dependencies"]);
  return typeof row["digest"] === "string" &&
    IMAGE_DOCUMENT_DIGEST.test(row["digest"]) &&
    row["mediaType"] === IMAGE_DOCUMENT_MEDIA_TYPE &&
    typeof row["byteSize"] === "number" &&
    Number.isSafeInteger(row["byteSize"]) &&
    row["byteSize"] > 0 &&
    dependencies !== undefined
    ? {
        digest: row["digest"],
        mediaType: IMAGE_DOCUMENT_MEDIA_TYPE,
        byteSize: row["byteSize"],
        dependencies,
      }
    : undefined;
}

export function renderedImageDocument(
  value: unknown,
): RenderedImageDocument | undefined {
  if (
    !record(value) ||
    !exactKeys(value, ["cacheKey", "cached", "asset", "provenance"]) ||
    typeof value["cacheKey"] !== "string" ||
    !IMAGE_DOCUMENT_DIGEST.test(value["cacheKey"]) ||
    typeof value["cached"] !== "boolean" ||
    !record(value["asset"]) ||
    !record(value["provenance"])
  ) {
    return undefined;
  }
  const asset = value["asset"];
  const provenance = value["provenance"];
  if (
    !exactKeys(asset, ["digest", "name", "size", "mediaType", "virtualPath"]) ||
    typeof asset["digest"] !== "string" ||
    !IMAGE_DOCUMENT_DIGEST.test(asset["digest"]) ||
    !nonemptyString(asset["name"]) ||
    !integerNonnegative(asset["size"]) ||
    asset["size"] < 1 ||
    asset["mediaType"] !== "image/png" ||
    typeof asset["virtualPath"] !== "string" ||
    !exactKeys(provenance, [
      "documentDigest",
      "selector",
      "profile",
      "rendererContract",
      "encoding",
      "source",
      "output",
    ]) ||
    typeof provenance["documentDigest"] !== "string" ||
    !IMAGE_DOCUMENT_DIGEST.test(provenance["documentDigest"]) ||
    !nonemptyString(provenance["selector"]) ||
    provenance["profile"] !== IMAGE_DOCUMENT_RENDER_PROFILE ||
    !nonemptyString(provenance["rendererContract"]) ||
    provenance["encoding"] !== IMAGE_DOCUMENT_RENDER_ENCODING ||
    !record(provenance["source"]) ||
    !record(provenance["output"])
  )
    return undefined;
  const source = provenance["source"];
  const output = provenance["output"];
  const dependencies = imageDocumentDependencies(source["dependencies"]);
  if (
    !exactKeys(source, ["digest", "mediaType", "dependencies"]) ||
    source["digest"] !== provenance["documentDigest"] ||
    source["mediaType"] !== IMAGE_DOCUMENT_MEDIA_TYPE ||
    dependencies === undefined ||
    !exactKeys(output, [
      "digest",
      "byteSize",
      "mediaType",
      "width",
      "height",
      "encoding",
    ]) ||
    output["digest"] !== asset["digest"] ||
    output["byteSize"] !== asset["size"] ||
    output["mediaType"] !== "image/png" ||
    !integerNonnegative(output["width"]) ||
    output["width"] < 1 ||
    !integerNonnegative(output["height"]) ||
    output["height"] < 1 ||
    output["width"] * output["height"] > 4_194_304 ||
    output["encoding"] !== IMAGE_DOCUMENT_RENDER_ENCODING
  )
    return undefined;
  return {
    cacheKey: value["cacheKey"],
    cached: value["cached"],
    asset: {
      digest: asset["digest"],
      name: asset["name"],
      size: asset["size"],
      mediaType: "image/png",
      virtualPath: asset["virtualPath"],
    },
    provenance: {
      documentDigest: provenance["documentDigest"],
      selector: provenance["selector"],
      profile: IMAGE_DOCUMENT_RENDER_PROFILE,
      rendererContract: provenance["rendererContract"],
      encoding: IMAGE_DOCUMENT_RENDER_ENCODING,
      source: {
        digest: source["digest"],
        mediaType: IMAGE_DOCUMENT_MEDIA_TYPE,
        dependencies,
      },
      output: {
        digest: asset["digest"],
        byteSize: asset["size"],
        mediaType: "image/png",
        width: output["width"],
        height: output["height"],
        encoding: IMAGE_DOCUMENT_RENDER_ENCODING,
      },
    },
  };
}

/** Structural gate for wire records; non-conforming entries are skipped. */
export const isLibraryRecord = (v: unknown): v is LibraryRecord => {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r["id"] === "string" &&
    typeof r["scope"] === "string" &&
    typeof r["name"] === "string" &&
    typeof r["digest"] === "string" &&
    typeof r["mediaType"] === "string" &&
    Array.isArray(r["labels"]) &&
    (r["labels"] as unknown[]).every((label) => typeof label === "string") &&
    typeof r["created"] === "number" &&
    Number.isFinite(r["created"]) &&
    typeof r["modified"] === "number" &&
    Number.isFinite(r["modified"]) &&
    typeof r["revision"] === "number" &&
    Number.isSafeInteger(r["revision"]) &&
    r["revision"] >= 0
  );
};

/** One page of library records; cursor absent = exhausted (query-bound). */
export interface LibraryPage {
  readonly records: readonly LibraryRecord[];
  readonly cursor?: string;
}

/** Browse-only pack template descriptor; omitted arrays mean no values. */
export interface TemplateDescriptor {
  readonly pack: string;
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly family?: string;
  readonly models?: readonly string[];
  readonly thumbnail?: { readonly digest: string; readonly mediaType: string };
  /** Pack-local asset ids, joined against PackInfo.assets by consumers. */
  readonly assets?: readonly string[];
  readonly digest: string;
}

export interface TemplatePage {
  readonly templates: readonly TemplateDescriptor[];
  readonly cursor?: string;
}

export const templateDescriptor = (value: unknown): TemplateDescriptor | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const r = value as Record<string, unknown>;
  if (
    typeof r["pack"] !== "string" ||
    typeof r["id"] !== "string" ||
    typeof r["name"] !== "string" ||
    typeof r["digest"] !== "string"
  )
    return undefined;
  const strings = (v: unknown): readonly string[] | undefined =>
    Array.isArray(v) && v.every((x) => typeof x === "string")
      ? (v as readonly string[])
      : undefined;
  return {
    pack: r["pack"],
    id: r["id"],
    name: r["name"],
    digest: r["digest"],
    ...(typeof r["description"] === "string"
      ? { description: r["description"] }
      : {}),
    ...(strings(r["tags"]) !== undefined ? { tags: strings(r["tags"])! } : {}),
    ...(typeof r["family"] === "string" ? { family: r["family"] } : {}),
    ...(strings(r["models"]) !== undefined
      ? { models: strings(r["models"])! }
      : {}),
    ...(typeof r["thumbnail"] === "object" &&
    r["thumbnail"] !== null &&
    typeof (r["thumbnail"] as Record<string, unknown>)["digest"] === "string" &&
    typeof (r["thumbnail"] as Record<string, unknown>)["mediaType"] === "string"
      ? { thumbnail: r["thumbnail"] as { digest: string; mediaType: string } }
      : {}),
    ...(strings(r["assets"]) !== undefined
      ? { assets: strings(r["assets"])! }
      : {}),
  };
};

export interface DocsAssetDescriptor {
  readonly digest: string;
  readonly mediaType: string;
  readonly width?: number;
  readonly height?: number;
}

export interface DocsLocaleDescriptor {
  readonly title: string;
  readonly summary: string;
  readonly digest: string;
  readonly schemaVersion?: number;
  /** Keys are exact pack-relative Markdown sources beginning with assets/. */
  readonly assets: Readonly<Record<string, DocsAssetDescriptor>>;
}

export interface DocsDescriptor {
  readonly pack: string;
  readonly kind: "node" | "guide";
  readonly id: string;
  readonly defaultLocale: string;
  readonly locales: Readonly<Record<string, DocsLocaleDescriptor>>;
  readonly guideKind?: "tour";
  readonly order?: number;
  readonly tags?: readonly string[];
}

export interface DocsPage {
  readonly docs: readonly DocsDescriptor[];
  readonly cursor?: string;
}

const SHA256_DIGEST = /^sha256:[0-9a-f]{64}$/;
export const DOCS_PAGE_CACHE_MAX = 64;

export const docsDescriptor = (value: unknown): DocsDescriptor | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record["pack"] !== "string" ||
    record["pack"] === "" ||
    (record["kind"] !== "node" && record["kind"] !== "guide") ||
    typeof record["id"] !== "string" ||
    record["id"] === "" ||
    typeof record["defaultLocale"] !== "string" ||
    record["defaultLocale"] === "" ||
    typeof record["locales"] !== "object" ||
    record["locales"] === null ||
    Array.isArray(record["locales"])
  )
    return undefined;
  const locales: Record<string, DocsLocaleDescriptor> = {};
  for (const [locale, rawLocale] of Object.entries(record["locales"])) {
    if (
      locale === "" ||
      typeof rawLocale !== "object" ||
      rawLocale === null ||
      Array.isArray(rawLocale)
    )
      return undefined;
    const entry = rawLocale as Record<string, unknown>;
    if (
      typeof entry["title"] !== "string" ||
      entry["title"] === "" ||
      typeof entry["summary"] !== "string" ||
      typeof entry["digest"] !== "string" ||
      !SHA256_DIGEST.test(entry["digest"]) ||
      typeof entry["assets"] !== "object" ||
      entry["assets"] === null ||
      Array.isArray(entry["assets"]) ||
      (record["kind"] !== "node" && entry["schemaVersion"] !== undefined) ||
      (entry["schemaVersion"] !== undefined &&
        (!Number.isSafeInteger(entry["schemaVersion"]) ||
          (entry["schemaVersion"] as number) < 1))
    )
      return undefined;
    const assets: Record<string, DocsAssetDescriptor> = {};
    for (const [source, rawAsset] of Object.entries(entry["assets"])) {
      if (
        !source.startsWith("assets/") ||
        typeof rawAsset !== "object" ||
        rawAsset === null ||
        Array.isArray(rawAsset)
      )
        return undefined;
      const asset = rawAsset as Record<string, unknown>;
      if (
        typeof asset["digest"] !== "string" ||
        !SHA256_DIGEST.test(asset["digest"]) ||
        typeof asset["mediaType"] !== "string" ||
        asset["mediaType"] === ""
      )
        return undefined;
      assets[source] = {
        digest: asset["digest"],
        mediaType: asset["mediaType"],
        ...(typeof asset["width"] === "number" &&
        asset["width"] > 0 &&
        Number.isFinite(asset["width"]) &&
        typeof asset["height"] === "number" &&
        asset["height"] > 0 &&
        Number.isFinite(asset["height"])
          ? { width: asset["width"], height: asset["height"] }
          : {}),
      };
    }
    locales[locale] = {
      title: entry["title"],
      summary: entry["summary"],
      digest: entry["digest"],
      ...(entry["schemaVersion"] !== undefined
        ? { schemaVersion: entry["schemaVersion"] as number }
        : {}),
      assets,
    };
  }
  if (locales[record["defaultLocale"]] === undefined) return undefined;
  if (
    record["guideKind"] !== undefined &&
    (record["kind"] !== "guide" || record["guideKind"] !== "tour")
  )
    return undefined;
  if (record["order"] !== undefined && !Number.isFinite(record["order"]))
    return undefined;
  if (
    record["tags"] !== undefined &&
    (!Array.isArray(record["tags"]) ||
      !record["tags"].every((tag) => typeof tag === "string"))
  )
    return undefined;
  return {
    pack: record["pack"],
    kind: record["kind"],
    id: record["id"],
    defaultLocale: record["defaultLocale"],
    locales,
    ...(record["guideKind"] === "tour" ? { guideKind: "tour" as const } : {}),
    ...(typeof record["order"] === "number" ? { order: record["order"] } : {}),
    ...(Array.isArray(record["tags"])
      ? { tags: record["tags"] as string[] }
      : {}),
  };
};

// ---------------------------------------------------------------------------
// Persistent execution history wire (/api/history, additive b0484be/4d861cc)
// ---------------------------------------------------------------------------

/**
 * One durable terminal run. Optional fields are omitted-when-absent (never
 * null) by contract. `error` is the job wire's structured payload
 * ({"kind": "validation"|"execution"|"internal", ...}); only `message` is
 * relied on for display, everything else passes through.
 */
export interface HistoryRunRecord {
  readonly runId: string;
  /** Server-assigned global job identity; carries the same value as runId. */
  readonly jobRef: string;
  readonly scope: string;
  readonly clientId: string;
  readonly jobId: string;
  readonly state: "completed" | "failed" | "cancelled" | "interrupted";
  readonly attemptId?: number;
  readonly priority: number;
  readonly submittedAt: number;
  readonly finishedAt: number;
  readonly executed: number;
  readonly cached: number;
  readonly skipped: number;
  readonly startedAt?: number;
  /** blake3:<64 hex> digest of the producing workflow document asset. */
  readonly sourceDocument?: string;
  /** The workflow's name when the run was submitted; absent when none was recorded. */
  readonly workflowName?: string;
  readonly principalId?: string;
  readonly principalKind?: "human" | "agent";
  readonly nodeReceipts?: readonly NodeExecutionReceipt[];
  readonly thumbnail?: MediaAssetRef;
  readonly error?: {
    readonly kind?: string;
    readonly message?: string;
  } & Record<string, unknown>;
}

export interface NodeExecutionReceipt {
  readonly nodeId: string;
  readonly disposition:
    | "executed"
    | "cached"
    | "failed"
    | "skipped"
    | "interrupted";
  readonly executionArm?: ExecutionArm;
  readonly provider?: string;
  readonly pack?: string;
  readonly worker?: string;
}

/**
 * Terminal states the history surface records (and its state filter
 * accepts). 'interrupted' marks a job the server swept after a restart:
 * it was queued or running when the process died, was NOT re-run, and
 * carries error.phase ('queued' | 'running') telling which.
 */
export const HISTORY_STATES = [
  "completed",
  "failed",
  "cancelled",
  "interrupted",
] as const;

/** Structural gate for wire records; non-conforming entries are skipped. */
export const decodeHistoryRun = (v: unknown): HistoryRunRecord | undefined => {
  if (typeof v !== "object" || v === null) return undefined;
  const r = v as Record<string, unknown>;
  const receipts = r["nodeReceipts"];
  const receiptsValid =
    receipts === undefined ||
    (Array.isArray(receipts) &&
      receipts.every((receipt) => {
        if (typeof receipt !== "object" || receipt === null) return false;
        const item = receipt as Record<string, unknown>;
        return (
          typeof item["nodeId"] === "string" &&
          ["executed", "cached", "failed", "skipped", "interrupted"].includes(
            String(item["disposition"]),
          ) &&
          (item["executionArm"] === undefined ||
            item["executionArm"] === "native" ||
            item["executionArm"] === "comfyui") &&
          (item["provider"] === undefined ||
            (typeof item["provider"] === "string" &&
              item["provider"] !== "")) &&
          (item["pack"] === undefined ||
            (typeof item["pack"] === "string" && item["pack"] !== "")) &&
          (item["worker"] === undefined ||
            (typeof item["worker"] === "string" && item["worker"] !== ""))
        );
      }));
  if (
    !(
      typeof r["runId"] === "string" &&
      typeof r["jobRef"] === "string" &&
      typeof r["scope"] === "string" &&
      typeof r["clientId"] === "string" &&
      typeof r["jobId"] === "string" &&
      (HISTORY_STATES as readonly string[]).includes(r["state"] as string) &&
      (r["attemptId"] === undefined ||
        (Number.isSafeInteger(r["attemptId"]) && (r["attemptId"] as number) >= 1)) &&
      typeof r["priority"] === "number" &&
      Number.isFinite(r["priority"]) &&
      typeof r["submittedAt"] === "number" &&
      Number.isFinite(r["submittedAt"]) &&
      typeof r["finishedAt"] === "number" &&
      Number.isFinite(r["finishedAt"]) &&
      typeof r["executed"] === "number" &&
      typeof r["cached"] === "number" &&
      typeof r["skipped"] === "number" &&
      (r["workflowName"] === undefined ||
        (typeof r["workflowName"] === "string" && r["workflowName"] !== "")) &&
      receiptsValid
    )
  )
    return undefined;
  const {
    principalId: _wirePrincipalId,
    principalKind: _wirePrincipalKind,
    thumbnail: wireThumbnail,
    workflowName: wireWorkflowName,
    ...record
  } = r;
  let thumbnail: MediaAssetRef | undefined;
  if (
    typeof wireThumbnail === "object" &&
    wireThumbnail !== null &&
    !Array.isArray(wireThumbnail)
  ) {
    const asset = wireThumbnail as Record<string, unknown>;
    if (
      typeof asset["digest"] === "string" &&
      /^blake3:[0-9a-f]{64}$/.test(asset["digest"]) &&
      typeof asset["name"] === "string" &&
      typeof asset["virtualPath"] === "string" &&
      typeof asset["size"] === "number" &&
      Number.isSafeInteger(asset["size"]) &&
      asset["size"] >= 0 &&
      typeof asset["mediaType"] === "string" &&
      /^(image|video)\//.test(asset["mediaType"])
    ) {
      thumbnail = asset as MediaAssetRef;
    }
  }
  return {
    ...record,
    ...(thumbnail === undefined ? {} : { thumbnail }),
    ...(wireWorkflowName === undefined
      ? {}
      : { workflowName: wireWorkflowName }),
    ...(typeof r["principalId"] === "string"
      ? { principalId: r["principalId"] }
      : {}),
    ...(r["principalKind"] === "human" || r["principalKind"] === "agent"
      ? { principalKind: r["principalKind"] }
      : {}),
  } as unknown as HistoryRunRecord;
};

/** One page of history runs; cursor absent = exhausted (query-bound). */
export interface HistoryPage {
  readonly records: readonly HistoryRunRecord[];
  readonly cursor?: string;
}

export { uuidv4 } from "@dinkster/core";
