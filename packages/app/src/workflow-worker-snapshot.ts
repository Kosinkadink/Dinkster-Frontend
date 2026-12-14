import {
  applyOpsToDocument,
  ElaborationMemory,
  ownedDocument,
  type HistorySnapshot,
  type HistorySnapshotRecord,
  type Json,
  type JsonObject,
  type NodeSchema,
  type WirePatchOp,
  type WorkflowDocument,
} from "@dinkster/core";

export interface WorkflowWorkerInput {
  readonly document: WorkflowDocument | undefined;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  /** False when the caller passes a placeholder schema map while the registry is still unavailable. */
  readonly authoritativeSchemas?: boolean;
  /** The document before the edit that made `document`. It crosses as its difference from `document`, so the worker's copy shares every unchanged node with it. */
  readonly beforeEdit?: WorkflowDocument;
  readonly history?: HistorySnapshot;
}

export interface HistorySnapshotPatch {
  readonly revision: number;
  readonly undoOffset: number;
  readonly undoKeep: number;
  readonly undoAdd: readonly HistorySnapshotRecord[];
  readonly redoOffset: number;
  readonly redoKeep: number;
  readonly redoAdd: readonly HistorySnapshotRecord[];
}

export interface WorkflowWorkerSnapshot<Input extends WorkflowWorkerInput> {
  readonly releaseLineage?: string;
  readonly input: Partial<
    Omit<Input, "document" | "schemas" | "beforeEdit" | "history">
  >;
  readonly beforeEdit?: readonly WirePatchOp[];
  readonly history?:
    | { readonly value: HistorySnapshot }
    | { readonly patch: HistorySnapshotPatch };
  readonly removedInputKeys?: readonly string[];
  readonly lineage?: string;
  readonly document:
    | { readonly value: WorkflowDocument | undefined }
    | { readonly patch: readonly WirePatchOp[] };
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly removedSchemas: readonly string[];
}

const MAX_RETAINED_LINEAGES = 16;
const patchCache = new WeakMap<
  WorkflowDocument,
  WeakMap<WorkflowDocument, readonly WirePatchOp[]>
>();

/** Immutable document branches that did not change never cross the worker boundary again. */
function changes(
  before: Json,
  after: Json,
  path: readonly (string | number)[],
  patch: WirePatchOp[],
): void {
  if (before === after) return;
  if (
    Array.isArray(before) &&
    Array.isArray(after) &&
    before.length === after.length
  ) {
    for (let index = 0; index < before.length; index++)
      changes(before[index]!, after[index]!, [...path, index], patch);
    return;
  }
  if (
    before === null ||
    after === null ||
    typeof before !== "object" ||
    typeof after !== "object" ||
    Array.isArray(before) ||
    Array.isArray(after)
  ) {
    patch.push({ op: "replace", path, value: after });
    return;
  }
  for (const key of Object.keys(before))
    if (!Object.hasOwn(after, key))
      patch.push({ op: "remove", path: [...path, key] });
  for (const [key, value] of Object.entries(after)) {
    if (!Object.hasOwn(before, key))
      patch.push({ op: "add", path: [...path, key], value });
    else changes((before as JsonObject)[key]!, value, [...path, key], patch);
  }
}

function documentPatch(
  before: WorkflowDocument,
  after: WorkflowDocument,
): readonly WirePatchOp[] {
  if (before === after) return [];
  let fromBefore = patchCache.get(before);
  const cached = fromBefore?.get(after);
  if (cached !== undefined) return cached;
  const patch: WirePatchOp[] = [];
  // Only top-level branches whose references changed need traversal; if a
  // deserialized copy shares no references, sending its value avoids building
  // thousands of fine-grained leaf ops on the main thread.
  const sharedBranch =
    before.graphs === after.graphs ||
    before.view === after.view ||
    Object.entries(after.graphs).some(
      ([id, graph]) =>
        before.graphs[id] === graph ||
        (before.graphs[id] !== undefined &&
          Object.entries(graph.nodes).some(
            ([nid, node]) => before.graphs[id]!.nodes[nid] === node,
          )),
    );
  if (
    !sharedBranch &&
    Object.keys(after.graphs[after.root]?.nodes ?? {}).length > 32
  ) {
    return [{ op: "replace", path: [], value: after as unknown as Json }];
  }
  changes(before as unknown as Json, after as unknown as Json, [], patch);
  if (fromBefore === undefined) {
    fromBefore = new WeakMap();
    patchCache.set(before, fromBefore);
  }
  fromBefore.set(after, patch);
  return patch;
}

function sameHistoryRecord(
  left: HistorySnapshotRecord,
  right: HistorySnapshotRecord,
): boolean {
  return (
    left.forward === right.forward &&
    left.inverse === right.inverse &&
    left.historyGroup === right.historyGroup
  );
}

function diffHistoryStack(
  before: readonly HistorySnapshotRecord[],
  after: readonly HistorySnapshotRecord[],
): {
  readonly offset: number;
  readonly keep: number;
  readonly add: readonly HistorySnapshotRecord[];
} {
  if (before.length === 0 || after.length === 0) {
    return { offset: 0, keep: 0, add: after };
  }
  const first = after[0]!;
  let offset = 0;
  while (offset < before.length && !sameHistoryRecord(before[offset]!, first))
    offset++;
  if (offset >= before.length) {
    return { offset: 0, keep: 0, add: after };
  }
  let keep = 0;
  const maxKeep = Math.min(before.length - offset, after.length);
  while (
    keep < maxKeep &&
    sameHistoryRecord(before[offset + keep]!, after[keep]!)
  )
    keep++;
  return { offset, keep, add: after.slice(keep) };
}

function historyPatch(
  before: HistorySnapshot,
  after: HistorySnapshot,
): HistorySnapshotPatch {
  const undo = diffHistoryStack(before.undo, after.undo);
  const redo = diffHistoryStack(before.redo, after.redo);
  return {
    revision: after.revision,
    undoOffset: undo.offset,
    undoKeep: undo.keep,
    undoAdd: undo.add,
    redoOffset: redo.offset,
    redoKeep: redo.keep,
    redoAdd: redo.add,
  };
}

function applyHistoryPatch(
  base: HistorySnapshot,
  patch: HistorySnapshotPatch,
): HistorySnapshot {
  return {
    revision: patch.revision,
    undo: [
      ...base.undo.slice(patch.undoOffset, patch.undoOffset + patch.undoKeep),
      ...patch.undoAdd,
    ],
    redo: [
      ...base.redo.slice(patch.redoOffset, patch.redoOffset + patch.redoKeep),
      ...patch.redoAdd,
    ],
  };
}

function retainLineageEntry<T>(
  map: Map<string, T>,
  lineage: string,
  entry: T,
): string | undefined {
  map.delete(lineage);
  map.set(lineage, entry);
  if (map.size > MAX_RETAINED_LINEAGES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
    return oldest;
  }
}

/** One ordered transport stream per worker, shared by all of that worker's view slots. */
export class WorkflowWorkerSender {
  private readonly documents = new Map<string, WorkflowDocument>();
  private readonly histories = new Map<string, HistorySnapshot>();
  private readonly retainedInput = new Map<string, unknown>();
  private schemas: ReadonlyMap<string, NodeSchema> = new Map();
  private initialized = false;

  release(port: Pick<Worker, "postMessage">, lineage: string): void {
    this.documents.delete(lineage);
    this.histories.delete(lineage);
    this.retainedInput.clear();
    port.postMessage({ id: 0, releaseLineage: lineage });
  }

  send<Input extends WorkflowWorkerInput>(
    port: Pick<Worker, "postMessage">,
    id: number,
    source: Input,
    answers?: ReadonlyMap<string, unknown>,
  ): void {
    const { document, schemas, beforeEdit, history, ...rawInput } = source;
    const lineage = document?.lineage;
    const previous =
      lineage !== undefined ? this.documents.get(lineage) : undefined;
    const replace =
      !this.initialized || document === undefined || previous === undefined;
    const patch = replace ? undefined : documentPatch(previous, document);
    const replaceRoot =
      !replace &&
      patch!.length === 1 &&
      patch![0]!.op === "replace" &&
      patch![0]!.path.length === 0;

    const historyKey = lineage ?? "";
    const previousHistory = this.initialized
      ? this.histories.get(historyKey)
      : undefined;
    const sentHistory: WorkflowWorkerSnapshot<Input>["history"] =
      history === undefined
        ? undefined
        : previousHistory === undefined
          ? { value: history }
          : { patch: historyPatch(previousHistory, history) };

    const input: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawInput)) {
      if (
        !this.initialized ||
        !this.retainedInput.has(key) ||
        !Object.is(this.retainedInput.get(key), value)
      ) {
        input[key] = value;
      }
    }
    const removedInputKeys: string[] = [];
    for (const key of this.retainedInput.keys()) {
      if (!Object.hasOwn(rawInput, key)) removedInputKeys.push(key);
    }
    if (history === undefined && this.histories.has(historyKey)) {
      this.histories.delete(historyKey);
      removedInputKeys.push("history");
    }

    const changedSchemas = new Map<string, NodeSchema>();
    for (const [type, schema] of schemas) {
      if (this.schemas.get(type) !== schema) changedSchemas.set(type, schema);
    }
    const removedSchemas: string[] = [];
    for (const type of this.schemas.keys()) {
      if (!schemas.has(type)) removedSchemas.push(type);
    }

    const snapshot: WorkflowWorkerSnapshot<Input> = {
      input: input as Partial<
        Omit<Input, "document" | "schemas" | "beforeEdit" | "history">
      >,
      ...(beforeEdit === undefined || document === undefined
        ? {}
        : { beforeEdit: documentPatch(document, beforeEdit) }),
      ...(sentHistory === undefined ? {} : { history: sentHistory }),
      ...(removedInputKeys.length > 0 ? { removedInputKeys } : {}),
      ...(lineage !== undefined ? { lineage } : {}),
      document:
        replace || replaceRoot ? { value: document } : { patch: patch! },
      schemas: changedSchemas,
      removedSchemas,
    };
    port.postMessage({
      id,
      ...snapshot,
      ...(answers === undefined ? {} : { answers }),
    });
    if (document !== undefined && lineage !== undefined)
      retainLineageEntry(this.documents, lineage, document);
    if (history !== undefined)
      retainLineageEntry(this.histories, historyKey, history);
    this.retainedInput.clear();
    for (const [key, value] of Object.entries(rawInput))
      this.retainedInput.set(key, value);
    this.schemas = schemas;
    this.initialized = true;
  }
}

export class WorkflowWorkerReceiver {
  /**
   * With `ownDocuments`, each document received is one a document store takes without copying it: a whole document is
   * copied and frozen once on arrival, and a patched one shares its unchanged nodes with the one before.
   */
  constructor(private readonly ownDocuments = false) {}

  private readonly documents = new Map<string, WorkflowDocument>();
  private readonly histories = new Map<string, HistorySnapshot>();
  private readonly retainedInput = new Map<string, unknown>();
  private lastDocument: WorkflowDocument | undefined;
  private lastHistory: HistorySnapshot | undefined;
  private schemas: ReadonlyMap<string, NodeSchema> = new Map();
  private readonly interfaces = new ElaborationMemory();

  activate(input: WorkflowWorkerInput): void {
    this.interfaces.activate(input.document, input.schemas);
  }

  release(
    lineage: string,
    pending = new Map<number, { readonly input: WorkflowWorkerInput }>(),
  ): number[] {
    this.documents.delete(lineage);
    this.histories.delete(lineage);
    this.retainedInput.clear();
    if (this.lastDocument?.lineage === lineage) {
      this.lastDocument = undefined;
      this.lastHistory = undefined;
    }
    this.interfaces.release(lineage);
    const cancelled: number[] = [];
    for (const [id, task] of pending)
      if (task.input.document?.lineage === lineage) {
        pending.delete(id);
        cancelled.push(id);
      }
    return cancelled;
  }

  /** A document that shares nothing with the one it is sent against crosses whole, as one replacement of the root. */
  private patched(
    base: WorkflowDocument,
    patch: readonly WirePatchOp[],
  ): WorkflowDocument {
    const whole =
      patch.length === 1 &&
      patch[0]!.op === "replace" &&
      patch[0]!.path.length === 0
        ? (patch[0]!.value as unknown as WorkflowDocument)
        : undefined;
    if (whole === undefined) return applyOpsToDocument(base, patch);
    return this.ownDocuments ? ownedDocument(whole) : whole;
  }

  receive<Input extends WorkflowWorkerInput>(
    snapshot: WorkflowWorkerSnapshot<Input>,
  ): Input {
    const lineage = snapshot.lineage;
    const base =
      (lineage !== undefined ? this.documents.get(lineage) : undefined) ??
      this.lastDocument;
    const document =
      "value" in snapshot.document
        ? snapshot.document.value === undefined || !this.ownDocuments
          ? snapshot.document.value
          : ownedDocument(snapshot.document.value)
        : applyOpsToDocument(base!, snapshot.document.patch);
    if (document !== undefined && lineage !== undefined) {
      const removed = retainLineageEntry(this.documents, lineage, document);
      if (removed !== undefined) {
        this.interfaces.release(removed);
        this.histories.delete(removed);
      }
    }
    this.lastDocument = document;

    const historyKey = lineage ?? "";
    if (snapshot.removedInputKeys?.includes("history")) {
      this.histories.delete(historyKey);
      this.lastHistory = undefined;
    }
    let history =
      (lineage !== undefined ? this.histories.get(lineage) : undefined) ??
      this.lastHistory;
    if (snapshot.history !== undefined) {
      history =
        "value" in snapshot.history
          ? snapshot.history.value
          : applyHistoryPatch(history!, snapshot.history.patch);
      retainLineageEntry(this.histories, historyKey, history);
      this.lastHistory = history;
    }

    if (snapshot.removedInputKeys !== undefined) {
      for (const key of snapshot.removedInputKeys) {
        if (key !== "history") this.retainedInput.delete(key);
      }
    }
    for (const [key, value] of Object.entries(snapshot.input)) {
      this.retainedInput.set(key, value);
    }

    let schemas = this.schemas;
    if (snapshot.removedSchemas.length > 0 || snapshot.schemas.size > 0) {
      const updated = new Map(schemas);
      for (const type of snapshot.removedSchemas) updated.delete(type);
      for (const [type, schema] of snapshot.schemas) updated.set(type, schema);
      schemas = updated;
    }
    this.schemas = schemas;
    return {
      ...Object.fromEntries(this.retainedInput),
      document,
      schemas,
      ...(history === undefined ? {} : { history }),
      ...(snapshot.beforeEdit === undefined || document === undefined
        ? {}
        : { beforeEdit: this.patched(document, snapshot.beforeEdit) }),
    } as unknown as Input;
  }
}

export interface WorkflowThreadSnapshot<Input extends WorkflowWorkerInput> {
  readonly slot: string;
  readonly kind: string;
  readonly priority: number;
  readonly input: Partial<
    Omit<Input, "document" | "schemas" | "beforeEdit" | "history">
  >;
  readonly beforeEdit?: readonly WirePatchOp[];
  readonly history?:
    | { readonly value: HistorySnapshot }
    | { readonly patch: HistorySnapshotPatch };
  readonly sharedTypeAcceptance?: { readonly value: unknown };
  readonly sharedTypeDisplayNames?: { readonly value: unknown };
  readonly hasTypeAcceptance?: boolean;
  readonly hasTypeDisplayNames?: boolean;
  readonly removedInputKeys?: readonly string[];
  readonly lineage?: string;
  readonly document:
    | { readonly value: WorkflowDocument | undefined }
    | { readonly patch: readonly WirePatchOp[] };
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly removedSchemas: readonly string[];
}

const usedSchemasCache = new WeakMap<
  WorkflowDocument["graphs"],
  WeakMap<
    (type: string) => NodeSchema | undefined,
    ReadonlyMap<string, NodeSchema>
  >
>();

/** Collect only the node declarations referenced by the workflow's graphs and any extra types. */
export function usedSchemasForDocument(
  document: WorkflowDocument | undefined,
  resolveSchema: (type: string) => NodeSchema | undefined,
  extraTypes?: Iterable<string>,
  extraSchemas?: Iterable<NodeSchema>,
): ReadonlyMap<string, NodeSchema> {
  if (document === undefined) return new Map();
  if (extraTypes === undefined && extraSchemas === undefined) {
    let byResolver = usedSchemasCache.get(document.graphs);
    const cached = byResolver?.get(resolveSchema);
    if (cached !== undefined) return cached;
    const built = new Map<string, NodeSchema>();
    for (const graph of Object.values(document.graphs)) {
      for (const node of Object.values(graph.nodes)) {
        if (node.type.startsWith("#") || built.has(node.type)) continue;
        const schema = resolveSchema(node.type);
        if (schema !== undefined) built.set(node.type, schema);
      }
    }
    if (byResolver === undefined) {
      byResolver = new WeakMap();
      usedSchemasCache.set(document.graphs, byResolver);
    }
    byResolver.set(resolveSchema, built);
    return built;
  }
  const built = new Map<string, NodeSchema>();
  for (const graph of Object.values(document.graphs)) {
    for (const node of Object.values(graph.nodes)) {
      if (node.type.startsWith("#") || built.has(node.type)) continue;
      const schema = resolveSchema(node.type);
      if (schema !== undefined) built.set(node.type, schema);
    }
  }
  if (extraTypes !== undefined) {
    for (const type of extraTypes) {
      if (type.startsWith("#") || built.has(type)) continue;
      const schema = resolveSchema(type);
      if (schema !== undefined) built.set(type, schema);
    }
  }
  if (extraSchemas !== undefined) {
    for (const schema of extraSchemas) {
      if (!built.has(schema.type)) built.set(schema.type, schema);
    }
  }
  return built;
}

function collectUsedTypes(
  document: WorkflowDocument | undefined,
  beforeEdit: WorkflowDocument | undefined,
): Set<string> {
  const used = new Set<string>();
  for (const doc of [document, beforeEdit]) {
    if (doc === undefined) continue;
    for (const graph of Object.values(doc.graphs)) {
      for (const node of Object.values(graph.nodes)) {
        if (!node.type.startsWith("#")) used.add(node.type);
      }
    }
  }
  return used;
}

/**
 * Persistent sender for one open workflow's dedicated worker.
 * Document and history travel as incremental patches, declarations travel once
 * per used node type, and per-question input fields are retained by slot.
 */
export class WorkflowThreadSender {
  private lastDocument: WorkflowDocument | undefined;
  private lastHistory: HistorySnapshot | undefined;
  private lastTypeAcceptance: unknown = undefined;
  private hasSentTypeAcceptance = false;
  private lastTypeDisplayNames: unknown = undefined;
  private hasSentTypeDisplayNames = false;
  private readonly retainedInputs = new Map<string, Map<string, unknown>>();
  private readonly sentSchemas = new Map<string, NodeSchema>();
  private initialized = false;

  send<Input extends WorkflowWorkerInput>(
    port: Pick<Worker, "postMessage">,
    id: number,
    slot: string,
    kind: string,
    priority: number,
    source: Input,
    answers?: ReadonlyMap<string, unknown>,
    keepAllProvidedSchemas = false,
  ): void {
    const hasTypeAcceptance = Object.hasOwn(source, "typeAcceptance");
    const hasTypeDisplayNames = Object.hasOwn(source, "typeDisplayNames");
    const typeAcceptance = (source as { readonly typeAcceptance?: unknown })
      .typeAcceptance;
    const typeDisplayNames = (source as { readonly typeDisplayNames?: unknown })
      .typeDisplayNames;
    const {
      document,
      schemas,
      authoritativeSchemas,
      beforeEdit,
      history,
      typeAcceptance: _ta,
      typeDisplayNames: _tdn,
      ...rawInput
    } = source as Input & {
      typeAcceptance?: unknown;
      typeDisplayNames?: unknown;
    };
    let sharedTypeAcceptance: { readonly value: unknown } | undefined;
    if (
      hasTypeAcceptance &&
      typeAcceptance !== undefined &&
      (!this.hasSentTypeAcceptance ||
        !Object.is(this.lastTypeAcceptance, typeAcceptance))
    ) {
      sharedTypeAcceptance = { value: typeAcceptance };
    }
    let sharedTypeDisplayNames: { readonly value: unknown } | undefined;
    if (
      hasTypeDisplayNames &&
      typeDisplayNames !== undefined &&
      (!this.hasSentTypeDisplayNames ||
        !Object.is(this.lastTypeDisplayNames, typeDisplayNames))
    ) {
      sharedTypeDisplayNames = { value: typeDisplayNames };
    }
    const lineage = document?.lineage;
    const replace =
      !this.initialized ||
      document === undefined ||
      this.lastDocument === undefined ||
      this.lastDocument.lineage !== lineage;
    const patch = replace
      ? undefined
      : documentPatch(this.lastDocument!, document);
    const replaceRoot =
      !replace &&
      patch!.length === 1 &&
      patch![0]!.op === "replace" &&
      patch![0]!.path.length === 0;

    const sentHistory: WorkflowThreadSnapshot<Input>["history"] =
      history === undefined
        ? undefined
        : !this.initialized || this.lastHistory === undefined
          ? { value: history }
          : { patch: historyPatch(this.lastHistory, history) };

    let slotRetained = this.retainedInputs.get(slot);
    const slotInitialized = slotRetained !== undefined;
    if (slotRetained === undefined) {
      slotRetained = new Map();
      this.retainedInputs.set(slot, slotRetained);
    }
    const input: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawInput)) {
      if (
        !slotInitialized ||
        !slotRetained.has(key) ||
        !Object.is(slotRetained.get(key), value)
      ) {
        input[key] = value;
      }
    }
    const removedInputKeys: string[] = [];
    for (const key of slotRetained.keys()) {
      if (!Object.hasOwn(rawInput, key)) removedInputKeys.push(key);
    }
    if (history === undefined && slotRetained.has("__hasHistory")) {
      slotRetained.delete("__hasHistory");
      removedInputKeys.push("history");
    }

    const changedSchemas = new Map<string, NodeSchema>();
    const recordSchema = (type: string, schema: NodeSchema): void => {
      const sent = this.sentSchemas.get(type);
      if (sent === schema) return;
      if (
        sent !== undefined &&
        JSON.stringify(sent) === JSON.stringify(schema)
      ) {
        this.sentSchemas.set(type, schema);
        return;
      }
      changedSchemas.set(type, schema);
      this.sentSchemas.set(type, schema);
    };
    const usedTypes = collectUsedTypes(document, beforeEdit);
    if (keepAllProvidedSchemas) {
      for (const [type, schema] of schemas) recordSchema(type, schema);
    } else {
      for (const type of usedTypes) {
        const schema = schemas.get(type);
        if (schema !== undefined) recordSchema(type, schema);
      }
      for (const [type, schema] of schemas) {
        if (schema.editorRole !== undefined) recordSchema(type, schema);
      }
    }
    const removedSchemas: string[] = [];
    for (const [type, sent] of [...this.sentSchemas]) {
      const current = schemas.get(type);
      if (current !== undefined) {
        if (current !== sent) recordSchema(type, current);
      } else if (
        authoritativeSchemas !== false &&
        (kind === "replacements" || usedTypes.has(type))
      ) {
        this.sentSchemas.delete(type);
        removedSchemas.push(type);
      }
    }

    const snapshot: WorkflowThreadSnapshot<Input> = {
      slot,
      kind,
      priority,
      input: input as Partial<
        Omit<Input, "document" | "schemas" | "beforeEdit" | "history">
      >,
      ...(beforeEdit === undefined || document === undefined
        ? {}
        : { beforeEdit: documentPatch(document, beforeEdit) }),
      ...(sentHistory === undefined ? {} : { history: sentHistory }),
      ...(sharedTypeAcceptance === undefined ? {} : { sharedTypeAcceptance }),
      ...(sharedTypeDisplayNames === undefined
        ? {}
        : { sharedTypeDisplayNames }),
      ...(hasTypeAcceptance
        ? { hasTypeAcceptance: typeAcceptance !== undefined }
        : {}),
      ...(hasTypeDisplayNames
        ? { hasTypeDisplayNames: typeDisplayNames !== undefined }
        : {}),
      ...(removedInputKeys.length > 0 ? { removedInputKeys } : {}),
      ...(lineage !== undefined ? { lineage } : {}),
      document:
        replace || replaceRoot ? { value: document } : { patch: patch! },
      schemas: changedSchemas,
      removedSchemas,
    };
    port.postMessage({
      id,
      ...snapshot,
      ...(answers === undefined ? {} : { answers }),
    });
    if (document !== undefined) this.lastDocument = document;
    if (sharedTypeAcceptance !== undefined) {
      this.lastTypeAcceptance = typeAcceptance;
      this.hasSentTypeAcceptance = true;
    }
    if (sharedTypeDisplayNames !== undefined) {
      this.lastTypeDisplayNames = typeDisplayNames;
      this.hasSentTypeDisplayNames = true;
    }
    if (history !== undefined) {
      this.lastHistory = history;
      slotRetained.set("__hasHistory", true);
    }
    for (const key of [...slotRetained.keys()]) {
      if (key !== "__hasHistory") slotRetained.delete(key);
    }
    for (const [key, value] of Object.entries(rawInput))
      slotRetained.set(key, value);
    this.initialized = true;
  }
}

/**
 * Persistent receiver inside one open workflow's worker.
 * Shares one document, one schema table, and one ElaborationMemory across all questions.
 */
export class WorkflowThreadReceiver {
  private lastDocument: WorkflowDocument | undefined;
  private lastHistory: HistorySnapshot | undefined;
  private sharedTypeAcceptance: unknown = undefined;
  private sharedTypeDisplayNames: unknown = undefined;
  private cachedVirtualPair:
    | {
        readonly raw: ReadonlyMap<string, NodeSchema>;
        readonly schemas: ReadonlyMap<string, NodeSchema>;
        readonly aligned: ReadonlyMap<string, NodeSchema>;
      }
    | undefined;
  private readonly retainedInputs = new Map<string, Map<string, unknown>>();
  private schemas: ReadonlyMap<string, NodeSchema> = new Map();
  private readonly interfaces = new ElaborationMemory();

  activate(input: WorkflowWorkerInput): void {
    this.interfaces.activate(input.document, input.schemas);
  }

  receive<Input extends WorkflowWorkerInput>(
    snapshot: WorkflowThreadSnapshot<Input>,
  ): Input {
    const document =
      "value" in snapshot.document
        ? snapshot.document.value
        : applyOpsToDocument(this.lastDocument!, snapshot.document.patch);
    if (document !== undefined) this.lastDocument = document;

    let slotRetained = this.retainedInputs.get(snapshot.slot);
    if (slotRetained === undefined) {
      slotRetained = new Map();
      this.retainedInputs.set(snapshot.slot, slotRetained);
    }
    let includeHistory = slotRetained.get("__hasHistory") === true;
    if (snapshot.removedInputKeys?.includes("history")) {
      includeHistory = false;
      slotRetained.delete("__hasHistory");
    }
    if (snapshot.history !== undefined) {
      this.lastHistory =
        "value" in snapshot.history
          ? snapshot.history.value
          : applyHistoryPatch(this.lastHistory!, snapshot.history.patch);
      includeHistory = true;
      slotRetained.set("__hasHistory", true);
    }

    if (snapshot.sharedTypeAcceptance !== undefined) {
      this.sharedTypeAcceptance = snapshot.sharedTypeAcceptance.value;
    }
    if (snapshot.sharedTypeDisplayNames !== undefined) {
      this.sharedTypeDisplayNames = snapshot.sharedTypeDisplayNames.value;
    }
    if (snapshot.hasTypeAcceptance !== undefined) {
      slotRetained.set("__hasTypeAcceptance", snapshot.hasTypeAcceptance);
    }
    if (snapshot.hasTypeDisplayNames !== undefined) {
      slotRetained.set("__hasTypeDisplayNames", snapshot.hasTypeDisplayNames);
    }
    if (snapshot.removedInputKeys !== undefined) {
      for (const key of snapshot.removedInputKeys) {
        if (key !== "history") slotRetained.delete(key);
      }
    }
    for (const [key, value] of Object.entries(snapshot.input)) {
      slotRetained.set(key, value);
    }

    let schemas = this.schemas;
    if (snapshot.removedSchemas.length > 0 || snapshot.schemas.size > 0) {
      const updated = new Map(schemas);
      for (const type of snapshot.removedSchemas) updated.delete(type);
      for (const [type, schema] of snapshot.schemas) updated.set(type, schema);
      schemas = updated;
    }
    this.schemas = schemas;

    const plainInput: Record<string, unknown> = {};
    for (const [key, value] of slotRetained) {
      if (
        key !== "__hasHistory" &&
        key !== "__hasTypeAcceptance" &&
        key !== "__hasTypeDisplayNames"
      ) {
        plainInput[key] = value;
      }
    }
    if (slotRetained.get("__hasTypeAcceptance") !== undefined) {
      plainInput["typeAcceptance"] =
        slotRetained.get("__hasTypeAcceptance") === true
          ? this.sharedTypeAcceptance
          : undefined;
    }
    if (slotRetained.get("__hasTypeDisplayNames") !== undefined) {
      plainInput["typeDisplayNames"] =
        slotRetained.get("__hasTypeDisplayNames") === true
          ? this.sharedTypeDisplayNames
          : undefined;
    }
    const rawVirtual = plainInput["virtualSchemas"];
    if (rawVirtual instanceof Map) {
      if (
        this.cachedVirtualPair?.raw === rawVirtual &&
        this.cachedVirtualPair.schemas === schemas
      ) {
        plainInput["virtualSchemas"] = this.cachedVirtualPair.aligned;
      } else {
        const aligned = new Map<string, NodeSchema>();
        for (const [type, vSchema] of rawVirtual as ReadonlyMap<
          string,
          NodeSchema
        >) {
          aligned.set(type, schemas.get(type) ?? vSchema);
        }
        this.cachedVirtualPair = { raw: rawVirtual, schemas, aligned };
        plainInput["virtualSchemas"] = aligned;
      }
    }

    return {
      ...plainInput,
      document,
      schemas,
      ...(!includeHistory || this.lastHistory === undefined
        ? {}
        : { history: this.lastHistory }),
      ...(snapshot.beforeEdit === undefined || document === undefined
        ? {}
        : { beforeEdit: applyOpsToDocument(document, snapshot.beforeEdit) }),
    } as unknown as Input;
  }
}

const NO_VIRTUAL_SCHEMAS: ReadonlyMap<string, NodeSchema> = new Map();
const NO_BEFORE_GRAPHS: object = {};
const mapSchemasCache = new WeakMap<
  WorkflowDocument["graphs"],
  WeakMap<
    ReadonlyMap<string, NodeSchema>,
    WeakMap<
      ReadonlyMap<string, NodeSchema>,
      WeakMap<object, ReadonlyMap<string, NodeSchema>>
    >
  >
>();

/**
 * Memoized per-graph subset of declarations referenced by `document` (and `beforeEdit` when given),
 * preserving Map reference identity across renders and view-only edits.
 */
export function usedSchemasForMap(
  document: WorkflowDocument | undefined,
  sourceSchemas: ReadonlyMap<string, NodeSchema>,
  virtualSchemas: ReadonlyMap<string, NodeSchema> = NO_VIRTUAL_SCHEMAS,
  beforeEdit?: WorkflowDocument,
): ReadonlyMap<string, NodeSchema> {
  if (document === undefined) return NO_VIRTUAL_SCHEMAS;
  const beforeKey: object =
    beforeEdit === undefined || beforeEdit.graphs === document.graphs
      ? NO_BEFORE_GRAPHS
      : beforeEdit.graphs;
  let bySource = mapSchemasCache.get(document.graphs);
  if (bySource === undefined) {
    bySource = new WeakMap();
    mapSchemasCache.set(document.graphs, bySource);
  }
  let byVirtual = bySource.get(sourceSchemas);
  if (byVirtual === undefined) {
    byVirtual = new WeakMap();
    bySource.set(sourceSchemas, byVirtual);
  }
  let byBefore = byVirtual.get(virtualSchemas);
  if (byBefore === undefined) {
    byBefore = new WeakMap();
    byVirtual.set(virtualSchemas, byBefore);
  }
  const cached = byBefore.get(beforeKey);
  if (cached !== undefined) return cached;

  const built = new Map<string, NodeSchema>();
  for (const doc of beforeEdit === undefined ||
  beforeEdit.graphs === document.graphs
    ? [document]
    : [document, beforeEdit]) {
    for (const graph of Object.values(doc.graphs)) {
      for (const node of Object.values(graph.nodes)) {
        if (node.type.startsWith("#") || built.has(node.type)) continue;
        const schema =
          virtualSchemas.get(node.type) ?? sourceSchemas.get(node.type);
        if (schema !== undefined) built.set(node.type, schema);
      }
    }
  }
  for (const [type, schema] of virtualSchemas) {
    if (schema.editorRole !== undefined && !built.has(type))
      built.set(type, schema);
  }
  byBefore.set(beforeKey, built);
  return built;
}
