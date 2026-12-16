import { describe, expect, it } from 'vitest'
import {
  asNodeId,
  buildGraphConnectivity,
  coreCommandRegistry,
  deriveBoundarySchema,
  documentResolver,
  DocumentStore,
  elaborateInterface,
  effectiveOccurrenceTopology,
  loadDocument,
  occurrenceDynamicView,
  solveGraphTypes,
  solveOccurrenceTypes,
  type BodyRow,
  type InputSpec,
  type NodeSchema,
  type OutputSpec,
  type WorkflowDocument,
  builtInWidgetLooks,
} from '@dinkster/core'
import { buildScene, defaultTokens } from '@dinkster/canvas'
import { replacementSearchRequirements, replacementSelectionInvocation, replacementSlotMappings } from '../src/replacement-selection.js'

const input = (id: string, name: string): InputSpec => ({ kind: 'input', id, type: { kind: 'concrete', name }, optional: false })
const output = (id: string, name: string): OutputSpec => ({ kind: 'output', id, type: { kind: 'concrete', name } })
const schema = (type: string, body: readonly BodyRow[]): NodeSchema => ({
  type,
  displayName: type,
  category: 'Test',
  source: 'v3',
  isOutputNode: false,
  body,
})
const link = (id: string, from: string, fromPort: string, to: string, toPort: string) => ({
  id,
  from: { node: from, port: fromPort },
  to: { node: to, port: toPort },
})
function fixture(
  schemas: readonly NodeSchema[],
  nodes: Record<string, string>,
  links: readonly { readonly id: string; readonly from: unknown; readonly to: unknown }[],
  extra: Record<string, unknown> = {},
  documentExtra: Record<string, unknown> = {},
  occurrence?: Parameters<typeof buildScene>[0]['occurrence'],
) {
  const { graphs: additionalGraphs, ...documentFields } = documentExtra
  const loaded = loadDocument({
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: 'replace-test',
    root: 'g0',
    graphs: {
      g0: {
        id: 'g0',
        name: 'Replace',
        nextOrdinal: 100,
        nets: {},
        reroutes: {},
        nodes: Object.fromEntries(Object.entries(nodes).map(([id, type]) => [id, { id, type, values: { saved: id } }])),
        links: Object.fromEntries(links.map((wire) => [wire.id, wire])),
        ...extra,
      },
      ...(additionalGraphs as Record<string, unknown>),
    },
    view: { graphs: { g0: { nodes: { old: { position: { x: 80, y: 130 } } } } } },
    ...documentFields,
  })
  expect(loaded.diagnostics).toEqual([])
  const document = loaded.document!
  const byType = new Map(schemas.map((item) => [item.type, item]))
  const scene = (document: WorkflowDocument) =>
    buildScene({
      document,
      graphId: 'g0',
      ...(occurrence === undefined
        ? {}
        : {
            occurrence,
            occurrenceView: occurrenceDynamicView(document, (type) => byType.get(type), [
              ...occurrence.owner.instancePath,
              occurrence.owner.node,
            ]),
          }),
      resolve: documentResolver(document, (type) => byType.get(type)),
      tokens: defaultTokens,
      measure: (text) => text.length * 6,
      widgetMeasure: Object.assign(() => undefined, { representations: builtInWidgetLooks }),
    })
  const store = new DocumentStore(document, coreCommandRegistry())
  const replace = (selected: readonly string[], target: NodeSchema) => {
    const selection = new Set(selected)
    const plan = replacementSlotMappings(scene(store.doc), selection, target, store.doc.graphs.g0!, (type) => byType.get(type), store.doc, builtInWidgetLooks)
    const invocation = replacementSelectionInvocation(
      store.doc.graphs.g0!,
      selection,
      target,
      `n${store.doc.graphs.g0!.nextOrdinal}`,
      { x: 80, y: 130 },
      plan,
    )
    expect(invocation).toBeDefined()
    const outcome = store.dispatch(invocation!)
    expect(outcome.ok ? [] : outcome.diagnostics).toEqual([])
    return plan
  }
  const undo = () => {
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0!.nodes).toEqual(document.graphs.g0!.nodes)
    expect(store.doc.graphs.g0!.links).toEqual(document.graphs.g0!.links)
    expect(store.doc.graphs.g0!.nets).toEqual(document.graphs.g0!.nets)
    expect(store.doc.graphs.g0!.boundary).toEqual(document.graphs.g0!.boundary)
    expect(store.doc.graphs.g0!.reroutes).toEqual(document.graphs.g0!.reroutes)
    expect(store.doc.view.graphs).toEqual(document.view.graphs)
    expect(store.undo()).toBe(false)
  }
  return { store, replace, undo, document, scene }
}

describe('replace a node or selection', () => {
  it.each(['direct', 'reroute', 'net'] as const)(
    'keeps differently resolved generic callers in three-node feedback loops through %s',
    (transport) => {
      const variable = { kind: 'variable' as const, templateId: 'T' }
      const passthrough = [
        { ...input('in', 'IMAGE'), type: variable },
        { ...output('out', 'IMAGE'), type: variable },
      ]
      const old = schema('old', passthrough)
      const target = schema('target', passthrough)
      const remote = schema('remote', passthrough)
      const image = schema('image', [output('out', 'IMAGE'), input('in', 'IMAGE')])
      const mask = schema('mask', [output('out', 'MASK'), input('in', 'MASK')])
      const test = fixture(
        [old, target, remote, image, mask],
        { old: 'old' },
        [],
        {
          boundary: {
            body: [
              { kind: 'input', id: 'in', binds: { kind: 'port', node: 'old', port: 'in' } },
              { kind: 'output', id: 'out', binds: { kind: 'port', node: 'old', port: 'out' } },
            ],
          },
        },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Different callers',
              nextOrdinal: 0,
              nodes: {
                image: { id: 'image', type: 'image', values: {} },
                mask: { id: 'mask', type: 'mask', values: {} },
                first: { id: 'first', type: '#g0', values: {} },
                second: { id: 'second', type: '#g0', values: {} },
                firstRemote: { id: 'firstRemote', type: 'remote', values: {} },
                secondRemote: { id: 'secondRemote', type: 'remote', values: {} },
              },
              links: Object.fromEntries(
                [
                  ...(transport === 'direct'
                    ? [link('image-in', 'image', 'out', 'first', 'in')]
                    : transport === 'reroute'
                      ? [
                          { id: 'image-head', from: { node: 'image', port: 'out' }, to: { reroute: 'return' } },
                          { id: 'image-tail', from: { reroute: 'return' }, to: { node: 'first', port: 'in' } },
                        ]
                      : []),
                  link('image-through', 'first', 'out', 'firstRemote', 'in'),
                  link('image-out', 'firstRemote', 'out', 'image', 'in'),
                  link('mask-in', 'mask', 'out', 'second', 'in'),
                  link('mask-through', 'second', 'out', 'secondRemote', 'in'),
                  link('mask-out', 'secondRemote', 'out', 'mask', 'in'),
                ].map((wire) => [wire.id, wire]),
              ),
              nets:
                transport === 'net'
                  ? {
                      feedback: {
                        id: 'feedback',
                        name: 'Image feedback',
                        source: { node: 'image', port: 'out' },
                        sinks: [{ node: 'first', port: 'in' }],
                      },
                    }
                  : {},
              reroutes: transport === 'reroute' ? { return: { id: 'return' } } : {},
            },
          },
        },
        { owner: { instancePath: [], node: 'first' as never }, plannerAvailable: true },
      )
      const resolve = (type: string) => [old, target, remote, image, mask].find((item) => item.type === type)
      const plan = test.replace(['old'], target)
      expect(plan.losses).toEqual([])
      expect(plan.rowLosses).toEqual([])
      expect(plan.callerLosses).toEqual([])
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
      for (const [caller, name] of [
        ['first', 'IMAGE'],
        ['second', 'MASK'],
      ]) {
        const solved = solveOccurrenceTypes(test.store.doc, resolve, 'g0', [asNodeId(caller!)])!
        expect(solved.portTypeOf(asNodeId('n100'), 'input', 'in')).toEqual({ kind: 'concrete', name })
        expect(solved.portTypeOf(asNodeId('n100'), 'output', 'out')).toEqual({ kind: 'concrete', name })
      }
      const callerSolve = solveGraphTypes(test.store.doc.graphs.parent!, documentResolver(test.store.doc, resolve))
      expect([...callerSolve.linkVerdicts.values()]).toEqual(Array.from({ length: transport === 'net' ? 5 : 6 }, () => 'ok'))
      expect([...callerSolve.netSinkVerdicts.values()]).toEqual(transport === 'net' ? ['ok'] : [])
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    },
  )

  it.each([false, true])('keeps a fan-out row and removes only caller taps it no longer supports, widget=%s', (widget) => {
    const field = { ...input('flag', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } }
    const old = schema('old', [field])
    const keeper = schema('keeper', [widget ? field : input('flag', 'BOOLEAN')])
    const target = schema('target', [])
    const remote = schema('remote', [input('flag', 'BOOLEAN'), output('flag', 'BOOLEAN')])
    const incoming = link('incoming', 'source', 'flag', 'instance', 'mode')
    const tapped = { id: 'tapped', from: { node: 'instance', tap: 'mode' }, to: { node: 'source', port: 'flag' } }
    const test = fixture(
      [old, keeper, target, remote],
      { old: 'old', keeper: 'keeper' },
      [],
      {
        boundary: {
          body: [
            {
              kind: 'input',
              id: 'mode',
              promoted: true,
              binds: { kind: 'port', node: 'old', port: 'flag' },
              alsoBinds: [{ kind: 'port', node: 'keeper', port: 'flag' }],
            },
          ],
        },
      },
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Caller',
            nextOrdinal: 0,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: { mode: true } },
              source: { id: 'source', type: 'remote', values: {} },
            },
            links: { incoming, tapped },
            nets: {},
            reroutes: {},
          },
        },
      },
      { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
    )
    const plan = test.replace(['old'], target)
    expect(plan.rowLosses).toEqual([])
    expect(plan.callerLosses.map(({ wire }) => wire.id)).toEqual(widget ? [] : ['tapped'])
    expect(test.store.doc.graphs.parent!.links).toEqual(widget ? { incoming, tapped } : { incoming })
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
      { kind: 'input', id: 'mode', promoted: true, binds: { kind: 'port', node: 'keeper', port: 'flag' } },
    ])
    test.undo()
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
  })

  it.each([false, true])('keeps a remapped widget-tap output and its caller delivery, net=%s', (net) => {
    const old = schema('old', [{ ...input('flag', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } }])
    const target = schema('target', [output('flag', 'BOOLEAN')])
    const sink = schema('sink', [input('flag', 'BOOLEAN')])
    const wire = link('keep', 'instance', 'published', 'sink', 'flag')
    const test = fixture(
      [old, target, sink],
      { old: 'old' },
      [],
      { boundary: { body: [{ kind: 'output', id: 'published', binds: { kind: 'widgetTap', node: 'old', tap: 'flag' } }] } },
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Caller',
            nextOrdinal: 0,
            nodes: { instance: { id: 'instance', type: '#g0', values: {} }, sink: { id: 'sink', type: 'sink', values: {} } },
            links: net ? {} : { keep: wire },
            nets: net ? { keep: { id: 'keep', name: 'Kept', source: wire.from, sinks: [wire.to] } } : {},
            reroutes: {},
          },
        },
      },
    )
    const plan = test.replace(['old'], target)
    expect(plan.rowLosses).toEqual([])
    expect(plan.callerLosses).toEqual([])
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
      { kind: 'output', id: 'published', binds: { kind: 'port', node: 'n100', port: 'flag' } },
    ])
    test.undo()
  })

  it.each([false, true])('keeps separate dotted ordinary rows and their caller deliveries, net=%s', (net) => {
    const old = schema('old', [output('value', 'BOOLEAN')])
    const target = schema('target', [])
    const sink = schema('sink', [input('value', 'BOOLEAN')])
    const drop = link('drop', 'instance', 'result', 'sink1', 'value')
    const keep = link('keep', 'instance', 'result.extra', 'sink2', 'value')
    const test = fixture(
      [old, target, sink],
      { old: 'old', keeper: 'old' },
      [],
      {
        boundary: {
          body: [
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'old', port: 'value' } },
            { kind: 'output', id: 'result.extra', binds: { kind: 'port', node: 'keeper', port: 'value' } },
          ],
        },
      },
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Caller',
            nextOrdinal: 3,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: {} },
              sink1: { id: 'sink1', type: 'sink', values: {} },
              sink2: { id: 'sink2', type: 'sink', values: {} },
            },
            links: net ? {} : { drop, keep },
            nets: net
              ? {
                  drop: { id: 'drop', name: 'Drop', source: drop.from, sinks: [drop.to] },
                  keep: { id: 'keep', name: 'Keep', source: keep.from, sinks: [keep.to] },
                }
              : {},
            reroutes: {},
          },
        },
      },
    )
    const plan = test.replace(['old'], target)
    expect(plan.callerLosses).toHaveLength(1)
    expect(test.store.doc.graphs.parent!.links).toEqual(net ? {} : { keep })
    expect(test.store.doc.graphs.parent!.nets).toEqual(net ? { keep: test.document.graphs.parent!.nets.keep } : {})
    test.undo()
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
  })

  it.each(
    (['input', 'output'] as const).flatMap((direction) =>
      (['value', 'direct', 'net', ...(direction === 'input' ? ['tap' as const] : [])] as const).flatMap((delivery) =>
        [false, true].map((nested) => ({ direction, delivery, nested })),
      ),
    ),
  )('removes ordinary $direction rows and $delivery caller deliveries with Undo, nested=$nested', ({ direction, delivery, nested }) => {
    const old = schema('old', [
      direction === 'input'
        ? { ...input('mode', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } }
        : output('mode', 'BOOLEAN'),
    ])
    const target = schema(
      'target',
      direction === 'input'
        ? [
            {
              kind: 'choice',
              id: 'variant',
              required: true,
              shared: [],
              leader: '"active"',
              options: [{ key: 'active', rows: [input('image', 'IMAGE')] }],
            },
          ]
        : [],
    )
    const remote = schema('remote', [input('flag', 'BOOLEAN'), output('flag', 'BOOLEAN')])
    const from =
      delivery === 'tap'
        ? { node: 'instance', tap: 'mode' }
        : { node: direction === 'input' ? 'source' : 'instance', port: direction === 'input' ? 'flag' : 'mode' }
    const to = {
      node: direction === 'input' && delivery !== 'tap' ? 'instance' : 'source',
      port: direction === 'input' && delivery !== 'tap' ? 'mode' : 'flag',
    }
    const test = fixture(
      [old, target, remote],
      { old: 'old' },
      [],
      { boundary: { body: [{ kind: direction, id: 'mode', displayName: 'Mode', binds: { kind: 'port', node: 'old', port: 'mode' } }] } },
      {
        root: nested ? 'outer' : 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Caller',
            nextOrdinal: 0,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: { mode: true } },
              source: { id: 'source', type: 'remote', values: {} },
            },
            links: delivery === 'direct' || delivery === 'tap' ? { wire: { id: 'wire', from, to } } : {},
            nets: delivery === 'net' ? { wire: { id: 'wire', name: 'Flag', source: from, sinks: [to] } } : {},
            reroutes: {},
            ...(nested
              ? { boundary: { body: [{ kind: direction, id: 'forwarded', binds: { kind: 'port', node: 'instance', port: 'mode' } }] } }
              : {}),
          },
          ...(nested
            ? {
                outer: {
                  id: 'outer',
                  name: 'Outer caller',
                  nextOrdinal: 0,
                  nodes: { wrapper: { id: 'wrapper', type: '#parent', values: {} }, source: { id: 'source', type: 'remote', values: {} } },
                  links: {
                    outside: {
                      id: 'outside',
                      from: direction === 'input' ? { node: 'source', port: 'flag' } : { node: 'wrapper', port: 'forwarded' },
                      to: direction === 'input' ? { node: 'wrapper', port: 'forwarded' } : { node: 'source', port: 'flag' },
                    },
                  },
                  nets: {},
                  reroutes: {},
                },
              }
            : {}),
        },
      },
      { owner: { instancePath: nested ? ['wrapper' as never] : [], node: 'instance' as never }, plannerAvailable: true },
    )
    const plan = test.replace(['old'], target)
    expect(plan.losses).toEqual([])
    expect(plan.rowLosses).toEqual([
      { side: direction === 'input' ? 'inputs' : 'outputs', itemId: 'mode', label: 'Mode' },
      ...(nested
        ? [{ graphId: 'parent', side: direction === 'input' ? 'inputs' : 'outputs', itemId: 'forwarded', label: 'forwarded' }]
        : []),
    ])
    expect(plan.callerLosses).toHaveLength((delivery === 'value' ? 0 : 1) + (nested ? 1 : 0))
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([])
    expect(test.store.doc.graphs.parent!.nodes.instance!.values).toEqual({ mode: true })
    expect(test.store.doc.graphs.parent!.links).toEqual({})
    expect(test.store.doc.graphs.parent!.nets).toEqual(
      delivery === 'net' && direction === 'input' ? { wire: { id: 'wire', name: 'Flag', source: from, sinks: [] } } : {},
    )
    if (nested) {
      expect(test.store.doc.graphs.parent!.boundary!.body).toEqual([])
      expect(test.store.doc.graphs.outer!.links).toEqual({})
    }
    test.undo()
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    if (nested) expect(test.store.doc.graphs.outer).toEqual(test.document.graphs.outer)
  })

  it.each([false, true].flatMap((routed) => [false, true].map((widget) => ({ routed, widget }))))(
    'discloses a removed ancestor branch and cleans up unsupported taps, routed=$routed widget=$widget',
    ({ routed, widget }) => {
      const mode = { ...input('mode', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } }
      const old = schema('old', [mode, output('value', 'BOOLEAN')])
      const keeper = schema('keeper', [widget ? mode : input('mode', 'BOOLEAN')])
      const target = schema('target', [output('value', 'BOOLEAN')])
      const remote = schema('remote', [input('flag', 'BOOLEAN')])
      const test = fixture(
        [old, keeper, target, remote],
        { old: 'old' },
        [],
        {
          boundary: {
            body: [
              { kind: 'input', id: 'mode', promoted: true, binds: { kind: 'port', node: 'old', port: 'mode' } },
              { kind: 'output', id: 'published', binds: { kind: 'port', node: 'old', port: 'value' } },
            ],
          },
        },
        {
          root: 'top',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Parent',
              nextOrdinal: 0,
              nodes: { instance: { id: 'instance', type: '#g0', values: {} }, keeper: { id: 'keeper', type: 'keeper', values: {} } },
              links: routed ? { branch: { id: 'branch', from: { reroute: 'junction' }, to: { node: 'instance', port: 'mode' } } } : {},
              nets: {},
              reroutes: routed ? { junction: { id: 'junction' } } : {},
              boundary: {
                body: [
                  {
                    kind: 'input',
                    id: 'forwarded',
                    promoted: true,
                    binds: { kind: 'port', node: 'instance', port: 'mode', ...(routed ? { viaReroute: 'junction' } : {}) },
                    alsoBinds: [{ kind: 'port', node: 'keeper', port: 'mode' }],
                  },
                ],
              },
            },
            outer: {
              id: 'outer',
              name: 'Outer',
              nextOrdinal: 0,
              nodes: { wrapper: { id: 'wrapper', type: '#parent', values: {} }, sink: { id: 'sink', type: 'remote', values: {} } },
              links: { tap: { id: 'tap', from: { node: 'wrapper', tap: 'forwarded' }, to: { node: 'sink', port: 'flag' } } },
              nets: {},
              reroutes: {},
              boundary: { body: [{ kind: 'output', id: 'published', binds: { kind: 'widgetTap', node: 'wrapper', tap: 'forwarded' } }] },
            },
            top: {
              id: 'top',
              name: 'Top',
              nextOrdinal: 0,
              nodes: { outer: { id: 'outer', type: '#outer', values: {} }, sink: { id: 'sink', type: 'remote', values: {} } },
              links: { published: { id: 'published', from: { node: 'outer', port: 'published' }, to: { node: 'sink', port: 'flag' } } },
              nets: {},
              reroutes: {},
            },
          },
        },
      )
      expect(
        replacementSlotMappings(
          test.scene(test.store.doc),
          new Set(['old']),
          schema('#parent', []),
          test.store.doc.graphs.g0!,
          (type) => [old, keeper, target, remote].find((item) => item.type === type),
          test.store.doc, builtInWidgetLooks,
        ).stable,
      ).toBe(false)
      const plan = test.replace(['old'], target)
      expect(plan.rowLosses.map((row) => [row.graphId ?? 'g0', row.itemId])).toEqual([
        ['g0', 'mode'],
        ...(widget ? [] : [['outer', 'published']]),
      ])
      expect(plan.callerLosses).toHaveLength((widget ? 1 : 3) + (routed ? 1 : 0))
      expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
        { kind: 'output', id: 'published', binds: { kind: 'port', node: 'n100', port: 'value' } },
      ])
      expect(test.store.doc.graphs.parent!.boundary!.body).toEqual([
        { kind: 'input', id: 'forwarded', promoted: true, binds: { kind: 'port', node: 'keeper', port: 'mode' } },
      ])
      expect(test.store.doc.graphs.outer!.links).toEqual(widget ? test.document.graphs.outer!.links : {})
      expect(test.store.doc.graphs.top!.links).toEqual(widget ? test.document.graphs.top!.links : {})
      test.undo()
      for (const id of ['parent', 'outer', 'top']) expect(test.store.doc.graphs[id]).toEqual(test.document.graphs[id])
    },
  )

  it.each(['input', 'output'] as const)('removes incompatible exposed %s rows and every caller wire in one undo', (direction) => {
    const group: BodyRow = {
      kind: 'group',
      id: 'images',
      value: direction === 'input' ? input('image', 'IMAGE') : output('image', 'IMAGE'),
      keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
      grows: 'button',
      minMembers: 0,
    }
    const old = schema('old', [group])
    const target = schema('target', [])
    const remote = schema('remote', [input('in', 'IMAGE'), output('out', 'IMAGE')])
    const endpoint = { node: 'first', port: 'publicImages.image8' }
    const other = { node: 'remote', port: direction === 'input' ? 'out' : 'in' }
    const test = fixture(
      [old, target, remote],
      { old: 'old' },
      [],
      {
        nodes: { old: { id: 'old', type: 'old', values: { saved: 'old' }, dynamic: { images: { members: ['image7'], seq: 8 } } } },
        boundary: {
          body: [
            {
              kind: direction,
              id: 'publicImages',
              displayName: 'Public images',
              binds: { kind: 'construct', node: 'old', port: 'images' },
            },
          ],
        },
      },
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Two callers',
            nextOrdinal: 0,
            nodes: {
              first: { id: 'first', type: '#g0', values: {}, dynamic: { publicImages: { members: ['image8'], seq: 9 } } },
              second: { id: 'second', type: '#g0', values: {}, dynamic: { publicImages: { members: ['image8'], seq: 9 } } },
              remote: { id: 'remote', type: 'remote', values: {} },
              other: { id: 'other', type: 'remote', values: {} },
            },
            links: {
              direct: { id: 'direct', from: direction === 'input' ? other : endpoint, to: direction === 'input' ? endpoint : other },
            },
            nets: {
              empty: { id: 'empty', name: 'Unconnected image', source: direction === 'input' ? other : endpoint, sinks: [] },
              named: {
                id: 'named',
                name: 'Named image',
                source: direction === 'input' ? other : { ...endpoint, node: 'second' },
                sinks: [direction === 'input' ? { ...endpoint, node: 'second' } : { ...other, node: 'other' }],
              },
            },
            reroutes: {},
          },
        },
      },
    )
    const beforeParent = test.document.graphs.parent!
    const plan = test.replace(['old'], target)
    expect(plan.rowLosses).toHaveLength(1)
    expect(plan.callerLosses.map(({ wire }) => wire.netId ?? wire.id).sort()).toEqual(['direct', 'named'])
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([])
    expect(test.store.doc.graphs.parent!.links).toEqual({})
    if (direction === 'input') {
      expect(test.store.doc.graphs.parent!.nets.named!.sinks).toEqual([])
      expect(test.store.doc.graphs.parent!.nets.empty).toEqual(beforeParent.nets.empty)
    } else expect(test.store.doc.graphs.parent!.nets).toEqual({})
    test.undo()
    expect(test.store.doc.graphs.parent).toEqual(beforeParent)
  })

  it.each(
    (['input', 'output'] as const).flatMap((direction) =>
      [false, true].flatMap((constrained) =>
        (['direct', 'reroute', 'net', 'occurrence'] as const).map((transport) => ({ direction, constrained, transport })),
      ),
    ),
  )('respecializes a remote MatchType $direction through $transport, constrained=$constrained', ({ direction, constrained, transport }) => {
    const variable = { kind: 'variable' as const, templateId: 'T' }
    const remote = schema('remote', [
      { ...input('in', 'IMAGE'), type: variable },
      { kind: 'output', id: 'out', type: variable },
    ])
    const fixed = schema('fixed', [input('in', 'IMAGE'), output('out', 'IMAGE')])
    const old = schema('old', [direction === 'input' ? input('value', 'IMAGE') : output('value', 'IMAGE')])
    const target = schema('target', [direction === 'input' ? input('value', 'MASK') : output('value', 'MASK')])
    const crossing =
      direction === 'input' ? link('crossing', 'remote', 'out', 'old', 'value') : link('crossing', 'old', 'value', 'remote', 'in')
    const surviving =
      direction === 'input' ? link('surviving', 'fixed', 'out', 'remote', 'in') : link('surviving', 'remote', 'out', 'fixed', 'in')
    if (transport === 'occurrence') surviving.id = 'images:0'
    const resolve = (type: string) => [remote, fixed, old, target].find((item) => item.type === type)
    const links =
      transport === 'direct'
        ? [crossing]
        : transport === 'net' || transport === 'occurrence'
          ? []
          : [
              { id: 'head', from: crossing.from, to: { reroute: 'r1' } },
              { id: 'tail', from: { reroute: 'r1' }, to: crossing.to },
            ]
    const test = fixture(
      [remote, fixed, old, target],
      { remote: 'remote', fixed: 'fixed', old: 'old', ...(transport === 'occurrence' ? { netSink: 'fixed' } : {}) },
      [...links, ...(constrained ? [surviving] : [])],
      transport === 'net'
        ? { nets: { crossing: { id: 'crossing', name: 'Crossing', source: crossing.from, sinks: [crossing.to] } } }
        : transport === 'reroute'
          ? { reroutes: { r1: { id: 'r1' } } }
          : transport === 'occurrence'
            ? {
                nets: {
                  images: {
                    id: 'images',
                    name: 'Images',
                    source: { node: 'fixed', port: 'out' },
                    sinks: [{ node: 'netSink', port: 'in' }],
                  },
                },
              }
            : {},
      transport === 'occurrence'
        ? {
            root: 'parent',
            graphs: {
              parent: {
                id: 'parent',
                name: 'Parent',
                nextOrdinal: 0,
                nodes: { instance: { id: 'instance', type: '#g0', values: {} } },
                links: {},
                nets: {},
                reroutes: {},
              },
            },
            occurrenceTopologies: {
              instance: {
                owner: { instancePath: [], node: 'instance' },
                bodyGraph: 'g0',
                nextOrdinal: 0,
                links: {
                  crossing: {
                    id: 'crossing',
                    from: { kind: 'body', endpoint: crossing.from },
                    to: { kind: 'body', endpoint: crossing.to },
                  },
                },
              },
            },
          }
        : {},
      transport === 'occurrence' ? { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true } : undefined,
    )
    const before = test
      .scene(test.document)
      .links.find((wire) =>
        direction === 'input' ? wire.to.kind === 'port' && wire.to.node === 'old' : wire.from.kind === 'port' && wire.from.node === 'old',
      )!
    expect(direction === 'input' ? before.fromType : before.toType).toEqual({ kind: 'concrete', name: 'IMAGE' })
    const plan = test.replace(['old'], target)
    if (transport === 'occurrence') expect(plan.losses).toHaveLength(constrained ? 1 : 0)
    else expect(plan.losses.map((wire) => wire.id)).toEqual(constrained ? [before.id] : [])
    const after = test.store.doc.graphs.g0!
    const end = { node: 'n100', port: 'value' }
    if (transport === 'occurrence') {
      expect(test.store.doc.occurrenceTopologies!.instance!.links.crossing).toEqual(
        constrained
          ? undefined
          : {
              id: 'crossing',
              from: { kind: 'body', endpoint: direction === 'output' ? end : crossing.from },
              to: { kind: 'body', endpoint: direction === 'input' ? end : crossing.to },
            },
      )
    } else if (transport === 'net') {
      if (direction === 'input') expect(after.nets.crossing!.sinks).toEqual(constrained ? [] : [end])
      else
        expect(after.nets.crossing).toEqual(
          constrained ? undefined : { id: 'crossing', name: 'Crossing', source: end, sinks: [crossing.to] },
        )
    } else {
      const local = links.find((wire) => wire.id === before.id)!
      expect(after.links[before.id]).toEqual(constrained ? undefined : { ...local, [direction === 'input' ? 'to' : 'from']: end })
    }
    expect(after.links[surviving.id]).toEqual(constrained ? surviving : undefined)
    const solved =
      transport === 'occurrence'
        ? solveOccurrenceTypes(test.store.doc, resolve, 'g0', ['instance' as never])!
        : solveGraphTypes(after, resolve)
    expect(solved.resolutionOf(after.nodes.remote!.id, 'T')).toEqual({ kind: 'resolved', name: constrained ? 'IMAGE' : 'MASK' })
    expect([...solved.linkVerdicts.values()]).not.toContain('mismatch')
    test.undo()
  })

  it.each(
    (['input', 'output'] as const).flatMap((direction) =>
      [false, true].flatMap((lossy) => [false, true].map((net) => ({ direction, lossy, net }))),
    ),
  )('replaces occurrence-owned $direction endpoints across uses with one undo, lossy=$lossy, net=$net', ({ direction, lossy, net }) => {
    const source = schema('source', [output('image', 'IMAGE')])
    const old = schema('old', [input('image', 'IMAGE'), input('detail', 'IMAGE'), output('image', 'IMAGE')])
    const target = schema('target', [
      input('picture', 'IMAGE'),
      ...(direction === 'input' ? [input('detail', lossy ? 'MASK' : 'IMAGE')] : []),
      output('picture', direction === 'output' && lossy ? 'MASK' : 'IMAGE'),
    ])
    const local = {
      id: 'local',
      from: { kind: 'body', endpoint: direction === 'input' ? { node: 'source', port: 'image' } : { node: 'old', port: 'image' } },
      to: { kind: 'body', endpoint: direction === 'input' ? { node: 'old', port: 'detail' } : { node: 'sink', port: 'image' } },
    }
    const test = fixture(
      [source, old, target],
      { source: 'source', old: 'old', sink: 'old' },
      [...(net ? [] : [link('incoming', 'source', 'image', 'old', 'image')]), link('sharedOutput', 'old', 'image', 'sink', 'image')],
      net
        ? {
            nets: {
              incoming: {
                id: 'incoming',
                name: 'Image',
                source: { node: 'source', port: 'image' },
                sinks: [{ node: 'old', port: 'image' }],
              },
            },
          }
        : {},
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Parent',
            nextOrdinal: 0,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: {} },
              second: { id: 'second', type: '#g0', values: {} },
              unrelated: { id: 'unrelated', type: '#other', values: {} },
            },
            links: {},
            nets: {},
            reroutes: {},
          },
          other: {
            id: 'other',
            name: 'Unrelated',
            nextOrdinal: 0,
            nodes: {
              old: { id: 'old', type: 'old', values: {} },
              sink: { id: 'sink', type: 'old', values: {} },
              source: { id: 'source', type: 'source', values: {} },
            },
            links: {},
            nets: {},
            reroutes: {},
          },
        },
        occurrenceTopologies: {
          instance: {
            owner: { instancePath: [], node: 'instance' },
            bodyGraph: 'g0',
            suppressedDeliveries: [
              { kind: 'link', linkId: 'sharedOutput' },
              ...(net ? [{ kind: 'netSink', netId: 'incoming', to: { node: 'old', port: 'image' } }] : []),
            ],
            links: { local },
            nextOrdinal: 1,
          },
          second: {
            owner: { instancePath: [], node: 'second' },
            bodyGraph: 'g0',
            nextOrdinal: 1,
            suppressedDeliveries: [
              { kind: 'link', linkId: 'sharedOutput' },
              ...(net ? [{ kind: 'netSink', netId: 'incoming', to: { node: 'old', port: 'image' } }] : []),
            ],
            links: { local },
          },
          unrelated: { owner: { instancePath: [], node: 'unrelated' }, bodyGraph: 'other', nextOrdinal: 1, links: { local } },
        },
      },
      { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
    )
    const plan = test.replace(['old'], target)
    expect(plan.losses).toHaveLength(lossy ? (direction === 'input' ? 2 : 3) : 0)
    if (net) {
      expect(test.store.doc.graphs.g0!.nets.incoming!.sinks).toEqual([{ node: 'n100', port: 'picture' }])
      for (const key of ['instance', 'second'])
        expect(test.store.doc.occurrenceTopologies![key]!.suppressedDeliveries).toContainEqual({
          kind: 'netSink',
          netId: 'incoming',
          to: { node: 'n100', port: 'picture' },
        })
      expect(test.scene(test.store.doc).links.some((wire) => wire.netId === 'incoming')).toBe(false)
    } else expect(test.store.doc.graphs.g0!.links.incoming!.to).toEqual({ node: 'n100', port: 'picture' })
    if (direction === 'output' && lossy) expect(test.store.doc.graphs.g0!.links.sharedOutput).toBeUndefined()
    else expect(test.store.doc.graphs.g0!.links.sharedOutput!.from).toEqual({ node: 'n100', port: 'picture' })
    for (const key of ['instance', 'second']) {
      expect(test.store.doc.occurrenceTopologies![key]!.links).toEqual(
        lossy
          ? {}
          : {
              local: {
                ...test.document.occurrenceTopologies![key]!.links.local,
                [direction === 'input' ? 'to' : 'from']: {
                  kind: 'body',
                  endpoint: { node: 'n100', port: direction === 'input' ? 'detail' : 'picture' },
                },
              },
            },
      )
    }
    expect(test.store.doc.occurrenceTopologies!.unrelated).toEqual(test.document.occurrenceTopologies!.unrelated)
    test.undo()
    expect(test.store.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
    const variable = { kind: 'variable' as const, templateId: 'T' }
    const correlated = schema('correlated', [
      { ...input('picture', 'IMAGE'), type: variable },
      { ...output('picture', 'IMAGE'), type: variable },
    ])
    expect(test.replace(['old'], correlated).losses).toHaveLength(direction === 'input' ? 2 : 0)
    const resolve = (type: string) => [source, old, target, correlated].find((item) => item.type === type)
    for (const node of ['instance', 'second']) {
      const solved = solveOccurrenceTypes(test.store.doc, resolve, 'g0', [node as never])!
      expect(solved.resolutionOf('n101' as never, 'T')).toEqual(
        net && direction === 'input' ? { kind: 'unconstrained' } : { kind: 'resolved', name: 'IMAGE' },
      )
      expect([...solved.linkVerdicts.values()]).not.toContain('mismatch')
    }
    test.undo()
    if (direction === 'output' && !lossy) {
      const replay = new DocumentStore(test.document, coreCommandRegistry(), 200, undefined, () => ({ kind: 'shared-replay' }))
      const selection = new Set(['old'])
      const outcome = replay.dispatch({
        ...replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n0-peer', { x: 80, y: 130 }, plan)!,
        actor: 'peer',
      })
      expect(outcome.ok ? [] : outcome.diagnostics).toEqual([])
      expect(replay.doc.occurrenceTopologies!.second!.links.local!.from).toEqual({
        kind: 'body',
        endpoint: { node: 'n0-peer', port: 'picture' },
      })
      expect(replay.undo()).toBe(true)
      expect(replay.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
    }
  })

  it.each(['same use', 'separate uses', 'suppressed net'] as const)('solves correlated replacement pins in %s', (mode) => {
    const variable = { kind: 'variable' as const, templateId: 'T' }
    const old = schema('old', [input('image', 'IMAGE'), output('mask', 'MASK')])
    const source = schema('source', [output('image', 'IMAGE')])
    const sink = schema('sink', [input('mask', 'MASK')])
    const target = schema('target', [
      { ...input('value', 'IMAGE'), type: variable },
      { ...output('value', 'MASK'), type: variable },
    ])
    const local = (id: string, from: { node: string; port: string }, to: { node: string; port: string }) => ({
      id,
      from: { kind: 'body', endpoint: from },
      to: { kind: 'body', endpoint: to },
    })
    const incoming = local('incoming', { node: 'source', port: 'image' }, { node: 'old', port: 'image' })
    const outgoing = local('outgoing', { node: 'old', port: 'mask' }, { node: 'sink', port: 'mask' })
    const test = fixture(
      [old, source, sink, target],
      { old: 'old', source: 'source', sink: 'sink' },
      [],
      mode === 'suppressed net'
        ? { nets: { images: { id: 'images', name: 'Images', source: incoming.from.endpoint, sinks: [incoming.to.endpoint] } } }
        : {},
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Parent',
            nextOrdinal: 0,
            nodes: { a: { id: 'a', type: '#g0', values: {} }, b: { id: 'b', type: '#g0', values: {} } },
            links: {},
            nets: {},
            reroutes: {},
          },
        },
        occurrenceTopologies: {
          a: {
            owner: { instancePath: [], node: 'a' },
            bodyGraph: 'g0',
            nextOrdinal: 0,
            links: mode === 'same use' ? { incoming, outgoing } : mode === 'suppressed net' ? { outgoing } : { incoming },
            ...(mode === 'suppressed net'
              ? { suppressedDeliveries: [{ kind: 'netSink', netId: 'images', to: incoming.to.endpoint }] }
              : {}),
          },
          ...(mode === 'same use'
            ? {}
            : {
                b: {
                  owner: { instancePath: [], node: 'b' },
                  bodyGraph: 'g0',
                  nextOrdinal: 0,
                  links: mode === 'separate uses' ? { outgoing } : {},
                  ...(mode === 'suppressed net'
                    ? { suppressedDeliveries: [{ kind: 'netSink', netId: 'images', to: incoming.to.endpoint }] }
                    : {}),
                },
              }),
        },
      },
      { owner: { instancePath: [], node: 'a' as never }, plannerAvailable: true },
    )
    const plan = test.replace(['old'], target)
    expect(plan.losses).toHaveLength(mode === 'same use' ? 1 : 0)
    const resolve = (type: string) => [old, source, sink, target].find((item) => item.type === type)
    for (const node of ['a', 'b']) {
      const solved = solveOccurrenceTypes(test.store.doc, resolve, 'g0', [node as never])!
      expect([...solved.linkVerdicts.values()]).not.toContain('mismatch')
      if (node === 'a' || mode === 'separate uses')
        expect(solved.resolutionOf('n100' as never, 'T')).toEqual({
          kind: 'resolved',
          name: node === 'b' || mode === 'suppressed net' ? 'MASK' : 'IMAGE',
        })
    }
    if (mode === 'same use') expect(test.store.doc.occurrenceTopologies!.a!.links.outgoing).toBeUndefined()
    else
      expect(test.store.doc.occurrenceTopologies![mode === 'separate uses' ? 'b' : 'a']!.links.outgoing!.from).toEqual({
        kind: 'body',
        endpoint: { node: 'n100', port: 'value' },
      })
    test.undo()
    expect(test.store.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
  })

  it.each([false, true].flatMap((occurrence) => [false, true].map((empty) => ({ occurrence, empty }))))(
    'rematches a remote choice after removing its trigger, occurrence=$occurrence empty=$empty',
    ({ occurrence, empty }) => {
      const first = schema('first', [...(empty ? [input('mode', 'BOOLEAN')] : []), output('out', 'IMAGE')])
      const second = schema('second', [input('in', 'IMAGE')])
      const target = schema('target', empty ? [] : [input('in', 'IMAGE'), output('out', 'MASK')])
      const remote = schema('remote', [
      input('trigger', 'IMAGE'),
      {
        kind: 'choice',
        id: 'mode',
        required: true,
        shared: [],
        leader: '"wired" if linked(trigger) else "plain"',
        options: [
          { key: 'plain', rows: [output('idle', 'IMAGE')] },
          { key: 'wired', rows: [output('active', 'IMAGE')] },
        ],
      },
    ])
      const test = fixture(
      [first, second, remote, target],
      { first: 'first', second: 'second', remote: 'remote' },
      occurrence ? [] : [link('trigger', 'first', 'out', 'remote', 'trigger'), link('active', 'remote', 'mode.active', 'second', 'in')],
      empty ? { boundary: { body: [{ kind: 'input', id: 'mode', binds: { kind: 'port', node: 'first', port: 'mode' } }] } } : {},
      occurrence ? {
        view: { graphs: {} },
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Parent',
            nextOrdinal: 0,
            nodes: { a: { id: 'a', type: '#g0', values: {} } },
            links: {},
            nets: {},
            reroutes: {},
          },
        },
        occurrenceTopologies: {
          a: {
            owner: { instancePath: [], node: 'a' },
            bodyGraph: 'g0',
            nextOrdinal: 0,
            links: Object.fromEntries(
              [link('trigger', 'first', 'out', 'remote', 'trigger'), link('active', 'remote', 'mode.active', 'second', 'in')].map(
                (wire) => [wire.id, { id: wire.id, from: { kind: 'body', endpoint: wire.from }, to: { kind: 'body', endpoint: wire.to } }],
              ),
            ),
          },
        },
      } : { view: { graphs: {} } },
      occurrence ? { owner: { instancePath: [], node: 'a' as never }, plannerAvailable: true } : undefined,
    )
      const resolve = (type: string) => [first, second, remote, target].find((item) => item.type === type)
      expect(occurrence ? solveOccurrenceTypes(test.document, resolve, 'g0', ['a' as never])!.diagnostics :
      solveGraphTypes(test.document.graphs.g0!, resolve, { promoteGhosts: false }).diagnostics).toEqual([])
      const selection = new Set(empty ? ['first'] : ['first', 'second'])
      const plan = replacementSlotMappings(test.scene(test.document), selection, target, test.document.graphs.g0!, resolve, test.document, builtInWidgetLooks)
      const invocation = replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n100', { x: 80, y: 130 }, plan)
      expect(invocation).toBeDefined()
      const result = test.store.dispatch(invocation!)
      expect(result.ok ? [] : result.diagnostics).toEqual([])
      if (occurrence) {
        const topology = test.store.doc.occurrenceTopologies!.a!
        expect(topology.links.trigger).toBeUndefined()
        expect(topology.links.active!.from).toEqual({
          kind: 'body',
          endpoint: { node: 'remote', port: 'mode.idle' },
        })
        expect(solveOccurrenceTypes(test.store.doc, resolve, 'g0', ['a' as never])!.diagnostics).toEqual([])
      } else {
        expect(test.store.doc.graphs.g0!.links.trigger).toBeUndefined()
        expect(test.store.doc.graphs.g0!.links.active).toEqual(link('active', 'remote', 'mode.idle', empty ? 'second' : 'n100', 'in'))
        expect(solveGraphTypes(test.store.doc.graphs.g0!, resolve, { promoteGhosts: false }).diagnostics).toEqual([])
      }
      test.undo()
      expect(test.store.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
      expect(test.store.canUndo).toBe(false)
    },
  )

  it.each(['fanout-direct', 'fanout-net', 'fanout-routed', 'none-routed', 'swap-direct', 'swap-net', 'occurrence-direct', 'occurrence-routed',
    'list-direct', 'list-net', 'list-routed', 'occurrence-list-routed'])(
    'preserves each accepting delivery when remote ports change, %s', (mode) => {
      const swap = mode.startsWith('swap')
      const net = mode.endsWith('net')
      const routed = mode.endsWith('routed')
      const none = mode.startsWith('none')
      const occurrence = mode.startsWith('occurrence')
      const list = mode.includes('list')
      const old = schema('old', [output('trigger', 'BOOLEAN')])
      const target = schema('target', [])
      const remote = schema('remote', [input('trigger', 'BOOLEAN'), {
        kind: 'choice', id: 'mode', required: true, shared: [], leader: '"on" if linked(trigger) else "off"', options: [
          { key: 'on', rows: swap ? [input('main', 'IMAGE'), input('detail', 'MASK')] :
            [{ ...output('value', 'IMAGE'), type: { kind: 'wildcard' } }] },
          { key: 'off', rows: swap ? [input('main', 'MASK'), input('detail', 'IMAGE')] :
            [{ ...output('next', 'IMAGE'), ...(list ? { type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } as const } : {}) }] },
        ],
      }])
      const schemas = [old, target, remote, schema('image', [{ ...input('in', 'IMAGE'), ...(list ? { acceptsList: true as const } : {}) }, output('out', 'IMAGE')]),
        schema('mask', [input('in', 'MASK'), output('out', 'MASK')])]
      const deliveries = swap ? [link('good', 'image', 'out', 'remote', 'mode.main'), link('bad', 'mask', 'out', 'remote', 'mode.detail')] :
        [...(none ? [] : [link('good', 'remote', 'mode.value', 'image', 'in')]), link('bad', 'remote', 'mode.value', 'mask', 'in')]
      const routedLinks = [
        { id: 'head', from: { node: 'remote', port: 'mode.value' }, to: { reroute: 'r' } },
        ...deliveries.map((wire) => ({ ...wire, from: { reroute: 'r' } })),
      ]
      const wires = [
        link('trigger', 'old', 'trigger', 'remote', 'trigger'), ...(net ? [] : routed ? routedLinks : deliveries),
      ]
      const test = fixture(schemas, { old: 'old', remote: 'remote', image: 'image', mask: 'mask' }, occurrence ? [] : wires, {
        ...(routed ? { reroutes: { r: { id: 'r' } } } : {}),
        ...(net ? { nets: swap ? Object.fromEntries(deliveries.map((wire) => [wire.id,
          { id: wire.id, name: wire.id, source: wire.from, sinks: [wire.to] }])) :
          { fan: { id: 'fan', name: 'fan', source: deliveries[0]!.from, sinks: deliveries.map((wire) => wire.to) } } } : {}),
      }, occurrence ? {
        root: 'parent',
        graphs: { parent: { id: 'parent', name: 'Parent', nextOrdinal: 0,
          nodes: { a: { id: 'a', type: '#g0', values: {} } }, links: {}, nets: {}, reroutes: {} } },
        occurrenceTopologies: { a: { owner: { instancePath: [], node: 'a' }, bodyGraph: 'g0', nextOrdinal: 0,
          links: Object.fromEntries(wires.map((wire) => [wire.id, { id: wire.id,
            from: { kind: 'body', endpoint: wire.from }, to: { kind: 'body', endpoint: wire.to } }])) } },
      } : {}, occurrence ? { owner: { instancePath: [], node: 'a' as never }, plannerAvailable: true } : undefined)
      const plan = test.replace(['old'], target)
      expect(plan.callerLosses.map((loss) => loss.wire.effectiveIdentity?.kind === 'occurrence' ?
        loss.wire.effectiveIdentity.linkId : loss.wire.id)).toEqual(swap ? [] : [none ? 'head' : net ? 'fan:1' : 'bad'])
      const actual = test.store.doc.graphs.g0!
      const retained = occurrence ? Object.values(test.store.doc.occurrenceTopologies!.a!.links).map((wire) => ({
        from: wire.from.kind === 'body' ? wire.from.endpoint : undefined,
        to: wire.to.kind === 'body' ? wire.to.endpoint : undefined,
      })) : net ? Object.values(actual.nets).flatMap((item) => item.sinks.map((to) => ({ from: item.source, to }))) :
        Object.values(actual.links).map(({ from, to }) => ({ from, to }))
      expect(retained).toEqual(swap ? [
        { from: { node: 'image', port: 'out' }, to: { node: 'remote', port: 'mode.detail' } },
        { from: { node: 'mask', port: 'out' }, to: { node: 'remote', port: 'mode.main' } },
      ] : none ? [{ from: { reroute: 'r' }, to: { node: 'mask', port: 'in' } }] : routed ? [
        { from: { node: 'remote', port: 'mode.next' }, to: { reroute: 'r' } },
        { from: { reroute: 'r' }, to: { node: 'image', port: 'in' } },
      ] : [{ from: { node: 'remote', port: 'mode.next' }, to: { node: 'image', port: 'in' } }])
      expect(solveGraphTypes(actual, (type) => schemas.find((item) => item.type === type), { promoteGhosts: false }).diagnostics).toEqual([])
      test.undo()
      expect(test.store.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
    },
  )

  it.each((['some', 'none', 'all'] as const).flatMap((survivors) =>
    (['input', 'output'] as const).flatMap((direction) => [false, true].map((net) => ({ survivors, direction, net })))))
  ('keeps matching remote choice deliveries and reports only missing ones, $survivors $direction net=$net', ({ survivors, direction, net }) => {
    const old = schema('old', [output('trigger', 'BOOLEAN')])
    const target = schema('target', [])
    const sink = schema('sink', [direction === 'input' ? output('out', 'IMAGE') : input('in', 'IMAGE')])
    const pin = direction === 'input' ? input : output
    const remote = schema('remote', [
      input('trigger', 'BOOLEAN'),
      { kind: 'choice', id: 'mode', required: true, shared: [], leader: '"on" if linked(trigger) else "off"', options: [
        { key: 'on', rows: [pin('main', 'IMAGE'), pin('detail', 'IMAGE')] },
        { key: 'off', rows: survivors === 'none' ? [pin('latent', 'LATENT')] :
          [pin('main', 'IMAGE'), ...(survivors === 'all' ? [pin('extra', 'IMAGE')] : [])] },
      ] },
    ])
    const delivery = (id: string, port: string, external: string) => direction === 'output'
      ? link(id, 'remote', `mode.${port}`, external, 'in') : link(id, external, 'out', 'remote', `mode.${port}`)
    const deliveries = [delivery('main', 'main', 'a'), delivery('detail', 'detail', 'b')]
    const test = fixture([old, target, sink, remote], { old: 'old', remote: 'remote', a: 'sink', b: 'sink' }, [
      link('trigger', 'old', 'trigger', 'remote', 'trigger'),
      ...(net ? [] : deliveries),
    ], net ? { nets: Object.fromEntries(deliveries.map((wire) => [wire.id, {
      id: wire.id, name: wire.id, source: wire.from, sinks: [wire.to],
    }])) } : {})
    const plan = test.replace(['old'], target)
    expect(plan.losses.map((wire) => wire.id)).toEqual(['trigger'])
    expect(plan.callerLosses.map((loss) => loss.wire.id).sort()).toEqual(
      (survivors === 'all' ? [] : survivors === 'some' ? ['detail'] : ['detail', 'main']).map((id) => net ? `${id}:0` : id))
    const expected = [
      ...(survivors === 'none' ? [] : [delivery('main', 'main', 'a')]),
      ...(survivors === 'all' ? [delivery('detail', 'extra', 'b')] : []),
    ]
    const actual = test.store.doc.graphs.g0!
    expect(net ? Object.values(actual.nets).flatMap((net) => net.sinks.map((to) => ({ id: net.id, from: net.source, to }))) :
      Object.values(actual.links)).toEqual(expected)
    const resolve = (type: string) => [old, target, sink, remote].find((item) => item.type === type)
    expect(solveGraphTypes(test.store.doc.graphs.g0!, resolve, { promoteGhosts: false }).diagnostics).toEqual([])
    test.undo()
  })

  it.each([false, true].flatMap((net) => [false, true].map((preexisting) => ({ net, preexisting }))))(
    'does not introduce a caller choice mismatch after dropping its trigger, net=$net, preexisting=$preexisting',
    ({ net, preexisting }) => {
      const old = schema('old', [output('trigger', 'BOOLEAN')])
      const target = schema('target', [output('value', 'IMAGE')])
      const consumer = schema('consumer', [
        { ...input('trigger', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } },
        {
          kind: 'choice',
          id: 'mode',
          required: true,
          shared: [],
          leader: '"on" if linked(trigger) else "off"',
          options: [
            { key: 'on', rows: [output('out', preexisting ? 'IMAGE' : 'MASK')] },
            { key: 'off', rows: [output('out', 'IMAGE')] },
          ],
        },
      ])
      const sink = schema('sink', [input('value', 'MASK')])
      const surviving = link('surviving', 'consumer', 'mode.out', 'sink', 'value')
      const test = fixture(
        [old, target, consumer, sink],
        { old: 'old' },
        [],
        { boundary: { body: [{ kind: 'output', id: 'trigger', binds: { kind: 'port', node: 'old', port: 'trigger' } }] } },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Caller',
              nextOrdinal: 0,
              nodes: {
                instance: { id: 'instance', type: '#g0', values: {} },
                consumer: { id: 'consumer', type: 'consumer', values: {} },
                sink: { id: 'sink', type: 'sink', values: {} },
              },
              links: { trigger: link('trigger', 'instance', 'trigger', 'consumer', 'trigger'), ...(!net ? { surviving } : {}) },
              nets: net ? { surviving: { id: 'surviving', name: 'Surviving', source: surviving.from, sinks: [surviving.to] } } : {},
              reroutes: {},
            },
          },
        },
        { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
      )
      const resolve = (type: string) => [old, target, consumer, sink].find((item) => item.type === type)
      const original = solveGraphTypes(test.document.graphs.parent!, documentResolver(test.document, resolve))
      expect([...original.linkVerdicts.values(), ...original.netSinkVerdicts.values()].includes('mismatch')).toBe(preexisting)
      const plan = replacementSlotMappings(
        test.scene(test.document),
        new Set(['old']),
        target,
        test.document.graphs.g0!,
        resolve,
        test.document, builtInWidgetLooks,
      )
      const invocation = replacementSelectionInvocation(test.document.graphs.g0!, new Set(['old']), target, 'n100', { x: 0, y: 0 }, plan)
      expect(invocation).toBeDefined()
      expect(test.store.dispatch(invocation!).ok).toBe(true)
      expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([])
      expect(test.store.doc.graphs.parent!.links.trigger).toBeUndefined()
      expect(test.store.doc.graphs.parent!.nodes).toEqual(test.document.graphs.parent!.nodes)
      expect(plan.callerLosses.some((loss) => loss.wire.id === (net ? 'surviving:0' : 'surviving'))).toBe(!preexisting)
      if (net) expect(test.store.doc.graphs.parent!.nets.surviving !== undefined).toBe(preexisting)
      else expect(test.store.doc.graphs.parent!.links.surviving !== undefined).toBe(preexisting)
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
      expect(test.store.canUndo).toBe(false)
    },
  )

  it.each(['missing', 'boolean', 'list-accepted', 'list-refused', 'catalog-accepted', 'catalog-refused'])(
    'keeps exposed input bindings only on compatible replacement pins, %s',
    (variant) => {
      const list = variant.startsWith('list-')
      const catalog = variant.startsWith('catalog-')
      const previous = input('mode', 'BOOLEAN')
      const old = schema('old', [list ? { ...previous, type: { kind: 'list', element: previous.type } } : previous])
      const alternative = {
        ...input('flag', catalog ? 'FLAG' : 'BOOLEAN'),
        ...(variant === 'list-accepted' ? { acceptsList: true as const } : {}),
      }
      const target = schema('target', [
        {
          kind: 'choice',
          id: 'variant',
          required: true,
          shared: [],
          leader: '"active"',
          options: [{ key: 'active', rows: [input('image', 'IMAGE'), ...(variant === 'missing' ? [] : [alternative])] }],
        },
      ])
      const test = fixture(
        [old, target],
        { old: 'old' },
        [],
        { boundary: { body: [{ kind: 'input', id: 'mode', binds: { kind: 'port', node: 'old', port: 'mode' } }] } },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Caller',
              nextOrdinal: 0,
              nodes: { instance: { id: 'instance', type: '#g0', values: { mode: true } } },
              links: {},
              nets: {},
              reroutes: {},
            },
          },
        },
        { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
      )
      const resolve = Object.assign(
        (type: string) => [old, target].find((item) => item.type === type),
        catalog
          ? {
              typeAcceptance: () => ({
                atoms: { FLAG: variant === 'catalog-accepted' ? ['BOOLEAN'] : [] },
                assetDecoders: [],
                batchMerges: [],
              }),
            }
          : {},
      )
      const selection = new Set(['old'])
      const plan = replacementSlotMappings(test.scene(test.document), selection, target, test.document.graphs.g0!, resolve, test.document, builtInWidgetLooks)
      const invocation = replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n100', { x: 80, y: 130 }, plan)
      expect(invocation).toBeDefined()
      expect(test.store.dispatch(invocation!).ok).toBe(true)
      expect(test.store.doc.graphs.g0!.boundary!.body).toEqual(
        ['boolean', 'list-accepted', 'catalog-accepted'].includes(variant)
          ? [{ kind: 'input', id: 'mode', binds: { kind: 'port', node: 'n100', port: 'variant.flag' } }]
          : [],
      )
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
      test.undo()
    },
  )

  it.each(
    [false, true].flatMap((conflict) =>
      ['output', 'tap', 'driven-tap', 'nested-tap', 'generic-tap', 'allowlist-tap'].map((producer) => ({ conflict, producer })),
    ),
  )('checks projected parent input constraints during replacement, conflict=$conflict producer=$producer', ({ conflict, producer }) => {
    const nested = producer === 'nested-tap' || producer === 'generic-tap' || producer === 'allowlist-tap'
    const variable = { kind: 'variable', templateId: 'T' } as const
    const old = schema('old', [{ ...input('in', 'BOOLEAN'), type: { kind: 'wildcard' } }, output('out', 'BOOLEAN')])
    const target = schema('target', [
      { ...input('in', 'BOOLEAN'), type: variable },
      { ...output('out', 'BOOLEAN'), type: variable },
    ])
    const type = conflict ? 'STRING' : 'BOOLEAN'
    const sourceVariable = {
      ...variable,
      ...(producer === 'allowlist-tap' ? { allowedTypes: [{ kind: 'concrete' as const, name: type }] } : {}),
    }
    const source = schema('source', [
      {
        ...input('flag', type),
        ...(producer === 'driven-tap' || producer === 'nested-tap' ? { type: { kind: 'wildcard' as const } } : {}),
        ...(producer === 'generic-tap' || producer === 'allowlist-tap' ? { type: sourceVariable } : {}),
        widget: { widgetType: type, options: {}, default: conflict ? 'text' : false },
      },
      { ...output('value', type), ...(producer === 'generic-tap' || producer === 'allowlist-tap' ? { type: sourceVariable } : {}) },
    ])
    const sink = schema('sink', [input('value', 'BOOLEAN')])
    const sourceSink = schema('sourceSink', [input('value', type)])
    const rootSource = schema('rootSource', [{ ...output('value', type), type: variable }])
    const test = fixture(
      [old, target, source, sink, sourceSink, rootSource],
      { old: 'old', sink: 'sink' },
      [link('outgoing', 'old', 'out', 'sink', 'value')],
      { boundary: { body: [{ kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'old', port: 'in' } }] } },
      {
        root: nested ? 'root' : 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Parent',
            nextOrdinal: 0,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: {} },
              source: { id: 'source', type: 'source', values: { flag: conflict ? 'text' : true } },
              driver: { id: 'driver', type: 'source', values: {} },
              ...(producer === 'generic-tap' ? { consumer: { id: 'consumer', type: 'sourceSink', values: {} } } : {}),
            },
            links: {
              incoming: {
                id: 'incoming',
                from: producer === 'output' ? { node: 'source', port: 'value' } : { node: 'source', tap: 'flag' },
                to: { node: 'instance', port: 'incoming' },
              },
              ...(producer === 'driven-tap' ? { feed: link('feed', 'driver', 'value', 'source', 'flag') } : {}),
              ...(producer === 'generic-tap' ? { constrain: link('constrain', 'source', 'value', 'consumer', 'value') } : {}),
            },
            nets: {},
            reroutes: {},
            ...(nested
              ? { boundary: { body: [{ kind: 'input', id: 'feed', binds: { kind: 'port', node: 'source', port: 'flag' } }] } }
              : {}),
          },
          ...(nested
            ? {
                root: {
                  id: 'root',
                  name: 'Root',
                  nextOrdinal: 0,
                  nodes: {
                    outer: { id: 'outer', type: '#parent', values: {} },
                    driver: { id: 'driver', type: producer === 'allowlist-tap' ? 'rootSource' : 'source', values: {} },
                  },
                  links: { feed: link('feed', 'driver', 'value', 'outer', 'feed') },
                  nets: {},
                  reroutes: {},
                },
              }
            : {}),
        },
      },
      { owner: { instancePath: nested ? ['outer' as never] : [], node: 'instance' as never }, plannerAvailable: true },
    )
    const plan = test.replace(['old'], target)
    expect(plan.losses).toHaveLength(conflict ? 1 : 0)
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
      { kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'n100', port: 'in' } },
    ])
    expect(test.store.doc.graphs.g0!.links.outgoing).toEqual(conflict ? undefined : link('outgoing', 'n100', 'out', 'sink', 'value'))
    const resolve = (type: string) => [old, target, source, sink, sourceSink, rootSource].find((item) => item.type === type)
    const solved = solveOccurrenceTypes(test.store.doc, resolve, 'g0', [...(nested ? ['outer' as never] : []), 'instance' as never])!
    expect([...solved.linkVerdicts.values()]).not.toContain('mismatch')
    expect(solved.portTypeOf('n100' as never, 'input', 'in')).toEqual(
      producer === 'allowlist-tap' && conflict ? variable : { kind: 'concrete', name: type },
    )
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    test.undo()
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
  })

  it.each(['tuple', 'record', 'concrete'] as const)(
    'removes incompatible projected %s inputs and their caller wires with one Undo',
    (kind) => {
      const image = { kind: 'concrete', name: 'IMAGE' } as const
      const mask = { kind: 'concrete', name: 'MASK' } as const
      const incoming =
        kind === 'tuple'
          ? ({ kind: 'tuple', elements: [image] } as const)
          : kind === 'record'
            ? ({ kind: 'record', name: 'Value', fields: [{ id: 'image', name: 'image', type: image, optional: false }] } as const)
            : mask
      const required =
        kind === 'tuple'
          ? ({ kind: 'tuple', elements: [image, mask] } as const)
          : ({ kind: 'record', name: 'Value', fields: [{ id: 'image', name: 'image', type: mask, optional: false }] } as const)
      const old = schema('old', [{ ...input('in', 'IMAGE'), type: { kind: 'wildcard' } }])
      const target = schema(
        'target',
        kind === 'concrete'
          ? [input('in', 'IMAGE')]
          : [
              {
                kind: 'choice',
                id: 'mode',
                required: true,
                shared: [],
                leader: '"active"',
                options: [{ key: 'active', rows: [{ ...input('in', 'IMAGE'), type: required }] }],
              },
            ],
      )
      const source = schema('source', [{ ...output('value', 'IMAGE'), type: incoming }])
      const test = fixture(
        [old, target, source],
        { old: 'old' },
        [],
        { boundary: { body: [{ kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'old', port: 'in' } }] } },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Parent',
              nextOrdinal: 0,
              nodes: { instance: { id: 'instance', type: '#g0', values: {} }, source: { id: 'source', type: 'source', values: {} } },
              links: { incoming: link('incoming', 'source', 'value', 'instance', 'incoming') },
              nets: {},
              reroutes: {},
            },
          },
        },
        kind === 'concrete' ? undefined : { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
      )
      const selection = new Set(['old'])
      const plan = replacementSlotMappings(
        test.scene(test.document),
        selection,
        target,
        test.document.graphs.g0!,
        (type) => [old, target, source].find((item) => item.type === type),
        test.document, builtInWidgetLooks,
      )
      expect(plan.losses).toHaveLength(0)
      expect(plan.rowLosses).toEqual([{ side: 'inputs', itemId: 'incoming', label: 'incoming' }])
      expect(plan.callerLosses.map(({ wire }) => wire.id)).toEqual(['incoming'])
      const invocation = replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n100', { x: 0, y: 0 }, plan)
      expect(invocation).toBeDefined()
      expect(test.store.dispatch(invocation!).ok).toBe(true)
      expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([])
      expect(test.store.doc.graphs.parent!.links).toEqual({})
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    },
  )

  it.each([false, true].flatMap((conflict) => [false, true].map((suppressed) => ({ conflict, suppressed }))))(
    'preserves projected parent reroutes, conflict=$conflict suppressed=$suppressed',
    ({ conflict, suppressed }) => {
      const variable = { kind: 'variable', templateId: 'T' } as const
      const old = schema('old', [{ ...input('in', 'IMAGE'), type: { kind: 'wildcard' } }, output('out', 'IMAGE')])
      const target = schema('target', [
        { ...input('in', 'IMAGE'), type: variable },
        { ...output('out', 'IMAGE'), type: variable },
      ])
      const source = schema('source', [output('value', conflict ? 'MASK' : 'IMAGE')])
      const sink = schema('sink', [input('value', 'IMAGE')])
      const keeper = schema('keeper', [
        { ...input('in', 'IMAGE'), type: variable },
        {
          kind: 'choice',
          id: 'mode',
          required: true,
          shared: [],
          leader: '"wired" if linked(in) else "plain"',
          options: [
            { key: 'wired', rows: [output('active', 'IMAGE')] },
            { key: 'plain', rows: [output('idle', 'MASK')] },
          ],
        },
      ])
      const test = fixture(
        [old, target, source, sink, keeper],
        { old: 'old', sink: 'sink', keeper: 'keeper' },
        [
          { id: 'incoming', from: { reroute: 'r' }, to: { node: 'old', port: 'in' } },
          { id: 'chain', from: { reroute: 'r' }, to: { reroute: 'r2' } },
          { id: 'fanout', from: { reroute: 'r2' }, to: { node: 'keeper', port: 'in' } },
          link('outgoing', 'old', 'out', 'sink', 'value'),
        ],
        {
          reroutes: { r: { id: 'r' }, r2: { id: 'r2' } },
          boundary: { body: [{ kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'old', port: 'in', viaReroute: 'r' } }] },
        },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Parent',
              nextOrdinal: 0,
              nodes: { instance: { id: 'instance', type: '#g0', values: {} }, source: { id: 'source', type: 'source', values: {} } },
              links: { incoming: link('incoming', 'source', 'value', 'instance', 'incoming') },
              nets: {},
              reroutes: {},
            },
          },
          ...(suppressed
            ? {
                occurrenceTopologies: {
                  instance: {
                    owner: { instancePath: [], node: 'instance' },
                    bodyGraph: 'g0',
                    nextOrdinal: 0,
                    links: {},
                    suppressedDeliveries: [{ kind: 'link', linkId: 'fanout' }],
                  },
                },
              }
            : {}),
        },
        { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
      )
      const plan = test.replace(['old'], target)
      expect(plan.losses.map((wire) => wire.id)).toEqual(conflict ? ['outgoing'] : [])
      expect(plan.rowLosses).toEqual([])
      expect(test.store.doc.graphs.g0!.links.incoming!.to).toEqual({ node: 'n100', port: 'in' })
      expect(test.store.doc.graphs.g0!.links.outgoing).toEqual(conflict ? undefined : link('outgoing', 'n100', 'out', 'sink', 'value'))
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
      const resolve = (type: string) => [old, target, source, sink, keeper].find((item) => item.type === type)
      const solved = solveOccurrenceTypes(test.store.doc, resolve, 'g0', ['instance' as never])!
      expect(solved.portTypeOf('n100' as never, 'input', 'in')).toEqual({ kind: 'concrete', name: conflict ? 'MASK' : 'IMAGE' })
      if (!suppressed) {
        expect(solved.portTypeOf('keeper' as never, 'input', 'in')).toEqual({ kind: 'concrete', name: conflict ? 'MASK' : 'IMAGE' })
        expect(solved.portTypeOf('keeper' as never, 'output', 'mode.active')).toEqual({ kind: 'concrete', name: 'IMAGE' })
      }
      expect([...solved.linkVerdicts.values()]).not.toContain('mismatch')
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
      expect(test.store.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
    },
  )

  it.each([false, true])('removes an incompatible parent widget-tap delivery and its row with one Undo, wildcard=%s', (wildcard) => {
    const old = schema('old', [{ ...input('in', 'BOOLEAN'), ...(wildcard ? { type: { kind: 'wildcard' as const } } : {}) }])
    const target = schema('target', [
      {
        kind: 'choice',
        id: 'mode',
        required: true,
        shared: [],
        leader: '"active"',
        options: [{ key: 'active', rows: [input('image', 'IMAGE')] }],
      },
    ])
    const source = schema('source', [{ ...input('flag', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } }])
    const test = fixture(
      [old, target, source],
      { old: 'old' },
      [],
      { boundary: { body: [{ kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'old', port: 'in' } }] } },
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Parent',
            nextOrdinal: 0,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: {} },
              source: { id: 'source', type: 'source', values: { flag: true } },
            },
            links: { incoming: { id: 'incoming', from: { node: 'source', tap: 'flag' }, to: { node: 'instance', port: 'incoming' } } },
            nets: {},
            reroutes: {},
          },
        },
      },
      { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
    )
    const selection = new Set(['old'])
    const plan = replacementSlotMappings(
      test.scene(test.document),
      selection,
      target,
      test.document.graphs.g0!,
      (type) => [old, target, source].find((item) => item.type === type),
      test.document, builtInWidgetLooks,
    )
    expect(plan.rowLosses).toEqual([{ side: 'inputs', itemId: 'incoming', label: 'incoming' }])
    expect(plan.callerLosses.map(({ wire }) => wire.id)).toEqual(['incoming'])
    const invocation = replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n100', { x: 0, y: 0 }, plan)
    expect(invocation).toBeDefined()
    expect(test.store.dispatch(invocation!).ok).toBe(true)
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([])
    expect(test.store.doc.graphs.parent!.links).toEqual({})
    expect(test.store.doc.graphs.parent!.nodes).toEqual(test.document.graphs.parent!.nodes)
    test.undo()
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
  })

  it('drops an incompatible secondary input binding without changing the authoritative primary', () => {
    const old = schema('old', [{ ...input('value', 'BOOLEAN'), type: { kind: 'wildcard' } }])
    const keeper = schema('keeper', [input('flag', 'BOOLEAN')])
    const target = schema('target', [
      {
        kind: 'choice',
        id: 'variant',
        required: true,
        shared: [],
        leader: '"active"',
        options: [{ key: 'active', rows: [input('image', 'IMAGE')] }],
      },
    ])
    const test = fixture(
      [old, keeper, target],
      { old: 'old', keeper: 'keeper' },
      [],
      {
        boundary: {
          body: [
            {
              kind: 'input',
              id: 'mode',
              binds: { kind: 'port', node: 'keeper', port: 'flag' },
              alsoBinds: [{ kind: 'port', node: 'old', port: 'value' }],
            },
          ],
        },
      },
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Caller',
            nextOrdinal: 0,
            nodes: { instance: { id: 'instance', type: '#g0', values: { mode: true } } },
            links: {},
            nets: {},
            reroutes: {},
          },
        },
      },
      { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
    )
    const plan = test.replace(['old'], target)
    expect(plan.losses).toHaveLength(1)
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
      { kind: 'input', id: 'mode', binds: { kind: 'port', node: 'keeper', port: 'flag' } },
    ])
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    test.undo()
  })

  it.each([false, true].flatMap((occurrence) => [false, true].map((incompatible) => ({ occurrence, incompatible }))))(
    'checks caller-dependent exposed outputs in their own type context, occurrence=$occurrence, incompatible=$incompatible',
    ({ occurrence, incompatible }) => {
      const body: BodyRow[] = [
        { ...input('mode', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } },
        {
          kind: 'choice',
          id: 'variant',
          required: true,
          shared: [],
          leader: '"mask" if mode else "image"',
          options: [
            { key: 'image', rows: [output('value', 'IMAGE')] },
            { key: 'mask', rows: [output('value', 'MASK')] },
          ],
        },
      ]
      const old = schema('old', body)
      const target = schema(
        'target',
        incompatible
          ? [
              body[0]!,
              {
                kind: 'choice',
                id: 'variant',
                required: true,
                shared: [],
                leader: '"mask"',
                options: [{ key: 'mask', rows: [output('value', 'IMAGE')] }],
              },
            ]
          : body,
      )
      const test = fixture(
        [old, target, schema('sink', [input('value', 'MASK')])],
        { old: 'old' },
        [],
        {
          boundary: {
            body: [
              { kind: 'input', id: 'mode', binds: { kind: 'port', node: 'old', port: 'mode' } },
              { kind: 'output', id: 'value', binds: { kind: 'port', node: 'old', port: 'variant.value' } },
            ],
          },
        },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Caller',
              nextOrdinal: 0,
              nodes: { instance: { id: 'instance', type: '#g0', values: { mode: true } }, sink: { id: 'sink', type: 'sink', values: {} } },
              links: { outgoing: link('outgoing', 'instance', 'value', 'sink', 'value') },
              nets: {},
              reroutes: {},
            },
          },
        },
        occurrence ? { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true } : undefined,
      )
      const plan = test.replace(['old'], target)
      expect(plan.losses).toHaveLength(0)
      expect(plan.rowLosses).toEqual(incompatible ? [{ side: 'outputs', itemId: 'value', label: 'value' }] : [])
      expect(plan.callerLosses.map(({ wire }) => wire.id)).toEqual(incompatible ? ['outgoing'] : [])
      expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
        { kind: 'input', id: 'mode', binds: { kind: 'port', node: 'n100', port: 'mode' } },
        ...(incompatible ? [] : [{ kind: 'output', id: 'value', binds: { kind: 'port', node: 'n100', port: 'variant.value' } }]),
      ])
      expect(test.store.doc.graphs.parent!.links).toEqual(
        incompatible ? {} : { outgoing: link('outgoing', 'instance', 'value', 'sink', 'value') },
      )
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    },
  )

  it.each(['IMAGE', 'MASK'])(
    'keeps projected construct member constraints while replacing from the definition, caller=%s',
    (callerType) => {
      const variable = { kind: 'variable' as const, templateId: 'T' }
      const group: BodyRow = {
        kind: 'group',
        id: 'images',
        value: { ...input('image', 'IMAGE'), type: variable },
        keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
        grows: 'button',
        minMembers: 0,
      }
      const old = schema('old', [group, output('out', 'IMAGE')])
      const target = schema('target', [
        { ...group, id: 'pictures' },
        { ...output('out', 'IMAGE'), type: variable },
      ])
      const source = schema('source', [output('value', callerType)])
      const sink = schema('sink', [input('value', 'IMAGE')])
      const test = fixture(
        [old, target, source, sink],
        { old: 'old', sink: 'sink' },
        [link('outgoing', 'old', 'out', 'sink', 'value')],
        {
          nodes: {
            old: { id: 'old', type: 'old', values: {}, dynamic: { images: { members: ['image7'], seq: 8 } } },
            sink: { id: 'sink', type: 'sink', values: {} },
          },
          boundary: { body: [{ kind: 'input', id: 'publicImages', binds: { kind: 'construct', node: 'old', port: 'images' } }] },
        },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Caller',
              nextOrdinal: 0,
              nodes: {
                instance: { id: 'instance', type: '#g0', values: {}, dynamic: { publicImages: { members: ['image8'], seq: 9 } } },
                source: { id: 'source', type: 'source', values: {} },
              },
              links: { incoming: link('incoming', 'source', 'value', 'instance', 'publicImages.image8') },
              nets: {},
              reroutes: {},
            },
          },
        },
      )
      const plan = test.replace(['old'], target)
      expect(plan.losses.map((wire) => wire.id)).toEqual(callerType === 'MASK' ? ['outgoing'] : [])
      expect(plan.rowLosses).toEqual([])
      expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
        { kind: 'input', id: 'publicImages', binds: { kind: 'construct', node: 'n100', port: 'pictures' } },
      ])
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
      expect(test.store.doc.graphs.g0!.links).toEqual(
        callerType === 'MASK' ? {} : { outgoing: link('outgoing', 'n100', 'out', 'sink', 'value') },
      )
      const resolve = (type: string) => [old, target, source, sink].find((item) => item.type === type)
      const solved = solveOccurrenceTypes(test.store.doc, resolve, 'g0', ['instance' as never])!
      expect(solved.resolutionOf('n100' as never, 'T')).toEqual({ kind: 'resolved', name: callerType })
      expect([...solved.linkVerdicts.values()]).not.toContain('mismatch')
      test.undo()
    },
  )

  it.each(['IMAGE', 'MASK'])('checks caller consumers of retained output constructs from the definition, producer=%s', (producerType) => {
    const variable = { kind: 'variable' as const, templateId: 'T' }
    const group: BodyRow = {
      kind: 'group',
      id: 'images',
      value: { ...output('image', 'IMAGE'), type: variable },
      keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
      grows: 'button',
      minMembers: 0,
    }
    const old = schema('old', [input('in', producerType), group])
    const target = schema('target', [
      { ...input('in', producerType), type: variable },
      { ...group, id: 'pictures' },
    ])
    const source = schema('source', [output('value', producerType)])
    const sink = schema('sink', [input('value', 'IMAGE')])
    const caller = link('outgoing', 'instance', 'publicImages.image8', 'sink', 'value')
    const test = fixture(
      [old, target, source, sink],
      { old: 'old', source: 'source' },
      [link('incoming', 'source', 'value', 'old', 'in')],
      {
        nodes: {
          old: { id: 'old', type: 'old', values: {}, dynamic: { images: { members: ['image7', 'image8'], seq: 9 } } },
          source: { id: 'source', type: 'source', values: {} },
        },
        boundary: { body: [{ kind: 'output', id: 'publicImages', binds: { kind: 'construct', node: 'old', port: 'images' } }] },
      },
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Caller',
            nextOrdinal: 0,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: {}, dynamic: { publicImages: { members: ['image8'], seq: 9 } } },
              sink: { id: 'sink', type: 'sink', values: {} },
            },
            links: { outgoing: caller },
            nets: {},
            reroutes: {},
          },
        },
      },
    )
    const plan = test.replace(['old'], target)
    expect(plan.losses.map((wire) => wire.id)).toEqual(producerType === 'MASK' ? ['incoming'] : [])
    expect(plan.rowLosses).toEqual([])
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
      { kind: 'output', id: 'publicImages', binds: { kind: 'construct', node: 'n100', port: 'pictures' } },
    ])
    expect(test.store.doc.graphs.g0!.links).toEqual(
      producerType === 'MASK' ? {} : { incoming: link('incoming', 'source', 'value', 'n100', 'in') },
    )
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    const resolve = documentResolver(test.store.doc, (type) => [old, target, source, sink].find((item) => item.type === type))
    const solved = solveGraphTypes(test.store.doc.graphs.parent!, resolve)
    expect(solved.linkVerdicts.get('outgoing' as never)).toBe('ok')
    test.undo()
  })

  it('does not excuse construct member conflicts introduced by combining selected nodes', () => {
    const group: BodyRow = {
      kind: 'group',
      id: 'images',
      value: { ...input('image', 'IMAGE'), type: { kind: 'variable', templateId: 'T' } },
      keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
      grows: 'button',
      minMembers: 0,
    }
    const old = schema('old', [group])
    const target = schema('target', [group, { ...group, id: 'other' }])
    const image = schema('image', [output('out', 'IMAGE')])
    const mask = schema('mask', [output('out', 'MASK')])
    const test = fixture(
      [old, target, image, mask],
      { a: 'old', b: 'old', image: 'image', mask: 'mask' },
      [link('image-feed', 'image', 'out', 'a', 'images.image7'), link('mask-feed', 'mask', 'out', 'b', 'images.image7')],
      {
        nodes: Object.fromEntries(
          [
            ['a', 'old'],
            ['b', 'old'],
            ['image', 'image'],
            ['mask', 'mask'],
          ].map(([id, type]) => [
            id!,
            { id, type, values: {}, ...(type === 'old' ? { dynamic: { images: { members: ['image7'], seq: 8 } } } : {}) },
          ]),
        ),
        boundary: { body: ['a', 'b'].map((node) => ({ kind: 'input', id: node, binds: { kind: 'construct', node, port: 'images' } })) },
      },
      { view: { graphs: {} } },
    )
    const resolve = (type: string) => [old, target, image, mask].find((item) => item.type === type)
    expect([...solveGraphTypes(test.document.graphs.g0!, resolve).linkVerdicts.values()]).toEqual(['ok', 'ok'])
    const plan = test.replace(['a', 'b'], target)
    expect(plan.losses.map((wire) => wire.id)).toEqual(['mask-feed'])
    expect(plan.rowLosses).toEqual([])
    expect(test.store.doc.graphs.g0!.links).toEqual({ 'image-feed': link('image-feed', 'image', 'out', 'n100', 'images.image7') })
    expect([...solveGraphTypes(test.store.doc.graphs.g0!, resolve).linkVerdicts.values()]).toEqual(['ok'])
    test.undo()
  })

  it.each([false, true].flatMap((conflict) => [false, true].map((list) => ({ conflict, list }))))(
    'solves replacement MatchType outputs jointly with incoming wires and caller consumers, conflict=$conflict, list=$list',
    ({ conflict, list }) => {
      const old = schema('old', [input('in', 'IMAGE'), { ...output('out', 'IMAGE'), type: { kind: 'wildcard' } }])
      const variable = { kind: 'variable' as const, templateId: 'T' }
      const target = schema('target', [
        { ...input('in', 'IMAGE'), type: variable },
        { ...output('out', 'IMAGE'), type: list ? { kind: 'list', element: variable } : variable },
      ])
      const source = schema('source', [output('image', 'IMAGE')])
      const sink = schema('sink', [{ ...input('value', conflict ? 'MASK' : 'IMAGE'), ...(list ? { acceptsList: true } : {}) }])
      const outgoing = link('outgoing', 'instance', 'value', 'sink', 'value')
      const test = fixture(
        [old, target, source, sink],
        { old: 'old', source: 'source' },
        [link('incoming', 'source', 'image', 'old', 'in')],
        { boundary: { body: [{ kind: 'output', id: 'value', binds: { kind: 'port', node: 'old', port: 'out' } }] } },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Caller',
              nextOrdinal: 0,
              nodes: { instance: { id: 'instance', type: '#g0', values: {} }, sink: { id: 'sink', type: 'sink', values: {} } },
              links: { outgoing },
              nets: {},
              reroutes: {},
            },
          },
        },
        { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
      )
      const plan = test.replace(['old'], target)
      expect(plan.losses).toEqual([])
      expect(plan.rowLosses).toEqual(conflict ? [{ side: 'outputs', itemId: 'value', label: 'value' }] : [])
      expect(plan.callerLosses.map(({ wire }) => wire.id)).toEqual(conflict ? ['outgoing'] : [])
      expect(test.store.doc.graphs.g0!.links.incoming!.to).toEqual({ node: 'n100', port: 'in' })
      expect(test.store.doc.graphs.parent!.links).toEqual(conflict ? {} : { outgoing })
      expect(test.store.doc.graphs.g0!.boundary!.body).toEqual(
        conflict ? [] : [{ kind: 'output', id: 'value', binds: { kind: 'port', node: 'n100', port: 'out' } }],
      )
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    },
  )

  it.each([
    { shared: false, consumer: 'ordinary' },
    { shared: true, consumer: 'ordinary' },
    { shared: true, consumer: 'subgraph' },
    { shared: true, consumer: 'region' },
    { shared: true, consumer: 'routed-region' },
  ])('keeps record constraints together or refuses unmodeled callers, shared=$shared, consumer=$consumer', ({ shared, consumer }) => {
    const fields = [{ id: 'seed', name: 'seed', type: { kind: 'concrete' as const, name: 'INT' }, optional: false }]
    const old = schema(
      'old',
      ['a', 'b'].map((id) => ({ ...output(id, 'IMAGE'), type: { kind: 'wildcard' } })),
    )
    const target = schema(
      'target',
      ['A', 'B'].map((name) => ({ kind: 'output', id: name.toLowerCase(), type: { kind: 'record', name, fields } })),
    )
    const sink = schema('sink', [
      ...['a', 'b'].map(
        (id) =>
          ({
            ...input(id, 'IMAGE'),
            type: { kind: 'record', name: 'Subset', ...(shared ? { templateId: 'R' } : {}), fields },
          }) as InputSpec,
      ),
      output('result', 'IMAGE'),
    ])
    const test = fixture(
      [old, target, sink],
      { old: 'old' },
      [],
      { boundary: { body: ['a', 'b'].map((id) => ({ kind: 'output', id, binds: { kind: 'port', node: 'old', port: id } })) } },
      {
        root: 'parent',
        graphs: {
          parent: {
            id: 'parent',
            name: 'Caller',
            nextOrdinal: 0,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: {} },
              sink: {
                id: 'sink',
                type: consumer === 'ordinary' ? 'sink' : '#consumer',
                values: {},
                ...(consumer.endsWith('region') ? { region: { kind: 'map', elementPorts: ['a', 'b'] } } : {}),
              },
            },
            links: Object.fromEntries(
              ['a', 'b'].flatMap<[string, { id: string; from: unknown; to: unknown }]>((id) =>
                consumer === 'routed-region'
                  ? [
                      [
                        id,
                        {
                          id,
                          from: { node: 'instance', port: id },
                          to: { reroute: `r-${id}` },
                        },
                      ],
                      [
                        `${id}-end`,
                        {
                          id: `${id}-end`,
                          from: { reroute: `r-${id}` },
                          to: { node: 'sink', port: id },
                        },
                      ],
                    ]
                  : [[id, link(id, 'instance', id, 'sink', id)]],
              ),
            ),
            nets: {},
            reroutes: consumer === 'routed-region' ? { 'r-a': { id: 'r-a' }, 'r-b': { id: 'r-b' } } : {},
          },
          consumer: {
            id: 'consumer',
            name: 'Consumer',
            nextOrdinal: 0,
            nodes: { inner: { id: 'inner', type: 'sink', values: {} } },
            links: {},
            nets: {},
            reroutes: {},
            boundary: {
              body: [
                ...['a', 'b'].map((id) => ({ kind: 'input', id, binds: { kind: 'port', node: 'inner', port: id } })),
                { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'result' } },
              ],
            },
          },
        },
      },
      { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
    )
    const resolve = documentResolver(test.document, (type: string) => [old, target, sink].find((item) => item.type === type))
    const selection = new Set(['old'])
    const plan = replacementSlotMappings(test.scene(test.document), selection, target, test.document.graphs.g0!, resolve, test.document, builtInWidgetLooks)
    const invocation = replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n100', { x: 0, y: 0 }, plan)
    if (consumer !== 'ordinary') expect(invocation).toBeUndefined()
    else {
      expect(invocation).toBeDefined()
      expect(plan.rowLosses).toHaveLength(shared ? 1 : 0)
      expect(plan.callerLosses).toHaveLength(shared ? 1 : 0)
    }
    if (invocation !== undefined) {
      expect(test.store.dispatch(invocation).ok).toBe(true)
      const solved = solveGraphTypes(test.store.doc.graphs.parent!, documentResolver(test.store.doc, resolve))
      expect([...solved.linkVerdicts.values()]).not.toContain('mismatch')
      test.undo()
    }
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
  })

  it.each(
    [false, true]
      .flatMap((conflict) =>
        [false, true].flatMap((net) =>
          [false, true].flatMap((sibling) => [false, true].map((routed) => ({ conflict, net, sibling, routed, choice: 'none' }))),
        ),
      )
      .concat(
        [false, true].flatMap((conflict) =>
          ['stored', 'linked', 'slot'].map((choice) => ({ conflict, net: false, sibling: false, routed: true, choice })),
        ),
      ),
  )(
    'respects surviving caller wires sharing the consumer variable, conflict=$conflict, net=$net, sibling=$sibling, routed=$routed, choice=$choice',
    ({ conflict, net, sibling, routed, choice }) => {
      const variable = { kind: 'variable' as const, templateId: 'T' }
      const old = schema('old', [{ ...output('value', 'IMAGE'), type: { kind: 'wildcard' } }])
      const target = schema('target', [output('value', 'IMAGE')])
      const consumer = schema('consumer', [
        ...(choice === 'slot'
          ? [
              {
                kind: 'typeChoice' as const,
                id: 'trigger',
                required: true,
                typeVariable: 'T',
                rows: [],
                variants: ['IMAGE', 'MASK'].map((name) => ({ key: name, type: { kind: 'concrete' as const, name }, rows: [] })),
              },
            ]
          : [{ ...input('trigger', 'IMAGE'), type: variable }]),
        ...(choice === 'none' || choice === 'slot'
          ? [{ ...(sibling ? input('other', 'IMAGE') : output('out', 'IMAGE')), type: variable }]
          : [
              { ...input('enabled', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } },
              {
                kind: 'choice' as const,
                id: 'mode',
                required: true,
                shared: [],
                leader: choice === 'stored' ? '"on" if enabled else "off"' : '"on" if linked(trigger) else "off"',
                options: [
                  { key: 'on', rows: [{ ...output('out', 'IMAGE'), type: variable }] },
                  { key: 'off', rows: [output('out', 'MASK')] },
                ],
              },
            ]),
      ])
      const sink = schema('sink', [input('value', conflict ? 'MASK' : 'IMAGE')])
      const fixed = schema('fixed', [output('value', conflict ? 'MASK' : 'IMAGE')])
      const control = schema('control', [input('value', 'IMAGE')])
      const outgoing = link('outgoing', 'instance', 'value', 'consumer', 'trigger')
      const surviving = sibling
        ? link('surviving', 'instance', 'fixed', 'consumer', 'other')
        : link('surviving', 'consumer', choice === 'none' || choice === 'slot' ? 'out' : 'mode.out', 'sink', 'value')
      const survivingNet = { id: 'survivingNet', name: 'Surviving', source: surviving.from, sinks: [surviving.to] }
      const routedLinks = (wire: ReturnType<typeof link>) => [
        { ...wire, to: { reroute: `${wire.id}-head` } },
        {
          id: `${wire.id}-middle`,
          from: { reroute: `${wire.id}-head` },
          to: { reroute: `${wire.id}-tail` },
        },
        {
          id: `${wire.id}-end`,
          from: { reroute: `${wire.id}-tail` },
          to: wire.to,
        },
      ]
      const parentLinks = Object.fromEntries(
        (routed
          ? [
              ...(!net ? routedLinks(surviving) : []),
              ...routedLinks(outgoing),
              { id: 'fanout', from: { reroute: 'outgoing-head' }, to: { node: 'control', port: 'value' } },
            ]
          : net
            ? []
            : [surviving, outgoing]
        ).map((wire) => [wire.id, wire]),
      )
      const parentReroutes = routed
        ? Object.fromEntries(['surviving-head', 'surviving-tail', 'outgoing-head', 'outgoing-tail'].map((id) => [id, { id }]))
        : {}
      const test = fixture(
        [old, target, consumer, sink, fixed, control],
        { old: 'old', ...(sibling ? { fixed: 'fixed' } : {}) },
        [],
        {
          boundary: {
            body: [
              { kind: 'output', id: 'value', binds: { kind: 'port', node: 'old', port: 'value' } },
              ...(sibling ? [{ kind: 'output', id: 'fixed', binds: { kind: 'port', node: 'fixed', port: 'value' } }] : []),
            ],
          },
        },
        {
          root: 'parent',
          graphs: {
            parent: {
              id: 'parent',
              name: 'Caller',
              nextOrdinal: 0,
              nodes: {
                instance: { id: 'instance', type: '#g0', values: {} },
                consumer: {
                  id: 'consumer',
                  type: 'consumer',
                  values: { enabled: true },
                  ...(choice === 'slot' ? { dynamic: { trigger: { selected: conflict ? 'MASK' : 'IMAGE' } } } : {}),
                },
                sink: { id: 'sink', type: 'sink', values: {} },
                ...(routed ? { control: { id: 'control', type: 'control', values: {} } } : {}),
              },
              links: parentLinks,
              nets: net
                ? {
                    survivingNet,
                    ...(!routed ? { delivery: { id: 'delivery', name: 'Result', source: outgoing.from, sinks: [outgoing.to] } } : {}),
                  }
                : {},
              reroutes: parentReroutes,
            },
          },
        },
        { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true },
      )
      const plan = test.replace(['old'], target)
      const losesOutput = conflict && choice !== 'slot'
      expect(plan.rowLosses).toEqual(losesOutput ? [{ side: 'outputs', itemId: 'value', label: 'value' }] : [])
      expect(plan.callerLosses).toHaveLength(losesOutput ? 1 : 0)
      expect(test.store.doc.graphs.parent!.links).toEqual(
        Object.fromEntries(Object.entries(parentLinks).filter(([id]) => !losesOutput || id !== 'outgoing')),
      )
      expect(test.store.doc.graphs.parent!.reroutes).toEqual(parentReroutes)
      expect(test.store.doc.graphs.parent!.nets).toEqual(
        net ? { survivingNet, ...(!routed && !conflict ? { delivery: test.document.graphs.parent!.nets.delivery } : {}) } : {},
      )
      const solved = solveGraphTypes(
        test.store.doc.graphs.parent!,
        documentResolver(test.store.doc, (type) => [old, target, consumer, sink, fixed, control].find((item) => item.type === type)),
      )
      expect(solved.inputIsInactive(asNodeId('consumer'), 'trigger')).toBe(conflict && choice === 'slot')
      expect([...solved.linkVerdicts.values(), ...solved.netSinkVerdicts.values()]).not.toContain('mismatch')
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    },
  )

  it.each(['local', 'definition', 'nested'].flatMap((delivery) => [false, true].map((callerMode) => ({ delivery, callerMode }))))(
    'uses prospective caller values rather than replacement defaults, $delivery, mode=$callerMode',
    ({ delivery, callerMode }) => {
      const mode = { ...input('mode', 'BOOLEAN'), widget: { widgetType: 'BOOLEAN', options: {}, default: false } }
      const old = schema('old', [mode, output('value', 'IMAGE')])
      const target = schema('target', [
        mode,
        {
          kind: 'choice',
          id: 'variant',
          required: true,
          shared: [],
          leader: '"mask" if mode else "image"',
          options: [
            { key: 'image', rows: [output('value', 'IMAGE')] },
            { key: 'mask', rows: [output('value', 'MASK')] },
          ],
        },
      ])
      const sink = schema('sink', [input('image', 'IMAGE')])
      const test = fixture(
        [old, target, sink],
        { old: 'old', sink: 'sink' },
        delivery === 'local' ? [] : [link('local', 'old', 'value', 'sink', 'image')],
        { boundary: { body: [{ kind: 'input', id: 'mode', binds: { kind: 'port', node: 'old', port: 'mode' } }] } },
        {
          root: delivery === 'nested' ? 'outer' : 'parent',
          graphs: {
            ...(delivery !== 'nested'
              ? {}
              : {
                  outer: {
                    id: 'outer',
                    name: 'Outer',
                    nextOrdinal: 0,
                    nodes: { stack: { id: 'stack', type: '#parent', values: { mode: callerMode } } },
                    links: {},
                    nets: {},
                    reroutes: {},
                  },
                }),
            parent: {
              id: 'parent',
              name: 'Parent',
              nextOrdinal: 0,
              nodes: { instance: { id: 'instance', type: '#g0', values: { mode: delivery === 'nested' ? !callerMode : callerMode } } },
              links: {},
              nets: {},
              reroutes: {},
              ...(delivery !== 'nested'
                ? {}
                : { boundary: { body: [{ kind: 'input', id: 'mode', binds: { kind: 'port', node: 'instance', port: 'mode' } }] } }),
            },
          },
          ...(delivery !== 'local'
            ? {}
            : {
                occurrenceTopologies: {
                  instance: {
                    owner: { instancePath: [], node: 'instance' },
                    bodyGraph: 'g0',
                    nextOrdinal: 0,
                    links: {
                      local: {
                        id: 'local',
                        from: { kind: 'body', endpoint: { node: 'old', port: 'value' } },
                        to: { kind: 'body', endpoint: { node: 'sink', port: 'image' } },
                      },
                    },
                  },
                },
              }),
        },
        { owner: { instancePath: delivery === 'nested' ? ['stack' as never] : [], node: 'instance' as never }, plannerAvailable: true },
      )
      const plan = test.replace(['old'], target)
      expect(plan.losses).toHaveLength(callerMode ? 1 : 0)
      const local =
        delivery === 'local' ? test.store.doc.occurrenceTopologies!.instance!.links.local : test.store.doc.graphs.g0!.links.local
      if (callerMode) expect(local).toBeUndefined()
      else
        expect(local!.from).toEqual(
          delivery === 'local'
            ? { kind: 'body', endpoint: { node: 'n100', port: 'variant.value' } }
            : { node: 'n100', port: 'variant.value' },
        )
      expect(test.store.doc.graphs.g0!.nodes.n100!.values.mode).toBe(false)
      const resolve = (type: string) => [old, target, sink].find((item) => item.type === type)
      const path = (delivery === 'nested' ? ['stack', 'instance'] : ['instance']) as never[]
      expect(occurrenceDynamicView(test.store.doc, resolve, path).values.get('n100')!.mode).toBe(callerMode)
      expect([...solveOccurrenceTypes(test.store.doc, resolve, 'g0', path)!.linkVerdicts.values()]).not.toContain('mismatch')
      test.undo()
      expect(test.store.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
    },
  )

  it('refuses routed internal occurrence work even when another use supplies matching external pins', () => {
    const old = schema('old', [input('image', 'IMAGE'), output('image', 'IMAGE')])
    const target = schema('target', [input('picture', 'IMAGE'), output('picture', 'IMAGE')])
    const local = (id: string, from: unknown, to: unknown) => ({
      id,
      from: { kind: 'body', endpoint: from },
      to: { kind: 'body', endpoint: to },
    })
    const test = fixture(
      [old, target],
      { first: 'old', second: 'old', source: 'old', sink: 'old' },
      [],
      { reroutes: { r: { id: 'r' } } },
      {
        root: 'parent',
        view: { graphs: {} },
        graphs: {
          parent: {
            id: 'parent',
            name: 'Parent',
            nextOrdinal: 0,
            nodes: { a: { id: 'a', type: '#g0', values: {} }, b: { id: 'b', type: '#g0', values: {} } },
            links: {},
            nets: {},
            reroutes: {},
          },
        },
        occurrenceTopologies: {
          a: {
            owner: { instancePath: [], node: 'a' },
            bodyGraph: 'g0',
            nextOrdinal: 0,
            links: {
              first: local('first', { node: 'first', port: 'image' }, { reroute: 'r' }),
              second: local('second', { reroute: 'r' }, { node: 'second', port: 'image' }),
            },
          },
          b: {
            owner: { instancePath: [], node: 'b' },
            bodyGraph: 'g0',
            nextOrdinal: 0,
            links: {
              first: local('first', { node: 'first', port: 'image' }, { node: 'sink', port: 'image' }),
              second: local('second', { node: 'source', port: 'image' }, { node: 'second', port: 'image' }),
            },
          },
        },
      },
    )
    const selection = new Set(['first', 'second'])
    const plan = replacementSlotMappings(
      test.scene(test.document),
      selection,
      target,
      test.document.graphs.g0!,
      (type) => (type === old.type ? old : undefined),
      test.document, builtInWidgetLooks,
    )
    expect(plan.losses).toEqual([])
    expect(replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n100', { x: 0, y: 0 }, plan)).toBeUndefined()
    expect(test.store.doc).toEqual(test.document)
  })

  it.each([
    ['input', false],
    ['output', false],
    ['input', true],
    ['output', true],
  ] as const)('keeps a whole exposed %s group and its dynamic members, nested=%s', (direction, nested) => {
    const group: Extract<BodyRow, { kind: 'group' }> = {
      kind: 'group',
      id: 'images',
      value: direction === 'input' ? input('image', 'IMAGE') : (output('image', 'IMAGE') as Extract<BodyRow, { kind: 'output' }>),
      keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
      grows: 'button',
      minMembers: 0,
    }
    const body: readonly BodyRow[] = nested
      ? [
          {
            kind: 'group',
            id: 'batches',
            member: [group],
            keys: { kind: 'numbered', prefix: 'batch', start: 0, pad: 0 },
            grows: 'button',
            minMembers: 0,
          },
        ]
      : [group]
    const port = nested ? 'batches.batch5.images' : 'images'
    const dynamic = { [port]: { members: ['image7'], seq: 8 }, ...(nested ? { batches: { members: ['batch5'], seq: 6 } } : {}) }
    const old = schema('old', body)
    const targetPort = nested ? port : 'pictures'
    const target = schema('target', [
      direction === 'input' ? input('unused', 'IMAGE') : output('unused', 'IMAGE'),
      ...body.map((row) =>
        row.kind === 'group' && !nested
          ? { ...row, id: 'pictures', displayName: 'Replacement images', tooltip: 'The same interface with a new label.' }
          : row,
      ),
    ])
    const remote = schema('remote', [input('in', 'IMAGE'), output('out', 'IMAGE')])
    const resolve = (type: string) => [old, target, remote].find((schema) => schema.type === type)
    const test = fixture(
      [old, target, remote],
      { old: 'old', remote: 'remote' },
      [
        direction === 'input'
          ? link('memberWire', 'remote', 'out', 'old', `${port}.image7`)
          : link('memberWire', 'old', `${port}.image7`, 'remote', 'in'),
      ],
      {
        nodes: {
          old: { id: 'old', type: 'old', values: { saved: 'old value' }, dynamic },
          remote: { id: 'remote', type: 'remote', values: {} },
        },
        boundary: {
          body: [{ kind: direction, id: 'publicImages', displayName: 'Public images', binds: { kind: 'construct', node: 'old', port } }],
        },
      },
    )
    const before = deriveBoundarySchema(test.document.graphs.g0!, resolve)
    expect(before.diagnostics).toEqual([])
    expect(test.replace(['old'], target).losses).toEqual([])
    const after = test.store.doc.graphs.g0!
    expect(after.boundary!.body).toEqual([
      { kind: direction, id: 'publicImages', displayName: 'Public images', binds: { kind: 'construct', node: 'n100', port: targetPort } },
    ])
    expect(after.nodes.n100!.dynamic![targetPort]).toEqual({ members: ['image7'], seq: 8 })
    if (nested) expect(after.nodes.n100!.dynamic!.batches).toEqual(dynamic.batches)
    expect(direction === 'input' ? after.links.memberWire!.to : after.links.memberWire!.from).toEqual({
      node: 'n100',
      port: `${targetPort}.image7`,
    })
    expect(after.nodes.n100!.values).not.toHaveProperty('saved')
    expect(deriveBoundarySchema(after, resolve).diagnostics).toEqual([])
    expect(deriveBoundarySchema(after, resolve).schema!.body).toMatchObject([
      { kind: 'group', id: 'publicImages', displayName: 'Public images', interiorMembers: 1, keys: group.keys },
    ])
    test.undo()
    const selection = new Set(['old'])
    const replay = new DocumentStore(test.document, coreCommandRegistry(), 200, undefined, () => ({ kind: 'shared-replay' }))
    const sharedPlan = replacementSlotMappings(
      test.scene(test.document),
      selection,
      target,
      test.document.graphs.g0!,
      resolve,
      test.document, builtInWidgetLooks,
    )
    const invocation = replacementSelectionInvocation(
      test.document.graphs.g0!,
      selection,
      target,
      'n0-peer',
      { x: 80, y: 130 },
      sharedPlan,
    )!
    const outcome = replay.dispatch({ ...invocation, actor: 'peer' })
    expect(outcome.ok ? [] : outcome.diagnostics).toEqual([])
    expect(replay.doc.graphs.g0!.boundary!.body).toMatchObject([
      { id: 'publicImages', binds: { kind: 'construct', node: 'n0-peer', port: targetPort } },
    ])
    expect(direction === 'input' ? replay.doc.graphs.g0!.links.memberWire!.to : replay.doc.graphs.g0!.links.memberWire!.from).toEqual({
      node: 'n0-peer',
      port: `${targetPort}.image7`,
    })
    expect(replay.doc.graphs.g0!.nodes['n0-peer']!.dynamic![targetPort]).toEqual({ members: ['image7'], seq: 8 })
    expect(replay.undo()).toBe(true)
    expect(replay.doc.graphs.g0!.nodes).toEqual(test.document.graphs.g0!.nodes)
    expect(replay.doc.graphs.g0!.boundary).toEqual(test.document.graphs.g0!.boundary)
    expect(replay.doc.graphs.g0!.links).toEqual(test.document.graphs.g0!.links)
    const incompatible = schema('incompatible', [{ ...group, value: input('image', 'MASK') }])
    const plan = test.replace(['old'], incompatible)
    expect(plan.rowLosses).toEqual([{ side: direction === 'input' ? 'inputs' : 'outputs', itemId: 'publicImages', label: 'Public images' }])
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([])
    test.undo()
  })

  it.each([
    ['counted shrink', false, 1, 'input'],
    ['counted full keep', false, 3, 'input'],
    ['structured shrink', true, 1, 'input'],
    ['counted shrink', false, 1, 'output'],
    ['counted full keep', false, 3, 'output'],
    ['structured shrink', true, 1, 'output'],
  ] as const)('keeps compatible exposed members through %s (structured=%s, count=%s, %s) and one Undo', (_name, structured, count, direction) => {
    const integer = (id: string, value: number): InputSpec => ({
      ...input(id, 'INT'), widget: { widgetType: 'INT', options: {}, default: value },
    })
    const group = (id: string, formula: string): BodyRow => ({
      kind: 'group', id,
      ...(structured ? { member: [direction === 'input' ? input('amount', 'FLOAT') : output('amount', 'FLOAT')] }
        : { value: direction === 'input' ? input('amount', 'FLOAT') : output('amount', 'FLOAT') }),
      keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
      grows: { count: formula }, minMembers: 0, maxMembers: 8,
    })
    const old = schema('old', [integer('count', 3), group('items', 'count')])
    const target = schema('target', [integer('quantity', count), group('entries', 'quantity')])
    const remote = schema('remote', [output('value', 'FLOAT'), input('first', 'FLOAT'), input('last', 'FLOAT')])
    const suffix = structured ? '.amount' : ''
    const keep = direction === 'input' ? link('keep', 'source', 'value', 'instance', `public.item0${suffix}`)
      : link('keep', 'instance', `public.item0${suffix}`, 'source', 'first')
    const drop = direction === 'input' ? link('drop', 'source', 'value', 'instance', `public.item2${suffix}`)
      : link('drop', 'instance', `public.item2${suffix}`, 'source', 'last')
    const test = fixture([old, target, remote], { old: 'old' }, [], {
      nodes: { old: { id: 'old', type: 'old', values: { count: 3 }, dynamic: {} } },
      boundary: { body: [{ kind: direction, id: 'public', binds: { kind: 'construct', node: 'old', port: 'items' } }] },
    }, {
      root: 'parent',
      graphs: { parent: {
        id: 'parent', name: 'Caller', nextOrdinal: 0, nets: {}, reroutes: {},
        nodes: {
          instance: { id: 'instance', type: '#g0', values: {} },
          source: { id: 'source', type: 'remote', values: {} },
        },
        links: { keep, drop },
      } },
    })
    const plan = test.replace(['old'], target)
    expect(plan.rowLosses).toEqual([])
    expect(plan.losses).toEqual([])
    const retainsLast = count === 3 || direction === 'output'
    expect(plan.callerLosses.map(({ wire }) => wire.id)).toEqual(retainsLast ? [] : ['drop'])
    expect(test.store.doc.graphs.g0!.boundary!.body).toEqual([
      { kind: direction, id: 'public', binds: { kind: 'construct', node: 'n100', port: 'entries' } },
    ])
    expect(test.store.doc.graphs.parent!.links).toEqual(retainsLast ? { keep, drop } : { keep })
    const topology = effectiveOccurrenceTopology(test.store.doc, documentResolver(test.store.doc,
      (type) => [old, target, remote].find((item) => item.type === type)), { instancePath: [], node: asNodeId('instance') })!
    expect(topology.projectedParentLinks.map((wire) => direction === 'input' ? wire.to.endpoint : wire.from.endpoint)).toEqual([
      { node: 'n100', port: `entries.item0${suffix}` },
      ...(retainsLast ? [{ node: 'n100', port: `entries.item2${suffix}` }] : []),
    ])
    test.undo()
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
  })

  it.each([
    ['a', undefined, undefined],
    ['b', undefined, undefined],
    ['a', 'a', undefined],
    ['b', 'a', undefined],
    ['a', 'b', undefined],
    ['b', 'b', undefined],
    ['b', undefined, 'direct'],
    ['b', undefined, 'net'],
    ['b', undefined, 'boundary'],
    ['a', undefined, 'direct'],
    ['b', 'b', 'direct'],
    ['b', undefined, 'enclosing'],
    ['b', undefined, 'nested-forwarded'],
    ['b', undefined, 'nested-mixed'],
    ['b', undefined, 'nested-mixed-net'],
    ['b', undefined, 'nested-mixed-boundary'],
    ['b', undefined, 'nested-mixed-boundary-net'],
    ['b', undefined, 'nested-mixed-boundary-linked'],
    ['b', undefined, 'nested-mixed-boundary-linked-net'],
    ['b', undefined, 'nested-saved'],
    ['b', undefined, 'nested-saved-losing'],
    ['b', undefined, 'nested-local'],
    ['b', undefined, 'nested-trigger'],
    ['b', undefined, 'nested-outputs'],
    ['b', undefined, 'dependent'],
    ['a', undefined, 'dependent'],
    ['b', 'a', 'dependent'],
    ['b', undefined, 'dependent-net'],
    ['b', undefined, 'dependent-boundary'],
    ['b', undefined, 'dependent-reactivating'],
    ['b', undefined, 'dependent-reactivating-net'],
    ['b', undefined, 'dependent-reactivating-boundary'],
    ['b', undefined, 'dependent-oscillating'],
  ])('preserves effective choices when promoting option %s with caller pick %s and delivery %s', (survivor, callerPick, delivery) => {
    const localTrigger = delivery === 'nested-trigger'
    const localOutputs = delivery === 'nested-outputs'
    const closedNested = delivery === 'nested-local' || localTrigger || localOutputs
    const mixedBoundary = delivery?.startsWith('nested-mixed-boundary') === true
    const linkedBoundary = delivery?.startsWith('nested-mixed-boundary-linked') === true
    const savedLosing = delivery === 'nested-saved-losing'
    const mixed = delivery === 'nested-mixed' || delivery === 'nested-mixed-net' || mixedBoundary || savedLosing
    const forwardedNested = delivery === 'enclosing' || delivery === 'nested-forwarded' || mixed || delivery === 'nested-saved'
    const dependent = delivery?.startsWith('dependent') === true || localTrigger || localOutputs || mixedBoundary
    const reactivating = delivery?.startsWith('dependent-reactivating') === true
    const viaNet = delivery === 'net' || delivery?.endsWith('-net') === true
    const choice: BodyRow = {
      kind: 'choice',
      id: 'mode',
      required: false,
      shared: [],
      options: [
        { key: 'a', rows: [{ ...input('gain', 'FLOAT'), optional: true, widget: { widgetType: 'FLOAT', options: {}, default: 0 } }] },
        { key: 'b', rows: [{ ...input('bias', 'FLOAT'), optional: true, widget: { widgetType: 'FLOAT', options: {}, default: 0 } }] },
      ],
    }
    const old = schema('old', [
        choice,
        ...(dependent
          ? [
              {
                ...choice,
                id: 'aux',
                leader: mixedBoundary && !linkedBoundary
                  ? '"a" if mode == "a" else "b"'
                  : localOutputs
                  ? '"a" if linked(mode.gain) or len(outs) > 0 else "b"'
                  : localTrigger
                    ? '"a" if linked(mode.gain) or linked(trigger) else "b"'
                    : reactivating
                      ? '"a" if linked(mode.gain) or not linked(aux2.gain) else "b"'
                      : delivery === 'dependent-oscillating'
                        ? '"a" if linked(mode.gain) or not linked(aux.gain) else "b"'
                        : '"a" if linked(mode.gain) else "b"',
              },
            ]
          : []),
        ...(reactivating ? [{ ...choice, id: 'aux2', leader: '"a" if linked(mode.gain) else "b"' }] : []),
        ...(localTrigger ? [input('trigger', 'FLOAT')] : []),
        ...(localOutputs ? [{ kind: 'group', id: 'outs', value: output('value', 'FLOAT'),
          keys: { kind: 'numbered', prefix: 'out', start: 0, pad: 0 }, grows: 'button', minMembers: 0 } as BodyRow] : []),
      ]),
      target = schema('target', [])
    const source = schema('source', [output('value', 'FLOAT'), ...(mixedBoundary ? [input('keep', 'FLOAT')] : [])])
    const callerPort = callerPick === 'b' ? 'publicMode.bias' : 'publicMode.gain'
    const test = fixture(
      [old, target, source],
      { primary: 'old', secondary: 'old' },
      [],
      {
        nodes: {
          primary: { id: 'primary', type: 'old', values: {}, dynamic: { mode: { selected: 'a' } } },
          secondary: { id: 'secondary', type: 'old', values: {}, dynamic: { mode: { selected: survivor } } },
          ...(localTrigger ? { localSource: { id: 'localSource', type: 'source', values: {} } } : {}),
        },
        boundary: {
          body: [
            {
              kind: 'input',
              id: 'publicMode',
              binds: { kind: 'construct', node: 'primary', port: 'mode' },
              alsoBinds: [{ kind: 'construct', node: 'secondary', port: 'mode' }],
            },
            ...(dependent ? [{ kind: 'input', id: 'publicAux', binds: { kind: 'construct', node: 'secondary', port: 'aux' } }] : []),
            ...(reactivating ? [{ kind: 'input', id: 'publicAux2', binds: { kind: 'construct', node: 'secondary', port: 'aux2' } }] : []),
            ...(localTrigger ? [{ kind: 'input', id: 'publicTrigger', binds: { kind: 'port', node: 'secondary', port: 'trigger' } }] : []),
            ...(localOutputs ? [{ kind: 'output', id: 'publicOuts', binds: { kind: 'construct', node: 'secondary', port: 'outs' } }] : []),
          ],
        },
      },
      {
        root: forwardedNested || closedNested ? 'outer' : 'parent',
        view: { graphs: {} },
        ...(localTrigger ? { occurrenceTopologies: {
          'inherited.instance': { owner: { instancePath: ['inherited'], node: 'instance' }, bodyGraph: 'g0', nextOrdinal: 0,
            links: { trigger: { id: 'trigger', from: { kind: 'body', endpoint: { node: 'localSource', port: 'value' } },
              to: { kind: 'boundary', occurrence: { instancePath: ['inherited'], node: 'instance' }, address: { port: 'publicTrigger' },
                route: [{ graph: 'g0', boundaryId: 'publicTrigger', binding: { kind: 'port', node: 'secondary', port: 'trigger' } }] } } } },
        } } : {}),
        graphs: {
          ...(delivery === 'nested-saved' || savedLosing ? { savedWrapper: { id: 'savedWrapper', name: 'Saved use', nextOrdinal: 0,
            nodes: { kept: { id: 'kept', type: '#parent', values: {}, ...(savedLosing ? {} : { dynamic: { forwardedMode: { selected: 'a' } } }) } },
            links: {}, nets: {}, reroutes: {},
          } } : {}),
          parent: {
            id: 'parent',
            name: 'Caller',
            nextOrdinal: 0,
            nodes: {
              instance: {
                id: 'instance',
                type: '#g0',
                values: { 'publicMode.gain': 0.75 },
                ...(callerPick === undefined ? {} : { dynamic: { publicMode: { selected: callerPick } } }),
              },
              explicit: { id: 'explicit', type: '#g0', values: { 'publicMode.bias': 0.25 }, dynamic: { publicMode: { selected: 'b' } } },
              source: { id: 'source', type: 'source', values: {} },
            },
            links:
              linkedBoundary ||
              (!viaNet && !mixedBoundary && (delivery === 'direct' || forwardedNested || delivery === 'nested-local' || dependent))
                ? {
                    caller: link('caller', 'source', 'value', 'instance', callerPort),
                    ...(delivery === 'dependent' || delivery === 'dependent-reactivating' || delivery === 'dependent-oscillating' || localTrigger || localOutputs
                      ? { aux: link('aux', 'source', 'value', 'instance', 'publicAux.gain') }
                      : {}),
                    ...(reactivating ? { auxSecond: link('auxSecond', 'source', 'value', 'instance', 'publicAux2.gain') } : {}),
                  }
                : {},
            nets: viaNet && !mixedBoundary
              ? {
                  caller: {
                    id: 'caller',
                    name: 'Gain',
                    source: { node: 'source', port: 'value' },
                    sinks: [
                      { node: 'instance', port: callerPort },
                      ...(mixed ? [{ node: 'explicit', port: 'publicMode.bias' }] : []),
                      ...(dependent ? [{ node: 'instance', port: 'publicAux.gain' }] : []),
                      ...(reactivating ? [{ node: 'instance', port: 'publicAux2.gain' }] : []),
                    ],
                  },
                }
              : {},
            reroutes: {},
            boundary: {
              body: [
                ...(closedNested
                  ? []
                  : [{ kind: 'input', id: 'forwardedMode', binds: { kind: 'construct', node: 'instance', port: 'publicMode' } }]),
                ...(localOutputs ? [{ kind: 'output', id: 'forwardedOuts', binds: { kind: 'construct', node: 'instance', port: 'publicOuts' } }] : []),
                ...(delivery === 'boundary'
                  ? [{ kind: 'input', id: 'forwardedGain', binds: { kind: 'port', node: 'instance', port: callerPort } }]
                  : []),
                ...(delivery === 'dependent-boundary' || delivery === 'dependent-reactivating-boundary' || mixedBoundary
                  ? [{ kind: 'input', id: 'forwardedGain', binds: { kind: 'port', node: 'instance', port: 'publicAux.gain' },
                      ...(mixedBoundary ? { alsoBinds: [{ kind: 'port', node: 'source', port: 'keep' }] } : {}) }]
                  : []),
              ],
            },
          },
          outer: {
            id: 'outer',
            name: 'Nested callers',
            nextOrdinal: 0,
            nodes: {
              inherited: {
                id: 'inherited',
                type: '#parent',
                values: {},
                ...(delivery === 'enclosing' || savedLosing ? { dynamic: { forwardedMode: { selected: 'a' } } } : {}),
                ...(localOutputs ? { dynamic: { forwardedOuts: { members: ['out0'], seq: 1 } } } : {}),
              },
              overridden: { id: 'overridden', type: '#parent', values: {}, dynamic: { forwardedMode: { selected: mixed ? 'a' : 'b' } } },
              ...(mixed && viaNet ? { inheritedAgain: { id: 'inheritedAgain', type: '#parent', values: {} } } : {}),
              ...(mixedBoundary ? { source: { id: 'source', type: 'source', values: {} } } : {}),
            },
            links: mixedBoundary && !viaNet ? {
              removed: link('removed', 'source', 'value', 'inherited', 'forwardedGain'),
              kept: link('kept', 'source', 'value', 'overridden', 'forwardedGain'),
            } : {},
            nets: mixedBoundary && viaNet ? {
              caller: { id: 'caller', name: 'Gain', source: { node: 'source', port: 'value' }, sinks: [
                { node: 'inherited', port: 'forwardedGain' },
                { node: 'inheritedAgain', port: 'forwardedGain' },
                { node: 'overridden', port: 'forwardedGain' },
              ] },
            } : {},
            reroutes: {},
          },
        },
      },
    )
    const resolve = (type: string) => [old, target, source].find((item) => item.type === type)
    const shown = (document: WorkflowDocument) =>
      elaborateInterface(
        deriveBoundarySchema(document.graphs.g0!, resolve).schema!,
        document.graphs.parent!.nodes.instance!,
        buildGraphConnectivity(document.graphs.parent!)(document.graphs.parent!.nodes.instance!.id),
      )
    if (delivery === 'dependent-oscillating' || localTrigger || localOutputs) {
      if (localTrigger)
        expect(occurrenceDynamicView(test.document, resolve, ['inherited', 'instance']).inputPorts.get('secondary')).toContain('trigger')
      if (localOutputs)
        expect(occurrenceDynamicView(test.document, resolve, ['inherited', 'instance']).dynamic.get('secondary')?.outs?.members).toEqual(['out0'])
      const selection = new Set(['primary'])
      const plan = replacementSlotMappings(test.scene(test.document), selection, target, test.document.graphs.g0!, resolve, test.document, builtInWidgetLooks)
      expect(replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n100', { x: 0, y: 0 }, plan)).toBeUndefined()
      expect(test.store.doc).toEqual(test.document)
      return
    }
    expect(shown(test.document).choices?.publicMode).toBe(callerPick ?? 'a')
    if (dependent) expect(shown(test.document).choices?.publicAux).toBe('a')
    const effectivePick = (document: WorkflowDocument, path = ['instance'], root: string = document.root) =>
      occurrenceDynamicView(document, resolve, path, root).dynamic.get('secondary')?.mode?.selected ??
      document.graphs.g0!.nodes.secondary!.dynamic?.mode?.selected
    if (mixedBoundary) expect(deriveBoundarySchema(test.document.graphs.parent!, documentResolver(test.document, resolve)).diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(effectivePick(test.document, ['instance'], 'parent')).toBe(callerPick ?? survivor)
    expect(effectivePick(test.document, ['inherited', 'instance'], 'outer')).toBe(
      delivery === 'enclosing' || savedLosing ? 'a' : (callerPick ?? survivor),
    )
    expect(effectivePick(test.document, ['overridden', 'instance'], 'outer')).toBe(mixed ? 'a' : delivery === 'nested-local' ? survivor : 'b')
    const plan = test.replace(['primary'], target)
    expect(shown(test.store.doc).choices?.publicMode).toBe(callerPick ?? survivor)
    if (dependent)
      expect(shown(test.store.doc).choices?.publicAux).toBe(reactivating || linkedBoundary ? 'a' : survivor === 'b' && callerPick === undefined ? 'b' : 'a')
    if (reactivating) expect(shown(test.store.doc).choices?.publicAux2).toBe('b')
    const activeField = (callerPick ?? survivor) === 'b' ? 'publicMode.bias' : 'publicMode.gain'
    expect(shown(test.store.doc).items.some((item) => item.kind === 'input' && item.apiName === activeField)).toBe(true)
    expect(test.store.doc.graphs.parent!.nodes.instance!.values).toEqual({ 'publicMode.gain': 0.75 })
    const lost = survivor === 'b' && callerPick === undefined && delivery !== 'enclosing' && !savedLosing
    expect(plan.callerLosses).toHaveLength(
      lost
        ? mixedBoundary
          ? (viaNet ? 2 : 1) * (linkedBoundary ? 2 : 1)
          : dependent
          ? delivery === 'dependent-boundary'
            ? 1
            : 2
          : delivery === 'direct' || delivery === 'net' || delivery === 'nested-local' || delivery === 'nested-forwarded' || delivery === 'nested-saved' || mixed
            ? mixed && viaNet ? 2 : 1
            : 0
        : 0,
    )
    expect(test.store.doc.graphs.parent!.links).toEqual(
      delivery === 'dependent-reactivating'
        ? { aux: test.document.graphs.parent!.links.aux }
        : lost && !linkedBoundary && (delivery === 'direct' || delivery === 'nested-local' || delivery === 'nested-forwarded' || delivery === 'nested-saved' || dependent)
          ? {}
          : test.document.graphs.parent!.links,
    )
    expect(test.store.doc.graphs.parent!.nets.caller?.sinks ?? []).toEqual(
      lost && viaNet && !mixed
        ? reactivating
          ? [{ node: 'instance', port: 'publicAux.gain' }]
          : []
        : (test.document.graphs.parent!.nets.caller?.sinks ?? []),
    )
    expect(test.store.doc.graphs.parent!.boundary!.body).toEqual(
      test.document.graphs.parent!.boundary!.body.filter(
        (row) =>
          !(lost && (delivery === 'boundary' || delivery === 'dependent-boundary') && row.kind === 'input' && row.id === 'forwardedGain'),
      ),
    )
    expect(plan.rowLosses).toEqual(
      lost && (delivery === 'boundary' || delivery === 'dependent-boundary')
        ? [{ graphId: 'parent', side: 'inputs', itemId: 'forwardedGain', label: 'forwardedGain' }]
        : [],
    )
    expect(test.store.doc.graphs.g0!.nodes.secondary!.dynamic).toEqual({ mode: { selected: survivor } })
    expect(effectivePick(test.store.doc, ['instance'], 'parent')).toBe(callerPick ?? survivor)
    expect(effectivePick(test.store.doc, ['inherited', 'instance'], 'outer')).toBe(
      delivery === 'enclosing' || savedLosing ? 'a' : (callerPick ?? survivor),
    )
    expect(effectivePick(test.store.doc, ['overridden', 'instance'], 'outer')).toBe(mixed ? 'a' : delivery === 'nested-local' ? survivor : 'b')
    expect(test.store.doc.graphs.outer).toEqual(test.document.graphs.outer)
    if (mixedBoundary) {
      const deliveries = (node: string) => effectiveOccurrenceTopology(test.store.doc, resolve, { instancePath: [], node: asNodeId(node) })
      const kept = deliveries('overridden')
      expect(deliveries('inherited').projectedParentLinks.map((wire) => wire.to.endpoint)).toEqual([{ kind: 'port', node: 'source', port: 'keep' }])
      if (viaNet) expect(deliveries('inheritedAgain').projectedParentLinks.map((wire) => wire.to.endpoint)).toEqual([{ kind: 'port', node: 'source', port: 'keep' }])
      expect(kept.projectedParentLinks).toHaveLength(2)
      expect(kept.projectedParentLinks[0]!.to.endpoint).toMatchObject({ node: 'instance', port: 'publicAux.gain' })
      expect(kept.diagnostics).toEqual([])
      expect(deliveries('inherited').diagnostics).toEqual([])
      expect(occurrenceDynamicView(test.store.doc, resolve, ['inherited']).inputPorts.get('instance') ?? []).not.toContain('publicAux.gain')
      expect(occurrenceDynamicView(test.store.doc, resolve, ['overridden']).inputPorts.get('instance')).toContain('publicAux.gain')
      if (linkedBoundary) {
        expect(deliveries('inherited').links).toEqual([])
        if (viaNet) expect(deliveries('inheritedAgain').links).toEqual([])
        expect(kept.links.map((wire) => wire.to.endpoint)).toEqual([{ node: 'instance', port: 'publicMode.gain' }])
      }
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    } else if (savedLosing) {
      expect(plan.callerLosses).toEqual([])
      expect(plan.rowLosses).toEqual([])
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
      expect(test.store.doc.graphs.savedWrapper).toEqual(test.document.graphs.savedWrapper)
      expect(effectivePick(test.store.doc, ['kept', 'instance'], 'savedWrapper')).toBe('b')
      expect(test.store.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
    } else if (mixed || delivery === 'nested-saved') {
      const removed = effectiveOccurrenceTopology(test.store.doc, resolve, { instancePath: [], node: asNodeId('inherited') })
      const kept = delivery === 'nested-saved'
        ? effectiveOccurrenceTopology({ ...test.store.doc, root: test.store.doc.graphs.savedWrapper!.id }, resolve, { instancePath: [], node: asNodeId('kept') })
        : effectiveOccurrenceTopology(test.store.doc, resolve, { instancePath: [], node: asNodeId('overridden') })
      const isCallerWire = (wire: (typeof kept.links)[number]) =>
        'node' in wire.to.endpoint && wire.to.endpoint.node === 'instance' && 'port' in wire.to.endpoint && wire.to.endpoint.port === callerPort
      expect(removed.links.filter(isCallerWire)).toHaveLength(0)
      expect(kept.links.filter(isCallerWire)).toHaveLength(delivery === 'nested-saved' ? 0 : 1)
      expect(test.store.doc.occurrenceTopologies?.inherited?.suppressedDeliveries ?? []).toEqual(delivery === 'nested-saved' ? [] : [
        viaNet ? { kind: 'netSink', netId: 'caller', to: { node: 'instance', port: callerPort } } : { kind: 'link', linkId: 'caller' },
      ])
      if (mixed && viaNet) {
        expect(effectiveOccurrenceTopology(test.store.doc, resolve, { instancePath: [], node: asNodeId('inheritedAgain') }).links.filter(isCallerWire)).toHaveLength(0)
        expect(kept.links.some((wire) => 'node' in wire.to.endpoint && wire.to.endpoint.node === 'explicit')).toBe(true)
      }
      if (delivery === 'nested-saved') {
        expect(effectivePick(test.store.doc, ['kept', 'instance'], 'savedWrapper')).toBe('a')
        expect(test.store.doc.graphs.savedWrapper).toEqual(test.document.graphs.savedWrapper)
      }
    }
    test.undo()
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    expect(test.store.doc.occurrenceTopologies).toEqual(test.document.occurrenceTopologies)
  })

  it.each([
    ['secondary', true],
    ['secondary', false],
    ['primary', true],
    ['primary', false],
    ['both', true],
    ['both', false],
    ['named-primary', false],
    ['named-both', true],
    ['numbered-primary', false],
    ['numbered-both', true],
    ['named-primary', false, true],
    ['named-both', true, true],
    ['numbered-primary', false, true],
    ['numbered-both', true, true],
  ] as const)(
    'replaces %s construct fan-out bindings, compatible=%s, occurrence=%s, keeping surviving rows and callers',
    (selected, compatible, occurrence?: boolean) => {
      const named = selected.startsWith('named-')
      const differing = selected.startsWith('numbered-')
      const chosen = selected.replace(/^(named|numbered)-/, '')
      const group: BodyRow = {
        kind: 'group',
        id: 'images',
        value: input('image', 'IMAGE'),
        keys: named ? { kind: 'named', names: ['red', 'blue', 'green'] } : { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
        grows: 'button',
        minMembers: named ? 0 : 2,
        maxMembers: 3,
      }
      const old = schema('old', [group])
      const nested = schema('nested', [
        { kind: 'group', id: 'outer', member: [group], keys: { kind: 'named', names: ['slot'] }, grows: 'button', minMembers: 0 },
      ])
      const target = schema('target', compatible ? [{ ...group, id: 'pictures' }] : [])
      const remote = schema('remote', [output('out', 'IMAGE')])
      const caller = link('caller', 'source', 'out', 'instance', named ? 'publicImages.green' : 'publicImages.image7')
      const test = fixture(
        [old, nested, target, remote],
        { primary: 'old', secondary: 'old' },
        [],
        {
          nodes: Object.fromEntries(
            ['primary', 'secondary'].map((id) => [
              id,
              {
                id,
                type: selected === 'named-both' && id === 'primary' ? 'nested' : 'old',
                values: {},
                dynamic: {
                  [selected === 'named-both' && id === 'primary' ? 'outer.slot.images' : 'images']: {
                    members: named
                      ? [id === 'primary' ? 'red' : 'blue']
                      : differing
                        ? id === 'primary'
                          ? ['image2', 'image3']
                          : ['image5']
                        : ['image7'],
                    seq: differing ? (id === 'primary' ? 4 : 9) : 8,
                  },
                  ...(selected === 'named-both' && id === 'primary' ? { outer: { members: ['slot'], seq: 0 } } : {}),
                },
              },
            ]),
          ),
          boundary: {
            body: [
              {
                kind: 'input',
                id: 'publicImages',
                displayName: 'Public images',
                binds: { kind: 'construct', node: 'primary', port: selected === 'named-both' ? 'outer.slot.images' : 'images' },
                alsoBinds: [{ kind: 'construct', node: 'secondary', port: 'images' }],
              },
            ],
          },
        },
        {
          root: 'parent',
          view: { graphs: {} },
          graphs: {
            parent: {
              id: 'parent',
              name: 'Parent',
              nextOrdinal: 0,
              nodes: {
                instance: {
                  id: 'instance',
                  type: '#g0',
                  values: named ? { 'publicImages.green': 'saved caller value' } : {},
                  dynamic: { publicImages: { members: [named ? 'green' : 'image7'], seq: 8 } },
                },
                source: { id: 'source', type: 'remote', values: {} },
              },
              links: { caller },
              nets: {},
              reroutes: {},
            },
          },
        },
        occurrence ? { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true } : undefined,
      )
      const resolve = (type: string) => [old, nested, target, remote].find((schema) => schema.type === type)
      expect(deriveBoundarySchema(test.document.graphs.g0!, resolve).diagnostics).toEqual([])
      const before = deriveBoundarySchema(test.document.graphs.g0!, resolve).schema!
      expect(elaborateInterface(before, test.document.graphs.parent!.nodes.instance!).diagnostics).toEqual([])
      const deliveries = (document: WorkflowDocument) =>
        effectiveOccurrenceTopology(document, documentResolver(document, resolve), { instancePath: [], node: 'instance' as never })!
          .projectedParentLinks.filter((wire) => wire.to.graphId === 'g0')
          .map((wire) => wire.to.endpoint)
      expect(deliveries(test.document)).toEqual([
        {
          node: 'primary',
          port:
            selected === 'named-both'
              ? 'outer.slot.images.green'
              : named
                ? 'images.green'
                : differing
                  ? 'images.image11'
                  : 'images.image15',
        },
        { node: 'secondary', port: named ? 'images.green' : differing ? 'images.image16' : 'images.image15' },
      ])
      const selection = chosen === 'both' ? ['primary', 'secondary'] : [chosen]
      const plan = test.replace(selection, target)
      expect(plan.losses).toEqual([])
      const graph = test.store.doc.graphs.g0!
      if (compatible || chosen !== 'both') {
        expect(plan.rowLosses).toEqual([])
        const row = graph.boundary!.body[0]!
        expect(row).toMatchObject({ id: 'publicImages', displayName: 'Public images' })
        if (row.kind !== 'input') throw new Error('Expected the public input row')
        expect([row.binds, ...(row.alsoBinds ?? [])]).toEqual([
          ...(chosen === 'secondary' ? [{ kind: 'construct', node: 'primary', port: 'images' }] : []),
          ...(compatible ? [{ kind: 'construct', node: 'n100', port: 'pictures' }] : []),
          ...(chosen === 'primary' ? [{ kind: 'construct', node: 'secondary', port: 'images' }] : []),
        ])
        expect(test.store.doc.graphs.parent!.links.caller).toEqual(caller)
        expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
        expect(
          elaborateInterface(deriveBoundarySchema(graph, resolve).schema!, test.store.doc.graphs.parent!.nodes.instance!).diagnostics,
        ).toEqual([])
        expect(deliveries(test.store.doc)).toEqual([
          ...(chosen === 'secondary' ? [{ node: 'primary', port: 'images.image15' }] : []),
          ...(compatible ? [{ node: 'n100', port: named ? 'pictures.green' : differing ? 'pictures.image11' : 'pictures.image15' }] : []),
          ...(chosen === 'primary'
            ? [{ node: 'secondary', port: named ? 'images.green' : differing ? 'images.image16' : 'images.image15' }]
            : []),
        ])
      } else {
        expect(plan.rowLosses).toEqual([{ side: 'inputs', itemId: 'publicImages', label: 'Public images' }])
        expect(graph.boundary!.body).toEqual([])
        expect(test.store.doc.graphs.parent!.links).toEqual({})
      }
      if (compatible)
        expect(graph.nodes.n100!.dynamic!.pictures).toEqual({
          members: named ? ['blue'] : differing ? ['image2', 'image3'] : ['image7'],
          seq: differing ? 4 : 8,
        })
      expect(deriveBoundarySchema(graph, resolve).diagnostics).toEqual([])
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    },
  )

  it('prefers same-name slots, preserves complete output fan-out, and lists only unmatched wires', () => {
    const source = schema('source', [output('out', 'IMAGE')])
    const sink = schema('sink', [input('in', 'IMAGE')])
    const old = schema('old', [input('detail', 'IMAGE'), input('image', 'IMAGE'), output('other', 'IMAGE'), output('result', 'IMAGE')])
    const target = schema('target', [
      { ...input('detail', 'IMAGE'), socketless: true },
      input('image', 'IMAGE'),
      input('fallback', 'IMAGE'),
      output('result', 'IMAGE'),
    ])
    const test = fixture(
      [source, sink, old, target],
      { sourceImage: 'source', sourceDetail: 'source', old: 'old', sinkOne: 'sink', sinkTwo: 'sink', sinkLost: 'sink' },
      [
        link('detail', 'sourceDetail', 'out', 'old', 'detail'),
        link('image', 'sourceImage', 'out', 'old', 'image'),
        link('one', 'old', 'result', 'sinkOne', 'in'),
        link('two', 'old', 'result', 'sinkTwo', 'in'),
        link('lost', 'old', 'other', 'sinkLost', 'in'),
      ],
    )
    const plan = test.replace(['old'], target)
    const graph = test.store.doc.graphs.g0!
    expect(graph.links.detail!.to).toEqual({ node: 'n100', port: 'fallback' })
    expect(graph.links.image!.to).toEqual({ node: 'n100', port: 'image' })
    expect(graph.links.one!.from).toEqual({ node: 'n100', port: 'result' })
    expect(graph.links.two!.from).toEqual({ node: 'n100', port: 'result' })
    expect(graph.links.lost).toBeUndefined()
    expect(plan.losses.map((wire) => wire.id)).toEqual(['lost'])
    expect(graph.nodes.old).toBeUndefined()
    expect(graph.nodes.n100!.type).toBe('target')
    test.undo()
  })

  it('moves a broad-pin match to keep a later narrow wire instead of needlessly losing it', () => {
    const source = schema('source', [output('image', 'IMAGE'), output('mask', 'MASK')])
    const old = schema('old', [input('picture', 'IMAGE'), input('matte', 'MASK')])
    const target = schema('target', [
      { kind: 'input', id: 'any', type: { kind: 'wildcard' }, optional: false },
      input('onlyImage', 'IMAGE'),
    ])
    const test = fixture([source, old, target], { source: 'source', old: 'old' }, [
      link('image', 'source', 'image', 'old', 'picture'),
      link('mask', 'source', 'mask', 'old', 'matte'),
    ])
    expect(test.replace(['old'], target).losses).toEqual([])
    expect(test.store.doc.graphs.g0!.links.image!.to).toEqual({ node: 'n100', port: 'onlyImage' })
    expect(test.store.doc.graphs.g0!.links.mask!.to).toEqual({ node: 'n100', port: 'any' })
    test.undo()
  })

  it.each(['input', 'output', 'both', 'dynamic'] as const)(
    'reassigns earlier MatchType pins to retain every wire, interface=%s',
    (sides) => {
      const variable = { kind: 'variable' as const, templateId: 'T' }
      const row = (id: string, type: string): InputSpec | OutputSpec =>
        sides === 'output' || (sides === 'both' && (id === 'y' || id === 'z')) ? output(id, type) : input(id, type)
      const old = schema('old', [row('x', 'MASK'), row('y', 'IMAGE'), row('z', 'IMAGE')])
      const target = schema('target', [
        { ...row('x', 'MASK'), type: variable },
        ...(sides === 'dynamic'
          ? [
              {
                kind: 'group' as const,
                id: 'images',
                value: { ...input('image', 'IMAGE'), type: variable },
                keys: { kind: 'numbered' as const, prefix: 'image', start: 0, pad: 0 },
                grows: 'link' as const,
                minMembers: 0,
              },
            ]
          : [{ ...row('y', 'IMAGE'), type: variable }, row('z', 'IMAGE')]),
        row('w', 'MASK'),
      ])
      const remote = schema('remote', [
        input('x', 'MASK'),
        input('y', 'IMAGE'),
        input('z', 'IMAGE'),
        output('image', 'IMAGE'),
        output('mask', 'MASK'),
      ])
      const test = fixture(
        [old, target, remote],
        { old: 'old', source: 'remote', sink: 'remote' },
        ['x', 'y', 'z'].map((port) =>
          row(port, 'IMAGE').kind === 'input'
            ? link(port, 'source', port === 'x' ? 'mask' : 'image', 'old', port)
            : link(port, 'old', port, 'sink', port),
        ),
      )
      expect(test.replace(['old'], target).losses).toEqual([])
      const graph = test.store.doc.graphs.g0!
      for (const [port, targetPort] of [
        ['x', 'w'],
        ['y', sides === 'dynamic' ? 'images.image0' : 'y'],
        ['z', sides === 'dynamic' ? 'images.image1' : 'z'],
      ] as const) {
        expect(graph.links[port]![row(port, 'IMAGE').kind === 'input' ? 'to' : 'from']).toEqual({ node: 'n100', port: targetPort })
      }
      const resolve = (type: string) => [old, target, remote].find((item) => item.type === type)
      expect([...solveGraphTypes(graph, resolve).linkVerdicts.values()]).not.toContain('mismatch')
      test.undo()
    },
  )

  it.each([false, true])(
    'replaces a selection using only boundary wires and restores its values and internal wires, rerouted=%s',
    (rerouted) => {
      const source = schema('source', [output('image', 'IMAGE'), output('mask', 'MASK')])
      const first = schema('first', [input('image', 'IMAGE'), output('latent', 'LATENT')])
      const second = schema('second', [input('latent', 'LATENT'), input('mask', 'MASK'), output('text', 'STRING')])
      const sink = schema('sink', [input('text', 'STRING')])
      const target = schema('target', [input('image', 'IMAGE'), input('mask', 'MASK'), output('text', 'STRING')])
      const test = fixture(
        [source, first, second, sink, target],
        { source: 'source', old: 'first', second: 'second', sink: 'sink' },
        [
          link('image', 'source', 'image', 'old', 'image'),
          link('mask', 'source', 'mask', 'second', 'mask'),
          ...(rerouted
            ? [
                { id: 'internal', from: { node: 'old', port: 'latent' }, to: { reroute: 'r1' } },
                { id: 'internalTail', from: { reroute: 'r1' }, to: { node: 'second', port: 'latent' } },
              ]
            : [link('internal', 'old', 'latent', 'second', 'latent')]),
          link('text', 'second', 'text', 'sink', 'text'),
        ],
        rerouted ? { reroutes: { r1: { id: 'r1' } } } : {},
      )
      expect(replacementSearchRequirements(test.scene(test.document), new Set(['old', 'second']))).toEqual({
        initialInputTypes: ['IMAGE', 'MASK'],
        initialOutputTypes: ['STRING'],
      })
      expect(test.replace(['old', 'second'], target).losses).toEqual([])
      const graph = test.store.doc.graphs.g0!
      expect(Object.keys(graph.nodes).sort()).toEqual(['n100', 'sink', 'source'])
      expect(Object.values(graph.links)).toEqual([
        link('image', 'source', 'image', 'n100', 'image'),
        link('mask', 'source', 'mask', 'n100', 'mask'),
        link('text', 'n100', 'text', 'sink', 'text'),
      ])
      test.undo()
      expect(test.store.redo()).toBe(true)
      expect(test.store.doc.graphs.g0!.nodes.n100!.type).toBe('target')
    },
  )

  it('replaces an unwired node with its own kind using fresh defaults and restores its saved values with one undo', () => {
    const old = schema('old', [{ ...input('strength', 'FLOAT'), widget: { widgetType: 'FLOAT', options: {}, default: 0.5 } }])
    const test = fixture([old], { old: 'old' }, [], { nodes: { old: { id: 'old', type: 'old', values: { strength: 0.9 } } } })
    expect(test.replace(['old'], old).losses).toEqual([])
    expect(Object.keys(test.store.doc.graphs.g0!.nodes)).toEqual(['n100'])
    expect(test.store.doc.graphs.g0!.nodes.n100!.values).toEqual({ strength: 0.5 })
    expect(test.store.doc.view.graphs.g0!.nodes.n100!.position).toEqual({ x: 80, y: 130 })
    test.undo()
  })

  it.each(['pins', 'groups', 'chain', 'oscillating'])('rematches a connection-led choice or refuses an unstable interface, %s', (mode) => {
    const image = schema('image', [output('out', 'IMAGE')])
    const mask = schema('mask', [output('out', 'MASK')])
    const old = schema('old', [input('image', 'IMAGE'), input('mask', 'MASK')])
    const optionRows = (prefix: string): readonly BodyRow[] =>
      mode === 'groups'
        ? [
            {
              kind: 'group',
              id: 'items',
              value: input('mask', 'MASK'),
              keys: { kind: 'numbered', prefix, start: 0, pad: 0 },
              grows: 'link',
              minMembers: 0,
            },
          ]
        : [input(prefix, 'MASK')]
    const target = schema('target', [
      input('trigger', 'IMAGE'),
      {
        kind: 'choice',
        id: 'mode',
        required: true,
        shared: [],
        leader:
          mode === 'oscillating'
            ? '"wired" if linked(mode.before) else "plain"'
            : mode === 'chain'
              ? '"b" if linked(mode.a) else "c" if linked(mode.b) else "d" if linked(mode.c) or linked(mode.d) else "a"'
              : '"wired" if linked(trigger) else "plain"',
        options:
          mode === 'chain'
            ? ['a', 'b', 'c', 'd'].map((key) => ({ key, rows: optionRows(key) }))
            : [
                { key: 'plain', rows: optionRows('before') },
                { key: 'wired', rows: optionRows('after') },
              ],
      },
    ])
    const test = fixture([image, mask, old, target], { image: 'image', mask: 'mask', old: 'old' }, [
      link('imageWire', 'image', 'out', 'old', 'image'),
      link('maskWire', 'mask', 'out', 'old', 'mask'),
    ])
    if (mode === 'oscillating' || mode === 'chain') {
      const selection = new Set(['old'])
      const plan = replacementSlotMappings(
        test.scene(test.document),
        selection,
        target,
        test.document.graphs.g0!,
        (type) => [image, mask, old, target].find((schema) => schema.type === type),
        test.document, builtInWidgetLooks,
      )
      expect(plan.stable).toBe(false)
      expect(replacementSelectionInvocation(test.document.graphs.g0!, selection, target, 'n100', { x: 80, y: 130 }, plan)).toBeUndefined()
      expect(test.store.doc).toEqual(test.document)
      expect(test.store.canUndo).toBe(false)
      return
    }
    expect(test.replace(['old'], target).losses).toEqual([])
    expect(test.store.doc.graphs.g0!.links.imageWire!.to).toEqual({ node: 'n100', port: 'trigger' })
    expect(test.store.doc.graphs.g0!.links.maskWire!.to).toEqual({
      node: 'n100',
      port: mode === 'groups' ? 'mode.items.after0' : 'mode.after',
    })
    if (mode === 'groups') expect(test.store.doc.graphs.g0!.nodes.n100!.dynamic!['mode.items']!.members).toEqual(['after0'])
    test.undo()
  })

  it('grows separate dynamic member inputs instead of losing compatible incoming wires', () => {
    const source = schema('source', [output('out', 'IMAGE')])
    const old = schema('old', [input('first', 'IMAGE'), input('second', 'IMAGE'), input('third', 'IMAGE')])
    const target = schema('target', [
      {
        kind: 'group',
        id: 'images',
        value: input('image', 'IMAGE'),
        keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
        grows: 'link',
        minMembers: 0,
      },
    ])
    const test = fixture([source, old, target], { a: 'source', b: 'source', c: 'source', old: 'old' }, [
      link('first', 'a', 'out', 'old', 'first'),
      link('second', 'b', 'out', 'old', 'second'),
      link('third', 'c', 'out', 'old', 'third'),
    ])
    expect(test.replace(['old'], target).losses).toEqual([])
    expect(Object.values(test.store.doc.graphs.g0!.links).map((wire) => wire.to)).toEqual([
      { node: 'n100', port: 'images.image0' },
      { node: 'n100', port: 'images.image1' },
      { node: 'n100', port: 'images.image2' },
    ])
    expect(test.store.doc.graphs.g0!.nodes.n100!.dynamic!.images!.members).toEqual(['image0', 'image1', 'image2'])
    test.undo()
  })

  it.each([false, true])('keeps named nets, reroute legs and subgraph boundary bindings, occurrence=%s', (occurrence) => {
    const source = schema('source', [output('image', 'IMAGE')])
    const sink = schema('sink', [input('image', 'IMAGE')])
    const old = schema('old', [input('net', 'IMAGE'), input('image', 'IMAGE'), input('routed', 'IMAGE'), output('image', 'IMAGE')])
    const target = schema('target', [input('net', 'IMAGE'), input('image', 'IMAGE'), input('routed', 'IMAGE'), output('image', 'IMAGE')])
    const test = fixture(
      [source, sink, old, target],
      { source: 'source', old: 'old', netSink: 'sink', rerouteSink: 'sink' },
      [
        { id: 'outLeg', from: { node: 'old', port: 'image' }, to: { reroute: 'r1' } },
        { id: 'tail', from: { reroute: 'r1' }, to: { node: 'rerouteSink', port: 'image' } },
        { id: 'inLeg', from: { reroute: 'r2' }, to: { node: 'old', port: 'routed' } },
      ],
      {
        reroutes: { r1: { id: 'r1' }, r2: { id: 'r2' } },
        nets: {
          incomingNet: {
            id: 'incomingNet',
            name: 'Incoming',
            source: { node: 'source', port: 'image' },
            sinks: [{ node: 'old', port: 'net' }],
          },
          outgoingNet: {
            id: 'outgoingNet',
            name: 'Outgoing',
            source: { node: 'old', port: 'image' },
            sinks: [{ node: 'netSink', port: 'image' }],
          },
        },
        boundary: {
          body: [
            { kind: 'input', id: 'exposedInput', binds: { kind: 'port', node: 'old', port: 'image' } },
            { kind: 'input', id: 'routedInput', binds: { kind: 'port', node: 'old', port: 'routed', viaReroute: 'r2' } },
            { kind: 'output', id: 'exposedOutput', binds: { kind: 'port', node: 'old', port: 'image' } },
          ],
        },
      },
      occurrence
        ? {
            root: 'parent',
            graphs: {
              parent: {
                id: 'parent',
                name: 'Parent',
                nextOrdinal: 0,
                nets: {},
                reroutes: {},
                nodes: {
                  first: { id: 'first', type: '#g0', values: {} },
                  second: { id: 'second', type: '#g0', values: {} },
                  source: { id: 'source', type: 'source', values: {} },
                  sink: { id: 'sink', type: 'sink', values: {} },
                },
                links: {
                  incoming: link('incoming', 'source', 'image', 'first', 'exposedInput'),
                  outgoing: link('outgoing', 'first', 'exposedOutput', 'sink', 'image'),
                },
              },
            },
          }
        : {},
      occurrence ? { owner: { instancePath: [], node: 'first' as never }, plannerAvailable: true } : undefined,
    )
    if (occurrence) expect(test.scene(test.document).links.filter((wire) => wire.effectiveIdentity?.kind === 'parentLeg')).toHaveLength(2)
    expect(test.replace(['old'], target).losses).toEqual([])
    const graph = test.store.doc.graphs.g0!
    expect(graph.nets.incomingNet!.sinks).toEqual([{ node: 'n100', port: 'net' }])
    expect(graph.nets.outgoingNet!.source).toEqual({ node: 'n100', port: 'image' })
    expect(graph.nets.outgoingNet!.sinks).toEqual([{ node: 'netSink', port: 'image' }])
    expect(graph.links.outLeg!.from).toEqual({ node: 'n100', port: 'image' })
    expect(graph.links.outLeg!.to).toEqual({ reroute: 'r1' })
    expect(graph.links.tail).toEqual(test.document.graphs.g0!.links.tail)
    expect(graph.links.inLeg!.to).toEqual({ node: 'n100', port: 'routed' })
    expect(graph.boundary!.body).toEqual([
      { kind: 'input', id: 'exposedInput', binds: { kind: 'port', node: 'n100', port: 'image' } },
      { kind: 'input', id: 'routedInput', binds: { kind: 'port', node: 'n100', port: 'routed', viaReroute: 'r2' } },
      { kind: 'output', id: 'exposedOutput', binds: { kind: 'port', node: 'n100', port: 'image' } },
    ])
    if (occurrence) {
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
      expect(test.scene(test.store.doc).links.filter((wire) => wire.effectiveIdentity?.kind === 'parentLeg')).toMatchObject([
        { from: { kind: 'boundary', side: 'inputs', item: 'exposedInput' }, to: { kind: 'port', node: 'n100', port: 'image' } },
        { from: { kind: 'port', node: 'n100', port: 'image' }, to: { kind: 'boundary', side: 'outputs', item: 'exposedOutput' } },
      ])
    }
    test.undo()
  })

  it.each([false, true])('keeps a list output feeding a list-accepting input, rerouted=%s', (rerouted) => {
    const old = schema('old', [{ kind: 'output', id: 'images', type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } }])
    const target = schema('target', old.body)
    const sink = schema('sink', [{ ...input('images', 'IMAGE'), acceptsList: true }])
    const test = fixture(
      [old, target, sink],
      { old: 'old', sink: 'sink' },
      rerouted
        ? [
            { id: 'head', from: { node: 'old', port: 'images' }, to: { reroute: 'r1' } },
            { id: 'tail', from: { reroute: 'r1' }, to: { node: 'sink', port: 'images' } },
          ]
        : [link('head', 'old', 'images', 'sink', 'images')],
      rerouted ? { reroutes: { r1: { id: 'r1' } } } : {},
    )
    expect(test.replace(['old'], target).losses).toEqual([])
    expect(test.store.doc.graphs.g0!.links.head!.from).toEqual({ node: 'n100', port: 'images' })
    if (rerouted) expect(test.store.doc.graphs.g0!.links.tail).toEqual(test.document.graphs.g0!.links.tail)
    else expect(test.store.doc.graphs.g0!.links.head!.to).toEqual({ node: 'sink', port: 'images' })
    test.undo()
  })

  it.each([false, true].flatMap((routed) => [false, true].flatMap((lossy) =>
    (['gather', 'compact', 'last', 'flatten'] as const).map((role) => ({ routed, lossy, role })))))(
    'keeps repeated outputs despite unrelated caller errors, routed=$routed lossy=$lossy role=$role', ({ routed, lossy, role }) => {
      const list = { kind: 'list' as const, element: { kind: 'concrete' as const, name: 'FLOAT' } }
      const bodyOutput = (id: string) => ({ ...output(id, 'FLOAT'), ...(role === 'flatten' ? { type: list } : {}) })
      const old = schema('old', [input('item', 'FLOAT'), bodyOutput('kept'), bodyOutput('dropped')])
      const target = schema('target', [input('item', 'FLOAT'), bodyOutput('kept'), ...(lossy ? [] : [bodyOutput('dropped')])])
      const sink = schema('sink', [{ ...input('value', 'FLOAT'), ...(role === 'flatten' ? { type: list } : {}) }])
      const scalarSink = schema('scalarSink', [input('value', 'FLOAT')])
      const source = schema('source', [{ ...output('value', 'FLOAT'), type: list }])
      const callerSink = schema('callerSink', [{ ...input('value', 'FLOAT'), ...(role === 'last' ? {} : { type: list }) }])
      const invalidSource = schema('invalidSource', [output('value', 'STRING')])
      const unrelated = link('unrelated', 'invalid', 'value', 'invalidSink', 'value')
      const unresolved = link('unresolvedWire', 'unresolved', 'value', 'unresolvedSink', 'value')
      const keep = link('keep', 'old', 'kept', 'sink', 'value')
      const drop = { id: 'drop', from: { node: 'old', port: 'dropped' }, to: routed ? { reroute: 'r' } : { node: 'sink2', port: 'value' } }
      const tail = { id: 'tail', from: { reroute: 'r' }, to: { node: 'sink2', port: 'value' } }
      const callerKeep = link('callerKeep', 'instance', 'kept', 'sink', 'value')
      const callerDrop = link('callerDrop', 'instance', 'dropped', 'sink2', 'value')
      const test = fixture([old, target, sink, scalarSink, source, callerSink, invalidSource], { old: 'old', sink: 'sink', sink2: 'sink' },
        [keep, drop, ...(routed ? [tail] : [])], {
          reroutes: routed ? { r: { id: 'r' } } : {},
          boundary: { body: [
            { kind: 'input', id: 'item', binds: { kind: 'port', node: 'old', port: 'item' } },
            { kind: 'output', id: 'kept', binds: { kind: 'port', node: 'old', port: 'kept' } },
            { kind: 'output', id: 'dropped', binds: { kind: 'port', node: 'old', port: 'dropped' } },
          ] },
        }, {
          root: 'parent', graphs: { parent: { id: 'parent', name: 'Repeated caller', nextOrdinal: 10,
            nodes: {
              instance: { id: 'instance', type: '#g0', values: {}, region: { kind: 'map', elementPorts: ['item'],
                ...(role === 'gather' ? {} : { outputRoles: { kept: { kind: role }, dropped: { kind: role } } }),
              } },
              source: { id: 'source', type: 'source', values: {} },
              sink: { id: 'sink', type: 'callerSink', values: {} }, sink2: { id: 'sink2', type: 'callerSink', values: {} },
              invalid: { id: 'invalid', type: 'invalidSource', values: {} }, invalidSink: { id: 'invalidSink', type: 'scalarSink', values: {} },
              unresolved: { id: 'unresolved', type: 'missing', values: {} }, unresolvedSink: { id: 'unresolvedSink', type: 'scalarSink', values: {} },
            },
            links: { incoming: link('incoming', 'source', 'value', 'instance', 'item'), callerKeep, callerDrop, unrelated, unresolvedWire: unresolved }, nets: {}, reroutes: {},
          } },
        }, { owner: { instancePath: [], node: 'instance' as never }, plannerAvailable: true })
      const caller = solveOccurrenceTypes(test.document,
        (type) => [old, target, sink, scalarSink, source, callerSink, invalidSource].find((item) => item.type === type), 'parent', [])!
      expect(caller.linkVerdicts.get('unrelated' as never)).toBe('mismatch')
      expect(caller.linkVerdicts.get('unresolvedWire' as never)).toBe('unknown')
      const plan = test.replace(['old'], target)
      expect(plan.losses.map((wire) => wire.id)).toEqual(lossy ? ['drop'] : [])
      expect(plan.callerLosses.map(({ wire }) => wire.id)).toEqual(lossy ? ['callerDrop'] : [])
      expect(plan.rowLosses.map((row) => row.itemId)).toEqual(lossy ? ['dropped'] : [])
      expect(test.store.doc.graphs.g0!.links.keep!.from).toEqual({ node: 'n100', port: 'kept' })
      expect(test.store.doc.graphs.g0!.links.drop).toEqual(lossy ? undefined : { ...drop, from: { node: 'n100', port: 'dropped' } })
      if (routed) expect(test.store.doc.graphs.g0!.links.tail).toEqual(tail)
      expect(test.store.doc.graphs.parent!.links).toEqual({
        incoming: test.document.graphs.parent!.links.incoming, callerKeep, ...(lossy ? {} : { callerDrop }), unrelated, unresolvedWire: unresolved,
      })
      expect(test.store.doc.graphs.parent!.nodes.instance!.region).toEqual({ kind: 'map', elementPorts: ['item'],
        ...(role === 'gather' ? {} : { outputRoles: { kept: { kind: role }, ...(lossy ? {} : { dropped: { kind: role } }) } }),
      })
      test.undo()
      expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
    },
  )

  it.each(['last', 'state'] as const)('repairs unused %s output metadata or refuses a feedback change', (role) => {
    const old = schema('old', [input('item', 'FLOAT'), input('seed', 'FLOAT'), output('kept', 'FLOAT'), output('dropped', 'FLOAT')])
    const target = schema('target', [input('item', 'FLOAT'), input('seed', 'FLOAT'), output('kept', 'FLOAT')])
    const source = schema('source', [{ ...output('value', 'FLOAT'), type: {
      kind: 'list', element: { kind: 'concrete', name: 'FLOAT' },
    } }])
    const sink = schema('sink', [input('value', 'FLOAT')])
    const test = fixture([old, target, source, sink], { old: 'old' }, [], {
      boundary: { body: [
        { kind: 'input', id: 'item', binds: { kind: 'port', node: 'old', port: 'item' } },
        { kind: 'input', id: 'seed', binds: { kind: 'port', node: 'old', port: 'seed' } },
        { kind: 'output', id: 'kept', binds: { kind: 'port', node: 'old', port: 'kept' } },
        { kind: 'output', id: 'dropped', binds: { kind: 'port', node: 'old', port: 'dropped' } },
      ] },
    }, { root: 'parent', graphs: {
      parent: { id: 'parent', name: 'Workflow', nextOrdinal: 0,
        nodes: { instance: { id: 'instance', type: '#g0', values: {} } }, links: {}, nets: {}, reroutes: {},
      },
      unused: { id: 'unused', name: 'Unused caller', nextOrdinal: 0,
        nodes: {
          instance: { id: 'instance', type: '#g0', values: { saved: 7, seed: 0 }, dynamic: {},
            region: { kind: role === 'state' ? 'fold' : 'map', elementPorts: ['item'],
              ...(role === 'state' ? { statePorts: ['seed'] } : {}),
              outputRoles: { kept: { kind: 'last' }, dropped: role === 'state' ? { kind: 'state', statePort: 'seed' } : { kind: 'last' } },
            },
          },
          source: { id: 'source', type: 'source', values: {} }, sink: { id: 'sink', type: 'sink', values: {} },
        },
        links: { incoming: link('incoming', 'source', 'value', 'instance', 'item'),
          dropped: link('dropped', 'instance', 'dropped', 'sink', 'value') }, nets: {}, reroutes: {},
      },
    } })
    if (role === 'state') {
      const plan = replacementSlotMappings(test.scene(test.document), new Set(['old']), target, test.document.graphs.g0!,
        (type) => [old, target, source, sink].find((item) => item.type === type), test.document, builtInWidgetLooks)
      expect(replacementSelectionInvocation(test.document.graphs.g0!, new Set(['old']), target, 'n100', { x: 80, y: 130 }, plan)).toBeUndefined()
      expect(test.store.doc).toEqual(test.document)
      return
    }
    const plan = test.replace(['old'], target)
    expect(plan.losses).toEqual([])
    expect(plan.callerLosses).toEqual([])
    expect(plan.rowLosses.map((row) => row.itemId)).toEqual(['dropped'])
    const unused = test.document.graphs.unused!
    expect(test.store.doc.graphs.unused).toEqual({ ...unused, links: { incoming: unused.links.incoming }, nodes: { ...unused.nodes,
      instance: { ...unused.nodes.instance!, region: { ...unused.nodes.instance!.region!, outputRoles: { kept: { kind: 'last' } } } },
    } })
    test.undo()
    expect(test.store.doc.graphs.unused).toEqual(unused)
    expect(test.store.doc.graphs.parent).toEqual(test.document.graphs.parent)
  })
})
