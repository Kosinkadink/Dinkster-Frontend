import { describe, expect, it } from 'vitest'
import { occurrenceWalker } from '../src/companion.js'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { DocumentStore } from '../src/commands/store.js'
import { compile } from '../src/compile/compile.js'
import { boundaryOf, type GraphDef, type Json, type WorkflowDocument } from '../src/format/document.js'
import { isDinksterRegionEntry } from '../src/compile/dinkster-graph.js'
import { validateDocumentShape } from '../src/format/validate.js'
import { asConnectionId, asGraphDefId, asLineageId, asLinkId, asNetId, asNodeId, asPortId, asRerouteId } from '../src/ids.js'
import { checkDocument } from '../src/invariants.js'
import { buildRerouteIndex, traceEndpoint } from '../src/reroute.js'
import { DINKSTER_SCHEMA_WIRE_VERSION, parseDinksterNodes } from '../src/schema/dinkster-wire.js'

const port = (node: string, id: string) => ({ node: asNodeId(node), port: asPortId(id) })
const tap = (node: string, id: string) => ({ node: asNodeId(node), tap: asPortId(id) })
const node = (id: string) => ({ id: asNodeId(id), type: 'Test', values: {} })
const graph = (links: GraphDef['links']): GraphDef => ({
  id: asGraphDefId('g0'), name: 'g', nodes: { a: node('a'), b: node('b'), c: node('c') },
  links, nets: {}, reroutes: {}, nextOrdinal: 10,
})
const doc = (g: GraphDef): WorkflowDocument => ({
  format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('lineage'),
  root: asGraphDefId('g0'), graphs: { g0: g }, view: { graphs: {} },
})

describe('widget tap topology', () => {

  it('reports persisted tap alias cycles', () => {
    const g = graph({
      l1: { id: asLinkId('l1'), from: tap('a', 'value'), to: port('b', 'value') },
      l2: { id: asLinkId('l2'), from: tap('b', 'value'), to: port('a', 'value') },
    })
    expect(traceEndpoint(g, tap('a', 'value'), buildRerouteIndex(g)).kind).toBe('tapCycle')
    expect(checkDocument(doc(g)).map((d) => d.code)).toContain('doc.tap.cycle')
  })

  it('rejects a persisted tap target', () => {
    const g = graph({ l1: { id: asLinkId('l1'), from: port('a', 'out'), to: tap('b', 'value') } })
    expect(checkDocument(doc(g)).map((d) => d.code)).toContain('doc.link.tapTarget')
  })
})

describe('widget tap commands', () => {
  const store = () => new DocumentStore(doc(graph({})), coreCommandRegistry())

  it('link.connect creates a tap-sourced link', () => {
    const s = store()
    const result = s.dispatch({
      command: 'link.connect',
      params: { graphId: 'g0', from: tap('a', 'value'), to: port('b', 'value') },
    })
    expect(result.ok).toBe(true)
    expect(Object.values(s.doc.graphs.g0!.links)[0]).toMatchObject({
      from: tap('a', 'value'), to: port('b', 'value'),
    })
  })

  it('link.connect rejects a tap target', () => {
    const result = store().dispatch({
      command: 'link.connect',
      params: { graphId: 'g0', from: port('a', 'out'), to: tap('b', 'value') },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics.map((d) => d.code)).toContain('link.tapTarget')
  })

  it('link.connect rejects a tap self-loop', () => {
    const result = store().dispatch({
      command: 'link.connect',
      params: { graphId: 'g0', from: tap('a', 'value'), to: port('a', 'value') },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics.map((d) => d.code)).toContain('link.selfLoop')
  })

  it('link.connect rejects an alias cycle', () => {
    const s = store()
    expect(s.dispatch({
      command: 'link.connect',
      params: { graphId: 'g0', from: tap('a', 'value'), to: port('b', 'value') },
    }).ok).toBe(true)
    const result = s.dispatch({
      command: 'link.connect',
      params: { graphId: 'g0', from: tap('b', 'value'), to: port('a', 'value') },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.diagnostics[0]!.code).toBe('link.tapCycle')
      expect(result.diagnostics[0]!.message).toBe('link.connect: connection would create a widget tap cycle')
      expect(result.diagnostics[0]!.refs).toEqual([
        { graphId: 'g0', nodeId: 'b', portId: 'value', valueKey: 'value', direction: 'output' },
        { graphId: 'g0', nodeId: 'a', portId: 'value', direction: 'input' },
      ])
    }
  })
})

const { schemas, diagnostics } = parseDinksterNodes({
  dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
  nodes: {
    ValueNode: { body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, required: true, default: 17 },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['INT'] } },
    ] },
    ListSource: { body: [
      { kind: 'input', id: 'value', type: { kind: 'list', element: { kind: 'concrete', types: ['INT'] } }, required: true },
      { kind: 'output', id: 'out0', type: { kind: 'list', element: { kind: 'concrete', types: ['INT'] } } },
    ] },
    SeedSource: { body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, required: true, seed: true, widget: { type: 'NUMBER', min: 0, max: 65535 } },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['INT'] } },
    ] },
    GroupSeedSource: { body: [
      { kind: 'choice', id: 'mode', required: true, options: [
        { key: 'small', rows: [{ kind: 'input', id: 'seed', type: { kind: 'concrete', types: ['INT'] }, required: true, seed: true, widget: { type: 'NUMBER', min: 0, max: 15 } }] },
        { key: 'large', rows: [{ kind: 'group', id: 'seeds', keys: { named: ['first'] }, grows: 'button', minMembers: 1,
          value: { kind: 'input', id: 'seed', type: { kind: 'concrete', types: ['INT'] }, required: true, seed: true, widget: { type: 'NUMBER', min: 0, max: 65535 } } }] },
      ] },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['INT'] } },
    ] },
    NarrowSeed: { body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, required: true, seed: true, widget: { type: 'NUMBER', min: 0, max: 15 } },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['INT'] } },
    ] },
    NoDefaultNode: { body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, required: true },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['INT'] } },
    ] },
    // A remote COMBO without loaded options has no intrinsic value.
    NoIntrinsicNode: { body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['COMBO'] }, required: true,
        widget: { type: 'COMBO', remote: { route: '/api/choices/empty' } } },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['COMBO'] } },
    ] },
    // Absent optional values use the backend default, never an invented intrinsic.
    OptionalNoDefaultNode: { body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, required: false },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['INT'] } },
    ] },
    OptionalWithDefaultNode: { body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, required: false, default: 7 },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['INT'] } },
    ] },
    // A wildcard sink needs a typed literal to recover a baked value's runtime type.
    WildcardSink: { body: [
      { kind: 'input', id: 'source', type: { kind: 'wildcard' }, required: true },
    ] },
    MultiValueNode: { body: [
      { kind: 'input', id: 'value', type: { kind: 'list', element: { kind: 'concrete', types: ['COMBO'] } },
        required: true, default: ['beta', 'alpha', 'beta'],
        widget: { type: 'MULTI_COMBO', options: ['beta', 'alpha'] } },
    ] },
  },
})
expect(diagnostics).toEqual([])
const compileDoc = (g: GraphDef, graphFeatures?: readonly string[]) => compile({
  document: doc(g), revision: 1, resolve: (type) => schemas.get(type), scope: { kind: 'full' },
  connection: asConnectionId('c0'), schemaHash: 'widget-tap-test',
  ...(graphFeatures ? { graphFeatures } : {}),
})
const compileGraph = (parts: {
  nodes?: GraphDef['nodes']
  links?: GraphDef['links']
  reroutes?: GraphDef['reroutes']
}): GraphDef => ({
  id: asGraphDefId('g0'), name: 'g',
  nodes: parts.nodes ?? {}, links: parts.links ?? {}, nets: {}, reroutes: parts.reroutes ?? {}, nextOrdinal: 20,
})
const typedNode = (id: string, type = 'ValueNode', values: Record<string, Json> = {}, mode?: 'muted') => ({
  id: asNodeId(id), type, values, ...(mode ? { mode } : {}),
})
const link = (id: string, from: object, to: object) =>
  ({ id: asLinkId(id), from, to }) as GraphDef['links'][string]

it.each(['running', 'muted', 'muted-legacy', 'muted-export', 'bypassed', 'wired', 'wired-muted', 'wired-muted-legacy', 'wired-muted-export', 'wired-bypassed', 'boundary', 'boundary-wire', 'boundary-wire-bypassed', 'boundary-net', 'boundary-fanout-stored-bypassed', 'boundary-fanout-wire-bypassed', 'boundary-fanout-stored-also-bypassed', 'boundary-fanout-wire-also-bypassed', 'index', 'unsupported', 'outside', 'grouped', 'nested', 'nested-bypassed', 'nested-bypassed-inner-value', 'nested-wrapper-bypassed', 'nested-boundary-wire', 'nested-internal-wire', 'nested-internal-wire-bypassed', 'nested-internal-net'] as const)('binds repeating seed taps at their origin: %s', (state) => {
  const seedInput = state === 'grouped' ? 'mode.seeds.first' : 'value'
  const nested = state.startsWith('nested')
  const origin = nested ? 'source.inner' : 'source'
  const muted = state.includes('muted')
  const legacy = state.endsWith('legacy')
  const mutedExport = state.endsWith('muted-export')
  const wired = state.startsWith('wired')
  const internalFeed = state.startsWith('nested-internal')
  const boundary = state.includes('boundary')
  const fanout = state.includes('fanout')
  const boundaryWired = boundary && state !== 'boundary' && !state.includes('stored')
  const child: GraphDef = {
    ...compileGraph({
      nodes: {
        source: state === 'grouped'
          ? { ...typedNode('source', 'GroupSeedSource', { [seedInput]: 7 }), mode: 'bypassed', dynamic: { mode: { selected: 'large' }, 'mode.seeds': { members: ['first'] } } }
          : { ...typedNode('source', nested ? '#seed-body' : 'SeedSource', state === 'nested-bypassed-inner-value' ? {} : { value: 7 }), ...(muted ? { mode: 'muted' as const } : fanout || ['bypassed', 'wired-bypassed', 'boundary-wire-bypassed', 'nested-wrapper-bypassed'].includes(state) ? { mode: 'bypassed' as const } : {}) },
        receiver: typedNode('receiver', 'NarrowSeed', { value: 3 }),
        plain: typedNode('plain', 'ValueNode', { value: 99 }),
        upstream: typedNode('upstream', 'ValueNode'),
      },
      links: {
        first: link('first', tap('source', seedInput), port('receiver', 'value')),
        chain: link('chain', tap('receiver', 'value'), port('plain', 'value')),
        ...(wired ? { incoming: link('incoming', port('upstream', 'out0'), port('source', 'value')) } : {}),
        ...(state === 'index' ? { incoming: link('incoming', port('$region', 'index'), port('source', 'value')) } : {}),
      },
    }),
    id: asGraphDefId('body'),
    boundary: boundaryOf(
      [{ id: asPortId('item'), binds: { kind: 'port', ...port(boundary && !state.includes('also') ? 'source' : 'upstream', 'value') },
        ...(fanout ? { alsoBinds: [{ kind: 'port' as const, ...port(state.includes('also') ? 'source' : 'upstream', 'value') }] } : {}),
      }],
      [
        { id: asPortId('seed'), binds: { kind: 'port', ...port('receiver', 'out0') } },
        { id: asPortId('plain'), binds: { kind: 'port', ...port('plain', 'out0') } },
        ...(state === 'running' ? [{ id: asPortId('source'), binds: { kind: 'port' as const, ...port('source', 'out0') } }] : []),
        ...(state !== 'grouped' && (!muted || mutedExport) ? [{ id: asPortId('field'), binds: { kind: 'widgetTap' as const, ...tap('source', seedInput) } }] : []),
      ],
    ),
  }
  const root = {
    ...compileGraph({ nodes: {
      frame: { ...typedNode('frame', '#body', { item: state === 'outside' ? 0 : [0, 1, 2] }), ...(state !== 'outside' ? { region: { kind: 'repeat' as const, elementPorts: ['item'] } } : {}) },
      ...(boundaryWired ? { outer: typedNode('outer', 'ListSource', { value: [73, 89] }) } : {}),
    }, links: boundaryWired && state !== 'boundary-net'
      ? { incoming: link('incoming', port('outer', 'out0'), port('frame', 'item')) } : {},
    }),
    ...(state === 'boundary-net' ? { nets: { incoming: { id: asNetId('incoming'), name: 'incoming', source: port('outer', 'out0'), sinks: [port('frame', 'item')] } } } : {}),
  }
  const seedBody: GraphDef = {
    ...compileGraph({
      nodes: {
        inner: { ...typedNode('inner', 'SeedSource', { value: 41 }), ...(state.startsWith('nested-bypassed') || state === 'nested-internal-wire-bypassed' ? { mode: 'bypassed' as const } : {}) },
        upstream: typedNode('upstream', 'ValueNode', { value: 73 }),
      },
      links: internalFeed && state !== 'nested-internal-net' ? { incoming: link('incoming', port('upstream', 'out0'), port('inner', 'value')) } : {},
    }),
    ...(state === 'nested-internal-net' ? { nets: { incoming: { id: asNetId('incoming'), name: 'incoming', source: port('upstream', 'out0'), sinks: [port('inner', 'value')] } } } : {}),
    id: asGraphDefId('seed-body'),
    boundary: boundaryOf(
      [{ id: asPortId('value'), promoted: true, binds: { kind: 'port', ...port('inner', 'value') } }],
      [{ id: asPortId('out0'), binds: { kind: 'port', ...port('inner', 'out0') } }],
    ),
  }
  const result = compile({
    document: { ...doc(root), graphs: { g0: root, body: child, ...(nested ? { 'seed-body': seedBody } : {}) } },
    revision: 1, resolve: (type) => schemas.get(type), scope: { kind: 'full' },
    connection: asConnectionId('c0'), schemaHash: 'seed-tap-test',
    graphFeatures: ['regions', ...(legacy ? [] : ['absentInput']), ...(state === 'unsupported' ? [] : ['seedFields'])],
  })
  if (state === 'unsupported') {
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics.map((d) => d.code)).toContain('compile.seedFields.unsupported')
    return
  }
  if (mutedExport) {
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'compile.region.outputUnresolved', message: "region output 'field' is driven by a muted occurrence",
    }))
    return
  }
  expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
  if (!result.ok) return
  if (state === 'outside') {
    expect(result.artifact.prompt['frame.receiver']!.inputs.value).toBe(7)
    expect(result.artifact.prompt['frame.plain']!.inputs.value).toBe(7)
    expect(result.artifact.dinksterGraph?.seedFields).toBeUndefined()
    return
  }
  const frame = result.artifact.dinksterGraph!.nodes.frame!
  expect(isDinksterRegionEntry(frame)).toBe(true)
  if (!isDinksterRegionEntry(frame)) return
  const body = frame.region.body
  if (muted) {
    expect(body.seedFields).toBeUndefined()
    if (legacy) {
      expect(result.artifact.diagnostics.map((diagnostic) => diagnostic.code)).toContain('compile.link.dropped')
    }
    for (const id of ['receiver', 'plain']) {
      const receiver = body.nodes[id]!
      expect(receiver).toBeDefined()
      if (!isDinksterRegionEntry(receiver)) {
        if (legacy) expect(receiver.inputs.value).toBe(id === 'receiver' ? 3 : 99)
        else expect(receiver.inputs.value).toHaveProperty('$absent')
      }
    }
    return
  }
  const expected = wired
    ? { $link: { node: 'upstream', output: 'out0' } }
    : internalFeed
      ? { $link: { node: 'source.upstream', output: 'out0' } }
    : boundary || state === 'index'
      ? { $link: { node: '$region', output: boundary ? 'item' : 'index' } }
    : { $link: { node: '$seeds', output: JSON.stringify([`frame.${origin}`, seedInput]) } }
  for (const id of ['receiver', 'plain']) {
    const receiver = body.nodes[id]!
    expect(receiver).toBeDefined()
    if (!isDinksterRegionEntry(receiver)) expect(receiver.inputs.value).toEqual(expected)
  }
  if (state !== 'grouped') expect(frame.region.outputs.field!.source).toEqual(expected.$link)
  if (state === 'running') {
    const source = body.nodes.source!
    expect(source).toBeDefined()
    if (!isDinksterRegionEntry(source)) expect(source.inputs.value).toEqual(expected)
  }
  if (state === 'nested-internal-wire') {
    const source = body.nodes['source.inner']!
    expect(source).toBeDefined()
    if (!isDinksterRegionEntry(source)) expect(source.inputs.value).toEqual(expected)
  }
  expect(body.seedFields).toEqual(wired || internalFeed || boundary || state === 'index' ? undefined : {
    [JSON.stringify([`frame.${origin}`, seedInput])]: state === 'grouped'
      ? { node: 'source', nodeType: 'GroupSeedSource', input: seedInput, value: 7,
          context: { source: { nodeType: 'GroupSeedSource', inputs: { [seedInput]: null }, outputMembers: { 'mode.seeds': ['first'] }, slotVariants: { mode: 'large' } } } }
      : { node: origin, nodeType: 'SeedSource', input: 'value', value: state === 'nested-bypassed-inner-value' ? 41 : 7 },
  })
})

describe('widget intrinsic defaults at compile (required inputs, not taps)', () => {
  it('lowers one ordered MULTI_COMBO array and preserves duplicates and OOV values', () => {
    const values = ['beta', 'outside-current-options', 'beta']
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'MultiValueNode', { value: values }) },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.prompt['a']!.inputs['value']).toEqual(values)
  })

  it('a required INT widget with no stored value and no schema default stages 0, never compile.input.missing', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'NoDefaultNode') },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) {
      expect(result.artifact.prompt['a']!.inputs['value']).toBe(0)
      expect(result.artifact.diagnostics.map((d) => d.code)).not.toContain('compile.input.missing')
    }
  })

  it('an OPTIONAL widget with no stored value and no schema default stays ABSENT from the prompt', () => {
    // Regression: the intrinsic fallback must never widen to optional inputs
    // - they were always omitted (backend default applies) and never warned.
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'OptionalNoDefaultNode') },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) {
      expect('value' in result.artifact.prompt['a']!.inputs).toBe(false)
      expect(result.artifact.diagnostics.map((d) => d.code)).not.toContain('compile.input.missing')
    }
  })

  it('an OPTIONAL widget with a declared schema default still stages that default', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'OptionalWithDefaultNode') },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.prompt['a']!.inputs['value']).toBe(7)
  })

  it('a required widget with NO intrinsic value (empty COMBO) still warns compile.input.missing', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'NoIntrinsicNode') },
    }))
    if (result.ok) {
      expect(result.artifact.prompt['a']!.inputs['value']).toBeUndefined()
      const missing = result.artifact.diagnostics.find((d) => d.code === 'compile.input.missing')
      expect(missing?.severity).toBe('warning')
      expect(missing?.blocksExecution).toBe(true)
    } else {
      const missing = result.diagnostics.find((d) => d.code === 'compile.input.missing')
      expect(missing?.severity).toBe('warning')
      expect(missing?.blocksExecution).toBe(true)
    }
  })
})

describe('widget tap compile', () => {
  it('bakes a tapped stored value into the consumer prompt input', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'ValueNode', { value: 42 }), b: typedNode('b') },
      links: { l1: link('l1', tap('a', 'value'), port('b', 'value')) },
    }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.artifact.prompt['b']!.inputs['value']).toBe(42)
  })

  it('bakes the elaborated widget default when no value is stored', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a'), b: typedNode('b') },
      links: { l1: link('l1', tap('a', 'value'), port('b', 'value')) },
    }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.artifact.prompt['b']!.inputs['value']).toBe(17)
  })

  it('bakes the widget kind\'s intrinsic default when the schema declares none', () => {
    // An INT widget always shows a value (0 without a min); tapping it taps
    // that visible value - never a "no value" error.
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'NoDefaultNode'), b: typedNode('b') },
      links: { l1: link('l1', tap('a', 'value'), port('b', 'value')) },
    }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.artifact.prompt['b']!.inputs['value']).toBe(0)
  })

  it('reports compile.tap.novalue only for kinds with no intrinsic value', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'NoIntrinsicNode'), b: typedNode('b') },
      links: { l1: link('l1', tap('a', 'value'), port('b', 'value')) },
    }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics.map((d) => d.code)).toContain('compile.tap.novalue')
  })

  // Capability-absent path: without graphFeatures 'typedLiteral', a tap
  // literal into a NON-CONCRETE input would only fail server-side as
  // runtime.validation - compile refuses it loudly instead. (With the
  // capability it lowers to $typed - see the '$typed lowering' suite.)

  it('reports compile.tap.missingInput for an unknown tapped input id', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a'), b: typedNode('b') },
      links: { l1: link('l1', tap('a', 'missing'), port('b', 'value')) },
    }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics.map((d) => d.code)).toContain('compile.tap.missingInput')
  })

  it('drops a tap from a muted node with compile.link.dropped', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'ValueNode', { value: 42 }, 'muted'), b: typedNode('b', 'NoDefaultNode') },
      links: { l1: link('l1', tap('a', 'value'), port('b', 'value')) },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) {
      expect(result.artifact.diagnostics.map((d) => d.code)).toContain('compile.link.dropped')
      // With the tap dropped, the input is unconnected - the consumer's own
      // widget value applies (INT intrinsic default 0), not the tapped 42.
      expect(result.artifact.prompt['b']!.inputs['value']).toBe(0)
    }
  })

  it('aliases a driven tap to the real upstream producer', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a'), b: typedNode('b'), c: typedNode('c') },
      links: {
        l1: link('l1', port('a', 'out0'), port('b', 'value')),
        l2: link('l2', tap('b', 'value'), port('c', 'value')),
      },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.prompt['c']!.inputs['value']).toEqual(['a', 0])
  })

  it('aliases a driven tap through a reroute to the real upstream producer', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a'), b: typedNode('b'), c: typedNode('c') },
      reroutes: { r1: { id: asRerouteId('r1') } },
      links: {
        l1: link('l1', port('a', 'out0'), { reroute: asRerouteId('r1') }),
        l2: link('l2', { reroute: asRerouteId('r1') }, port('b', 'value')),
        l3: link('l3', tap('b', 'value'), port('c', 'value')),
      },
    }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.artifact.prompt['c']!.inputs['value']).toEqual(['a', 0])
  })
})

// The typed-literal graph wire form (joint contract pinned 6382cf1, backend
// shipped ea6eca7): with graphFeatures 'typedLiteral', a tap literal into a
// NON-CONCRETE destination lowers to {$typed: {type, value}} stamping the
// TAPPED input's concrete runtime type. EMISSION RULE: only non-concrete
// destinations - concrete ones keep the canonical plain literal, so a
// pre-form server can never silently accept a stamp as a value.
describe('$typed lowering (graphFeatures typedLiteral)', () => {
  const TYPED = ['typedLiteral']

  it('stamps a MULTI_COMBO tap as list<COMBO> only for a non-concrete destination', () => {
    const values = ['beta', 'alpha', 'beta']
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'MultiValueNode', { value: values }), w: typedNode('w', 'WildcardSink') },
      links: { l1: link('l1', tap('a', 'value'), port('w', 'source')) },
    }), TYPED)
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.prompt['w']!.inputs['source']).toEqual({
      $typed: { type: 'list<COMBO>', value: values },
    })

    const unsupported = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'MultiValueNode', { value: values }), w: typedNode('w', 'WildcardSink') },
      links: { l1: link('l1', tap('a', 'value'), port('w', 'source')) },
    }))
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) expect(unsupported.diagnostics.map((diagnostic) => diagnostic.code)).toContain('compile.tap.nonConcreteTarget')
  })

  it('lowers an undriven tap into a wildcard input to a $typed marker', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a', 'ValueNode', { value: 42 }), w: typedNode('w', 'WildcardSink') },
      links: { l1: link('l1', tap('a', 'value'), port('w', 'source')) },
    }), TYPED)
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) {
      expect(result.artifact.prompt['w']!.inputs['source']).toEqual({ $typed: { type: 'INT', value: 42 } })
      expect(result.artifact.diagnostics.map((d) => d.code)).not.toContain('compile.tap.nonConcreteTarget')
    }
  })

  it('a DRIVEN tap into a wildcard input still lowers to an ordinary link, never $typed', () => {
    const result = compileDoc(compileGraph({
      nodes: { a: typedNode('a'), c: typedNode('c'), w: typedNode('w', 'WildcardSink') },
      links: {
        l1: link('l1', port('c', 'out0'), port('a', 'value')),
        l2: link('l2', tap('a', 'value'), port('w', 'source')),
      },
    }), TYPED)
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.prompt['w']!.inputs['source']).toEqual(['c', 0])
  })

  it('a bypass fallback baking a tap literal into a wildcard input emits $typed', () => {
    // Same topology as the capability-absent bypass test: a's tap drives
    // bypassed b; the passthrough falls back to the tapped literal, which
    // stamps exactly like the direct tap lowering.
    const result = compileDoc(compileGraph({
      nodes: {
        a: typedNode('a', 'ValueNode', { value: 42 }),
        b: { ...typedNode('b'), mode: 'bypassed' } as GraphDef['nodes'][string],
        w: typedNode('w', 'WildcardSink'),
      },
      links: {
        l1: link('l1', tap('a', 'value'), port('b', 'value')),
        l2: link('l2', port('b', 'out0'), port('w', 'source')),
      },
    }), TYPED)
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.prompt['w']!.inputs['source']).toEqual({ $typed: { type: 'INT', value: 42 } })
  })

})

describe('widget tap companion values', () => {
  const sourcesOf = (g: GraphDef) => occurrenceWalker({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'taps', root: g.id,
    graphs: { [g.id]: g }, view: { graphs: {} } } as unknown as WorkflowDocument, () => undefined).sourcesOf({ graphId: g.id, instancePath: [] })
  it('resolves a literal tap with a stored value', () => {
    const g = compileGraph({
      nodes: { a: typedNode('a', 'ValueNode', { value: 42 }), b: typedNode('b') },
      links: { l1: link('l1', tap('a', 'value'), port('b', 'value')) },
    })
    expect(sourcesOf(g).get('b')?.get('value')).toEqual({ kind: 'literal', value: 42 })
  })

  it('resolves a driven tap to the real upstream producer', () => {
    const g = compileGraph({
      nodes: { a: typedNode('a'), b: typedNode('b'), c: typedNode('c') },
      links: {
        l1: link('l1', port('a', 'out0'), port('b', 'value')),
        l2: link('l2', tap('b', 'value'), port('c', 'value')),
      },
    })
    expect(sourcesOf(g).get('c')?.get('value')).toEqual({ kind: 'producer', node: 'a', output: 'out0', graphId: 'g0', instancePath: [] })
  })
})

describe('widget tap format', () => {
  it('runtime validation accepts a tap source', () => {
    const sourceDoc = doc(graph({ l1: link('l1', tap('a', 'value'), port('b', 'value')) }))
    expect(validateDocumentShape(sourceDoc)).toEqual([])
  })
})
