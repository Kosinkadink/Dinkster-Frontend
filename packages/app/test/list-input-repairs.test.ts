import { afterEach, describe, expect, it, vi } from 'vitest'
import { asConnectionId, compile, documentNodeResolver, documentResolver, loadDocument, parseDinksterSchema, solveGraphTypes, type Diagnostic } from '@dinkster/core'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import { listInputActions, type ListInputRepair } from '../src/list-input-repairs.js'

const integer = { kind: 'concrete', types: ['INT'] }
const list = { kind: 'list', element: integer }
const schemas = [
  ['Source', [{ kind: 'output', id: 'out', type: list }]],
  ['Single', [{ kind: 'input', id: 'value', type: integer, required: true }, { kind: 'output', id: 'out', type: integer }]],
  ['List', [{ kind: 'input', id: 'value', type: list, required: true }]],
  ['dinkster.utilities.get_item_from_list', [
    { kind: 'input', id: 'list', type: list, required: true },
    { kind: 'input', id: 'index', type: integer, required: true, default: 0 },
    { kind: 'output', id: 'item', type: integer },
  ]],
  ['dinkster.utilities.create_list', [
    { kind: 'group', id: 'inputs', value: { kind: 'input', id: 'input', type: integer, required: true },
      keys: { numbered: { prefix: 'input', start: 0 } }, minMembers: 1 },
    { kind: 'output', id: 'list', type: list },
  ]],
].map(([type, body]) => {
  const parsed = parseDinksterSchema(type as string, { body } as never)
  if (parsed.schema === undefined) throw new Error(JSON.stringify(parsed.diagnostics))
  return parsed.schema
})

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('list input repair actions', () => {
  it.each(['repeat-items', 'use-one-item', 'put-in-list'] as const)('%s repairs only the refused delivery and undoes in one step', async (action: ListInputRepair) => {
    vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
    const scalar = action === 'put-in-list'
    const initial = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: `repair-${action}`, root: 'root',
      graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 9, reroutes: {}, nets: {},
        nodes: { source: { id: 'source', type: scalar ? 'Single' : 'Source', values: { value: 17 } },
          target: { id: 'target', type: scalar ? 'List' : 'Single', values: {} },
          other: { id: 'other', type: scalar ? 'Single' : 'List', values: {} } },
        links: {
          bad: { id: 'bad', from: { node: 'source', port: 'out' }, to: { node: 'target', port: 'value' } },
          good: { id: 'good', from: { node: 'source', port: 'out' }, to: { node: 'other', port: 'value' } },
        } } },
      view: { graphs: { root: { nodes: { source: { position: { x: 0, y: 0 } },
        target: { position: { x: 500, y: 80 } }, other: { position: { x: 500, y: 500 } } } } } },
    }).document!
    const app = createWorkflowApp(schemas)
    await app.openDocument(initial, 'Repair list input')
    const tab = app.activeTab()!
    const resolve = app.registryForTab(tab)!.resolve
    const refusal = (): Diagnostic | undefined => solveGraphTypes(tab.store.doc.graphs.root!, documentResolver(tab.store.doc, resolve), {
      resolveNode: (node) => documentNodeResolver(tab.store.doc, resolve)('root', node),
    })
      .diagnostics.find((diagnostic) => diagnostic.code === (scalar ? 'solve.scalarIntoList' : 'solve.listIntoScalar'))
    const diagnostic = refusal()!
    expect(diagnostic).toBeDefined()
    expect(listInputActions(tab.store.doc, () => undefined, diagnostic)).toEqual(scalar ? [] : ['repeat-items'])
    const before = tab.store.doc
    app.repairListInput(tab, diagnostic, action)
    expect(refusal()).toBeUndefined()
    const compiled = compile({ document: tab.store.doc, revision: 1, resolve: documentResolver(tab.store.doc, resolve), scope: { kind: 'full' },
      connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
    expect(tab.store.doc.graphs.root!.links.good).toEqual(before.graphs.root!.links.good)
    if (action === 'use-one-item') expect(Object.values(tab.store.doc.graphs.root!.nodes).find((node) =>
      node.type === 'dinkster.utilities.get_item_from_list')?.values.index).toBe(0)
    if (action === 'repeat-items') expect(Object.values(tab.store.doc.graphs.root!.nodes).find((node) => node.region)?.region)
      .toMatchObject({ kind: 'repeat', elementPorts: ['value'] })
    tab.store.undo()
    expect(tab.store.doc.graphs).toEqual({ ...before.graphs,
      root: { ...before.graphs.root!, nextOrdinal: tab.store.doc.graphs.root!.nextOrdinal },
    })
    expect(tab.store.doc.view).toEqual(before.view)
    expect(refusal()).toBeDefined()
  })
})
