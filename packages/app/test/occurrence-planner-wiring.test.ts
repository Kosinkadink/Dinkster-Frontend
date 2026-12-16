import { describe, expect, it, vi } from 'vitest'
import { asGraphDefId, asLineageId, asNodeId, asPortId, coreCommandRegistry, DocumentStore, occurrenceKey, type NodeSchema, type OccurrenceRef, type WorkflowDocument, boundaryOf } from '@dinkster/core'
import type { OccurrenceLinkEndpoint } from '@dinkster/core'
import { asConnectionId, compile, documentResolver, loadDocument } from '@dinkster/core'
import { buildScene, defaultTokens } from '@dinkster/canvas'

vi.mock('lucide-solid', () => ({
  ArrowDown: {}, ArrowLeftRight: {}, ArrowUp: {}, Ban: {}, Camera: {}, Check: {}, Circle: {}, CirclePlay: {}, CircleSlash2: {}, Frame: {}, MessageCircleWarning: {}, Route: {}, Copy: {}, CopyPlus: {}, Dice5: {}, DraftingCompass: {}, Eye: {},
  FolderOpen: {}, Group: {}, Lock: {}, Maximize2: {}, Minimize2: {}, Palette: {}, Pencil: {}, Play: {}, Repeat: {}, RotateCcw: {}, SlidersHorizontal: {}, Square: {}, SquareDashed: {}, Trash2: {}, Ungroup: {}, VolumeX: {}, X: {},
}))

import { coreOccurrencePlanner, dispatchOccurrenceIntention } from '../src/CanvasHost.js'
import { measureNumbers } from '../../canvas/test/number-row.js'

const schema = (type: string, inputs: string[], outputs: string[]): NodeSchema => ({
  type, displayName: type, category: 'test', source: 'v3', isOutputNode: type === 'Sink',
  body: [
    ...inputs.map((id) => ({ kind: 'input' as const, id, type: { kind: 'concrete' as const, name: 'IMAGE' }, optional: true })),
    ...outputs.map((id) => ({ kind: 'output' as const, id, type: { kind: 'concrete' as const, name: 'IMAGE' } })),
  ],
})
const schemas: Record<string, NodeSchema> = {
  Src: schema('Src', [], ['out']),
  Sink: schema('Sink', ['in', 'other'], []),
}
const resolve = (type: string) => schemas[type]
const owner = (node: string): OccurrenceRef => ({ instancePath: [], node: asNodeId(node) })
const binding = (node = 'producerTwo') => ({ kind: 'port' as const, node: asNodeId(node), port: asPortId('out') })

function fixtureDocument(): WorkflowDocument {
  return {
    format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('occurrence-planner-wiring'),
    root: asGraphDefId('root'),
    graphs: {
      root: {
        id: asGraphDefId('root'), name: 'root',
        nodes: {
          a: { id: asNodeId('a'), type: '#body', values: {} },
          b: { id: asNodeId('b'), type: '#body', values: {} },
        },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
      },
      body: {
        id: asGraphDefId('body'), name: 'body',
        nodes: {
          producerOne: { id: asNodeId('producerOne'), type: 'Src', values: {} },
          producerTwo: { id: asNodeId('producerTwo'), type: 'Src', values: {} },
          sink: { id: asNodeId('sink'), type: 'Sink', values: {} },
        },
        links: {
          shared: {
            id: 'shared' as never,
            from: { node: asNodeId('producerOne'), port: asPortId('out') },
            to: { node: asNodeId('sink'), port: asPortId('in') },
          },
        },
        nets: {}, reroutes: {}, nextOrdinal: 2,
        boundary: boundaryOf([], [{ id: 'feed' as never, binds: binding() }]),
      },
    },
    view: { graphs: {} },
  }
}

const boundaryFrom = (target: OccurrenceRef): OccurrenceLinkEndpoint => ({
  kind: 'boundary', occurrence: target, address: { port: asPortId('feed') },
  route: [{ graph: asGraphDefId('body'), boundaryId: 'feed', binding: binding() }],
})
const bodyTo = (): OccurrenceLinkEndpoint => ({
  kind: 'body', endpoint: { node: asNodeId('sink'), port: asPortId('in') } as never,
})

describe('production occurrence planner wiring', () => {

  it('connects an entered outer counter through an open inner Repeat wall in one undoable edit', async () => {
    const integer = { kind: 'concrete', name: 'INT' } as const
    const int: NodeSchema = { type: 'Int', displayName: 'Int', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: integer, optional: false }, { kind: 'output', id: 'out', type: integer }] }
    const resolve = (type: string) => type === 'Int' ? int : schemas[type]
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'nested-counter', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nodes: {
          outer: { id: 'outer', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
        body: { id: 'body', name: 'Outer', nodes: {
          inner: { id: 'inner', type: '#nested', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        boundary: { body: [{ kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'result' } }] } },
        nested: { id: 'nested', name: 'Inner', nodes: { int: { id: 'int', type: 'Int', values: { value: 17 } } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
          boundary: { body: [{ kind: 'output', id: 'result', binds: { kind: 'port', node: 'int', port: 'out' } }] } },
      }, occurrenceTopologies: { 'outer.inner': {
        owner: { instancePath: ['outer'], node: 'inner' }, bodyGraph: 'nested', nextOrdinal: 1,
        links: { l0: { id: 'l0', from: { kind: 'body', endpoint: { node: '$region', port: 'index' } },
          to: { kind: 'body', endpoint: { node: 'int', port: 'value' } } } },
      } }, view: { graphs: { body: { nodes: { inner: { frame: { open: true } } } } } },
    }).document!
    const store = new DocumentStore(document, coreCommandRegistry())
    const scene = buildScene({ document, graphId: 'body', resolve: documentResolver(document, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers(),
      occurrence: { owner: owner('outer'), plannerAvailable: true } })
    const target = scene.nodes.find((node) => node.source?.nodeId === 'int')!
    const outcome = await dispatchOccurrenceIntention({
      document, resolver: resolve, scene, prepare: store.prepareDispatch.bind(store),
      intention: { kind: 'connect', owner: owner('outer'), bodyGraph: asGraphDefId('body'),
        from: { kind: 'body', endpoint: { node: asNodeId('$region'), port: asPortId('index') } },
        to: { kind: 'body', endpoint: { node: asNodeId(target.id), port: asPortId('value') } } },
      planner: coreOccurrencePlanner, dispatch: (invocation) => store.dispatch(invocation), report: () => {},
    })
    expect(outcome.ok, JSON.stringify(!outcome.ok ? outcome.diagnostics : undefined)).toBe(true)
    const result = compile({ document: store.doc, resolve, revision: 1, scope: { kind: 'full' },
      connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(result.ok, JSON.stringify(!result.ok ? result.diagnostics : undefined)).toBe(true)
    if (!result.ok) throw new Error('Nested counter did not compile')
    expect(result.artifact.dinksterGraph?.nodes.outer).toMatchObject({ region: { body: { nodes: {
      inner: { region: { inputs: { value: { $link: { node: '$region', output: 'index' } } },
        body: { nodes: { int: { inputs: { value: { $link: { node: '$region', output: 'value' } } } } } } } },
    } } } })
    const connected = store.doc
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs).toEqual(document.graphs)
    expect(store.doc.view).toEqual(document.view)
    expect(store.doc.occurrenceTopologies?.[occurrenceKey(owner('outer'))]?.links ?? {}).toEqual({})
    expect(store.doc.occurrenceTopologies?.['outer.inner']).toEqual(document.occurrenceTopologies?.['outer.inner'])
    expect(store.redo()).toBe(true)
    expect(store.doc).toEqual(connected)
  })

  it('commits a real occurrence-local connect through the core planner and one undo restores', async () => {
    const store = new DocumentStore(fixtureDocument(), coreCommandRegistry())
    const target = owner('a')
    const report = vi.fn()

    const outcome = await dispatchOccurrenceIntention({
      document: store.doc,
      resolver: resolve,
      intention: { kind: 'connect', owner: target, bodyGraph: asGraphDefId('body') as never, from: boundaryFrom(target), to: bodyTo() },
      planner: coreOccurrencePlanner,
      dispatch: (invocation) => store.dispatch(invocation),
      report,
    })

    expect(outcome.ok, JSON.stringify(!outcome.ok ? outcome.diagnostics : undefined)).toBe(true)
    expect(report).not.toHaveBeenCalled()
    const topology = store.doc.occurrenceTopologies![occurrenceKey(target)]!
    expect(Object.keys(topology.links)).toEqual(['l0'])
    expect(topology.suppressedDeliveries).toEqual([{ kind: 'link', linkId: 'shared' }])
    expect(store.doc.occurrenceTopologies![occurrenceKey(owner('b'))]).toBeUndefined()
    expect(store.doc.graphs[asGraphDefId('body')]!.links.shared).toBeDefined()

    expect(store.undo()).toBe(true)
    expect(store.doc.occurrenceTopologies?.[occurrenceKey(target)]?.links ?? {}).toEqual({})
  })

  it('refuses unresolvable intentions through the named planner diagnostic without dispatching', async () => {
    const store = new DocumentStore(fixtureDocument(), coreCommandRegistry())
    const target = owner('a')
    const dispatch = vi.fn()
    const report = vi.fn()

    const outcome = await dispatchOccurrenceIntention({
      document: store.doc,
      resolver: resolve,
      intention: {
        kind: 'connect', owner: target, bodyGraph: asGraphDefId('body') as never,
        from: boundaryFrom(target),
        to: { kind: 'body', endpoint: { node: asNodeId('missing'), port: asPortId('in') } as never },
      },
      planner: coreOccurrencePlanner,
      dispatch,
      report,
    })

    expect(outcome.ok).toBe(false)
    expect(dispatch).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledOnce()
    const codes = report.mock.calls[0]![0].map((diagnostic: { code: string }) => diagnostic.code)
    expect(codes).toEqual(['occurrence.link.planUnavailable'])
  })

})
