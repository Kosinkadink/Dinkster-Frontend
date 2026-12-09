import { describe, expect, it } from 'vitest'
import { compile, documentNodeResolver, documentResolver } from '../src/compile/compile.js'
import { occurrenceDynamicView } from '../src/compile/occurrence-view.js'
import { occurrenceTypeSolver } from '../src/compile/occurrence-solve.js'
import type { WorkflowDocument } from '../src/format/document.js'
import { asConnectionId, asLineageId, asNodeId, asPortId } from '../src/ids.js'
import type { InputSpec, NodeSchema } from '../src/schema/model.js'
import { elaborateInterface, elabInputsOf } from '../src/schema/elaborate.js'
import { blueprintFromSubgraph } from '../src/blueprint.js'
import { lifecycleSelectionFingerprint, planFlattenBoundaryRoutes } from '../src/lifecycle/planner.js'
import { createLocalSession } from '../src/commands/session.js'
import { coreCommandRegistry } from '../src/commands/core-commands.js'

const countOutputSchema: NodeSchema = {
  type: 'CountOutput', displayName: 'CountOutput', category: 'test', source: 'v3', isOutputNode: false,
  body: [
    {
      kind: 'input', id: 'count', type: { kind: 'concrete', name: 'INT' }, optional: true,
      widget: { widgetType: 'INT', options: {}, default: 0 },
    },
    {
      kind: 'group', id: 'items',
      value: { kind: 'output', id: 'item', type: { kind: 'concrete', name: 'STRING' } },
      keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
      grows: { count: 'count' },
      minMembers: 0,
      maxMembers: 8,
    },
  ],
}
const resolve = (type: string) => type === 'CountOutput' ? countOutputSchema : undefined
const graph = (id: string, nodes: Record<string, unknown>, boundary?: unknown) => ({
  id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 10, ...(boundary ? { boundary } : {}),
})
const docOf = (graphs: Record<string, unknown>): WorkflowDocument => ({
  format: 'dinkster-workflow', formatVersion: 1, lineage: 'test', root: 'g0', graphs, view: { graphs: {} },
} as unknown as WorkflowDocument)

describe('occurrenceDynamicView', () => {
  it.each(['input-first', 'output-first'])('keeps exposed kinds and matching outputs independent through nested uses (%s)', (order) => {
    const crop: NodeSchema = { type: 'Crop', displayName: 'Crop', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'typeChoice', id: 'input', typeVariable: 'T', required: false, default: 'image', rows: [], variants: [
          { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] },
          { key: 'mask', type: { kind: 'concrete', name: 'MASK' }, rows: [
            { kind: 'input', id: 'gain', type: { kind: 'concrete', name: 'FLOAT' }, optional: true },
          ] },
          { key: 'images', type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } }, rows: [] },
        ] },
        { kind: 'output', id: 'input', type: { kind: 'variable', templateId: 'T' } },
      ] }
    const schema = order === 'input-first' ? crop : { ...crop, body: [...crop.body].reverse() }
    const resolver = (type: string): NodeSchema | undefined => type === 'Crop' ? schema : type === 'Images' ? {
      type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'out', type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } }],
    } :
      type === 'IMAGE' || type === 'MASK' || type === 'FLOAT' ? { type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: type } }] } : undefined
    const doc = docOf({
      g0: graph('g0', {
        image: { id: 'image', type: 'IMAGE', values: {} },
        mask: { id: 'mask', type: 'MASK', values: {} },
        gain: { id: 'gain', type: 'FLOAT', values: {} },
        a: { id: 'a', type: '#outer', values: {}, dynamic: { feed: { selected: 'image' } } },
        b: { id: 'b', type: '#outer', values: {}, dynamic: { feed: { selected: 'mask' } } },
      }),
      outer: graph('outer', { i: { id: 'i', type: '#inner', values: {} } }, { body: [
        { kind: 'input', id: 'feed', binds: { kind: 'port', node: 'i', port: 'feed' } },
        { kind: 'input', id: 'gain', binds: { kind: 'port', node: 'i', port: 'gain' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'i', port: 'result' } },
      ] }),
      inner: graph('inner', { crop: { id: 'crop', type: 'Crop', values: {}, dynamic: { input: { selected: 'image' } } } }, { body: [
        { kind: 'input', id: 'feed', binds: { kind: 'port', node: 'crop', port: 'input' } },
        { kind: 'input', id: 'gain', binds: { kind: 'port', node: 'crop', port: 'input.gain' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'crop', port: 'input' } },
      ] }),
    })
    Object.assign(doc.graphs.g0!.links, {
      imageLink: { id: 'imageLink', from: { node: 'image', port: 'out' }, to: { node: 'a', port: 'feed' } },
      maskLink: { id: 'maskLink', from: { node: 'mask', port: 'out' }, to: { node: 'b', port: 'feed' } },
      gainA: { id: 'gainA', from: { node: 'gain', port: 'out' }, to: { node: 'a', port: 'gain' } },
      gainB: { id: 'gainB', from: { node: 'gain', port: 'out' }, to: { node: 'b', port: 'gain' } },
    })
    for (const [use, kind] of [['a', 'image'], ['b', 'mask']] as const) {
      const view = occurrenceDynamicView(doc, resolver, [use, 'i'])
      expect(view.dynamic.get('crop')?.input?.selected).toBe(kind)
      expect(view.valueOwners.get('crop')?.get('input')).toEqual({ graphId: 'g0', nodeId: use, valueKey: 'feed' })
      const solved = occurrenceTypeSolver(doc, resolver).solve('g0', [])!
      expect(solved.result.portTypeOf(asNodeId(use), 'output', asPortId('result'))).toEqual({ kind: 'concrete', name: kind.toUpperCase() })
      const node = doc.graphs.g0!.nodes[use]!
      const schema = documentNodeResolver(doc, resolver)('g0', node)!
      const gain = elabInputsOf(elaborateInterface(schema, node)).find((input) => input.address.port === 'gain')
      expect(gain !== undefined && gain.spec.unavailable?.inactive !== true).toBe(kind === 'mask')
    }
    const result = compile({ document: doc, revision: 0, resolve: resolver, scope: { kind: 'full' }, connection: asConnectionId('kinds'), schemaHash: 'kinds' })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) throw new Error('kind compilation failed')
    expect(result.artifact.prompt['a.i.crop']?.slotVariants, JSON.stringify(result.artifact.prompt)).toEqual({ input: 'image' })
    expect(result.artifact.prompt['b.i.crop']?.slotVariants).toEqual({ input: 'mask' })
    expect(result.artifact.prompt['a.i.crop']?.inputs['input.gain']).toBeUndefined()
    expect(result.artifact.prompt['b.i.crop']?.inputs['input.gain']).toEqual(['gain', 0])
    expect(doc.graphs.inner!.nodes.crop!.dynamic!.input!.selected).toBe('image')
    const unplugged = { ...doc, graphs: { ...doc.graphs, g0: { ...doc.graphs.g0!, links: {} } } }
    const unpluggedTypes = occurrenceTypeSolver(unplugged, resolver).solve('g0', [])!.result
    expect(unpluggedTypes.portTypeOf(asNodeId('a'), 'output', asPortId('result'))).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(unpluggedTypes.portTypeOf(asNodeId('b'), 'output', asPortId('result'))).toEqual({ kind: 'concrete', name: 'MASK' })
    const blueprint = blueprintFromSubgraph(doc, 'g0', 'b', asLineageId('mask-blueprint'))
    expect(blueprint.ok).toBe(true)
    if (!blueprint.ok) throw new Error('blueprint failed')
    const blueprintView = occurrenceDynamicView(blueprint.document, resolver, ['i'])
    expect(blueprintView.dynamic.get('crop')?.input?.selected).toBe('mask')
    expect(doc.graphs.outer!.nodes.i!.dynamic).toBeUndefined()
    const flattened = planFlattenBoundaryRoutes(doc.graphs.outer!, documentResolver(doc, resolver), doc.graphs.g0!.nodes.b!, doc.graphs.g0!)
    expect(flattened.statePlan.status, JSON.stringify(flattened.statePlan)).toBe('ready')
    if (flattened.statePlan.status !== 'ready') throw new Error('flatten failed')
    expect(flattened.statePlan.nodes.find((node) => node.node === 'i')?.dynamic?.feed?.selected).toBe('mask')
    const extracted = createLocalSession(doc, coreCommandRegistry(), { schemaResolverFor: () => resolver })
    const selection = { nodeIds: ['crop'] }
    const extract = extracted.dispatch({ command: 'subgraph.extract', params: {
      graphId: 'inner', instancePath: ['b', 'i'], selection,
      selectionFingerprint: lifecycleSelectionFingerprint(doc, 'inner', selection)!,
      widgetTapSources: [], placementCenter: { x: 0, y: 0 },
      resolvedGeometry: [{ id: 'crop', kind: 'node', x: 0, y: 0, width: 200, height: 100 }],
    } })
    expect(extract.ok, JSON.stringify(extract)).toBe(true)
    const afterExtraction = compile({ document: extracted.doc, revision: 1, resolve: resolver, scope: { kind: 'full' }, connection: asConnectionId('extracted'), schemaHash: 'kinds' })
    expect(afterExtraction.ok, JSON.stringify(afterExtraction)).toBe(true)
    if (!afterExtraction.ok) throw new Error('extracted kind compilation failed')
    const extractedCrops = Object.entries(afterExtraction.artifact.prompt).filter(([, node]) => node.class_type === 'Crop')
    expect(extractedCrops.map(([id, node]) => [id.split('.')[0], node.slotVariants])).toEqual([
      ['a', { input: 'image' }], ['b', { input: 'mask' }],
    ])
    const repeated = docOf({
      g0: graph('g0', {
        source: { id: 'source', type: 'Images', values: {} },
        a: { id: 'a', type: '#inner', values: {}, dynamic: { feed: { selected: 'image' } }, region: { kind: 'repeat', elementPorts: ['feed'] } },
        b: { id: 'b', type: '#inner', values: { $times: 2 }, dynamic: { feed: { selected: 'images' } }, region: { kind: 'repeat', countPort: '$times' } },
      }), inner: doc.graphs.inner!,
    })
    Object.assign(repeated.graphs.g0!.links, {
      each: { id: 'each', from: { node: 'source', port: 'out' }, to: { node: 'a', port: 'feed' } },
      same: { id: 'same', from: { node: 'source', port: 'out' }, to: { node: 'b', port: 'feed' } },
    })
    const repeatedTypes = occurrenceTypeSolver(repeated, resolver).solve('g0', [])!.result
    const imageList = { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } }
    expect(repeatedTypes.portTypeOf(asNodeId('a'), 'input', asPortId('feed'))).toEqual(imageList)
    expect(repeatedTypes.portTypeOf(asNodeId('a'), 'output', asPortId('result'))).toEqual(imageList)
    expect(repeatedTypes.portTypeOf(asNodeId('b'), 'input', asPortId('feed'))).toEqual(imageList)
    expect(repeatedTypes.portTypeOf(asNodeId('b'), 'output', asPortId('result'))).toEqual({ kind: 'list', element: imageList })
    expect(occurrenceDynamicView(repeated, resolver, ['a']).dynamic.get('crop')?.input?.selected).toBe('image')
    expect(occurrenceDynamicView(repeated, resolver, ['b']).dynamic.get('crop')?.input?.selected).toBe('images')
    const repeatedRun = compile({ document: repeated, revision: 1, resolve: resolver, scope: { kind: 'full' }, connection: asConnectionId('repeat'), schemaHash: 'kinds', graphFeatures: ['regions'] })
    expect(repeatedRun.ok, JSON.stringify(repeatedRun)).toBe(true)
    if (!repeatedRun.ok) throw new Error('repeat kind compilation failed')
    for (const [id, kind] of [['a', 'image'], ['b', 'images']]) {
      const entry = repeatedRun.artifact.dinksterGraph!.nodes[id!]!
      expect(entry).toMatchObject({ region: { body: { nodes: { crop: { slotVariants: { input: kind } } } } } })
    }
    const roles = createLocalSession(repeated, coreCommandRegistry(), { schemaResolverFor: () => resolver })
    const broadcast = roles.dispatch({ command: 'region.setPortRole', params: {
      graphId: 'g0', nodeId: 'a', side: 'input', portId: 'feed', role: 'broadcast',
    } })
    expect(broadcast.ok, JSON.stringify(broadcast)).toBe(true)
    expect(roles.doc.graphs.g0!.nodes.a!.dynamic?.feed?.selected).toBe('images')
    const element = roles.dispatch({ command: 'region.setPortRole', params: {
      graphId: 'g0', nodeId: 'a', side: 'input', portId: 'feed', role: 'element',
    } })
    expect(element.ok, JSON.stringify(element)).toBe(true)
    expect(roles.doc.graphs.g0!.nodes.a!.dynamic?.feed?.selected).toBe('image')
    const session = createLocalSession(doc, coreCommandRegistry(), { schemaResolverFor: () => resolver })
    const removed = session.dispatch({ command: 'boundary.unbind', params: { graphId: 'outer', side: 'inputs', itemId: 'feed', removeItem: true } })
    expect(removed.ok, JSON.stringify(removed)).toBe(true)
    expect(session.doc.graphs.g0!.nodes.a!.dynamic?.feed).toBeUndefined()
    expect(session.doc.graphs.g0!.nodes.b!.dynamic?.feed).toBeUndefined()
  })

  it('preserves socket-only stored values beside promoted fields through nested instances', () => {
    const sink: NodeSchema = { type: 'Sink', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'count', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 0 } },
      { kind: 'input', id: 'strength', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
        widget: { widgetType: 'FLOAT', options: {}, default: 1 } }] }
    const resolver = (type: string) => type === 'Sink' ? sink : undefined
    const doc = docOf({
      g0: graph('g0', { s: { id: 's', type: '#outer', values: { count: 7 } } }),
      outer: graph('outer', { i: { id: 'i', type: '#inner', values: { count: 3, strength: 0.5 } } }, {
        body: [{ kind: 'input', id: 'count', binds: { kind: 'port', node: 'i', port: 'count' } }],
      }),
      inner: graph('inner', { n: { id: 'n', type: 'Sink', values: { count: 1, strength: 1 } } }, {
        body: [{ kind: 'input', id: 'count', binds: { kind: 'port', node: 'n', port: 'count' } },
          { kind: 'input', id: 'strength', binds: { kind: 'port', node: 'n', port: 'strength' }, promoted: true }],
      }),
    })
    const view = occurrenceDynamicView(doc, resolver, ['s', 'i'])
    expect(view.values.get('n')).toEqual({ count: 7, strength: 0.5 })
    expect([...view.valueOwners.get('n')!]).toEqual([['strength', { graphId: 'outer', nodeId: 'i', valueKey: 'strength' }]])
    expect(view.controllers.size).toBe(0)
    const result = compile({ document: doc, revision: 0, resolve: resolver, scope: { kind: 'full' }, connection: asConnectionId('nested'), schemaHash: 'nested' })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('nested compilation failed')
    expect(result.artifact.prompt['s.i.n']!.inputs).toEqual({ count: 7, strength: 0.5 })
  })

  it.each([{ options: [] }, { options: [false, 0, 'same', 'same'] }])('projects promoted editable menus through chained instances and fan-out: %j', ({ options }) => {
    const menuSchema: NodeSchema = {
      type: 'Menu', displayName: 'Menu', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'choice', type: { kind: 'concrete', name: 'COMBO' }, optional: false,
        widget: { widgetType: 'COMBO', editableOptions: true, options: { options: ['schema'] } } }],
    }
    const bodyNode = (id: string) => ({ id, type: 'Menu', values: {}, dynamic: {
      choice: { options: ['definition'] }, untouched: { selected: 'keep' },
    } })
    const doc: WorkflowDocument = {
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'menus', root: 'g0',
      graphs: {
        g0: graph('g0', { s: { id: 's', type: '#outer', values: {}, dynamic: { outerMenu: { options } } } }),
        outer: graph('outer', { i: { id: 'i', type: '#inner', values: {}, dynamic: { innerMenu: { options: ['middle'] } } } }, {
          body: [{ kind: 'input', id: 'outerMenu', binds: { kind: 'port', node: 'i', port: 'innerMenu' }, promoted: true }],
        }),
        inner: graph('inner', { a: bodyNode('a'), b: bodyNode('b') }, {
          body: [
            { kind: 'input', id: 'innerMenu', binds: { kind: 'port', node: 'a', port: 'choice' },
              alsoBinds: [{ kind: 'port', node: 'b', port: 'choice' }], promoted: true },
          ],
        }),
      }, view: { graphs: {} },
    } as unknown as WorkflowDocument
    const before = JSON.stringify(doc)
    const resolveMenu = (type: string) => type === 'Menu' ? menuSchema : undefined
    const view = occurrenceDynamicView(doc, documentResolver(doc, resolveMenu), ['s', 'i'])
    for (const id of ['a', 'b']) {
      const node = doc.graphs.inner!.nodes[id]!
      const dynamic = view.dynamic.get(id) ?? node.dynamic
      expect(dynamic).toEqual({ choice: { options }, untouched: { selected: 'keep' } })
      const input = elaborateInterface(menuSchema, { ...node, dynamic: dynamic ?? {} }).items.find((item) => item.kind === 'input')!
      expect(input.spec.widget!.options.options).toEqual(options)
      expect(view.valueOwners.get(id)?.get('choice')).toEqual({ graphId: 'g0', nodeId: 's', valueKey: 'outerMenu' })
    }
    const result = compile({ document: doc, revision: 0, resolve: resolveMenu, scope: { kind: 'full' }, connection: asConnectionId('menus'), schemaHash: 'menus' })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) throw new Error('menu compilation failed')
    for (const id of ['s.i.a', 's.i.b']) expect(result.artifact.prompt[id]!.inputs).toEqual(options.length === 0 ? {} : { choice: false })
    expect(JSON.stringify(doc)).toBe(before)
  })

  it.each([false, true])('keeps promoted nested menus at their member scope and respects schema authority: %s', (editableOptions) => {
    const menu: InputSpec = { kind: 'input', id: 'choice', type: { kind: 'concrete', name: 'COMBO' }, optional: false,
      widget: { widgetType: 'COMBO', ...(editableOptions ? { editableOptions: true } : {}), options: { options: ['schema'] } } }
    const nested: NodeSchema = { type: 'NestedMenu', displayName: 'NestedMenu', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'group', id: 'items', value: menu, keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
        grows: 'filled', minMembers: 0, maxMembers: 4 }] }
    const doc = docOf({
      g0: graph('g0', { s: { id: 's', type: '#sub', values: { menu: 'outside' }, dynamic: { menu: { options: [] } } } }),
      sub: graph('sub', { n: { id: 'n', type: 'NestedMenu', values: {}, dynamic: {
        items: { members: ['item0', 'item1'] },
        'items.item0': { options: ['first'] },
        'items.item1': { options: ['second'] },
      } } }, { body: [{ kind: 'input', id: 'menu', binds: { kind: 'port', node: 'n', port: 'items.item1' }, promoted: true }] }),
    })
    const view = occurrenceDynamicView(doc, documentResolver(doc, (type) => type === nested.type ? nested : undefined), ['s'])
    const node = doc.graphs.sub!.nodes.n!
    const dynamic = view.dynamic.get('n') ?? node.dynamic ?? {}
    expect(dynamic['items.item0']!.options).toEqual(['first'])
    expect(dynamic['items.item1']!.options).toEqual(editableOptions ? [] : ['second'])
    const inputs = elabInputsOf(elaborateInterface(nested, { ...node, dynamic })).filter((item) => item.spec.widget !== undefined)
    expect(inputs.filter((item) => item.address.port === 'items.item1').map((item) => item.spec.widget!.options.options)).toEqual([editableOptions ? [] : ['schema']])
    expect(node.dynamic!['items.item1']!.options).toEqual(['second'])
  })

  it('projects a promoted group count and keeps inherited edits occurrence-local', () => {
    const doc = docOf({
      g0: graph('g0', {
        explicit: { id: 'explicit', type: '#sub', values: { amount: 3 } },
        inherited: { id: 'inherited', type: '#sub', values: {} },
      }),
      sub: graph('sub', {
        n: { id: 'n', type: 'CountOutput', values: { count: 2 } },
      }, {
        body: [
          { kind: 'input', id: 'amount', binds: { kind: 'port', node: 'n', port: 'count' }, promoted: true },
          { kind: 'output', id: 'forwarded', binds: { kind: 'port', node: 'n', port: 'items.item0' } },
        ],
      }),
    })

    const explicit = occurrenceDynamicView(doc, documentResolver(doc, resolve), ['explicit'])
    expect(explicit.values.get('n')).toEqual({ count: 3 })
    expect(explicit.valueOwners.get('n')?.get('count')).toEqual({ graphId: 'g0', nodeId: 'explicit', valueKey: 'amount' })

    const inherited = occurrenceDynamicView(doc, documentResolver(doc, resolve), ['inherited'])
    expect(inherited.values.get('n')).toBeUndefined()
    expect(inherited.valueOwners.get('n')?.get('count')).toEqual({ graphId: 'g0', nodeId: 'inherited', valueKey: 'amount' })
    expect(inherited.dynamic.size).toBe(0)
  })

  it('assigns counted member edits after every boundary value is projected', () => {
    const schema: NodeSchema = { ...countOutputSchema, type: 'CountInput', isOutputNode: true,
      body: [countOutputSchema.body[0]!, {
        kind: 'group', id: 'items',
        value: { kind: 'input', id: 'item', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
          widget: { widgetType: 'FLOAT', options: {}, default: 0.25 } },
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
        grows: { count: 'count' }, minMembers: 0, maxMembers: 8,
      }] }
    const resolver = (type: string) => type === schema.type ? schema : undefined
    const doc = docOf({
      g0: graph('g0', {
        first: { id: 'first', type: '#sub', values: { amount: 3, 'rows.item2': 0.75 } },
        second: { id: 'second', type: '#sub', values: { amount: 1 } },
      }),
      sub: graph('sub', { n: { id: 'n', type: schema.type, values: { count: 0 } } }, {
        body: [
          { kind: 'input', id: 'rows', binds: { kind: 'construct', node: 'n', port: 'items' } },
          { kind: 'input', id: 'amount', binds: { kind: 'port', node: 'n', port: 'count' }, promoted: true },
        ],
      }),
    })
    const before = structuredClone(doc)
    const first = occurrenceDynamicView(doc, resolver, ['first'])
    expect(first.valueOwners.get('n')?.get('items.item1')).toEqual({ graphId: 'g0', nodeId: 'first', valueKey: 'rows.item1' })
    expect(first.valueOwners.get('n')?.get('items.item2')).toEqual({ graphId: 'g0', nodeId: 'first', valueKey: 'rows.item2' })
    const second = occurrenceDynamicView(doc, resolver, ['second'])
    expect(second.valueOwners.get('n')?.get('items.item0')).toEqual({ graphId: 'g0', nodeId: 'second', valueKey: 'rows.item0' })
    expect(second.valueOwners.get('n')?.has('items.item1')).toBe(false)
    const result = compile({ document: doc, revision: 0, resolve: resolver, scope: { kind: 'full' }, connection: asConnectionId('counts'), schemaHash: 'counts' })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) throw new Error('counted member compilation failed')
    expect(result.artifact.prompt['first.n']!.inputs).toEqual({ count: 3, 'items.item0': 0.25, 'items.item1': 0.25, 'items.item2': 0.75 })
    expect(result.artifact.prompt['second.n']!.inputs).toEqual({ count: 1, 'items.item0': 0.25 })
    expect(doc).toEqual(before)
  })

})
