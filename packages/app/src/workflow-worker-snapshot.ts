import { applyOpsToDocument, ElaborationMemory, ownedDocument, type Json, type JsonObject, type NodeSchema, type WirePatchOp, type WorkflowDocument } from '@dinkster/core'

export interface WorkflowWorkerInput {
  readonly document: WorkflowDocument | undefined
  readonly schemas: ReadonlyMap<string, NodeSchema>
  /** The document before the edit that made `document`. It crosses as its difference from `document`, so the worker's copy shares every unchanged node with it. */
  readonly beforeEdit?: WorkflowDocument
}

export interface WorkflowWorkerSnapshot<Input extends WorkflowWorkerInput> {
  readonly releaseLineage?: string
  readonly input: Partial<Omit<Input, 'document' | 'schemas' | 'beforeEdit'>>
  readonly beforeEdit?: readonly WirePatchOp[]
  readonly removedInputKeys?: readonly string[]
  readonly lineage?: string
  readonly document: { readonly value: WorkflowDocument | undefined } | { readonly patch: readonly WirePatchOp[] }
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly removedSchemas: readonly string[]
}

const MAX_RETAINED_LINEAGES = 16
const patchCache = new WeakMap<WorkflowDocument, WeakMap<WorkflowDocument, readonly WirePatchOp[]>>()

/** Immutable document branches that did not change never cross the worker boundary again. */
function changes(before: Json, after: Json, path: readonly (string | number)[], patch: WirePatchOp[]): void {
  if (before === after) return
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    for (let index = 0; index < before.length; index++) changes(before[index]!, after[index]!, [...path, index], patch)
    return
  }
  if (before === null || after === null || typeof before !== 'object' || typeof after !== 'object' ||
    Array.isArray(before) || Array.isArray(after)) {
    patch.push({ op: 'replace', path, value: after })
    return
  }
  for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) patch.push({ op: 'remove', path: [...path, key] })
  for (const [key, value] of Object.entries(after)) {
    if (!Object.hasOwn(before, key)) patch.push({ op: 'add', path: [...path, key], value })
    else changes((before as JsonObject)[key]!, value, [...path, key], patch)
  }
}

function documentPatch(before: WorkflowDocument, after: WorkflowDocument): readonly WirePatchOp[] {
  if (before === after) return []
  let fromBefore = patchCache.get(before)
  const cached = fromBefore?.get(after)
  if (cached !== undefined) return cached
  const patch: WirePatchOp[] = []
  // Only top-level branches whose references changed need traversal; if a
  // deserialized copy shares no references, sending its value avoids building
  // thousands of fine-grained leaf ops on the main thread.
  const sharedBranch = before.graphs === after.graphs || before.view === after.view ||
    Object.entries(after.graphs).some(([id, graph]) => before.graphs[id] === graph ||
      (before.graphs[id] !== undefined && Object.entries(graph.nodes).some(([nid, node]) => before.graphs[id]!.nodes[nid] === node)))
  if (!sharedBranch && Object.keys(after.graphs[after.root]?.nodes ?? {}).length > 32) {
    return [{ op: 'replace', path: [], value: after as unknown as Json }]
  }
  changes(before as unknown as Json, after as unknown as Json, [], patch)
  if (fromBefore === undefined) {
    fromBefore = new WeakMap()
    patchCache.set(before, fromBefore)
  }
  fromBefore.set(after, patch)
  return patch
}

function retainLineageDocument(map: Map<string, WorkflowDocument>, lineage: string, doc: WorkflowDocument): string | undefined {
  map.delete(lineage)
  map.set(lineage, doc)
  if (map.size > MAX_RETAINED_LINEAGES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
    return oldest
  }
}

/** One ordered transport stream per worker, shared by all of that worker's view slots. */
export class WorkflowWorkerSender {
  private readonly documents = new Map<string, WorkflowDocument>()
  private readonly retainedInput = new Map<string, unknown>()
  private schemas: ReadonlyMap<string, NodeSchema> = new Map()
  private initialized = false

  release(port: Pick<Worker, 'postMessage'>, lineage: string): void {
    this.documents.delete(lineage)
    this.retainedInput.clear()
    port.postMessage({ id: 0, releaseLineage: lineage })
  }

  send<Input extends WorkflowWorkerInput>(port: Pick<Worker, 'postMessage'>, id: number, source: Input,
    answers?: ReadonlyMap<string, unknown>): void {
    const { document, schemas, beforeEdit, ...rawInput } = source
    const lineage = document?.lineage
    const previous = lineage !== undefined ? this.documents.get(lineage) : undefined
    const replace = !this.initialized || document === undefined || previous === undefined
    const patch = replace ? undefined : documentPatch(previous, document)
    const replaceRoot = !replace && patch!.length === 1 && patch![0]!.op === 'replace' && patch![0]!.path.length === 0

    const input: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(rawInput)) {
      if (!this.initialized || !this.retainedInput.has(key) || !Object.is(this.retainedInput.get(key), value)) {
        input[key] = value
      }
    }
    const removedInputKeys: string[] = []
    for (const key of this.retainedInput.keys()) {
      if (!Object.hasOwn(rawInput, key)) removedInputKeys.push(key)
    }

    const changedSchemas = new Map<string, NodeSchema>()
    for (const [type, schema] of schemas) {
      if (this.schemas.get(type) !== schema) changedSchemas.set(type, schema)
    }
    const removedSchemas: string[] = []
    for (const type of this.schemas.keys()) {
      if (!schemas.has(type)) removedSchemas.push(type)
    }

    const snapshot: WorkflowWorkerSnapshot<Input> = {
      input: input as Partial<Omit<Input, 'document' | 'schemas' | 'beforeEdit'>>,
      ...(beforeEdit === undefined || document === undefined ? {} : { beforeEdit: documentPatch(document, beforeEdit) }),
      ...(removedInputKeys.length > 0 ? { removedInputKeys } : {}),
      ...(lineage !== undefined ? { lineage } : {}),
      document: replace || replaceRoot ? { value: document } : { patch: patch! },
      schemas: changedSchemas,
      removedSchemas,
    }
    port.postMessage({ id, ...snapshot, ...(answers === undefined ? {} : { answers }) })
    if (document !== undefined && lineage !== undefined) retainLineageDocument(this.documents, lineage, document)
    this.retainedInput.clear()
    for (const [key, value] of Object.entries(rawInput)) this.retainedInput.set(key, value)
    this.schemas = schemas
    this.initialized = true
  }
}

export class WorkflowWorkerReceiver {
  /**
   * With `ownDocuments`, each document received is one a document store takes without copying it: a whole document is
   * copied and frozen once on arrival, and a patched one shares its unchanged nodes with the one before.
   */
  constructor(private readonly ownDocuments = false) {}

  private readonly documents = new Map<string, WorkflowDocument>()
  private readonly retainedInput = new Map<string, unknown>()
  private lastDocument: WorkflowDocument | undefined
  private schemas: ReadonlyMap<string, NodeSchema> = new Map()
  private readonly interfaces = new ElaborationMemory()

  activate(input: WorkflowWorkerInput): void {
    this.interfaces.activate(input.document, input.schemas)
  }

  release(lineage: string, pending = new Map<number, { readonly input: WorkflowWorkerInput }>()): number[] {
    this.documents.delete(lineage)
    this.retainedInput.clear()
    if (this.lastDocument?.lineage === lineage) this.lastDocument = undefined
    this.interfaces.release(lineage)
    const cancelled: number[] = []
    for (const [id, task] of pending) if (task.input.document?.lineage === lineage) {
      pending.delete(id)
      cancelled.push(id)
    }
    return cancelled
  }

  /** A document that shares nothing with the one it is sent against crosses whole, as one replacement of the root. */
  private patched(base: WorkflowDocument, patch: readonly WirePatchOp[]): WorkflowDocument {
    const whole = patch.length === 1 && patch[0]!.op === 'replace' && patch[0]!.path.length === 0 ? patch[0]!.value as unknown as WorkflowDocument : undefined
    if (whole === undefined) return applyOpsToDocument(base, patch)
    return this.ownDocuments ? ownedDocument(whole) : whole
  }

  receive<Input extends WorkflowWorkerInput>(snapshot: WorkflowWorkerSnapshot<Input>): Input {
    const lineage = snapshot.lineage
    const base = (lineage !== undefined ? this.documents.get(lineage) : undefined) ?? this.lastDocument
    const document = 'value' in snapshot.document
      ? snapshot.document.value === undefined || !this.ownDocuments ? snapshot.document.value : ownedDocument(snapshot.document.value)
      : applyOpsToDocument(base!, snapshot.document.patch)
    if (document !== undefined && lineage !== undefined) {
      const removed = retainLineageDocument(this.documents, lineage, document)
      if (removed !== undefined) this.interfaces.release(removed)
    }
    this.lastDocument = document

    if (snapshot.removedInputKeys !== undefined) {
      for (const key of snapshot.removedInputKeys) this.retainedInput.delete(key)
    }
    for (const [key, value] of Object.entries(snapshot.input)) {
      this.retainedInput.set(key, value)
    }

    let schemas = this.schemas
    if (snapshot.removedSchemas.length > 0 || snapshot.schemas.size > 0) {
      const updated = new Map(schemas)
      for (const type of snapshot.removedSchemas) updated.delete(type)
      for (const [type, schema] of snapshot.schemas) updated.set(type, schema)
      schemas = updated
    }
    this.schemas = schemas
    return { ...Object.fromEntries(this.retainedInput), document, schemas,
      ...(snapshot.beforeEdit === undefined || document === undefined ? {} : { beforeEdit: this.patched(document, snapshot.beforeEdit) }),
    } as unknown as Input
  }
}
