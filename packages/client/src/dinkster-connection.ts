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
  const nodes: Record<
    string,
    {
      nodeType: string;
      inputs: Record<string, DinksterInputWire>;
      outputMembers?: Readonly<Record<string, readonly string[]>>;
      slotVariants?: Readonly<Record<string, string>>;
    }
  > = {};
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
    // Stored dynamic choices pass through verbatim; the compiler owns their
    // materialized paths and validation.
    nodes[nodeId] = {
      nodeType: node.class_type,
      inputs,
      ...(node.outputMembers ? { outputMembers: node.outputMembers } : {}),
      ...(node.slotVariants ? { slotVariants: node.slotVariants } : {}),
    };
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

function emptyDiagnostics(): DinksterDiagnostics {
  return {
    replacementProblems: [],
    compatSkips: [],
    packInferenceUnavailable: [],
  };
}

function readUnavailableInference(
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

function decodePackSettings(raw: unknown): PackSettings | undefined {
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

const record = (value: unknown): value is Record<string, unknown> =>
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
const requiredAndOptionalKeys = (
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

function decodeMemoryStatus(value: unknown): MemoryStatus | undefined {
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

function decodeRuntimeSettingsError(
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
      `schema wire version mismatch: this build decodes ${DINKSTER_SCHEMA_WIRE_VERSION}; the server encodes ${String(serverWire)}; engine version ${serverVersion ?? "unknown"}`,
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
}

export class PrincipalsError extends Error {
  constructor(
    readonly status: number,
    readonly serverError?: string,
  ) {
    super(serverError ?? `principals request failed: ${status}`);
  }
}

function decodePermissionCategories(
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

function decodePrincipalSummary(value: unknown): PrincipalSummary | undefined {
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
  };
}

function isReplacementProblem(v: unknown): v is ReplacementProblem {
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

function isCompatSkip(v: unknown): v is CompatSkip {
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
function decodeJobArtifacts(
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

const responseDiagnostic = (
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

const responsePayload = async (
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

const decodeMachine = (value: unknown): MachineInfo | undefined => {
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
  readonly deviceQualifiers: readonly string[];
}

const decodeWorkers = (value: unknown): readonly WorkerInfo[] | undefined => {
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
    const deviceQualifiers = worker["deviceQualifiers"];
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      names.has(name) ||
      typeof status !== "string" ||
      status.length === 0 ||
      !Array.isArray(routedNodeTypes) ||
      !routedNodeTypes.every((entry) => typeof entry === "string") ||
      !Array.isArray(deviceQualifiers) ||
      !deviceQualifiers.every((entry) => typeof entry === "string")
    )
      return undefined;
    names.add(name);
    decoded.push({
      name,
      status,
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

const decodeExecutionSubmitter = (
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
 * fetched job record. Undefined when the server predates the journal
 * contract (no jobRef/runId on the job wire).
 */
export function runJournalIdentity(
  job: DinksterJobRecord,
): { readonly runId: string; readonly scope: string } | undefined {
  const runId =
    typeof job.jobRef === "string" && job.jobRef !== ""
      ? job.jobRef
      : typeof job.runId === "string" && job.runId !== ""
        ? job.runId
        : undefined;
  if (runId === undefined) return undefined;
  return {
    runId,
    scope:
      typeof job.scope === "string" && job.scope !== "" ? job.scope : "local",
  };
}

/** Server caps journal pages at 1000 records; ask for full pages. */
const RUN_JOURNAL_PAGE_LIMIT = 1000;
/** Upper bound on pages per backfill pass; the cursor resumes on the next pass. */
const RUN_JOURNAL_MAX_PAGES = 20;

export interface MissingAsset {
  readonly digest: string;
  readonly name: string;
  readonly status: "missing" | "failed";
  readonly sources: readonly string[];
  readonly fetchable: boolean;
  readonly destination?: string;
  readonly disabledLocations?: readonly string[];
  readonly detail?: string;
  readonly kind?: string;
  readonly size?: number;
  readonly packagedFrom?: readonly string[];
}

export interface PackPreparationProgress {
  readonly sequence: number;
  readonly stage: string;
  readonly completed: number;
  readonly total: number;
}

export type PackInstallPlan = {
  readonly plan: Readonly<Record<string, unknown>> & {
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
} & (
  | { readonly confirmation: string; readonly commands?: undefined }
  | { readonly confirmation?: undefined; readonly commands: readonly string[] }
);

export interface PackInstallResult {
  readonly generation: number;
  readonly activation: {
    readonly epoch: number;
    readonly added: readonly string[];
    readonly removed: readonly string[];
    readonly reloaded: readonly string[];
    readonly unchanged: readonly string[];
  };
}

export class PackInstallError extends Error {
  constructor(
    readonly status: number,
    readonly body: Readonly<Record<string, unknown>> | undefined,
  ) {
    super(
      typeof body?.["detail"] === "string" && body["detail"] !== ""
        ? body["detail"]
        : typeof body?.["error"] === "string"
          ? body["error"]
          : `Pack installation request failed: ${status}`,
    );
  }
}

export class PackPreparationError extends Error {}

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
  readonly saveError?: string;
}

function validFolderSize(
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
   * select the output mount). A response that omits it (an older backend)
   * decodes as false so such servers degrade safely to read-only; a
   * present non-boolean is malformed, never a silent default.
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

function decodeModelLocationChildren(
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

function decodeModelFolderInspection(value: unknown): ModelFolderInspection {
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

function decodeModelSettingsState(value: unknown): ModelSettingsState {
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

const uploadedAssetRef = (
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

function parseAssetGuessMatches(value: unknown): readonly AssetGuessMatch[] {
  if (
    typeof value !== "object" ||
    value === null ||
    !Array.isArray((value as Record<string, unknown>)["matches"])
  )
    throw new Error("POST /api/assets/guess: malformed response");
  return (value as { matches: unknown[] }).matches.map((raw) => {
    if (typeof raw !== "object" || raw === null)
      throw new Error("POST /api/assets/guess: malformed match");
    const match = raw as Record<string, unknown>;
    if (
      typeof match["query"] !== "string" ||
      !Array.isArray(match["candidates"])
    )
      throw new Error("POST /api/assets/guess: malformed match");
    const candidates = match["candidates"].map((entry): AssetGuessCandidate => {
      if (typeof entry !== "object" || entry === null)
        throw new Error("POST /api/assets/guess: malformed candidate");
      const c = entry as Record<string, unknown>;
      if (
        typeof c["digest"] !== "string" ||
        typeof c["name"] !== "string" ||
        typeof c["confidence"] !== "string" ||
        typeof c["held"] !== "boolean"
      )
        throw new Error("POST /api/assets/guess: malformed candidate");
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
        throw new Error("POST /api/assets/guess: malformed candidate");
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
  readonly models?: readonly ModelRequirement[];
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
  const models: ModelRequirement[] = [];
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
      if (
        !models.some(
          (entry) =>
            entry.name === asset["name"] && entry.kind === asset["kind"],
        )
      )
        models.push({ name: asset["name"], kind: asset["kind"] });
      continue;
    }
    if (
      typeof asset["digest"] !== "string" ||
      typeof asset["name"] !== "string" ||
      (asset["status"] !== "missing" && asset["status"] !== "failed") ||
      !Array.isArray(asset["sources"]) ||
      !asset["sources"].every((source) => typeof source === "string") ||
      typeof asset["fetchable"] !== "boolean" ||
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

function libraryStorage(value: unknown): LibraryStorage {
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
  /** Automatic recovery of a legacy browser list cannot resurrect a deleted ID. */
  readonly browserImport?: true;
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

function decodeRemovalFolder(value: unknown): FolderRemovalPreview {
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
function decodeAssetCatalogEntry(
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

function decodeLibraryProject(value: unknown): LibraryProject {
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

function decodeAccountStatus(value: unknown): AccountStatus {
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

function imageDocumentDependencies(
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

function adoptedImageDocument(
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

function renderedImageDocument(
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
const isLibraryRecord = (v: unknown): v is LibraryRecord => {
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

const templateDescriptor = (value: unknown): TemplateDescriptor | undefined => {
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
const DOCS_PAGE_CACHE_MAX = 64;

const docsDescriptor = (value: unknown): DocsDescriptor | undefined => {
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
  /**
   * Server-assigned global job identity (Dinkster 258382e). Carries the same
   * value as runId (jobRef IS the promoted run_id); key off jobRef where
   * present, runId is the legacy alias. Absent on pre-jobRef servers.
   */
  readonly jobRef?: string;
  readonly scope: string;
  readonly clientId: string;
  readonly jobId: string;
  readonly state: "completed" | "failed" | "cancelled" | "interrupted";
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
const decodeHistoryRun = (v: unknown): HistoryRunRecord | undefined => {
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
      typeof r["scope"] === "string" &&
      typeof r["clientId"] === "string" &&
      typeof r["jobId"] === "string" &&
      (HISTORY_STATES as readonly string[]).includes(r["state"] as string) &&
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
  async checkModelPresence(
    models: readonly ModelRequirement[],
    signal?: AbortSignal,
  ): Promise<readonly ModelPresence[]> {
    const rows: ModelPresence[] = [];
    for (let offset = 0; offset < models.length; offset += 256) {
      const batch = models.slice(offset, offset + 256);
      const response = await this.fetchFn(
        `${this.baseUrl}/api/models/presence`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            models: batch,
            project: this.project ?? "default",
            scope: "local",
          }),
          ...(signal === undefined ? {} : { signal }),
        },
      );
      if (!response.ok) throw await requestFailure(response);
      rows.push(...decodeModelPresence(await response.json(), batch));
    }
    return rows;
  }

  async planModelDownload(
    requirement: ModelDownloadRequirement,
    signal?: AbortSignal,
    source?: string,
    location?: string,
  ): Promise<ModelDownloadPlan> {
    return decodeModelDownloadPlan(
      await this.modelDownloadRequest(
        "plan",
        "POST",
        {
          name: requirement.name,
          kind: requirement.kind,
          project: this.project ?? "default",
          scope: "local",
          ...(requirement.asset === undefined
            ? {}
            : { asset: requirement.asset }),
          ...(source === undefined ? {} : { source }),
          ...(location === undefined ? {} : { location }),
        },
        signal,
      ),
    );
  }

  async startModelDownload(
    planId: string,
    signal?: AbortSignal,
  ): Promise<ModelDownloadJob> {
    return decodeModelDownloadJob(
      await this.modelDownloadRequest(
        "start",
        "POST",
        { planId, consent: true },
        signal,
      ),
    );
  }

  async fetchModelDownloads(signal?: AbortSignal): Promise<{
    readonly instance: string;
    readonly jobs: readonly ModelDownloadJob[];
  }> {
    return decodeModelDownloadJobs(
      await this.modelDownloadRequest("", "GET", undefined, signal),
    );
  }

  async fetchModelDownload(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<ModelDownloadJob | undefined> {
    const raw = await this.modelDownloadRequest(
      encodeURIComponent(jobId),
      "GET",
      undefined,
      signal,
    );
    return raw === undefined ? undefined : decodeModelDownloadJob(raw);
  }

  async cancelModelDownload(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<ModelDownloadJob> {
    return decodeModelDownloadJob(
      await this.modelDownloadRequest(
        encodeURIComponent(jobId),
        "DELETE",
        undefined,
        signal,
      ),
    );
  }

  private async modelDownloadRequest(
    path: string,
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return requestWithDeadline(
      async (deadline) => {
        const res = await this.fetchFn(
          `${this.baseUrl}/api/models/downloads${path ? `/${path}` : ""}?scope=local`,
          {
            method,
            signal: deadline,
            cache: "no-store",
            ...(body === undefined
              ? {}
              : {
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
                }),
          },
        );
        if (res.status === 404 && method === "GET" && path) return undefined;
        if (!res.ok) {
          const raw: unknown = await res
            .clone()
            .json()
            .catch(() => undefined);
          if (
            path === "plan" &&
            res.status === 409 &&
            record(raw) &&
            (raw["error"] === "credential-required" ||
              raw["error"] === "provider-grant-required" ||
              raw["error"] === "civitai-access-required" ||
              raw["error"] === "model-hidden")
          )
            return {
              ...raw,
              status: raw["error"],
              ...(typeof body?.["source"] === "string"
                ? { source: body["source"] }
                : {}),
            };
          if (
            path === "start" &&
            res.status === 409 &&
            record(raw) &&
            raw["error"] === "model-download-busy"
          )
            throw new ModelDownloadBusyError();
          throw await requestFailure(res);
        }
        return res.json() as Promise<unknown>;
      },
      "Model download request timed out. Reconnect to inspect the existing job before retrying.",
      signal,
    );
  }

  async fetchModelProvider(signal?: AbortSignal): Promise<ModelProviderStatus> {
    return decodeModelProviderStatus(
      await this.modelProviderRequest("", "GET", undefined, signal),
    );
  }

  async saveModelProviderToken(
    token: string,
    signal?: AbortSignal,
  ): Promise<ModelProviderStatus> {
    return decodeModelProviderStatus(
      await this.modelProviderRequest("", "PUT", { token }, signal),
    );
  }

  async forgetModelProvider(
    signal?: AbortSignal,
  ): Promise<ModelProviderStatus> {
    return decodeModelProviderStatus(
      await this.modelProviderRequest("", "DELETE", undefined, signal),
    );
  }

  async startModelProviderSignIn(
    method: "pkce" | "device",
    signal?: AbortSignal,
  ): Promise<ModelProviderSignIn> {
    return decodeModelProviderSignIn(
      await this.modelProviderRequest("/sign-in", "POST", { method }, signal),
    );
  }

  async pollModelProviderSignIn(
    flowId: string,
    signal?: AbortSignal,
  ): Promise<ModelProviderPoll> {
    return decodeModelProviderPoll(
      await this.modelProviderRequest(
        `/sign-in/${encodeURIComponent(flowId)}`,
        "POST",
        undefined,
        signal,
      ),
    );
  }

  async cancelModelProviderSignIn(flowId: string): Promise<ModelProviderPoll> {
    return decodeModelProviderPoll(
      await this.modelProviderRequest(
        `/sign-in/${encodeURIComponent(flowId)}`,
        "DELETE",
      ),
    );
  }

  private async modelProviderRequest(
    path: string,
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return requestWithDeadline(
      async (deadline) => {
        const res = await this.fetchFn(
          `${this.baseUrl}/api/models/providers/huggingface${path}?scope=local`,
          {
            method,
            signal: deadline,
            cache: "no-store",
            redirect: "error",
            ...(body === undefined
              ? {}
              : {
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
                }),
          },
        );
        // Never reflect provider replies or credential-bearing bodies into errors.
        if (!res.ok) throw await requestFailure(res, false);
        return res.json() as Promise<unknown>;
      },
      "Hugging Face request timed out. Check sign-in status before retrying.",
      signal,
    );
  }

  async fetchModelLicenseSettings(): Promise<ModelLicenseSettings> {
    return decodeModelLicenseSettings(
      await this.modelLicenseRequest("", "GET"),
    );
  }

  async updateModelLicenseSettings(
    settings: ModelLicenseSettings,
  ): Promise<ModelLicenseSettings> {
    return decodeModelLicenseSettings(
      await this.modelLicenseRequest("", "PUT", {
        rules: settings.rules,
        revision: settings.revision,
      }),
    );
  }

  async reviewModelLicenses(
    models: readonly ModelRequirement[],
  ): Promise<readonly ModelLicenseDecision[]> {
    const raw = await this.modelLicenseRequest("/review", "POST", {
      models,
      project: this.project ?? "default",
      scope: "local",
    });
    if (!record(raw) || !Array.isArray(raw["models"]))
      throw new Error("Malformed model license review");
    return raw["models"].map(decodeModelLicenseDecision);
  }

  private async modelLicenseRequest(
    path: string,
    method: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return requestWithDeadline(async (signal) => {
      const res = await this.fetchFn(
        `${this.baseUrl}/api/models/licenses${path}?scope=local`,
        {
          method,
          signal,
          cache: "no-store",
          ...(body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
        },
      );
      if (!res.ok) throw await requestFailure(res, "error");
      return res.json() as Promise<unknown>;
    });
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

  async fetchModelLocationChildren(
    location: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<ModelLocationChildren> {
    return requestWithDeadline(
      async (deadline) => {
        const query = new URLSearchParams({
          project: this.project ?? "default",
          revision,
        });
        const res = await this.fetchFn(
          `${this.baseUrl}/api/models/locations/${encodeURIComponent(location)}/children?${query}`,
          {
            signal: deadline,
            cache: "no-store",
            redirect: "error",
          },
        );
        if (!res.ok) throw await requestFailure(res);
        return decodeModelLocationChildren(
          await res.json(),
          location,
          revision,
        );
      },
      "Model folder discovery timed out. Refresh before trying again.",
      signal,
    );
  }

  async inspectModelFolder(
    path: string,
    signal?: AbortSignal,
  ): Promise<ModelFolderInspection> {
    return requestWithDeadline(
      async (deadline) => {
        const res = await this.fetchFn(`${this.baseUrl}/api/models/inspect`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path }),
          signal: deadline,
          cache: "no-store",
          redirect: "error",
        });
        if (!res.ok) throw await requestFailure(res);
        return decodeModelFolderInspection(await res.json());
      },
      "Reading the folder timed out.",
      signal,
    );
  }

  async updateModelSettings(
    settings: ModelSettings,
    revision: string,
  ): Promise<ModelSettingsState> {
    const query = new URLSearchParams({ project: this.project ?? "default" });
    const res = await this.fetchFn(
      `${this.baseUrl}/api/models/settings?${query}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ settings, revision }),
      },
    );
    if (res.status === 409)
      throw new RequestFailure("PUT", "/api/models/settings", 409);
    if (!res.ok) throw await requestFailure(res, "error");
    this.invalidateMountSettings();
    return decodeModelSettingsState(await res.json());
  }

  async setModelLocationEnabled(
    location: string,
    enabled: boolean,
  ): Promise<ModelSettingsState> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/models/locations/${encodeURIComponent(location)}/projects/${encodeURIComponent(this.project ?? "default")}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled }),
      },
    );
    if (!res.ok) throw await requestFailure(res);
    this.invalidateMountSettings();
    return decodeModelSettingsState(await res.json());
  }

  async hideModel(
    asset: Readonly<Record<string, unknown>>,
    kind: string,
  ): Promise<ModelSettingsState> {
    return this.modelVisibilityRequest("PUT", { asset, kind });
  }

  async unhideModel(identity: string): Promise<ModelSettingsState> {
    return this.modelVisibilityRequest("DELETE", { identity });
  }

  private async modelVisibilityRequest(
    method: "PUT" | "DELETE",
    body: Record<string, unknown>,
  ): Promise<ModelSettingsState> {
    return requestWithDeadline(async (signal) => {
      const res = await this.fetchFn(
        `${this.baseUrl}/api/models/hidden/${encodeURIComponent(this.project ?? "default")}`,
        {
          method,
          signal,
          cache: "no-store",
          redirect: "error",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) throw await requestFailure(res);
      this.invalidateMountSettings();
      return decodeModelSettingsState(await res.json());
    });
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
  async listLibrary(req: {
    readonly scope: string;
    readonly query?: string;
    readonly label?: string;
    readonly mediaType?: string;
    /** Only this project's records, such as the projects page's workflow list for a project that is not open. */
    readonly project?: string;
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<LibraryPage> {
    const params = new URLSearchParams({ scope: req.scope });
    if (req.query !== undefined && req.query !== "") params.set("q", req.query);
    if (req.label !== undefined) params.set("label", req.label);
    if (req.mediaType !== undefined) params.set("mediaType", req.mediaType);
    if (req.project !== undefined) params.set("project", req.project);
    if (req.limit !== undefined) params.set("limit", String(req.limit));
    if (req.cursor !== undefined) params.set("cursor", req.cursor);
    const res = await this.fetchFn(
      `${this.baseUrl}/api/library?${params.toString()}`,
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as {
      records?: unknown;
      cursor?: unknown;
    };
    const records = Array.isArray(payload.records)
      ? payload.records.filter(isLibraryRecord)
      : [];
    return {
      records,
      ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
    };
  }

  /** Query-first templates collection; server errors (including cursor mismatch) surface verbatim. */
  async listTemplates(
    req: {
      readonly q?: string;
      readonly tag?: string;
      readonly pack?: string;
      readonly limit?: number;
      readonly cursor?: string;
    } = {},
  ): Promise<TemplatePage> {
    const params = new URLSearchParams();
    if (req.q !== undefined && req.q !== "") params.set("q", req.q);
    if (req.tag !== undefined && req.tag !== "") params.set("tag", req.tag);
    if (req.pack !== undefined && req.pack !== "") params.set("pack", req.pack);
    if (req.limit !== undefined) params.set("limit", String(req.limit));
    if (req.cursor !== undefined) params.set("cursor", req.cursor);
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    const res = await this.fetchFn(`${this.baseUrl}/api/templates${suffix}`);
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as {
      templates?: unknown;
      cursor?: unknown;
    };
    return {
      templates: Array.isArray(payload.templates)
        ? payload.templates
            .map(templateDescriptor)
            .filter((v): v is TemplateDescriptor => v !== undefined)
        : [],
      ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
    };
  }

  /** Fetch and validate one immutable blueprint through the owning backend transport. */
  async fetchBlueprintBody(
    packId: string,
    blueprintId: string,
    expectedDigest?: string,
  ): Promise<WorkflowDocument | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/packs/${encodeURIComponent(packId)}/blueprints/${encodeURIComponent(blueprintId)}`,
    );
    if (!res.ok) return undefined;
    try {
      const text = await res.text();
      if (
        expectedDigest !== undefined &&
        `sha256:${sha256Hex(new TextEncoder().encode(text))}` !== expectedDigest
      )
        return undefined;
      return loadDocument(JSON.parse(text) as unknown).document;
    } catch {
      return undefined;
    }
  }

  async fetchPackIcon(packId: string, signal: AbortSignal): Promise<Blob> {
    return this.fetchPackMedia(
      `/api/packs/${encodeURIComponent(packId)}/icon`,
      signal,
    );
  }

  async fetchTemplateThumbnail(
    packId: string,
    templateId: string,
    signal: AbortSignal,
  ): Promise<Blob> {
    return this.fetchPackMedia(
      `/api/packs/${encodeURIComponent(packId)}/templates/${encodeURIComponent(templateId)}/thumbnail`,
      signal,
    );
  }

  async fetchDocsAsset(
    packId: string,
    digest: string,
    signal: AbortSignal,
  ): Promise<Blob> {
    return this.fetchPackMedia(
      `/api/packs/${encodeURIComponent(packId)}/docs/assets/${encodeURIComponent(digest)}`,
      signal,
    );
  }

  private async fetchPackMedia(
    path: string,
    signal: AbortSignal,
  ): Promise<Blob> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, { signal });
    if (!res.ok) throw await requestFailure(res);
    return res.blob();
  }

  /** Fetch and validate one immutable native-format template body. */
  async fetchTemplateBody(
    packId: string,
    templateId: string,
  ): Promise<WorkflowDocument | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/packs/${encodeURIComponent(packId)}/templates/${encodeURIComponent(templateId)}`,
    );
    if (res.status === 404 || res.status === 410) return undefined;
    if (!res.ok) throw await requestFailure(res);
    let loaded;
    try {
      loaded = loadDocument((await res.json()) as unknown);
    } catch (error) {
      throw new Error(`GET template: malformed response`, { cause: error });
    }
    if (loaded.document === undefined) {
      // loadDocument reports shape failures as diagnostics, not throws: a
      // 200 body that fails to load is a protocol error, never absence.
      const detail = loaded.diagnostics[0]?.message;
      throw new Error(
        `GET template: malformed response${detail !== undefined ? ` (${detail})` : ""}`,
      );
    }
    return loaded.document;
  }

  /** Query the grouped-locale docs catalog; an absent cursor means exhausted. */
  async listDocs(
    req: {
      readonly q?: string;
      readonly kind?: "node" | "guide";
      readonly pack?: string;
      readonly id?: string;
      readonly limit?: number;
      readonly cursor?: string;
    } = {},
  ): Promise<DocsPage> {
    const params = new URLSearchParams();
    if (req.q !== undefined && req.q !== "") params.set("q", req.q);
    if (req.kind !== undefined) params.set("kind", req.kind);
    if (req.pack !== undefined && req.pack !== "") params.set("pack", req.pack);
    if (req.id !== undefined && req.id !== "") params.set("id", req.id);
    if (req.limit !== undefined) params.set("limit", String(req.limit));
    if (req.cursor !== undefined) params.set("cursor", req.cursor);
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    const res = await this.fetchFn(`${this.baseUrl}/api/docs${suffix}`);
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as { docs?: unknown; cursor?: unknown };
    return {
      docs: Array.isArray(payload.docs)
        ? payload.docs
            .map(docsDescriptor)
            .filter(
              (descriptor): descriptor is DocsDescriptor =>
                descriptor !== undefined,
            )
        : [],
      ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
    };
  }

  /** Fetch one immutable Markdown page by its pack-scoped digest. */
  async fetchDocsPage(
    packId: string,
    digest: string,
  ): Promise<string | undefined> {
    const key = `${packId}\u0000${digest}`;
    const cached = this.docsPages.get(key);
    if (cached !== undefined) return cached;
    const principal = this.principalRequests.signal;
    const pending = this.fetchFn(
      `${this.baseUrl}/api/packs/${encodeURIComponent(packId)}/docs/pages/${encodeURIComponent(digest)}`,
    )
      .then(async (res) => {
        if (res.status === 404) return undefined;
        if (!res.ok) throw await requestFailure(res);
        const contentType = res.headers
          .get("Content-Type")
          ?.split(";", 1)[0]
          ?.trim()
          .toLowerCase();
        if (contentType !== "text/markdown")
          throw new Error("GET docs page: expected text/markdown");
        const text = await res.text();
        principal.throwIfAborted();
        return text;
      })
      .catch((error: unknown) => {
        if (this.docsPages.get(key) === pending) this.docsPages.delete(key);
        throw error;
      });
    this.docsPages.set(key, pending);
    while (this.docsPages.size > DOCS_PAGE_CACHE_MAX) {
      const oldest = this.docsPages.keys().next().value;
      if (oldest === undefined) break;
      this.docsPages.delete(oldest);
    }
    return pending;
  }

  /** Fetch one immutable locale catalog by its advertised digest. */
  async fetchPackLocaleCatalog(
    packId: string,
    digest: string,
  ): Promise<unknown | undefined> {
    const key = `${packId}\u0000${digest}`;
    const cached = this.packLocaleCatalogs.get(key);
    if (cached !== undefined) return cached;
    const principal = this.principalRequests.signal;
    const pending = this.fetchFn(
      `${this.baseUrl}/api/packs/${encodeURIComponent(packId)}/locales/${encodeURIComponent(digest)}`,
    )
      .then(async (res) => {
        if (res.status === 404) return undefined;
        if (!res.ok) throw await requestFailure(res);
        const contentType = res.headers
          .get("Content-Type")
          ?.split(";", 1)[0]
          ?.trim()
          .toLowerCase();
        if (contentType !== "application/json") {
          throw new Error("GET pack locale catalog: expected application/json");
        }
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(
            await res.arrayBuffer(),
          );
          principal.throwIfAborted();
          return JSON.parse(text) as unknown;
        } catch (error) {
          throw new Error("GET pack locale catalog: malformed response", {
            cause: error,
          });
        }
      })
      .catch((error: unknown) => {
        if (this.packLocaleCatalogs.get(key) === pending)
          this.packLocaleCatalogs.delete(key);
        throw error;
      });
    this.packLocaleCatalogs.set(key, pending);
    while (this.packLocaleCatalogs.size > DOCS_PAGE_CACHE_MAX) {
      const oldest = this.packLocaleCatalogs.keys().next().value;
      if (oldest === undefined) break;
      this.packLocaleCatalogs.delete(oldest);
    }
    return pending;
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

  /** One record by id; undefined on miss/wrong scope (a plain 404 by contract). */
  async getLibraryRecord(
    id: string,
    scope: string,
  ): Promise<LibraryRecord | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/library/${encodeURIComponent(id)}?scope=${encodeURIComponent(scope)}`,
    );
    if (res.status === 404) return undefined;
    if (!res.ok) throw await requestFailure(res);
    const payload: unknown = await res.json();
    if (!isLibraryRecord(payload))
      throw new Error("GET /api/library: malformed response");
    return payload;
  }

  /** Create a record over an already-held digest (409 = upload first). */
  async createLibraryRecord(args: {
    readonly scope: string;
    readonly name: string;
    readonly digest: string;
    readonly mediaType: string;
    readonly labels?: readonly string[];
    readonly folder?: string;
    /** The project the record belongs to; the engine records it for workflow documents. */
    readonly project?: string;
  }): Promise<LibraryRecord> {
    const res = await this.fetchFn(`${this.baseUrl}/api/library`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // A new record belongs to this window's project; without it the engine files it in Default.
      body: JSON.stringify({
        ...args,
        ...(this.project !== undefined ? { project: this.project } : {}),
      }),
    });
    if (!res.ok) throw await requestFailure(res, "error");
    const payload: unknown = await res.json();
    if (!isLibraryRecord(payload))
      throw new Error("POST /api/library: malformed response");
    return payload;
  }

  /**
   * Patch a record under optimistic concurrency. `conflict: true` is the
   * 409 outcome (stale revision, or a repointed digest not held) - re-read
   * and retry; every other failure throws.
   */
  async patchLibraryRecord(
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
  ): Promise<
    { ok: true; record: LibraryRecord } | { ok: false; conflict: boolean }
  > {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/library/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      },
    );
    if (res.status === 409) return { ok: false, conflict: true };
    if (!res.ok) throw await requestFailure(res, "error");
    const payload: unknown = await res.json();
    if (!isLibraryRecord(payload))
      throw new Error("PATCH /api/library: malformed response");
    return { ok: true, record: payload };
  }

  /** Remove a record; the bytes it pointed at are not touched. False when it was already gone. */
  async deleteLibraryRecord(id: string, scope: string): Promise<boolean> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/library/${encodeURIComponent(id)}?scope=${encodeURIComponent(scope)}`,
      { method: "DELETE" },
    );
    if (res.status === 404) return false;
    if (!res.ok)
      throw new Error(`DELETE /api/library/${id} failed: ${res.status}`);
    return true;
  }

  // -- Persistent execution history (GET/DELETE /api/history) ---------------

  /**
   * One page of durable terminal runs, newest-finished first. Query-first:
   * filters are the server's exact-match vocabulary (never free text) and
   * the cursor is bound to its query - mismatched reuse is a server-side
   * 400 (surfaces as a throw; restart from page one). Malformed entries
   * are skipped, never surfaced.
   */
  async listHistory(req: {
    readonly scope: string;
    readonly clientId?: string;
    readonly sourceDocument?: string;
    readonly state?: string;
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<HistoryPage> {
    const params = new URLSearchParams({ scope: req.scope });
    if (req.clientId !== undefined) params.set("clientId", req.clientId);
    if (req.sourceDocument !== undefined)
      params.set("sourceDocument", req.sourceDocument);
    if (req.state !== undefined) params.set("state", req.state);
    if (req.limit !== undefined) params.set("limit", String(req.limit));
    if (req.cursor !== undefined) params.set("cursor", req.cursor);
    const res = await this.fetchFn(
      `${this.baseUrl}/api/history?${params.toString()}`,
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as {
      records?: unknown;
      cursor?: unknown;
    };
    const records = Array.isArray(payload.records)
      ? payload.records.flatMap((record) => {
          const decoded = decodeHistoryRun(record);
          return decoded === undefined ? [] : [decoded];
        })
      : [];
    return {
      records,
      ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
    };
  }

  /** One durable run by id; undefined on miss/wrong scope (plain 404 by contract). */
  async getHistoryRun(
    runId: string,
    scope: string,
  ): Promise<HistoryRunRecord | undefined> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/history/${encodeURIComponent(runId)}?scope=${encodeURIComponent(scope)}`,
    );
    if (res.status === 404 || res.status === 410) return undefined;
    if (!res.ok) throw await requestFailure(res);
    const payload: unknown = await res.json();
    const record = decodeHistoryRun(payload);
    if (record === undefined)
      throw new Error("GET /api/history: malformed response");
    return record;
  }

  /**
   * Delete one durable run record. True on 204, false on 404 (already
   * gone/wrong scope - not an error); anything else throws. Never touches
   * asset bytes or library records by contract.
   */
  async deleteHistoryRun(runId: string, scope: string): Promise<boolean> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/history/${encodeURIComponent(runId)}?scope=${encodeURIComponent(scope)}`,
      { method: "DELETE" },
    );
    if (res.status === 204) return true;
    if (res.status === 404) return false;
    throw await requestFailure(res);
  }

  /**
   * Bulk-clear durable runs matching the exact-filter vocabulary (plus
   * `before`: finished strictly earlier than the epoch instant). No
   * filters clears the ENTIRE scope - callers confirm before invoking.
   * Returns the deleted count.
   */
  async clearHistory(req: {
    readonly scope: string;
    readonly clientId?: string;
    readonly sourceDocument?: string;
    readonly state?: string;
    readonly before?: number;
  }): Promise<number> {
    const params = new URLSearchParams({ scope: req.scope });
    if (req.clientId !== undefined) params.set("clientId", req.clientId);
    if (req.sourceDocument !== undefined)
      params.set("sourceDocument", req.sourceDocument);
    if (req.state !== undefined) params.set("state", req.state);
    if (req.before !== undefined) params.set("before", String(req.before));
    const res = await this.fetchFn(
      `${this.baseUrl}/api/history?${params.toString()}`,
      {
        method: "DELETE",
      },
    );
    if (!res.ok) throw await requestFailure(res);
    const payload = (await res.json()) as { deleted?: unknown };
    return typeof payload.deleted === "number" ? payload.deleted : 0;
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

/** Build a SchemaRegistry from a native /api/nodes payload. */
export function buildDinksterRegistry(
  connection: ConnectionId,
  raw: DinksterNodesPayload,
  extensionSnapshotPair?: {
    readonly digest: string;
    readonly snapshot: EffectiveExtensionSnapshot;
  },
): SchemaRegistry {
  const parsed = parseDinksterNodes(raw);
  const schemas = new Map(parsed.schemas);
  const unreadableNodes = new Map<
    string,
    { displayName?: string; pack?: string }
  >();
  if (typeof raw.nodes === "object" && raw.nodes !== null) {
    for (const [type, entry] of Object.entries(raw.nodes)) {
      if (schemas.has(type)) continue;
      const wire =
        typeof entry === "object" && entry !== null
          ? (entry as Record<string, unknown>)
          : {};
      unreadableNodes.set(type, {
        ...(typeof wire["displayName"] === "string" &&
        wire["displayName"].trim() !== ""
          ? { displayName: wire["displayName"] }
          : {}),
        ...(typeof wire["pack"] === "string" ? { pack: wire["pack"] } : {}),
      });
    }
  }
  const server = serverInfoFromDinksterWire(raw);
  const replacementsHeader = replacementsHeaderFromDinksterWire(raw);
  const graphFeatures = graphFeaturesFromDinksterWire(raw);
  const mergeableTypes = mergeableTypesFromDinksterWire(raw);
  const uploadLimits = uploadLimitsFromDinksterWire(raw);
  const packs = packsFromDinksterWire(raw);
  const typeDisplayNames = typeDisplayNamesForCatalog(
    typeOwnersFromDinksterWire(raw),
    new Set(packs.keys()),
    schemas.values(),
  );
  const typeAcceptance = typeAcceptanceFromDinksterWire(raw);
  // Additive fields, absent on older backends: epoch is a positive int
  // (surface generation), composing is present-only-when-true.
  const epoch =
    typeof raw.epoch === "number" &&
    Number.isInteger(raw.epoch) &&
    raw.epoch > 0
      ? raw.epoch
      : undefined;
  const resolve: SchemaResolver = Object.assign(
    (type: string) => schemas.get(type),
    {
      forEditorRole: (role: string) =>
        schemaForEditorRole(schemas.values(), role),
      typeDisplayNames,
      ...(typeAcceptance === undefined
        ? {}
        : { typeAcceptance: () => typeAcceptance }),
    },
  );
  return {
    connection,
    hash: fnv1a64(
      canonicalJson(schemaIdentityWithoutWidgetPresentation(raw) as Json),
    ),
    schemas,
    diagnostics: parsed.diagnostics,
    resolve,
    unreadableNodes,
    packs,
    typeDisplayNames,
    ...(server !== undefined ? { server } : {}),
    ...(graphFeatures !== undefined ? { graphFeatures } : {}),
    ...(mergeableTypes !== undefined ? { mergeableTypes } : {}),
    ...(uploadLimits !== undefined ? { uploadLimits } : {}),
    ...(extensionSnapshotPair !== undefined ? { extensionSnapshotPair } : {}),
    ...(epoch !== undefined ? { epoch } : {}),
    ...(raw.composing === true ? { composing: true as const } : {}),
    ...(replacementsHeader !== undefined
      ? {
          replacements: {
            hash: replacementsHeader.hash,
            sources: new Set(replacementsHeader.sources),
          },
        }
      : {}),
  };
}

const REMOTE_POLICY_FIELDS = new Set([
  "controlAfterRefresh",
  "timeoutMs",
  "maxRetries",
  "refreshMs",
]);
const COMBO_OPTION_PRESENTATION_FIELDS = new Set(["label", "info", "folder"]);
const MULTI_COMBO_PRESENTATION_FIELDS = new Set(["placeholder", "chip"]);

/** Widget policy/catalog presentation is never schema cache identity. */
function schemaIdentityWithoutWidgetPresentation(
  value: unknown,
  remote = false,
  comboOption = false,
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) =>
      schemaIdentityWithoutWidgetPresentation(entry, false, comboOption),
    );
  }
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  const comboWidget =
    record["type"] === "COMBO" || record["type"] === "MULTI_COMBO";
  const multiComboWidget = record["type"] === "MULTI_COMBO";
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) =>
      key === "hasDocs" ||
      key === "typeOwners" ||
      (record["role"] === "input" && key === "socketless") ||
      (record["role"] === "input" &&
        (key === "acceptsStorage" ||
          key === "acceptsStream" ||
          key === "acceptsList") &&
        entry === false) ||
      (comboOption && COMBO_OPTION_PRESENTATION_FIELDS.has(key)) ||
      (multiComboWidget && MULTI_COMBO_PRESENTATION_FIELDS.has(key)) ||
      (remote && REMOTE_POLICY_FIELDS.has(key))
        ? []
        : [
            [
              key,
              key === "default"
                ? entry
                : schemaIdentityWithoutWidgetPresentation(
                    entry,
                    key === "remote",
                    comboWidget && key === "options",
                  ),
            ],
          ],
    ),
  );
}

/**
 * `crypto.subtle` exists only in secure contexts (HTTPS or localhost), and
 * this app is legitimately served over plain HTTP on LAN/tailnet origins -
 * same deployment reality as uuidv4 above. Fall back to the dependency-free
 * SHA-256 there so schema fetches never die on 'reading digest of undefined'.
 */
async function sha256Digest(bytes: ArrayBuffer): Promise<string> {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle;
  if (subtle === undefined) return `sha256:${sha256Hex(new Uint8Array(bytes))}`;
  const digest = await subtle.digest("SHA-256", bytes);
  return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Fire-and-forget `POST /api/projects/{projectId}/opened` keepalive beacon.
 * Outlives page unload and intentionally bypasses failure reporting so a
 * navigation race never surfaces an engine error.
 */
export function recordProjectOpened(
  projectId: string,
  options?: {
    readonly baseUrl?: string | undefined;
    readonly fetchFn?: typeof fetch | undefined;
  },
): void {
  const base = (options?.baseUrl ?? "").replace(/\/$/, "");
  void (options?.fetchFn ?? fetch)(
    `${base}/api/projects/${encodeURIComponent(projectId)}/opened`,
    { method: "POST", keepalive: true },
  ).catch(() => undefined);
}

/**
 * Conditional `/api/nodes/provisional` read against `baseUrl`, honoring
 * `If-None-Match` (304 Not Modified) and returning ETag + raw payload.
 */
export async function fetchProvisionalNodesPayload(
  baseUrl: string,
  options?: {
    readonly project?: string | undefined;
    readonly ifNoneMatch?: string | undefined;
    readonly swallowErrors?: boolean | undefined;
    readonly fetchFn?: FetchLike | undefined;
  },
): Promise<
  | { readonly kind: "not-modified"; readonly etag?: string | undefined }
  | { readonly kind: "absent" }
  | {
      readonly kind: "fresh";
      readonly payload: DinksterNodesPayload;
      readonly etag?: string | undefined;
    }
> {
  const transport =
    options?.fetchFn === undefined
      ? fetchRequest
      : requestFetch(options.fetchFn);
  const query =
    options?.project === undefined
      ? ""
      : `?${new URLSearchParams({ project: options.project })}`;
  let response: Response;
  try {
    response = await transport(`${baseUrl}/api/nodes/provisional${query}`, {
      ...(options?.ifNoneMatch !== undefined
        ? { headers: { "If-None-Match": options.ifNoneMatch } }
        : {}),
    });
  } catch (error) {
    if (options?.swallowErrors) return { kind: "absent" };
    throw error;
  }
  if (response.status === 404) return { kind: "absent" };
  if (response.status === 304) {
    return {
      kind: "not-modified",
      etag: response.headers.get("etag") ?? options?.ifNoneMatch,
    };
  }
  if (!response.ok) {
    if (options?.swallowErrors) return { kind: "absent" };
    throw await requestFailure(response);
  }
  const etag = response.headers.get("etag") ?? undefined;
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error) {
    if (options?.swallowErrors) return { kind: "absent" };
    throw error;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "absent" };
  }
  return {
    kind: "fresh",
    payload: raw as DinksterNodesPayload,
    etag,
  };
}
