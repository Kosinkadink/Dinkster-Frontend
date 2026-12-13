import { readFileSync } from 'node:fs'
import { it } from 'vitest'
import { asConnectionId, coreCommandRegistry, countWork, DocumentStore, importLitegraph, parseDinksterNodes, type DinksterNodesPayload, type JsonObject, type NodeSchema } from '@dinkster/core'
import { availabilityStands, comparisonCompile } from '../src/selection-execution-scopes.js'
const fixture = (path: string): unknown => JSON.parse(readFileSync(new URL(`../../core/${path}`, import.meta.url), 'utf8'))
it('stands', { timeout: 900_000 }, () => {
  const catalog = fixture('fixtures/recorded-edits-catalog.json') as DinksterNodesPayload
  const bad = process.env.F_BAD
  const schemas = new Map<string, NodeSchema>([...Object.entries(fixture('test/fixtures/synthetic-schemas.json') as Record<string, NodeSchema>), ...parseDinksterNodes(catalog).schemas]
    .map(([type, schema]) => [type, type === bad ? { ...schema, unavailableReason: 'not here' } : schema]))
  const translations = [...schemas.values()].flatMap((schema) => (schema.replacements ?? []).map((rule) => ({ schema, rule })))
  const document = importLitegraph(JSON.parse(readFileSync(process.env.F_FILE!, 'utf8')) as JsonObject, (type) => schemas.get(type), undefined, translations, schemas.values()).document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const input = (doc: typeof document) => ({ document: doc, schemas, virtualSchemas: new Map(), typeDisplayNames: undefined, typeAcceptance: undefined, revision: 1,
    connection: asConnectionId('t'), schemaHash: 't', locale: 'en-US', graphFeatures: ['typedLiteral', 'decimalInt', 'absentInput', 'regions', 'placement'], heldFacts: false, graphStack: [doc.root] }) as never
  const root = store.doc.graphs[store.doc.root]!
  const nodes = Object.values(root.nodes)
  const tried: Record<string, number> = {}
  let done = 0
  for (let i = 0; i < nodes.length && done < Number(process.env.F_N ?? 12); i += Math.max(1, Math.floor(nodes.length / 40))) {
    const node = nodes[i]!
    const entry = Object.entries(node.values ?? {}).find(([, value]) => typeof value === 'number')
    const edits: [string, any][] = [['mute', { command: 'node.setMode', params: { graphId: root.id, nodeIds: [node.id], mode: 'muted' } }]]
    if (entry) edits.unshift(['number', { command: 'node.setValue', params: { graphId: root.id, nodeId: node.id, inputId: entry[0], value: (entry[1] as number) + 1 } }])
    for (const [name, invocation] of edits) {
      const before = store.doc
      const r = store.dispatch(invocation)
      if (!r.ok) { tried[`${name} refused`] = (tried[`${name} refused`] ?? 0) + 1; continue }
      const t = performance.now()
      const { result, counts } = countWork(() => availabilityStands(input(store.doc), before))
      const ms = Math.round(performance.now() - t)
      console.log('STANDS', name, node.type.split('.').pop(), result, ms, 'ms', JSON.stringify(counts))
      done++
      store.undo()
    }
  }
  const t = performance.now(); comparisonCompile(input(store.doc)); console.log('STANDS whole', Math.round(performance.now() - t), 'ms', JSON.stringify(tried))
})
