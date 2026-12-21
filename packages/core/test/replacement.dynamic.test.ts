import { describe, expect, it } from 'vitest'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { DocumentStore } from '../src/commands/store.js'
import type { GraphDef, Json, WorkflowDocument } from '../src/format/document.js'
import {
  asConnectionId,
  asGraphDefId,
  asLineageId,
  asLinkId,
  asNetId,
  asNodeId,
  asPortId,
} from '../src/ids.js'
import type { ReplacementRule } from '../src/replace/model.js'
import { planReplacement } from '../src/replace/plan.js'
import { parseDinksterNodes, type DinksterWireSchema, type InputSpec, type NodeSchema, boundaryOf } from '../src/index.js'
import { compile, documentResolver } from '../src/compile/compile.js'
import { elaborateInterface, elabInputsOf, elabOutputsOf } from '../src/schema/elaborate.js'
import { loadDocument } from '../src/format/migrate.js'

const concrete = (name: string) => ({ kind: 'concrete', types: [name] })
const samples = {
  kind: 'group', id: 'samples', keys: { numbered: { prefix: 'sample', start: 0, pad: 0 } }, maxMembers: 4,
  member: [
    { kind: 'input', id: 'weight', type: concrete('FLOAT'), required: false, default: 1, afterRun: 'fixed' },
    { kind: 'input', id: 'label', type: concrete('STRING'), required: false, default: 'sample' },
  ],
}
const result = { kind: 'output', id: 'result', type: concrete('comfy.IMAGE') }
const fixture: { schemas: (DinksterWireSchema & { nodeType: string; replacements?: readonly ReplacementRule[] })[] } = { schemas: [
  {
    schemaVersion: 2, nodeType: 'fixture.dynamic-legacy', displayName: 'Dynamic Legacy', category: 'fixture',
    body: [
      { kind: 'input', id: 'color_source', type: concrete('INT'), required: false },
      { kind: 'input', id: 'color_value', type: concrete('INT'), required: false, default: 0 },
      { kind: 'input', id: 'tolerance', type: concrete('FLOAT'), required: false, default: 0.1, afterRun: 'fixed' },
      { kind: 'input', id: 'metric', type: concrete('STRING'), required: false, default: 'rgb' },
      samples,
      result,
    ],
  },
  {
    schemaVersion: 2, nodeType: 'fixture.dynamic-modern', displayName: 'Dynamic Modern', category: 'fixture',
    body: [
      { kind: 'choice', id: 'policy', required: false, options: [
        { key: 'exact', rows: [] },
        { key: 'tolerance_color', rows: [
          { kind: 'typeChoice', id: 'color_source', required: false, variants: [
            { key: 'integer', type: concrete('INT'), rows: [
              { kind: 'input', id: 'color_value', type: concrete('INT'), required: false, default: 16 },
            ] },
            { key: 'text', type: concrete('STRING'), rows: [] },
          ] },
          { kind: 'input', id: 'tolerance', type: concrete('FLOAT'), required: false, default: 0.25, afterRun: 'fixed' },
          { kind: 'input', id: 'metric', type: concrete('STRING'), required: false, default: 'ciede2000' },
          { kind: 'input', id: 'alpha', type: concrete('FLOAT'), required: false, default: 0.5 },
        ] },
      ] },
      samples,
      result,
    ],
    replacements: [{
      from: 'fixture.dynamic-legacy',
      cases: [{
        to: 'fixture.dynamic-modern',
        nodes: { audit: { type: 'fixture.dynamic-helper', values: { 'mode.label': 'migration' } } },
        inputs: {
          'policy.color_source': { kind: 'link', input: 'color_source' },
          'policy.color_source.color_value': { kind: 'value', input: 'color_value' },
          'policy.tolerance': { kind: 'value', input: 'tolerance' },
          'policy.metric': { kind: 'value', input: 'metric' },
        },
        inputFamilies: {
          samples: {
            kind: 'copy',
            sourceFamily: 'samples',
            inputs: { weight: { kind: 'copy', input: 'weight' }, label: { kind: 'copy', input: 'label' } },
          },
        },
        links: [{ from: 'result', to: 'audit:mode.source' }],
        outputs: { result: 'result' },
        slotVariants: { policy: 'tolerance_color', 'policy.color_source': 'integer', 'audit:mode': 'details' },
      }],
    }],
  },
  {
    schemaVersion: 2, nodeType: 'fixture.integer-source', displayName: 'Integer Source', category: 'fixture',
    body: [{ kind: 'output', id: 'out', type: concrete('INT') }],
  },
  {
    schemaVersion: 2, nodeType: 'fixture.dynamic-helper', displayName: 'Dynamic Helper', category: 'fixture',
    body: [
      { kind: 'choice', id: 'mode', required: false, options: [
        { key: 'summary', rows: [] },
        { key: 'details', rows: [
          { kind: 'input', id: 'source', type: concrete('comfy.IMAGE'), required: true },
          { kind: 'input', id: 'label', type: concrete('STRING'), required: false, default: 'audit' },
          { kind: 'input', id: 'enabled', type: concrete('BOOLEAN'), required: false, default: true },
        ] },
      ] },
    ],
  },
] }

const decoded = parseDinksterNodes({
  dinkster: { version: 'test', schemaWire: 2 },
  nodes: Object.fromEntries(fixture.schemas.map((schema) => [schema.nodeType, schema])),
})
expect(decoded.diagnostics).toEqual([])

const resolve = (type: string): NodeSchema | undefined => decoded.schemas.get(type)
const rule = (fixture.schemas.find(
  (schema) => schema.nodeType === 'fixture.dynamic-modern',
)!.replacements as readonly ReplacementRule[])[0]!
const port = (node: string, portId: string) => ({ node: asNodeId(node), port: asPortId(portId) })
const replacementStore = (document: WorkflowDocument): DocumentStore => new DocumentStore(
  document,
  coreCommandRegistry(),
  200,
  undefined,
  () => ({ kind: 'initial', schemaResolverFor: () => resolve }),
)

function graph(partial: Omit<Partial<GraphDef>, 'id'> & { id: string }): GraphDef {
  return {
    name: 'dynamic replacement',
    nodes: {},
    links: {},
    nets: {},
    reroutes: {},
    nextOrdinal: 100,
    ...partial,
    id: asGraphDefId(partial.id),
  }
}

function sourceDocument(): WorkflowDocument {
  return {
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: asLineageId('dynamic-replacement'),
    root: asGraphDefId('g0'),
    graphs: {
      g0: graph({
        id: 'g0',
        nodes: {
          source: { id: asNodeId('source'), type: 'fixture.integer-source', values: {} },
          old: {
            id: asNodeId('old'),
            type: 'fixture.dynamic-legacy',
            values: {
              color_value: 123,
              tolerance: 0.75,
              metric: 'delta-e',
              'samples.sample0.weight': 2.5,
              'samples.sample0.label': 'red',
            },
            controllers: {
              tolerance: 'increment',
              'samples.sample0.weight': 'decrement',
            },
            dynamic: { samples: { members: ['sample0'], seq: 1 } },
          },
          sink: { id: asNodeId('sink'), type: 'fixture.sink', values: {} },
        },
        links: {
          colorLink: { id: asLinkId('colorLink'), from: port('source', 'out'), to: port('old', 'color_source') },
          result: {
            id: asLinkId('result'),
            from: port('old', 'result'),
            to: port('sink', 'image'),
          },
        },
      }),
    },
    view: { graphs: {} },
  }
}

function withChoices(slotVariants: Readonly<Record<string, string>>): ReplacementRule {
  const replacementCase = rule.cases[0]!
  return {
    ...rule,
    cases: [{ ...replacementCase, slotVariants }],
  }
}

describe('wire-28 dynamic replacement targets', () => {

  it.each([true, false])('matches a type choice without copying its pick as a literal (literal=%s)', (literal) => {
    const migration: ReplacementRule = { from: 'fixture.choice', cases: [{
      to: 'fixture.integer', when: { kind: 'valueEquals', input: 'source', value: 'number' },
      inputs: { amount: { kind: 'copy', input: 'source' } },
    }] }
    const schemas = parseDinksterNodes({ dinkster: { version: 'test', schemaWire: 2 }, nodes: {
      'fixture.integer': { body: [{ kind: 'input', id: 'amount', type: concrete('INT') }], replacements: [migration] },
      'fixture.source': { body: [{ kind: 'output', id: 'value', type: concrete('INT') }] },
    } }).schemas
    const before: WorkflowDocument = { ...sourceDocument(), graphs: { g0: graph({ id: 'g0', nodes: {
      old: { id: asNodeId('old'), type: 'fixture.choice', values: literal ? { source: 17 } : {}, dynamic: { source: { selected: 'number' } } },
      producer: { id: asNodeId('producer'), type: 'fixture.source', values: {} },
    }, links: literal ? {} : {
      media: { id: asLinkId('media'), from: { node: asNodeId('producer'), port: asPortId('value') }, to: { node: asNodeId('old'), port: asPortId('source') } },
    } }) } }
    const resolve = (type: string) => schemas.get(type)
    const planned = planReplacement(before, 'g0', 'old', migration, resolve)
    expect(planned.plan, JSON.stringify(planned.diagnostics)).toBeDefined()
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old).toMatchObject({ type: 'fixture.integer', values: literal ? { amount: 17 } : {} })
    if (!literal) {
      expect(store.doc.graphs.g0!.nodes.old!.values).toEqual({})
      expect(store.doc.graphs.g0!.links.media!.to).toEqual({ node: 'old', port: 'amount' })
    }
    expect(loadDocument(JSON.parse(JSON.stringify(store.doc))).document).toEqual(store.doc)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
  })

  it('migrates a new choice while retaining a declared historical selector', () => {
    const type = 'fixture.edit'
    const migration: ReplacementRule = { from: type, migration: { historicalInputs: ['operation', 'oldSize'] }, cases: [{
      to: type, slotVariants: { operation: 'replace', size: 'last' },
    }] }
    const schema = parseDinksterNodes({ dinkster: { version: 'test', schemaWire: 2 }, nodes: { [type]: {
      schemaVersion: 2, nodeType: type, displayName: 'Edit', category: 'fixture',
      body: [
        { kind: 'choice', id: 'operation', default: 'insert', options: [{ key: 'insert', rows: [] }, { key: 'replace', rows: [] }] },
        { kind: 'choice', id: 'size', default: 'first', options: [{ key: 'first', rows: [] }, { key: 'last', rows: [] }] },
      ], replacements: [migration],
    } } }).schemas.get(type)!
    const before: WorkflowDocument = { ...sourceDocument(), graphs: { g0: graph({ id: 'g0', nodes: {
      old: { id: asNodeId('old'), type, values: {}, dynamic: { operation: { selected: 'replace' }, oldSize: { selected: 'last' } } },
    } }) } }
    const resolve = () => schema
    const planned = planReplacement(before, 'g0', 'old', migration, resolve)
    expect(planned.plan, JSON.stringify(planned.diagnostics)).toBeDefined()
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old!.dynamic).toMatchObject({ operation: { selected: 'replace' }, size: { selected: 'last' } })
    expect(planReplacement(store.doc, 'g0', 'old', migration, resolve).plan).toBeUndefined()
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
  })

  it('preserves mapped conditional output links, nets and boundaries through migration and undo', () => {
    const type = 'fixture.conditional-output'
    const migration: ReplacementRule = { from: type, migration: { historicalInputs: ['oldOperation'] }, cases: [{
      to: type, slotVariants: { operation: 'drop' },
      outputs: { 'operation.dropped': 'operation.dropped', 'operation.indexes': 'old.indexes' },
    }] }
    const schema = parseDinksterNodes({ dinkster: { version: 'test', schemaWire: 2 }, nodes: { [type]: {
      schemaVersion: 2, nodeType: type, displayName: 'Conditional output', category: 'fixture',
      body: [{ kind: 'choice', id: 'operation', default: 'drop', options: [{ key: 'drop', rows: [
        { ...result, id: 'dropped' }, { ...result, id: 'indexes' },
      ] }] }], replacements: [migration],
    } } }).schemas.get(type)!
    const before: WorkflowDocument = { ...sourceDocument(), graphs: { g0: graph({ id: 'g0', nodes: {
      old: { id: asNodeId('old'), type, values: {}, dynamic: { oldOperation: { selected: 'drop' } } },
      sink: sourceDocument().graphs.g0!.nodes.sink!,
    }, links: {
      dropped: { id: asLinkId('dropped'), from: port('old', 'operation.dropped'), to: port('sink', 'source') },
      indexes: { id: asLinkId('indexes'), from: port('old', 'old.indexes'), to: port('sink', 'indexes') },
    }, nets: {
      indexesNet: { id: asNetId('indexesNet'), name: 'indexes', source: port('old', 'old.indexes'), sinks: [port('sink', 'mask')] },
    }, boundary: boundaryOf([], [{ id: 'indexes', binds: { kind: 'port', ...port('old', 'old.indexes') } }]) }) } }
    const resolve = (id: string) => id === type ? schema : undefined
    const planned = planReplacement(before, 'g0', 'old', migration, resolve)
    expect(planned.plan, JSON.stringify(planned.diagnostics)).toBeDefined()
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const applied = store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json })
    expect(applied.ok, JSON.stringify(applied)).toBe(true)
    expect(store.doc.graphs.g0!.links.dropped).toEqual(before.graphs.g0!.links.dropped)
    expect(store.doc.graphs.g0!.links.indexes!.from).toEqual(port('old', 'operation.indexes'))
    expect(store.doc.graphs.g0!.nets.indexesNet!.source).toEqual(port('old', 'operation.indexes'))
    expect(store.doc.graphs.g0!.boundary).toEqual(boundaryOf([], [{
      id: 'indexes', binds: { kind: 'port', ...port('old', 'operation.indexes') },
    }]))
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.g0!.links.indexes!.from).toEqual(port('old', 'operation.indexes'))
  })

  it('retains a selected type input and its settings without inventing a wire', () => {
    const original = sourceDocument()
    const before = {
      ...original,
      graphs: { ...original.graphs, g0: {
        ...original.graphs.g0!,
        links: { result: original.graphs.g0!.links.result! },
      } },
    }
    const planned = planReplacement(before, 'g0', 'old', rule, resolve)
    const store = replacementStore(before)
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old!.values['policy.color_source.color_value']).toBe(123)
    expect(store.doc.graphs.g0!.nodes.old!.dynamic?.['policy.color_source']?.selected).toBe('integer')
    expect(Object.values(store.doc.graphs.g0!.links).some((link) =>
      'node' in link.to && link.to.node === 'old' && 'port' in link.to && link.to.port === 'policy.color_source')).toBe(false)
  })

  it('rechecks target and helper schemas on each application', () => {
    for (const type of ['fixture.dynamic-modern', 'fixture.dynamic-helper']) {
      const before = sourceDocument()
      const schema = structuredClone(resolve(type)!)
      const localResolve = (id: string) => id === type ? schema : resolve(id)
      const planned = planReplacement(before, 'g0', 'old', rule, localResolve)
      expect(planned.diagnostics).toEqual([])
      expect(planned.plan).toBeDefined()
      const makeStore = () => new DocumentStore(before, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => localResolve }))
      const invocation = { command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }
      expect(makeStore().dispatch(invocation).ok).toBe(true)
      Object.assign(schema, { body: [] })
      const stale = makeStore()
      const result = stale.dispatch(invocation)
      expect(result.ok).toBe(false)
      expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'replace.stale' }))
      expect(stale.doc).toEqual(before)
    }
  })

  it('keeps formula-led replacement outputs automatic after saving and changing their inputs', () => {
    const wire = fixture.schemas.find((schema) => schema.nodeType === 'fixture.dynamic-modern')!
    const outputChoice = {
      kind: 'choice', id: 'result_kind', leader: '"list" if shape == "many" else "batch"',
      options: [
        { key: 'batch', rows: [result] },
        { key: 'list', rows: [{ ...result, type: { kind: 'list', element: concrete('comfy.IMAGE') } }] },
      ],
    }
    const catalog = parseDinksterNodes({ dinkster: { version: 'test', schemaWire: 2 }, nodes: {
      [wire.nodeType]: { ...wire, body: [
        { kind: 'choice', id: 'shape', required: true, options: [
          { key: 'one', rows: [] },
          { key: 'many', rows: [{ ...outputChoice, id: 'nested' }] },
        ] },
        outputChoice,
      ] },
    } })
    expect(catalog.diagnostics).toEqual([])
    const schema = catalog.schemas.get(wire.nodeType)!
    const localResolve = (type: string) => type === wire.nodeType ? schema : resolve(type)
    for (const [shape, selected, nextShape, nextSelected] of [
      ['one', 'batch', 'many', 'list'], ['many', 'list', 'one', 'batch'],
    ] as const) {
      const replacement: ReplacementRule = { from: rule.from, cases: [{
        to: wire.nodeType, slotVariants: { shape, result_kind: selected },
        outputs: { 'result_kind.result': 'result' },
      }] }
      const before = sourceDocument()
      const planned = planReplacement(before, 'g0', 'old', replacement, localResolve)
      expect(planned.plan, JSON.stringify(planned.diagnostics)).toBeDefined()
      const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => localResolve }))
      expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
      const saved = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
      expect(saved.graphs.g0!.links.result!.from).toEqual(port('old', 'result_kind.result'))
      const node = saved.graphs.g0!.nodes.old!
      expect(node.dynamic?.result_kind).toBeUndefined()
      for (const [key, expected] of [[shape, selected], [nextShape, nextSelected]]) {
        const elaborated = elaborateInterface(schema, { ...node, dynamic: { ...node.dynamic, shape: { selected: key! } } })
        expect(elaborated.diagnostics).toEqual([])
        const output = elabOutputsOf(elaborated).find((output) => output.address.port === 'result_kind.result')!
        expect(output.spec.type).toEqual(expected === 'list'
          ? { kind: 'list', element: { kind: 'concrete', name: 'comfy.IMAGE' } }
          : { kind: 'concrete', name: 'comfy.IMAGE' })
      }
      const mismatch: ReplacementRule = { ...replacement, cases: [{ ...replacement.cases[0]!,
        slotVariants: { shape, result_kind: nextSelected },
      }] }
      expect(planReplacement(before, 'g0', 'old', mismatch, localResolve).plan).toBeUndefined()
      if (shape === 'one') {
        const inactive: ReplacementRule = { ...replacement, cases: [{ ...replacement.cases[0]!,
          slotVariants: { shape, result_kind: selected, 'shape.nested': 'batch' },
        }] }
        const refused = planReplacement(before, 'g0', 'old', inactive, localResolve)
        expect(refused.plan).toBeUndefined()
        expect(refused.diagnostics).toContainEqual(expect.objectContaining({ code: 'replace.target.dynamicInactive' }))
      }
    }
  })

  it('preserves downstream wires when an output moves under a selected choice', () => {
    const wire = fixture.schemas.find((schema) => schema.nodeType === 'fixture.dynamic-modern')!
    const choiceCatalog = parseDinksterNodes({ dinkster: { version: 'test', schemaWire: 2 }, nodes: {
      [wire.nodeType]: { ...wire, body: [
        { kind: 'choice', id: 'load_as', required: true, default: 'list', options: [
          { key: 'list', rows: [result] },
          { key: 'batch', rows: [{ ...result, id: 'batch' }] },
        ] },
      ] },
    } })
    expect(choiceCatalog.diagnostics).toEqual([])
    const decodedChoice = choiceCatalog.schemas.get(wire.nodeType)!
    const choiceResolve = (type: string) => type === wire.nodeType ? decodedChoice : resolve(type)
    const choiceRule: ReplacementRule = {
      from: rule.from,
      cases: [{ to: wire.nodeType, slotVariants: { load_as: 'list' }, outputs: { 'load_as.result': 'result' } }],
    }
    const before = sourceDocument()
    const planned = planReplacement(before, 'g0', 'old', choiceRule, choiceResolve)
    expect(planned.plan, JSON.stringify(planned.diagnostics)).toBeDefined()
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => choiceResolve }))
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
    expect(store.doc.graphs.g0!.links.result!.from).toEqual(port('old', 'load_as.result'))
    const inactive: ReplacementRule = { ...choiceRule,
      cases: [{ to: wire.nodeType, slotVariants: { load_as: 'batch' }, outputs: { 'load_as.result': 'result' } }],
    }
    expect(planReplacement(before, 'g0', 'old', inactive, choiceResolve).plan).toBeUndefined()
  })

  it('applies and restores dynamic state atomically through undo and redo', () => {
    const before = sourceDocument()
    const plan = planReplacement(before, 'g0', 'old', rule, resolve).plan!
    const store = replacementStore(before)
    expect(store.dispatch({ command: 'node.replace', params: { plan } as unknown as Json }).ok).toBe(true)

    const applied = store.doc.graphs.g0!
    expect(applied.nodes.old).toMatchObject({
      type: 'fixture.dynamic-modern',
      dynamic: {
        policy: { selected: 'tolerance_color' },
        'policy.color_source': { selected: 'integer' },
        samples: { members: ['sample0'] },
      },
      values: {
        'policy.color_source.color_value': 123,
        'policy.tolerance': 0.75,
        'policy.metric': 'delta-e',
        'policy.alpha': 0.5,
        'samples.sample0.weight': 2.5,
        'samples.sample0.label': 'red',
      },
      controllers: {
        'policy.tolerance': 'increment',
        'samples.sample0.weight': 'decrement',
      },
    })
    expect(applied.nodes['old:audit']).toMatchObject({
      type: 'fixture.dynamic-helper',
      dynamic: { mode: { selected: 'details' } },
      values: { 'mode.label': 'migration', 'mode.enabled': true },
    })
    expect(applied.links.result!.from).toEqual(port('old', 'result'))
    expect(applied.links.l100).toMatchObject({
      from: port('old', 'result'),
      to: port('old:audit', 'mode.source'),
    })

    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old).toEqual(before.graphs.g0!.nodes.old)
    expect(store.doc.graphs.g0!.nodes['old:audit']).toBeUndefined()
    expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)

    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old!.dynamic).toEqual(plan.dynamic)
    expect(store.doc.graphs.g0!.nodes['old:audit']!.dynamic).toEqual(plan.createdNodes![0]!.dynamic)
    expect(store.doc.graphs.g0!.links.l100).toMatchObject({
      from: port('old', 'result'),
      to: port('old:audit', 'mode.source'),
    })
  })

  it.each([
    ['unknown option', {
      policy: 'unknown',
      'policy.color_source': 'integer',
      'audit:mode': 'details',
    }],
    ['unknown path', {
      policy: 'tolerance_color',
      'policy.missing': 'integer',
      'audit:mode': 'details',
    }],
    ['inactive nested path', {
      policy: 'exact',
      'policy.color_source': 'integer',
      'audit:mode': 'details',
    }],
  ] as const)('fails closed for an %s', (_label, slotVariants) => {
    const planned = planReplacement(sourceDocument(), 'g0', 'old', withChoices(slotVariants), resolve)
    expect(planned.plan).toBeUndefined()
    expect(planned.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: expect.stringMatching(/^replace\.target\.dynamic/),
    }))
  })

  it('rejects an unselected required primary combo when only a helper has a choice', () => {
    const modern = resolve('fixture.dynamic-modern')!
    const requiredModern: NodeSchema = {
      ...modern,
      body: modern.body.map((item) =>
        item.kind === 'choice' && item.id === 'policy'
          ? { ...item, required: true }
          : item),
    }
    const requiredResolve = (type: string): NodeSchema | undefined =>
      type === requiredModern.type ? requiredModern : resolve(type)
    const helperOnly: ReplacementRule = {
      from: 'fixture.dynamic-legacy',
      cases: [{
        to: requiredModern.type,
        nodes: { audit: { type: 'fixture.dynamic-helper' } },
        slotVariants: { 'audit:mode': 'details' },
      }],
    }

    const planned = planReplacement(sourceDocument(), 'g0', 'old', helperOnly, requiredResolve)
    expect(planned.plan).toBeUndefined()
    expect(planned.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'replace.target.dynamicInvalid',
      message: expect.stringContaining("required choice 'policy' has no stored option"),
    }))
  })

  it('plans an optional choice left unset without persisting a choice', () => {
    const modern = resolve('fixture.dynamic-modern')!
    const optionalRule: ReplacementRule = {
      from: 'fixture.dynamic-legacy',
      cases: [{ to: modern.type }],
    }

    const planned = planReplacement(sourceDocument(), 'g0', 'old', optionalRule, resolve)
    expect(planned.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
    expect(planned.plan?.dynamic).toBeUndefined()
  })

  it('rejects an unselected required variant slot', () => {
    const legacy = resolve('fixture.dynamic-legacy')!
    const template = legacy.body.find((item) => item.kind === 'input' && item.id === 'color_value') as InputSpec
    const target: NodeSchema = {
      ...resolve('fixture.dynamic-modern')!,
      type: 'fixture.required-slot-target',
      body: [{
        kind: 'typeChoice',
        id: 'mask',
        required: true,
        variants: [{ key: 'integer', type: template.type, rows: [] }],
        rows: [],
      }],
    }
    const requiredResolve = (type: string): NodeSchema | undefined =>
      type === target.type ? target : resolve(type)
    const requiredRule: ReplacementRule = {
      from: legacy.type,
      cases: [{ to: target.type }],
    }

    const planned = planReplacement(sourceDocument(), 'g0', 'old', requiredRule, requiredResolve)
    expect(planned.plan).toBeUndefined()
    expect(planned.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'replace.target.dynamicInvalid',
      message: expect.stringContaining("required type choice 'mask' has no stored variant"),
    }))
  })

  it('rejects an invalid stored choice before case selection', () => {
    const modern = resolve('fixture.dynamic-modern')!
    const before = sourceDocument()
    const invalid: WorkflowDocument = {
      ...before,
      graphs: {
        ...before.graphs,
        g0: {
          ...before.graphs.g0!,
          nodes: {
            ...before.graphs.g0!.nodes,
            old: {
              ...before.graphs.g0!.nodes.old!,
              type: modern.type,
              values: {},
              controllers: {},
              dynamic: { policy: { selected: 'unknown' } },
            },
          },
        },
      },
    }
    const invalidRule: ReplacementRule = {
      from: modern.type,
      cases: [{ to: 'fixture.dynamic-legacy' }],
    }

    const planned = planReplacement(invalid, 'g0', 'old', invalidRule, resolve)
    expect(planned.plan).toBeUndefined()
    expect(planned.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'replace.source.invalid',
      message: expect.stringContaining("stored dynamic choice 'unknown' is not declared"),
    }))
  })

  it('declares a shared choice key that an option not chosen leaves out of its only list', () => {
    // Save Video's shape: webm offers only auto and av1 of the shared codec.
    const { schemas } = parseDinksterNodes({ dinkster: { version: 'test', schemaWire: 2 }, nodes: { 'fixture.save-video': {
      schemaVersion: 2, nodeType: 'fixture.save-video', displayName: 'Save Video', category: 'fixture',
      body: [{ kind: 'choice', id: 'format', options: [
        { key: 'mp4', rows: [{ kind: 'use', id: 'codec' }] },
        { key: 'webm', rows: [{ kind: 'use', id: 'codec', only: ['auto', 'av1'] }] },
      ], shared: [{ kind: 'choice', id: 'codec', options: [
        { key: 'auto', rows: [] }, { key: 'h264', rows: [] }, { key: 'av1', rows: [] },
      ] }] }],
    } as DinksterWireSchema } })
    const before = sourceDocument()
    const planned = (codec: string) => planReplacement({
      ...before,
      graphs: { ...before.graphs, g0: { ...before.graphs.g0!, nodes: { ...before.graphs.g0!.nodes, old: {
        ...before.graphs.g0!.nodes.old!, type: 'fixture.save-video', values: {}, controllers: {},
        dynamic: { format: { selected: 'mp4' }, 'format.codec': { selected: codec } },
      } } } },
    }, 'g0', 'old', { from: 'fixture.save-video', cases: [{ to: 'fixture.dynamic-legacy' }] },
    (type) => schemas.get(type) ?? resolve(type))
    const sourceInvalid = (codec: string) => planned(codec).diagnostics.filter((diagnostic) => diagnostic.code === 'replace.source.invalid')

    expect(sourceInvalid('h264')).toEqual([])
    expect(sourceInvalid('vp9')).toEqual([expect.objectContaining({
      message: expect.stringContaining("stored dynamic choice 'vp9' is not declared"),
    })])
  })

  it.each(['on', 'off', 'unknown'])('validates a stored %s switch choice before replacement', (selected) => {
    const { schemas } = parseDinksterNodes({ dinkster: { version: 'test', schemaWire: 2 }, nodes: { 'fixture.switch': {
      schemaVersion: 2, nodeType: 'fixture.switch', displayName: 'Switch', category: 'fixture',
      body: [{ kind: 'choice', id: 'sampling', options: [
        { key: 'on', rows: [] }, { key: 'off', rows: [] },
      ] }],
    } as DinksterWireSchema } })
    const before = sourceDocument()
    const planned = planReplacement({
      ...before,
      graphs: { ...before.graphs, g0: { ...before.graphs.g0!, nodes: { old: {
        id: asNodeId('old'), type: 'fixture.switch', values: {}, dynamic: { sampling: { selected } },
      } } } },
    }, 'g0', 'old', { from: 'fixture.switch', cases: [{ to: 'fixture.dynamic-legacy' }] },
    (type) => schemas.get(type) ?? resolve(type))

    if (selected === 'unknown') {
      expect(planned.plan).toBeUndefined()
      expect(planned.diagnostics).toContainEqual(expect.objectContaining({ code: 'replace.source.invalid' }))
    } else {
      expect(planned.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
      expect(planned.plan?.to).toBe('fixture.dynamic-legacy')
    }
  })

  it.each(['literal', 'default', 'linked'])('keeps an explicitly copied dormant field and controller (%s)', (mode) => {
    const { schemas } = parseDinksterNodes({ dinkster: { version: 'test', schemaWire: 2 }, nodes: { 'fixture.future': {
      schemaVersion: 2, nodeType: 'fixture.future', displayName: 'Future', category: 'fixture',
      body: [{ kind: 'choice', id: 'sampling', options: [
        { key: 'on', rows: [{ kind: 'input', id: 'seed', type: concrete('INT'), default: 0, afterRun: 'fixed' }] },
        { key: 'off', rows: [] },
      ] }],
    } as DinksterWireSchema } })
    const migration: ReplacementRule = { from: 'fixture.old', cases: [{
      to: 'fixture.future', slotVariants: { sampling: 'off' },
      inputs: { 'sampling.seed': { kind: 'copy', input: 'sampling.seed' } },
    }] }
    const before: WorkflowDocument = { ...sourceDocument(), graphs: { g0: graph({ id: 'g0', nodes: {
      old: { id: asNodeId('old'), type: 'fixture.old', values: mode === 'default' ? {} : { 'sampling.seed': 4294967319 },
        controllers: { 'sampling.seed': 'increment' }, dynamic: { sampling: { selected: 'off' } } },
      source: { id: asNodeId('source'), type: 'fixture.integer-source', values: {} },
    }, links: mode === 'linked' ? {
      seed: { id: asLinkId('seed'), from: port('source', 'out'), to: port('old', 'sampling.seed') },
    } : {} }) } }
    const resolveSchema = (type: string) => schemas.get(type) ?? resolve(type)
    const planned = planReplacement(before, 'g0', 'old', migration, resolveSchema)
    expect(planned.plan, JSON.stringify(planned.diagnostics)).toBeDefined()
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolveSchema }))
    expect(store.dispatch({ command: 'node.replace', params: { plan: planned.plan! } as unknown as Json }).ok).toBe(true)
    const updated = store.doc.graphs.g0!.nodes.old!
    expect(updated.type).toBe('fixture.future')
    expect(updated.values['sampling.seed']).toBe(mode === 'default' ? undefined : 4294967319)
    expect(updated.controllers?.['sampling.seed']).toBe('increment')
    expect(updated.dynamic?.sampling?.selected).toBe('off')
    expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)
    expect(loadDocument(JSON.parse(JSON.stringify(store.doc))).document?.graphs).toEqual(store.doc.graphs)
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old).toEqual(before.graphs.g0!.nodes.old)
    for (const mapping of [
      { kind: 'value', input: 'sampling.seed' },
      { kind: 'link', input: 'sampling.seed' },
      { kind: 'constant', value: 13 },
    ] as const) {
      const rejected: ReplacementRule = { ...migration, cases: [{ ...migration.cases[0]!,
        inputs: { 'sampling.seed': mapping },
      }] }
      expect(planReplacement(before, 'g0', 'old', rejected, resolveSchema).plan).toBeUndefined()
    }
    const unknown: ReplacementRule = { ...migration, cases: [{ ...migration.cases[0]!,
      inputs: { 'sampling.missing': { kind: 'copy', input: 'sampling.seed' } },
    }] }
    expect(planReplacement(before, 'g0', 'old', unknown, resolveSchema).plan).toBeUndefined()
  })

  it('does not copy a controller onto an ordinary widget without a controller slot', () => {
    const legacy = resolve('fixture.dynamic-legacy')!
    const before = sourceDocument()
    const controlled: WorkflowDocument = {
      ...before,
      graphs: {
        ...before.graphs,
        g0: {
          ...before.graphs.g0!,
          nodes: {
            ...before.graphs.g0!.nodes,
            old: {
              ...before.graphs.g0!.nodes.old!,
              controllers: { color_value: 'increment' },
            },
          },
        },
      },
    }
    const plainRule: ReplacementRule = {
      from: legacy.type,
      cases: [{
        to: legacy.type,
        inputs: { color_value: { kind: 'value', input: 'color_value' } },
      }],
    }

    const planned = planReplacement(controlled, 'g0', 'old', plainRule, resolve)
    expect(planned.plan?.controllers).toBeUndefined()
    expect(planned.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'warning',
      code: 'replace.controller.dropped',
      message: expect.stringContaining("controller on 'color_value'"),
    }))
  })

  it('materializes a connection-driven slot before validating its dependent mappings', () => {
    const legacy = resolve('fixture.dynamic-legacy')!
    const template = legacy.body.find((item) => item.kind === 'input' && item.id === 'color_value') as InputSpec
    const modern = resolve('fixture.dynamic-modern')!
    const target: NodeSchema = {
      ...modern,
      type: 'fixture.open-slot-target',
      body: [{
        kind: 'typeChoice',
        id: 'mask',
        required: false,
        type: template.type,
        rows: [{ ...template, id: 'invert' }],
      }],
    }
    const openResolve = (type: string): NodeSchema | undefined =>
      type === target.type ? target : resolve(type)
    const openRule: ReplacementRule = {
      from: legacy.type,
      cases: [{
        to: target.type,
        inputs: {
          mask: { kind: 'copy', input: 'color_value' },
          'mask.invert': { kind: 'constant', value: 1 },
        },
      }],
    }
    const base = sourceDocument()
    const before: WorkflowDocument = {
      ...base,
      graphs: {
        ...base.graphs,
        g0: {
          ...base.graphs.g0!,
          nodes: {
            ...base.graphs.g0!.nodes,
            producer: { id: asNodeId('producer'), type: 'fixture.producer', values: {} },
          },
          links: {
            ...base.graphs.g0!.links,
            mask: {
              id: asLinkId('mask'),
              from: port('producer', 'value'),
              to: port('old', 'color_value'),
            },
          },
        },
      },
    }

    const connected = planReplacement(before, 'g0', 'old', openRule, openResolve)
    expect(connected.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
    expect(connected.plan).toMatchObject({ values: { 'mask.invert': 1 } })

    const disconnected = planReplacement(base, 'g0', 'old', openRule, openResolve)
    expect(disconnected.plan).toBeUndefined()
    expect(disconnected.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'replace.target.inputMissing',
      message: expect.stringContaining('mask.invert'),
    }))
  })

  it('rewires mapped widget taps and view representations to an active dynamic input', () => {
    const base = sourceDocument()
    const before: WorkflowDocument = {
      ...base,
      graphs: {
        ...base.graphs,
        g0: {
          ...base.graphs.g0!,
          links: {
            ...base.graphs.g0!.links,
            tap: {
              id: asLinkId('tap'),
              from: { node: asNodeId('old'), tap: asPortId('color_value') },
              to: port('sink', 'mask'),
            },
          },
        },
      },
      view: {
        graphs: {
          g0: {
            nodes: {
              old: { views: { color_value: 'compact' } },
            },
          },
        },
      },
    }
    const plan = planReplacement(before, 'g0', 'old', rule, resolve).plan!
    expect(plan.tapRewires).toEqual([{ link: 'tap', tap: 'policy.color_source.color_value' }])
    expect(plan.viewRewires).toEqual([{
      from: 'color_value',
      to: 'policy.color_source.color_value',
    }])
    expect(plan.dropLinks).not.toContain('tap')

    const store = replacementStore(before)
    expect(store.dispatch({ command: 'node.replace', params: { plan } as unknown as Json }).ok).toBe(true)
    expect(store.doc.graphs.g0!.links.tap!.from).toEqual({
      node: asNodeId('old'),
      tap: asPortId('policy.color_source.color_value'),
    })
    expect(store.doc.view.graphs.g0!.nodes.old!.views).toEqual({
      'policy.color_source.color_value': 'compact',
    })
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0!.nodes.old).toEqual(before.graphs.g0!.nodes.old)
    expect(store.doc.graphs.g0!.nodes['old:audit']).toBeUndefined()
    expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)
    expect(store.doc.view).toEqual(before.view)
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.g0!.links.tap!.from).toEqual({
      node: asNodeId('old'),
      tap: asPortId('policy.color_source.color_value'),
    })
  })

  it('accepts a promoted boundary widget mapped to an active dynamic input', () => {
    const base = sourceDocument()
    const before: WorkflowDocument = {
      ...base,
      root: asGraphDefId('g0'),
      graphs: {
        g0: graph({
          id: 'g0',
          nodes: {
            instance: { id: asNodeId('instance'), type: '#g2', values: { color: 23 } },
          },
        }),
        g2: graph({ id: 'g2', nodes: { middle: { id: asNodeId('middle'), type: '#g1', values: {} } },
          boundary: boundaryOf([{ id: 'color', promoted: true, binds: { kind: 'port', ...port('middle', 'color') } }], []) }),
        g1: {
          ...base.graphs.g0!,
          id: asGraphDefId('g1'),
          boundary: boundaryOf(
            [{
              id: 'color',
              promoted: true,
              binds: { kind: 'port', ...port('old', 'color_value') },
            }],
            [],
          ),
        },
      },
    }
    const replacementCase = rule.cases[0]!
    const copyRule: ReplacementRule = {
      ...rule,
      cases: [{
        ...replacementCase,
        inputs: {
          ...replacementCase.inputs,
          'policy.color_source.color_value': { kind: 'copy', input: 'color_value' },
        },
      }],
    }

    const planned = planReplacement(before, 'g1', 'old', copyRule, resolve)
    expect(planned.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
    expect(planned.plan?.boundaryRewires).toContainEqual({
      item: 'color',
      side: 'input',
      fromPort: 'color_value',
      port: 'policy.color_source.color_value',
    })
    const decoratedResolve = (type: string): NodeSchema | undefined => {
      if (type === 'fixture.sink') return {
        type, displayName: 'Sink', category: 'fixture', source: 'v3', isOutputNode: true,
        body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'comfy.IMAGE' }, optional: false }],
      }
      const schema = resolve(type)
      if (schema?.type !== 'fixture.dynamic-modern') return schema
      return { ...schema, body: schema.body.map((row) => row.kind !== 'choice' ? row : {
        ...row, options: row.options.map((option) => ({ ...option, rows: option.rows.map((child) => child.kind !== 'typeChoice' ? child : {
          ...child, variants: child.variants!.map((variant) => ({ ...variant, rows: variant.rows.map((field) => field.kind !== 'input' ? field : {
            ...field, tooltip: 'Replacement color help', visible: { formula: 'color_value > 10' },
            labelFormula: { formula: '"Color " + str(color_value)' }, ext: { 'fixture.row': { inherited: 'color' } },
          }) })),
        }) })),
      }) }
    }
    const store = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: (doc) => documentResolver(doc, decoratedResolve) }))
    const plan = planReplacement(before, 'g1', 'old', copyRule, decoratedResolve).plan!
    expect(store.dispatch({ command: 'node.replace', params: { plan } as unknown as Json }).ok).toBe(true)
    const check = (doc: WorkflowDocument) => {
      const schema = documentResolver(doc, decoratedResolve)('#g2')!
      for (const color of [7, 23]) {
        const field = elabInputsOf(elaborateInterface(schema, { values: { color } })).find((row) => row.spec.id === 'color')!
        expect(field.spec.hidden === true).toBe(color < 10)
        expect(field.spec.displayName).toBe(`Color ${color}`)
        expect(field.spec.tooltip).toBe('Replacement color help')
        expect(field.spec.ext).toEqual({ 'fixture.row': { inherited: 'color' } })
      }
      const result = compile({ document: doc, revision: 1, resolve: decoratedResolve, scope: { kind: 'full' },
        connection: asConnectionId('test'), schemaHash: 'replacement' })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) throw new Error('replacement fixture did not compile')
      expect(result.artifact.prompt['instance.middle.old']!.inputs['policy.color_source.color_value']).toBe(23)
    }
    check(store.doc)
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g1!.nodes.old!.type).toBe('fixture.dynamic-legacy')
    expect(store.redo()).toBe(true)
    check(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!)
  })

})
