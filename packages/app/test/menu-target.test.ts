import { describe, expect, it } from 'vitest'
import { buildScene, defaultTokens, type Hit } from '@dinkster/canvas'
import { asNodeId, boundaryItems, coreCommandRegistry, coreMenuContributions, createLocalSession, createMenuRegistry, DocumentStore, effectiveOccurrenceTopology, isPortEndpoint, loadDocument, planOccurrenceLinkMutation, resolveWidgetRepresentation, widgetLooksOf, type MenuContext, type MenuItem, type NodeSchema, type ResolvedMenuGroup, type WidgetSpec, type WorkflowDocument, builtInWidgetLooks } from '@dinkster/core'
import { createWidgetRegistry, registerCoreWidgets, widgetRegistrationDoors } from '@dinkster/widgets'
import { toolboxMenuRequest } from '../src/CanvasHost.js'
import { ancestorPromotionMenuGroup, canvasMenuContext, carriedPairMenuGroup, curveHistogramMenuGroup, memberRemovalInvocation, menuFlat, menuTargetOf, regionControlMenuGroup, resolveNodeMenuGroups, selectionLifecycleMenuGroups, widgetRepresentationAddress, widgetRepresentationMenuGroup } from '../src/menu-target.js'
import { measureNumbers } from '../../canvas/test/number-row.js'

const coreWidgets = createWidgetRegistry()
registerCoreWidgets(widgetRegistrationDoors(coreWidgets))
const looks = widgetLooksOf(coreWidgets)

const item = (id: string): MenuItem => ({
  id,
  label: id,
  action: { kind: 'host', action: 'noop' },
})

const group = (name: string, ...ids: string[]): ResolvedMenuGroup => ({
  group: name,
  items: ids.map(item),
})

it('offers each enclosing definition with the selected occurrence path, not its sibling', () => {
  const groups: ResolvedMenuGroup[] = [{ group: 'expose', items: [{ id: 'core.widget.subgraphNode.remove',
    label: 'Remove from subgraph node', action: { kind: 'command', invocation: {
      command: 'boundary.unbind', params: { graphId: 'inner', node: 'blend', port: 'mix' },
    } },
  }] }]
  const document = { graphs: { outer: { name: 'Portrait fix' }, middle: { name: 'Detail pass' },
    inner: { boundary: { body: [{ kind: 'input', id: 'amount', promoted: true, binds: { kind: 'port', node: 'blend', port: 'mix' } }] } },
  } } as unknown as WorkflowDocument
  const result = ancestorPromotionMenuGroup(groups, document, ['root', 'outer', 'middle', 'inner'], ['portrait', 'right', 'second'], false)!
  expect(result.items[0]!.label).toBe('Show on enclosing subgraph')
  expect(result.items[0]!.children!.map((item) => item.label)).toEqual(['Show on Detail pass', 'Show on Portrait fix'])
  expect(result.items[0]!.children![1]!.action).toEqual({ kind: 'host', action: 'showOnAncestor', params: {
    graphId: 'inner', node: 'blend', port: 'mix', ancestors: [{ graphId: 'middle', node: 'second' }, { graphId: 'outer', node: 'right' }],
  } })
  expect(ancestorPromotionMenuGroup(groups, document, ['root', 'outer', 'inner'], undefined, false)).toBeUndefined()
  expect(ancestorPromotionMenuGroup(groups, document, ['root', 'inner'], ['portrait'], false)).toBeUndefined()
  expect(ancestorPromotionMenuGroup(groups, document, ['root', 'outer', 'inner'], ['portrait', 'right'], true)!.items[0]!.disabled).toBe(true)
  expect(ancestorPromotionMenuGroup([], document, ['root', 'outer', 'middle', 'inner'], ['portrait', 'right', 'second'], false, {
    kind: 'widget', nodeId: 'blend', inputId: 'mix', address: { port: 'mix' }, owner: { graphId: 'middle', nodeId: 'second', inputId: 'amount' },
  })!.items[0]!.label).toBe('Show on enclosing subgraph')
})
describe('field-line menus', () => {
  it('saves independent member folds through row menus without changing wires or values', () => {
    const field = (id: string): Extract<NodeSchema['body'][number], { kind: 'input' }> => ({ kind: 'input', id,
      type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } })
    const schema: NodeSchema = {
      type: 'Stack', displayName: 'Stack', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'group', id: 'items', keys: { kind: 'numbered', prefix: 'm', start: 0, pad: 0 },
        grows: 'button', minMembers: 1, member: [{ kind: 'row', rows: [field('first'), field('last')] }] }],
    }
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'lines', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Lines', nextOrdinal: 2, nodes: {
        n1: { id: 'n1', type: 'Stack', values: { 'items.m1.first': 7, 'items.m10.last': 19 },
          dynamic: { items: { members: ['m1', 'm10'], seq: 11 } } },
      }, links: { same: { id: 'same', from: { node: 'n1', tap: 'items.m1.first' }, to: { node: 'n1', port: 'items.m1.last' } } }, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 20, y: 30 } } } } } },
    })
    expect(loaded.diagnostics).toEqual([])
    let store = new DocumentStore(loaded.document!, coreCommandRegistry())
    const scene = () => buildScene({ document: store.doc, graphId: 'g0', resolve: () => schema,
      tokens: defaultTokens, measure: (s) => s.length * 6, widgetMeasure: measureNumbers() })
    const menu = createMenuRegistry()
    for (const contribution of coreMenuContributions()) menu.register(contribution)
    const toggle = (inputId: string, label: string) => {
      const node = scene().nodes[0]!
      const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === inputId)!
      if (row.kind !== 'widget') throw new Error('No field row')
      const target = menuTargetOf({ kind: 'widget', node, row, x: 0, y: 0, width: 1, height: 1, localX: 0, localY: 0 })
      const item = menu.resolve({ doc: store.doc, graphId: 'g0', target, selection: { nodes: [], links: [], reroutes: [] }, worldX: 0, worldY: 0 })
        .flatMap((group) => group.items).find((item) => item.id === 'core.line.toggle')!
      expect(item.label).toBe(label)
      if (item.action?.kind !== 'command') throw new Error('No fold command')
      expect(store.dispatch(item.action.invocation).ok).toBe(true)
    }
    const graph = store.doc.graphs.g0
    toggle('items.m1.last', 'Unfold line')
    expect(scene().nodes[0]!.layout.lines!.map((line) => line.folded)).toEqual([false, true])
    const unfolded = store.doc
    expect(store.undo()).toBe(true)
    expect(scene().nodes[0]!.layout.lines!.map((line) => line.folded)).toEqual([true, true])
    expect(store.redo()).toBe(true)
    expect(store.doc).toEqual(unfolded)
    store = new DocumentStore(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!, coreCommandRegistry())
    expect(scene().nodes[0]!.layout.lines!.map((line) => line.folded)).toEqual([false, true])
    toggle('items.m10.first', 'Unfold line')
    toggle('items.m1.first', 'Fold line')
    expect(scene().nodes[0]!.layout.lines!.map((line) => line.folded)).toEqual([true, false])
    expect(store.doc.graphs.g0).toEqual(graph)
    expect(store.dispatch({ command: 'link.disconnect', params: { graphId: 'g0', linkId: 'same' } }).ok).toBe(true)
    expect(scene().nodes[0]!.layout.lines!.map((line) => line.folded)).toEqual([true, false])
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0).toEqual(graph)
    expect(scene().nodes[0]!.layout.lines!.map((line) => line.folded)).toEqual([true, false])
  })
})

describe('direct member removal', () => {
  const schema: NodeSchema = {
    type: 'Stack', displayName: 'Stack', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'group', id: 'items', keys: { kind: 'numbered', prefix: 'm', start: 0, pad: 0 },
      grows: 'button', minMembers: 1, member: [
        { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } },
      ] }],
  }
  const document = (): WorkflowDocument => ({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'lin1', root: 'g0', view: { graphs: {} },
    graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 }, sub: {
      id: 'sub', name: 'sub', nextOrdinal: 100, reroutes: {},
      nodes: {
        n1: { id: 'n1', type: 'Stack', values: { 'items.m0.value': 7, 'items.m1.value': 19, 'items.m10.value': 31 },
          dynamic: { items: { members: ['m0', 'm1', 'm10'], seq: 11 } } },
        n2: { id: 'n2', type: 'Stack', values: {}, dynamic: { items: { members: ['m0', 'm1', 'm10'], seq: 11 } } },
      },
      links: {
        incoming: { id: 'incoming', from: { node: 'n2', tap: 'items.m0.value' }, to: { node: 'n1', port: 'items.m1.value' } },
        outgoing: { id: 'outgoing', from: { node: 'n1', tap: 'items.m1.value' }, to: { node: 'n2', port: 'items.m0.value' } },
        kept: { id: 'kept', from: { node: 'n1', tap: 'items.m10.value' }, to: { node: 'n2', port: 'items.m10.value' } },
      },
      nets: {
        sourced: { id: 'sourced', source: { node: 'n1', port: 'items.m1.out' }, sinks: [{ node: 'n2', port: 'items.m1.net' }] },
        shared: { id: 'shared', source: { node: 'n2', port: 'items.m1.out' }, sinks: [{ node: 'n1', port: 'items.m1.net' }, { node: 'n1', port: 'items.m10.net' }] },
      },
      boundary: {
        body: [{ kind: 'section', id: 'exposed', rows: [{ kind: 'input', id: 'input', binds: { kind: 'port', node: 'n1', port: 'items.m1.value' }, alsoBinds: [
          { kind: 'port', node: 'n1', port: 'items.m1.extra' }, { kind: 'port', node: 'n1', port: 'items.m10.value' },
        ] }, { kind: 'output', id: 'output', binds: { kind: 'widgetTap', node: 'n1', tap: 'items.m1.value' } }] }],
      },
    } },
  } as unknown as WorkflowDocument)

  it.each(['button', 'filled', 'link'] as const)('removes a %s-grown member and its wires in one undo step, preserving a similarly named sibling', (grows) => {
    const before = document()
    const session = createLocalSession(before, coreCommandRegistry())
    const grown = { ...schema, body: schema.body.map((row) => row.kind === 'group' ? { ...row, grows } : row) }
    const invocation = memberRemovalInvocation(session.doc, grown, 'sub', 'n1', 'items', 'm1')!
    expect(session.dispatch(invocation).ok).toBe(true)
    const after = session.doc
    const graph = after.graphs.sub!
    expect(graph.nodes.n1!.dynamic!.items).toEqual({ members: ['m0', 'm10'], seq: 11 })
    expect(graph.nodes.n1!.values).toEqual({ 'items.m0.value': 7, 'items.m10.value': 31 })
    expect(Object.keys(graph.links)).toEqual(['kept'])
    expect(Object.keys(graph.nets)).toEqual(['shared'])
    expect(graph.nets.shared!.sinks).toEqual([{ node: 'n1', port: 'items.m10.net' }])
    expect(graph.boundary).toEqual({ body: [{ kind: 'section', id: 'exposed', rows: [{ kind: 'input', id: 'input', binds: { kind: 'port', node: 'n1', port: 'items.m10.value' } }] }] })
    session.undo()
    expect(session.doc).toEqual(before)
    expect(session.canUndo).toBe(false)
    session.redo()
    expect(session.doc).toEqual(after)
  })

  it('offers no removal for the least count or a member the document does not store', () => {
    const before = document()
    expect(memberRemovalInvocation(before, schema, 'sub', 'n1', 'items', 'm2')).toBeUndefined()
    const node = before.graphs.sub!.nodes.n1!
    const least = { ...before, graphs: { ...before.graphs, sub: { ...before.graphs.sub!, nodes: {
      ...before.graphs.sub!.nodes, n1: { ...node, dynamic: { items: { members: ['m1'], seq: 11 } } },
    } } } }
    expect(memberRemovalInvocation(least, schema, 'sub', 'n1', 'items', 'm1')).toBeUndefined()
  })

  it.each(['body input', 'body tap', 'boundary port', 'boundary tap', 'boundary construct', 'instance address'])(
    'refuses removal used by an occurrence-local %s without changing any member or wire', (kind) => {
      const initial = document()
      const target = kind === 'body input'
        ? { kind: 'body', endpoint: { node: 'n1', port: 'items.m1.value' } }
        : kind === 'body tap'
          ? { kind: 'body', endpoint: { node: 'n1', tap: 'items.m1.value' } }
          : { kind: 'boundary', occurrence: { instancePath: [], node: 'a' },
            address: { port: kind === 'instance address' ? 'items.m1.value' : kind === 'boundary tap' ? 'output' : 'input' },
            route: [{ graph: 'sub', boundaryId: kind === 'boundary tap' ? 'output' : 'input', binding: kind === 'boundary tap'
              ? { kind: 'widgetTap', node: 'n1', tap: 'items.m1.value' }
              : { kind: kind === 'boundary construct' ? 'construct' : 'port', node: 'n1', port: 'items.m1.value' } }] }
      const before = { ...initial, graphs: { ...initial.graphs, g0: { ...initial.graphs.g0!, nodes: {
        a: { id: 'a', type: '#sub', values: {}, dynamic: { items: { members: ['m0', 'm1', 'm10'], seq: 11 } } },
      } } }, occurrenceTopologies: { a: { owner: { instancePath: [], node: 'a' }, bodyGraph: 'sub', nextOrdinal: 1,
        links: { local: { id: 'local', ...(kind.endsWith('tap')
          ? { from: target, to: { kind: 'body', endpoint: { node: 'n2', port: 'items.m0.value' } } }
          : { from: { kind: 'body', endpoint: { node: 'n2', tap: 'items.m0.value' } }, to: target }) } },
      } } } as unknown as WorkflowDocument
      const session = createLocalSession(before, coreCommandRegistry())
      const graphId = kind === 'instance address' ? 'g0' : 'sub'
      const nodeId = kind === 'instance address' ? 'a' : 'n1'
      const invocation = memberRemovalInvocation(before, schema, graphId, nodeId, 'items', 'm1')!
      expect(invocation).toBeDefined()
      const result = session.dispatch(invocation)
      expect(result.ok).toBe(false)
      expect(result.diagnostics[0]).toMatchObject({ code: 'occurrence.topology.definitionReferenced',
        message: 'A wire in one use of this subgraph still uses this member.' })
      expect(session.doc).toEqual(before)
      expect(session.canUndo).toBe(false)
    })

  it.each(['body sibling', 'boundary sibling', 'other body graph', 'other route graph', 'other instance graph'])(
    'allows removal with an unrelated occurrence-local reference: %s', (kind) => {
      const initial = document()
      const graph = kind === 'other body graph' || kind === 'other route graph' ? 'other' : 'sub'
      const target = kind === 'body sibling' || kind === 'other body graph'
        ? { kind: 'body', endpoint: { node: 'n1', port: kind === 'body sibling' ? 'items.m10.value' : 'items.m1.value' } }
        : { kind: 'boundary', occurrence: { instancePath: [], node: kind === 'other instance graph' ? 'n1' : 'a' },
          address: { port: kind === 'other instance graph' ? 'items.m1.value' : 'input' },
          route: [{ graph, boundaryId: kind === 'other instance graph' ? 'items.m1.value' : 'input', binding: { kind: 'port', node: 'n1',
            port: kind === 'other route graph' ? 'items.m1.value' : 'items.m10.value' } }] }
      const before = { ...initial, graphs: { ...initial.graphs, g0: { ...initial.graphs.g0!, nextOrdinal: 100, nodes: {
        a: { id: 'a', type: `#${graph}`, values: {} }, n1: { id: 'n1', type: '#sub', values: {} },
      } }, sub: { ...initial.graphs.sub!, boundary: { ...initial.graphs.sub!.boundary,
        body: [...initial.graphs.sub!.boundary!.body, { kind: 'input', id: 'items.m1.value', binds: { kind: 'port', node: 'n1', port: 'items.m10.value' } }],
      } }, other: { ...initial.graphs.sub!, id: 'other', links: {}, nets: {} } },
      occurrenceTopologies: { [kind === 'other instance graph' ? 'n1' : 'a']: {
        owner: { instancePath: [], node: kind === 'other instance graph' ? 'n1' : 'a' }, bodyGraph: graph, nextOrdinal: 1,
        links: { local: { id: 'local', from: { kind: 'body', endpoint: { node: 'n2', tap: 'items.m0.value' } },
          to: target } },
      } } } as unknown as WorkflowDocument
      const session = createLocalSession(before, coreCommandRegistry())
      const invocation = memberRemovalInvocation(before, schema, 'sub', 'n1', 'items', 'm1')!
      const result = session.dispatch(invocation)
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      expect(session.doc.graphs.sub!.nodes.n1!.dynamic!.items!.members).toEqual(['m0', 'm10'])
      expect(session.doc.occurrenceTopologies).toEqual(before.occurrenceTopologies)
      session.undo()
      expect(session.doc).toEqual(before)
      expect(session.canUndo).toBe(false)
    })
})

describe('curve histogram menu', () => {
  const curve: NodeSchema = {
    type: 'Curves', displayName: 'Curves', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'group', id: 'curves', member: [
      { kind: 'input', id: 'curve', type: { kind: 'concrete', name: 'CURVE' }, optional: true, widget: { widgetType: 'CURVE', options: { histogram: 'bins' } } },
      { kind: 'input', id: 'bins', type: { kind: 'concrete', name: 'HISTOGRAM' }, optional: true },
    ], keys: { kind: 'numbered', prefix: '', start: 1, pad: 0 }, grows: 'button', minMembers: 2 }],
  }
  const source: NodeSchema = {
    type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'HISTOGRAM' } }],
  }
  const resolve = (type: string) => type === curve.type ? curve : type === source.type ? source : undefined
  const port = (member: number) => ({ node: 'curves', port: `curves.${member}.bins` })
  const fixture = (delivery: 'link' | 'net' | 'boundary') => loadDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'histogram-menu', root: 'g0',
    graphs: { g0: {
      id: 'g0', name: 'Curves', nextOrdinal: 10,
      nodes: { curves: { id: 'curves', type: curve.type, values: {}, dynamic: { curves: { members: ['1', '2'] } } }, source: { id: 'source', type: 'Source', values: {} } },
      links: delivery === 'link' ? { wire: { id: 'wire', from: { node: 'source', port: 'out' }, to: port(1) } } : {},
      nets: delivery === 'net' ? { net: { id: 'net', name: 'Histogram', source: { node: 'source', port: 'out' }, sinks: [port(1), port(2)] } } : {},
      reroutes: {},
      ...(delivery === 'boundary' ? { boundary: { body: [{ kind: 'input', id: 'feed', binds: { kind: 'port', ...port(1) }, alsoBinds: [{ kind: 'port', ...port(2) }] }] } } : {}),
    } }, view: { graphs: {} },
  }).document!
  const menu = (document: WorkflowDocument, member = 1, disabled = false, occurrence?: Parameters<typeof buildScene>[0]['occurrence']) => {
    const scene = buildScene({ document, graphId: 'g0', resolve, tokens: defaultTokens, measure: (text) => text.length * 7,
      widgetMeasure: Object.assign(() => ({ viewId: 'core.curve', rows: 2 }), { representations: builtInWidgetLooks }), ...(occurrence === undefined ? {} : { occurrence }) })
    const node = scene.nodes.find((node) => node.id === 'curves')!
    const row = node.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === `curves.${member}.curve`)!
    if (row.kind !== 'widget') throw new Error('curve widget missing')
    return curveHistogramMenuGroup({ document, scene, hit: { node, row }, resolve, disabled,
      planner: { planOccurrenceLinkMutation } })!.items[0]!
  }
  for (const delivery of ['link', 'net', 'boundary'] as const) {
    it(`hides a group member and disconnects its ${delivery} in one undo, preserving its neighbour`, () => {
      const store = new DocumentStore(fixture(delivery), coreCommandRegistry())
      const before = store.doc
      const action = menu(before)
      expect(action.label).toBe('Hide histogram input')
      expect(action.disabled, action.disabledReason).toBe(false)
      if (action.action?.kind !== 'command') throw new Error('command missing')
      expect(store.dispatch(action.action.invocation).ok).toBe(true)
      expect(store.doc.view.graphs.g0!.nodes.curves!.histogramVisibility).toEqual({ 'curves.1.curve': false })
      expect(menu(store.doc).label).toBe('Show histogram input')
      expect(menu(store.doc, 2).label).toBe('Hide histogram input')
      if (delivery === 'link') expect(store.doc.graphs.g0!.links).toEqual({})
      if (delivery === 'net') expect(store.doc.graphs.g0!.nets.net!.sinks).toEqual([port(2)])
      if (delivery === 'boundary') expect(boundaryItems(store.doc.graphs.g0!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', ...port(2) })
      const saved = loadDocument(JSON.parse(JSON.stringify(store.doc)))
      expect(menu(saved.document!).label).toBe('Show histogram input')
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(before)
      expect(store.redo()).toBe(true)
      expect(menu(store.doc).label).toBe('Show histogram input')
      expect(menu(store.doc, 1, true).disabled).toBe(true)
    })
  }
  it('disconnects only the drilled occurrence and undoes visibility and topology together', () => {
    const body = fixture('link')
    const document = loadDocument({ ...body, root: 'outer', graphs: { ...body.graphs, outer: {
      id: 'outer', name: 'Outer', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
      nodes: { first: { id: 'first', type: '#g0', values: {} }, second: { id: 'second', type: '#g0', values: {} } },
    } } }).document!
    const occurrence = { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true }
    const store = new DocumentStore(document, coreCommandRegistry())
    const action = menu(store.doc, 1, false, occurrence)
    expect(action.disabled).toBe(false)
    if (action.action?.kind !== 'command') throw new Error('command missing')
    const outcome = store.dispatch(action.action.invocation)
    expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
    expect(menu(store.doc, 1, false, occurrence).label).toBe('Show histogram input')
    const other = effectiveOccurrenceTopology(store.doc, resolve, { instancePath: [], node: asNodeId('second') })
    expect(other.links.some((link) => isPortEndpoint(link.to.endpoint) && link.to.endpoint.port === 'curves.1.bins')).toBe(true)
    expect(store.doc.graphs.g0!.links.wire).toEqual(document.graphs.g0!.links.wire)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(document)
  })
  for (const delivery of ['net', 'boundary', 'parent-boundary', 'parent-boundary-fanout'] as const) {
    it(`hides a drilled ${delivery} histogram without changing its definition or sibling delivery`, () => {
      const body = fixture(delivery === 'net' ? 'net' : 'boundary')
      const document = loadDocument({ ...body, root: 'outer', graphs: { ...body.graphs,
        g0: { ...body.graphs.g0!, ...(delivery === 'parent-boundary' ? {
          boundary: { body: [{ kind: 'input', id: 'feed', binds: { kind: 'port', ...port(1) } }] },
        } : {}) },
        outer: {
          id: 'outer', name: 'Outer', nextOrdinal: 1, nets: {}, reroutes: {},
          nodes: { first: { id: 'first', type: '#g0', values: {} }, second: { id: 'second', type: '#g0', values: {} }, source: { id: 'source', type: 'Source', values: {} } },
          links: delivery.startsWith('parent-') ? {
            firstWire: { id: 'firstWire', from: { node: 'source', port: 'out' }, to: { node: 'first', port: 'feed' } },
            secondWire: { id: 'secondWire', from: { node: 'source', port: 'out' }, to: { node: 'second', port: 'feed' } },
          } : {},
        },
      }, view: { graphs: { g0: { nodes: { curves: { editors: { 'curves.1.curve': { unfolded: true }, 'curves.2.curve': { unfolded: true } } } } } } } }).document!
      const occurrence = { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true }
      const store = new DocumentStore(document, coreCommandRegistry())
      const scene = () => buildScene({ document: store.doc, graphId: 'g0', resolve, tokens: defaultTokens, measure: (text) => text.length * 7,
        widgetMeasure: Object.assign(() => ({ viewId: 'core.curve', rows: 2 }), { representations: builtInWidgetLooks }), occurrence })
      const before = scene().nodes.find((node) => node.id === 'curves')!
      const siblingBefore = effectiveOccurrenceTopology(document, resolve, { instancePath: [], node: asNodeId('second') })
      const action = menu(store.doc, 1, false, occurrence)
      expect(action.disabled).toBe(false)
      if (action.action?.kind !== 'command') throw new Error('command missing')
      const outcome = store.dispatch(action.action.invocation)
      expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
      const after = scene().nodes.find((node) => node.id === 'curves')!
      expect(after.layout.pins.some((pin) => pin.portId === 'curves.1.bins')).toBe(false)
      expect(after.layout.height).toBe(before.layout.height - defaultTokens.rowHeight)
      expect(menu(store.doc, 1, false, occurrence).label).toBe('Show histogram input')
      expect(menu(store.doc, 1, false, occurrence).disabled).toBe(false)
      const effective = effectiveOccurrenceTopology(store.doc, resolve, occurrence.owner)
      expect([...effective.links, ...effective.projectedParentLinks].some((link) => isPortEndpoint(link.to.endpoint) && link.to.endpoint.port === 'curves.1.bins')).toBe(false)
      expect(effectiveOccurrenceTopology(store.doc, resolve, { instancePath: [], node: asNodeId('second') })).toEqual(siblingBefore)
      expect(store.doc.graphs).toEqual(document.graphs)
      if (delivery === 'net' || delivery === 'parent-boundary-fanout') {
        expect([...effective.links, ...effective.projectedParentLinks].some((link) => isPortEndpoint(link.to.endpoint) && link.to.endpoint.port === 'curves.2.bins')).toBe(true)
      }
      const saved = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
      expect(menu(saved, 1, false, occurrence).label).toBe('Show histogram input')
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(document)
      expect(store.redo()).toBe(true)
      expect(menu(store.doc, 1, false, occurrence).label).toBe('Show histogram input')
    })
  }
})

it('pairs compatible Repeat pins from either menu and ends the pair in one undo step', () => {
  const number = { kind: 'concrete' as const, name: 'FLOAT' }
  const schema: NodeSchema = { type: 'Work', displayName: 'Work', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'value', type: number, optional: false },
      { kind: 'input', id: 'items', type: number, optional: false },
      { kind: 'input', id: 'text', type: { kind: 'concrete', name: 'STRING' }, optional: false },
      { kind: 'output', id: 'next', type: number }, { kind: 'output', id: 'alternate', type: number },
      { kind: 'output', id: 'done', type: { kind: 'concrete', name: 'BOOLEAN' } },
    ] }
  const resolve = () => schema
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'carry-menu', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
      first: { id: 'first', type: '#body', values: { value: 2, items: [1, 3] }, region: { kind: 'repeat', elementPorts: ['items'] } },
      second: { id: 'second', type: '#body', values: {}, region: { kind: 'repeat', countPort: '$times' } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
      nodes: { work: { id: 'work', type: 'Work', values: {} } }, boundary: { body: [
        ...['value', 'items', 'text'].map((id) => ({ kind: 'input', id, binds: { kind: 'port', node: 'work', port: id } })),
        ...['next', 'alternate', 'done'].map((id) => ({ kind: 'output', id, displayName: `${id} result`, binds: { kind: 'port', node: 'work', port: id } })),
      ] } },
  }, view: { graphs: {} } })
  expect(loaded.diagnostics).toEqual([])
  const document = loaded.document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const menu = (side: 'in' | 'out', port: string, disabled = false) => {
    const scene = buildScene({ document: store.doc, graphId: 'root', resolve, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    return carriedPairMenuGroup({ document: store.doc, scene, graphId: 'root', nodeId: 'first', instancePath: [], side, port, resolve, disabled })?.items[0]
  }
  expect(menu('in', 'items')).toBeUndefined()
  expect(menu('in', 'text')).toBeUndefined()
  expect(menu('out', 'done')).toBeUndefined()
  expect(menu('in', 'value', true)?.disabled).toBe(true)
  const choices = menu('in', 'value')!.children!
  expect(choices.map((item) => item.label)).toEqual(['next result', 'alternate result'])
  const selected = choices[1]!
  if (selected.action?.kind !== 'command') throw new Error('pair command missing')
  expect(store.dispatch(selected.action.invocation).ok).toBe(true)
  expect(store.doc.graphs.root!.nodes.first!.region?.outputRoles?.alternate).toEqual({ kind: 'state', statePort: 'value' })
  const pairedChoices = menu('in', 'value')!.children!
  expect(pairedChoices.map((item) => [item.label, item.checked])).toEqual([
    ['next result', false], ['alternate result', true],
  ])
  const pairedDocument = store.doc
  const move = pairedChoices[0]!
  if (move.action?.kind !== 'command') throw new Error('move pair command missing')
  expect(store.dispatch(move.action.invocation).ok).toBe(true)
  expect(store.doc.graphs.root!.nodes.first!.region?.outputRoles).toEqual({
    alternate: { kind: 'last' }, next: { kind: 'state', statePort: 'value' },
  })
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(pairedDocument)
  const unpair = menu('out', 'alternate')!
  expect(unpair.checked).toBe(true)
  expect(store.doc.graphs.body).toEqual(document.graphs.body)
  expect(store.doc.graphs.root!.nodes.second).toEqual(document.graphs.root!.nodes.second)
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(document)
  const direct = menu('out', 'next')!
  expect(direct.children).toBeUndefined()
  if (direct.action?.kind !== 'command') throw new Error('direct pair command missing')
  expect(store.dispatch(direct.action.invocation).ok).toBe(true)
  const end = menu('in', 'value')!.children!.find((item) => item.checked)!
  if (end.action?.kind !== 'command') throw new Error('unpair command missing')
  expect(store.dispatch(end.action.invocation).ok).toBe(true)
  expect(store.doc.graphs.root!.nodes.first!.region?.statePorts).toBeUndefined()
  expect(store.doc.graphs.root!.nodes.first!.region?.outputRoles?.next).toEqual({ kind: 'last' })
  expect(store.undo()).toBe(true)
  expect(menu('in', 'value')!.children!.find((item) => item.checked)?.label).toBe('next result')
})

it('offers hidden Repeat fields only for the clicked occurrence delivery and keeps unpair available', () => {
  const number = { kind: 'concrete' as const, name: 'FLOAT' }
  const schema: NodeSchema = { type: 'Work', displayName: 'Work', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'value', type: number, optional: false }, { kind: 'output', id: 'next', type: number }] }
  const resolve = () => schema
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'carry-hidden', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
      first: { id: 'first', type: '#container', values: {} },
      second: { id: 'second', type: '#container', values: {} },
    } },
    container: { id: 'container', name: 'Container', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
      loop: { id: 'loop', type: '#body', values: { value: 2 }, region: { kind: 'repeat', countPort: '$times' } },
      source: { id: 'source', type: 'Work', values: { value: 3 } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
      nodes: { work: { id: 'work', type: 'Work', values: {} } }, boundary: { body: [
        { kind: 'input', id: 'value', promoted: true, wireHidden: true, binds: { kind: 'port', node: 'work', port: 'value' } },
        { kind: 'output', id: 'next', binds: { kind: 'port', node: 'work', port: 'next' } },
      ] } },
  }, occurrenceTopologies: { first: { owner: { instancePath: [], node: 'first' }, bodyGraph: 'container', nextOrdinal: 1,
    links: { local: { id: 'local', from: { kind: 'body', endpoint: { node: 'source', port: 'next' } },
      to: { kind: 'body', endpoint: { node: 'loop', port: 'value' } } } },
  } }, view: { graphs: {} } })
  expect(loaded.diagnostics).toEqual([])
  const document = loaded.document!
  const menu = (doc: WorkflowDocument, occurrence: string) => carriedPairMenuGroup({ document: doc,
    instancePath: [occurrence],
    scene: buildScene({ document: doc, graphId: 'container', resolve, tokens: defaultTokens, measure: (text) => text.length * 6,
      occurrence: { owner: { instancePath: [], node: asNodeId(occurrence) }, plannerAvailable: true },
      widgetMeasure: measureNumbers() }), graphId: 'container', nodeId: 'loop', side: 'out', port: 'next', resolve, disabled: false })?.items[0]
  expect(menu(document, 'first')?.label).toBe('Carry to next round: value')
  expect(menu(document, 'second')).toBeUndefined()
  const linked = loadDocument({ ...document, occurrenceTopologies: { first: {
    owner: { instancePath: [], node: 'first' }, bodyGraph: 'container', nextOrdinal: 1, links: {},
    suppressedDeliveries: [{ kind: 'link', linkId: 'shared' }],
  } }, graphs: { ...document.graphs, container: { ...document.graphs.container!, links: {
    shared: { id: 'shared', from: { node: 'source', port: 'next' }, to: { node: 'loop', port: 'value' } },
  } } } })
  expect(linked.diagnostics).toEqual([])
  expect(menu(linked.document!, 'first')).toBeUndefined()
  expect(menu(linked.document!, 'second')?.label).toBe('Carry to next round: value')
  const { occurrenceTopologies: _topologies, ...unwired } = document
  const projected = loadDocument({ ...unwired, graphs: { ...document.graphs,
    root: { ...document.graphs.root!, nodes: { ...document.graphs.root!.nodes,
      feed: { id: 'feed', type: 'Work', values: { value: 9 } },
    }, links: { delivery: { id: 'delivery', from: { node: 'feed', port: 'next' }, to: { node: 'first', port: 'start' } } } },
    container: { ...document.graphs.container!, boundary: { body: [
      { kind: 'input', id: 'start', binds: { kind: 'port', node: 'loop', port: 'value' } },
    ] } },
  } })
  expect(projected.diagnostics).toEqual([])
  expect(menu(projected.document!, 'first')?.label).toBe('Carry to next round: value')
  expect(menu(projected.document!, 'second')).toBeUndefined()
  const store = new DocumentStore(document, coreCommandRegistry())
  expect(store.dispatch({ command: 'region.setCarriedPair', params: { graphId: 'container', nodeId: 'loop', inputId: 'value', outputId: 'next', carried: true } }).ok).toBe(true)
  expect(menu(store.doc, 'second')?.checked).toBe(true)
  const alternatives = loadDocument({ ...store.doc, graphs: { ...store.doc.graphs,
    container: { ...store.doc.graphs.container!, nodes: { ...store.doc.graphs.container!.nodes,
      loop: { ...store.doc.graphs.container!.nodes.loop!, values: { value: 2, other: 3, third: 5 } },
    } },
    body: { ...store.doc.graphs.body!, nodes: { ...store.doc.graphs.body!.nodes,
      ...Object.fromEntries(['other', 'third', 'hidden'].map((id) => [id, { id, type: 'Work', values: {} }])),
    }, boundary: { body: [...store.doc.graphs.body!.boundary!.body,
      ...['other', 'third', 'hidden'].map((id) => ({ kind: 'input', id, displayName: id,
        ...(id === 'hidden' ? { promoted: true, wireHidden: true } : {}),
        binds: { kind: 'port', node: id, port: 'value' },
      })),
    ] } },
  } })
  expect(alternatives.diagnostics).toEqual([])
  const changed = new DocumentStore(alternatives.document!, coreCommandRegistry())
  const choices = menu(changed.doc, 'second')!.children!
  expect(choices.map((item) => [item.label, item.checked])).toEqual([
    ['value', true], ['other', false], ['third', false],
  ])
  const move = choices[1]!
  if (move.action?.kind !== 'command') throw new Error('move pair command missing')
  expect(changed.dispatch(move.action.invocation).ok).toBe(true)
  expect(changed.doc.graphs.container!.nodes.loop!.region).toMatchObject({
    statePorts: ['other'], outputRoles: { next: { kind: 'state', statePort: 'other' } },
  })
  expect(changed.undo()).toBe(true)
  expect(changed.doc).toEqual(alternatives.document)
  const unpair = choices[0]!
  if (unpair.action?.kind !== 'command') throw new Error('unpair command missing')
  expect(changed.dispatch(unpair.action.invocation).ok).toBe(true)
  expect(changed.doc.graphs.container!.nodes.loop!.region?.statePorts).toBeUndefined()
  expect(menu(changed.doc, 'second')!.children!.map((item) => item.label)).toEqual(['other', 'third'])
  expect(changed.undo()).toBe(true)
  expect(changed.doc).toEqual(alternatives.document)
})

it('disconnects Until through its short menu without changing its body or sibling', () => {
  const schema: NodeSchema = { type: 'Check', displayName: 'Check', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'done', type: { kind: 'concrete', name: 'BOOLEAN' } }] }
  const resolve = () => schema
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'until-menu', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
      first: { id: 'first', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
      second: { id: 'second', type: '#body', values: { $times: 5 }, region: { kind: 'repeat', countPort: '$times' } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
      nodes: { check: { id: 'check', type: 'Check', values: {} } }, boundary: { body: [] } },
  }, occurrenceTopologies: Object.fromEntries(['first', 'second'].map((node) => [node, {
    owner: { instancePath: [], node }, bodyGraph: 'body', nextOrdinal: 1, links: { l0: { id: 'l0',
      from: { kind: 'body', endpoint: { node: 'check', port: 'done' } },
      to: { kind: 'body', endpoint: { node: '$region', port: 'until' } },
    } },
  }])), view: { graphs: {} } })
  expect(loaded.diagnostics).toEqual([])
  const document = loaded.document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const registry = createMenuRegistry()
  for (const contribution of coreMenuContributions()) registry.register(contribution)
  const menu = (control: 'counter' | 'until', disabled = false) => {
    const scene = buildScene({ document: store.doc, graphId: 'body', resolve, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: measureNumbers(),
      occurrence: { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true } })
    const bnode = scene.boundaryNodes.find((node) => node.side === (control === 'until' ? 'outputs' : 'inputs'))!
    const pin = bnode.layout.pins.find((pin) => control === 'until' ? pin.regionUntil : pin.regionIndex)!
    const hit: Extract<Hit, { kind: 'boundary-pin' }> = { kind: 'boundary-pin', bnode, item: pin.portId,
      direction: pin.direction, x: 0, y: 0, type: pin.type, ...(control === 'until' ? { regionUntil: true } : { regionIndex: true }) }
    const extra = regionControlMenuGroup({ document: store.doc, scene, hit, resolve, disabled, planner: { planOccurrenceLinkMutation } })
    return [...registry.resolve(canvasMenuContext({ doc: store.doc, graphId: 'body', namedNets: true,
      target: menuTargetOf(hit), selection: { nodes: [], links: [], reroutes: [] }, worldX: 0, worldY: 0 })),
      ...(extra === undefined ? [] : [extra])].flatMap((group) => group.items)
  }
  expect(menu('counter')).toEqual([])
  expect(menu('until', true)[0]!.disabled).toBe(true)
  const items = menu('until')
  expect(items.map((item) => item.label)).toEqual(['Disconnect'])
  const item = items[0]!
  if (item.action?.kind !== 'command') throw new Error('disconnect command missing')
  expect(store.dispatch(item.action.invocation).ok).toBe(true)
  expect(menu('until')).toEqual([])
  expect(store.doc.graphs).toEqual(document.graphs)
  expect(store.doc.occurrenceTopologies!.second).toEqual(document.occurrenceTopologies!.second)
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(document)
})

describe('menuFlat', () => {
  it('flattens groups in order and marks only the first item of later groups as separated', () => {
    const flat = menuFlat([group('10-a', 'a1', 'a2'), group('20-b', 'b1', 'b2'), group('30-c', 'c1')])
    expect(flat.map((e) => e.item.id)).toEqual(['a1', 'a2', 'b1', 'b2', 'c1'])
    expect(flat.map((e) => e.sep)).toEqual([false, false, true, false, true])
  })

})

describe('selectionLifecycleMenuGroups', () => {
  const lifecycle = group('15-subgraph-lifecycle', 'core.subgraph.extract', 'core.subgraph.flatten')

  it('includes lifecycle actions for selection-level construct targets', () => {
    const targets: MenuContext['target'][] = [
      { kind: 'node', nodeId: 'n1' },
      { kind: 'group', groupId: 'g1' },
      { kind: 'reroute', rerouteId: 'r1' },
    ]
    for (const target of targets) {
      expect(selectionLifecycleMenuGroups(target, lifecycle).flatMap((entry) => entry.items.map((entry) => entry.id)))
        .toEqual(['core.subgraph.extract', 'core.subgraph.flatten'])
    }
  })

  it('does not add lifecycle actions to a widget-target menu', () => {
    const ids = selectionLifecycleMenuGroups(
      { kind: 'widget', nodeId: 'n1', inputId: 'seed' },
      lifecycle,
    ).flatMap((entry) => entry.items.map((entry) => entry.id))
    expect(ids).not.toContain('core.subgraph.extract')
    expect(ids).not.toContain('core.subgraph.flatten')
  })
})

describe('widgetRepresentationMenuGroup', () => {
  const spec: WidgetSpec = {
    widgetType: 'STRING',
    options: { multiline: true },
    representations: {
      default: 'multiline',
      userSwitchable: true,
      representations: [
        { id: 'single-line', displayName: 'Single line', widget: { widgetType: 'STRING', options: { multiline: false } } },
        { id: 'multiline', displayName: 'Multiline', widget: { widgetType: 'STRING', options: { multiline: true } } },
      ],
    },
  }

  it('offers schema-declared alternatives and marks the effective selection', () => {
    const group = widgetRepresentationMenuGroup({
      looks,
      graphId: 'g0', nodeId: 'n1', inputId: 'text', spec, selected: 'multiline',
    })!
    expect(group.group).toBe('45-widget-representation')
    const submenu = group.items[0]!
    expect(submenu.label).toBe('Display')
    expect(submenu.children?.map((entry) => ({ id: entry.id, checked: entry.checked }))).toEqual([
      { id: 'core.widget.representation.single-line', checked: false },
      { id: 'core.widget.representation.multiline', checked: true },
    ])
    expect(submenu.children?.[0]?.action).toEqual({
      kind: 'command',
      invocation: {
        command: 'view.setWidgetRepresentation',
        params: { graphId: 'g0', nodeId: 'n1', inputId: 'text', representation: 'single-line' },
      },
    })
  })

  it('synthesizes ordinary string alternatives and honors explicit locks', () => {
    const ordinary = widgetRepresentationMenuGroup({
      looks,
      graphId: 'g0', nodeId: 'n1', inputId: 'text', selected: 'multiline',
      spec: { widgetType: 'STRING', options: { multiline: true } },
    })
    expect(ordinary?.items[0]?.children?.map((entry) => entry.label)).toEqual(['Single line', 'Multiline'])

    expect(widgetRepresentationMenuGroup({
      looks,
      graphId: 'g0', nodeId: 'n1', inputId: 'text', selected: 'multiline',
      spec: { ...spec, representations: { ...spec.representations!, userSwitchable: false } },
    })).toBeUndefined()
    expect(widgetRepresentationMenuGroup({
      looks,
      graphId: 'g0', nodeId: 'n1', inputId: 'text', selected: 'multiline',
      spec: {
        ...spec,
        representations: {
          default: 'multiline',
          userSwitchable: true,
          representations: [spec.representations!.representations[1]!],
        },
      },
    })).toBeUndefined()
  })

  it('offers Color and Number for a whole number shown as a color', () => {
    const tint: WidgetSpec = { widgetType: 'INT', options: { min: 0, max: 0xffffff, display: 'color' } }
    const color = widgetRepresentationMenuGroup({
      looks,
      graphId: 'g0', nodeId: 'n1', inputId: 'tint', selected: 'color',
      spec: resolveWidgetRepresentation(tint, undefined, looks).spec,
    })!
    expect(color.items[0]?.children?.map((entry) => [entry.label, entry.checked])).toEqual([['Color', true], ['Number', false]])
    expect(widgetRepresentationMenuGroup({
      looks,
      graphId: 'g0', nodeId: 'n1', inputId: 'count',
      spec: { widgetType: 'INT', options: { min: 0, max: 10 } },
    })).toBeUndefined()
  })

  it('disables every action for non-editable widget rows', () => {
    const group = widgetRepresentationMenuGroup({
      looks,
      graphId: 'g0', nodeId: 'n1', inputId: 'text', spec, selected: 'multiline', disabled: true,
    })!
    expect(group.items[0]?.disabled).toBe(true)
    expect(group.items[0]?.children?.every((entry) => entry.disabled === true)).toBe(true)
  })

  it('addresses dynamic rows by value key and forwarded rows by their document owner', () => {
    expect(widgetRepresentationAddress(hit({
      kind: 'widget', node: { id: 'visible' }, row: { valueKey: 'family.member.text' },
    }) as Extract<Hit, { kind: 'widget' }>, 'g0')).toEqual({
      graphId: 'g0', nodeId: 'visible', inputId: 'family.member.text',
    })
    expect(widgetRepresentationAddress(hit({
      kind: 'widget',
      node: { id: 'instance' },
      row: {
        valueKey: 'forwarded.member.text',
        familyOwner: {
          graphId: 'definition', nodeId: 'owner', construct: 'boundary', valueKey: 'boundary.persisted.text',
        },
      },
    }) as Extract<Hit, { kind: 'widget' }>, 'g0')).toEqual({
      graphId: 'definition', nodeId: 'owner', inputId: 'boundary.persisted.text',
    })
  })
})

const hit = (h: unknown): Hit => h as Hit

describe('menuTargetOf', () => {

  it('carries the OWNER triple for forwarded-family widget rows (valueKey IS the owner elaborated id)', () => {
    expect(
      menuTargetOf(hit({
        kind: 'widget',
        node: { id: 'inst', layout: { rows: [] } },
        row: {
          inputId: 'lora.m1.strength',
          address: { port: 'lora.m1.strength' },
          familyOwner: { graphId: 'sub', nodeId: 'owner', construct: 'b0', valueKey: 'b0.m1.strength' },
        },
      })),
    ).toEqual({
      kind: 'widget',
      nodeId: 'inst',
      inputId: 'lora.m1.strength',
      address: { port: 'lora.m1.strength' },
      owner: { graphId: 'sub', nodeId: 'owner', inputId: 'b0.m1.strength' },
    })
  })

  it('flags unpersisted widget rows and taps synthetic (ghost, materialize)', () => {
    const flagged = (row: object) =>
      (menuTargetOf(hit({ kind: 'widget', node: { id: 'n1', layout: { rows: [] } }, row: { address: { port: 'x' }, ...row } })) as { synthetic?: true }).synthetic
    expect(flagged({ inputId: 'x', ghost: true })).toBe(true)
    expect(flagged({ inputId: 'x', materialize: [{ construct: 'c', member: 'm' }] })).toBe(true)
    expect(flagged({ inputId: 'x' })).toBeUndefined()
    const construct = (row: object) =>
      (menuTargetOf(hit({ kind: 'widget', node: { id: 'n1', layout: { rows: [] } }, row: { address: { port: 'x' }, inputId: 'x', ...row } })) as { construct?: true }).construct
    expect(construct({ selector: { construct: 'mode' } })).toBe(true)
    expect(construct({ dynamicSlot: { construct: 'value', variants: [] } })).toBe(true)
    expect(construct({})).toBeUndefined()
    const tapFlagged = (pin: unknown) =>
      (menuTargetOf(hit({ kind: 'widgetTap', node: { id: 'n1' }, input: 'x', pin })) as { synthetic?: true }).synthetic
    expect(tapFlagged({ ghost: true })).toBe(true)
    expect(tapFlagged({})).toBeUndefined()
  })

})

describe('toolbox more menu parity', () => {
  const resolve = (selection: MenuContext['selection'], target: MenuContext['target']) => {
    const registry = createMenuRegistry()
    registry.register({
      id: 'test.node-selection',
      targets: ['node'],
      group: '10-node',
      resolve: (ctx) => [
        item(`target:${ctx.target.kind === 'node' ? ctx.target.nodeId : ''}`),
        item(`nodes:${ctx.selection.nodes.join(',')}`),
        item(`links:${ctx.selection.links.join(',')}`),
        item(`reroutes:${ctx.selection.reroutes.join(',')}`),
        item('core.node.queueSelection'),
      ],
    })
    const ctx = canvasMenuContext({
      doc: {} as WorkflowDocument,
      namedNets: true,
      graphId: 'g0',
      target,
      selection,
      worldX: 10,
      worldY: 20,
    })
    return resolveNodeMenuGroups(registry, ctx, false).flatMap((group) =>
      group.items.map((entry) => ({ id: entry.id, disabled: entry.disabled === true })),
    )
  }

  it('more action resolves the same menu items as right-click for a single selection', () => {
    const rightClickTarget = menuTargetOf(hit({ kind: 'body', node: { id: 'n1' } }))
    const request = toolboxMenuRequest({
      button: { id: 'core.more', label: 'More actions' }, x: 100, y: 40, size: 28,
    }, ['n1'])!
    expect(request).toMatchObject({ worldX: 114, worldY: 54 })
    const selection = { nodes: ['n1'], links: ['l1'], reroutes: ['r1'] }
    expect(resolve(selection, request.target)).toEqual(resolve(selection, rightClickTarget))
    expect(resolve(selection, request.target)).toContainEqual({ id: 'core.node.queueSelection', disabled: true })
  })

  it('more action resolves the same menu items as right-click for a multi-selection', () => {
    const rightClickTarget = menuTargetOf(hit({ kind: 'body', node: { id: 'n1' } }))
    const request = toolboxMenuRequest({
      button: { id: 'core.more', label: 'More actions' }, x: 100, y: 40, size: 28,
    }, ['n1', 'n2'])!
    const selection = { nodes: ['n1', 'n2'], links: ['l1'], reroutes: ['r1'] }
    expect(resolve(selection, request.target)).toEqual(resolve(selection, rightClickTarget))
  })
})
