/**
 * Deprecation + replacement engine tests. The contract under test:
 * - rules are validated DATA; unmatched guards keep the source unchanged
 * - registry layers rules schema > pack > core, appending within a layer
 * - guards read document state only (values, links, net sinks)
 * - planning is pure; errors mean NO plan, warnings mean review-required
 * - unmapped connections are dropped EXPLICITLY (never silently)
 * - dynamic member connections are invisible to rules and always dropped
 * - node.replace applies a plan as ONE atomic, undoable transaction and
 *   rejects stale plans without mutating anything
 */
import { describe, expect, it } from 'vitest'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { createLocalSession } from '../src/commands/session.js'
import { DocumentStore } from '../src/commands/store.js'
import type { GraphDef, Json, WorkflowDocument } from '../src/format/document.js'
import { netViewPositions } from '../src/format/net-views.js'
import { asGraphDefId, asLineageId, asLinkId, asNetId, asNodeId, asPortId, isPortEndpoint } from '../src/ids.js'
import { checkDocument } from '../src/invariants.js'
import { isReplacementRule, type ReplacementRule } from '../src/replace/model.js'
import { planReplacement, REPLACEMENT_MIGRATION_ARCHIVE_EXT_KEY, type NodeReplacePlan } from '../src/replace/plan.js'
import { planPresetInsertion } from '../src/replace/preset.js'
import { createReplacementRegistry } from '../src/replace/registry.js'
import { documentNeedsReplacementRules, registerSchemaRules, replacementInvocation, scanReplacements } from '../src/replace/scan.js'
import type { BodyRow, GroupSpec, InputSpec, NodeSchema, OutputSpec, TypeExpr } from '../src/schema/model.js'
import { boundaryOf, boundaryItems } from '../src/format/document.js'
import { compile } from '../src/compile/compile.js'
import { joinedNodeRemovalInvocation, planReplacementJoins } from '../src/replace/join-plan.js'
import { importLitegraph } from '../src/format/import-litegraph.js'
import { parseDinksterSchema } from '../src/schema/dinkster-wire.js'
import { loadDocument } from '../src/format/migrate.js'
import { PRIMITIVE_SCHEMAS, withPrimitives } from './fixtures/primitive-schemas.js'

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

const IMAGE: TypeExpr = { kind: 'concrete', name: 'IMAGE' }

const port = (node: string, portId: string) => ({ node: asNodeId(node), port: asPortId(portId) })

const input = (id: string, extra?: Partial<InputSpec>): InputSpec => ({
  kind: 'input',
  id,
  type: IMAGE,
  optional: false,
  ...extra,
})
const widgetInput = (id: string, dflt?: unknown, extra?: Partial<InputSpec>): InputSpec => ({
  kind: 'input',
  id,
  type: { kind: 'concrete', name: 'FLOAT' },
  optional: false,
  widget: { widgetType: 'number', options: {}, ...(dflt !== undefined ? { default: dflt } : {}) },
  ...extra,
})
const output = (id: string): OutputSpec => ({ kind: 'output', id, type: IMAGE })

const schemaOf = (type: string, items: BodyRow[]): NodeSchema => ({
  type,
  displayName: type,
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: items,
})

/** Old node: image in, strength widget, image out. */
const schemas: Record<string, NodeSchema> = {
  TapOld: schemaOf('TapOld', [widgetInput('amount', 0.5)]),
  TapSame: schemaOf('TapSame', [widgetInput('amount', 1)]),
  TapSameReordered: schemaOf('TapSameReordered', [widgetInput('amount', 1, {
    type: { name: 'FLOAT', kind: 'concrete' },
  })]),
  TapWrongType: schemaOf('TapWrongType', [widgetInput('amount', 1, { type: IMAGE })]),
  TapForced: schemaOf('TapForced', [widgetInput('amount', 1, { forceInput: true })]),
  TapDynamic: schemaOf('TapDynamic', [{
    kind: 'choice', id: 'amount', required: false, shared: [], options: [{ key: 'one', rows: [widgetInput('amount', 1)] }],
  }]),
  TapChoiceOld: schemaOf('TapChoiceOld', [{
    kind: 'choice', id: 'mode', required: true, shared: [], options: [{ key: 'a', rows: [widgetInput('amount', 1)] }, { key: 'b', rows: [] }],
  }]),
  TapChoiceNew: schemaOf('TapChoiceNew', [{
    kind: 'choice', id: 'mode', required: true, shared: [], options: [{ key: 'a', rows: [widgetInput('amount', 2)] }, { key: 'b', rows: [] }],
  }]),
  TapMaskOld: schemaOf('TapMaskOld', [widgetInput('amount', 0.5, { type: { kind: 'concrete', name: 'MASK' } })]),
  TapMaskComfy: schemaOf('TapMaskComfy', [widgetInput('amount', 1, { type: { kind: 'concrete', name: 'comfy.MASK' } })]),
  NewNode: schemaOf('NewNode', [
    input('image'),
    widgetInput('strength', 1.0),
    widgetInput('mode', undefined, {
      type: { kind: 'concrete', name: 'COMBO' },
      widget: { widgetType: 'combo', options: {}, default: 'bilinear' },
    }),
    output('image'),
  ]),
  RenamedPorts: schemaOf('RenamedPorts', [
    input('pixels'),
    widgetInput('scale', 2.0),
    output('result'),
  ]),
  SeededNode: schemaOf('SeededNode', [
    widgetInput('seed', 0, { widget: { widgetType: 'number', options: {}, default: 0, controller: 'after_generate' } }),
    output('image'),
  ]),
  NoWidgetTarget: schemaOf('NoWidgetTarget', [input('image'), output('image')]),
  SamePorts: schemaOf('SamePorts', [input('in_image'), output('out_image')]),
  TwoOut: schemaOf('TwoOut', [output('a'), output('b')]),
  ListPrimary: schemaOf('ListPrimary', [input('images'), output('items')]),
  ListJoin: schemaOf('ListJoin', [
    input('a'),
    input('b'),
    widgetInput('count', 1),
    widgetInput('scale', 1, {
      widget: { widgetType: 'number', options: {}, default: 1, controller: 'after_generate' },
    }),
    widgetInput('untouched', 7),
    output('items'),
  ]),
  ListSplit: schemaOf('ListSplit', [input('items'), output('first')]),
  LegacyColon: schemaOf('LegacyColon', [input('in:old'), output('out:old')]),
}
const resolve = (type: string): NodeSchema | undefined => schemas[type]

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

function doc(graphs: Record<string, GraphDef>, root = 'g0'): WorkflowDocument {
  return {
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: asLineageId('lin1'),
    root: asGraphDefId(root),
    graphs,
    view: { graphs: {} },
  }
}

it('keeps authored values after reopening and accepting defaults from a changed loader', () => {
  const sampler = { ...schemaOf('Sample', [input('model'), widgetInput('steps', 20), widgetInput('cfg', 8)]),
    modelProfiles: [
      { family: 'A', input: 'model', filenames: ['a.sft'], sourceTypes: [], defaults: { steps: 25, cfg: 7 } },
      { family: 'B', input: 'model', filenames: ['b.sft'], sourceTypes: [], defaults: { steps: 10, cfg: 1 } },
    ] }
  const loader = schemaOf('Load', [output('model')])
  const open = (document: WorkflowDocument) => createLocalSession(document, coreCommandRegistry(), {
    schemaResolverFor: () => type => type === 'Sample' ? sampler : loader,
  })
  const asset = (name: string) => ({ name, virtualPath: name, mediaType: '', size: 1, digest: `blake3:${'a'.repeat(64)}` })
  const graphId = 'g0'
  const store = open(doc({ g0: graph({ id: graphId, nodes: {
    source: { id: asNodeId('source'), type: 'Load', values: { file: asset('a.sft') } },
    saved: { id: asNodeId('saved'), type: 'Sample', values: { steps: 20, cfg: 8 } },
  } }) }))
  const nodeId = store.predictedNodeId(graphId)!
  store.dispatch({ command: 'node.add', params: { graphId, type: 'Sample', position: { x: 0, y: 0 } } })
  for (const id of ['saved', nodeId]) store.dispatch({ command: 'link.connect', params: {
    graphId, from: port('source', 'model'), to: port(id, 'model'),
  } })
  expect(store.doc.graphs.g0!.nodes[nodeId]!.values).toEqual({ steps: 25, cfg: 7 })
  store.dispatch({ command: 'node.setValue', params: { graphId, nodeId, inputId: 'steps', value: 20 } })
  const reopened = open(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!)
  reopened.dispatch({ command: 'node.setValue', params: { graphId, nodeId: 'source', inputId: 'file', value: asset('b.sft') } })
  expect(reopened.doc.graphs.g0!.nodes[nodeId]!.values).toEqual({ steps: 20, cfg: 7 })
  reopened.dispatch({ command: 'node.applyModelProfile', params: { graphId, nodeId, family: 'B' } })
  expect(reopened.doc.graphs.g0!.nodes[nodeId]!.values).toEqual({ steps: 20, cfg: 1 })
  expect(reopened.doc.graphs.g0!.nodes.saved!.values).toEqual({ steps: 20, cfg: 8 })
})

it('inserts a single-operation preset through its migration mapping and preserves undo', () => {
  const rule: ReplacementRule = {
    from: 'LegacyModelOnly', preset: { name: 'Model only' },
    sourceBody: [{ kind: 'input', id: 'strength', type: { kind: 'concrete', types: ['FLOAT'] },
      default: -0.75, widget: { type: 'number', options: {} } }],
    cases: [{ to: 'NewNode', inputs: { strength: { kind: 'copy', input: 'strength' } } }],
  }
  const document = doc({ g0: graph({ id: 'g0' }) })
  const result = planPresetInsertion(document, 'g0', 'n100', rule, resolve)
  expect(result.diagnostics).toEqual([])
  expect(result.plan?.values).toEqual({ strength: -0.75, mode: 'bilinear' })
  const store = new DocumentStore(document, coreCommandRegistry())
  expect(store.dispatch({ command: 'node.add', params: {
    graphId: 'g0', type: result.plan!.to, values: result.plan!.values,
    position: { x: 30, y: 50 },
  } }).ok).toBe(true)
  expect(Object.values(store.doc.graphs.g0!.nodes)).toMatchObject([{ type: 'NewNode', values: { strength: -0.75, mode: 'bilinear' } }])
  expect(Object.keys(store.doc.graphs)).toEqual(['g0'])
  expect(loadDocument(JSON.parse(JSON.stringify(store.doc))).document).toBeDefined()
  store.undo()
  expect(store.doc.graphs.g0!.nodes).toEqual({})
})

const node = (id: string, type: string, values: Record<string, Json> = {}, extra?: object) => ({
  id: asNodeId(id),
  type,
  values,
  ...extra,
})

const link = (id: string, from: object, to: object) => ({ id: asLinkId(id), from, to }) as GraphDef['links'][string]
const net = (id: string, source: object, sinks: object[]) =>
  ({ id: asNetId(id), name: id, source, sinks }) as GraphDef['nets'][string]

/** OldNode instance wired: producer -> in_image, out_image -> consumer. */
function wiredDoc(): WorkflowDocument {
  return doc({
    g0: graph({
      id: 'g0',
      nodes: {
        src: node('src', 'Producer'),
        old: node('old', 'OldNode', { amount: 0.5 }),
        dst: node('dst', 'Consumer'),
      },
      links: {
        l1: link('l1', port('src', 'out'), port('old', 'in_image')),
        l2: link('l2', port('old', 'out_image'), port('dst', 'in')),
        l3: link('l3', port('old', 'out_image'), port('dst', 'in2')),
      },
    }),
  })
}

const basicRule: ReplacementRule = {
  from: 'OldNode',
  cases: [
    {
      to: 'NewNode',
      inputs: { image: { kind: 'copy', input: 'in_image' }, strength: { kind: 'value', input: 'amount' } },
      outputs: { image: 'out_image' },
    },
  ],
}

describe('removing a pass-through node', () => {
  it('keeps a replacement node while its extra outputs repeat the exact source input', () => {
    const source = schemaOf('PreviewOld', [input('image'), input('mask'), output('image')])
    const target = { ...schemaOf('Preview', [input('value')]), isOutputNode: true }
    const producer = schemaOf('Producer', [output('out')])
    const consumer = { ...schemaOf('Consumer', [input('in')]), isOutputNode: true }
    const available = [source, target, producer, consumer]
    const resolver = (type: string) => available.find((schema) => schema.type === type)
    const before = doc({ g0: graph({ id: 'g0', nodes: {
      image: node('image', 'Producer'), mask: node('mask', 'Producer'),
      old: node('old', 'PreviewOld'), dst: node('dst', 'Consumer'),
    }, links: {
      lImage: link('lImage', port('image', 'out'), port('old', 'image')),
      lMask: link('lMask', port('mask', 'out'), port('old', 'mask')),
      out: link('out', port('old', 'image'), port('dst', 'in')),
    } }) })
    const rule: ReplacementRule = { from: 'PreviewOld', cases: [{ to: 'Preview',
      inputs: { value: { kind: 'copy', input: 'image' } }, joins: [{ input: 'image', output: 'image' }],
    }] }
    const registry = createReplacementRegistry()
    expect(registry.register('pack', rule)).toEqual([])
    const items = scanReplacements(before, registry, resolver, available)
    expect(items[0]!.plan).toBeDefined()
    const invocation = replacementInvocation(items, before, resolver, available)!
    expect(invocation).toBeDefined()
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolver }))
    const applied = store.dispatch(invocation)
    expect(applied.ok, JSON.stringify(applied.diagnostics)).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old!.type).toBe('Preview')
    const result = compile({ document: store.doc, revision: 1, resolve: resolver, scope: { kind: 'full' },
      connection: 'join' as never, schemaHash: 'join' })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    expect(result.artifact.prompt.old!.inputs.value).toEqual(['image', 0])
    expect(result.artifact.prompt.dst!.inputs.in).toEqual(['image', 0])
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old!.type).toBe('Preview')

    const imported = importLitegraph({ nodes: [
      { id: 1, type: 'Producer', outputs: [{ name: 'out', type: 'IMAGE', links: [1] }] },
      { id: 2, type: 'Producer', outputs: [{ name: 'out', type: 'IMAGE', links: [2] }] },
      { id: 3, type: 'PreviewOld', inputs: [{ name: 'image', type: 'IMAGE', link: 1 },
        { name: 'mask', type: 'IMAGE', link: 2 }], outputs: [{ name: 'image', type: 'IMAGE', links: [3] }] },
      { id: 4, type: 'Consumer', inputs: [{ name: 'in', type: 'IMAGE', link: 3 }] },
    ], links: [[1, 1, 0, 3, 0, 'IMAGE'], [2, 2, 0, 3, 1, 'IMAGE'], [3, 3, 0, 4, 0, 'IMAGE']] },
    resolver, undefined, [{ schema: target, interfaces: available, rule }], available)
    expect(imported.document?.graphs.g0!.nodes.n3!.type).toBe('Preview')
    const importedResult = compile({ document: imported.document!, revision: 1, resolve: resolver, scope: { kind: 'full' },
      connection: 'join' as never, schemaHash: 'join' })
    expect(importedResult.ok, JSON.stringify(!importedResult.ok && importedResult.diagnostics)).toBe(true)
    if (!importedResult.ok) throw new Error(JSON.stringify(importedResult.diagnostics))
    expect(importedResult.artifact.prompt.n3!.inputs.value).toEqual(['n1', 0])
    expect(importedResult.artifact.prompt.n4!.inputs.in).toEqual(['n1', 0])

    const FLOAT: TypeExpr = { kind: 'concrete', name: 'FLOAT' }
    const primitive = schemaOf('Float', [widgetInput('value', 73, {
      widget: { widgetType: 'FLOAT', options: {}, default: 73 },
    }), { kind: 'output', id: 'out', type: FLOAT, knownValue: { input: 'value' } }])
    const numericSource = schemaOf('PreviewOld', [widgetInput('image', 19, {
      widget: { widgetType: 'FLOAT', options: {}, default: 19 },
    }), widgetInput('mask', 31),
      { kind: 'output', id: 'image', type: FLOAT }])
    const numericTarget = { ...schemaOf('Preview', [widgetInput('value', -1)]), isOutputNode: true }
    const numericConsumer = { ...schemaOf('Consumer', [widgetInput('in', -2)]), isOutputNode: true }
    const numericSchemas = [primitive, numericSource, numericTarget, numericConsumer]
    const numericResolve = (type: string) => numericSchemas.find((schema) => schema.type === type)
    for (const controller of [undefined, 'increment'] as const) {
      const literal = doc({ g0: graph({ id: 'g0', nodes: {
        old: { ...node('old', 'PreviewOld', { image: 0, mask: 47 }),
          ...(controller === undefined ? {} : { controllers: { image: controller } }) },
        dst: node('dst', 'Consumer'),
      }, links: { out: link('out', port('old', 'image'), port('dst', 'in')) } }) })
      const scanned = scanReplacements(literal, registry, numericResolve, numericSchemas)
      expect(scanned[0]?.plan, JSON.stringify(scanned[0]?.diagnostics)).toBeDefined()
      const invoke = replacementInvocation(scanned, literal, numericResolve, numericSchemas)!
      expect(invoke).toBeDefined()
      const initial = new DocumentStore(literal, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => numericResolve }))
      const replay = new DocumentStore(literal, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'shared-replay' }))
      const applied = initial.dispatch({ ...invoke, actor: 'alice' })
      expect(applied.ok, JSON.stringify(applied.diagnostics)).toBe(true)
      const repeated = replay.dispatch({ ...invoke, actor: 'bob' })
      expect(repeated.ok, JSON.stringify(repeated.diagnostics)).toBe(true)
      expect(replay.doc).toEqual(initial.doc)
      const result = compile({ document: initial.doc, revision: 1, resolve: numericResolve, scope: { kind: 'full' },
        connection: 'join' as never, schemaHash: 'join' })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
      expect(result.artifact.prompt.old!.inputs.value).toBe(0)
      expect(result.artifact.prompt.dst!.inputs.in).toBe(0)
      expect(Object.values(initial.doc.graphs.g0!.nodes).filter((node) => node.controllers?.value === controller &&
        controller !== undefined)).toHaveLength(controller === undefined ? 0 : 1)
      expect(initial.undo()).toBe(true)
      expect(initial.doc).toEqual(literal)
      expect(initial.redo()).toBe(true)
      expect(initial.doc).toEqual(replay.doc)
    }
  })

  it('keeps the named value at every consumer, refuses changed plans, and undoes the whole removal', () => {
    const FLOAT: TypeExpr = { kind: 'concrete', name: 'FLOAT' }
    const number = (id: string, value: number) => widgetInput(id, value, {
      widget: { widgetType: 'FLOAT', options: {}, default: value },
    })
    const primitive = schemaOf('Float', [number('value', 0),
      { kind: 'output', id: 'out', type: FLOAT, knownValue: { input: 'value' } }])
    const pass = schemaOf('Pass', [number('a', 99), number('b', 42),
      { kind: 'output', id: 'out', type: FLOAT }])
    const sink = { ...schemaOf('Sink', [number('value', -1)]), isOutputNode: true }
    const available = [primitive, pass, sink]
    const resolver = (type: string) => available.find((schema) => schema.type === type)
    for (const mode of ['wire', 'literal', 'boundary', 'boundary-route'] as const) {
      const exposed = mode === 'boundary' || mode === 'boundary-route'
      const inner = graph({ id: 'g0', nodes: {
        old: node('old', 'Pass', { a: 99, b: 0 }),
        src: node('src', 'Float', { value: 31 }),
        dst: node('dst', 'Sink'), dst2: node('dst2', 'Sink'),
      }, links: {
        ...(mode === 'wire' ? { incoming: link('incoming', port('src', 'out'), port('old', 'b')) } : {}),
        ...(mode === 'boundary-route' ? { incoming: link('incoming', { reroute: 'r1' }, port('old', 'b')) } : {}),
        outgoing: link('outgoing', port('old', 'out'), port('dst', 'value')),
      }, nets: { fanout: net('fanout', port('old', 'out'), [port('dst2', 'value')]) },
      ...(mode === 'boundary-route' ? { reroutes: { r1: { id: 'r1' } as GraphDef['reroutes'][string] } } : {}),
      ...(exposed ? { boundary: boundaryOf([
        { id: 'amount', promoted: true, binds: { kind: 'port', ...port('old', 'b'),
          ...(mode === 'boundary-route' ? { viaReroute: 'r1' as never } : {}) } },
      ], [{ id: 'result', binds: { kind: 'port', ...port('old', 'out') } }]) } : {}) })
      const before = exposed ? doc({ g0: inner, root: graph({ id: 'root', nodes: {
        inst: node('inst', '#g0', { amount: 37 }), outside: node('outside', 'Sink'),
      }, links: { external: link('external', port('inst', 'result'), port('outside', 'value')) } }) }, 'root') : doc({ g0: inner })
      const planned = planReplacementJoins(before, 'g0', 'old', pass, [{ input: 'b', output: 'out' }], available, resolver)
      expect(planned.diagnostics).toEqual([])
      expect(planned.plan).toBeDefined()
      const invocation = joinedNodeRemovalInvocation(before, planned.plan!)!
      const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolver }))
      const applied = store.dispatch(invocation)
      expect(applied.ok, JSON.stringify(applied.diagnostics)).toBe(true)
      expect(store.doc.graphs.g0!.nodes.old).toBeUndefined()
      const result = compile({ document: store.doc, revision: 1, resolve: resolver, scope: { kind: 'full' },
        connection: 'join' as never, schemaHash: 'join' })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
      const expected = mode === 'wire' ? 31 : mode === 'literal' ? 0 : 37
      const values = Object.values(result.artifact.prompt).filter((node) => node.class_type === 'Sink')
        .map((node) => node.inputs.value)
      expect(values).toEqual(exposed ? [expected, expected, expected] : [expected, expected])
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.g0!.nodes).toEqual(before.graphs.g0!.nodes)
      expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)
      expect(store.doc.graphs.g0!.nets).toEqual(before.graphs.g0!.nets)
      expect(store.doc.graphs.g0!.boundary).toEqual(before.graphs.g0!.boundary)
      expect(store.redo()).toBe(true)
      expect(store.doc.graphs.g0!.nodes.old).toBeUndefined()
      const changed = structuredClone(before)
      ;(changed.graphs.g0!.nodes as Record<string, unknown>).old = node('old', 'Pass', { b: 73 })
      const staleStore = new DocumentStore(changed, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolver }))
      expect(staleStore.dispatch(invocation).ok).toBe(false)
      expect(staleStore.doc).toEqual(changed)
      const changedSchemaStore = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => (type) => type === 'Sink'
          ? { ...sink, body: [input('value')] } : resolver(type) }))
      expect(changedSchemaStore.dispatch(invocation).ok).toBe(false)
      expect(changedSchemaStore.doc).toEqual(before)
    }
  })
})

// ---------------------------------------------------------------------------
// Rule shape validation
// ---------------------------------------------------------------------------

describe('isReplacementRule', () => {
  it('accepts a rule that changes the type, renames inputs and outputs and moves a stored value', () => {
    const rule = {
      from: 'ForeignSwitch',
      migration: { historicalInputs: ['switch', 'on_false', 'on_true'] },
      cases: [
        { when: { kind: 'valueEquals', input: 'switch', value: true }, to: 'Switch',
          inputs: { pick: { kind: 'constant', value: 'b2' }, first: { kind: 'copy', input: 'on_false' } }, outputs: { value: 'output' } },
        { to: 'Switch', inputs: { pick: { kind: 'value', input: 'switch' }, first: { kind: 'copy', input: 'on_false' } }, outputs: { value: 'output' } },
      ],
    }
    expect(isReplacementRule(JSON.parse(JSON.stringify(rule)))).toBe(true)
    expect(isReplacementRule({ ...rule, migration: { historicalInputs: [] } })).toBe(false)
  })

  it('rejects malformed predicates, transforms, and mappings', () => {
    expect(isReplacementRule({ from: 'A', cases: [{ when: { kind: 'nope' }, to: 'B' }] })).toBe(false)
    for (const output of ['', null, 7, undefined]) {
      expect(isReplacementRule({ from: 'A', cases: [
        { when: { kind: 'outputConnected', output }, to: 'B' }, { to: 'B' },
      ] })).toBe(false)
    }
    expect(
      isReplacementRule({
        from: 'A',
        cases: [{ to: 'B', inputs: { x: { kind: 'value', input: 'y', transform: { kind: 'wat' } } } }],
      }),
    ).toBe(false)
    expect(isReplacementRule({ from: 'A', cases: [{ to: 'B', inputs: { x: { kind: 'copy' } } }] })).toBe(false)
    expect(isReplacementRule({ from: 'A', cases: [] })).toBe(false)
    expect(isReplacementRule({ from: '', cases: [{ to: 'B' }] })).toBe(false)
  })

  it('rejects cyclic internal links, doubly-fed inputs, and malformed helper addresses', () => {
    expect(
      isReplacementRule({
        from: 'A',
        cases: [{
          to: 'B',
          slotVariants: { mode: { kind: 'copy', input: 'legacy_mode' } },
          inputs: { mode: { kind: 'copy', input: 'legacy_mode' } },
        }],
      }),
    ).toBe(false)
    expect(
      isReplacementRule({
        from: 'A',
        cases: [{
          to: 'B',
          slotVariants: { mask: { kind: 'link', input: 'legacy_mask' } },
          links: [{ from: 'output', to: 'mask' }],
        }],
      }),
    ).toBe(false)
    expect(
      isReplacementRule({
        from: 'A',
        cases: [{
          to: 'B',
          nodes: { helper: { type: 'H' } },
          links: [
            { from: 'out', to: 'helper:in' },
            { from: 'helper:out', to: 'in' },
          ],
        }],
      }),
    ).toBe(false)
    expect(
      isReplacementRule({
        from: 'A',
        cases: [{
          to: 'B',
          nodes: { helper: { type: 'H' } },
          inputs: { 'helper:in': { kind: 'constant', value: 1 } },
          links: [{ from: 'out', to: 'helper:in' }],
        }],
      }),
    ).toBe(false)
    for (const address of ['missing:in', 'helper:in:extra', ':in', 'helper:']) {
      expect(
        isReplacementRule({
          from: 'A',
          cases: [{
            to: 'B',
            nodes: { helper: { type: 'H' } },
            inputs: { [address]: { kind: 'constant', value: 1 } },
          }],
        }),
      ).toBe(false)
    }
  })

})

// ---------------------------------------------------------------------------
// Guard selection
// ---------------------------------------------------------------------------

describe('planReplacement guards', () => {
  it('keeps a Primitive-driven Video Combine loop count instead of selecting its stored-zero conversion', () => {
    const source = schemaOf('VHS_VideoCombine', [widgetInput('loop_count', 0, {
      type: { kind: 'concrete', name: 'INT' },
      widget: { widgetType: 'INT', options: { min: 0, step: 1 }, default: 0 },
    })])
    const target = schemaOf('SaveGif', [widgetInput('repeat', 0)])
    const localResolve = withPrimitives((type) => [source, target].find((schema) => schema.type === type))
    const rule: ReplacementRule = { from: source.type, cases: [
      { when: { kind: 'valueEquals', input: 'loop_count', value: 0 }, to: target.type,
        inputs: { repeat: { kind: 'constant', value: 0 } } },
      { to: target.type, inputs: { repeat: { kind: 'constant', value: 1 } } },
    ] }
    for (const connected of [false, true]) {
      const imported = importLitegraph({ nodes: [
        { id: 1, type: 'PrimitiveNode', outputs: [{ name: 'INT', type: 'INT', links: connected ? [1] : [] }],
          widgets_values: [3, 'increment'] },
        { id: 2, type: source.type, inputs: [{ name: 'loop_count', type: 'INT', link: connected ? 1 : null,
          widget: { name: 'loop_count' } }], widgets_values: [0] },
      ], links: connected ? [[1, 1, 0, 2, 0, 'INT']] : [] }, localResolve, undefined, [], [source, ...PRIMITIVE_SCHEMAS])
      const document = imported.document!
      expect(document).toBeDefined()
      const original = structuredClone(document)
      const registry = createReplacementRegistry()
      expect(registry.register('pack', rule)).toEqual([])
      const result = planReplacement(document, 'g0', 'n2', rule, localResolve)
      expect(document).toEqual(original)
      if (connected) {
        expect(document.graphs.g0!.nodes.n1!.controllers?.value).toBe('increment')
        expect(Object.values(document.graphs.g0!.links).some((wire) => isPortEndpoint(wire.from) &&
          isPortEndpoint(wire.to) && wire.from.node === 'n1' && wire.to.port === 'loop_count')).toBe(true)
        expect(result.plan).toBeUndefined()
        expect(result.decline).toEqual({ input: 'loop_count', kind: 'wired' })
        expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'replace.case.runtimeInput' &&
          diagnostic.data?.input === 'loop_count')).toBe(true)
        expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'replace.link.dropped')).toBe(false)
        expect(replacementInvocation(scanReplacements(document, registry, localResolve), document, localResolve)).toBeUndefined()
      } else {
        const store = new DocumentStore(document, coreCommandRegistry())
        expect(store.dispatch(replacementInvocation(scanReplacements(document, registry, localResolve), document, localResolve)!).ok).toBe(true)
        expect(store.doc.graphs.g0!.nodes.n2!.type).toBe(target.type)
        expect(store.doc.graphs.g0!.nodes.n2!.values.repeat).toBe(0)
        const converted = structuredClone(store.doc)
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(original)
        expect(store.redo()).toBe(true)
        expect(store.doc).toEqual(converted)
      }
    }
  })

  it('leaves a controlled selector unconverted without blocking controllers on copied inputs', () => {
    const rule: ReplacementRule = {
      from: 'OldNode',
      cases: [{
        when: { kind: 'all', of: [
          { kind: 'valueEquals', input: 'mode', value: 'old' },
          { kind: 'not', of: { kind: 'inputControlled', input: 'mode' } },
        ] },
        to: 'SeededNode',
        inputs: { seed: { kind: 'copy', input: 'seed' } },
      }],
    }
    const registry = createReplacementRegistry()
    expect(registry.register('pack', rule)).toEqual([])
    for (const controlled of [false, true]) {
      const d = doc({ g0: graph({
        id: 'g0',
        nodes: { old: node('old', 'OldNode', { mode: 'old', seed: 7 }, {
          controllers: { seed: 'increment', ...(controlled ? { mode: 'fixed' } : {}) },
        }) },
      }) })
      const original = structuredClone(d)
      const out = planReplacement(d, 'g0', 'old', rule, resolve)
      expect(d).toEqual(original)
      if (controlled) {
        expect(out.plan).toBeUndefined()
      } else {
        const store = new DocumentStore(d, coreCommandRegistry())
        const items = scanReplacements(d, registry, resolve)
        expect(store.dispatch(replacementInvocation(items, d, resolve)!).ok).toBe(true)
        expect(store.doc.graphs.g0!.nodes.old!.type).toBe('SeededNode')
        expect(store.doc.graphs.g0!.nodes.old!.values.seed).toBe(7)
        expect(store.doc.graphs.g0!.nodes.old!.controllers).toEqual({ seed: 'increment' })
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(original)
      }
    }
  })

  it.each(['none', 'other-output', 'other-node', 'link', 'net', 'empty-net', 'boundary'] as const)(
    'shows an output-loss warning only for a live named output: %s',
    (connection) => {
      const rule: ReplacementRule = {
        from: 'OldNode',
        cases: [
          {
            when: { kind: 'all', of: [{ kind: 'not', of: { kind: 'not', of: { kind: 'outputConnected', output: 'out_image' } } }] },
            to: 'NewNode',
            outputs: { image: 'out_image' },
            warning: 'The connected output changes.',
          },
          { to: 'NewNode', outputs: { image: 'out_image' } },
        ],
      }
      const d = doc({ g0: graph({
        id: 'g0',
        nodes: { old: node('old', 'OldNode', { out_image: 4 }), src: node('src', 'P'), dst: node('dst', 'C') },
        ...(['link', 'other-output', 'other-node'].includes(connection) ? {
          links: { l1: link('l1', port(connection === 'other-node' ? 'src' : 'old', connection === 'other-output' ? 'other' : 'out_image'), port('dst', 'image')) },
        } : {}),
        ...(['net', 'empty-net'].includes(connection) ? {
          nets: { n1: net('n1', port('old', 'out_image'), connection === 'net' ? [port('dst', 'image')] : []) },
        } : {}),
        ...(connection === 'boundary' ? {
          boundary: boundaryOf([], [{ id: 'out', binds: { kind: 'port', ...port('old', 'out_image') } }]),
        } : {}),
      }) })
      const registry = createReplacementRegistry()
      expect(registry.register('pack', rule)).toEqual([])
      const scanned = scanReplacements(d, registry, resolve)
      expect(scanned).toHaveLength(1)
      const result = planReplacement(d, 'g0', 'old', scanned[0]!.rule!, resolve)
      expect(result.plan).toBeDefined()
      const connected = ['link', 'net', 'boundary'].includes(connection)
      expect(result.diagnostics.filter((diagnostic) => diagnostic.code === 'replace.case.warning').map((diagnostic) => diagnostic.message))
        .toEqual(connected ? ['The connected output changes.'] : [])
      expect(result.plan?.caseIndex).toBe(connected ? 0 : 1)
    },
  )

  const guardedRule: ReplacementRule = {
    from: 'OldNode',
    cases: [
      { when: { kind: 'inputConnected', input: 'in_image' }, to: 'NoWidgetTarget', inputs: { image: { kind: 'link', input: 'in_image' } } },
      { when: { kind: 'valuePresent', input: 'amount' }, to: 'NewNode', inputs: { strength: { kind: 'value', input: 'amount' } } },
      { to: 'NewNode' },
    ],
  }

  it('selects the connected case when a link feeds the input', () => {
    const d = doc({
      g0: graph({
        id: 'g0',
        nodes: { src: node('src', 'P'), old: node('old', 'OldNode') },
        links: { l1: link('l1', port('src', 'out'), port('old', 'in_image')) },
      }),
    })
    const out = planReplacement(d, 'g0', 'old', guardedRule, resolve)
    expect(out.plan?.to).toBe('NoWidgetTarget')
    expect(out.plan?.caseIndex).toBe(0)
  })

  it('a named-net sink counts as connected', () => {
    const d = doc({
      g0: graph({
        id: 'g0',
        nodes: { src: node('src', 'P'), old: node('old', 'OldNode') },
        nets: { net1: net('net1', port('src', 'out'), [port('old', 'in_image')]) },
      }),
    })
    const out = planReplacement(d, 'g0', 'old', guardedRule, resolve)
    expect(out.plan?.caseIndex).toBe(0)
  })

})

// ---------------------------------------------------------------------------
// Value mapping
// ---------------------------------------------------------------------------

describe('planReplacement values', () => {

  it('constants and enum renames apply; missing enum mapping is fatal', () => {
    const rule: ReplacementRule = {
      from: 'OldNode',
      cases: [
        {
          to: 'NewNode',
          inputs: {
            strength: { kind: 'constant', value: 3 },
            mode: { kind: 'value', input: 'mode', transform: { kind: 'enumRename', map: { nearest: 'nearest-exact' } } },
          },
        },
      ],
    }
    const ok = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { mode: 'nearest' }) } }) })
    const out = planReplacement(ok, 'g0', 'old', rule, resolve)
    expect(out.plan!.values).toMatchObject({ strength: 3, mode: 'nearest-exact' })

    const bad = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { mode: 'mystery' }) } }) })
    const failed = planReplacement(bad, 'g0', 'old', rule, resolve)
    expect(failed.plan).toBeUndefined()
    expect(failed.diagnostics.some((d) => d.code === 'replace.transform.enum')).toBe(true)
  })

  it('scale transforms numbers and rejects non-numbers', () => {
    const rule: ReplacementRule = {
      from: 'OldNode',
      cases: [{ to: 'NewNode', inputs: { strength: { kind: 'value', input: 'amount', transform: { kind: 'scale', factor: 100, offset: 1 } } } }],
    }
    const d = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { amount: 0.25 }) } }) })
    expect(planReplacement(d, 'g0', 'old', rule, resolve).plan!.values.strength).toBe(26)

    const bad = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { amount: 'high' }) } }) })
    const failed = planReplacement(bad, 'g0', 'old', rule, resolve)
    expect(failed.plan).toBeUndefined()
    expect(failed.diagnostics.some((d) => d.code === 'replace.transform.scale')).toBe(true)
  })

  it('prefix preserves text, keeps missing defaults, and refuses nontext', () => {
    const rule: ReplacementRule = {
      from: 'OldNode',
      cases: [{ to: 'NewNode', inputs: { mode: { kind: 'value', input: 'mode', transform: { kind: 'prefix', text: 'mounts/input/' } } } }],
    }
    expect(isReplacementRule(rule)).toBe(true)
    for (const [source, expected] of [['frames/shot1', 'mounts/input/frames/shot1'], ['', 'mounts/input/']] as const) {
      const d = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { mode: source }) } }) })
      expect(planReplacement(d, 'g0', 'old', rule, resolve).plan!.values.mode).toBe(expected)
    }
    const missing = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode') } }) })
    expect(planReplacement(missing, 'g0', 'old', rule, resolve).plan!.values.mode).toBe('bilinear')
    for (const value of [null, false, 3, [], {}]) {
      const d = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { mode: value }) } }) })
      const result = planReplacement(d, 'g0', 'old', rule, resolve)
      expect(result.plan).toBeUndefined()
      expect(result.diagnostics.some((d) => d.code === 'replace.transform.prefix')).toBe(true)
    }
    for (const text of [undefined, null, false, 3, [], {}]) {
      expect(isReplacementRule({ ...rule, cases: [{ to: 'NewNode', inputs: { mode: { kind: 'value', input: 'mode', transform: { kind: 'prefix', text } } } }] })).toBe(false)
    }
  })

  it('field picks one member of a stored object, and a missing member leaves the default', () => {
    const rule: ReplacementRule = {
      from: 'OldNode',
      cases: [{ to: 'NewNode', inputs: { strength: { kind: 'value', input: 'amount', transform: { kind: 'field', path: ['box', 'width'] } } } }],
    }
    const d = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { amount: { box: { x: 3, width: 7 } } }) } }) })
    expect(planReplacement(d, 'g0', 'old', rule, resolve).plan!.values.strength).toBe(7)
    const missing = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { amount: { box: { x: 3 } } }) } }) })
    expect(planReplacement(missing, 'g0', 'old', rule, resolve).plan!.values.strength).toBe(1)
  })

  it('carries controller modes to the mapped target input', () => {
    const rule: ReplacementRule = {
      from: 'OldSeeded',
      cases: [{ to: 'SeededNode', inputs: { seed: { kind: 'value', input: 'noise_seed' } } }],
    }
    const d = doc({
      g0: graph({
        id: 'g0',
        nodes: { old: node('old', 'OldSeeded', { noise_seed: 42 }, { controllers: { noise_seed: 'randomize' } }) },
      }),
    })
    const out = planReplacement(d, 'g0', 'old', rule, resolve)
    expect(out.plan!.values.seed).toBe(42)
    expect(out.plan!.controllers).toEqual({ seed: 'randomize' })
  })

  it('copies socket literals without losing their runtime type, and keeps unsafe replacements unchanged', () => {
    const constantRule: ReplacementRule = {
      from: 'OldNode',
      cases: [{ to: 'NoWidgetTarget', inputs: { image: { kind: 'constant', value: 1 } } }],
    }
    const d = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode') } }) })
    const failed = planReplacement(d, 'g0', 'old', constantRule, resolve)
    expect(failed.plan).toBeUndefined()
    expect(failed.diagnostics.some((x) => x.code === 'replace.target.notWidget')).toBe(true)

    const copyRule: ReplacementRule = {
      from: 'OldNode',
      cases: [{ to: 'NoWidgetTarget', inputs: { image: { kind: 'copy', input: 'in_image' } } }],
    }
    const d2 = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { in_image: 'stored' }) } }) })
    const out = planReplacement(d2, 'g0', 'old', copyRule, resolve)
    expect(out.plan).toBeDefined()
    expect(out.plan!.values.image).toBe('stored')
    expect(out.diagnostics).toEqual([])

    const generic = { ...schemaOf('GenericPreview', [input('image', {
      type: { kind: 'variable', templateId: 'T' },
    })]), isOutputNode: true }
    const resolver = (type: string) => type === generic.type ? generic :
      type === 'OldNode' ? schemaOf('OldNode', [input('in_image')]) : resolve(type)
    const genericRule: ReplacementRule = { ...copyRule, cases: [{ ...copyRule.cases[0]!, to: generic.type }] }
    const literals: readonly (readonly [Json, string])[] = [
      [[[[[0.25, 0.5, 0.75]]]], 'IMAGE'],
      [{ digest: `blake3:${'a'.repeat(64)}`, name: 'image.png', size: 100,
        mediaType: 'image/png', virtualPath: 'input/image.png' }, 'asset<IMAGE>'],
    ]
    for (const [literal, runtimeType] of literals) {
      const before = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode', { in_image: literal }) } }) })
      const planned = planReplacement(before, 'g0', 'old', genericRule, resolver)
      expect(planned.diagnostics).toEqual([])
      expect(planned.plan).toBeDefined()
      const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolver }))
      expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
      const result = compile({ document: JSON.parse(JSON.stringify(store.doc)), revision: 1, resolve: resolver,
        scope: { kind: 'full' }, connection: 'literal' as never, schemaHash: 'literal', graphFeatures: ['regions', 'typedLiteral'] })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (result.ok) expect(result.artifact.dinksterGraph?.nodes.old).toMatchObject({ inputs: { image: { $typed: { type: runtimeType, value: literal } } } })
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(before)
      const unsafe = planReplacement(before, 'g0', 'old', genericRule, (type) => type === generic.type ? generic : undefined)
      expect(unsafe.plan).toBeUndefined()
      expect(before.graphs.g0!.nodes.old!.type).toBe('OldNode')
      expect(before.graphs.g0!.nodes.old!.values.in_image).toEqual(literal)
    }
  })

  it('rejects unknown target inputs/outputs and dynamic member paths', () => {
    const d = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode') } }) })
    const badInput: ReplacementRule = { from: 'OldNode', cases: [{ to: 'NewNode', inputs: { nope: { kind: 'constant', value: 1 } } }] }
    expect(planReplacement(d, 'g0', 'old', badInput, resolve).diagnostics.some((x) => x.code === 'replace.target.inputMissing')).toBe(true)
    const badOutput: ReplacementRule = { from: 'OldNode', cases: [{ to: 'NewNode', outputs: { nope: 'out_image' } }] }
    expect(planReplacement(d, 'g0', 'old', badOutput, resolve).diagnostics.some((x) => x.code === 'replace.target.outputMissing')).toBe(true)
    const badPath: ReplacementRule = { from: 'OldNode', cases: [{ to: 'NewNode', inputs: { 'items.slot': { kind: 'constant', value: 1 } } }] }
    expect(planReplacement(d, 'g0', 'old', badPath, resolve).diagnostics.some((x) => x.code === 'replace.target.dynamicPath')).toBe(true)
  })

  it('rejects subgraph targets and unknown target types', () => {
    const d = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode') } }) })
    const sub: ReplacementRule = { from: 'OldNode', cases: [{ to: '#g1' }] }
    expect(planReplacement(d, 'g0', 'old', sub, resolve).diagnostics[0]!.code).toBe('replace.target.subgraph')
    const unknown: ReplacementRule = { from: 'OldNode', cases: [{ to: 'Nonexistent' }] }
    expect(planReplacement(d, 'g0', 'old', unknown, resolve).diagnostics[0]!.code).toBe('replace.target.unknown')
  })
})

// ---------------------------------------------------------------------------
// Graph rewires
// ---------------------------------------------------------------------------

describe('planReplacement rewires', () => {
  const tapRule = (to: string): ReplacementRule => ({ from: 'TapOld', cases: [{ to }] })
  const tapDoc = (): WorkflowDocument => doc({
    g0: graph({
      id: 'g0',
      nodes: {
        old: node('old', 'TapOld', { amount: 0.25 }),
        dst: node('dst', 'Consumer'),
      },
      links: {
        tapLink: link('tapLink', { node: asNodeId('old'), tap: asPortId('amount') }, port('dst', 'in')),
      },
    }),
  })

  it('preserves a compatible static widget tap through one-step undo and redo', () => {
    const before = tapDoc()
    const planned = planReplacement(before, 'g0', 'old', tapRule('TapSame'), resolve)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan!.tapGuards).toEqual([{ link: 'tapLink', tap: 'amount' }])
    expect(planned.plan!.dropLinks).toEqual([])

    const store = new DocumentStore(before, coreCommandRegistry())
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Record<string, Json> }).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old!.type).toBe('TapSame')
    expect(store.doc.graphs.g0!.links.tapLink).toEqual(before.graphs.g0!.links.tapLink)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.g0!.links.tapLink).toEqual(before.graphs.g0!.links.tapLink)
  })

  it("keeps a wire from the output of a field under the chosen option", () => {
    const before = doc({ g0: graph({
      id: 'g0',
      nodes: {
        old: node('old', 'TapChoiceOld', { 'mode.amount': 0.25 }, { dynamic: { mode: { selected: 'a' } } }),
        dst: node('dst', 'Consumer'),
      },
      links: { tapLink: link('tapLink', { node: asNodeId('old'), tap: asPortId('mode.amount') }, port('dst', 'in')) },
    }) })
    const planned = planReplacement(before, 'g0', 'old', { from: 'TapChoiceOld', cases: [{ to: 'TapChoiceNew', slotVariants: { mode: 'a' }, inputs: { 'mode.amount': { kind: 'copy', input: 'mode.amount' } } }] }, resolve)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan!.dropLinks).toEqual([])
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Record<string, Json> }).ok).toBe(true)
    expect(store.doc.graphs.g0!.links.tapLink).toEqual(before.graphs.g0!.links.tapLink)
  })

  it.each([
    ['missing', 'NewNode'],
    ['incompatible type', 'TapWrongType'],
    ['forced socket', 'TapForced'],
    ['dynamic declaration', 'TapDynamic'],
  ])('routes an unsupported %s tap through dropped-link review', (_reason, to) => {
    const planned = planReplacement(tapDoc(), 'g0', 'old', tapRule(to), resolve)
    expect(planned.plan!.dropLinks).toEqual(['tapLink'])
    expect(planned.plan!.tapGuards).toEqual([{ link: 'tapLink', tap: 'amount' }])
    expect(planned.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'warning',
      code: 'replace.output.dropped',
    }))
  })

  it('two mappings consuming one source connection is fatal, including a shared boundary input', () => {
    const rule: ReplacementRule = {
      from: 'OldNode',
      cases: [
        {
          to: 'NewNode',
          inputs: { image: { kind: 'link', input: 'in_image' }, strength: { kind: 'link', input: 'in_image' } },
        },
      ],
    }
    const out = planReplacement(wiredDoc(), 'g0', 'old', rule, resolve)
    expect(out.plan).toBeUndefined()
    expect(out.diagnostics.some((d) => d.code === 'replace.link.doubleConsume')).toBe(true)
    const boundaryDoc = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode') },
      boundary: boundaryOf([{ id: 'image', binds: { kind: 'port', ...port('old', 'in_image') } }], []),
    }) })
    const helpers: ReplacementRule = { from: 'OldNode', cases: [{ to: 'ListPrimary',
      nodes: { first: { type: 'ListJoin' }, second: { type: 'ListJoin' } },
      inputs: { 'first:a': { kind: 'copy', input: 'in_image' }, 'second:a': { kind: 'copy', input: 'in_image' } },
    }] }
    const ambiguous = planReplacement(boundaryDoc, 'g0', 'old', helpers, resolve)
    expect(ambiguous.plan).toBeUndefined()
    expect(ambiguous.diagnostics.some((entry) => entry.code === 'replace.link.doubleConsume')).toBe(true)
  })

  it('unmapped connections drop explicitly with warnings (review-required)', () => {
    const rule: ReplacementRule = { from: 'OldNode', cases: [{ to: 'NewNode', discardInputs: ['in_image'] }] }
    expect(isReplacementRule(rule)).toBe(true)
    const out = planReplacement(wiredDoc(), 'g0', 'old', rule, resolve)
    const plan = out.plan!
    expect([...plan.dropLinks].sort()).toEqual(['l1', 'l2', 'l3'])
    expect(out.diagnostics.some((d) => d.code === 'replace.link.dropped')).toBe(true)
    expect(out.diagnostics.some((d) => d.code === 'replace.output.dropped')).toBe(true)
    expect(out.diagnostics.every((d) => d.severity === 'warning')).toBe(true)
  })

  it('keeps unrelated discarded-wire notices and suppresses only explicitly covered inputs', () => {
    for (const warningInputs of [undefined, [], ['in_image']]) {
      const covered = warningInputs?.includes('in_image') ?? false
      const warning = covered ? 'The unused image wire is not kept.' : 'The transparency mask was not kept.'
      const rule: ReplacementRule = { from: 'OldNode', cases: [{
        to: 'NewNode', discardInputs: ['in_image', 'other'], warning,
        ...(warningInputs === undefined ? {} : { warningInputs }),
      }] }
      const original = wiredDoc()
      const g = original.graphs.g0!
      const before = doc({ g0: graph({ ...g,
        links: { ...g.links, l4: link('l4', port('src', 'out'), port('old', 'other')) },
        nets: { incoming: net('incoming', port('src', 'out'), [
          port('old', 'in_image'), port('old', 'other'), port('dst', 'in'),
        ]) },
      }) })
      expect(isReplacementRule(rule)).toBe(true)
      const out = planReplacement(before, 'g0', 'old', rule, resolve)
      const lostInputs = covered ? ['other'] : ['in_image', 'other']
      expect(out.diagnostics.filter((d) => d.code === 'replace.link.dropped').map((d) => d.message))
        .toEqual(lostInputs.map((id) => `replace: connection into '${id}' has no mapping and will be removed`))
      expect(out.diagnostics.filter((d) => d.code === 'replace.net.sinkDropped').map((d) => d.message))
        .toEqual(lostInputs.map((id) => `replace: net sink on '${id}' has no mapping and will be removed`))
      expect(out.diagnostics.filter((d) => d.code === 'replace.case.warning').map((d) => d.message)).toEqual([warning])
      expect(out.diagnostics.some((d) => d.code === 'replace.output.dropped')).toBe(true)
      const store = new DocumentStore(before, coreCommandRegistry())
      expect(store.dispatch({ command: 'node.replace', params: { plan: out.plan! } as unknown as Json }).ok).toBe(true)
      expect(store.doc.graphs.g0!.links).toEqual({})
      expect(store.doc.graphs.g0!.nets.incoming!.sinks).toEqual([port('dst', 'in')])
      const after = store.doc
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(before)
      expect(store.redo()).toBe(true)
      expect(store.doc).toEqual(after)
    }
  })

  it('reroute/selector/value-source feeds rewire by endpoint, untouched upstream', () => {
    // A link whose `from` is not a port endpoint (reroute ref) still rewires
    // its `to` side - the plan addresses link endpoints, not producers.
    const d = doc({
      g0: graph({
        id: 'g0',
        nodes: { src: node('src', 'P'), old: node('old', 'OldNode') },
        reroutes: { r1: { id: 'r1' } as GraphDef['reroutes'][string] },
        links: {
          feed: link('feed', port('src', 'out'), { reroute: 'r1' }),
          l1: link('l1', { reroute: 'r1' }, port('old', 'in_image')),
        },
      }),
    })
    const out = planReplacement(d, 'g0', 'old', basicRule, resolve)
    expect(out.plan!.inputRewires).toEqual([{ link: 'l1', port: 'image' }])
    expect(out.plan!.dropLinks).toEqual([])
  })

  it.each(['unmapped', 'construct', 'widgetTap'] as const)('rejects a boundary %s binding instead of silently changing its interface', (kind) => {
    // Whole constructs and widget taps cannot follow an ordinary port mapping.
    const binding = kind === 'unmapped' ? { kind: 'port' as const, ...port('old', 'in_mask') }
      : kind === 'construct' ? { kind: 'construct' as const, ...port('old', 'in_image') }
        : { kind: 'widgetTap' as const, node: asNodeId('old'), tap: asPortId('amount') }
    const d = doc(
      {
        g0: graph({
          id: 'g0',
          nodes: { inst: node('inst', '#g1') },
        }),
        g1: graph({
          id: 'g1',
          nodes: { old: node('old', 'OldNode') },
          boundary: boundaryOf([{ id: 'bi', binds: binding }], []),
        }),
      },
      'g0',
    )
    const out = planReplacement(d, 'g1', 'old', basicRule, resolve)
    expect(out.plan).toBeUndefined()
    expect(out.diagnostics.some((x) => x.code === (kind === 'unmapped' ? 'replace.boundary.unmapped' : 'replace.boundary.dynamic'))).toBe(true)
  })

})

// ---------------------------------------------------------------------------
// Dynamic input-family mappings
// ---------------------------------------------------------------------------

describe('input family replacement', () => {
  const controlledValue = (id: string): InputSpec => widgetInput(id, 0, {
    widget: { widgetType: 'number', options: {}, default: 0, controller: 'after_generate' },
  })
  const familyInput = (id: string, names: readonly string[]): GroupSpec => ({
    kind: 'group',
    id,
    value: controlledValue('value'),
    keys: { kind: 'named', names },
    grows: 'link',
    minMembers: 1,
  })
  const familySchemas: Record<string, NodeSchema> = {
    FamilyOld: schemaOf('FamilyOld', [familyInput('operands', ['a', 'b'])]),
    FamilyNew: schemaOf('FamilyNew', [familyInput('values', ['a', 'b'])]),
    HelperFamily: schemaOf('HelperFamily', [familyInput('values', ['a', 'b'])]),
    PlainNew: schemaOf('PlainNew', []),
    ResizeTarget: schemaOf('ResizeTarget', [input('megapixels')]),
    PixelExpression: schemaOf('PixelExpression', [
      familyInput('values', ['a', 'b']),
      output('float'),
    ]),
    IntegerValue: schemaOf('IntegerValue', [widgetInput('value', 0), output('value')]),
    StaticOld: schemaOf('StaticOld', [widgetInput('a', false), widgetInput('b', false)]),
    PixelOld: schemaOf('PixelOld', [widgetInput('width', 512), widgetInput('height', 512)]),
    LogicNew: schemaOf('LogicNew', [
      widgetInput('operation', undefined, {
        type: { kind: 'concrete', name: 'STRING' },
        widget: { widgetType: 'STRING', options: {}, default: 'or' },
      }),
      {
        kind: 'group',
        id: 'values',
        value: widgetInput('value', false),
        keys: { kind: 'numbered', prefix: 'value', start: 1, pad: 0 },
        grows: 'link',
        minMembers: 1,
        maxMembers: 8,
      },
    ]),
  }
  const familyResolve = (type: string): NodeSchema | undefined => familySchemas[type]

  it('rewires only declared outputs of explicitly created records', () => {
    const target = schemaOf('Mixed', [{
      kind: 'group', id: 'branches', grows: 'button', minMembers: 1,
      keys: { kind: 'numbered', prefix: '', start: 1, pad: 0 },
      member: [input('value'), output('result')],
    }])
    const source = schemaOf('Legacy', [input('a'), output('out')])
    const resolver = (type: string) => type === target.type ? target : source
    const original = doc({ g0: graph({ id: 'g0', nodes: {
      src: node('src', 'Legacy'), old: node('old', 'Legacy'), sink: node('sink', 'Legacy'),
    }, links: {
      incoming: link('incoming', port('src', 'out'), port('old', 'a')),
      outgoing: link('outgoing', port('old', 'out'), port('sink', 'a')),
    } }) })
    const plan = (path: string, explicit = true, internal = false) => planReplacement(original, 'g0', 'old', {
      from: source.type, cases: [{ ...(internal ? {
        to: 'Sink', nodes: { helper: { type: target.type } },
        links: [{ from: `helper:${path}`, to: 'value' }], outputs: { result: 'out' },
      } : { to: target.type, outputs: { [path]: 'out' } }),
        inputFamilies: explicit ? { [internal ? 'helper:branches' : 'branches']: { kind: 'members', members: [
          { suffix: '7', inputs: { value: { kind: 'copy', input: 'a' } } },
        ] } } : {},
      }],
    }, type => type === 'Sink' ? schemaOf('Sink', [input('value'), output('result')]) : resolver(type))
    const planned = plan('branches.7.result')
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan?.inputRewires).toEqual([{ link: 'incoming', port: 'branches.7.value' }])
    expect(planned.plan?.outputRewires).toEqual([{ link: 'outgoing', port: 'branches.7.result', fromPort: 'out' }])
    const linked = plan('branches.7.result', true, true)
    expect(linked.diagnostics).toEqual([])
    expect(linked.plan?.links).toEqual([
      { from: port('old:helper', 'branches.7.result'), to: port('old', 'value') },
    ])
    for (const internal of [false, true]) {
      for (const invalid of [plan('branches.7.value', true, internal), plan('branches.7.missing', true, internal),
        plan('branches.1.result', true, internal), plan('branches.1.result', false, internal)]) {
        expect(invalid.plan).toBeUndefined()
        expect(invalid.diagnostics.some(d => d.code === 'replace.target.dynamicPath')).toBe(true)
      }
    }
  })

  it('keeps an internally wired family member without a source mapping', () => {
    const target = schemaOf('InternalFamily', [{
      ...familyInput('values', ['a']), value: input('value'),
    }])
    const resolver = (type: string) => type === target.type ? target : familyResolve(type)
    const original = doc({ g0: graph({ id: 'g0', nodes: {
      old: node('old', 'StaticOld', { a: 29 }),
    } }) })
    const rule: ReplacementRule = { from: 'StaticOld', cases: [{
      to: target.type,
      nodes: { number: { type: 'IntegerValue' } },
      inputs: { 'number:value': { kind: 'copy', input: 'a' } },
      inputFamilies: { values: { kind: 'members', members: [{ suffix: 'a', inputs: {} }] } },
      links: [{ from: 'number:value', to: 'values.a' }],
    }] }
    expect(isReplacementRule(rule)).toBe(true)
    const planned = planReplacement(original, 'g0', 'old', rule, resolver)
    expect(planned.diagnostics).toEqual([])
    const store = new DocumentStore(original, coreCommandRegistry())
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
    const changed = store.doc.graphs.g0!
    expect(changed.nodes['old:number']!.values.value).toBe(29)
    expect(Object.values(changed.links).map(({ from, to }) => ({ from, to }))).toEqual([
      { from: port('old:number', 'value'), to: port('old', 'values.a') },
    ])
    const invalid = structuredClone(rule)
    ;(invalid.cases[0]!.links![0] as { to: string }).to = 'values.missing'
    expect(planReplacement(original, 'g0', 'old', invalid, resolver).plan).toBeUndefined()
    expect(isReplacementRule({ ...rule, cases: [{ ...rule.cases[0], inputFamilies: {
      values: { kind: 'members', members: [{ suffix: 'not.a.member', inputs: {} }] },
    } }] })).toBe(false)
  })

  it.each([false, true].flatMap((named) =>
    [false, true].map((sameType) => ({ named, sameType })),
  ))('maps authored family order to canonical target positions (named=$named, sameType=$sameType)', ({ named, sameType }) => {
    const oldMembers = ['oldB', 'oldA', 'oldC']
    const newMembers = named ? ['head', 'middle', 'tail'] : ['item0', 'item1', 'item2']
    const source = schemaOf('OrderedOld', [{ ...familyInput('source', oldMembers), minMembers: 0 }])
    const targetType = sameType ? 'OrderedOld' : 'OrderedNew'
    const target = schemaOf(targetType, [{
      ...familyInput('target', newMembers),
      ...(named ? {} : { keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, maxMembers: 3 }),
      optionalAfterMinimum: true,
    }])
    const resolver = (type: string) => type === targetType ? target : type === 'OrderedOld' ? source : resolve(type)
    const oldEndpoint = (member: string) => port('old', `source.${member}`)
    const newEndpoint = (member: string) => port('old', `target.${member}`)
    const original = doc({ g0: graph({ id: 'g0', nodes: {
      src: node('src', 'Producer'), dst: node('dst', 'Consumer'),
      old: node('old', 'OrderedOld', { 'source.oldB': 11, 'source.oldA': 29, 'source.oldC': 47 }, {
        controllers: { 'source.oldC': 'decrement' },
        dynamic: { source: { members: oldMembers, memberLabels: { oldB: 'First', oldC: 'Unconnected' } } },
      }),
    }, links: { linked: link('linked', port('src', 'out'), oldEndpoint('oldB')) },
    nets: { routed: net('routed', port('src', 'out'), [oldEndpoint('oldA'), port('dst', 'other')]) } }) })
    const rule = { from: 'OrderedOld',
      ...(sameType ? { migration: { historicalInputs: ['source.oldB', 'source.oldA', 'source.oldC'] } } : {}),
      cases: [{ to: targetType, inputFamilies: {
      target: { kind: 'copy', sourceFamily: 'source', memberIds: 'targetPositions',
        ...(sameType ? { sourceTemplate: { inputs: ['value'] } } : {}),
        inputs: { value: { kind: 'copy', input: 'value' } } },
    } }] } satisfies ReplacementRule
    expect(isReplacementRule(rule)).toBe(true)
    const planned = planReplacement(original, 'g0', 'old', rule, resolver)
    expect(planned.diagnostics).toEqual(sameType
      ? [expect.objectContaining({ severity: 'info', code: 'replace.migration.archived' })]
      : [])
    expect(planned.plan).toBeDefined()
    if (!planned.plan) return
    const store = new DocumentStore(original, coreCommandRegistry())
    const invocation = { command: 'node.replace', params: { plan: planned.plan } as unknown as Json }
    expect(store.dispatch(invocation).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old).toMatchObject({
      dynamic: { target: { members: newMembers, memberLabels: { [newMembers[0]!]: 'First', [newMembers[2]!]: 'Unconnected' } } },
      values: { [`target.${newMembers[0]}`]: 11, [`target.${newMembers[1]}`]: 29, [`target.${newMembers[2]}`]: 47 },
      controllers: { [`target.${newMembers[2]}`]: 'decrement' },
    })
    expect(store.doc.graphs.g0!.links.linked!.to).toEqual(newEndpoint(newMembers[0]!))
    expect(store.doc.graphs.g0!.nets.routed!.sinks).toEqual([newEndpoint(newMembers[1]!), port('dst', 'other')])
    if (sameType) expect(planReplacement(store.doc, 'g0', 'old', rule, resolver).plan).toBeUndefined()
    expect(store.undo()).toBe(true)
    // Undo keeps a numbered target group's counter, so a key it handed out is never handed out again.
    expect(store.doc).toEqual(named ? original : doc({ g0: graph({ ...original.graphs.g0!, nodes: {
      ...original.graphs.g0!.nodes,
      old: { ...original.graphs.g0!.nodes.old!, dynamic: { ...original.graphs.g0!.nodes.old!.dynamic, target: { seq: 3 } } },
    } }) }))
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.g0!.links.linked!.to).toEqual(newEndpoint(newMembers[0]!))
    const stale = structuredClone(original)
    ;(stale.graphs.g0!.links as Record<string, GraphDef['links'][string]>).linked = link('linked', port('src', 'out'), oldEndpoint('oldA'))
    const staleStore = new DocumentStore(stale, coreCommandRegistry())
    expect(staleStore.dispatch(invocation).ok).toBe(false)
    expect(staleStore.doc).toEqual(stale)
    const overflowTarget = schemaOf(targetType, [{
      kind: 'group', id: 'target', value: widgetInput('value', 0), grows: 'link', minMembers: 0,
      ...(named
        ? { keys: { kind: 'named', names: ['head', 'middle'] } }
        : { keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, maxMembers: 2 }),
    }])
    const overflow = planReplacement(original, 'g0', 'old', rule, (type) => type === targetType ? overflowTarget : resolver(type))
    expect(overflow.plan).toBeUndefined()
    expect(overflow.diagnostics.some((diagnostic) => diagnostic.code === 'replace.target.familyMembers')).toBe(true)
  })

  it('copies a differently named family with suffixes, order, values, controllers, links, field outputs, and net sinks', () => {
    const original = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          src: node('src', 'Producer'),
          old: node('old', 'FamilyOld', {
            'operands.b': 2,
            'operands.a': 1,
          }, {
            controllers: { 'operands.b': 'increment' },
            dynamic: { operands: { members: ['b', 'a'] } },
          }),
          dst: node('dst', 'Consumer'),
        },
        links: {
          linked: link('linked', port('src', 'out'), port('old', 'operands.b')),
          tapped: link('tapped', { node: asNodeId('old'), tap: asPortId('operands.a') }, port('dst', 'in')),
        },
        nets: {
          routed: net('routed', port('src', 'out'), [port('old', 'operands.a'), port('dst', 'other')]),
        },
      }),
    })
    const rule: ReplacementRule = {
      from: 'FamilyOld',
      cases: [{
        to: 'FamilyNew',
        inputFamilies: {
          values: {
            kind: 'copy',
            sourceFamily: 'operands',
            inputs: { value: { kind: 'copy', input: 'value' } },
          },
        },
      }],
    }
    expect(isReplacementRule(rule)).toBe(true)
    const planned = planReplacement(original, 'g0', 'old', rule, familyResolve)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan?.dynamic).toEqual({ values: { members: ['b', 'a'] } })
    expect(planned.plan?.values).toEqual({ 'values.b': 2, 'values.a': 1 })
    expect(planned.plan?.controllers).toEqual({ 'values.b': 'increment' })
    expect(planned.plan?.inputRewires).toEqual([{ link: 'linked', port: 'values.b' }])
    expect(planned.plan?.netSinks).toEqual([
      { net: 'routed', sinks: [port('old', 'values.a'), port('dst', 'other')] },
    ])

    const store = new DocumentStore(original, coreCommandRegistry())
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok)
      .toBe(true)
    expect(store.doc.graphs.g0!.nodes.old).toMatchObject({
      type: 'FamilyNew',
      dynamic: { values: { members: ['b', 'a'] } },
      values: { 'values.b': 2, 'values.a': 1 },
    })
    // A wire from a member field's output follows the member to its new address.
    expect(store.doc.graphs.g0!.links.tapped!.from).toEqual({ node: 'old', tap: 'values.a' })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(original)
  })

  it.each(['missing', 'available', 'same-type'] as const)(
    'copies partial grouped historical templates with predecessor %s', (predecessor) => {
      const sameType = predecessor === 'same-type'
      const sourceType = sameType ? 'FamilyNew' : 'HistoricalGroup'
      const original = doc({ g0: graph({
        id: 'g0',
        nodes: {
          src: node('src', 'Producer'),
          old: node('old', sourceType, { 'operands.b.right': 29, 'operands.a.right': 11 }, {
            dynamic: { operands: { members: ['b', 'a'], seq: 9 } },
            controllers: { 'operands.b.right': 'increment' },
          }),
        },
        links: { linked: link('linked', port('src', 'out'), port('old', 'operands.b.right')) },
        nets: { routed: net('routed', port('src', 'out'), [port('old', 'operands.a.right')]) },
      }) })
      const rule: ReplacementRule = {
        from: sourceType,
        ...(sameType ? { migration: { historicalInputs: ['operands.b.right', 'operands.a.right'] } } : {}),
        cases: [{ to: 'FamilyNew', inputFamilies: { values: {
          kind: 'copy', sourceFamily: 'operands',
          sourceTemplate: { inputs: ['left', 'right'] },
          inputs: { value: { kind: 'copy', input: 'right' } },
        } } }],
      }
      const oldSchema = schemaOf('HistoricalGroup', [{
        kind: 'group', id: 'operands', member: [widgetInput('left', 0), widgetInput('right', 0)],
        keys: { kind: 'named', names: ['a', 'b'] }, grows: 'link', minMembers: 1,
      }])
      const resolve = (type: string) => type === 'HistoricalGroup'
        ? predecessor === 'available' ? oldSchema : undefined
        : familyResolve(type)
      expect(isReplacementRule(rule)).toBe(true)
      const planned = planReplacement(original, 'g0', 'old', rule, resolve)
      expect(planned.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
      expect(planned.plan?.values).toEqual({ 'values.b': 29, 'values.a': 11 })
      expect(planned.plan?.controllers).toEqual({ 'values.b': 'increment' })
      expect(planned.plan?.dynamic).toEqual({ values: { members: ['b', 'a'], seq: 9 } })
      const store = new DocumentStore(original, coreCommandRegistry())
      expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
      expect(store.doc.graphs.g0!.links.linked!.to).toEqual(port('old', 'values.b'))
      expect(store.doc.graphs.g0!.nets.routed!.sinks).toEqual([port('old', 'values.a')])
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(doc({ g0: graph({ ...original.graphs.g0!, nodes: {
        ...original.graphs.g0!.nodes,
        old: { ...original.graphs.g0!.nodes.old!, dynamic: {
          operands: { members: ['b', 'a'], seq: 9 }, values: { seq: 9 },
        } },
      } }) }))
      expect(store.redo()).toBe(true)
      expect(store.doc.graphs.g0!.nodes.old!.values).toEqual({ 'values.b': 29, 'values.a': 11 })

      for (const changes of [
        { values: { 'operands.b.right': 31, 'operands.a.right': 11 } },
        { dynamic: { operands: { members: ['a', 'b'], seq: 9 } } },
        { controllers: { 'operands.b.right': 'randomize' as const } },
      ]) {
        const changed = doc({ g0: graph({ ...original.graphs.g0!, nodes: {
          ...original.graphs.g0!.nodes,
          old: { ...original.graphs.g0!.nodes.old!, ...changes },
        } }) })
        const stale = new DocumentStore(changed, coreCommandRegistry())
        const result = stale.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json })
        expect(result.ok).toBe(false)
        expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'replace.stale' }))
        expect(stale.doc).toEqual(changed)
      }
      for (const graphChanges of [
        { links: { ...original.graphs.g0!.links, added: link('added', port('src', 'other'), port('old', 'operands.a.right')) } },
        { nets: { routed: net('routed', port('src', 'other'), [port('old', 'operands.a.right')]) } },
      ]) {
        const changed = doc({ g0: graph({ ...original.graphs.g0!, ...graphChanges }) })
        const stale = new DocumentStore(changed, coreCommandRegistry())
        const result = stale.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json })
        expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'replace.stale' }))
        expect(stale.doc).toEqual(changed)
      }
      if (predecessor === 'available') {
        for (const inputs of [['right'], ['right', 'left']]) {
          const mismatched: ReplacementRule = { ...rule, cases: [{
            to: 'FamilyNew', inputFamilies: { values: {
              kind: 'copy', sourceFamily: 'operands', sourceTemplate: { inputs },
              inputs: { value: { kind: 'copy', input: 'right' } },
            } },
          }] }
          const refused = planReplacement(original, 'g0', 'old', mismatched, resolve)
          expect(refused.plan).toBeUndefined()
          expect(refused.diagnostics)
            .toContainEqual(expect.objectContaining({ code: 'replace.source.familyTemplate' }))
        }
      }
    },
  )

  it('maps fixed source inputs to explicit ordered target members', () => {
    const original = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          src: node('src', 'Producer'),
          old: node('old', 'StaticOld', { a: true, b: false }),
        },
        links: { linked: link('linked', port('src', 'out'), port('old', 'b')) },
      }),
    })
    const rule: ReplacementRule = {
      from: 'StaticOld',
      cases: [{
        to: 'LogicNew',
        inputs: { operation: { kind: 'constant', value: 'and' } },
        inputFamilies: {
          values: {
            kind: 'members',
            members: [
              { suffix: 'value1', inputs: { value: { kind: 'copy', input: 'a' } } },
              { suffix: 'value2', inputs: { value: { kind: 'copy', input: 'b' } } },
            ],
          },
        },
      }],
    }
    expect(isReplacementRule(rule)).toBe(true)
    const planned = planReplacement(original, 'g0', 'old', rule, familyResolve)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan?.dynamic).toEqual({ values: { members: ['value1', 'value2'], seq: 2 } })
    expect(planned.plan?.values).toEqual({
      operation: 'and',
      'values.value1': true,
      'values.value2': false,
    })
    expect(planned.plan?.inputRewires).toEqual([{ link: 'linked', port: 'values.value2' }])
  })

  it('combines linked and literal dimensions through a helper input family', () => {
    const original = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          src: node('src', 'Producer'),
          old: node('old', 'PixelOld', { width: 640, height: 768 }),
        },
        links: { linked: link('linked', port('src', 'out'), port('old', 'width')) },
      }),
    })
    const rule: ReplacementRule = {
      from: 'PixelOld',
      cases: [{
        to: 'ResizeTarget',
        nodes: {
          pixels: { type: 'PixelExpression' },
          height: { type: 'IntegerValue' },
        },
        inputs: {
          'height:value': { kind: 'value', input: 'height' },
        },
        inputFamilies: {
          'pixels:values': {
            kind: 'members',
            members: [
              { suffix: 'a', inputs: { value: { kind: 'link', input: 'width' } } },
              { suffix: 'b', inputs: { value: { kind: 'link', input: 'height' } } },
            ],
          },
        },
        links: [
          { from: 'height:value', to: 'pixels:values.b' },
          { from: 'pixels:float', to: 'megapixels' },
        ],
      }],
    }

    expect(isReplacementRule(rule)).toBe(true)
    const planned = planReplacement(original, 'g0', 'old', rule, familyResolve)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan?.createdNodes).toEqual([
      expect.objectContaining({
        localId: 'pixels',
        dynamic: { values: { members: ['a', 'b'] } },
      }),
      expect.objectContaining({ localId: 'height', values: { value: 768 } }),
    ])
    expect(planned.plan?.inputRewires).toEqual([{
      link: 'linked',
      node: 'old:pixels',
      port: 'values.a',
    }])
    expect(planned.plan?.links).toEqual([
      { from: port('old:height', 'value'), to: port('old:pixels', 'values.b') },
      { from: port('old:pixels', 'float'), to: port('old', 'megapixels') },
    ])
  })

  it('refuses copied members outside the target vocabulary', () => {
    const original = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          old: node('old', 'FamilyOld', {}, { dynamic: { operands: { members: ['b', 'a'] } } }),
        },
      }),
    })
    const restricted = schemaOf('Restricted', [familyInput('values', ['a'])])
    const rule: ReplacementRule = {
      from: 'FamilyOld',
      cases: [{
        to: 'Restricted',
        inputFamilies: {
          values: {
            kind: 'copy',
            sourceFamily: 'operands',
            inputs: { value: { kind: 'copy', input: 'value' } },
          },
        },
      }],
    }
    const planned = planReplacement(
      original,
      'g0',
      'old',
      rule,
      (type) => type === restricted.type ? restricted : familyResolve(type),
    )
    expect(planned.plan).toBeUndefined()
    expect(planned.diagnostics.some((diagnostic) => diagnostic.code === 'replace.target.familyMembers'))
      .toBe(true)
  })

})

describe('output family replacement', () => {
  const countInput = (id: string): InputSpec => input(id, {
    type: { kind: 'concrete', name: 'INT' },
    widget: { widgetType: 'INT', options: {}, default: 0 },
  })
  const outputFamily = (id: string, count: string, max = 512): GroupSpec => ({
    kind: 'group',
    id,
    value: output('value'),
    keys: { kind: 'numbered', prefix: '', start: 0, pad: 0 },
    grows: { count },
    minMembers: 0,
    maxMembers: max,
  })
  const outputSchemas: Record<string, NodeSchema> = {
    FamilyOutputOld: schemaOf('FamilyOutputOld', [countInput('count'), outputFamily('results', 'count')]),
    FamilyOutputNew: schemaOf('FamilyOutputNew', [countInput('quantity'), outputFamily('items', 'quantity')]),
    CountSource: schemaOf('CountSource', [countInput('count')]),
    StaticOutputOld: schemaOf('StaticOutputOld', [output('left'), output('right')]),
    LargeSharedOutputNew: schemaOf('LargeSharedOutputNew', [
      countInput('count'),
      outputFamily('images', 'count'),
      outputFamily('masks', 'count'),
    ]),
  }
  const outputResolve = (type: string): NodeSchema | undefined => outputSchemas[type]

  const copyRule: ReplacementRule = {
    from: 'FamilyOutputOld',
    cases: [{
      to: 'FamilyOutputNew',
      inputs: { quantity: { kind: 'copy', input: 'count' } },
      outputFamilies: { items: { kind: 'copy', sourceFamily: 'results' } },
    }],
  }

  it.each([false, true])('copies output members with predecessor schema available=%s and preserves links and nets', (available) => {
    const original = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          old: node('old', 'FamilyOutputOld', { count: 2 }),
          dst: node('dst', 'Consumer'),
        },
        links: {
          linked: link('linked', port('old', 'results.0'), port('dst', 'image')),
        },
        nets: {
          routed: net('routed', port('old', 'results.1'), [port('dst', 'mask')]),
        },
      }),
    })
    const resolve = (type: string) => type === 'FamilyOutputOld' && !available ? undefined : outputResolve(type)
    const multiRule: ReplacementRule = { ...copyRule, cases: [{
      to: 'FamilyOutputNew',
      when: { kind: 'valueEquals', input: 'count', value: 999 },
      outputs: { 'items.0': 'results.0' },
    }, ...copyRule.cases] }
    const planned = planReplacement(original, 'g0', 'old', multiRule, resolve)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan?.values).toEqual({ quantity: 2 })
    expect(planned.plan?.outputRewires).toEqual([{ link: 'linked', port: 'items.0', fromPort: 'results.0' }])
    expect(planned.plan?.netSourceRewires).toEqual([{ net: 'routed', port: 'items.1', fromPort: 'results.1' }])

    const store = new DocumentStore(original, coreCommandRegistry())
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok)
      .toBe(true)
    expect(store.doc.graphs.g0!.links.linked!.from).toEqual(port('old', 'items.0'))
    expect(store.doc.graphs.g0!.nets.routed!.source).toEqual(port('old', 'items.1'))
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(original)
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.g0!.links.linked!.from).toEqual(port('old', 'items.0'))
    if (available) {
      const staticFamilyRule: ReplacementRule = { ...copyRule, cases: [{
        to: 'FamilyOutputNew', outputs: { 'items.0': 'results.0' },
      }] }
      const refused = planReplacement(original, 'g0', 'old', staticFamilyRule, resolve)
      expect(refused.plan).toBeUndefined()
      expect(refused.diagnostics.some((diagnostic) => diagnostic.code === 'replace.source.dynamicPath')).toBe(true)
    }
    const family: Json = {
      kind: 'group', id: 'results', keys: { numbered: { prefix: '', start: 0 } },
      minMembers: 0, maxMembers: 8, grows: { count: 'count' },
      value: { kind: 'output', id: 'value', type: { kind: 'concrete', types: ['IMAGE'] } },
    }
    const count: Json = { kind: 'input', id: 'count', type: { kind: 'concrete', types: ['INT'] }, required: false, default: 2 }
    for (const conditional of [
      { kind: 'choice', id: 'mode', default: 'a', options: [{ key: 'a', rows: [count, family] }] },
      { kind: 'typeChoice', id: 'mode', required: true, default: 'a', variants: [{ key: 'a', type: { kind: 'concrete', types: ['IMAGE'] }, rows: [count, family] }] },
      { kind: 'choice', id: 'mode', default: 'a', shared: [family], options: [{ key: 'a', rows: [count, { kind: 'use', id: 'results' }] }] },
    ] as Json[]) {
      const sourceBody: Json[] = [conditional, { kind: 'output', id: 'left', type: { kind: 'concrete', types: ['IMAGE'] } }]
      const parsed = parseDinksterSchema('FamilyOutputOld', { body: sourceBody })
      const nestedSource = parsed.schema!
      expect(nestedSource, JSON.stringify(parsed.diagnostics)).toBeDefined()
      const nested = doc({ g0: graph({ id: 'g0', nodes: {
        old: { ...node('old', 'FamilyOutputOld', { 'mode.count': 2, legacy: 'old' }), dynamic: { mode: { selected: 'a' } } },
        dst: node('dst', 'Consumer'),
      }, links: { linked: link('linked', port('old', 'mode.results.0'), port('dst', 'image')) } }) })
      for (const migration of [false, true]) {
        const refused = planReplacement(nested, 'g0', 'old', {
          from: 'FamilyOutputOld',
          ...(migration ? { migration: { historicalInputs: ['legacy', 'mode'] } } : {}),
          ...(!available ? { sourceBody } : {}),
          cases: [{ to: migration ? 'FamilyOutputOld' : 'StaticOutputOld',
            ...(migration ? { slotVariants: { mode: 'a' } } : {}), outputs: { left: 'mode.results.0' } }],
        }, (type) => type === 'FamilyOutputOld' ? (available || migration ? nestedSource : undefined) : outputResolve(type))
        expect(refused.plan, JSON.stringify(refused.diagnostics)).toBeUndefined()
        expect(refused.diagnostics.some((diagnostic) => diagnostic.code === 'replace.source.dynamicPath'), JSON.stringify(refused.diagnostics)).toBe(true)
      }
    }
  })

  it('maps ordinary source outputs to explicit canonical target members', () => {
    const original = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          old: node('old', 'StaticOutputOld'),
          dst: node('dst', 'Consumer'),
        },
        links: {
          left: link('left', port('old', 'left'), port('dst', 'a')),
          right: link('right', port('old', 'right'), port('dst', 'b')),
        },
        nets: {
          routed: net('routed', port('old', 'right'), [port('dst', 'routed')]),
        },
      }),
    })
    const rule: ReplacementRule = {
      from: 'StaticOutputOld',
      cases: [{
        to: 'FamilyOutputNew',
        inputs: { quantity: { kind: 'constant', value: 2 } },
        outputFamilies: {
          items: {
            kind: 'members',
            members: [{ suffix: '0', output: 'left' }, { suffix: '1', output: 'right' }],
          },
        },
      }],
    }
    const planned = planReplacement(original, 'g0', 'old', rule, outputResolve)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan?.outputRewires).toEqual([
      { link: 'left', port: 'items.0', fromPort: 'left' },
      { link: 'right', port: 'items.1', fromPort: 'right' },
    ])
    expect(planned.plan?.netSourceRewires).toEqual([
      { net: 'routed', port: 'items.1', fromPort: 'right' },
    ])
    const store = new DocumentStore(original, coreCommandRegistry())
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok)
      .toBe(true)
    expect(store.doc.graphs.g0!.links.left!.from).toEqual(port('old', 'items.0'))
    expect(store.doc.graphs.g0!.links.right!.from).toEqual(port('old', 'items.1'))
    expect(store.doc.graphs.g0!.nets.routed!.source).toEqual(port('old', 'items.1'))
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(original)

    // An exposed output cannot become a dynamic member of the new interface.
    const exposed = { ...original, graphs: { ...original.graphs, g0: { ...original.graphs.g0!,
      boundary: boundaryOf([], [{ id: 'result', binds: { kind: 'port' as const, ...port('old', 'left') } }]),
    } } }
    const refused = planReplacement(exposed, 'g0', 'old', rule, outputResolve)
    expect(refused.plan).toBeUndefined()
    expect(refused.diagnostics.some((entry) => entry.code === 'replace.boundary.dynamicTarget')).toBe(true)

    const baseGraph = original.graphs.g0!
    const staleLink = {
      ...original,
      graphs: {
        ...original.graphs,
        g0: {
          ...baseGraph,
          links: {
            ...baseGraph.links,
            left: link('left', port('old', 'right'), port('dst', 'a')),
          },
        },
      },
    }
    const staleLinkStore = new DocumentStore(staleLink, coreCommandRegistry())
    expect(staleLinkStore.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok)
      .toBe(false)
    expect(staleLinkStore.doc).toEqual(staleLink)

    const staleNet = {
      ...original,
      graphs: {
        ...original.graphs,
        g0: {
          ...baseGraph,
          nets: {
            ...baseGraph.nets,
            routed: net('routed', port('old', 'left'), [port('dst', 'routed')]),
          },
        },
      },
    }
    const staleNetStore = new DocumentStore(staleNet, coreCommandRegistry())
    expect(staleNetStore.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok)
      .toBe(false)
    expect(staleNetStore.doc).toEqual(staleNet)
  })

  it.each([false, true])('rejects linked counts and stale endpoints with predecessor schema available=%s', (available) => {
    const resolve = (type: string) => type === 'FamilyOutputOld' && !available ? undefined : outputResolve(type)
    const linkedCount = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          src: node('src', 'Producer'),
          old: node('old', 'FamilyOutputOld', { count: 1 }),
          dst: node('dst', 'Consumer'),
        },
        links: {
          count: link('count', port('src', 'out'), port('old', 'count')),
          result: link('result', port('old', 'results.0'), port('dst', 'in')),
        },
      }),
    })
    const rejected = planReplacement(linkedCount, 'g0', 'old', copyRule, resolve)
    expect(rejected.plan).toBeUndefined()
    // With the source's schema its wired count makes no members; without it,
    // the target's count takes the same wire and cannot make the linked member.
    expect(rejected.diagnostics).toContainEqual(expect.objectContaining({
      code: available ? 'replace.source.outputFamilyInvalid' : 'replace.target.outputFamilyMembers',
    }))

    const original = doc({
      g0: graph({
        id: 'g0',
        nodes: { old: node('old', 'FamilyOutputOld', { count: 2 }), dst: node('dst', 'Consumer') },
        links: { result: link('result', port('old', 'results.0'), port('dst', 'in')) },
      }),
    })
    const plan = planReplacement(original, 'g0', 'old', copyRule, resolve).plan!
    const baseGraph = original.graphs.g0!
    const stale = {
      ...original,
      graphs: {
        ...original.graphs,
        g0: {
          ...baseGraph,
          links: { ...baseGraph.links, result: link('result', port('old', 'results.1'), port('dst', 'in')) },
        },
      },
    }
    const store = new DocumentStore(stale, coreCommandRegistry())
    const applied = store.dispatch({ command: 'node.replace', params: { plan } as unknown as Json })
    expect(applied.ok).toBe(false)
    expect(applied.diagnostics).toContainEqual(expect.objectContaining({ code: 'replace.stale' }))
    expect(store.doc).toEqual(stale)

    const changedCount = {
      ...original,
      graphs: {
        ...original.graphs,
        g0: {
          ...baseGraph,
          nodes: {
            ...baseGraph.nodes,
            old: { ...baseGraph.nodes.old!, values: { count: 1 } },
          },
        },
      },
    }
    const linkedAfterPlanning = {
      ...original,
      graphs: {
        ...original.graphs,
        g0: {
          ...baseGraph,
          nodes: { ...baseGraph.nodes, src: node('src', 'Producer') },
          links: {
            ...baseGraph.links,
            count: link('count', port('src', 'out'), port('old', 'count')),
          },
        },
      },
    }
    const netAfterPlanning = {
      ...original,
      graphs: {
        ...original.graphs,
        g0: {
          ...baseGraph,
          nodes: { ...baseGraph.nodes, src: node('src', 'Producer') },
          nets: {
            ...baseGraph.nets,
            count: net('count', port('src', 'out'), [port('old', 'count')]),
          },
        },
      },
    }
    for (const current of [changedCount, linkedAfterPlanning, netAfterPlanning]) {
      const currentStore = new DocumentStore(current, coreCommandRegistry())
      const result = currentStore.dispatch({ command: 'node.replace', params: { plan } as unknown as Json })
      expect(result.ok).toBe(false)
      expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'replace.stale' }))
      expect(currentStore.doc).toEqual(current)
    }
  })

})

// ---------------------------------------------------------------------------
// node.replace command
// ---------------------------------------------------------------------------

describe('1-to-N replacement planning and apply', () => {
  const oneToNRule: ReplacementRule = {
    from: 'OldNode',
    note: 'expand around a list-native primary',
    cases: [{
      to: 'ListPrimary',
      nodes: {
        join: { type: 'ListJoin', values: { count: 2 } },
        split: { type: 'ListSplit' },
      },
      inputs: {
        'join:a': { kind: 'copy', input: 'in_image' },
        'join:b': { kind: 'copy', input: 'in_mask' },
        'join:scale': { kind: 'value', input: 'amount' },
      },
      links: [
        { from: 'join:items', to: 'images' },
        { from: 'items', to: 'split:items' },
      ],
      outputs: { 'split:first': 'out_image' },
    }],
  }

  function oneToNDoc(): WorkflowDocument {
    const d = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          srcA: node('srcA', 'Producer'),
          srcB: node('srcB', 'Producer'),
          old: node('old', 'OldNode', { amount: 0.5 }, { controllers: { amount: 'increment' } }),
          dst: node('dst', 'Consumer'),
        },
        links: {
          l1: link('l1', port('srcA', 'out'), port('old', 'in_image')),
          l2: link('l2', port('srcB', 'out'), port('old', 'in_mask')),
          l3: link('l3', port('old', 'out_image'), port('dst', 'in')),
        },
      }),
    })
    return {
      ...d,
      view: { graphs: { g0: { nodes: { old: { position: { x: 40, y: 60 } } } } } },
    }
  }

  it('creates helpers, rewires helper addresses, records provenance, and places a deterministic view stack', () => {
    const before = oneToNDoc()
    const planned = planReplacement(before, 'g0', 'old', oneToNRule, resolve)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan!.createdNodes).toEqual([
      {
        nodeId: 'old:join',
        localId: 'join',
        type: 'ListJoin',
        values: { count: 2, scale: 0.5, untouched: 7 },
        controllers: { scale: 'increment' },
      },
      { nodeId: 'old:split', localId: 'split', type: 'ListSplit', values: {} },
    ])
    expect(planned.plan!.inputRewires).toEqual([
      { link: 'l1', node: 'old:join', port: 'a' },
      { link: 'l2', node: 'old:join', port: 'b' },
    ])
    expect(planned.plan!.outputRewires).toEqual([
      { link: 'l3', node: 'old:split', port: 'first' },
    ])
    expect(planned.plan!.links).toEqual([
      { from: port('old:join', 'items'), to: port('old', 'images') },
      { from: port('old', 'items'), to: port('old:split', 'items') },
    ])

    const store = new DocumentStore(before, coreCommandRegistry())
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Record<string, Json> }).ok).toBe(true)
    const g = store.doc.graphs.g0!
    expect(g.nodes.old!.type).toBe('ListPrimary')
    expect(g.nodes['old:join']).toMatchObject({ type: 'ListJoin', values: { count: 2, scale: 0.5, untouched: 7 } })
    expect(g.nodes['old:split']).toMatchObject({ type: 'ListSplit', values: {} })
    expect(g.links.l1!.to).toEqual(port('old:join', 'a'))
    expect(g.links.l2!.to).toEqual(port('old:join', 'b'))
    expect(g.links.l3!.from).toEqual(port('old:split', 'first'))
    expect(g.links.l100).toMatchObject({ from: port('old:join', 'items'), to: port('old', 'images') })
    expect(g.links.l101).toMatchObject({ from: port('old', 'items'), to: port('old:split', 'items') })
    expect(store.doc.view.graphs.g0!.nodes['old:join']!.position).toEqual({ x: 360, y: 60 })
    expect(store.doc.view.graphs.g0!.nodes['old:split']!.position).toEqual({ x: 360, y: 240 })
    expect(checkDocument(store.doc)).toEqual([])
    expect(store.undo()).toBe(true)
    // Allocation cursors are monotonic across undo; all semantic/view state restores.
    expect(store.doc.graphs.g0!.nextOrdinal).toBe(102)
    expect({
      ...store.doc,
      graphs: { ...store.doc.graphs, g0: { ...store.doc.graphs.g0!, nextOrdinal: 100 } },
    }).toEqual(before)
  })

  it('rejects a helper-id collision while planning', () => {
    const d = oneToNDoc()
    const g = d.graphs.g0!
    const collided = {
      ...d,
      graphs: { ...d.graphs, g0: { ...g, nodes: { ...g.nodes, 'old:join': node('old:join', 'Other') } } },
    }
    const out = planReplacement(collided, 'g0', 'old', oneToNRule, resolve)
    expect(out.plan).toBeUndefined()
    expect(out.diagnostics.some((d) => d.code === 'replace.helper.collision')).toBe(true)
  })

  it('rejects unknown helper ports', () => {
    const badPort: ReplacementRule = {
      from: 'OldNode',
      cases: [{
        to: 'ListPrimary',
        nodes: { join: { type: 'ListJoin' } },
        inputs: { 'join:nope': { kind: 'copy', input: 'in_image' } },
      }],
    }
    expect(
      planReplacement(oneToNDoc(), 'g0', 'old', badPort, resolve).diagnostics.some(
        (d) => d.code === 'replace.target.inputMissing',
      ),
    ).toBe(true)
  })

  it.each(['resize_type.match', 'image'])('moves shared input %s to a resize helper without changing its other consumers', (sourcePort) => {
    // Reduced from the MiniMax child containing ResizeImageMaskNode154.
    const source = schemaOf('ResizeImageMaskNode', [input('input'), sourcePort === 'image' ? input('image') : {
      kind: 'choice', id: 'resize_type', required: true, shared: [],
      options: [{ key: 'match size', rows: [input('match')] }],
    }, output('resized')])
    const resize = schemaOf('Resize', [input('input'), input('width'), input('height'), output('output')])
    const dimensions = schemaOf('Dimensions', [input('image'), output('width'), output('height')])
    const available = [source, resize, dimensions]
    const resolver = (type: string) => available.find((schema) => schema.type === type)
    const rule: ReplacementRule = { from: source.type, cases: [{ to: resize.type,
      nodes: { dimensions: { type: dimensions.type } },
      inputs: { input: { kind: 'copy', input: 'input' },
        'dimensions:image': { kind: 'copy', input: sourcePort } },
      links: [{ from: 'dimensions:width', to: 'width' }, { from: 'dimensions:height', to: 'height' }],
      outputs: { output: 'resized' },
    }] }
    const before = doc({ g0: graph({ id: 'g0', nextOrdinal: 400, nodes: {
      n147: node('n147', 'Other'), n150: node('n150', 'Other'), n153: node('n153', 'Other'),
      n154: node('n154', source.type, {}, sourcePort === 'image' ? {} : { dynamic: { resize_type: { selected: 'match size' } } }),
    }, links: {
      l305: link('l305', port('n153', 'IMAGE'), port('n154', 'input')),
      l307: link('l307', port('n154', 'resized'), port('n150', 'background')),
    }, boundary: boundaryOf([{ id: 'image', binds: { kind: 'port', ...port('n147', 'image') },
      alsoBinds: [{ kind: 'port', ...port('n150', 'foreground') },
        { kind: 'port', ...port('n154', sourcePort) }],
    }], [{ id: 'images', binds: { kind: 'port', ...port('n150', 'image') } }]) }) })
    const planned = planReplacement(before, 'g0', 'n154', rule, resolver, available)
    expect(planned.diagnostics).toEqual([])
    expect(planned.plan).toBeDefined()
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolver }))
    const invocation = { command: 'node.replace', params: { plan: planned.plan! } as unknown as Record<string, Json> }
    const applied = store.dispatch(invocation)
    expect(applied.ok, JSON.stringify(applied.diagnostics)).toBe(true)
    const after = store.doc.graphs.g0!
    expect(after.nodes.n154!.type).toBe('Resize')
    expect(after.nodes['n154:dimensions']!.type).toBe('Dimensions')
    expect(boundaryItems(after.boundary, 'inputs')).toEqual([{ ...boundaryItems(before.graphs.g0!.boundary, 'inputs')![0],
      alsoBinds: [{ kind: 'port', ...port('n150', 'foreground') },
        { kind: 'port', ...port('n154:dimensions', 'image') }],
    }])
    expect(boundaryItems(after.boundary, 'outputs')).toEqual(boundaryItems(before.graphs.g0!.boundary, 'outputs'))
    expect(after.links.l305).toEqual(before.graphs.g0!.links.l305)
    expect(after.links.l307).toEqual(link('l307', port('n154', 'output'), port('n150', 'background')))
    expect(Object.values(after.links).map(({ from, to }) => ({ from, to }))).toEqual(expect.arrayContaining([
      { from: port('n154:dimensions', 'width'), to: port('n154', 'width') },
      { from: port('n154:dimensions', 'height'), to: port('n154', 'height') },
    ]))
    expect(checkDocument(store.doc)).toEqual([])
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0!.boundary).toEqual(before.graphs.g0!.boundary)
    expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)
    expect(store.doc.graphs.g0!.nodes).toEqual(before.graphs.g0!.nodes)
    const changed = { ...before, graphs: { g0: { ...before.graphs.g0!, boundary: boundaryOf([
      { id: 'image', binds: { kind: 'port', ...port('n154', 'input') } },
    ], []) } } }
    const staleStore = new DocumentStore(changed, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolver }))
    const stale = staleStore.dispatch(invocation)
    expect(stale.ok).toBe(false)
    expect(stale.diagnostics.some((entry) => entry.code === 'replace.stale')).toBe(true)
    expect(staleStore.doc).toEqual(changed)

    // A boundary value cannot be promoted to a socket-only helper input.
    const promoted = { ...before, graphs: { g0: { ...before.graphs.g0!, boundary: boundaryOf([
      { id: 'image', promoted: true, binds: { kind: 'port', ...port('n154', sourcePort) } },
    ], []) } } }
    const refused = planReplacement(promoted, 'g0', 'n154', rule, resolver, available)
    expect(refused.plan).toBeUndefined()
    expect(refused.diagnostics.some((entry) => entry.code === 'replace.boundary.promoted')).toBe(true)
  })

  it('rewires helper net sinks and sources without reordering unaffected sinks', () => {
    const d = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          src: node('src', 'Producer'),
          old: node('old', 'OldNode'),
          dst: node('dst', 'Consumer'),
        },
        nets: {
          incoming: net('incoming', port('src', 'out'), [port('old', 'in_image'), port('dst', 'other')]),
          outgoing: net('outgoing', port('old', 'out_image'), [port('dst', 'in')]),
        },
      }),
    })
    const plan = planReplacement(d, 'g0', 'old', oneToNRule, resolve).plan!
    expect(plan.netSinks).toEqual([
      { net: 'incoming', sinks: [port('old:join', 'a'), port('dst', 'other')] },
    ])
    expect(plan.netSourceRewires).toEqual([
      { net: 'outgoing', node: 'old:split', port: 'first' },
    ])

    const store = new DocumentStore(d, coreCommandRegistry())
    expect(store.dispatch({ command: 'node.replace', params: { plan } as unknown as Record<string, Json> }).ok).toBe(true)
    expect(store.doc.graphs.g0!.nets.incoming!.sinks).toEqual([
      port('old:join', 'a'),
      port('dst', 'other'),
    ])
    expect(store.doc.graphs.g0!.nets.outgoing!.source).toEqual(port('old:split', 'first'))
  })

  it('preserves both helper sinks when batched replacements share one net', () => {
    const d = doc({
      g0: graph({
        id: 'g0',
        nodes: {
          src: node('src', 'Producer'),
          a: node('a', 'OldNode'),
          b: node('b', 'OldNode'),
        },
        nets: {
          shared: net('shared', port('src', 'out'), [port('a', 'in_image'), port('b', 'in_image')]),
        },
      }),
    })
    const registry = createReplacementRegistry()
    expect(registry.register('core', oneToNRule)).toEqual([])
    const items = scanReplacements(d, registry, resolve)
    const store = new DocumentStore(d, coreCommandRegistry())
    expect(store.dispatch(replacementInvocation(items, d, resolve)!).ok).toBe(true)
    expect(store.doc.graphs.g0!.nets.shared!.sinks).toEqual([
      port('a:join', 'a'),
      port('b:join', 'a'),
    ])
  })

})

describe('node.replace', () => {
  function storeWith(d: WorkflowDocument) {
    return new DocumentStore(d, coreCommandRegistry())
  }

  function planFor(store: DocumentStore, rule = basicRule): NodeReplacePlan {
    const out = planReplacement(store.doc, 'g0', 'old', rule, resolve)
    expect(out.plan).toBeDefined()
    return out.plan!
  }

  it('applies a plan atomically: node identity, values, links, one undo step', () => {
    const store = storeWith(
      doc({
        g0: graph({
          id: 'g0',
          nodes: {
            src: node('src', 'Producer'),
            old: node('old', 'OldNode', { amount: 0.5 }, { title: 'My Old', mode: 'muted', ext: { pack: { keep: true } }, dynamic: { items: { members: [] } } }),
            dst: node('dst', 'Consumer'),
          },
          links: {
            l1: link('l1', port('src', 'out'), port('old', 'in_image')),
            l2: link('l2', port('old', 'out_image'), port('dst', 'in')),
          },
        }),
      }),
    )
    const before = store.doc
    const plan = planFor(store)
    const out = store.dispatch({ command: 'node.replace', params: { plan } as unknown as Record<string, Json> })
    expect(out.ok).toBe(true)

    const g = store.doc.graphs.g0!
    const n = g.nodes.old!
    expect(n.type).toBe('NewNode')
    expect(n.values).toEqual({ strength: 0.5, mode: 'bilinear' })
    expect(n.title).toBe('My Old') // identity survives
    expect(n.mode).toBe('muted')
    expect(n.ext).toEqual({ pack: { keep: true } })
    expect(n.dynamic).toBeUndefined() // dynamic state dropped
    expect(g.links.l1!.to).toEqual(port('old', 'image'))
    expect(g.links.l2!.from).toEqual(port('old', 'image'))
    expect(checkDocument(store.doc)).toEqual([])

    // ONE undo restores the exact pre-replacement document.
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
  })

  it('applies net rewrites and drops, keeping invariants green', () => {
    const store = storeWith(
      {
        ...doc({
          g0: graph({
            id: 'g0',
            nodes: { src: node('src', 'P'), old: node('old', 'OldNode'), dst: node('dst', 'C') },
            nets: {
              netIn: net('netIn', port('src', 'out'), [port('old', 'in_image'), port('dst', 'other')]),
              netOut: net('netOut', port('old', 'out_image'), [port('dst', 'in')]),
            },
          }),
        }),
        ext: { 'dinkster.netViews': [
          { graphId: 'g0', netId: 'netIn', role: 'source', position: { x: 10, y: 20 } },
          { graphId: 'g0', netId: 'netIn', role: 'sink', to: { node: 'old', port: 'in_image' }, position: { x: 30, y: 40 } },
          { graphId: 'g0', netId: 'netIn', role: 'sink', to: { node: 'dst', port: 'other' }, position: { x: 50, y: 60 } },
          { graphId: 'g0', netId: 'netOut', role: 'source', position: { x: 70, y: 80 } },
        ] },
      },
    )
    const plan = planFor(store)
    expect(plan.netSinkEdits).toEqual([
      { net: 'netIn', from: port('old', 'in_image'), to: port('old', 'image') },
    ])
    expect(store.dispatch({ command: 'node.replace', params: { plan } as unknown as Record<string, Json> }).ok).toBe(true)
    const g = store.doc.graphs.g0!
    expect(g.nets.netIn!.sinks).toEqual([port('old', 'image'), port('dst', 'other')])
    expect(g.nets.netOut!.source).toEqual(port('old', 'image'))
    expect(netViewPositions(store.doc, 'g0')).toEqual([
      { graphId: 'g0', netId: 'netIn', role: 'source', geometry: { kind: 'absolute', x: 10, y: 20 } },
      { graphId: 'g0', netId: 'netIn', role: 'sink', to: port('dst', 'other'), geometry: { kind: 'absolute', x: 50, y: 60 } },
      { graphId: 'g0', netId: 'netOut', role: 'source', geometry: { kind: 'absolute', x: 70, y: 80 } },
    ])
    expect(checkDocument(store.doc)).toEqual([])
  })

  it('replaces controllers wholesale (stale source controllers never linger)', () => {
    const rule: ReplacementRule = {
      from: 'OldSeeded',
      cases: [{ to: 'SeededNode', inputs: { seed: { kind: 'value', input: 'noise_seed' } } }],
    }
    const store = storeWith(
      doc({
        g0: graph({
          id: 'g0',
          nodes: { old: node('old', 'OldSeeded', { noise_seed: 7 }, { controllers: { noise_seed: 'increment' } }) },
        }),
      }),
    )
    const out = planReplacement(store.doc, 'g0', 'old', rule, resolve)
    expect(store.dispatch({ command: 'node.replace', params: { plan: out.plan! } as unknown as Record<string, Json> }).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old!.controllers).toEqual({ seed: 'increment' })
  })

  it('rejects a stale plan (type changed) without mutating', () => {
    const store = storeWith(wiredDoc())
    const plan = planFor(store)
    const stale = { ...plan, from: 'SomethingElse' }
    const out = store.dispatch({ command: 'node.replace', params: { plan: stale } as unknown as Record<string, Json> })
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.diagnostics[0]!.code).toBe('replace.stale')
    expect(store.revision).toBe(0)
    expect(store.doc).toEqual(wiredDoc())
  })

  it('rejects a stale plan (referenced link gone) without mutating', () => {
    const store = storeWith(wiredDoc())
    const plan = planFor(store)
    expect(store.dispatch({ command: 'link.disconnect', params: { graphId: 'g0', linkId: 'l1' } }).ok).toBe(true)
    const before = store.doc
    const out = store.dispatch({ command: 'node.replace', params: { plan } as unknown as Record<string, Json> })
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.diagnostics[0]!.code).toBe('replace.stale')
    expect(store.doc).toBe(before)
  })

  /** Subgraph doc: root g0 holds an instance of g1; g1's boundary binds 'old'. */
  function boundDoc(): WorkflowDocument {
    return doc(
      {
        g0: graph({ id: 'g0', nodes: { inst: node('inst', '#g1') } }),
        g1: graph({
          id: 'g1',
          nodes: { keep: node('keep', 'Other'), old: node('old', 'OldNode', { amount: 0.5 }) },
          boundary: boundaryOf(
            [{
              id: 'bi',
              binds: { kind: 'port' as const, ...port('old', 'in_image') },
              promoted: false,
            }, {
              id: 'bi2',
              displayName: 'Fan out',
              binds: { kind: 'port' as const, ...port('keep', 'in_image') },
              alsoBinds: [{ kind: 'port' as const, ...port('old', 'in_image') }],
            }, {
              id: 'unused',
              binds: { kind: 'unbound', type: { kind: 'concrete', name: 'INT' } },
            }],
            [{ id: 'bo', binds: { kind: 'port' as const, ...port('old', 'out_image') } }],
          ),
        }),
      },
      'g0',
    )
  }

  it('migrates boundary bindings atomically and restores them on undo', () => {
    const store = storeWith(boundDoc())
    const before = store.doc
    const out = planReplacement(store.doc, 'g1', 'old', basicRule, resolve)
    expect(out.plan!.boundaryRewires).toEqual([
      { item: 'bi', side: 'input', fromPort: 'in_image', port: 'image' },
      { item: 'bi2', side: 'input', fromPort: 'in_image', port: 'image', alsoIndex: 0 },
      { item: 'bo', side: 'output', fromPort: 'out_image', port: 'image' },
    ])
    expect(store.dispatch({ command: 'node.replace', params: { plan: out.plan! } as unknown as Record<string, Json> }).ok).toBe(true)

    const b = store.doc.graphs.g1!.boundary!
    expect(boundaryItems(b, 'inputs')[0]).toEqual({ kind: 'input', id: 'bi', binds: { kind: 'port', ...port('old', 'image') }, promoted: false })
    expect(boundaryItems(b, 'inputs')[1]).toEqual({
      kind: 'input',
      id: 'bi2',
      displayName: 'Fan out',
      binds: { kind: 'port', ...port('keep', 'in_image') }, // untouched: other node
      alsoBinds: [{ kind: 'port', ...port('old', 'image') }],
    })
    expect(boundaryItems(b, 'inputs')[2]).toEqual(boundaryItems(before.graphs.g1!.boundary, 'inputs')[2])
    expect(boundaryItems(b, 'outputs')[0]).toEqual({ kind: 'output', id: 'bo', binds: { kind: 'port', ...port('old', 'image') } })
    expect(store.doc.graphs.g1!.nodes.old!.type).toBe('NewNode')
    expect(checkDocument(store.doc)).toEqual([])

    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
  })

  it('rejects a plan whose boundary binding was detached since planning', () => {
    const store = storeWith(boundDoc())
    const out = planReplacement(store.doc, 'g1', 'old', basicRule, resolve)
    // Simulate a concurrent boundary edit: 'bi' rebound to another node.
    const d = store.doc
    const g1 = d.graphs.g1!
    const mutated = {
      ...d,
      graphs: {
        ...d.graphs,
        g1: {
          ...g1,
          boundary: boundaryOf(
            [{ id: 'bi', binds: { kind: 'port' as const, ...port('keep', 'in_image') } }, boundaryItems(g1.boundary, 'inputs')[1]!],
            boundaryItems(g1.boundary, 'outputs'),
          ),
        },
      },
    }
    const store2 = storeWith(mutated)
    const res = store2.dispatch({ command: 'node.replace', params: { plan: out.plan! } as unknown as Record<string, Json> })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.diagnostics[0]!.code).toBe('replace.stale')
    expect(store2.doc).toEqual(mutated)
  })

})

// ---------------------------------------------------------------------------
// Scan + apply orchestration
// ---------------------------------------------------------------------------

describe('registerSchemaRules', () => {

  it('transfers a non-default editor choice without dropping the other case guards', () => {
    const source = schemas.TapChoiceOld!
    const target = schemaOf('New', [
      { kind: 'editor', id: 'panel', widget: { widgetType: 'panel', options: {
        replacementChoices: { TapChoiceOld: { fit: 'mode' } },
      } } },
      { kind: 'choice', id: 'fit', required: true, shared: [], options: [{ key: 'a', rows: [] }, { key: 'b', rows: [] }] },
    ])
    const registry = createReplacementRegistry()
    expect(registerSchemaRules(registry, [{ ...target, replacements: [{ from: source.type, cases: [{
      to: target.type, slotVariants: { fit: 'a' }, when: { kind: 'all', of: [
        { kind: 'valueEquals', input: 'mode', value: 'a' }, { kind: 'valuePresent', input: 'enabled' },
      ] },
    }] }] }])).toEqual([])
    const dynamic = { mode: { selected: 'b' } }
    const saved = doc({ g0: graph({ id: 'g0', nodes: {
      old: node('old', source.type, { enabled: true }, { dynamic }),
      skipped: node('skipped', source.type, {}, { dynamic }),
    } }) })
    const items = scanReplacements(saved, registry, type => type === source.type ? source : target)
    expect(items.map(item => [item.nodeId, item.plan?.dynamic])).toEqual([['old', { fit: { selected: 'b' } }]])
  })

  it('skips malformed shipped rules, naming the shipping schema', () => {
    const reg = createReplacementRegistry()
    const bad = { from: 'X', cases: [] } as unknown as ReplacementRule
    const successor: NodeSchema = { ...schemas.NewNode!, replacements: [bad, basicRule] }
    const diags = registerSchemaRules(reg, [successor])
    expect(diags).toHaveLength(1)
    expect(diags[0]!.message).toContain("schema 'NewNode'")
    expect(reg.rulesFor('OldNode')).toEqual([basicRule])
  })
})

describe('scanReplacements', () => {
  it('keeps a saved shared choice while its section is disabled, without inventing one', () => {
    const target = schemaOf('New', [{ kind: 'choice', id: 'section', required: true, default: 'on',
      shared: [{ kind: 'choice', id: 'fit', required: true, shared: [], options: [{ key: 'small', rows: [] }, { key: 'large', rows: [] }] }],
      options: [{ key: 'off', rows: [] }, { key: 'on', rows: [{ kind: 'use', id: 'fit' }] }],
    }])
    const dynamic = { section: { selected: 'off' }, 'section.fit': { selected: 'large' } }
    const saved = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'Old', {}, { dynamic }) } }) })
    const replace = (fit: string) => planReplacement(saved, 'g0', 'old', { from: 'Old', cases: [{
      to: 'New', slotVariants: { section: 'off', 'section.fit': fit },
    }] }, type => type === 'New' ? target : undefined)
    expect(replace('large').plan?.dynamic).toEqual(dynamic)
    expect(replace('small').plan).toBeUndefined()
  })

  it('distinguishes omitted automatic dimensions from an explicit zero on replacement', () => {
    const side = (id: string) => widgetInput(id, 0, { automatic: { formula: '320' } })
    const catalog = new Map(['Old', 'New'].map(type => [type, schemaOf(type, [side('width'), side('height')])]))
    const saved = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'Old', { height: 0 }) } }) })
    const result = planReplacement(saved, 'g0', 'old', { from: 'Old', cases: [{ to: 'New', inputs: {
      width: { kind: 'copy', input: 'width' }, height: { kind: 'copy', input: 'height' },
    } }] }, type => catalog.get(type))
    expect(result.plan?.values).toEqual({ height: 0 })
  })

  it('loads replacements for a hidden source even when the installed signature still matches', () => {
    const saved = { ...doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'Old') } }) }),
      environment: { packs: {}, nodes: { Old: { signature: 'same' } } } }
    const current = { ...schemaOf('Old', []), signature: 'same' }
    const needs = (schema: NodeSchema) => documentNeedsReplacementRules(saved, new Set(['Old']), new Map([['Old', schema]]))
    expect(needs(current)).toBe(false)
    expect(needs({ ...current, searchVisibility: 'hidden' })).toBe(true)
    expect(needs({ ...current, deprecation: { message: 'Use New', replacement: 'New' } })).toBe(true)
  })

  function registryWith(...rules: ReplacementRule[]) {
    const reg = createReplacementRegistry()
    for (const r of rules) expect(reg.register('core', r)).toEqual([])
    return reg
  }

  it.each(['unmatched', 'matched', 'fallback', 'later-rule'] as const)(
    'keeps unmatched source nodes available to Problems while retaining conversion: %s', (mode) => {
      const target = schemaOf('Current', [widgetInput('amount')])
      const resolver = (type: string) => type === target.type ? target : undefined
      const fallback = { to: 'Current', inputs: { amount: { kind: 'value' as const, input: 'amount' } } }
      const guarded = { ...fallback, when: { kind: 'valueEquals' as const, input: 'amount', value: 7 } }
      const rule: ReplacementRule = { from: 'Retired', migration: { historicalInputs: ['amount'] },
        cases: mode === 'fallback' ? [guarded, fallback] : [guarded] }
      const source = { nodes: [{ id: 1, type: 'Retired', widgets_values: [mode === 'matched' ? 7 : 19] }], links: [] }
      const imported = importLitegraph(source, resolver, undefined, [{ schema: target, rule }])
      expect(imported.document).toBeDefined()
      let loaded = imported.document!
      if (mode === 'later-rule') {
        const registry = registryWith(rule, { ...rule, cases: [fallback] })
        const items = scanReplacements(loaded, registry, resolver)
        const store = new DocumentStore(loaded, coreCommandRegistry())
        expect(store.dispatch(replacementInvocation(items, loaded, resolver)!).ok).toBe(true)
        loaded = store.doc
      }
      const sourceNode = loaded.graphs.g0!.nodes.n1!
      if (mode === 'unmatched') {
        expect(sourceNode.type).toBe('Retired')
        expect(sourceNode.values).toEqual({ amount: 19 })
        expect(scanReplacements(loaded, registryWith(rule), resolver)).toEqual([])
      } else {
        expect(sourceNode.type).toBe('Current')
        expect(sourceNode.values).toEqual({ amount: mode === 'matched' ? 7 : 19 })
      }
      const result = compile({ document: loaded, revision: 1, resolve: resolver, scope: { kind: 'full' },
        connection: 'guarded' as never, schemaHash: 'guarded' })
      expect(result.ok).toBe(mode !== 'unmatched')
      if (!result.ok) expect(result.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'compile.schema.unknown', data: { nodeType: 'Retired' } }),
      ]))
    },
  )

  it('upgrades every saved Make of the signed interface once, preserving wires and undo', () => {
    const make: NodeSchema = { ...schemaOf('settings.make', [
      widgetInput('seed', 0), widgetInput('iterations'), output('record'),
    ]), signature: 'current-interface' }
    const resolver = (type: string) => type === make.type ? make : resolve(type)
    const rule: ReplacementRule = { from: make.type, fromSignature: 'saved-interface',
      note: 'Set iterations on saved Make nodes.', cases: [{ to: make.type,
        inputs: { seed: { kind: 'copy', input: 'seed' }, iterations: { kind: 'constant', value: 23 } },
        outputs: { record: 'record' },
      }] }
    const registry = registryWith(rule)
    const original: WorkflowDocument = { ...doc({ g0: graph({ id: 'g0', nodes: {
      first: node('first', make.type, { seed: 29 }),
      second: node('second', make.type, { seed: 41 }),
      source: node('source', 'Producer'),
    }, links: { seed: link('seed', port('source', 'out'), port('first', 'seed')) } }) }),
    environment: { packs: {}, nodes: { [make.type]: { signature: 'saved-interface' } } } }
    const items = scanReplacements(original, registry, resolver)
    expect(items.map((item) => [item.nodeId, item.status, item.hops.length]))
      .toEqual([['first', 'terminal', 1], ['second', 'terminal', 1]])
    const store = new DocumentStore(original, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolver }))
    const first = replacementInvocation(items.slice(0, 1), original, resolver)!
    expect(store.dispatch(first).ok).toBe(true)
    expect(scanReplacements(store.doc, registry, resolver).map((item) => item.nodeId)).toEqual(['second'])
    const partial = store.doc
    expect(store.dispatch(first).ok).toBe(false)
    expect(store.doc).toEqual(partial)
    expect(store.undo()).toBe(true)
    expect(store.dispatch(replacementInvocation(items, original, resolver)!).ok).toBe(true)
    const reopened = JSON.parse(JSON.stringify(store.doc)) as WorkflowDocument
    expect(reopened.graphs.g0!.nodes.first!.values).toEqual({ seed: 29, iterations: 23 })
    expect(reopened.graphs.g0!.nodes.second!.values).toEqual({ seed: 41, iterations: 23 })
    expect(reopened.graphs.g0!.links).toEqual(original.graphs.g0!.links)
    expect(scanReplacements(reopened, registry, resolver)).toEqual([])
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(original)
    expect(store.canUndo).toBe(false)
    expect(store.redo()).toBe(true)
    expect(scanReplacements(store.doc, registry, resolver)).toEqual([])
    const restamped = { ...reopened, environment: {
      packs: {}, nodes: { [make.type]: { signature: 'default-updated-interface' } },
    } }
    const nextRegistry = registryWith({ ...rule, fromSignature: 'default-updated-interface' })
    expect(scanReplacements(restamped, nextRegistry, resolver).map((item) => item.hops.length)).toEqual([1, 1])
    for (const signature of [undefined, 'unrelated-interface', 'current-interface']) {
      const { environment: _environment, ...unstamped } = original
      const document = signature === undefined ? unstamped : { ...original, environment: {
        packs: {}, nodes: { [make.type]: { signature } },
      } }
      expect(scanReplacements(document, registry, resolver)).toEqual([])
    }
  })

  it('substitutes a retired id only for its recorded signature and saves mapped values once', () => {
    const original = doc({ g0: graph({ id: 'g0', nodes: { old: { ...node('old', 'OldNode'), values: { amount: 0.37 } } } }) })
    const rule: ReplacementRule = { ...basicRule, fromSignature: 'old-interface', cases: [{
      to: 'RenamedPorts', inputs: { scale: { kind: 'value', input: 'amount', transform: { kind: 'scale', factor: 100 } } },
    }] }
    const registry = registryWith(rule)
    const retiredResolve = (type: string) => type === 'OldNode' ? undefined : resolve(type)
    for (const signature of [undefined, 'different-interface', 'old-interface']) {
      const saved = signature === undefined ? original : { ...original,
        environment: { packs: {}, nodes: { OldNode: { signature } } },
      }
      const loaded = JSON.parse(JSON.stringify(saved)) as WorkflowDocument
      const items = scanReplacements(loaded, registry, retiredResolve)
      if (signature !== 'old-interface') {
        expect(items).toEqual([])
        continue
      }
      expect(items).toHaveLength(1)
      const store = new DocumentStore(loaded, coreCommandRegistry())
      expect(store.dispatch(replacementInvocation(items, loaded, retiredResolve)!).ok).toBe(true)
      const reopened = JSON.parse(JSON.stringify(store.doc)) as WorkflowDocument
      expect(reopened.graphs.g0!.nodes.old).toMatchObject({ type: 'RenamedPorts', values: { scale: 37 } })
      expect(scanReplacements(reopened, registry, resolve)).toEqual([])
    }
  })

  it.each([[true, 'b2'], [false, 'b1']])('opens a saved node of an uninstalled type with stored %s as the type a rule names, keeping every wire', (stored, pick) => {
    const value: TypeExpr = { kind: 'variable', templateId: 'value' }
    const switchSchema = schemaOf('Switch', [
      widgetInput('pick', undefined, { type: { kind: 'concrete', name: 'STRING' }, optional: true }),
      { kind: 'group', id: 'branch', value: input('value', { type: value, optional: true }),
        keys: { kind: 'named', names: ['b1', 'b2'] }, grows: 'link', minMembers: 0 },
      { kind: 'output', id: 'value', type: value },
    ])
    const branches = { branch: { kind: 'members' as const, members: [
      { suffix: 'b1', inputs: { value: { kind: 'copy' as const, input: 'on_false' } } },
      { suffix: 'b2', inputs: { value: { kind: 'copy' as const, input: 'on_true' } } },
    ] } }
    const rule: ReplacementRule = { from: 'RetiredSwitch', cases: [
      { when: { kind: 'valueEquals', input: 'switch', value: true }, to: 'Switch', inputs: { pick: { kind: 'constant', value: 'b2' } }, inputFamilies: branches, outputs: { value: 'output' } },
      { to: 'Switch', inputs: { pick: { kind: 'constant', value: 'b1' } }, inputFamilies: branches, outputs: { value: 'output' } },
    ] }
    const saved = doc({ g0: graph({ id: 'g0',
      nodes: { a: node('a', 'OldNode'), b: node('b', 'OldNode'), old: node('old', 'RetiredSwitch', { switch: stored }), use: node('use', 'NewNode') },
      links: {
        l1: link('l1', port('a', 'out'), port('old', 'on_false')),
        l2: link('l2', port('b', 'out'), port('old', 'on_true')),
        l3: link('l3', port('old', 'output'), port('use', 'image')),
      },
    }) })
    const loaded = JSON.parse(JSON.stringify(saved)) as WorkflowDocument
    const resolveOpen = (type: string) => type === 'Switch' ? switchSchema : resolve(type)
    const items = scanReplacements(loaded, registryWith(rule), resolveOpen)
    const store = new DocumentStore(loaded, coreCommandRegistry())
    expect(store.dispatch(replacementInvocation(items, loaded, resolveOpen)!).ok).toBe(true)
    const opened = store.doc.graphs.g0!
    expect(opened.nodes.old).toMatchObject({ type: 'Switch', values: { pick } })
    expect(Object.values(opened.links).map((entry) => [entry.from, entry.to])).toEqual([
      [port('a', 'out'), port('old', 'branch.b1')],
      [port('b', 'out'), port('old', 'branch.b2')],
      [port('old', 'value'), port('use', 'image')],
    ])
  })

  it('finds every migratable node across graphs; skips others', () => {
    const d = doc(
      {
        g0: graph({
          id: 'g0',
          nodes: { old: node('old', 'OldNode'), keep: node('keep', 'NewNode'), inst: node('inst', '#g1') },
        }),
        g1: graph({ id: 'g1', nodes: { old2: node('old2', 'OldNode') } }),
      },
      'g0',
    )
    const items = scanReplacements(d, registryWith(basicRule), resolve)
    expect(items.map((i) => `${i.graphId}/${i.nodeId}`)).toEqual(['g0/old', 'g1/old2'])
    expect(items.every((i) => i.safe && i.plan !== undefined)).toBe(true)
  })

  it('a warned plan is not safe; an unplannable node reports its failures', () => {
    // Rule with no mappings: wired connections drop -> warnings.
    const lossy: ReplacementRule = { from: 'OldNode', cases: [{ to: 'NewNode' }] }
    const items = scanReplacements(wiredDoc(), registryWith(lossy), resolve)
    expect(items).toHaveLength(1)
    expect(items[0]!.plan).toBeDefined()
    expect(items[0]!.safe).toBe(false)

    const impossible: ReplacementRule = { from: 'OldNode', cases: [{ to: 'Nonexistent' }] }
    const failed = scanReplacements(wiredDoc(), registryWith(impossible), resolve)
    expect(failed[0]!.plan).toBeUndefined()
    expect(failed[0]!.safe).toBe(false)
    expect(failed[0]!.diagnostics.some((x) => x.code === 'replace.target.unknown')).toBe(true)
  })

  it('the first rule that plans wins; later rules are fallbacks only', () => {
    const broken: ReplacementRule = { from: 'OldNode', cases: [{ to: 'Nonexistent' }] }
    const items = scanReplacements(
      doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode') } }) }),
      registryWith(broken, basicRule),
      resolve,
    )
    expect(items[0]!.plan?.to).toBe('NewNode')
    expect(items[0]!.rule).toBe(basicRule)
  })

  it.each(['tap', 'net', 'archive', 'archive-link-only', 'archive-net-only'] as const)('composes %s deletion overlaps in either node order', (connection) => {
    const localSchemas: Record<string, NodeSchema> = {
      PreviousProducer: schemaOf('PreviousProducer', [widgetInput('oldAmount', 7), output('out')]),
      Producer: schemaOf('Producer', [widgetInput('amount', 7), output('out')]),
      Sink: schemaOf('Sink', [widgetInput('amount', 3)]),
    }
    const localResolve = (type: string) => localSchemas[type]
    const producerRule: ReplacementRule = { from: 'PreviousProducer', cases: [{ to: 'Producer', inputs: { amount: { kind: 'copy', input: 'oldAmount' } } }] }
    const archive = connection.startsWith('archive')
    const evidenceOnly = connection === 'archive-link-only' || connection === 'archive-net-only'
    const namedNet = connection === 'net' || connection === 'archive-net-only'
    const sinkRule: ReplacementRule = archive
      ? { from: 'Sink', migration: { historicalInputs: ['oldAmount'] }, cases: [{ to: 'Sink', inputs: { amount: { kind: 'copy', input: 'oldAmount' } } }] }
      : { from: 'PreviousSink', cases: [{ to: 'Sink', inputs: { amount: { kind: 'copy', input: 'oldAmount' } } }] }
    for (const producerFirst of [false, true]) {
      const producer = node('producer', 'PreviousProducer', { oldAmount: 11 })
      const sink = node('sink', archive ? 'Sink' : 'PreviousSink', evidenceOnly ? {} : { oldAmount: 29 })
      const expectedAmount = evidenceOnly ? 3 : 29
      const d = doc({ g0: graph({
        id: 'g0',
        nodes: producerFirst ? { producer, sink } : { sink, producer },
        links: namedNet ? {} : {
          shared: link('shared', connection === 'tap'
            ? { node: asNodeId('producer'), tap: asPortId('oldAmount') }
            : port('producer', 'out'), port('sink', archive ? 'oldAmount' : 'discarded')),
        },
        nets: namedNet ? { shared: net('shared', port('producer', 'out'), [port('sink', 'oldAmount')]) } : {},
      }) })
      const items = scanReplacements(d, registryWith(producerRule, sinkRule), localResolve)
      expect(items, JSON.stringify(items)).toHaveLength(2)
      expect(items.every((item) => item.hops.length === 1), JSON.stringify(items)).toBe(true)
      if (connection === 'tap') expect(items.find((item) => item.nodeId === 'producer')!.plan!.tapRewires).toHaveLength(1)
      const snapshot = structuredClone(d)
      const invocation = replacementInvocation(items, d, localResolve)!
      expect(d).toEqual(snapshot)
      const store = new DocumentStore(d, coreCommandRegistry())
      const result = store.dispatch(invocation)
      expect(result.ok, JSON.stringify({ producerFirst, diagnostics: result.diagnostics })).toBe(true)
      expect(store.doc.graphs.g0!.nodes.producer!.values).toEqual({ amount: 11 })
      expect(store.doc.graphs.g0!.nodes.sink!.values).toEqual({ amount: expectedAmount })
      expect(store.doc.graphs.g0!.links).toEqual({})
      expect(store.doc.graphs.g0!.nets).toEqual({})
      if (archive) {
        expect(store.doc.graphs.g0!.nodes.sink!.ext?.[REPLACEMENT_MIGRATION_ARCHIVE_EXT_KEY]).toMatchObject({
          node: snapshot.graphs.g0!.nodes.sink,
          links: snapshot.graphs.g0!.links,
          nets: snapshot.graphs.g0!.nets,
        })
        const changed = structuredClone(d)
        ;(changed.graphs.g0!.nodes.sink!.values as Record<string, Json>).oldAmount = 97
        expect(replacementInvocation(items, changed, localResolve)).toBeUndefined()
        const stale = new DocumentStore(changed, coreCommandRegistry())
        expect(stale.dispatch(invocation).ok).toBe(false)
        expect(stale.doc).toEqual(changed)
      }
      expect(store.revision).toBe(1)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(d)
      expect(store.canUndo).toBe(false)
      expect(store.redo()).toBe(true)
      expect(store.doc.graphs.g0!.nodes.sink!.values).toEqual({ amount: expectedAmount })
    }
  })

  it('preserves selected connected cases and their chains after peer disconnection', () => {
    const localSchemas: Record<string, NodeSchema> = {
      Producer: schemaOf('Producer', []),
      ConnectedSink: schemaOf('ConnectedSink', [widgetInput('amount', 3)]),
      DisconnectedSink: schemaOf('DisconnectedSink', [widgetInput('amount', 5)]),
      FinalSink: schemaOf('FinalSink', [widgetInput('amount', 7)]),
    }
    const localResolve = (type: string) => localSchemas[type]
    const rules: ReplacementRule[] = [
      { from: 'PreviousProducer', cases: [{ to: 'Producer' }] },
      { from: 'PreviousSink', cases: [
        { when: { kind: 'inputConnected', input: 'legacy' }, to: 'ConnectedSink', inputs: { amount: { kind: 'constant', value: 29 } } },
        { to: 'DisconnectedSink', inputs: { amount: { kind: 'constant', value: 97 } } },
      ] },
      { from: 'ConnectedSink', cases: [{ to: 'FinalSink', inputs: { amount: { kind: 'copy', input: 'amount' } } }] },
    ]
    for (const producerFirst of [false, true]) {
      const producer = node('producer', 'PreviousProducer')
      const sink = node('sink', 'PreviousSink')
      const d = doc({ g0: graph({ id: 'g0', nodes: producerFirst ? { producer, sink } : { sink, producer },
        links: { shared: link('shared', port('producer', 'out'), port('sink', 'legacy')) },
      }) })
      const items = scanReplacements(d, registryWith(...rules), localResolve)
      expect(items.find((item) => item.nodeId === 'sink')!.hops).toHaveLength(2)
      const forged = items.map((item) => item.nodeId !== 'sink' ? item : {
        ...item, hops: [{ ...item.hops[0]!, plan: { ...item.hops[0]!.plan, caseIndex: 1 } }],
      })
      expect(replacementInvocation(forged, d, localResolve)).toBeUndefined()
      const invocation = replacementInvocation(items, d, localResolve)
      expect(invocation).toBeDefined()
      const store = new DocumentStore(d, coreCommandRegistry())
      expect(store.dispatch(invocation!).ok).toBe(true)
      expect(store.doc.graphs.g0!.nodes.sink).toMatchObject({ type: 'FinalSink', values: { amount: 29 } })
      expect(store.doc.graphs.g0!.links).toEqual({})
      expect(store.revision).toBe(1)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(d)
      expect(store.redo()).toBe(true)
      expect(store.doc.graphs.g0!.nodes.sink!.values).toEqual({ amount: 29 })
    }
  })

  it('replacementInvocation batches several plans into one undo step', () => {
    const d = doc({
      g0: graph({ id: 'g0', nodes: { a: node('a', 'OldNode', { amount: 1 }), b: node('b', 'OldNode', { amount: 2 }) } }),
    })
    const items = scanReplacements(d, registryWith(basicRule), resolve)
    expect(items).toHaveLength(2)
    const inv = replacementInvocation(items, d, resolve)!
    expect(inv.command).toBe('batch')

    const store = new DocumentStore(d, coreCommandRegistry())
    const out = store.dispatch(inv)
    expect(out.ok).toBe(true)
    expect(store.revision).toBe(1)
    expect(store.doc.graphs.g0!.nodes.a!.type).toBe('NewNode')
    expect(store.doc.graphs.g0!.nodes.b!.type).toBe('NewNode')
    expect(store.doc.graphs.g0!.nodes.a!.values).toEqual({ strength: 1, mode: 'bilinear' })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(d)

    // Single plan dispatches node.replace directly; nothing planned -> undefined.
    expect(replacementInvocation([items[0]!], d, resolve)!.command).toBe('node.replace')
    expect(replacementInvocation([], d, resolve)).toBeUndefined()
  })

  it('does not re-plan helpers created during the same scan/apply pass', () => {
    const createHelper: ReplacementRule = {
      from: 'OldNode',
      cases: [{
        to: 'NewNode',
        nodes: { helper: { type: 'ListJoin' } },
      }],
    }
    const migrateHelper: ReplacementRule = {
      from: 'ListJoin',
      cases: [{ to: 'ListSplit' }],
    }
    const migratePrimary: ReplacementRule = {
      from: 'NewNode',
      cases: [{ to: 'SamePorts' }],
    }
    const d = doc({ g0: graph({ id: 'g0', nodes: { old: node('old', 'OldNode') } }) })
    const items = scanReplacements(
      d,
      registryWith(createHelper, migrateHelper, migratePrimary),
      resolve,
    )
    expect(items).toHaveLength(1)
    expect(items[0]!.nodeId).toBe('old')
    expect(items[0]!.hops.map((hop) => hop.plan.to)).toEqual(['NewNode', 'SamePorts'])

    const store = new DocumentStore(d, coreCommandRegistry())
    expect(store.dispatch(replacementInvocation(items, d, resolve)!).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old!.type).toBe('SamePorts')
    expect(store.doc.graphs.g0!.nodes['old:helper']!.type).toBe('ListJoin')
  })
})

// ---------------------------------------------------------------------------
// Replacement chains (A -> B where B is itself migrated to C)
// ---------------------------------------------------------------------------

describe('replacement chains', () => {
  const chainSchemas: Record<string, NodeSchema> = {
    ChainA: schemaOf('ChainA', [widgetInput('x', 0), output('out')]),
    ChainB: schemaOf('ChainB', [widgetInput('y', 0), output('out')]),
    ChainC: schemaOf('ChainC', [widgetInput('z', 0), output('out')]),
    Consumer: schemaOf('Consumer', [input('in')]),
  }
  const chainResolve = (type: string): NodeSchema | undefined => chainSchemas[type]

  const ruleAB: ReplacementRule = {
    from: 'ChainA',
    cases: [{ to: 'ChainB', inputs: { y: { kind: 'value', input: 'x' } }, outputs: { out: 'out' } }],
  }

  function registryWith(...rules: ReplacementRule[]) {
    const reg = createReplacementRegistry()
    for (const r of rules) expect(reg.register('core', r)).toEqual([])
    return reg
  }

  it('a warning on a LATER hop makes the whole chain unsafe but keeps every hop', () => {
    // ruleBC without an output mapping: the wired link drops at hop 2.
    const lossyBC: ReplacementRule = {
      from: 'ChainB',
      cases: [{ to: 'ChainC', inputs: { z: { kind: 'value', input: 'y' } } }],
    }
    const d = doc({
      g0: graph({
        id: 'g0',
        nodes: { a: node('a', 'ChainA', { x: 1 }), dst: node('dst', 'Consumer') },
        links: { l1: link('l1', port('a', 'out'), port('dst', 'in')) },
      }),
    })
    const items = scanReplacements(d, registryWith(ruleAB, lossyBC), chainResolve)
    const item = items[0]!
    expect(item.status).toBe('terminal')
    expect(item.hops).toHaveLength(2)
    expect(item.hops[0]!.diagnostics).toEqual([])
    expect(item.hops[1]!.diagnostics.length).toBeGreaterThan(0)
    expect(item.safe).toBe(false)
  })

  it('a later hop that cannot plan blocks with the safe prefix intact', () => {
    const brokenBC: ReplacementRule = { from: 'ChainB', cases: [{ to: 'Nonexistent' }] }
    const d = doc({ g0: graph({ id: 'g0', nodes: { a: node('a', 'ChainA', { x: 1 }) } }) })
    const items = scanReplacements(d, registryWith(ruleAB, brokenBC), chainResolve)
    const item = items[0]!
    expect(item.status).toBe('blocked')
    expect(item.hops).toHaveLength(1)
    expect(item.terminalType).toBe('ChainB')
    expect(item.safe).toBe(false)
    expect(item.diagnostics.some((x) => x.code === 'replace.target.unknown')).toBe(true)
    // Explicit review-apply still migrates the safe prefix.
    const store = new DocumentStore(d, coreCommandRegistry())
    expect(store.dispatch(replacementInvocation([item], d, chainResolve)!).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.a!.type).toBe('ChainB')
  })

  it.each([8, 9, 128])('applies all %i steps atomically but refuses a late cycle', (length) => {
    const schemas = Array.from({ length: length + 1 }, (_, i) => schemaOf(`Step${i}`, [widgetInput(`v${i}`, 0)]))
    const resolve = (type: string) => schemas.find((schema) => schema.type === type)
    const step = (i: number, to: number): ReplacementRule => ({
      from: `Step${i}`, cases: [{ to: `Step${to}`, inputs: { [`v${to}`]: { kind: 'value', input: `v${i}` } } }],
    })
    const registry = registryWith(...Array.from({ length }, (_, i) => step(i, i + 1)))
    const d = doc({ g0: graph({ id: 'g0', nodes: { a: node('a', 'Step0', { v0: 37 }) } }) })
    const items = scanReplacements(d, registry, resolve)
    expect(items[0]).toMatchObject({ status: 'terminal', safe: true, terminalType: `Step${length}` })
    const store = new DocumentStore(d, coreCommandRegistry())
    expect(store.dispatch(replacementInvocation(items, d, resolve)!).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.a!.values).toEqual({ [`v${length}`]: 37 })
    store.undo()
    expect(store.doc.graphs.g0!.nodes.a).toEqual(d.graphs.g0!.nodes.a)

    expect(registry.register('core', step(length, 2))).toEqual([])
    const cycle = scanReplacements(d, registry, resolve)
    expect(cycle[0]).toMatchObject({ status: 'cycle', safe: false, terminalType: `Step${length}` })
    expect(cycle[0]!.hops).toHaveLength(length)
    expect(replacementInvocation(cycle, d, resolve)).toBeUndefined()
  })

})
