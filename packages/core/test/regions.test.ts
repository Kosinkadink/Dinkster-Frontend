import { describe, expect, it } from 'vitest'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { planOccurrenceLinkCommand } from '../src/commands/occurrence-link-commands.js'
import { createLocalSession } from '../src/commands/session.js'
import { DocumentStore } from '../src/commands/store.js'
import { compile, documentNodeResolver, scopeClosure } from '../src/compile/compile.js'
import { semanticHashOf } from '../src/compile/hash.js'
import { occurrenceTypeSolver, solveOccurrenceTypes } from '../src/compile/occurrence-solve.js'
import { validateDinksterGraph, type DinksterGraphValidationContext, type DinksterGraphWire, type DinksterNodeEntryWire } from '../src/compile/dinkster-graph.js'
import type { GraphDef, Json, RegionContract, WorkflowDocument } from '../src/format/document.js'
import { loadDocument } from '../src/format/migrate.js'
import { validateDocumentShape } from '../src/format/validate.js'
import { checkDocument } from '../src/invariants.js'
import { asConnectionId } from '../src/ids.js'
import { deriveBoundarySchema } from '../src/schema/derive-boundary.js'
import { parseDinksterSchema } from '../src/schema/dinkster-wire.js'
import { inputsOf, outputsOf, type BodyRow, type NodeSchema } from '../src/schema/model.js'
import { boundaryOf, boundaryItems, mapBoundaryItems } from '../src/format/document.js'

const TYPE = { kind: 'concrete', name: 'FLOAT' } as const
const BOOLEAN = { kind: 'concrete', name: 'BOOLEAN' } as const
const INTEGER = { kind: 'concrete', name: 'INT' } as const
const COMBO = { kind: 'concrete', name: 'COMBO' } as const

const rowId = (row: BodyRow): string | undefined => 'id' in row ? row.id : undefined

const bodySchema: NodeSchema = {
  type: 'Body',
  displayName: 'Body',
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: [
    { kind: 'input', id: 'in_item', type: TYPE, optional: false },
    { kind: 'input', id: 'in_state', type: TYPE, optional: false },
    { kind: 'input', id: 'in_other', type: TYPE, optional: false },
    { kind: 'output', id: 'out_item', type: TYPE },
    { kind: 'output', id: 'out_state', type: TYPE },
    { kind: 'output', id: 'out_other', type: TYPE },
    { kind: 'output', id: 'out_continue', type: BOOLEAN },
  ],
}

const producerSchema: NodeSchema = {
  type: 'Producer', displayName: 'Producer', category: 'test', source: 'v3', isOutputNode: false,
  body: [{ kind: 'output', id: 'value', type: TYPE }],
}

const countMultiSplitterSchema: NodeSchema = {
  type: 'CountMultiSplitter', displayName: 'Count multi splitter', category: 'test', source: 'v3', isOutputNode: true,
  body: [
    { kind: 'input', id: 'count', type: { kind: 'concrete', name: 'INT' }, optional: false },
    { kind: 'output', id: 'before', type: TYPE },
    {
      kind: 'group', id: 'images', value: { kind: 'output', id: 'image', type: TYPE },
      keys: { kind: 'numbered', prefix: '', start: 0, pad: 0 }, grows: { count: 'count' }, minMembers: 0, maxMembers: 4,
    },
    { kind: 'output', id: 'after', type: TYPE },
    {
      kind: 'group', id: 'masks', value: { kind: 'output', id: 'mask', type: TYPE },
      keys: { kind: 'numbered', prefix: '', start: 0, pad: 0 }, grows: { count: 'count' }, minMembers: 0, maxMembers: 4,
    },
  ],
}

const sinkSchema: NodeSchema = {
  type: 'Sink', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: true,
  body: [{ kind: 'input', id: 'in', type: TYPE, optional: false }],
}

const indexSinkSchema: NodeSchema = {
  type: 'IndexSink', displayName: 'Index sink', category: 'test', source: 'v3', isOutputNode: true,
  body: [{ kind: 'input', id: 'index', type: INTEGER, optional: false }],
}

const body = (): GraphDef => ({
  id: 'body' as never,
  name: 'Region body',
  nodes: { n0: { id: 'n0' as never, type: 'Body', values: {} } },
  links: {},
  nets: {},
  reroutes: {},
  boundary: boundaryOf(
    [
      { id: 'item' as never, binds: { kind: 'port', node: 'n0' as never, port: 'in_item' as never } },
      { id: 'state' as never, binds: { kind: 'port', node: 'n0' as never, port: 'in_state' as never } },
      { id: 'other' as never, binds: { kind: 'port', node: 'n0' as never, port: 'in_other' as never } },
    ],
    [
      { id: 'items' as never, binds: { kind: 'port', node: 'n0' as never, port: 'out_item' as never } },
      { id: 'result' as never, binds: { kind: 'port', node: 'n0' as never, port: 'out_state' as never } },
      { id: 'others' as never, binds: { kind: 'port', node: 'n0' as never, port: 'out_other' as never } },
      { id: 'continue' as never, binds: { kind: 'port', node: 'n0' as never, port: 'out_continue' as never } },
    ],
  ),
  nextOrdinal: 1,
})

const documentWith = (region: RegionContract): WorkflowDocument => ({
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: 'lineage' as never,
  root: 'root' as never,
  graphs: {
    root: {
      id: 'root' as never,
      name: 'Root',
      nodes: { n0: { id: 'n0' as never, type: '#body', values: { item: [], state: 0, other: 0 }, region } },
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 1,
    },
    body: body(),
  },
  view: { graphs: { root: { nodes: { n0: { position: { x: 0, y: 0 } } } }, body: { nodes: {} } } },
})

const codes = (doc: WorkflowDocument) => checkDocument(doc).map((d) => d.code)
const resolve = (type: string) => type === 'Body' ? bodySchema : type === 'Producer' ? producerSchema : undefined
const compileDocument = (document: WorkflowDocument) => compile({
  document,
  revision: 1,
  resolve,
  scope: { kind: 'full' },
  connection: asConnectionId('test'),
  schemaHash: 'test',
})

describe('region document format and invariants', () => {
  it('omits an unwired optional invariant passed through a subgraph, while preserving wired and required inputs', () => {
    for (const nested of [false, true]) for (const optional of [true, false]) for (const wired of [false, true]) {
      const sampler: NodeSchema = {
        type: 'Sampler', displayName: 'Sampler', category: 'test', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'positive', type: TYPE, optional: false },
          { kind: 'input', id: 'negative', type: TYPE, optional },
          { kind: 'output', id: 'sample', type: TYPE },
        ],
      }
      const document = {
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'optional-invariant', root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nextOrdinal: 3, nets: {}, reroutes: {}, nodes: {
            shell: { id: 'shell', type: '#outer', values: { positive: 7, ...(nested ? { $times: 3 } : {}) },
              ...(nested ? { region: { kind: 'repeat', countPort: '$times', outputRoles: { result: { kind: 'last' } } } } : {}),
            },
            source: { id: 'source', type: 'Producer', values: {} },
            sink: { id: 'sink', type: 'Sink', values: {} },
          }, links: {
            result: { id: 'result', from: { node: 'shell', port: 'result' }, to: { node: 'sink', port: 'in' } },
            ...(wired ? { negative: { id: 'negative', from: { node: 'source', port: 'value' }, to: { node: 'shell', port: 'negative' } } } : {}),
          } },
          outer: { id: 'outer', name: 'Outer', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
            repeat: { id: 'repeat', type: '#inner', values: { $times: 2 }, region: {
              kind: 'repeat', countPort: '$times', outputRoles: { result: { kind: 'last' } },
            } },
          }, boundary: boundaryOf(
            ['positive', 'negative'].map(id => ({ id: id as never, binds: { kind: 'port' as const, node: 'repeat' as never, port: id as never } })),
            [{ id: 'result' as never, binds: { kind: 'port', node: 'repeat' as never, port: 'result' as never } }],
          ) },
          inner: { id: 'inner', name: 'Inner', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
            sampler: { id: 'sampler', type: 'Sampler', values: {} },
          }, boundary: boundaryOf(
            ['positive', 'negative'].map(id => ({ id: id as never, binds: { kind: 'port' as const, node: 'sampler' as never, port: id as never } })),
            [{ id: 'result' as never, binds: { kind: 'port', node: 'sampler' as never, port: 'sample' as never } }],
          ) },
        }, view: { graphs: {} },
      } as unknown as WorkflowDocument
      const result = compile({ document, revision: 1,
        resolve: type => type === 'Sampler' ? sampler : type === 'Sink' ? sinkSchema : resolve(type),
        scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions', 'typedLiteral'],
      })
      expect(result.ok, JSON.stringify(result)).toBe(optional || wired)
      if (!result.ok) {
        expect(result.diagnostics.some(d => d.severity === 'error' && (d.code === 'compile.input.missing' || d.code === 'dinksterGraph.missingInput'))).toBe(true)
        continue
      }
      const outer = result.artifact.dinksterGraph!.nodes['shell']
      const entry = nested && outer && 'region' in outer ? outer.region.body.nodes['repeat']! : result.artifact.dinksterGraph!.nodes['shell.repeat']!
      expect('region' in entry).toBe(true)
      if (!('region' in entry)) continue
      const region = entry.region
      expect(region.inputs['positive']).toEqual(nested ? { $link: { node: '$region', output: 'positive' } } : 7)
      expect(region.inputs['negative']).toEqual(wired ? { $link: nested ? { node: '$region', output: 'negative' } : { node: 'source', output: 'value' } } : undefined)
      expect(Object.hasOwn(region.ports, 'negative')).toBe(wired)
      const body = region.body.nodes['sampler']!
      if ('region' in body) throw new Error('Expected the sampler leaf')
      expect(body.inputs['positive']).toEqual({ $link: { node: '$region', output: 'positive' } })
      expect(body.inputs['negative']).toEqual(wired ? { $link: { node: '$region', output: 'negative' } } : undefined)
      expect(validateDinksterGraph(result.artifact.dinksterGraph!).filter(d => d.severity === 'error')).toEqual([])
    }
  })

  it.each([false, true])('checks resident origins through region state and exports (shared=%s)', (shared) => {
    const graph: DinksterGraphWire = { nodes: {
      source: { nodeType: 'Source', inputs: {} },
      region: { region: {
        kind: 'repeat', ports: { state: { kind: 'concrete', types: ['MODEL'] }, step: { kind: 'concrete', types: ['FLOAT'] } },
        inputs: { state: { $link: { node: 'source', output: 'model' } }, step: [0] },
        elementPorts: ['step'], statePorts: ['state'],
        body: { nodes: { modify: { nodeType: 'Modify', inputs: { model: { $link: { node: '$region', output: 'state' } } } } } },
        outputs: { state: { mode: 'state', source: { node: 'modify', output: 'model' } } },
      } },
      sink: { nodeType: 'Sink', inputs: { model: { $link: { node: 'region', output: 'state' } } } },
    } }
    const context: DinksterGraphValidationContext = new Map(['source', 'region/modify', 'sink'].map((path) => [path, {
      anchor: { occurrence: { instancePath: [], node: path as never } },
      inputTypes: {}, inputPorts: {}, outputTypes: { model: { kind: 'concrete', name: 'MODEL' } }, outputPorts: {},
      residentAffinity: { types: ['MODEL'], routes: [{ process: shared || path === 'source' ? 'producer' : 'consumer', pack: path === 'source' ? 'models' : 'modifier', worker: 'local' }] },
    }]))
    const problems = validateDinksterGraph(graph, context).filter((problem) => problem.code === 'dinksterGraph.residentProcessBoundary')
    expect(problems.length > 0).toBe(!shared)
    if (!shared) {
      expect(problems.some((problem) => problem.message.includes("Pack 'modifier'") && problem.message.includes("pack 'models'"))).toBe(true)
    }
  })
  it('round-trips a strict v1 region block without changing FORMAT_VERSION', () => {
    const original = documentWith({
      kind: 'repeat',
      elementPorts: ['item'],
      statePorts: ['state'],
      outputRoles: { items: { kind: 'gather' }, result: { kind: 'state', statePort: 'state' } },
      binding: 'cross',
    })
    const raw = JSON.parse(JSON.stringify(original))
    expect(validateDocumentShape(raw)).toEqual([])
    const loaded = loadDocument(raw)
    expect(loaded.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(JSON.parse(JSON.stringify(loaded.document))).toEqual(raw)
    expect(loaded.document?.formatVersion).toBe(1)
  })

  it('validates the Repeat profile plus boundary role invariants', () => {
    expect(codes(documentWith({ kind: 'repeat', elementPorts: ['item'] }))).toEqual([])
    expect(codes(documentWith({ kind: 'repeat', elementPorts: ['item'], statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } } }))).toEqual([])
    expect(codes(documentWith({ kind: 'repeat', countPort: '$times', statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } }, untilOutput: 'continue' }))).toEqual([])

    const bad = codes(documentWith({
      kind: 'repeat',
      elementPorts: ['missing', 'state'],
      statePorts: ['state', 'other'],
      outputRoles: { ghost: { kind: 'state', statePort: 'missing' } },
      untilOutput: 'ghost',
    }))
    expect(bad).toEqual(expect.arrayContaining([
      'doc.region.elementPortUndeclared',
      'doc.region.portRoleOverlap',
      'doc.region.stateOutputMissing',
      'doc.region.statePortMissing',
      'doc.region.outputUndeclared',
      'doc.region.untilUndeclared',
    ]))
    expect(codes(documentWith({ kind: 'repeat' }))).toContain('doc.region.roundsRequired')
    expect(codes(documentWith({ kind: 'repeat', countPort: '$times', elementPorts: ['item'] }))).toContain('doc.region.countElementOverlap')
    expect(codes(documentWith({ kind: 'map', elementPorts: ['item'] } as unknown as RegionContract))).toContain('doc.region.shapeInvalid')
  })

  it('rejects an unknown outputRoles key', () => {
    expect(codes(documentWith({ kind: 'repeat', elementPorts: ['item'], outputRoles: { ghost: { kind: 'gather' } } })))
      .toContain('doc.region.outputUndeclared')
  })

  it('reports an undeclared state-role output and the missing declared state output', () => {
    expect(codes(documentWith({
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
      outputRoles: { ghost: { kind: 'state', statePort: 'state' } },
    }))).toEqual(expect.arrayContaining(['doc.region.outputUndeclared', 'doc.region.stateOutputMissing']))
  })

  it('rejects a state role whose target is not a declared state input', () => {
    expect(codes(documentWith({
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'other' } },
    }))).toEqual(expect.arrayContaining(['doc.region.statePortMissing', 'doc.region.stateOutputMissing']))
  })

  it('rejects duplicate state-role outputs targeting one state input', () => {
    expect(codes(documentWith({
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
      outputRoles: {
        result: { kind: 'state', statePort: 'state' },
        others: { kind: 'state', statePort: 'state' },
      },
    }))).toContain('doc.region.stateOutputDuplicate')
  })

  it('rejects outputRoles overlap with untilOutput', () => {
    expect(codes(documentWith({
      kind: 'repeat', countPort: '$times', statePorts: ['state'],
      outputRoles: {
        result: { kind: 'state', statePort: 'state' },
        continue: { kind: 'gather' },
      },
      untilOutput: 'continue',
    }))).toContain('doc.region.outputContinueOverlap')
  })

  it('requires an exported output or declared sink and diagnoses role-required ports', () => {
    const empty = structuredClone(documentWith({ kind: 'repeat', elementPorts: ['item'] })) as WorkflowDocument
    ;(empty.graphs.body as { boundary?: unknown }).boundary = { body: [] }
    expect(codes(empty)).toContain('doc.region.elementPortUndeclared')
    expect(deriveBoundarySchema(empty.graphs.body!, resolve, empty.graphs.root!.nodes.n0!.region).diagnostics.map((d) => d.code)).toContain('doc.region.outputRequired')

    const sink = structuredClone(empty) as WorkflowDocument
    ;(sink.graphs.body as { nodes: GraphDef['nodes'] }).nodes = { save: { id: 'save' as never, type: 'Sink', values: {} } }
    const sinkResult = deriveBoundarySchema(sink.graphs.body!, (type) => type === 'Sink' ? sinkSchema : resolve(type), sink.graphs.root!.nodes.n0!.region)
    expect(sinkResult.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(sinkResult.schema?.isOutputNode).toBe(true)

    const continuationOnly = structuredClone(documentWith({
      kind: 'repeat', countPort: '$times', statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } }, untilOutput: 'continue',
    })) as WorkflowDocument
    const boundary = continuationOnly.graphs.body!.boundary!
    ;(continuationOnly.graphs.body as { boundary: typeof boundary }).boundary = mapBoundaryItems(boundary, (item, side) =>
      side === 'inputs' || item.id === 'continue' ? item : undefined)
    expect(deriveBoundarySchema(continuationOnly.graphs.body!, resolve, continuationOnly.graphs.root!.nodes.n0!.region).diagnostics.map((d) => d.code)).toContain('doc.region.outputRequired')

    const repeat = structuredClone(documentWith({ kind: 'repeat', countPort: '$times' }))
    ;(repeat.graphs as Record<string, GraphDef>).body = { ...repeat.graphs.body!, nodes: {}, boundary: { body: [] } }
    const repeatNode = repeat.graphs.root!.nodes.n0!
    const repeatResolve = documentNodeResolver(repeat, resolve)
    expect(repeatResolve('root', repeatNode)).toBeUndefined()
    expect(repeatResolve.failureOf('root', repeatNode).map((d) => d.code)).toContain('doc.region.outputRequired')
    expect(compile({ document: repeat, revision: 1, resolve, scope: { kind: 'partial', targets: [{ instancePath: [], node: repeatNode.id }] },
      connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] }).ok).toBe(false)
  })

  it('rejects promoted scalar widgets on element boundary inputs', () => {
    const doc = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    const changed = structuredClone(doc) as WorkflowDocument
    const def = changed.graphs.body!
    ;(boundaryItems(def.boundary, 'inputs')[0] as { promoted?: boolean }).promoted = true
    expect(codes(changed)).toContain('doc.region.elementPromoted')
  })
})

describe('region occurrence boundary projection', () => {
  it('derives an omitted constructor output role as a gather list', () => {
    const constructorBody = body()
    ;(boundaryItems(constructorBody.boundary, 'outputs')[0] as { id: string }).id = 'constructor'
    const result = deriveBoundarySchema(constructorBody, resolve, { kind: 'repeat', elementPorts: ['item'] })
    expect(result.diagnostics).toEqual([])
    expect(outputsOf(result.schema!).find((item) => item.id === 'constructor')?.type).toEqual({
      kind: 'list', element: TYPE,
    })
  })

  it('derives compact with the same list type as gather', () => {
    const gathered = deriveBoundarySchema(body(), resolve, { kind: 'repeat', elementPorts: ['item'] })
    const compacted = deriveBoundarySchema(body(), resolve, {
      kind: 'repeat', elementPorts: ['item'], outputRoles: { items: { kind: 'compact' } },
    })
    expect(compacted.diagnostics).toEqual([])
    expect(outputsOf(compacted.schema!).find((item) => item.id === 'items')?.type)
      .toEqual(outputsOf(gathered.schema!).find((item) => item.id === 'items')?.type)
  })

  it('derives each-item/carried/same-every-time inputs and gather/state/until outputs', () => {
    const region: RegionContract = {
      kind: 'repeat',
      elementPorts: ['item'],
      statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'state' } },
      untilOutput: 'continue',
    }
    const result = deriveBoundarySchema(body(), resolve, region)
    expect(result.diagnostics).toEqual([])
    const schema = result.schema!
    expect(inputsOf(schema).map(({ id, type }) => [id, type])).toEqual([
      ['item', { kind: 'list', element: TYPE }],
      ['state', TYPE],
      ['other', TYPE],
    ])
    expect(outputsOf(schema).map(({ id, type }) => [id, type])).toEqual([
      ['items', { kind: 'list', element: TYPE }],
      ['result', TYPE],
      ['others', { kind: 'list', element: TYPE }],
    ])
  })

  it('exports a flatten output as the body list type without another list wrapper', () => {
    const listBodySchema: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => rowId(item) === 'out_item' ? { ...item, isList: true } : item),
    }
    const result = deriveBoundarySchema(body(), (type) => type === 'Body' ? listBodySchema : undefined, {
      kind: 'repeat', elementPorts: ['item'], outputRoles: { items: { kind: 'flatten' } },
    })
    expect(result.diagnostics).toEqual([])
    expect(outputsOf(result.schema!).find((item) => item.id === 'items')).toMatchObject({
      type: { kind: 'list', element: TYPE },
    })
    expect(outputsOf(result.schema!).find((item) => item.id === 'items')?.isList).toBeUndefined()
  })

  it('diagnoses flatten outputs with scalar and non-runtime-resolvable list body types', () => {
    const scalar = deriveBoundarySchema(body(), resolve, {
      kind: 'repeat', elementPorts: ['item'], outputRoles: { items: { kind: 'flatten' } },
    })
    expect(scalar.schema).toBeUndefined()
    expect(scalar.diagnostics).toContainEqual(expect.objectContaining({ code: 'doc.region.flattenNonList', severity: 'error' }))

    const variableListSchema: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => rowId(item) === 'out_item' ? {
        ...item,
        type: { kind: 'list', element: { kind: 'variable', templateId: 'T' } } as const,
      } : item),
    }
    const variable = deriveBoundarySchema(body(), (type) => type === 'Body' ? variableListSchema : undefined, {
      kind: 'repeat', elementPorts: ['item'], outputRoles: { items: { kind: 'flatten' } },
    })
    expect(variable.schema).toBeDefined()
    expect(variable.diagnostics).toContainEqual(expect.objectContaining({ code: 'doc.region.flattenNonConcrete', severity: 'warning' }))
  })

  it('rejects same-id input and output boundaries with and without Repeat', () => {
    const sameId = body()
    ;(boundaryItems(sameId.boundary, 'outputs')[1] as { id: string }).id = 'state'
    expect(deriveBoundarySchema(sameId, resolve).diagnostics.map((d) => d.code)).toContain('boundary.duplicateId')
    expect(deriveBoundarySchema(sameId, resolve, {
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
      outputRoles: { state: { kind: 'state', statePort: 'state' } },
    }).diagnostics.map((d) => d.code)).toContain('boundary.duplicateId')

    const invalid = documentWith({
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
      outputRoles: { state: { kind: 'state', statePort: 'state' } },
    })
    ;(invalid.graphs as Record<string, GraphDef>).body = sameId
    expect(codes(invalid)).toContain('doc.boundary.duplicateId')
    expect(loadDocument(JSON.parse(JSON.stringify(invalid))).diagnostics.map((d) => d.code)).toContain('doc.boundary.duplicateId')

    const rootOnly: WorkflowDocument = {
      ...invalid,
      graphs: { root: { ...invalid.graphs.root!, nodes: {}, nextOrdinal: 0 } },
      view: { graphs: { root: { nodes: {} } } },
    }
    const store = new DocumentStore(rootOnly, coreCommandRegistry())
    expect(store.dispatch({ command: 'subgraph.import', params: { graphs: { body: sameId } } as unknown as Json }).ok).toBe(false)
    expect(store.doc.graphs.body).toBeUndefined()
  })

  it('resolves two occurrences of one definition with distinct region schemas', () => {
    const doc = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    const root = doc.graphs.root!
    ;(root.nodes as Record<string, unknown>).n1 = {
      id: 'n1',
      type: '#body',
      values: { state: 0 },
      region: { kind: 'repeat', countPort: '$times', statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } }, untilOutput: 'continue' },
    }
    const resolveOccurrence = documentNodeResolver(doc, resolve)
    const eachItemSchema = resolveOccurrence('root', root.nodes.n0!)!
    const countedSchema = resolveOccurrence('root', root.nodes.n1!)!

    expect(inputsOf(eachItemSchema).find((item) => item.id === 'item')?.type).toEqual({ kind: 'list', element: TYPE })
    expect(inputsOf(countedSchema).find((item) => item.id === 'item')?.type).toEqual(TYPE)
    expect(outputsOf(eachItemSchema).find((item) => item.id === 'result')?.type).toEqual({ kind: 'list', element: TYPE })
    expect(outputsOf(countedSchema).find((item) => item.id === 'result')?.type).toEqual(TYPE)
    expect(outputsOf(eachItemSchema).some((item) => item.id === 'continue')).toBe(true)
    expect(outputsOf(countedSchema).some((item) => item.id === 'continue')).toBe(false)
  })

  it('exports a distinct state-role output with its referenced state input type and no legacy list flag', () => {
    const carried = { kind: 'list', element: TYPE } as const
    const mismatchedSchema: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => {
        if (rowId(item) === 'in_state') return { ...item, type: carried }
        if (rowId(item) === 'out_state') return { ...item, isList: true }
        return item
      }),
    }
    const result = deriveBoundarySchema(body(), (type) => type === 'Body' ? mismatchedSchema : undefined, {
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } },
    })
    const stateOutput = outputsOf(result.schema!).find((item) => item.id === 'result')!
    expect(stateOutput.type).toEqual(carried)
    expect(stateOutput.isList).toBeUndefined()
  })

  it('diagnoses a state body source incompatible with its referenced state input', () => {
    const mismatchedSchema: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => rowId(item) === 'out_state' ? { ...item, type: COMBO } : item),
    }
    const result = deriveBoundarySchema(body(), (type) => type === 'Body' ? mismatchedSchema : undefined, {
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'state' } },
    })
    expect(result.schema).toBeUndefined()
    expect(result.diagnostics.map((d) => d.code)).toContain('doc.region.stateTypeMismatch')
  })

  it('mirrors backend region source mismatch severity and direct compatibility', () => {
    const deriveState = (sourceType: typeof TYPE | typeof BOOLEAN | typeof COMBO | { readonly kind: 'asset'; readonly element: typeof TYPE } | { readonly kind: 'variable'; readonly templateId: string }) =>
      deriveBoundarySchema(body(), (type) => type === 'Body' ? {
        ...bodySchema,
        body: bodySchema.body.map((item) => rowId(item) === 'out_state' ? { ...item, type: sourceType } : item),
      } : undefined, {
        kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
        outputRoles: { result: { kind: 'state', statePort: 'state' } },
      })

    const ordinary = deriveState(BOOLEAN)
    expect(ordinary.schema).toBeDefined()
    expect(ordinary.diagnostics).toContainEqual(expect.objectContaining({ code: 'doc.region.stateTypeMismatch', severity: 'warning' }))

    const comboInput: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => rowId(item) === 'in_state' ? { ...item, type: COMBO } : item),
    }
    const expectedCombo = deriveBoundarySchema(body(), (type) => type === 'Body' ? comboInput : undefined, {
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'state' } },
    })
    expect(expectedCombo.schema).toBeUndefined()
    expect(expectedCombo.diagnostics).toContainEqual(expect.objectContaining({ code: 'doc.region.stateTypeMismatch', severity: 'error' }))

    const asset = deriveState({ kind: 'asset', element: TYPE })
    expect(asset.schema).toBeDefined()
    expect(asset.diagnostics).toContainEqual(expect.objectContaining({ code: 'doc.region.stateTypeMismatch', severity: 'warning' }))

    const unresolved = deriveState({ kind: 'variable', templateId: 'T' })
    expect(unresolved.diagnostics.map((d) => d.code)).not.toContain('doc.region.stateTypeMismatch')

    const comboContinuation: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => rowId(item) === 'out_continue' ? { ...item, type: COMBO } : item),
    }
    const continuation = deriveBoundarySchema(body(), (type) => type === 'Body' ? comboContinuation : undefined, {
      kind: 'repeat', countPort: '$times', statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'state' } },
      untilOutput: 'continue',
    })
    expect(continuation.schema).toBeUndefined()
    expect(continuation.diagnostics).toContainEqual(expect.objectContaining({ code: 'doc.region.continueNotBoolean', severity: 'error' }))
  })

  it('advises on a non-boolean until output and non-concrete gathers', () => {
    const variableSchema: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => rowId(item) === 'out_other' ? { ...item, type: { kind: 'variable', templateId: 'T' } } : item),
    }
    const result = deriveBoundarySchema(body(), (type) => type === 'Body' ? variableSchema : undefined, {
      kind: 'repeat', countPort: '$times', statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } }, untilOutput: 'items',
    })
    expect(result.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining([
      'doc.region.continueNotBoolean',
      'doc.region.gatherNonConcrete',
    ]))

    const listBoolean: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => rowId(item) === 'out_continue' ? { ...item, isList: true } : item),
    }
    const listResult = deriveBoundarySchema(body(), (type) => type === 'Body' ? listBoolean : undefined, {
      kind: 'repeat', countPort: '$times', statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } }, untilOutput: 'continue',
    })
    expect(listResult.diagnostics.map((d) => d.code)).toContain('doc.region.continueNotBoolean')
  })
})

describe('region compile lowering', () => {
  it('resolves generic Join outputs from their input and still rejects scalar results', () => {
    const variable = { kind: 'variable', templateId: 'T' } as const
    const list = { kind: 'list', element: TYPE } as const
    for (const sourceType of [list, { kind: 'list', element: list } as const, TYPE]) {
      const passthrough: NodeSchema = {
        ...bodySchema, type: 'Pass', body: [
          { kind: 'input', id: 'value', type: variable, optional: false },
          { kind: 'output', id: 'result', type: variable },
        ],
      }
      const source: NodeSchema = { ...producerSchema, body: [{ kind: 'output', id: 'value', type: sourceType }] }
      const sink: NodeSchema = { ...sinkSchema, body: [{ kind: 'input', id: 'in', type: sourceType.kind === 'list' ? sourceType : list, optional: false }] }
      const document: WorkflowDocument = {
        ...documentWith({ kind: 'repeat', countPort: '$times', outputRoles: { result: { kind: 'flatten' } } }),
        graphs: {
          root: {
            id: 'root' as never, name: 'Root', nextOrdinal: 3, nets: {}, reroutes: {},
            nodes: {
              source: { id: 'source' as never, type: 'Producer', values: {} },
              loop: { id: 'loop' as never, type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times', outputRoles: { result: { kind: 'flatten' } } } },
              sink: { id: 'sink' as never, type: 'Sink', values: {} },
            },
            links: {
              input: { id: 'input' as never, from: { node: 'source' as never, port: 'value' as never }, to: { node: 'loop' as never, port: 'value' as never } },
              output: { id: 'output' as never, from: { node: 'loop' as never, port: 'result' as never }, to: { node: 'sink' as never, port: 'in' as never } },
            },
          },
          body: {
            id: 'body' as never, name: 'Generic body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
            nodes: { pass: { id: 'pass' as never, type: 'Pass', values: {} } },
            boundary: boundaryOf(
              [{ id: 'value' as never, binds: { kind: 'port', node: 'pass' as never, port: 'value' as never } }],
              [{ id: 'result' as never, binds: { kind: 'port', node: 'pass' as never, port: 'result' as never } }],
            ),
          },
        },
      }
      const result = compile({ document, revision: 1, resolve: (type) => type === 'Pass' ? passthrough : type === 'Producer' ? source : type === 'Sink' ? sink : undefined,
        scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
      if (sourceType.kind === 'list') {
        expect(result.ok).toBe(true)
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
        expect(result.artifact.dinksterGraph?.nodes.loop).toMatchObject({ region: {
          inputs: { $times: 2 }, outputs: { result: { mode: 'flatten', source: { node: 'pass', output: 'result' } } },
        } })
      } else {
        expect(result.ok).toBe(false)
        if (result.ok) throw new Error('Scalar Join unexpectedly compiled')
        expect(result.diagnostics.map((problem) => problem.code)).toContain('dinksterGraph.flattenNonList')
      }
    }
  })
  it('keeps an inlined wired seed fixed without exempting a typed seed beside it', () => {
    const decoded = parseDinksterSchema('Marked', { outputNode: true, body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, seed: true,
        default: 7, widget: { type: 'NUMBER', min: 0, max: 65535, step: 1 } },
      { kind: 'output', id: 'out', type: { kind: 'concrete', types: ['INT'] } },
    ] } as never)
    expect(decoded.diagnostics).toEqual([])
    const marked = decoded.schema!
    const literal: NodeSchema = { ...marked, type: 'Literal', body: marked.body.map((row) => {
      if (row.kind !== 'input') return row
      const { seed: _seed, ...input } = row
      return input
    }) }
    const base = documentWith({ kind: 'repeat', countPort: '$times' })
    const document: WorkflowDocument = { ...base, graphs: { ...base.graphs,
      root: { ...base.graphs.root!, nodes: { n0: { ...base.graphs.root!.nodes.n0!, values: { $times: 2 } } } },
      body: { ...body(), nodes: {
        source: { id: 'source' as never, type: 'Literal', values: { value: 7 } },
        wired: { id: 'wired' as never, type: 'Marked', values: { value: 19 } },
        typed: { id: 'typed' as never, type: 'Marked', values: { value: 7 } },
      }, links: { l0: { id: 'l0' as never, from: { node: 'source' as never, tap: 'value' as never },
        to: { node: 'wired' as never, port: 'value' as never } } }, boundary: boundaryOf([], []) },
    } }
    const result = compile({ document, revision: 1, resolve: (type) => type === 'Marked' ? marked : type === 'Literal' ? literal : undefined,
      scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const entry = result.artifact.dinksterGraph!.nodes.n0!
    if (!('region' in entry)) throw new Error('Expected repeating frame')
    expect(entry.region.body.nodes.wired).toEqual({ nodeType: 'Marked', inputs: { value: 7 }, fixedSeedInputs: ['value'] })
    expect(entry.region.body.nodes.typed).toEqual({ nodeType: 'Marked', inputs: { value: 7 } })
  })

  it('diagnoses only known unequal side-by-side Repeat inputs before running', () => {
    for (const [first, second, binding, mismatch] of [
      [3, 2, undefined, true], [0, 2, 'zip', true], [3, 3, 'zip', false],
      [0, 0, 'zip', false], [undefined, 2, 'zip', false], [3, undefined, 'zip', false],
      [3, 2, 'cross', false], [3, 2, 'broadcast', false],
    ] as const) {
      const document = structuredClone(documentWith({ kind: 'repeat', elementPorts: ['item', 'other'],
        ...(binding === undefined ? {} : { binding }),
      }))
      const root = document.graphs.root!
      ;(root.nodes as Record<string, unknown>).first = { id: 'first', type: 'FirstList', values: {} }
      ;(root.nodes as Record<string, unknown>).second = { id: 'second', type: 'SecondList', values: {} }
      ;(root.links as Record<string, unknown>).wireFirst = { id: 'wireFirst', from: { node: 'first', port: 'out' }, to: { node: 'n0', port: 'item' } }
      ;(root.links as Record<string, unknown>).wireSecond = { id: 'wireSecond', from: { node: 'second', port: 'out' }, to: { node: 'n0', port: 'other' } }
      const resolver = (type: string): NodeSchema | undefined => {
        if (type !== 'FirstList' && type !== 'SecondList') return resolve(type)
        const count = type === 'FirstList' ? first : second
        return { ...producerSchema, type, body: [{ kind: 'output', id: 'out', type: { kind: 'list', element: TYPE },
          ...(count === undefined ? {} : { listCount: count }) }] }
      }
      const solved = solveOccurrenceTypes(document, resolver, 'root', [])!
      expect(solved.listCountOf('n0' as never, 'input', 'item')).toBe(first)
      expect(solved.listCountOf('n0' as never, 'input', 'other')).toBe(second)
      const problems = solved.diagnostics.filter((problem) => problem.code === 'solve.region.unequalCounts')
      expect(problems.length, JSON.stringify({ first, second, binding })).toBe(mismatch ? 1 : 0)
      if (mismatch) {
        expect(problems[0]).toMatchObject({ severity: 'error', anchor: { port: { node: 'n0', port: 'other' } } })
        expect(problems[0]!.message).toContain(String(first))
        expect(problems[0]!.message).toContain(String(second))
      }
      const result = compile({ document, revision: 1, resolve: resolver, scope: { kind: 'full' },
        connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(!mismatch)
      if (!result.ok) expect(result.diagnostics).toContainEqual(expect.objectContaining({
        code: 'solve.region.unequalCounts', anchor: expect.objectContaining({ occurrence: { instancePath: [], node: 'n0' } }),
      }))
    }

    const nested = structuredClone(documentWith({ kind: 'repeat', elementPorts: ['item', 'other'] }))
    const holder = { ...nested.graphs.root!, id: 'holder' as never, boundary: boundaryOf([
      { id: 'first' as never, binds: { kind: 'port', node: 'n0' as never, port: 'item' as never } },
      { id: 'second' as never, binds: { kind: 'port', node: 'n0' as never, port: 'other' as never } },
    ], []) }
    ;(nested.graphs as Record<string, GraphDef>).holder = holder
    ;(nested.graphs as Record<string, GraphDef>).root = {
      id: 'root' as never, name: 'Root', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
        unequal: { id: 'unequal' as never, type: '#holder', values: { first: [1, 2, 3], second: [4, 5] } },
        equal: { id: 'equal' as never, type: '#holder', values: { first: [1, 2], second: [4, 5] } },
        outside: { id: 'outside' as never, type: 'Sink', values: { in: 1 } },
      },
    }
    for (const [owner, mismatch] of [['unequal', true], ['equal', false]] as const) {
      const solved = solveOccurrenceTypes(nested, resolve, 'holder', [owner as never])!
      expect(solved.diagnostics.some((problem) => problem.code === 'solve.region.unequalCounts')).toBe(mismatch)
      const result = compile({ document: nested, revision: 1, resolve: (type) => type === 'Sink' ? sinkSchema : resolve(type),
        scope: { kind: 'partial', targets: [{ instancePath: [owner as never], node: 'n0' as never }] },
        connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(!mismatch)
      if (!result.ok) expect(result.diagnostics).toContainEqual(expect.objectContaining({
        code: 'solve.region.unequalCounts', anchor: expect.objectContaining({ occurrence: { instancePath: [owner], node: 'n0' } }),
      }))
    }
    const outside = compile({ document: nested, revision: 1, resolve: (type) => type === 'Sink' ? sinkSchema : resolve(type),
      scope: { kind: 'partial', targets: [{ instancePath: [], node: 'outside' as never }] },
      connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(outside.ok, JSON.stringify(!outside.ok && outside.diagnostics)).toBe(true)
  })

  it('lowers Repeat counts, feedback and post-round until without changing ordinary input or output names', () => {
    for (const [count, until, valid] of [
      [undefined, false, true], [3, true, true], [0, false, true], [0, true, false],
      [-1, false, false], [1.5, false, false], ['9007199254740993', false, true],
    ] as const) {
      const document = structuredClone(documentWith({ kind: 'repeat', countPort: '$times',
        statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } },
        ...(until ? { untilOutput: 'continue' } : {}),
      }))
      ;(document.graphs.root!.nodes.n0 as { values: Record<string, Json> }).values = {
        item: 5, state: 7, other: 11, ...(count === undefined ? {} : { $times: count }),
      }
      expect(codes(document)).toEqual([])
      const schema = documentNodeResolver(document, resolve)('root', document.graphs.root!.nodes.n0!)!
      expect(schema.body[0]).toMatchObject({ id: '$times', displayName: until ? 'at most' : 'times',
        type: INTEGER, widget: { widgetType: 'INT', default: 2, options: { min: 0, step: 1 } } })
      expect(schema.body.find((row) => rowId(row) === 'item')).not.toHaveProperty('displayName', 'Capture')
      const result = compile({ document, revision: 1, resolve, scope: { kind: 'full' },
        connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions', 'decimalInt'] })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(valid)
      if (!result.ok) continue
      const entry = result.artifact.dinksterGraph!.nodes.n0!
      expect(entry).toMatchObject({ region: { kind: 'repeat', countPort: '$times',
        inputs: { $times: typeof count === 'string' ? { $int: count } : count ?? 2, item: 5, state: 7, other: 11 },
        outputs: { state: { mode: 'state', source: { node: 'n0', output: 'out_state' } } },
      } })
      if ('region' in entry) {
        expect(entry.region.untilSource).toEqual(until ? { node: 'n0', output: 'out_continue' } : undefined)
        expect(entry.region.outputs.continue === undefined).toBe(until)
      }
    }
    const wired = structuredClone(documentWith({ kind: 'repeat', countPort: '$times', untilOutput: 'continue' }))
    ;(wired.graphs.root!.nodes.n0 as { values: Record<string, Json> }).values = { item: 5, state: 7, other: 11 }
    ;(wired.graphs.root!.nodes as Record<string, unknown>).count = { id: 'count', type: 'Producer', values: {} }
    ;(wired.graphs.root!.links as Record<string, unknown>).count = {
      id: 'count', from: { node: 'count', port: 'value' }, to: { node: 'n0', port: '$times' },
    }
    const result = compile({ document: wired, revision: 1,
      resolve: (type) => type === 'Producer' ? { ...producerSchema, body: [{ kind: 'output', id: 'value', type: INTEGER }] } : resolve(type),
      scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.dinksterGraph!.nodes.n0).toMatchObject({ region: {
      countPort: '$times', inputs: { $times: { $link: { node: 'count', output: 'value' } } },
      untilSource: { node: 'n0', output: 'out_continue' },
    } })

    const each = compile({ document: documentWith({ kind: 'repeat', elementPorts: ['item'], untilOutput: 'continue' }),
      revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(each.ok, JSON.stringify(!each.ok && each.diagnostics)).toBe(true)
    if (each.ok) expect(each.artifact.dinksterGraph!.nodes.n0).toMatchObject({ region: {
      kind: 'repeat', elementPorts: ['item'], untilSource: { node: 'n0', output: 'out_continue' },
    } })
  })

  it.each(['active', 'muted', 'bypassed'] as const)('requires executable sinks when the only sink is %s', (mode) => {
    for (const placement of ['direct', 'nested', 'disabled-ancestor'] as const) {
      const nested = placement !== 'direct'
      const document = structuredClone(documentWith({ kind: 'repeat', elementPorts: ['item'] })) as WorkflowDocument
      const sinkBody: GraphDef = {
        ...body(),
        nodes: { save: { id: 'save' as never, type: 'Sink', mode: placement === 'disabled-ancestor' ? 'active' : mode, values: {} } },
        boundary: boundaryOf([{ id: 'item' as never, binds: { kind: 'port', node: 'save' as never, port: 'in' as never } }], []),
      }
      ;(document.graphs as Record<string, GraphDef>).body = nested ? {
        ...sinkBody,
        nodes: { inner: { id: 'inner' as never, type: '#inner', mode: placement === 'disabled-ancestor' ? mode : 'active', values: {} } },
        boundary: boundaryOf([{ id: 'item' as never, binds: { kind: 'port', node: 'inner' as never, port: 'item' as never } }], []),
      } : sinkBody
      if (nested) (document.graphs as Record<string, GraphDef>).inner = { ...sinkBody, id: 'inner' as never }
      ;(document.graphs.root!.nodes.n0 as { values: Record<string, Json> }).values = { item: [3, 11] }
      const schema = (type: string) => type === 'Sink' ? sinkSchema : resolve(type)
      const result = compile({ document, revision: 1, resolve: schema, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(mode === 'active')
      if (mode !== 'active') {
        const resolveOccurrence = documentNodeResolver(document, schema)
        const derived = deriveBoundarySchema(document.graphs.body!, schema, document.graphs.root!.nodes.n0!.region, (node) => resolveOccurrence('body', node))
        expect(derived.diagnostics.map((d) => d.code)).toContain('doc.region.outputRequired')
      }
    }
  })

  it('runs a Primitive inside the body, so each element gets its own value', () => {
    const primitiveSchema: NodeSchema = {
      type: 'Primitive', displayName: 'Primitive', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'value', type: TYPE, optional: false, widget: { widgetType: 'FLOAT', options: {}, default: 0 } },
        { kind: 'output', id: 'FLOAT', type: TYPE, knownValue: { input: 'value' } },
      ],
    }
    const document = structuredClone(documentWith({ kind: 'repeat', elementPorts: ['item'] })) as WorkflowDocument
    ;(document.graphs as Record<string, GraphDef>).body = {
      ...body(),
      nodes: {
        p: { id: 'p' as never, type: 'Primitive', values: { value: 42 } },
        save: { id: 'save' as never, type: 'Sink', values: {} },
      },
      links: { l0: { id: 'l0' as never, from: { node: 'p' as never, port: 'FLOAT' as never }, to: { node: 'save' as never, port: 'in' as never } } },
      boundary: boundaryOf([{ id: 'item' as never, binds: { kind: 'port', node: 'p' as never, port: 'value' as never } }], []),
    }
    ;(document.graphs.root!.nodes.n0 as { values: Record<string, Json> }).values = { item: [3, 11] }
    const schema = (type: string) => type === 'Sink' ? sinkSchema : type === 'Primitive' ? primitiveSchema : resolve(type)
    const result = compile({ document, revision: 1, resolve: schema, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const nodes = (result.artifact.dinksterGraph!.nodes.n0 as { region: { body: { nodes: Record<string, { inputs: Record<string, unknown> }> } } }).region.body.nodes
    expect(nodes.p!.inputs.value).toEqual({ $link: { node: '$region', output: 'item' } })
    expect(nodes.save!.inputs.in).toEqual({ $link: { node: 'p', output: 'FLOAT' } })
  })

  it.each([false, true])('wires Until on one Repeat use without changing a shared body (each item: %s)', (each) => {
    const document = structuredClone(documentWith(each
      ? { kind: 'repeat', elementPorts: ['item'] } : { kind: 'repeat', countPort: '$times' }))
    ;(document.graphs as Record<string, GraphDef>).body = { ...document.graphs.body!, boundary: boundaryOf(
      boundaryItems(document.graphs.body!.boundary, 'inputs'),
      boundaryItems(document.graphs.body!.boundary, 'outputs').filter((item) => item.id !== 'continue'),
    ) }
    ;(document.graphs.root!.nodes.n0 as { values: Record<string, Json> }).values = {
      item: each ? [5, 13] : 5, state: 7, other: 11, $times: 3,
    }
    ;(document.graphs.root!.nodes as Record<string, unknown>).other = {
      ...document.graphs.root!.nodes.n0, id: 'other',
    }
    ;(document.graphs.body!.nodes as Record<string, unknown>).next = {
      id: 'next', type: 'Body', values: { in_item: 17, in_state: 19, in_other: 23 },
    }
    const owner = { instancePath: [], node: 'n0' as never }
    const session = createLocalSession(document, coreCommandRegistry(), { schemaResolverFor: () => resolve })
    const connect = planOccurrenceLinkCommand(session.doc, resolve, {
      command: 'occurrence.link.connect', owner, bodyGraph: 'body',
      from: { kind: 'body', endpoint: { node: 'n0' as never, port: 'out_continue' as never } },
      to: { kind: 'body', endpoint: { node: '$region' as never, port: 'until' as never } },
    })
    expect(connect).toBeDefined()
    if (!connect) return
    const outcome = session.dispatch(connect.invocation)
    expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
    expect(session.doc.graphs.body).toEqual(document.graphs.body)
    expect(session.doc.graphs.root!.nodes.other).toEqual(document.graphs.root!.nodes.other)
    const reopened = loadDocument(JSON.parse(JSON.stringify(session.doc)))
    expect(reopened.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
    const run = (doc: WorkflowDocument) => compile({ document: doc, revision: 1, resolve, scope: { kind: 'full' },
      connection: asConnectionId('until'), schemaHash: 'until', graphFeatures: ['regions'] })
    const result = run(reopened.document!)
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.dinksterGraph!.nodes.n0).toMatchObject({ region: {
      untilSource: { node: 'n0', output: 'out_continue' },
    } })
    expect(result.artifact.dinksterGraph!.nodes.other).toHaveProperty('region')
    expect(result.artifact.dinksterGraph!.nodes.other).not.toHaveProperty('region.untilSource')
    const beforeBends = semanticHashOf(session.doc)
    expect(session.dispatch({ command: 'occurrence.reroute.insert', params: {
      owner, linkId: 'l0', position: { x: 321, y: 87 },
    } }).ok).toBe(true)
    const bend = Object.keys(session.doc.occurrenceTopologies!.n0!.reroutes!)[0]!
    expect(session.doc.graphs.body).toEqual(document.graphs.body)
    expect(session.doc.occurrenceTopologies!.other).toBeUndefined()
    expect(semanticHashOf(session.doc)).toBe(beforeBends)
    const bendDriver = Object.values(session.doc.occurrenceTopologies!.n0!.links).find((link) =>
      link.to.kind === 'body' && 'reroute' in link.to.endpoint)!
    expect(planOccurrenceLinkCommand(session.doc, resolve, {
      command: 'occurrence.link.rewireSource', owner, bodyGraph: 'body',
      links: [{ kind: 'occurrence', owner, linkId: bendDriver.id }],
      from: { kind: 'boundary', occurrence: owner, address: { port: 'result' as never },
        route: [{ graph: 'body' as never, boundaryId: 'result',
          binding: { kind: 'port', node: 'n0' as never, port: 'out_state' as never } }] },
    })).toBeUndefined()
    const bent = run(loadDocument(JSON.parse(JSON.stringify(session.doc))).document!)
    expect(bent.ok, JSON.stringify(!bent.ok && bent.diagnostics)).toBe(true)
    if (bent.ok) expect(bent.artifact.dinksterGraph).toEqual(result.artifact.dinksterGraph)
    const exposed = createLocalSession(session.doc, coreCommandRegistry(), { schemaResolverFor: () => resolve })
    const exposure = exposed.dispatch({ command: 'boundary.addItem', params: {
      graphId: 'body', side: 'outputs', node: 'n0', port: 'out_continue', viaReroute: bend,
      occurrenceOwner: owner, itemId: 'stop',
    } })
    expect(exposure.ok, JSON.stringify(exposure.diagnostics)).toBe(true)
    const sharedBend = boundaryItems(exposed.doc.graphs.body!.boundary, 'outputs').find((item) => item.id === 'stop')!.binds.viaReroute!
    expect(exposed.doc.view.graphs.body!.reroutes![sharedBend]!.position).toEqual({ x: 321, y: 87 })
    expect(exposed.doc.occurrenceTopologies!.n0!.reroutes![bend]).toBeUndefined()
    const exposedRun = run(exposed.doc)
    expect(exposedRun.ok, JSON.stringify(!exposedRun.ok && exposedRun.diagnostics)).toBe(true)
    if (exposedRun.ok) expect(exposedRun.artifact.dinksterGraph!.nodes.n0).toMatchObject({ region: {
      untilSource: { node: 'n0', output: 'out_continue' },
    } })
    expect(exposed.dispatch({ command: 'boundary.unbind', params: {
      graphId: 'body', side: 'outputs', itemId: 'stop', removeItem: true,
    } }).ok).toBe(true)
    expect(exposed.doc.graphs.body!.reroutes[sharedBend]).toBeDefined()
    const disconnectedExport = createLocalSession(exposed.doc, coreCommandRegistry(), { schemaResolverFor: () => resolve })
    const removeUntil = planOccurrenceLinkCommand(disconnectedExport.doc, resolve, {
      command: 'occurrence.link.disconnect', owner, bodyGraph: 'body',
      link: { kind: 'occurrence', owner, linkId: 'l0' as never },
    })!
    expect(disconnectedExport.dispatch(removeUntil.invocation).ok).toBe(true)
    expect(disconnectedExport.doc.graphs.body!.reroutes[sharedBend]).toBeUndefined()
    expect(disconnectedExport.undo()).toBe(true)
    expect(disconnectedExport.doc).toEqual(exposed.doc)
    expect(exposed.dispatch({ command: 'reroute.remove', params: { graphId: 'body', rerouteIds: [sharedBend] } }).ok).toBe(true)
    const dissolvedExport = run(exposed.doc)
    expect(dissolvedExport.ok, JSON.stringify(!dissolvedExport.ok && dissolvedExport.diagnostics)).toBe(true)
    if (dissolvedExport.ok) expect(dissolvedExport.artifact.dinksterGraph).toEqual(result.artifact.dinksterGraph)
    expect(exposed.undo()).toBe(true)
    expect(exposed.undo()).toBe(true)
    const beforeSourceDelete = exposed.doc
    expect(exposed.dispatch({ command: 'node.remove', params: { graphId: 'body', nodeIds: ['n0'] } }).ok).toBe(true)
    expect(exposed.doc.graphs.body!.reroutes[sharedBend]).toBeUndefined()
    expect(exposed.doc.occurrenceTopologies!.n0!.links).toEqual({})
    expect(exposed.undo()).toBe(true)
    expect(exposed.doc).toEqual(beforeSourceDelete)
    expect(exposed.undo()).toBe(true)
    expect(exposed.doc.occurrenceTopologies).toEqual(session.doc.occurrenceTopologies)
    expect(exposed.doc.view).toEqual(session.doc.view)
    const { nextOrdinal: _allocated, ...restoredBody } = exposed.doc.graphs.body!
    const { nextOrdinal: _original, ...originalBody } = session.doc.graphs.body!
    expect(restoredBody).toEqual(originalBody)
    const localized = createLocalSession(session.doc, coreCommandRegistry(), { schemaResolverFor: () => resolve })
    expect(localized.dispatch({ command: 'occurrence.localize', params: {
      graphId: 'body', instancePath: ['n0'], materializeBodyLinks: true,
    } }).ok).toBe(true)
    expect(localized.doc.occurrenceTopologies!.n0!.reroutes).toEqual(session.doc.occurrenceTopologies!.n0!.reroutes)
    expect(localized.doc.view.occurrenceReroutes).toEqual(session.doc.view.occurrenceReroutes)
    const localizedRun = run(localized.doc)
    expect(localizedRun.ok, JSON.stringify(!localizedRun.ok && localizedRun.diagnostics)).toBe(true)
    if (localizedRun.ok) expect(localizedRun.artifact.dinksterGraph).toEqual(result.artifact.dinksterGraph)
    expect(session.dispatch({ command: 'occurrence.reroute.move', params: {
      owner, positions: { [bend]: { x: 444, y: 222 } },
    } }).ok).toBe(true)
    expect(session.doc.view.occurrenceReroutes!.n0![bend]!.position).toEqual({ x: 444, y: 222 })
    expect(session.undo()).toBe(true)
    expect(session.doc.view.occurrenceReroutes!.n0![bend]!.position).toEqual({ x: 321, y: 87 })
    expect(session.dispatch({ command: 'occurrence.reroute.remove', params: { owner, rerouteIds: [bend] } }).ok).toBe(true)
    const dissolved = run(session.doc)
    expect(dissolved.ok, JSON.stringify(!dissolved.ok && dissolved.diagnostics)).toBe(true)
    if (dissolved.ok) expect(dissolved.artifact.dinksterGraph).toEqual(result.artifact.dinksterGraph)
    expect(session.undo()).toBe(true)
    expect(session.doc.occurrenceTopologies!.n0!.reroutes![bend]).toBeDefined()
    expect(session.undo()).toBe(true)
    const rewire = planOccurrenceLinkCommand(session.doc, resolve, {
      command: 'occurrence.link.rewireSource', owner, bodyGraph: 'body',
      links: [{ kind: 'occurrence', owner, linkId: 'l0' as never }],
      from: { kind: 'body', endpoint: { node: 'next' as never, port: 'out_continue' as never } },
    })
    expect(rewire).toBeDefined()
    if (!rewire) return
    expect(session.dispatch(rewire.invocation).ok).toBe(true)
    const rewired = run(session.doc)
    expect(rewired.ok, JSON.stringify(!rewired.ok && rewired.diagnostics)).toBe(true)
    if (rewired.ok) expect(rewired.artifact.dinksterGraph!.nodes.n0).toMatchObject({ region: {
      untilSource: { node: 'next', output: 'out_continue' },
    } })
    expect(session.undo()).toBe(true)
    const outside = { kind: 'boundary' as const, occurrence: owner, address: { port: 'result' as never },
      route: [{ graph: 'body' as never, boundaryId: 'result' as never,
        binding: { kind: 'port' as const, node: 'n0' as never, port: 'out_state' as never } }] }
    expect(planOccurrenceLinkCommand(session.doc, resolve, {
      command: 'occurrence.link.rewireSource', owner, bodyGraph: 'body',
      links: [{ kind: 'occurrence', owner, linkId: 'l0' as never }], from: outside,
    })).toBeUndefined()
    const invalidOutside = structuredClone(session.doc)
    ;(invalidOutside.occurrenceTopologies!.n0!.links.l0 as { from: unknown }).from = outside
    const invalid = run(invalidOutside)
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.diagnostics).toContainEqual(expect.objectContaining({ code: 'occurrence.topology.regionUntil' }))
    const dualStop = structuredClone(session.doc)
    ;(dualStop.graphs.root!.nodes.n0!.region as { untilOutput?: string }).untilOutput = 'result'
    const duplicate = run(dualStop)
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) expect(duplicate.diagnostics).toContainEqual(expect.objectContaining({ code: 'occurrence.topology.regionUntil' }))
    if (!each) {
      expect(documentNodeResolver(session.doc, resolve)('root', session.doc.graphs.root!.nodes.n0!)!.body[0])
        .toMatchObject({ displayName: 'at most' })
      const zero = structuredClone(session.doc)
      ;(zero.graphs.root!.nodes.n0!.values as Record<string, Json>).$times = 0
      expect(run(zero).ok).toBe(false)
    }
    const wrong = structuredClone(session.doc)
    ;(wrong.occurrenceTopologies!.n0!.links.l0!.from as { endpoint: unknown }).endpoint = { node: 'n0', port: 'out_item' }
    expect(run(wrong).ok).toBe(false)
    const disconnect = planOccurrenceLinkCommand(session.doc, resolve, {
      command: 'occurrence.link.disconnect', owner, bodyGraph: 'body',
      link: { kind: 'occurrence', owner, linkId: 'l0' as never },
    })
    expect(disconnect).toBeDefined()
    if (!disconnect) return
    expect(session.dispatch(disconnect.invocation).ok).toBe(true)
    const disconnected = run(session.doc)
    expect(disconnected.ok, JSON.stringify(!disconnected.ok && disconnected.diagnostics)).toBe(true)
    if (disconnected.ok) expect(disconnected.artifact.dinksterGraph!.nodes.n0).not.toHaveProperty('region.untilSource')
    expect(session.undo()).toBe(true)
    expect(session.dispatch({ command: 'region.setRepeat', params: { graphId: 'root', nodeId: 'n0', enabled: false } }).ok).toBe(true)
    expect(session.doc.occurrenceTopologies!.n0!.links).toEqual({})
    expect(session.doc.graphs.body).toEqual(document.graphs.body)
  })

  it('keeps bypassed boundary inputs body-local through ordinary outputs and downstream taps', () => {
    const pass: NodeSchema = {
      type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'value', type: INTEGER, optional: false, widget: { widgetType: 'INT', options: {}, default: 13 } },
        { kind: 'output', id: 'out0', type: INTEGER },
      ],
    }
    const list: NodeSchema = {
      ...pass, type: 'ListSource',
      body: [{ kind: 'output', id: 'out0', type: { kind: 'list', element: INTEGER } }],
    }
    const document = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    ;(document.graphs as Record<string, GraphDef>).body = {
      ...body(),
      nodes: {
        source: { id: 'source' as never, type: 'Pass', mode: 'bypassed', values: { value: 43 } },
        receiver: { id: 'receiver' as never, type: 'Pass', values: { value: 5 } },
        plain: { id: 'plain' as never, type: 'Pass', values: { value: 101 } },
      },
      links: {
        a: { id: 'a' as never, from: { node: 'source' as never, port: 'out0' as never }, to: { node: 'receiver' as never, port: 'value' as never } },
        b: { id: 'b' as never, from: { node: 'receiver' as never, tap: 'value' as never }, to: { node: 'plain' as never, port: 'value' as never } },
      },
      boundary: boundaryOf(
        [{ id: 'item' as never, binds: { kind: 'port', node: 'source' as never, port: 'value' as never } }],
        [{ id: 'result' as never, binds: { kind: 'port', node: 'plain' as never, port: 'out0' as never } }],
      ),
    }
    ;(document.graphs.root!.nodes as Record<string, unknown>).up = { id: 'up', type: 'ListSource', values: {} }
    ;(document.graphs.root!.links as Record<string, unknown>).feed = {
      id: 'feed', from: { node: 'up', port: 'out0' }, to: { node: 'n0', port: 'item' },
    }
    const result = compile({
      document, revision: 1, resolve: (type) => type === 'Pass' ? pass : type === 'ListSource' ? list : undefined,
      scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.dinksterGraph).toMatchObject({ nodes: {
      n0: { region: {
        inputs: { item: { $link: { node: 'up', output: 'out0' } } },
        body: { nodes: {
          receiver: { inputs: { value: { $link: { node: '$region', output: 'item' } } } },
          plain: { inputs: { value: { $link: { node: '$region', output: 'item' } } } },
        } },
      } },
    } })
  })

  it('authors the implicit immediate iteration index without a boundary port', () => {
    const document = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    ;(document.graphs.body!.nodes as Record<string, unknown>).indexSink = { id: 'indexSink', type: 'IndexSink', values: {} }
    ;(document.graphs.body!.nodes as Record<string, unknown>).indexTwin = { id: 'indexTwin', type: 'IndexSink', values: { index: 9 } }
    const schema = (type: string) => type === 'IndexSink' ? indexSinkSchema : resolve(type)
    const owner = { instancePath: [], node: 'n0' as never }
    const planned = planOccurrenceLinkCommand(document, schema, {
      command: 'occurrence.link.connect',
      owner,
      bodyGraph: 'body',
      from: { kind: 'body', endpoint: { node: '$region' as never, port: 'index' as never } },
      to: { kind: 'body', endpoint: { node: 'indexSink' as never, port: 'index' as never } },
    })
    expect(planned).toBeDefined()
    if (!planned) return
    const session = createLocalSession(document, coreCommandRegistry(), { schemaResolverFor: () => schema })
    const outcome = session.dispatch(planned.invocation)
    expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
    expect(boundaryItems(session.doc.graphs.body!.boundary, 'inputs').map((item) => item.id)).toEqual(['item', 'state', 'other'])
    expect(session.doc.occurrenceTopologies?.n0?.links.l0).toEqual(expect.objectContaining({
      from: { kind: 'body', endpoint: { node: '$region', port: 'index' } },
      to: { kind: 'body', endpoint: { node: 'indexSink', port: 'index' } },
    }))
    expect(session.undo()).toBe(true)
    expect(session.doc.occurrenceTopologies?.n0?.links.l0).toBeUndefined()
    expect(session.redo()).toBe(true)
    const reopened = loadDocument(JSON.parse(JSON.stringify(session.doc)))
    expect(reopened.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
    expect(reopened.document?.occurrenceTopologies?.n0?.links.l0?.from).toEqual({
      kind: 'body', endpoint: { node: '$region', port: 'index' },
    })

    const result = compile({
      document: reopened.document!,
      revision: 1,
      resolve: schema,
      scope: { kind: 'full' },
      connection: asConnectionId('index'),
      schemaHash: 'index',
      graphFeatures: ['regions'],
    })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const region = result.artifact.dinksterGraph!.nodes.n0 as { region: { body: { nodes: Record<string, { inputs: Record<string, unknown> }> } } }
    expect(region.region.body.nodes.indexSink!.inputs.index).toEqual({ $link: { node: '$region', output: 'index' } })

    expect(session.dispatch({ command: 'region.setRepeat', params: { graphId: 'root', nodeId: 'n0', enabled: false } }).ok).toBe(true)
    const plainRun = compile({
      document: session.doc, revision: 2, resolve: schema, scope: { kind: 'full' },
      connection: asConnectionId('index'), schemaHash: 'index', graphFeatures: ['regions'],
    })
    expect(plainRun.ok, JSON.stringify(!plainRun.ok && plainRun.diagnostics)).toBe(true)
    if (!plainRun.ok) return
    expect((plainRun.artifact.dinksterGraph!.nodes['n0.indexSink'] as DinksterNodeEntryWire).inputs.index).toEqual({ $typed: { type: 'INT', value: 0 } })
    expect(session.undo()).toBe(true)
    expect(session.doc).toEqual(reopened.document)
    const hash = semanticHashOf(session.doc)
    for (let index = 0; index < 2; index++) expect(session.dispatch({ command: 'occurrence.reroute.insert', params: {
      owner, linkId: 'l0', position: { x: 200 + index * 100, y: 200 + index * 50 },
    } }).ok).toBe(true)
    expect(semanticHashOf(session.doc)).toBe(hash)
    const bent = compile({ document: session.doc, revision: 1, resolve: schema, scope: { kind: 'full' },
      connection: asConnectionId('index'), schemaHash: 'index', graphFeatures: ['regions'] })
    expect(bent.ok, JSON.stringify(!bent.ok && bent.diagnostics)).toBe(true)
    if (bent.ok) expect(bent.artifact.dinksterGraph).toEqual(result.artifact.dinksterGraph)
    const ids = Object.keys(session.doc.occurrenceTopologies!.n0!.reroutes!)
    const localized = createLocalSession(session.doc, coreCommandRegistry(), { schemaResolverFor: () => schema })
    expect(localized.dispatch({ command: 'occurrence.localize', params: {
      graphId: 'body', instancePath: ['n0'], materializeBodyLinks: true,
    } }).ok).toBe(true)
    expect(localized.doc.occurrenceTopologies!.n0!.reroutes).toEqual(session.doc.occurrenceTopologies!.n0!.reroutes)
    expect(localized.doc.view.occurrenceReroutes).toEqual(session.doc.view.occurrenceReroutes)
    const localizedRun = compile({ document: localized.doc, revision: 1, resolve: schema, scope: { kind: 'full' },
      connection: asConnectionId('index'), schemaHash: 'index', graphFeatures: ['regions'] })
    expect(localizedRun.ok, JSON.stringify(!localizedRun.ok && localizedRun.diagnostics)).toBe(true)
    if (localizedRun.ok) expect(localizedRun.artifact.dinksterGraph).toEqual(result.artifact.dinksterGraph)
    const fanOut = planOccurrenceLinkCommand(session.doc, schema, { command: 'occurrence.link.connect', owner, bodyGraph: 'body',
      from: { kind: 'body', endpoint: { reroute: ids[0] as never } },
      to: { kind: 'body', endpoint: { node: 'indexTwin' as never, port: 'index' as never } } })
    expect(fanOut).toBeDefined()
    expect(session.dispatch(fanOut!.invocation).ok).toBe(true)
    const branched = compile({ document: session.doc, revision: 1, resolve: schema, scope: { kind: 'full' },
      connection: asConnectionId('index'), schemaHash: 'index', graphFeatures: ['regions'] })
    expect(branched.ok, JSON.stringify(!branched.ok && branched.diagnostics)).toBe(true)
    if (branched.ok) expect(branched.artifact.dinksterGraph!.nodes.n0).toMatchObject({ region: { body: { nodes: {
      indexSink: { inputs: { index: { $link: { node: '$region', output: 'index' } } } },
      indexTwin: { inputs: { index: { $link: { node: '$region', output: 'index' } } } },
    } } } })
    expect(session.undo()).toBe(true)
    const disconnect = planOccurrenceLinkCommand(session.doc, schema, { command: 'occurrence.link.disconnect',
      owner, bodyGraph: 'body', link: { kind: 'occurrence', owner, linkId: 'l0' as never } })!
    expect(session.dispatch(disconnect.invocation).ok).toBe(true)
    expect(session.doc.occurrenceTopologies!.n0!.reroutes).toEqual({})
    expect(session.doc.occurrenceTopologies!.n0!.links).toEqual({})
    expect(session.doc.view.occurrenceReroutes!.n0).toEqual({})
    expect(session.undo()).toBe(true)
    expect(new Set(Object.keys(session.doc.occurrenceTopologies!.n0!.reroutes!))).toEqual(new Set(ids))

    expect(planOccurrenceLinkCommand(document, schema, {
      command: 'occurrence.link.connect', owner, bodyGraph: 'body',
      from: { kind: 'body', endpoint: { node: '$region' as never, port: 'unknown' as never } },
      to: { kind: 'body', endpoint: { node: 'indexSink' as never, port: 'index' as never } },
    })).toBeUndefined()
  })

  it('moves a body choice key into the native stored-choice map', () => {
    const comboSchema: NodeSchema = {
      type: 'ComboBody', displayName: 'Combo body', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'item', type: TYPE, optional: false },
        {
          kind: 'choice', id: 'mode', required: true, shared: [],
          options: [{ key: 'scale', rows: [{
            kind: 'input', id: 'amount', type: TYPE, optional: true,
            widget: { widgetType: 'NUMBER', default: 1, options: {} },
          }] }],
        },
        { kind: 'output', id: 'out', type: TYPE },
      ],
    }
    const base = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    const document: WorkflowDocument = {
      ...base,
      graphs: {
        ...base.graphs,
        body: {
          ...base.graphs.body!,
          nodes: { n0: {
            id: 'n0' as never,
            type: 'ComboBody',
            values: { 'mode.amount': 2 },
            dynamic: { mode: { selected: 'scale' } },
          } },
          boundary: boundaryOf(
            [{ id: 'item' as never, binds: { kind: 'port', node: 'n0' as never, port: 'item' as never } }],
            [{ id: 'items' as never, binds: { kind: 'port', node: 'n0' as never, port: 'out' as never } }],
          ),
        },
        root: {
          ...base.graphs.root!,
          nodes: { n0: { ...base.graphs.root!.nodes.n0!, values: { item: [] } } },
        },
      },
    }
    const result = compile({
      document,
      revision: 1,
      resolve: (type) => type === 'ComboBody' ? comboSchema : undefined,
      scope: { kind: 'full' },
      connection: asConnectionId('test'),
      schemaHash: 'test',
      graphFeatures: ['regions'],
    })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['n0.n0']).toEqual({
      class_type: 'ComboBody',
      outputIds: ['out'],
      inputs: {
        item: { $link: { node: '$region', output: 'item' } },
        'mode.amount': 2,
      },
      slotVariants: { mode: 'scale' },
    })
    expect((result.artifact.dinksterGraph!.nodes.n0 as { region: { body: { nodes: Record<string, unknown> } } })
      .region.body.nodes.n0).toEqual({
      nodeType: 'ComboBody',
      inputs: {
        item: { $link: { node: '$region', output: 'item' } },
        'mode.amount': 2,
      },
      slotVariants: { mode: 'scale' },
    })

    const missing = structuredClone(document) as WorkflowDocument
    delete (missing.graphs.body!.nodes.n0 as { dynamic?: unknown }).dynamic
    const refused = compile({
      document: missing,
      revision: 1,
      resolve: (type) => type === 'ComboBody' ? comboSchema : undefined,
      scope: { kind: 'full' },
      connection: asConnectionId('test'),
      schemaHash: 'test',
      graphFeatures: ['regions'],
    })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.diagnostics.map((diagnostic) => diagnostic.code)).toContain('prompt.missing_dynamic_choice')
    }
  })

  it('uses flattened output ids in native body links across static outputs and count groups', () => {
    const document = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    Object.assign(document.graphs.body!.nodes, {
      source: { id: 'source', type: 'CountMultiSplitter', values: { count: 2 } },
      before: { id: 'before', type: 'Sink', values: {} },
      image: { id: 'image', type: 'Sink', values: {} },
      after: { id: 'after', type: 'Sink', values: {} },
      mask: { id: 'mask', type: 'Sink', values: {} },
    })
    Object.assign(document.graphs.body!.links, {
      before: { id: 'before', from: { node: 'source', port: 'before' }, to: { node: 'before', port: 'in' } },
      image: { id: 'image', from: { node: 'source', port: 'images.1' }, to: { node: 'image', port: 'in' } },
      after: { id: 'after', from: { node: 'source', port: 'after' }, to: { node: 'after', port: 'in' } },
      mask: { id: 'mask', from: { node: 'source', port: 'masks.0' }, to: { node: 'mask', port: 'in' } },
    })
    const result = compile({
      document,
      revision: 1,
      resolve: (type) => type === 'CountMultiSplitter'
        ? countMultiSplitterSchema
        : type === 'Sink'
          ? sinkSchema
          : resolve(type),
      scope: { kind: 'full' },
      connection: asConnectionId('test'),
      schemaHash: 'test',
      graphFeatures: ['regions'],
    })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const nodes = (result.artifact.dinksterGraph!.nodes.n0 as { region: { body: { nodes: Record<string, unknown> } } }).region.body.nodes
    expect(nodes.source).toEqual({ nodeType: 'CountMultiSplitter', inputs: { count: 2 },
      outputMembers: { images: ['0', '1'], masks: ['0', '1'] },
    })
    expect(nodes.before).toEqual(expect.objectContaining({
      inputs: { in: { $link: { node: 'source', output: 'before' } } },
    }))
    expect(nodes.image).toEqual(expect.objectContaining({
      inputs: { in: { $link: { node: 'source', output: 'images.1' } } },
    }))
    expect(nodes.after).toEqual(expect.objectContaining({
      inputs: { in: { $link: { node: 'source', output: 'after' } } },
    }))
    expect(nodes.mask).toEqual(expect.objectContaining({
      inputs: { in: { $link: { node: 'source', output: 'masks.0' } } },
    }))
  })

  it('lowers a Repeat occurrence to one native region entry with body-local links', () => {
    const exact = compile({
      document: documentWith({ kind: 'repeat', elementPorts: ['item'] }),
      revision: 1,
      resolve,
      scope: { kind: 'full' },
      connection: asConnectionId('test'),
      schemaHash: 'test',
      graphFeatures: ['regions'],
    })
    expect(exact.ok).toBe(true)
    if (!exact.ok) throw new Error('region compile unexpectedly failed')
    expect(exact.artifact.dinksterGraph).toEqual({
      nodes: {
        n0: {
          region: {
            kind: 'repeat',
            ports: {
              item: { kind: 'concrete', types: ['FLOAT'] },
              state: { kind: 'concrete', types: ['FLOAT'] },
              other: { kind: 'concrete', types: ['FLOAT'] },
            },
            elementPorts: ['item'],
            inputs: { item: [], state: 0, other: 0 },
            body: {
              nodes: {
                n0: {
                  nodeType: 'Body',
                  inputs: {
                    in_item: { $link: { node: '$region', output: 'item' } },
                    in_state: { $link: { node: '$region', output: 'state' } },
                    in_other: { $link: { node: '$region', output: 'other' } },
                  },
                },
              },
            },
            outputs: {
              items: { source: { node: 'n0', output: 'out_item' } },
              result: { source: { node: 'n0', output: 'out_state' } },
              others: { source: { node: 'n0', output: 'out_other' } },
              continue: { source: { node: 'n0', output: 'out_continue' } },
            },
          },
        },
      },
    })
  })

  it('lowers compact explicitly while keeping gather omitted', () => {
    const document = documentWith({
      kind: 'repeat', elementPorts: ['item'], outputRoles: { items: { kind: 'compact' } },
    })
    const exact = compile({
      document, revision: 1, resolve, scope: { kind: 'full' },
      connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    expect(exact.ok).toBe(true)
    if (!exact.ok) throw new Error('compact region compile unexpectedly failed')
    const outputs = (exact.artifact.dinksterGraph!.nodes.n0 as { region: { outputs: Record<string, unknown> } }).region.outputs
    expect(outputs).toMatchObject({
      items: { source: { node: 'n0', output: 'out_item' }, mode: 'compact' },
      others: { source: { node: 'n0', output: 'out_other' } },
    })
  })

  it('refuses backend admission type failures at authored occurrences', () => {
    const compileWithBodySchema = (schema: NodeSchema, document = documentWith({
      kind: 'repeat',
      elementPorts: ['item'],
    })) => compile({
      document,
      revision: 1,
      resolve: (type) => type === 'Body' ? schema : type === 'Producer' ? producerSchema : undefined,
      scope: { kind: 'full' },
      connection: asConnectionId('test'),
      schemaHash: 'test',
      graphFeatures: ['regions', 'typedLiteral'],
    })

    const nonConcreteOutput: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => item.kind === 'output' && item.id === 'out_item'
        ? { ...item, type: { kind: 'variable' as const, templateId: 'T' } }
        : item),
    }
    const gather = compileWithBodySchema(nonConcreteOutput)
    expect(gather.ok).toBe(false)
    if (!gather.ok) expect(gather.diagnostics).toContainEqual(expect.objectContaining({
      code: 'dinksterGraph.gatherNonConcrete',
      data: { nodeId: 'n0', inputId: 'items' },
      anchor: expect.objectContaining({ occurrence: { instancePath: [], node: 'n0' } }),
    }))

    const nonConcreteInput: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => item.kind === 'input' && item.id === 'in_other'
        ? { ...item, type: { kind: 'wildcard' as const } }
        : item),
    }
    const literal = compileWithBodySchema(nonConcreteInput)
    expect(literal.ok).toBe(false)
    if (!literal.ok) expect(literal.diagnostics).toContainEqual(expect.objectContaining({
      code: 'dinksterGraph.literalOnNonConcrete',
      data: { nodeId: 'n0', inputId: 'other' },
      anchor: expect.objectContaining({ occurrence: { instancePath: [], node: 'n0' } }),
    }))

    const typedDocument = structuredClone(documentWith({ kind: 'repeat', elementPorts: ['item'] }))
    ;(typedDocument.graphs.root!.nodes.n0!.values as Record<string, Json>).other = { $typed: { type: 'FLOAT', value: 0 } }
    expect(compileWithBodySchema(nonConcreteInput, typedDocument).ok).toBe(true)

    const lazyInputSchema: NodeSchema = {
      ...bodySchema,
      body: bodySchema.body.map((item) => item.kind === 'input' && item.id === 'in_other'
        ? { ...item, lazy: true as const }
        : item),
    }
    expect(compileWithBodySchema(lazyInputSchema).ok).toBe(true)
  })

  it('skips muted regions and refuses bypassed regions', () => {
    const muted = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    ;(muted.graphs.root!.nodes.n0 as { mode?: string }).mode = 'muted'
    const mutedResult = compile({
      document: muted, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    expect(mutedResult.ok).toBe(true)
    if (mutedResult.ok) expect(mutedResult.artifact.dinksterGraph).toBeUndefined()

    const bypassed = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    ;(bypassed.graphs.root!.nodes.n0 as { mode?: string }).mode = 'bypassed'
    const bypassedResult = compile({
      document: bypassed, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    expect(bypassedResult.ok).toBe(false)
    if (!bypassedResult.ok) expect(bypassedResult.diagnostics).toContainEqual(expect.objectContaining({
      code: 'compile.region.bypassUnsupported',
      anchor: { occurrence: { instancePath: [], node: 'n0' } },
    }))
  })

  it('requires the regions backend capability in exact and would-run compile', () => {
    const doc = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    const exact = compileDocument(doc)
    expect(exact.ok).toBe(false)
    if (!exact.ok) expect(exact.diagnostics).toEqual([expect.objectContaining({
      code: 'compile.region.backendUnsupported',
      anchor: { occurrence: { instancePath: [], node: 'n0' } },
    })])
    expect(scopeClosure({
      document: doc, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test',
    })).toBeUndefined()
  })

  it('does not require region capability for a partial target outside the region', () => {
    const doc = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    ;(doc.graphs.root!.nodes as Record<string, unknown>).outside = {
      id: 'outside', type: 'Body', values: { in_item: 1, in_state: 0, in_other: 0 },
    }
    const result = compile({
      document: doc, revision: 1, resolve,
      scope: { kind: 'partial', targets: [{ instancePath: [], node: 'outside' as never }] },
      connection: asConnectionId('test'), schemaHash: 'test',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.artifact.dinksterGraph).toBeUndefined()
      expect(result.artifact.dinksterTargets).toBeUndefined()
    }
  })

  it('keeps outer producers when a partial target is inside a region body', () => {
    const doc = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    ;(doc.graphs.root!.nodes as Record<string, unknown>).producer = { id: 'producer', type: 'Producer', values: {} }
    ;(doc.graphs.root!.links as Record<string, unknown>).input = {
      id: 'input', from: { node: 'producer', port: 'value' }, to: { node: 'n0', port: 'item' },
    }
    const result = compile({
      document: doc, revision: 1, resolve,
      scope: { kind: 'partial', targets: [{ instancePath: ['n0' as never], node: 'n0' as never }] },
      connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    expect(result.artifact.dinksterTargets).toEqual(['n0'])
    expect(result.artifact.dinksterGraph?.nodes).toEqual(expect.objectContaining({
      producer: expect.objectContaining({ nodeType: 'Producer' }),
      n0: expect.objectContaining({ region: expect.objectContaining({
        inputs: expect.objectContaining({ item: { $link: { node: 'producer', output: 'value' } } }),
      }) }),
    }))
  })

  it('uses one state-output alias for the region entry and parent links', () => {
    const doc = documentWith({
      kind: 'repeat',
      elementPorts: ['item'],
      statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'state' } },
    })
    ;(doc.graphs.root!.nodes as Record<string, unknown>).consumer = {
      id: 'consumer', type: 'Body', values: { in_state: 0, in_other: 0 },
    }
    ;(doc.graphs.root!.links as Record<string, unknown>).out = {
      id: 'out', from: { node: 'n0', port: 'result' }, to: { node: 'consumer', port: 'in_item' },
    }
    const result = compile({
      document: doc, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('state region compile unexpectedly failed')
    const graph = result.artifact.dinksterGraph!
    expect(graph.nodes.n0).toEqual(expect.objectContaining({
      region: expect.objectContaining({
        outputs: expect.objectContaining({
          state: { source: { node: 'n0', output: 'out_state' }, mode: 'state' },
        }),
      }),
    }))
    expect(graph.nodes.consumer).toEqual(expect.objectContaining({
      inputs: expect.objectContaining({
        in_item: { $link: { node: 'n0', output: 'state' } },
      }),
    }))
    expect(result.artifact.provenance.outputAliases).toEqual({ n0: { result: 'state' } })
  })

  it('fans a region port out to every alsoBinds target through $region', () => {
    const doc = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    ;(doc.graphs.body!.nodes as Record<string, unknown>).n1 = { id: 'n1', type: 'Body', values: {} }
    const other = boundaryItems(doc.graphs.body!.boundary, 'inputs').find((item) => item.id === 'other')!
    ;(other as { alsoBinds?: unknown }).alsoBinds = [{ kind: 'port', node: 'n1', port: 'in_other' }]
    const result = compile({
      document: doc, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('fan-out region compile unexpectedly failed')
    expect(result.artifact.dinksterGraph?.nodes.n0).toEqual(expect.objectContaining({
      region: expect.objectContaining({
        body: expect.objectContaining({
          nodes: expect.objectContaining({
            n0: expect.objectContaining({ inputs: expect.objectContaining({ in_other: { $link: { node: '$region', output: 'other' } } }) }),
            n1: expect.objectContaining({ inputs: expect.objectContaining({ in_other: { $link: { node: '$region', output: 'other' } } }) }),
          }),
        }),
      }),
    }))
  })

  it('recursively emits nested regions with ids local to each body scope', () => {
    const doc = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    const inner = body()
    ;(inner as { id: string }).id = 'inner'
    ;(doc.graphs as Record<string, GraphDef>).inner = inner
    ;(inner.nodes as Record<string, unknown>).indexSink = { id: 'indexSink', type: 'IndexSink', values: {} }
    ;(doc.graphs.body!.nodes as Record<string, unknown>).n0 = {
      id: 'n0',
      type: '#inner',
      values: { item: [], state: 0, other: 0 },
      region: { kind: 'repeat', elementPorts: ['item'], outputRoles: { items: { kind: 'compact' } } },
    }
    for (const item of boundaryItems(doc.graphs.body!.boundary, 'inputs')) {
      ;(item.binds as { port: string }).port = item.id
    }
    const outputPorts: Record<string, string> = { items: 'items', result: 'result', others: 'others', continue: 'continue' }
    for (const item of boundaryItems(doc.graphs.body!.boundary, 'outputs')) {
      ;(item.binds as { port: string }).port = outputPorts[item.id]!
    }
    ;(doc as { occurrenceTopologies?: unknown }).occurrenceTopologies = {
      'n0.n0': {
        owner: { instancePath: ['n0'], node: 'n0' }, bodyGraph: 'inner', nextOrdinal: 1,
        links: {
          l0: {
            id: 'l0',
            from: { kind: 'body', endpoint: { node: '$region', port: 'index' } },
            to: { kind: 'body', endpoint: { node: 'indexSink', port: 'index' } },
          },
        },
      },
    }
    const result = compile({
      document: doc, revision: 1, resolve: (type) => type === 'IndexSink' ? indexSinkSchema : resolve(type), scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(`nested region compile failed: ${JSON.stringify(result.diagnostics)}`)
    const outer = result.artifact.dinksterGraph?.nodes.n0
    expect(outer).toEqual(expect.objectContaining({
      region: expect.objectContaining({
        body: { nodes: { n0: expect.objectContaining({ region: expect.objectContaining({
          kind: 'repeat',
          outputs: expect.objectContaining({ items: { source: { node: 'n0', output: 'out_item' }, mode: 'compact' } }),
        }) }) } },
        outputs: expect.objectContaining({ items: { source: { node: 'n0', output: 'items' } } }),
      }),
    }))
    if (outer && 'region' in outer) {
      const nested = outer.region.body.nodes.n0
      expect(nested && 'region' in nested ? nested.region.body.nodes.n0 : undefined).toEqual(expect.objectContaining({
        nodeType: 'Body',
      }))
      expect(nested && 'region' in nested ? nested.region.body.nodes.indexSink : undefined).toEqual(expect.objectContaining({
        inputs: { index: { $link: { node: '$region', output: 'index' } } },
      }))
    }
  })

  it('emits a native graph for an ordinary graph when the backend supports regions', () => {
    const doc = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    delete (doc.graphs.root!.nodes.n0 as { region?: RegionContract }).region
    const result = compile({
      document: doc,
      revision: 1,
      resolve,
      scope: { kind: 'full' },
      connection: asConnectionId('test'),
      schemaHash: 'test',
      graphFeatures: ['regions'],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    expect(result.artifact.dinksterGraph).toEqual({
      nodes: {
        'n0.n0': {
          nodeType: 'Body',
          inputs: { in_item: [], in_other: 0, in_state: 0 },
        },
      },
    })
  })
})

describe('region commands and atomic composition', () => {
  it('repeats concrete whole-group members with per-round bindings and atomic history', () => {
    const collector: NodeSchema = {
      type: 'Collector', displayName: 'Collector', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'group', id: 'values', value: { kind: 'input', id: 'value', type: TYPE, optional: false },
          keys: { kind: 'numbered', prefix: 'input', start: 0, pad: 0 }, grows: 'link', minMembers: 0 },
        { kind: 'output', id: 'result', type: TYPE },
      ],
    }
    const lists: NodeSchema = { ...producerSchema, type: 'Lists', body: [
      { kind: 'output', id: 'value', type: { kind: 'list', element: TYPE } },
    ] }
    const schema = (type: string) => type === 'Collector' ? collector : type === 'Lists' ? lists : resolve(type)
    for (const count of [1, 2, 3]) {
      const members = Array.from({ length: count }, (_, index) => `input${index}`)
      const ports = members.map((key) => `inputs.${key}`)
      const doc = structuredClone(documentWith({ kind: 'repeat' }))
      const initial = {
        ...doc,
        graphs: { ...doc.graphs,
          root: { ...doc.graphs.root!, nextOrdinal: count + 1, nodes: { n0: { id: 'n0' as never, type: '#body', values: {},
            dynamic: { inputs: { members, seq: count } },
          }, ...Object.fromEntries(members.map((_, index) => [`source${index}`, {
            id: `source${index}` as never, type: 'Lists', values: {},
          }])) }, links: Object.fromEntries(ports.map((port, index) => [`wire${index}`, {
            id: `wire${index}` as never, from: { node: `source${index}` as never, port: 'value' as never },
            to: { node: 'n0' as never, port: port as never },
          }])) },
          body: { ...body(), nodes: { n0: { id: 'n0' as never, type: 'Collector', values: {} } },
            boundary: boundaryOf([
              { id: 'inputs' as never, binds: { kind: 'construct', node: 'n0' as never, port: 'values' as never } },
            ], [{ id: 'result' as never, binds: { kind: 'port', node: 'n0' as never, port: 'result' as never } }]),
          },
        },
      } satisfies WorkflowDocument
      const session = createLocalSession(initial, coreCommandRegistry(), { schemaResolverFor: () => schema })
      const outcome = session.dispatch({ command: 'region.setRepeat', params: {
        graphId: 'root', nodeId: 'n0', enabled: true, elementPorts: ports,
      } })
      expect(outcome.ok, JSON.stringify(outcome)).toBe(true)
      expect(session.doc.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', elementPorts: ports })
      const inner = occurrenceTypeSolver(session.doc, schema).solve('body', ['n0' as never])!
      for (const key of members) expect(inner.result.incomingCardinalityOf('n0' as never, `values.${key}`)).toBe('scalar')
      const compiled = compile({ document: session.doc, revision: 1, resolve: schema, scope: { kind: 'full' },
        connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
      expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
      const entry = compiled.artifact.dinksterGraph!.nodes.n0!
      expect('region' in entry).toBe(true)
      if (!('region' in entry)) throw new Error('Expected native Repeat')
      expect(entry.region.elementPorts).toEqual(ports)
      for (const [index, port] of ports.entries()) {
        expect(entry.region.ports[port]).toEqual({ kind: 'concrete', types: ['FLOAT'] })
        expect(entry.region.inputs[port]).toEqual({ $link: { node: `source${index}`, output: 'value' } })
      }
      expect(entry.region.body.nodes.n0).toMatchObject({ nodeType: 'Collector', inputs: Object.fromEntries(
        members.map((key, index) => [`values.${key}`, { $link: { node: '$region', output: ports[index] } }]),
      ) })
      expect(session.undo()).toBe(true)
      expect(session.doc).toEqual(initial)
      expect(session.redo()).toBe(true)
      expect(session.doc.graphs.root!.nodes.n0!.region?.elementPorts).toEqual(ports)
      expect(session.dispatch({ command: 'region.setRepeat', params: {
        graphId: 'root', nodeId: 'n0', enabled: false,
      } }).ok).toBe(true)
      expect(session.dispatch({ command: 'region.setRepeat', params: {
        graphId: 'root', nodeId: 'n0', enabled: true, elementPorts: ['inputs.missing'],
      } }).ok).toBe(false)
    }
  })

  it('composes subgraph.import plus node.add(region) as one undoable batch', () => {
    const initial = documentWith({ kind: 'repeat', elementPorts: ['item'] })
    const rootOnly: WorkflowDocument = {
      ...initial,
      graphs: { root: { ...initial.graphs.root!, nodes: {}, nextOrdinal: 0 } },
      view: { graphs: { root: { nodes: {} } } },
    }
    const session = createLocalSession(rootOnly, coreCommandRegistry())
    const out = session.dispatch({ command: 'batch', params: { invocations: [
      { command: 'subgraph.import', params: { graphs: { body: body() } } },
      { command: 'node.add', params: { graphId: 'root', type: '#body', position: { x: 10, y: 20 }, values: { item: [] }, region: { kind: 'repeat', elementPorts: ['item'] } } },
    ] } as unknown as Json })
    expect(out.ok).toBe(true)
    expect(session.revision).toBe(1)
    expect(session.doc.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', elementPorts: ['item'] })
    expect(session.undo()).toBe(true)
    expect(session.doc.graphs.body).toBeUndefined()
    expect(session.doc.graphs.root!.nodes).toEqual({})
    expect(session.doc.graphs.root!.nextOrdinal).toBe(1)
  })

  it.each([false, true])('enables Repeat on an ordinary subgraph without changing its body (list=%s)', (list) => {
    const doc = structuredClone(documentWith({ kind: 'repeat' }))
    delete (doc.graphs.root!.nodes.n0! as { region?: RegionContract }).region
    const store = new DocumentStore(doc, coreCommandRegistry())
    expect(store.dispatch({ command: 'region.setRepeat', params: {
      graphId: 'root', nodeId: 'n0', enabled: true, elementPorts: list ? ['item'] : [],
    } }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toEqual(list
      ? { kind: 'repeat', elementPorts: ['item'] } : { kind: 'repeat', countPort: '$times' })
    expect(store.doc.graphs.root!.nodes.n0!.values.$times).toBe(2)
    expect(store.doc.graphs.body).toEqual(doc.graphs.body)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(doc)
  })

  it('turns Repeat off without losing counter wiring or editing a shared body or another occurrence', () => {
    const doc = structuredClone(documentWith({ kind: 'repeat', countPort: '$times', statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'state' } } }))
    const root = doc.graphs.root!
    ;(root as { nextOrdinal: number }).nextOrdinal = 2
    ;(root.nodes as Record<string, unknown>).n1 = { ...root.nodes.n0, id: 'n1', values: { ...root.nodes.n0!.values, $times: 9 } }
    ;(root.nodes.n0!.values as Record<string, Json>).$times = 7
    ;(root.nodes as Record<string, unknown>).source = { id: 'source', type: 'Producer', values: {} }
    ;(root.links as Record<string, unknown>).count = { id: 'count', from: { node: 'source', port: 'value' }, to: { node: 'n0', port: '$times' } }
    ;(root as { boundary: unknown }).boundary = boundaryOf([
      { id: 'limit' as never, binds: { kind: 'port', node: 'n0' as never, port: '$times' as never },
        alsoBinds: [{ kind: 'port', node: 'n1' as never, port: '$times' as never }] },
    ], [])
    ;(doc as { occurrenceTopologies?: unknown }).occurrenceTopologies = Object.fromEntries(['n0', 'n1'].map((id) => [id, {
      owner: { instancePath: [], node: id }, bodyGraph: 'body', nextOrdinal: 1,
      links: { l0: { id: 'l0', from: { kind: 'body', endpoint: { node: '$region', port: 'index' } },
        to: { kind: 'body', endpoint: { node: 'n0', port: 'in_other' } } } },
    }]))
    const store = new DocumentStore(doc, coreCommandRegistry())
    const outcome = store.dispatch({ command: 'region.setRepeat', params: { graphId: 'root', nodeId: 'n0', enabled: false } })
    expect(outcome, JSON.stringify(outcome.diagnostics)).toMatchObject({ ok: true })
    expect(store.doc.graphs.root!.nodes.n0!.region).toBeUndefined()
    expect(store.doc.graphs.root!.nodes.n0!.values).toEqual({ item: [], state: 0, other: 0 })
    expect(store.doc.graphs.root!.links).toEqual({})
    expect(boundaryItems(store.doc.graphs.root!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: '$times' })
    expect(store.doc.occurrenceTopologies!.n0!.links).toEqual(doc.occurrenceTopologies!.n0!.links)
    expect(store.doc.occurrenceTopologies!.n1).toEqual(doc.occurrenceTopologies!.n1)
    expect(store.doc.graphs.root!.nodes.n1).toEqual(doc.graphs.root!.nodes.n1)
    expect(store.doc.graphs.body).toEqual(doc.graphs.body)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(doc)
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toBeUndefined()
  })

  it('saves an unwired carry pair, blocks its execution, and keeps the pair through wiring and history', () => {
    const original = structuredClone(documentWith({ kind: 'repeat', countPort: '$times' }))
    delete (original.graphs.root!.nodes.n0!.values as Record<string, Json>).state
    const store = new DocumentStore(original, coreCommandRegistry())
    const outcome = store.dispatch({ command: 'region.setCarriedPair', params: {
      graphId: 'root', nodeId: 'n0', inputId: 'state', outputId: 'result', carried: true,
    } })
    expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
    const paired = store.doc
    const compilePair = (document: WorkflowDocument, optional = false) => compile({
      document, revision: 1, resolve: (type) => type === 'Body' && optional
        ? { ...bodySchema, body: bodySchema.body.map((item) => rowId(item) === 'in_state' ? { ...item, optional: true } : item) }
        : resolve(type),
      scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'],
    })
    for (const optional of [false, true]) {
      const blocked = compilePair(paired, optional)
      expect(blocked.ok).toBe(false)
      if (blocked.ok) throw new Error('An unwired carry must not compile')
      expect(blocked.diagnostics).toContainEqual(expect.objectContaining({
        code: 'compile.input.missing', blocksExecution: true,
        data: { carriedStart: true },
        anchor: { occurrence: { instancePath: [], node: 'n0' }, port: { node: 'n0', port: 'state' } },
      }))
    }
    const reopened = loadDocument(JSON.parse(JSON.stringify(paired)))
    expect(reopened.document?.graphs.root!.nodes.n0!.region).toEqual(paired.graphs.root!.nodes.n0!.region)
    expect(reopened.diagnostics).toEqual([])
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(original)
    expect(store.redo()).toBe(true)
    expect(store.doc).toEqual(paired)
    expect(store.dispatch({ command: 'node.setValue', params: { graphId: 'root', nodeId: 'n0', inputId: 'state', value: 7 } }).ok).toBe(true)
    expect(compilePair(store.doc).ok).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(paired)
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toEqual(paired.graphs.root!.nodes.n0!.region)
  })

  it('pairs and unpairs Repeat pins in one undo step without changing other pairs or wires', () => {
    const original = documentWith({ kind: 'repeat', countPort: '$times', statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'state' } } })
    const store = new DocumentStore(original, coreCommandRegistry())
    const params = { graphId: 'root', nodeId: 'n0', inputId: 'other', outputId: 'others' }
    expect(store.dispatch({ command: 'region.setCarriedPair', params: { ...params, carried: true } }).ok).toBe(true)
    const paired = store.doc
    expect(paired.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', countPort: '$times',
      statePorts: ['state', 'other'], outputRoles: { result: { kind: 'state', statePort: 'state' }, others: { kind: 'state', statePort: 'other' } } })
    expect(paired.graphs.body).toEqual(original.graphs.body)
    expect(paired.graphs.root!.links).toEqual(original.graphs.root!.links)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(original)
    expect(store.redo()).toBe(true)
    expect(store.dispatch({ command: 'region.setCarriedPair', params: { ...params, carried: false } }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', countPort: '$times',
      statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' }, others: { kind: 'last' } } })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(paired)
    expect(store.dispatch({ command: 'region.setOutputRole', params: {
      graphId: 'root', nodeId: 'n0', outputId: 'others', role: 'gather',
    } }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', countPort: '$times',
      statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } } })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(paired)
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.statePorts).toEqual(['state'])
    expect(store.dispatch({ command: 'region.setCarriedPair', params: { ...params, carried: true } }).ok).toBe(true)
    expect(store.doc).toEqual(paired)
    const each = new DocumentStore(documentWith({ kind: 'repeat', elementPorts: ['item'] }), coreCommandRegistry())
    expect(each.dispatch({ command: 'region.setCarriedPair', params: { ...params, inputId: 'item', carried: true } }).ok).toBe(false)
  })

  it('carries a dragged body result with deterministic output reuse, replacement and atomic undo', () => {
    for (const choices of [[], ['gather'], ['gather', 'last'], ['gather', 'compact'], ['last', 'last']] as const) {
      const original = structuredClone(documentWith({ kind: 'repeat', countPort: '$times', outputRoles:
        Object.fromEntries(choices.map((kind, index) => [`leaving${index}`, { kind }])) }))
      const child = original.graphs.body!
      ;(child as { boundary: unknown }).boundary = boundaryOf(boundaryItems(child.boundary, 'inputs'),
        choices.map((_, index) => ({ id: `leaving${index}` as never,
          binds: { kind: 'port' as const, node: 'n0' as never, port: 'out_other' as never } })))
      const store = new DocumentStore(original, coreCommandRegistry())
      const carry = (port: string) => store.dispatch({ command: 'region.setCarriedPair', params: {
        graphId: 'root', nodeId: 'n0', inputId: 'other', carried: true, from: { node: 'n0', port },
      } })
      const outcome = carry('out_other')
      expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
      const expected = choices.length === 1 ? 'leaving0' : choices[1] === 'last' && choices[0] !== 'last' ? 'leaving1' : 'out_other'
      expect(store.doc.graphs.root!.nodes.n0!.region!.outputRoles![expected]).toEqual({ kind: 'state', statePort: 'other' })
      for (let index = 0; index < choices.length; index++) if (`leaving${index}` !== expected) {
        expect(store.doc.graphs.root!.nodes.n0!.region!.outputRoles![`leaving${index}`]).toEqual({ kind: choices[index] })
      }
      const paired = store.doc
      if (expected === 'out_other') expect(boundaryItems(paired.graphs.body!.boundary, 'outputs').at(-1)!.displayName).toBe('other')
      expect(carry('out_state').ok).toBe(true)
      expect(boundaryItems(store.doc.graphs.body!.boundary, 'outputs').find((item) => item.id === expected)!.binds)
        .toEqual({ kind: 'port', node: 'n0', port: 'out_state' })
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(paired)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(original)
      expect(store.redo()).toBe(true)
      expect(store.doc).toEqual(paired)
    }
  })

  it('switches Repeat to lists and back without losing the count, and undoes its wire and promotion together', () => {
    const doc = structuredClone(documentWith({ kind: 'repeat', countPort: '$times' }))
    const root = doc.graphs.root!
    ;(root.nodes.n0!.values as Record<string, Json>).$times = 7
    ;(root.nodes as Record<string, unknown>).source = { id: 'source', type: 'Producer', values: {} }
    ;(root.links as Record<string, unknown>).count = { id: 'count', from: { node: 'source', port: 'value' }, to: { node: 'n0', port: '$times' } }
    ;(root as { boundary: unknown }).boundary = boundaryOf([
      { id: 'limit' as never, binds: { kind: 'port', node: 'n0' as never, port: '$times' as never },
        alsoBinds: [{ kind: 'port', node: 'n0' as never, port: 'other' as never }] },
    ], [])
    const store = new DocumentStore(doc, coreCommandRegistry())
    const choose = (portId: string, role: string) => store.dispatch({ command: 'region.setPortRole',
      params: { graphId: 'root', nodeId: 'n0', side: 'input', portId, role } })
    expect(choose('item', 'element').ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', elementPorts: ['item'] })
    expect(store.doc.graphs.root!.nodes.n0!.values.$times).toBe(7)
    expect(store.doc.graphs.root!.links).toEqual({})
    expect(boundaryItems(store.doc.graphs.root!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n0', port: 'other' })
    const listRun = compile({ document: store.doc, revision: 1, resolve, scope: { kind: 'full' },
      connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(listRun.ok, JSON.stringify(!listRun.ok && listRun.diagnostics)).toBe(true)
    if (listRun.ok) expect(listRun.artifact.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain('compile.value.unknownInput')
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(doc)
    expect(store.redo()).toBe(true)
    expect(choose('other', 'element').ok).toBe(true)
    expect(choose('item', 'broadcast').ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', elementPorts: ['other'] })
    expect(choose('other', 'broadcast').ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', countPort: '$times' })
    expect(store.doc.graphs.root!.nodes.n0!.values.$times).toBe(7)
  })

  it('refuses a Repeat role change that would deliver a list as one value without changing the wire or Undo', () => {
    for (const list of [true, false]) {
      const doc = structuredClone(documentWith({ kind: 'repeat', elementPorts: ['item'] }))
      const producer: NodeSchema = { ...producerSchema, body: [{ kind: 'output', id: 'value',
        type: list ? { kind: 'list', element: TYPE } : TYPE }] }
      ;(doc.graphs.root!.nodes as Record<string, unknown>).source = { id: 'source', type: 'Producer', values: {} }
      ;(doc.graphs.root!.links as Record<string, unknown>).feed = {
        id: 'feed', from: { node: 'source', port: 'value' }, to: { node: 'n0', port: 'item' },
      }
      const store = createLocalSession(doc, coreCommandRegistry(), {
        schemaResolverFor: () => type => type === 'Producer' ? producer : resolve(type),
      })
      const original = store.doc
      const outcome = store.dispatch({ command: 'region.setPortRole', params: {
        graphId: 'root', nodeId: 'n0', side: 'input', portId: 'item', role: 'broadcast',
      } })
      expect(outcome.ok).toBe(!list)
      expect(store.doc.graphs.root!.links).toEqual(original.graphs.root!.links)
      expect(store.canUndo).toBe(!list)
      if (list) {
        expect(outcome.diagnostics.map(diagnostic => diagnostic.code)).toEqual(['region.listNeedsEachItem'])
        expect(store.doc).toBe(original)
      } else {
        expect(store.doc.graphs.root!.nodes.n0!.region).toEqual({ kind: 'repeat', countPort: '$times' })
      }
    }
  })

  it('edits binding and paired roles with atomic undo', () => {
    const store = new DocumentStore(documentWith({ kind: 'repeat', elementPorts: ['item'], statePorts: ['state'], outputRoles: { result: { kind: 'state', statePort: 'state' } } }), coreCommandRegistry())
    expect(store.dispatch({ command: 'region.setBinding', params: { graphId: 'root', nodeId: 'n0', binding: 'broadcast' } }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.binding).toBe('broadcast')
    expect(store.dispatch({ command: 'region.setBinding', params: { graphId: 'root', nodeId: 'n0', binding: 'cross' } }).ok).toBe(true)
    const paired = store.dispatch({ command: 'batch', params: { invocations: [
      { command: 'region.setPortRole', params: { graphId: 'root', nodeId: 'n0', side: 'input', portId: 'other', role: 'state' } },
      { command: 'region.setOutputRole', params: { graphId: 'root', nodeId: 'n0', outputId: 'others', role: 'state', statePort: 'other' } },
    ] } })
    expect(paired.ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region).toMatchObject({
      binding: 'cross', statePorts: ['state', 'other'],
      outputRoles: { result: { kind: 'state', statePort: 'state' }, others: { kind: 'state', statePort: 'other' } },
    })
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.statePorts).toEqual(['state'])
    expect(store.dispatch({ command: 'region.setBinding', params: { graphId: 'root', nodeId: 'n0', binding: 'zip' } }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.binding).toBeUndefined()
  })

  it('sets compact, flatten, and state output roles while keeping gather omission canonical', () => {
    const store = new DocumentStore(documentWith({
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state'],
      outputRoles: { result: { kind: 'state', statePort: 'state' } },
    }), coreCommandRegistry())
    expect(store.dispatch({
      command: 'region.setOutputRole',
      params: { graphId: 'root', nodeId: 'n0', outputId: 'others', role: 'state', statePort: 'state' },
    }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.outputRoles).toEqual({
      others: { kind: 'state', statePort: 'state' },
    })
    expect(store.dispatch({
      command: 'region.setOutputRole',
      params: { graphId: 'root', nodeId: 'n0', outputId: 'items', role: 'flatten' },
    }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.outputRoles).toEqual({
      others: { kind: 'state', statePort: 'state' }, items: { kind: 'flatten' },
    })
    expect(store.dispatch({
      command: 'region.setOutputRole',
      params: { graphId: 'root', nodeId: 'n0', outputId: 'items', role: 'compact' },
    }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.outputRoles).toEqual({
      others: { kind: 'state', statePort: 'state' }, items: { kind: 'compact' },
    })
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.outputRoles?.items).toEqual({ kind: 'flatten' })
    expect(store.redo()).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.outputRoles?.items).toEqual({ kind: 'compact' })
    expect(store.dispatch({
      command: 'region.setOutputRole',
      params: { graphId: 'root', nodeId: 'n0', outputId: 'items', role: 'flatten', statePort: 'state' },
    }).ok).toBe(false)
    expect(store.dispatch({
      command: 'region.setOutputRole',
      params: { graphId: 'root', nodeId: 'n0', outputId: 'items', role: 'gather' },
    }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.outputRoles).toEqual({
      others: { kind: 'state', statePort: 'state' },
    })
    expect(store.dispatch({
      command: 'region.setPortRole',
      params: { graphId: 'root', nodeId: 'n0', side: 'output', portId: 'result', role: 'state' },
    }).ok).toBe(false)
  })

  it('swaps state targets in atomic batches', () => {
    const store = new DocumentStore(documentWith({
      kind: 'repeat', elementPorts: ['item'], statePorts: ['state', 'other'],
      outputRoles: {
        result: { kind: 'state', statePort: 'state' },
        others: { kind: 'state', statePort: 'other' },
      },
    }), coreCommandRegistry())
    expect(store.dispatch({ command: 'batch', params: { invocations: [
      { command: 'region.setOutputRole', params: { graphId: 'root', nodeId: 'n0', outputId: 'result', role: 'state', statePort: 'other' } },
      { command: 'region.setOutputRole', params: { graphId: 'root', nodeId: 'n0', outputId: 'others', role: 'state', statePort: 'state' } },
    ] } }).ok).toBe(true)
    expect(store.doc.graphs.root!.nodes.n0!.region?.outputRoles).toEqual({
      result: { kind: 'state', statePort: 'other' },
      others: { kind: 'state', statePort: 'state' },
    })
  })

})
