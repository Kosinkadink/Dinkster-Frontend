import { describe, expect, it } from 'vitest'
import { compile } from '../src/compile/compile.js'
import { effectiveOccurrenceTopology, type EffectiveLinkIdentity } from '../src/compile/effective-topology.js'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { createTransactionBuilder, executeCommand } from '../src/commands/contract.js'
import { occurrenceLinkPlanDigest, planOccurrenceLinkCommand } from '../src/commands/occurrence-link-commands.js'
import { planOccurrenceLinkMutation, type OccurrenceLinkIntention } from '../src/commands/occurrence-planner.js'
import { DocumentStore } from '../src/commands/store.js'
import { loadDocument } from '../src/format/migrate.js'
import type { Json, NodeData, OccurrenceLinkEndpoint, WorkflowDocument } from '../src/format/document.js'
import { asConnectionId, asGraphDefId, asLineageId, asNodeId, asPortId, occurrenceKey, type OccurrenceRef } from '../src/ids.js'
import type { NodeSchema } from '../src/schema/model.js'
import { elaborateInterface, elabInputsOf } from '../src/schema/elaborate.js'
import { boundaryItems, boundaryOf } from '../src/format/document.js'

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
  NumberSink: {
    ...schema('NumberSink', [], []), isOutputNode: true,
    body: [{ kind: 'input', id: 'in', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: {}, default: 0 } }],
  },
}
const resolve = (type: string) => schemas[type]
const owner = (node: string, instancePath: readonly string[] = []): OccurrenceRef => ({
  instancePath: instancePath.map(asNodeId), node: asNodeId(node),
})
const body = (endpoint: object): OccurrenceLinkEndpoint => ({ kind: 'body', endpoint: endpoint as never })
const binding = (node = 'producerTwo', port = 'out') => ({ kind: 'port' as const, node: asNodeId(node), port: asPortId(port) })

function document(nested = false): WorkflowDocument {
  const bodyGraph = {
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
    nets: {
      sharedNet: {
        id: 'sharedNet' as never, name: 'sharedNet',
        source: { node: asNodeId('producerOne'), port: asPortId('out') },
        sinks: [{ node: asNodeId('sink'), port: asPortId('other') }],
      },
    },
    reroutes: {}, nextOrdinal: 2,
    boundary: boundaryOf(
      [],
      [
        { id: 'feed' as never, binds: binding() },
        { id: 'feed1' as never, binds: binding('producerOne') },
      ],
    ),
  }
  const graphs: WorkflowDocument['graphs'] = nested
    ? {
        root: {
          id: asGraphDefId('root'), name: 'root',
          nodes: { outer: { id: asNodeId('outer'), type: '#mid', values: {} } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        },
        mid: {
          id: asGraphDefId('mid'), name: 'mid',
          nodes: { inner: { id: asNodeId('inner'), type: '#body', values: {} } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
          boundary: boundaryOf([], [{ id: 'outerFeed' as never, binds: binding('inner', 'feed') }]),
        },
        body: bodyGraph,
      }
    : {
        root: {
          id: asGraphDefId('root'), name: 'root',
          nodes: {
            a: { id: asNodeId('a'), type: '#body', values: {} },
            b: { id: asNodeId('b'), type: '#body', values: {} },
          },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        },
        body: bodyGraph,
      }
  return {
    format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('occurrence-commands'),
    root: asGraphDefId('root'), graphs, view: { graphs: {} },
  }
}

function directBoundary(target: OccurrenceRef, boundaryId = 'feed'): OccurrenceLinkEndpoint {
  const routeBinding = boundaryId === 'feed1' ? binding('producerOne') : binding()
  return {
    kind: 'boundary', occurrence: target, address: { port: asPortId(boundaryId) },
    route: [{ graph: asGraphDefId('body'), boundaryId, binding: routeBinding }],
  }
}

function chainedBoundary(): OccurrenceLinkEndpoint {
  return {
    kind: 'boundary', occurrence: owner('outer'), address: { port: asPortId('outerFeed') },
    route: [
      { graph: asGraphDefId('mid'), boundaryId: 'outerFeed', binding: binding('inner', 'feed') },
      { graph: asGraphDefId('body'), boundaryId: 'feed', binding: binding() },
    ],
  }
}

function planned(doc: WorkflowDocument, intent: Parameters<typeof planOccurrenceLinkCommand>[2]) {
  const { command: _command, ...fields } = intent
  const intention = {
    kind: intent.command.slice('occurrence.link.'.length),
    ...fields,
  } as OccurrenceLinkIntention
  const result = planOccurrenceLinkMutation(doc, resolve, intention)
  expect(result.ok, !result.ok ? JSON.stringify(result.diagnostics) : undefined).toBe(true)
  if (!result.ok) throw new Error('planner refused')
  return result
}

function localConnect(doc: WorkflowDocument, target: OccurrenceRef, from = directBoundary(target)) {
  return planned(doc, {
    command: 'occurrence.link.connect', owner: target, bodyGraph: 'body', from,
    to: body({ node: 'sink', port: 'in' }),
  })
}

describe('occurrence-local link commands', () => {

  it('refuses runtime deliveries to pinless fields through either boundary depth while keeping pinful deliveries editable', () => {
    const resolveCount = (type: string): NodeSchema | undefined => type === 'NumberSink'
      ? { ...schemas.NumberSink!, body: [
          { kind: 'input', id: 'in', type: { kind: 'concrete', name: 'INT' }, optional: false, socketless: true,
            widget: { widgetType: 'INT', options: {}, default: 3 } },
          { kind: 'input', id: 'other', type: { kind: 'concrete', name: 'INT' }, optional: false,
            widget: { widgetType: 'INT', options: {}, default: 0 } },
        ] }
      : type === 'Src' ? { ...schemas.Src!, body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] } : resolve(type)
    for (const nested of [false, true]) {
      const initial = document()
      const counted = {
        ...initial.graphs.body!, id: 'counted', nodes: { counter: { id: 'counter', type: 'NumberSink', values: { in: 3 } } },
        links: {}, nets: {}, boundary: { body: ['in', 'other'].map((id) => ({ kind: 'input', id, promoted: true, binds: { kind: 'port', node: 'counter', port: id } })) },
      }
      const doc = { ...initial, graphs: {
        ...initial.graphs, ...(nested ? { counted } : {}),
        body: { ...initial.graphs.body!, links: {}, nets: {}, nodes: {
          ...initial.graphs.body!.nodes,
          sink: { id: 'sink', type: nested ? '#counted' : 'NumberSink', values: { in: 3 } },
        } },
      } } as unknown as WorkflowDocument
      const store = new DocumentStore(doc, coreCommandRegistry())
      const intention = {
        kind: 'connect' as const, owner: owner('a'), bodyGraph: 'body', from: directBoundary(owner('a')),
        to: body({ node: 'sink', port: 'other' }),
      }
      const control = planOccurrenceLinkMutation(store.doc, resolveCount, intention)
      expect(control.ok).toBe(true)
      if (!control.ok) throw new Error('pinful connection refused')
      expect(store.dispatch(control.invocation).ok).toBe(true)
      const before = store.doc
      expect(planOccurrenceLinkMutation(store.doc, resolveCount, { ...intention, to: body({ node: 'sink', port: 'in' }) }).ok).toBe(false)
      const link: EffectiveLinkIdentity = { kind: 'occurrence', owner: owner('a'), linkId: 'l0' as never }
      expect(planOccurrenceLinkMutation(store.doc, resolveCount, {
        kind: 'rewire', owner: owner('a'), bodyGraph: 'body', link, to: body({ node: 'sink', port: 'in' }),
      }).ok).toBe(false)
      expect(store.doc).toBe(before)
      const source = planOccurrenceLinkMutation(store.doc, resolveCount, {
        kind: 'rewireSource', owner: owner('a'), bodyGraph: 'body', links: [link], from: directBoundary(owner('a'), 'feed1'),
      })
      expect(source.ok).toBe(true)
      if (!source.ok) throw new Error('pinful source rewire refused')
      expect(store.dispatch(source.invocation).ok).toBe(true)
      const compiled = compile({ document: store.doc, revision: 1, resolve: resolveCount, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'h' })
      expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
      if (!compiled.ok) throw new Error('compile refused')
      expect(compiled.artifact.prompt[nested ? 'a.sink.counter' : 'a.sink']!.inputs.in).toBe(3)
      expect(compiled.artifact.prompt[nested ? 'a.sink.counter' : 'a.sink']!.inputs.other).toEqual(['a.producerOne', 0])
    }
  })

  it.each([
    ['root direct', document(), owner('a'), directBoundary(owner('a'))],
    ['nested direct', document(true), owner('inner', ['outer']), directBoundary(owner('inner', ['outer']))],
    ['nested chained forwarding', document(true), owner('inner', ['outer']), chainedBoundary()],
  ])('connects, disconnects, rewires, and deletes for %s occurrences', (_label, initial, target, from) => {
    const store = new DocumentStore(initial as WorkflowDocument, coreCommandRegistry())
    const connect = localConnect(store.doc, target as OccurrenceRef, from as OccurrenceLinkEndpoint)
    const connected = store.dispatch(connect.invocation)
    expect(connected.ok, JSON.stringify(connected.diagnostics)).toBe(true)
    const key = occurrenceKey(target as OccurrenceRef)
    const topology = store.doc.occurrenceTopologies![key]!
    expect(Object.keys(topology.links)).toEqual(['l0'])
    expect(topology.suppressedDeliveries).toEqual([{ kind: 'link', linkId: 'shared' }])

    const localIdentity: EffectiveLinkIdentity = { kind: 'occurrence', owner: target as OccurrenceRef, linkId: 'l0' as never }
    const rewire = planned(store.doc, {
      command: 'occurrence.link.rewire', owner: target as OccurrenceRef, bodyGraph: 'body', link: localIdentity,
      to: body({ node: 'sink', port: 'other' }),
    })
    expect(store.dispatch(rewire.invocation).ok).toBe(true)
    expect(store.doc.occurrenceTopologies![key]!.links.l0!.to).toEqual(body({ node: 'sink', port: 'other' }))

    const source = planned(store.doc, {
      command: 'occurrence.link.rewireSource', owner: target as OccurrenceRef, bodyGraph: 'body', links: [localIdentity],
      from: directBoundary(target as OccurrenceRef, 'feed1'),
    })
    expect(store.dispatch(source.invocation).ok).toBe(true)
    expect(store.doc.occurrenceTopologies![key]!.links.l0!.from).toEqual(directBoundary(target as OccurrenceRef, 'feed1'))

    const disconnect = planned(store.doc, {
      command: 'occurrence.link.disconnect', owner: target as OccurrenceRef, bodyGraph: 'body', link: localIdentity,
    })
    expect(store.dispatch(disconnect.invocation).ok).toBe(true)
    expect(store.doc.occurrenceTopologies![key]!.links).toEqual({})
    expect(store.doc.occurrenceTopologies![key]!.nextOrdinal).toBe(1)

    expect(store.undo()).toBe(true)
    expect(store.doc.occurrenceTopologies![key]!.links.l0).toBeDefined()
    expect(store.redo()).toBe(true)
    expect(store.doc.occurrenceTopologies![key]!.links).toEqual({})
  })

  it('isolates sibling occurrences and keeps definition edits shared', () => {
    const initial = document()
    const store = new DocumentStore(initial, coreCommandRegistry())
    expect(store.dispatch(localConnect(store.doc, owner('a')).invocation).ok).toBe(true)
    expect(effectiveOccurrenceTopology(store.doc, resolve, owner('a')).links.map((link) => link.identity.kind)).toEqual(['definitionNetSink', 'occurrence'])
    expect(effectiveOccurrenceTopology(store.doc, resolve, owner('b')).links.map((link) => link.identity.kind)).toEqual(['definition', 'definitionNetSink'])
    expect(store.doc.graphs.body!.links).toEqual(initial.graphs.body!.links)
    expect(store.dispatch({
      command: 'link.connect', params: {
        graphId: 'body', from: { node: 'producerTwo', port: 'out' }, to: { node: 'sink', port: 'in' },
      },
    }).ok).toBe(false)
    expect(store.doc.occurrenceTopologies![occurrenceKey(owner('a'))]!.links.l0).toBeDefined()
  })

  it('suppresses shared link and net-sink deliveries without mutating definitions', () => {
    const initial = document()
    const store = new DocumentStore(initial, coreCommandRegistry())
    const shared: EffectiveLinkIdentity = { kind: 'definition', graphId: asGraphDefId('body'), linkId: 'shared' as never }
    const disconnect = planned(store.doc, { command: 'occurrence.link.disconnect', owner: owner('a'), bodyGraph: 'body', link: shared })
    expect(store.dispatch(disconnect.invocation).ok).toBe(true)
    expect(store.doc.graphs.body!.links.shared).toEqual(initial.graphs.body!.links.shared)
    const net: EffectiveLinkIdentity = {
      kind: 'definitionNetSink', graphId: asGraphDefId('body'), netId: 'sharedNet' as never,
      to: { node: asNodeId('sink'), port: asPortId('other') },
    }
    expect(store.dispatch(planned(store.doc, {
      command: 'occurrence.link.disconnect', owner: owner('a'), bodyGraph: 'body', link: net,
    }).invocation).ok).toBe(true)
    expect(store.doc.occurrenceTopologies!.a!.suppressedDeliveries).toEqual([
      { kind: 'link', linkId: 'shared' },
      { kind: 'netSink', netId: 'sharedNet', to: { node: 'sink', port: 'other' } },
    ])
  })

  it('suppresses one projected parent route without deleting its parent link', () => {
    const base = document()
    const projected: WorkflowDocument = {
      ...base,
      graphs: {
        ...base.graphs,
        root: {
          ...base.graphs.root!,
          nodes: {
            ...base.graphs.root!.nodes,
            rootProducer: { id: asNodeId('rootProducer'), type: 'Src', values: {} },
          },
          links: {
            parentLink: {
              id: 'parentLink' as never,
              from: { node: asNodeId('rootProducer'), port: asPortId('out') },
              to: { node: asNodeId('a'), port: asPortId('incoming') },
            },
          },
        },
        body: {
          ...base.graphs.body!,
          links: {},
          nets: {},
          keepUnusedPins: true,
          boundary: {
            body: [{
              kind: 'input',
              id: 'incoming' as never,
              binds: binding('sink', 'in'),
              alsoBinds: [binding('sink', 'other')],
            }, ...base.graphs.body!.boundary!.body.filter((entry) => entry.kind !== 'input')],
          },
        },
      },
    }
    const identity = effectiveOccurrenceTopology(projected, resolve, owner('a')).projectedParentLinks[0]!.identity
    expect(identity.kind).toBe('parentLeg')
    const store = new DocumentStore(projected, coreCommandRegistry())
    expect(store.dispatch(planned(store.doc, {
      command: 'occurrence.link.disconnect', owner: owner('a'), bodyGraph: 'body', link: identity,
    }).invocation).ok).toBe(true)
    expect(store.doc.graphs.root!.links.parentLink).toBeDefined()
    expect(store.doc.occurrenceTopologies!.a!.suppressedDeliveries?.[0]?.kind).toBe('projectedLeg')
    const detached = store.doc
    expect(effectiveOccurrenceTopology(detached, resolve, owner('a')).projectedParentLinks).toHaveLength(1)
    expect(store.dispatch(planned(store.doc, {
      command: 'occurrence.link.restore', owner: owner('a'), bodyGraph: 'body', link: identity,
    }).invocation).ok).toBe(true)
    expect(effectiveOccurrenceTopology(store.doc, resolve, owner('a')).projectedParentLinks).toHaveLength(2)
    expect(store.doc.graphs).toEqual(projected.graphs)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(detached)
    expect(store.redo()).toBe(true)
    expect(effectiveOccurrenceTopology(store.doc, resolve, owner('a')).projectedParentLinks).toHaveLength(2)
    expect(store.undo()).toBe(true)
    expect(store.dispatch({ command: 'graph.deleteItems', params: { graphId: 'body', nodeIds: ['sink'] } }).ok).toBe(true)
    expect(store.doc.graphs.body!.nodes.sink).toBeUndefined()
    expect(store.doc.graphs.body!.boundary).toEqual(projected.graphs.body!.boundary)
    expect(store.doc.occurrenceTopologies!.a!.suppressedDeliveries).toBeUndefined()
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(detached)
  })

  it('refuses digest mismatch, snapshot coverage mismatch, and stale topology', () => {
    const initial = document()
    const connect = localConnect(initial, owner('a'))
    const registry = coreCommandRegistry()
    const badDigest = structuredClone(connect.invocation) as { command: string; params: Record<string, unknown> }
    badDigest.params.planDigest = 'sha256:bad'
    expect(new DocumentStore(initial, registry).dispatch(badDigest as never).diagnostics[0]!.code).toBe('occurrence.link.stalePlan')

    const extra = structuredClone(connect.invocation) as { command: string; params: Record<string, unknown> }
    ;(extra.params.schemaSnapshot as Record<string, unknown>).Extra = schema('Extra', [], [])
    const plan = extra.params.plan as Parameters<typeof occurrenceLinkPlanDigest>[1]
    extra.params.planDigest = occurrenceLinkPlanDigest(extra.params.schemaSnapshot as Record<string, NodeSchema>, plan, extra.params.expectedTopologyFingerprint as string)
    expect(new DocumentStore(initial, registry).dispatch(extra as never).diagnostics[0]!.code).toBe('occurrence.link.schemaCoverage')

    const changed = structuredClone(initial) as WorkflowDocument
    ;(changed.graphs.body!.links.shared as { from: { node: string; port: string } }).from = { node: 'producerTwo', port: 'out' }
    expect(new DocumentStore(changed, registry).dispatch(connect.invocation).diagnostics[0]!.code).toBe('occurrence.link.stalePlan')
    const definition = registry.get(connect.invocation.command)!
    const replay = createTransactionBuilder(changed)
    expect(executeCommand(definition, changed, connect.invocation.params, replay, { kind: 'shared-replay' })[0]!.code)
      .toBe('occurrence.link.stalePlan')
    const unrelated = structuredClone(initial) as WorkflowDocument
    ;(unrelated.graphs.body!.nodes.producerTwo!.values as Record<string, Json>).changed = true
    expect(new DocumentStore(unrelated, registry).dispatch(connect.invocation).ok).toBe(true)
  })

  it('refuses prospective invalid ports and reversed endpoint directions', () => {
    const initial = document()
    const missing = planOccurrenceLinkMutation(initial, resolve, {
      kind: 'connect', owner: owner('a'), bodyGraph: 'body', from: directBoundary(owner('a')),
      to: body({ node: 'sink', port: 'missing' }),
    })
    expect(missing.ok).toBe(false)
    const reversed = planOccurrenceLinkMutation(initial, resolve, {
      kind: 'connect', owner: owner('a'), bodyGraph: 'body',
      from: body({ node: 'sink', port: 'in' }), to: directBoundary(owner('a')),
    })
    expect(reversed.ok).toBe(false)
  })

  it('protects boundary-backed occurrence targets from shared driver edits', () => {
    const initial = document()
    ;(initial.graphs.body as { boundary?: unknown }).boundary = boundaryOf([{
      id: 'incoming' as never,
      binds: { kind: 'port', node: asNodeId('sink'), port: asPortId('in') },
    }], boundaryItems(initial.graphs.body!.boundary, 'outputs'))
    const target: OccurrenceLinkEndpoint = {
      kind: 'boundary', occurrence: owner('a'), address: { port: asPortId('incoming') },
      route: [{
        graph: asGraphDefId('body'), boundaryId: 'incoming',
        binding: { kind: 'port', node: asNodeId('sink'), port: asPortId('in') },
      }],
    }
    const store = new DocumentStore(initial, coreCommandRegistry())
    const invocation = planned(store.doc, {
      command: 'occurrence.link.connect', owner: owner('a'), bodyGraph: 'body',
      from: body({ node: 'producerTwo', port: 'out' }), to: target,
    }).invocation
    expect(store.dispatch(invocation).ok).toBe(true)
    const result = store.dispatch({
      command: 'link.connect',
      params: { graphId: 'body', from: { node: 'producerOne', port: 'out' }, to: { node: 'sink', port: 'in' } },
    })
    expect(result.ok).toBe(false)
    expect(result.diagnostics[0]!.code).toBe('occurrence.topology.definitionReferenced')
  })

  it('unsuppresses an unchanged shared delivery without allocating a local link', () => {
    const store = new DocumentStore(document(), coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const shared: EffectiveLinkIdentity = { kind: 'definition', graphId: asGraphDefId('body'), linkId: 'shared' as never }
    expect(store.dispatch(planned(store.doc, {
      command: 'occurrence.link.disconnect', owner: owner('a'), bodyGraph: 'body', link: shared,
    }).invocation).ok).toBe(true)
    expect(store.dispatch({ command: 'view.setEditorUnfolded', params: {
      graphId: 'body', nodeId: 'sink', valueKey: 'in', unfolded: true,
    } }).ok).toBe(true)
    expect(store.dispatch(planned(store.doc, {
      command: 'occurrence.link.connect', owner: owner('a'), bodyGraph: 'body',
      from: body({ node: 'producerOne', port: 'out' }), to: body({ node: 'sink', port: 'in' }),
    }).invocation).ok).toBe(true)
    expect(store.doc.occurrenceTopologies!.a!.suppressedDeliveries).toBeUndefined()
    expect(store.doc.occurrenceTopologies!.a!.links).toEqual({})
    expect(store.doc.occurrenceTopologies!.a!.nextOrdinal).toBe(0)
    expect(store.doc.view.graphs.body?.nodes.sink?.editors?.in).toEqual({ unfolded: true })
  })

  it('deletes occurrence-owned bends with their source or owner and restores them with Undo', () => {
    for (const command of ['node.remove', 'graph.deleteItems']) for (const target of ['source', 'sink', 'owner', 'ancestor']) {
      const nested = target === 'ancestor'
      const initial = document(nested)
      ;(initial.graphs.body!.nodes as Record<string, NodeData>).survivor = { id: asNodeId('survivor'), type: 'Sink', values: {} }
      const store = new DocumentStore(initial, coreCommandRegistry())
      const owners = nested ? [owner('inner', ['outer'])] : [owner('a'), owner('b')]
      for (const use of owners) {
        expect(store.dispatch(localConnect(store.doc, use).invocation).ok).toBe(true)
        expect(store.dispatch({ command: 'occurrence.reroute.insert', params: {
          owner: use as unknown as Json, linkId: 'l0', position: { x: 137, y: 249 },
        } }).ok).toBe(true)
        const dot = Object.keys(store.doc.occurrenceTopologies![occurrenceKey(use)]!.reroutes!)[0]!
        expect(store.dispatch(planned(store.doc, { command: 'occurrence.link.connect', owner: use, bodyGraph: 'body',
          from: body({ reroute: dot }), to: body({ node: 'survivor', port: 'in' }),
        }).invocation).ok).toBe(true)
      }
      const before = store.doc
      const graphId = target === 'owner' || target === 'ancestor' ? 'root' : 'body'
      const nodeId = target === 'source' ? 'producerTwo' : target === 'sink' ? 'sink' : nested ? 'outer' : 'a'
      const outcome = store.dispatch({ command, params: { graphId, nodeIds: [nodeId] } })
      expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
      expect(store.doc.graphs[graphId]!.nodes[nodeId]).toBeUndefined()
      const key = occurrenceKey(owners[0]!)
      if (target === 'owner' || target === 'ancestor') {
        expect(store.doc.occurrenceTopologies?.[key]).toBeUndefined()
        expect(store.doc.view.occurrenceReroutes?.[key]).toBeUndefined()
        if (!nested) {
          expect(store.doc.occurrenceTopologies?.b).toEqual(before.occurrenceTopologies?.b)
          expect(store.doc.view.occurrenceReroutes?.b).toEqual(before.view.occurrenceReroutes?.b)
        }
      } else for (const use of owners) {
        const key = occurrenceKey(use)
        if (target === 'sink') {
          expect(store.doc.occurrenceTopologies![key]!.reroutes).toEqual(before.occurrenceTopologies![key]!.reroutes)
          expect(store.doc.view.occurrenceReroutes![key]).toEqual(before.view.occurrenceReroutes![key])
          expect(Object.values(store.doc.occurrenceTopologies![key]!.links)).toHaveLength(2)
          expect(Object.values(store.doc.occurrenceTopologies![key]!.links).some((link) =>
            link.to.kind === 'body' && 'node' in link.to.endpoint && link.to.endpoint.node === 'survivor')).toBe(true)
        } else {
          expect(store.doc.occurrenceTopologies?.[key]?.reroutes).toEqual({})
          expect(store.doc.occurrenceTopologies?.[key]?.links).toEqual({})
          expect(store.doc.view.occurrenceReroutes?.[key]).toEqual({})
        }
      }
      expect(loadDocument(JSON.parse(JSON.stringify(store.doc))).document).toBeDefined()
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(before)
      expect(store.redo()).toBe(true)
      expect(store.doc.graphs[graphId]!.nodes[nodeId]).toBeUndefined()
    }
  })

  it('deletes referenced definition nodes but keeps reconnecting reroute dissolution guarded', () => {
    const cases: Array<{
      command: string
      params: Record<string, Json>
      endpoint: object
      prepare: (doc: WorkflowDocument) => void
    }> = [
      {
        command: 'graph.deleteItems', params: { graphId: 'body', nodeIds: ['sink'] },
        endpoint: { node: 'sink', port: 'in' }, prepare: () => undefined,
      },
      {
        command: 'reroute.remove', params: { graphId: 'body', rerouteIds: ['r'] },
        endpoint: { reroute: 'r' },
        prepare: (doc) => { (doc.graphs.body!.reroutes as any).r = { id: 'r' } },
      },
    ]

    for (const testCase of cases) {
      const initial = document()
      testCase.prepare(initial)
      ;(initial as any).occurrenceTopologies = {
        a: {
          owner: owner('a'), bodyGraph: 'body', nextOrdinal: 1,
          links: {
            l0: {
              id: 'l0',
              from: body(testCase.command === 'reroute.remove' ? { node: 'producerTwo', port: 'out' } : testCase.endpoint),
              to: body(testCase.command === 'reroute.remove' ? testCase.endpoint : { node: 'sink', port: 'other' }),
            },
          },
        },
      }
      const store = new DocumentStore(initial, coreCommandRegistry())
      const before = store.doc
      const outcome = store.dispatch({ command: testCase.command, params: testCase.params } as never)
      if (testCase.command === 'graph.deleteItems') {
        expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
        expect(store.doc.occurrenceTopologies!.a!.links).toEqual({})
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(before)
      } else {
        expect(outcome.ok).toBe(false)
        expect(outcome.diagnostics[0]!.code).toBe('occurrence.topology.definitionReferenced')
        expect(store.doc).toBe(before)
      }
    }
  })

  it('guards every definition driver displacement path', () => {
    const initial = document()
    delete (initial.graphs.body!.nets as Record<string, unknown>).sharedNet
    ;(initial.graphs.body!.links as any).movable = {
      id: 'movable', from: { node: 'producerOne', port: 'out' }, to: { node: 'sink', port: 'other' },
    }
    ;(initial.graphs.body!.nets as any).freshNet = {
      id: 'freshNet', name: 'fresh', source: { node: 'producerTwo', port: 'out' }, sinks: [],
    }
    const store = new DocumentStore(initial, coreCommandRegistry())
    expect(store.dispatch(localConnect(store.doc, owner('a')).invocation).ok).toBe(true)
    for (const invocation of [
      { command: 'link.rewire', params: { graphId: 'body', linkId: 'movable', to: { node: 'sink', port: 'in' } } },
      { command: 'net.connectInput', params: { graphId: 'body', netId: 'freshNet', to: { node: 'sink', port: 'in' } } },
    ]) {
      const outcome = store.dispatch(invocation as never)
      expect(outcome.ok, invocation.command).toBe(false)
      expect(outcome.diagnostics[0]!.code, invocation.command).toBe('occurrence.topology.definitionReferenced')
    }

    const topologyBefore = store.doc.occurrenceTopologies!.a
    const sourceRewire = store.dispatch({
      command: 'link.rewireSource',
      params: { graphId: 'body', linkIds: ['shared'], from: { node: 'producerTwo', port: 'out' } },
    })
    expect(sourceRewire.ok).toBe(true)
    expect(store.doc.occurrenceTopologies!.a).toEqual(topologyBefore)
    expect(store.doc.graphs.body!.links.shared!.from).toEqual({ node: 'producerTwo', port: 'out' })
  })

  it('removes only suppressions for definition deliveries removed by public commands', () => {
    const fixture = () => {
      const initial = document()
      const root = initial.graphs.root!
      ;(root.nodes as any).linkSource = { id: 'linkSource', type: 'Src', values: {} }
      ;(root.nodes as any).netSource = { id: 'netSource', type: 'Src', values: {} }
      ;(root.nodes as any).keptLinkSource = { id: 'keptLinkSource', type: 'Src', values: {} }
      ;(root.nodes as any).keptNetSource = { id: 'keptNetSource', type: 'Src', values: {} }
      ;(root.links as any).targetLink = {
        id: 'targetLink', from: { node: 'linkSource', port: 'out' }, to: { node: 'a', port: 'linkInput' },
      }
      ;(root.links as any).keptLink = {
        id: 'keptLink', from: { node: 'keptLinkSource', port: 'out' }, to: { node: 'a', port: 'keptLinkInput' },
      }
      ;(root.nets as any).targetNet = {
        id: 'targetNet', name: 'targetNet', source: { node: 'netSource', port: 'out' },
        sinks: [{ node: 'a', port: 'netInput' }],
      }
      ;(root.nets as any).keptNet = {
        id: 'keptNet', name: 'keptNet', source: { node: 'keptNetSource', port: 'out' },
        sinks: [{ node: 'a', port: 'keptNetInput' }],
      }
      ;(initial.graphs.body as any).boundary = boundaryOf([
        { id: 'linkInput' as never, binds: binding('sink', 'linkInput') },
        { id: 'keptLinkInput' as never, binds: binding('sink', 'keptLinkInput') },
        { id: 'netInput' as never, binds: binding('sink', 'netInput') },
        { id: 'keptNetInput' as never, binds: binding('sink', 'keptNetInput') },
      ], boundaryItems(initial.graphs.body!.boundary, 'outputs'))
      const projected = (delivery: object, boundaryId: string) => ({
        kind: 'projectedLeg', delivery,
        route: [{ graph: 'body', boundaryId, binding: binding('sink', boundaryId) }],
      })
      ;(initial as any).occurrenceTopologies = {
        a: {
          owner: owner('a'), bodyGraph: 'body', links: {}, nextOrdinal: 0,
          suppressedDeliveries: [
            projected({ kind: 'link', graph: 'root', linkId: 'targetLink' }, 'linkInput'),
            projected({ kind: 'link', graph: 'root', linkId: 'keptLink' }, 'keptLinkInput'),
            projected({ kind: 'netSink', graph: 'root', netId: 'targetNet', to: { node: 'a', port: 'netInput' } }, 'netInput'),
            projected({ kind: 'netSink', graph: 'root', netId: 'keptNet', to: { node: 'a', port: 'keptNetInput' } }, 'keptNetInput'),
          ],
        },
      }
      return initial
    }
    const cases: Array<{
      name: string
      invocation: Record<string, Json>
      removed: 'targetLink' | 'targetNet'
    }> = [
      { name: 'link.disconnect', invocation: { command: 'link.disconnect', params: { graphId: 'root', linkId: 'targetLink' } }, removed: 'targetLink' },
      { name: 'reroute.insert', invocation: { command: 'reroute.insert', params: { graphId: 'root', linkId: 'targetLink', position: { x: 0, y: 0 } } }, removed: 'targetLink' },
      { name: 'graph.deleteItems link', invocation: { command: 'graph.deleteItems', params: { graphId: 'root', linkIds: ['targetLink'] } }, removed: 'targetLink' },
      { name: 'node.remove cascade', invocation: { command: 'node.remove', params: { graphId: 'root', nodeIds: ['linkSource'] } }, removed: 'targetLink' },
      { name: 'net.disconnectInput', invocation: { command: 'net.disconnectInput', params: { graphId: 'root', to: { node: 'a', port: 'netInput' } } }, removed: 'targetNet' },
      { name: 'net.remove', invocation: { command: 'net.remove', params: { graphId: 'root', netId: 'targetNet' } }, removed: 'targetNet' },
      { name: 'graph.deleteItems net sink', invocation: { command: 'graph.deleteItems', params: { graphId: 'root', netSinks: [{ node: 'a', port: 'netInput' }] } }, removed: 'targetNet' },
    ]

    for (const testCase of cases) {
      const store = new DocumentStore(fixture(), coreCommandRegistry())
      const outcome = store.dispatch(testCase.invocation as never)
      expect(outcome.ok, `${testCase.name}: ${JSON.stringify(outcome.diagnostics)}`).toBe(true)
      const deliveries = store.doc.occurrenceTopologies!.a!.suppressedDeliveries!
      expect(deliveries.some((entry) => entry.kind === 'projectedLeg' &&
        (entry.delivery.kind === 'link' ? entry.delivery.linkId : entry.delivery.netId) === testCase.removed), testCase.name)
        .toBe(false)
      expect(deliveries.some((entry) => entry.kind === 'projectedLeg' && entry.delivery.kind === 'link' &&
        entry.delivery.linkId === 'keptLink'), testCase.name).toBe(true)
      expect(deliveries.some((entry) => entry.kind === 'projectedLeg' && entry.delivery.kind === 'netSink' &&
        entry.delivery.netId === 'keptNet'), testCase.name).toBe(true)
    }
  })

  it('keeps occurrence-referenced members during compaction and derives one trailing ghost', () => {
    const base = document()
    const target = owner('a')
    const initial: WorkflowDocument = {
      ...base,
      graphs: {
        ...base.graphs,
        body: {
          ...base.graphs.body!,
          nodes: {
            ...base.graphs.body!.nodes,
            dynamicNode: {
              id: asNodeId('dynamicNode'), type: 'Grow', values: {},
              dynamic: { images: { members: ['image0', 'image1'], seq: 2 } },
            },
          },
        },
      },
      occurrenceTopologies: {
        [occurrenceKey(target)]: {
          owner: target, bodyGraph: asGraphDefId('body'), nextOrdinal: 1,
          links: {
            l0: {
              id: 'l0' as never,
              from: body({ node: 'producerTwo', port: 'out' }),
              to: body({ node: 'dynamicNode', port: 'images.image0' }),
            },
          },
        },
      },
    }
    const store = new DocumentStore(initial, coreCommandRegistry())
    expect(store.dispatch({ command: 'dynamic.compact', params: { graphId: 'body', nodeId: 'dynamicNode' } }).ok).toBe(true)
    expect(store.doc.graphs.body!.nodes.dynamicNode!.dynamic).toEqual({ images: { members: ['image0'], seq: 2 } })

    const grow: NodeSchema = {
      type: 'Grow', displayName: 'Grow', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'images',
        value: { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: true },
        keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
        grows: 'link', minMembers: 0, maxMembers: 4,
      }],
    }
    // The occurrence's local link uses the kept member, so the group offers one
    // spare; seq keeps the removed key image1 from being reused.
    const elaborated = elaborateInterface(grow, { values: {}, dynamic: store.doc.graphs.body!.nodes.dynamicNode!.dynamic! },
      { isInputConnected: (port) => port === 'images.image0', isOutputConnected: () => false })
    expect(elabInputsOf(elaborated).filter((input) => input.origin.kind === 'member' && input.origin.ghost === true)
      .map((input) => input.address.port)).toEqual(['images.image2'])
  })
})
