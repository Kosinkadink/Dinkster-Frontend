import { asNodeId, buildGraphConnectivity, documentNodeResolver, effectiveOccurrenceTopology, effectiveWidgetDefault, elabInputsOf, elaborateInterface, occurrenceDynamicView, occurrenceKey, readWhenUnset, subgraphDefIdOf, valueKeyOf, widgetValueOf, type AssetRef, type ElaborateOptions, type Json, type LinkId, type SchemaResolver, type WorkflowDocument } from '@dinkster/core'
import { occurrenceWalker, type LookupAnswerState, type NodeSchema, type ValueOwner } from '@dinkster/core'
import { mediaBeforeRun } from './media-before-run.js'
import { lookupArgsJson, type LookupEntry } from '@dinkster/client'

export interface WorkflowDependenciesInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly authoritativeSchemas?: boolean
  readonly typeDisplayNames: SchemaResolver['typeDisplayNames']
  readonly typeAcceptance: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>>
  readonly lookupEntries: ReadonlyMap<string, LookupEntry>
}

export interface WorkflowDependencies {
  readonly assets: readonly WorkflowAssetOccurrence[]
  readonly models: readonly WorkflowNamedAssetOccurrence[]
  readonly unresolvedFiles: readonly WorkflowNamedAssetOccurrence[]
  readonly wiredOccurrences: ReadonlySet<string>
}

/** Requirement traversal is separate from the host's availability requests. */
export function workflowDependencies(input: WorkflowDependenciesInput): WorkflowDependencies {
  const resolve = Object.assign((type: string) => input.schemas.get(type), {
    typeDisplayNames: input.typeDisplayNames, typeAcceptance: () => input.typeAcceptance,
  })
  const assets = workflowAssetOccurrences(input.document, resolve)
  const exact = assets.some(item => item.asset.mediaType.startsWith('video/')) ? new Set<string>() : undefined
  const named = workflowNamedAssetOccurrences(input.document, resolve, (lookup, args) =>
    input.lookupEntries.get(lookupArgsJson([lookup, args])) as LookupAnswerState | undefined, exact)
  return {
    assets: exact?.size ? assets.map(item =>
      exact.has(item.asset.digest) ? { ...item, exactFrames: true } : item) : assets,
    models: named.filter((field) => field.kind.startsWith('model/')),
    unresolvedFiles: named.filter((field) => !field.kind.startsWith('model/') && field.name.length > 0 && field.asset === undefined),
    wiredOccurrences: new Set(named.filter((field) => field.outputWired).map((field) =>
      occurrenceKey({ instancePath: (field.instancePath ?? []).map(asNodeId), node: asNodeId(field.node) }))),
  }
}

export function isAssetRef(value: unknown): value is AssetRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const ref = value as Partial<AssetRef>
  return Object.keys(value).length === 5 && /^blake3:[0-9a-f]{64}$/.test(ref.digest ?? '') &&
    typeof ref.name === 'string' && Number.isSafeInteger(ref.size) && (ref.size ?? -1) >= 0 &&
    typeof ref.mediaType === 'string' && typeof ref.virtualPath === 'string'
}

const EXT_KEY = 'dinkster.assetLocations'

export interface WorkflowAssetOccurrence {
  readonly exactFrames?: boolean
  readonly graph: string
  readonly node: string
  readonly input: string
  readonly index: number
  readonly asset: AssetRef
  readonly instancePath?: readonly string[]
}

export interface AssetLocationHint {
  readonly machine: string
  readonly paths: readonly string[]
}

function instancePaths(doc: WorkflowDocument): ReadonlyMap<string, readonly string[]> {
  const paths = new Map<string, readonly string[]>()
  const visit = (graphId: string, path: readonly string[]): void => {
    if (paths.has(graphId)) return
    paths.set(graphId, path)
    for (const node of Object.values(doc.graphs[graphId]?.nodes ?? {})) {
      const child = subgraphDefIdOf(node.type)
      if (child !== undefined) visit(child, [...path, node.id])
    }
  }
  visit(doc.root, [])
  return paths
}

export interface WorkflowNamedAssetOccurrence {
  readonly graph: string
  readonly node: string
  readonly input: string
  readonly name: string
  readonly kind: string
  readonly asset?: AssetRef
  readonly owner?: ValueOwner & { readonly instancePath: readonly string[] }
  readonly valid: boolean
  readonly outputWired: boolean
  readonly instancePath?: readonly string[]
}

/** Read active, unwired model fields with their exact reference or name. */
export function workflowModelOccurrences(
  doc: WorkflowDocument,
  resolveSchema: SchemaResolver,
  lookupAnswers: ElaborateOptions['lookupAnswers'],
): readonly WorkflowNamedAssetOccurrence[] {
  return workflowNamedAssetOccurrences(doc, resolveSchema, lookupAnswers).filter((field) => field.kind.startsWith('model/'))
}

export function runModelReferences(...args: Parameters<typeof workflowModelOccurrences>) {
  return workflowModelOccurrences(...args).flatMap(({ name, kind, asset }) =>
    asset === undefined ? [] : [{ name, kind, asset }])
}

/** Active, unwired file fields, shared by model presence and run notices. */
function workflowNamedAssetOccurrences(
  doc: WorkflowDocument,
  resolveSchema: SchemaResolver,
  lookupAnswers: ElaborateOptions['lookupAnswers'],
  exact?: Set<string>,
): readonly WorkflowNamedAssetOccurrence[] {
  const resolve = documentNodeResolver(doc, resolveSchema)
  const walker = exact && occurrenceWalker(doc, resolveSchema)
  const visit = (graphId: string, path: readonly string[], ancestors: ReadonlySet<string>): WorkflowNamedAssetOccurrence[] => {
    const graph = doc.graphs[graphId]
    if (graph === undefined || ancestors.has(graphId)) return []
    const nextAncestors = new Set(ancestors).add(graphId)
    const view = occurrenceDynamicView(doc, resolveSchema, path)
    const effective = path.length === 0 ? undefined : effectiveOccurrenceTopology(doc, resolveSchema, {
      instancePath: path.slice(0, -1).map(asNodeId), node: asNodeId(path[path.length - 1]!),
    })
    const connectivity = buildGraphConnectivity(effective === undefined ? graph : {
      ...graph, nets: {}, links: Object.fromEntries(effective.links.map((link, index) => {
        const id = `__model_presence_${index}` as LinkId
        return [id, { id, from: link.from.endpoint, to: link.to.endpoint }]
      })),
    })
    return Object.values(graph.nodes).flatMap((stored) => {
      if (stored.mode === 'muted' || stored.mode === 'bypassed') return []
      const child = subgraphDefIdOf(stored.type)
      if (child !== undefined) return visit(child, [...path, stored.id], nextAncestors)
      const node = { ...stored, values: view.values.get(stored.id) ?? stored.values,
        ...(view.dynamic.has(stored.id) ? { dynamic: view.dynamic.get(stored.id)! } : {}) }
      const schema = resolve(graph.id, node, path.map(asNodeId))
      if (schema === undefined) return []
      const base = connectivity(node.id)
      const inputs = [...new Set([...(base.inputPorts?.() ?? []), ...(view.inputPorts.get(node.id) ?? [])])]
      const connected = { ...base, isInputConnected: (port: string) => inputs.includes(port), inputPorts: () => inputs }
      const frameInputs = new Set<string>()
      const rows = elabInputsOf(elaborateInterface(schema, node, connected, {
        promoteGhosts: false, ...(lookupAnswers === undefined ? {} : { lookupAnswers }),
        inputFacts: (inputId, fact) => {
          if (fact === 'frames') frameInputs.add(inputId)
          return undefined
        },
      }))
      // Tracing a wire elaborates its producers. Do that outside the consumer's memoized reads.
      if (walker && exact) for (const inputId of frameInputs) {
        const value = connected.isInputConnected(inputId) ? undefined : node.values[inputId]
        const asset = isAssetRef(value) ? value : mediaBeforeRun(walker, { graphId, instancePath: path, nodeId: node.id, inputId })?.asset
        if (asset) exact.add(asset.digest)
      }
      return rows.flatMap((item): WorkflowNamedAssetOccurrence[] => {
        const widget = item.spec.widget
        const input = valueKeyOf(item)
        if (item.apiName === undefined || item.spec.sent === false || connected.isInputConnected(input) ||
            widgetValueOf(item.spec.widget) !== 'file' || widget?.place === true || widget === undefined) return []
        const value = item.derivedValue ?? node.values[input] ?? item.automatic?.value ?? effectiveWidgetDefault(widget)
        const asset = isAssetRef(value) ? value : undefined
        // Source selections can hold a file or a file-free choice. Only the file is a requirement.
        if (widget.selection === true && asset === undefined) return []
        const name = asset?.name ?? value
        if (typeof name !== 'string') return []
        const valid = !widget.kind?.startsWith('model/') || (name.length > 0 && name.length <= 4096 && !/[\\\x00-\x1f\x7f]/.test(name) && !/^[A-Za-z]:/.test(name) &&
          !name.split('/').some((part) => part === '' || part === '.' || part === '..') &&
          (!name.includes('/') || widget.kind === 'model/text-encoder'))
        // An exposed field without an override still uses the inner default.
        const owner = asset && view.valueOwners.get(node.id)?.get(input)
        const outer = owner && doc.graphs[owner.graphId]?.nodes[owner.nodeId]?.values[owner.valueKey]
        return [{ graph: graph.id, node: node.id, input, name, kind: widget.kind ?? '', valid, instancePath: path,
          outputWired: (base.outputPorts?.().length ?? 0) > 0,
          ...(owner && isAssetRef(outer) && outer.digest === asset?.digest ? {
            owner: { ...owner, instancePath: path.slice(0, [...ancestors].indexOf(owner.graphId)) },
          } : {}),
          ...(asset === undefined ? {} : { asset }),
        }]
      })
    })
  }
  return visit(doc.root, [], new Set())
}

export function workflowAssetOccurrences(doc: WorkflowDocument, resolveSchema?: SchemaResolver): readonly WorkflowAssetOccurrence[] {
  const paths = instancePaths(doc)
  const stored = Object.values(doc.graphs).flatMap((graph) => Object.values(graph.nodes).flatMap((node) =>
    Object.entries(node.values).flatMap(([input, value]) => {
      const values = Array.isArray(value) ? value : [value]
      return values.flatMap((asset, index) => isAssetRef(asset)
        ? [{ graph: graph.id, node: node.id, input, index, asset,
            ...(paths.has(graph.id) ? { instancePath: paths.get(graph.id)! } : {}) }] : [])
    })))
  if (resolveSchema === undefined) return stored
  const defaults: WorkflowAssetOccurrence[] = []
  const resolve = documentNodeResolver(doc, resolveSchema)
  const visit = (graphId: string, path: readonly string[], ancestors: ReadonlySet<string>): void => {
    const graph = doc.graphs[graphId]
    if (graph === undefined || ancestors.has(graphId)) return
    const view = occurrenceDynamicView(doc, resolveSchema, path, path.length === 0 ? graphId : doc.root)
    const connected = buildGraphConnectivity(graph)
    for (const node of Object.values(graph.nodes)) {
      const child = subgraphDefIdOf(node.type)
      if (child !== undefined) {
        visit(child, [...path, node.id], new Set(ancestors).add(graphId))
        continue
      }
      const effective = { ...node, values: view.values.get(node.id) ?? node.values,
        ...(view.dynamic.has(node.id) ? { dynamic: view.dynamic.get(node.id)! } : {}) }
      const schema = resolve(graph.id, effective, path.map(asNodeId))
      if (schema === undefined) continue
      for (const field of elabInputsOf(elaborateInterface(schema, effective, connected(node.id), { promoteGhosts: false }))) {
        const input = valueKeyOf(field)
        if (Object.hasOwn(effective.values, input)) continue
        const value = readWhenUnset(field.spec)
        const values = Array.isArray(value) ? value : [value]
        values.forEach((asset, index) => {
          if (isAssetRef(asset)) defaults.push({ graph: graph.id, node: node.id, input, index, asset, instancePath: path })
        })
      }
    }
  }
  visit(doc.root, [], new Set())
  for (const graphId of Object.keys(doc.graphs)) if (!paths.has(graphId)) visit(graphId, [], new Set())
  return [...stored, ...defaults]
}

const isObject = (value: Json | undefined): value is { readonly [key: string]: Json } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Saved hints describe previous observations, never authority to read a path. */
export function savedAssetLocation(doc: WorkflowDocument, occurrence: WorkflowAssetOccurrence): AssetLocationHint | undefined {
  const raw = doc.meta?.ext?.[EXT_KEY]
  if (!isObject(raw) || raw['version'] !== 1 || !Array.isArray(raw['observations'])) return undefined
  const observation = raw['observations'].find((entry) => isObject(entry) &&
    entry['digest'] === occurrence.asset.digest && entry['graph'] === occurrence.graph &&
    entry['node'] === occurrence.node && entry['input'] === occurrence.input && entry['index'] === occurrence.index)
  if (!isObject(observation) || typeof observation['machine'] !== 'string' ||
      !Array.isArray(observation['paths']) || !observation['paths'].every((path) => typeof path === 'string')) return undefined
  return { machine: observation['machine'], paths: observation['paths'] as readonly string[] }
}

export function stampAssetLocations(
  doc: WorkflowDocument,
  observed: ReadonlyMap<string, AssetLocationHint> | undefined,
): WorkflowDocument {
  const observations = workflowAssetOccurrences(doc).flatMap((occurrence) => {
    const hint = observed?.get(occurrence.asset.digest) ?? savedAssetLocation(doc, occurrence)
    return hint === undefined ? [] : [{
      graph: occurrence.graph, node: occurrence.node, input: occurrence.input, index: occurrence.index,
      digest: occurrence.asset.digest, machine: hint.machine, paths: [...hint.paths],
    }]
  })
  if (observations.length === 0) return doc
  return { ...doc, meta: { ...doc.meta, ext: { ...doc.meta?.ext,
    [EXT_KEY]: { version: 1, observations },
  } } }
}
