import { canonicalJson, documentResolver, materializeBlueprint, sha256Hex, subgraphDefIdOf, t,
  type CommandInvocation, type GraphDef, type Json, type PackBlueprintDescriptor, type WorkflowDocument } from '@dinkster/core'
import type { SchemaRegistry } from '@dinkster/client'
import type { PaletteEntry } from './NodePalette.js'
import type { SavedBlueprint } from './blueprints.js'

const originKey = 'dinkster.blueprintSource'

// A workflow graph id can be reused after undo or in a different tab.
const selectionIds = new WeakMap<GraphDef, number>()
let nextSelection = 0
export function placementKey(entry: PaletteEntry): string {
  const graph = entry.definition
  if (!graph) return entry.type
  if (!selectionIds.has(graph)) selectionIds.set(graph, ++nextSelection)
  return `${entry.type}:${selectionIds.get(graph)}`
}

export function workflowPlacement(doc: WorkflowDocument, entry: PaletteEntry) {
  const source = entry.definition
  if (!source) return { type: entry.type, imports: [] }
  if (doc.graphs[source.id] !== source) return undefined
  const copy = materializeBlueprint(doc, { ...doc, root: source.id })
  if (!copy.ok) return undefined
  const imports: CommandInvocation[] = [{ command: 'subgraph.import',
    params: { graphs: copy.graphs, view: copy.view } as unknown as Json }]
  return { type: `#${copy.rootId}`, imports }
}

export function packSource(packId: string, descriptor: PackBlueprintDescriptor): string {
  return JSON.stringify(['pack', packId, descriptor.id, descriptor.digest])
}

export function savedSource(project: string, recordId: string, digest: string): string {
  return JSON.stringify(['saved', project, recordId, digest])
}

export function placeBlueprint(target: WorkflowDocument, body: WorkflowDocument, source?: string) {
  const copy = materializeBlueprint(target, body)
  if (!copy.ok || !source) return copy
  const root = copy.graphs[copy.rootId]!
  return { ...copy, graphs: { ...copy.graphs, [copy.rootId]: {
    ...root, ext: { ...root.ext, [originKey]: source },
  } } }
}

// Compare the actual source body, never a fingerprint supplied by a workflow.
// Number references in node-id order so rekeying preserves aliases but splitting
// or merging two identical children changes the result.
const parts = new WeakMap<GraphDef, { hash: string; children: string[] }>()
function definitionPart(graph: GraphDef) {
  const cached = parts.get(graph)
  if (cached) return cached
  const children: string[] = []
  const nodes = Object.fromEntries(Object.keys(graph.nodes).sort().map(id => {
    const node = graph.nodes[id]!
    const child = subgraphDefIdOf(node.type)
    if (child === undefined) return [id, node]
    children.push(child)
    return [id, { ...node, type: '#' }]
  }))
  const ext = { ...graph.ext }
  delete ext[originKey]
  const hash = sha256Hex(canonicalJson({ ...graph, nodes, ext, id: undefined, nextOrdinal: undefined, actorCursors: undefined }))
  const part = { hash, children }
  parts.set(graph, part)
  return part
}

export function blueprintSignature(doc: WorkflowDocument, root: string): string {
  const ids = new Map([[root, 0]])
  const family = []
  for (const id of ids.keys()) {
    const graph = doc.graphs[id]
    if (!graph) return ''
    const { hash, children } = definitionPart(graph)
    family.push([hash, children.map(child => {
      if (!ids.has(child)) ids.set(child, ids.size)
      return ids.get(child)
    })])
  }
  return JSON.stringify(family)
}

export function workflowEntries(doc: WorkflowDocument, registry: SchemaRegistry | undefined,
  saved: readonly SavedBlueprint[], project: string, here: string, destination: string | undefined,
  packSignature: (packId: string, descriptor: PackBlueprintDescriptor) => string | undefined,
): PaletteEntry[] {
  const sources = new Map<string, () => string | undefined>()
  for (const [id, pack] of registry?.packs ?? []) {
    for (const bp of pack.blueprints ?? []) sources.set(packSource(id, bp), () => packSignature(id, bp))
  }
  for (const { record, document } of saved) {
    if (document && record.project === project) sources.set(savedSource(project, record.id, record.digest),
      () => blueprintSignature(document, document.root))
  }
  const parents = new Map<string, Set<string>>()
  for (const graph of Object.values(doc.graphs)) {
    for (const node of Object.values(graph.nodes)) {
      const child = subgraphDefIdOf(node.type)
      if (child === undefined) continue
      if (!parents.has(child)) parents.set(child, new Set())
      parents.get(child)!.add(graph.id)
    }
  }
  const ancestors = (ids: Iterable<string>) => {
    const all = new Set(ids)
    for (const id of all) for (const parent of parents.get(id) ?? []) all.add(parent)
    return all
  }
  const excluded = ancestors(destination === undefined ? [] : [destination])
  excluded.add(here)
  const overlays = ancestors([
    ...Object.values(doc.occurrenceTopologies ?? {}).map(item => item.bodyGraph),
    ...Object.values(doc.occurrenceListCounts ?? {}).map(item => item.graphId),
  ])
  const grouped = new Set<string>()
  const modified = new Set<string>()
  for (const graph of Object.values(doc.graphs)) {
    const source = graph.ext?.[originKey]
    if (typeof source !== 'string' || graph.id === doc.root) continue
    const baseline = sources.get(source)?.()
    if (!baseline) continue
    const current = blueprintSignature(doc, graph.id)
    if (!current) continue
    if (current !== baseline) modified.add(graph.id)
    else if (!overlays.has(graph.id)) grouped.add(graph.id)
  }
  // A private child is represented by its blueprint. A separate use outside
  // that family still needs its own workflow entry.
  for (const id of grouped) {
    for (const child of definitionPart(doc.graphs[id]!).children) {
      if (doc.graphs[child]?.ext?.[originKey] === undefined &&
        [...parents.get(child)!].every(parent => grouped.has(parent))) grouped.add(child)
    }
  }
  const resolve = registry && documentResolver(doc, registry.resolve)
  const entries: PaletteEntry[] = []
  for (const graph of Object.values(doc.graphs)) {
    if (!graph.boundary || excluded.has(graph.id) || grouped.has(graph.id)) continue
    const type = `#${graph.id}`
    const schema = resolve?.(type)
    entries.push({ type, name: graph.name, kind: 'subgraph', definition: graph,
      category: t(modified.has(graph.id) ? 'palette.category.modified' : 'palette.category.subgraph'),
      ...(overlays.has(graph.id) ? { placementLabel: t('palette.baseDefinition') } : {}),
      ...(schema ? { schema } : {}),
      fields: [{ text: graph.name, weight: 3 }, { text: type, weight: 2 }, { text: 'subgraph', weight: 1 }],
    })
  }
  return entries
}

// Number within the full source group, before filtering or recent ordering.
export function blueprintLabels(entries: readonly PaletteEntry[]): Map<string, string> {
  const groups = new Map<string, PaletteEntry[]>()
  for (const entry of entries) {
    if (entry.kind !== 'subgraph' && entry.kind !== 'blueprint') continue
    const key = JSON.stringify([entry.name, entry.pack ?? entry.category])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(entry)
  }
  const labels = new Map<string, string>()
  for (const group of groups.values()) {
    group.sort((a, b) => a.type.localeCompare(b.type)).forEach((entry, index) => {
      const label = entry.pack ?? entry.category
      labels.set(entry.type, group.length === 1 ? label : `${index + 1}. ${label}`)
    })
  }
  return labels
}
