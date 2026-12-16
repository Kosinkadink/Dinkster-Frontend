/**
 * Companion display derivation: document literals always show (exact),
 * producer scalars show only from the tab's bound execution's inline
 * summaries - exact on frozen tabs (the document IS the run's snapshot),
 * exact on live tabs only when the upstream-recipe oracle (exactProducer /
 * liveExactnessFor) proves every contributing occurrence current, stale
 * otherwise, and producer lookup goes through a caller-supplied occurrence
 * resolver (runtimeIdsOf), abstaining when the resolver is absent.
 *
 * Which execution gets bound to a tab is overlay.test.ts territory; this
 * suite covers the pure derivation the canvas host feeds the renderer.
 */
import { describe, expect, it } from 'vitest'
import {
  asGraphDefId,
  asLinkId,
  asNodeId,
  asPortId,
  occurrenceWalker,
  type CompileArtifact,
  type GraphDef,
  type Json,
  type NodeSchema,
  type NodeProgress,
  type WorkflowDocument,
} from '@dinkster/core'
import { deriveCompanions as deriveFromSources, liveExactnessFor } from '../src/companion-display.js'
import { displayCompanionSources, type DisplayCompanionSnapshot } from '../src/display-companion-sources.js'

const port = (node: string, portId: string) => ({ node: asNodeId(node), port: asPortId(portId) })
const tap = (node: string, inputId: string) => ({ node: asNodeId(node), tap: asPortId(inputId) })
const node = (id: string) => ({ id: asNodeId(id), type: 'T', values: { steps: 20 } })
const link = (id: string, from: object, to: object) =>
  ({ id: asLinkId(id), from, to }) as GraphDef['links'][string]

function graph(partial: Omit<Partial<GraphDef>, 'id'> & { id: string }): GraphDef {
  return {
    name: 'g',
    nodes: {},
    links: {},
    nets: {},
    reroutes: {},
    nextOrdinal: 100,
    ...partial,
    id: asGraphDefId(partial.id),
  }
}

/** One graph as the whole workflow. */
const docOf = (def: GraphDef): WorkflowDocument => ({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'companions',
  root: def.id, graphs: { [def.id]: def }, view: { graphs: {} } }) as unknown as WorkflowDocument

/** The display of one graph's root occurrence, from its walker sources unless a snapshot is given. */
const deriveCompanions = ({ def, sourceSnapshot, tapValueOf, resolveSchema, ...rest }: Omit<Parameters<typeof deriveFromSources>[0], 'sourceSnapshot' | 'instancePath'> & {
  readonly def: GraphDef | undefined
  readonly sourceSnapshot?: DisplayCompanionSnapshot
  readonly tapValueOf?: (nodeId: string, inputId: string) => Json | undefined
  readonly resolveSchema?: (type: string) => NodeSchema | undefined
}) => deriveFromSources({ ...rest, instancePath: [], sourceSnapshot: sourceSnapshot ?? { pending: false,
  sources: def === undefined ? new Map() : occurrenceWalker(docOf(def), resolveSchema ?? (() => undefined))
    .sourcesOf({ graphId: def.id, instancePath: [] }, tapValueOf === undefined ? undefined : (_place, nodeId, inputId) => tapValueOf(nodeId, inputId)) } })

/** producer.out -> consumer.steps runtime chain. */
const producerGraph = graph({
  id: 'root',
  nodes: { producer: node('producer'), consumer: node('consumer') },
  links: { l1: link('l1', port('producer', 'out'), port('consumer', 'steps')) },
})

const done = (outputs?: NodeProgress['outputs']): NodeProgress => ({
  state: 'done',
  ...(outputs !== undefined ? { outputs } : {}),
})

describe('deriveCompanions: literals', () => {

  it('shows a chosen video frame count downstream before a run and follows the frame choice', () => {
    const schema: NodeSchema = {
      type: 'VideoCount', displayName: 'Video count', category: '', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', options: {} } },
        { kind: 'choice', id: 'pick', required: true, default: 'all', shared: [],
          options: [{ key: 'all', rows: [] }, { key: 'third', rows: [] }] },
        { kind: 'output', id: 'count', type: { kind: 'concrete', name: 'INT' },
          mirror: { formula: "ceil(frames(file) / 3) if pick == 'third' else frames(file)" } },
      ],
    }
    const digest = `blake3:${'a'.repeat(64)}`
    let def = graph({ id: 'root', nodes: {
      source: { ...node('source'), type: schema.type, values: {
        file: { digest, name: 'clip.mp4', size: 13504, mediaType: 'video/mp4', virtualPath: 'clip.mp4' },
      }, dynamic: { pick: { selected: 'third' } } },
      consumer: node('consumer'),
    }, links: { count: link('count', port('source', 'count'), port('consumer', 'steps')) } })
    const display = (frames: number | undefined) => {
      const result = displayCompanionSources({ document: docOf(def), def, instancePath: undefined,
        schemas: new Map([[schema.type, schema]]), automaticValues: undefined, mirrorPreviews: true },
      (query) => query.method === 'file' && query.args[0] === digest && frames !== undefined ? { frames } : undefined)
      return deriveCompanions({ def, frozen: false, sourceSnapshot: { ...result, pending: false },
        estimates: result.estimates }).companions.consumer?.steps
    }
    expect(display(undefined)).toBeUndefined()
    expect(display(217)).toEqual({ value: 73, state: 'estimate' })
    def = { ...def, nodes: { ...def.nodes, source: { ...def.nodes.source!, dynamic: { pick: { selected: 'all' } } } } }
    expect(display(217)).toEqual({ value: 217, state: 'estimate' })
    expect(display(undefined)).toBeUndefined()
  })

  it('shows known inputs and field outputs through nested walls without mixing linked uses', () => {
    const schema: NodeSchema = {
      type: 'Int', displayName: 'Int', category: '', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: true,
          widget: { widgetType: 'INT', options: {}, default: 0 } },
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' }, knownValue: { input: 'value' } },
      ],
    }
    const int = (id: string, value: number) => ({ ...node(id), type: 'Int', values: { value } })
    const use = (id: string, type: string, value: number) => ({ ...node(id), type, values: { value } })
    let doc = {
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'wall-values', root: 'root', view: { graphs: {} },
      graphs: {
        root: graph({ id: 'root', nodes: {
          source: int('source', 113), other: int('other', 201), first: use('first', '#outer', 41), second: use('second', '#outer', 53),
          sink: int('sink', 83), peer: int('peer', 9),
          repeat: { ...use('repeat', '#leaf', 67), region: { kind: 'repeat', countPort: 'times' }, values: { times: 3 } },
        }, links: {
          incoming: link('incoming', port('source', 'out'), port('first', 'value')),
          otherWire: link('otherWire', port('other', 'out'), port('second', 'value')),
          outgoing: link('outgoing', port('first', 'result'), port('sink', 'value')),
          peerWire: link('peerWire', port('second', 'result'), port('peer', 'value')),
          times: link('times', port('source', 'out'), port('repeat', 'times')),
        } }),
        outer: { ...graph({ id: 'outer', nodes: { inner: use('inner', '#leaf', 29) } }), boundary: { body: [
          { kind: 'input', id: 'value', binds: { kind: 'port', node: 'inner', port: 'value' }, promoted: true },
          { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'result' } },
        ] } },
        leaf: { ...graph({ id: 'leaf', nodes: { value: int('value', 67) } }), boundary: { body: [
          { kind: 'input', id: 'value', binds: { kind: 'port', node: 'value', port: 'value' }, promoted: true },
          { kind: 'output', id: 'result', binds: { kind: 'widgetTap', node: 'value', tap: 'value' } },
        ] } },
      },
    } as unknown as WorkflowDocument
    const schemas = new Map([['Int', schema]])
    const display = (id: string, instancePath: readonly string[]) => {
      const def = doc.graphs[id]!
      const result = displayCompanionSources({ document: doc, def, instancePath, schemas, automaticValues: new Map() })
      return deriveCompanions({ def, frozen: false, sourceSnapshot: { ...result, pending: false } }).companions
    }
    expect(display('root', [])).toMatchObject({
      first: { value: { value: 113 } }, sink: { value: { value: 113 } },
      peer: { value: { value: 201 } }, repeat: { times: { value: 113 } },
    })
    expect(display('outer', ['first']).inner?.value).toEqual({ value: 113 })
    expect(display('leaf', ['first', 'inner']).value?.value).toEqual({ value: 113 })
    expect(display('leaf', ['second', 'inner']).value?.value).toEqual({ value: 201 })
    // An edit replaces the graph, as every command does; nothing is changed in place.
    const edit = (change: (root: WorkflowDocument['graphs'][string]) => Partial<WorkflowDocument['graphs'][string]>): void => {
      const root = doc.graphs['root']!
      doc = { ...doc, graphs: { ...doc.graphs, root: { ...root, ...change(root) } } }
    }
    edit((root) => ({ nodes: { ...root.nodes, source: { ...root.nodes['source']!, values: { value: 127 } } } }))
    expect(display('root', []).sink?.value).toEqual({ value: 127 })
    expect(display('root', []).peer?.value).toEqual({ value: 201 })
    edit((root) => ({ links: Object.fromEntries(Object.entries(root.links).filter(([id]) => id !== 'incoming')) as typeof root.links }))
    expect(display('root', []).sink?.value).toEqual({ value: 41 })
    expect(doc.graphs['root']!.nodes['sink']!.values).toEqual({ value: 83 })
  })

  it('keeps prior companion values stale until the current source evaluation arrives', () => {
    const def = graph({
      id: 'root',
      nodes: { source: { ...node('source'), values: { value: 7 } }, consumer: node('consumer') },
      links: { l1: link('l1', tap('source', 'value'), port('consumer', 'steps')) },
    })
    const previous = deriveCompanions({ def, frozen: false })
    const edited = { ...def, nodes: { ...def.nodes, source: { ...def.nodes.source!, values: { value: 13 } } } }
    expect(deriveCompanions({ def: edited, frozen: false,
      sourceSnapshot: { sources: previous.sources, pending: true },
    }).companions.consumer?.steps).toEqual({ value: 7, stale: true })
    const current = deriveCompanions({ def: edited, frozen: false })
    expect(deriveCompanions({ def: edited, frozen: false,
      sourceSnapshot: { sources: current.sources, pending: false },
    }).companions.consumer?.steps).toEqual({ value: 13 })
  })

  it.each([[0, 7], ['', 'changed']] as const)('keeps an unstored tap default %j and a later stored value in companion presentation', (fallback, stored) => {
    const def = graph({
      id: 'root',
      nodes: {
        source: { id: asNodeId('source'), type: 'Source', values: {} },
        consumer: node('consumer'),
      },
      links: { l1: link('l1', tap('source', 'value'), port('consumer', 'steps')) },
    })
    const before = deriveCompanions({
      def,
      frozen: false,
      tapValueOf: (nodeId, inputId) => nodeId === 'source' && inputId === 'value' ? fallback : undefined,
    })
    expect(before.companions['consumer']?.['steps']).toEqual({ value: fallback })
    ;(def.nodes['source']!.values as Record<string, unknown>)['value'] = stored
    const after = deriveCompanions({ def, frozen: false, tapValueOf: () => undefined })
    expect(after.companions['consumer']?.['steps']).toEqual({ value: stored })
  })

  it('keeps a declared known literal distinct from recorded and estimated values', () => {
    const schema: NodeSchema = {
      type: 'T', displayName: 'Primitive', category: '', source: 'v3',
      isOutputNode: false,
      body: [
        { kind: 'input', id: 'steps', type: { kind: 'concrete', name: 'INT' }, optional: true },
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' }, knownValue: { input: 'steps' } },
      ],
    }
    const { companions } = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done({ out: { typeId: 'INT', value: 42 } }) },
      frozen: false,
      runtimeIdsOf: (id) => [id],
      exactProducer: () => false,
      estimates: new Map([['producer', { outputs: { out: 99 } }]]),
      resolveSchema: () => schema,
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 20 })
  })
})

describe('deriveCompanions: producers', () => {
  const inline = { out: { typeId: 'INT', value: 42 } }

  it('an inline scalar from the bound execution displays; frozen tabs are exact', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done(inline) },
      frozen: true,
      runtimeIdsOf: (id) => [id],
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 42 })
  })

  it('reads a region state value through its compiled output alias', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done({ state: { typeId: 'INT', value: 42 } }) },
      frozen: true,
      runtimeIdsOf: (id) => [id],
      outputAliases: { producer: { out: 'state' } },
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 42 })
  })

  it('no execution means no producer companion (the input is still driven)', () => {
    const derived = deriveCompanions({
      def: producerGraph,
      frozen: false,
      runtimeIdsOf: (id) => [id],
    })
    expect(derived.companions['consumer']).toBeUndefined()
    // The read-only guard still sees the driven input: connect blocks editing
    // even before any value flows.
    expect(derived.sources.get('consumer')?.get('steps')).toEqual({
      kind: 'producer',
      node: 'producer',
      output: 'out',
      graphId: 'root',
      instancePath: [],
    })
  })

  it('several agreeing occurrences display the shared value', () => {
    for (const value of [
      42,
      [4, 19, 8],
      [
        [4, 19, 8],
        [8, 4],
      ],
      [],
    ]) {
      const { companions } = deriveCompanions({
        def: producerGraph,
        frozen: true,
        execNodes: {
          producer: done({ out: { typeId: 'INT', value } }),
          'producer[1]': done({ out: { typeId: 'INT', value: structuredClone(value) } }),
        },
        runtimeIdsOf: (id) => (id === 'producer' ? ['producer', 'producer[1]'] : [id]),
      })
      expect(companions['consumer']?.['steps']).toEqual({ value })
    }
  })

  it('disagreeing occurrences abstain (ambiguous value never presented as exact)', () => {
    for (const [first, second] of [
      [42, 43],
      [
        [4, 19, 8],
        [4, 8, 19],
      ],
      [[], [4]],
    ]) {
      const { companions } = deriveCompanions({
        def: producerGraph,
        frozen: true,
        execNodes: {
          producer: done({ out: { typeId: 'INT', value: first! } }),
          'producer[1]': done({ out: { typeId: 'INT', value: second! } }),
        },
        runtimeIdsOf: (id) => (id === 'producer' ? ['producer', 'producer[1]'] : [id]),
      })
      expect(companions['consumer']).toBeUndefined()
    }
  })
})

describe('deriveCompanions: live exactness (exactProducer)', () => {
  const inline = { out: { typeId: 'INT', value: 42 } }

  it('a passing oracle sheds the stale mark on a live tab', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done(inline) },
      frozen: false,
      runtimeIdsOf: (id) => [id],
      exactProducer: () => true,
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 42 })
  })

  it('a failing oracle keeps the value stale', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done(inline) },
      frozen: false,
      runtimeIdsOf: (id) => [id],
      exactProducer: () => false,
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 42, stale: true })
  })

  it('EVERY contributing occurrence must pass; one failure is stale', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      frozen: false,
      execNodes: {
        producer: done(inline),
        'producer[1]': done(inline),
      },
      runtimeIdsOf: (id) => (id === 'producer' ? ['producer', 'producer[1]'] : [id]),
      exactProducer: (rid) => rid === 'producer', // producer[1] fails
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 42, stale: true })
  })

  it('frozen tabs ignore the oracle entirely (snapshot is authoritative)', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done(inline) },
      frozen: true,
      runtimeIdsOf: (id) => [id],
      exactProducer: () => false,
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 42 })
  })

  it('labels only explicit retained contributors and treats mixed contributors as retained', () => {
    const execNodes = {
      producer: done(inline),
      'producer[1]': { ...done(inline), state: 'cached' as const },
    }
    const current = deriveCompanions({
      def: producerGraph, execNodes, frozen: false,
      runtimeIdsOf: (id) => (id === 'producer' ? ['producer', 'producer[1]'] : [id]),
      exactProducer: () => true,
    })
    expect(current.companions['consumer']?.['steps']).toEqual({ value: 42 })
    const mixed = deriveCompanions({
      def: producerGraph, execNodes, frozen: false,
      runtimeIdsOf: (id) => (id === 'producer' ? ['producer', 'producer[1]'] : [id]),
      exactProducer: () => true,
      retainedRuntimeIds: new Set(['producer[1]']),
    })
    expect(mixed.companions['consumer']?.['steps']).toEqual({ value: 42, state: 'cached' })
  })

})

describe('liveExactnessFor: comparability gates', () => {
  const prompt = {
    producer: { class_type: 'Int', inputs: { value: 7 } },
    consumer: { class_type: 'Use', inputs: { steps: ['producer', 0] } },
  }
  const artifact = (over?: Partial<CompileArtifact>): CompileArtifact =>
    ({ schemaHash: 'h1', prompt, ...over }) as unknown as CompileArtifact

  it('past the gates, verdicts follow upstream recipe comparison per node', () => {
    const edited = {
      producer: { class_type: 'Int', inputs: { value: 8 } }, // changed literal
      consumer: { class_type: 'Use', inputs: { steps: ['producer', 0] } },
      lone: { class_type: 'Int', inputs: { value: 1 } },
    }
    const both = { ...prompt, lone: edited.lone }
    const oracle = liveExactnessFor(
      artifact({ prompt: edited as never }),
      artifact({ prompt: both as never }),
    )
    expect(oracle?.('consumer')).toBe(false) // upstream literal diverged
    expect(oracle?.('lone')).toBe(true) // untouched branch
  })
})

describe('deriveCompanions: mirror estimates', () => {
  const inline = { out: { typeId: 'INT', value: 42 } }
  const estimates = new Map([['producer', { outputs: { out: 55 } }]])

  it('shows the estimate when no execution recorded a value', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      frozen: false,
      runtimeIdsOf: (id) => [id],
      estimates,
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 55, state: 'estimate' })
  })

  it('replaces an unproven recorded value (the estimate reflects the NEXT run)', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done(inline) },
      frozen: false,
      runtimeIdsOf: (id) => [id],
      estimates,
    })
    expect(companions['consumer']?.['steps']).toEqual({ value: 55, state: 'estimate' })
  })

  it('never displaces exact, retained, or frozen values', () => {
    const exact = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done(inline) },
      frozen: false,
      runtimeIdsOf: (id) => [id],
      exactProducer: () => true,
      estimates,
    })
    expect(exact.companions['consumer']?.['steps']).toEqual({ value: 42 })
    const retained = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done(inline) },
      frozen: false,
      runtimeIdsOf: (id) => [id],
      retainedRuntimeIds: new Set(['producer']),
      estimates,
    })
    expect(retained.companions['consumer']?.['steps']).toEqual({ value: 42, state: 'cached' })
    const frozen = deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done(inline) },
      frozen: true,
      runtimeIdsOf: (id) => [id],
      estimates,
    })
    expect(frozen.companions['consumer']?.['steps']).toEqual({ value: 42 })
  })

  it('frozen tabs never estimate, even without a recorded value', () => {
    const { companions } = deriveCompanions({
      def: producerGraph,
      frozen: true,
      runtimeIdsOf: (id) => [id],
      estimates,
    })
    expect(companions['consumer']?.['steps']).toBeUndefined()
  })

})

describe('deriveCompanions: dormant values are untouched', () => {
  it('derivation never mutates node.values (display substitutes, storage stays)', () => {
    const before = JSON.stringify(producerGraph)
    deriveCompanions({
      def: producerGraph,
      execNodes: { producer: done({ out: { typeId: 'INT', value: 42 } }) },
      frozen: false,
      runtimeIdsOf: (id) => [id],
    })
    expect(JSON.stringify(producerGraph)).toBe(before)
    expect(producerGraph.nodes['consumer']?.values['steps']).toBe(20)
  })

})
