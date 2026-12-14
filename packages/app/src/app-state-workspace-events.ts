import { asConnectionId, asNodeId, asPromptId, uuidv4, regionOutputMetadataOf, isValueDiagnostic, projectWorkspaceCompileArtifact, semanticHashOf, validateDocumentShape, type Diagnostic, type ExecutionRef, type ExecutionScope, type JsonObject, type FreshDefinitionInitializer, type NodeActivity, type NodeOutputSummary, type NodeProgress, type Occurrence, type NormalizedEvent, type RuntimeErrorDetail, type SelectorChoice, type WorkflowDocument, type WorkspaceCompileArtifact, type CompileArtifact } from "@dinkster/core"
export type { SelectionExecutionScopes } from "./selection-execution-scopes.js";
import type { AssetConsentRequest, ImportAssetReference } from "./dialog-requests.js"
import { scopedStorageKey } from "./projects.js"
import { validListCountChoices } from "./execution-result-persistence.js"
import { boundaryOf } from "@dinkster/core"

export type RegionKind = "map" | "fold" | "while";

export interface WorkspaceEventChannel {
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

export type WorkspaceExecutionMessage =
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

export interface WorkspaceRegistration {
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

export const workspaceRecord = (
  value: unknown,
): value is Readonly<Record<string, unknown>> => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const workspaceString = (value: unknown): value is string =>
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

export const decodeWorkspaceRegistration = (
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
export const decodeWorkspaceExecutionEvent = (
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

export const isMachineRefusal = (problem: Diagnostic, machine: string): boolean =>
  problem.code === "validation.machine-not-trusted" &&
  problem.data?.["machine"] === machine;

export const randomWorkspaceId = (prefix: string): string => `${prefix}-${uuidv4()}`;

export const sharedBackendClientId = (): string => {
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

export const REGION_DEFINITIONS: Readonly<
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

export const REGION_VIEWS = {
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

export const regionContract = (kind: RegionKind) =>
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

export const regionValues = (kind: RegionKind): JsonObject =>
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

