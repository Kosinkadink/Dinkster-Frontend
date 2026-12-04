import { applyOps, type Json, type JsonObject, type NodeSchema, type WirePatchOp, type WorkflowDocument } from '@dinkster/core'

export interface WorkflowWorkerInput {
  readonly document: WorkflowDocument | undefined
  readonly schemas: ReadonlyMap<string, NodeSchema>
}

export interface WorkflowWorkerSnapshot<Input extends WorkflowWorkerInput> {
  readonly input: Omit<Input, 'document' | 'schemas'>
  readonly document: { readonly value: WorkflowDocument | undefined } | { readonly patch: readonly WirePatchOp[] }
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly removedSchemas: readonly string[]
}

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

/** One ordered transport stream per worker, shared by all of that worker's view slots. */
export class WorkflowWorkerSender {
  private document: WorkflowDocument | undefined
  private schemas: ReadonlyMap<string, NodeSchema> = new Map()
  private initialized = false

  send<Input extends WorkflowWorkerInput>(port: Pick<Worker, 'postMessage'>, id: number, source: Input): void {
    const { document, schemas, ...input } = source
    const patch: WirePatchOp[] = []
    const replace = !this.initialized || document === undefined || this.document === undefined || document.lineage !== this.document.lineage
    if (!replace) changes(this.document as unknown as Json, document as unknown as Json, [], patch)
    const snapshot: WorkflowWorkerSnapshot<Input> = {
      input,
      document: replace ? { value: document } : { patch },
      schemas: new Map([...schemas].filter(([type, schema]) => this.schemas.get(type) !== schema)),
      removedSchemas: [...this.schemas.keys()].filter((type) => !schemas.has(type)),
    }
    port.postMessage({ id, ...snapshot })
    this.document = document
    this.schemas = schemas
    this.initialized = true
  }
}

export class WorkflowWorkerReceiver {
  private document: WorkflowDocument | undefined
  private schemas: ReadonlyMap<string, NodeSchema> = new Map()

  receive<Input extends WorkflowWorkerInput>(snapshot: WorkflowWorkerSnapshot<Input>): Input {
    const document = 'value' in snapshot.document ? snapshot.document.value
      : applyOps(this.document as unknown as Json, snapshot.document.patch) as unknown as WorkflowDocument
    let schemas = this.schemas
    if (snapshot.removedSchemas.length > 0 || snapshot.schemas.size > 0) {
      const updated = new Map(schemas)
      for (const type of snapshot.removedSchemas) updated.delete(type)
      for (const [type, schema] of snapshot.schemas) updated.set(type, schema)
      schemas = updated
    }
    this.document = document
    this.schemas = schemas
    return { ...snapshot.input, document, schemas } as unknown as Input
  }
}
