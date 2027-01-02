/**
 * Compiler tests. The golden pairs are the primary oracle: both expected
 * prompts were executed successfully on a real ComfyUI server.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { compile, compilePart, documentResolver, scopeClosure, type CompileInput, type PartCompileSummary } from '../src/compile/compile.js'
import { documentOfParts, workflowPartsWith } from '../src/compile/workflow-parts.js'
import { fnv1a64, semanticHashOf, sha256Hex } from '../src/compile/hash.js'
import type { ExecutionScope } from '../src/compile/artifact.js'
import { boundaryOf } from '../src/format/document.js'
import type { BoundaryItem, Json, WorkflowDocument } from '../src/format/document.js'
import type { Diagnostic } from '../src/diagnostics.js'
import type { LookupAnswerState } from '../src/schema/elaborate.js'
import { elaborateInterface, elabInputsOf } from '../src/schema/elaborate.js'
import { loadDocument } from '../src/format/migrate.js'
import { asConnectionId, asNodeId, occurrenceKey } from '../src/ids.js'
import { historicalSchemas as schemas } from './fixtures/historical-schemas.js'
import { parseDinksterSchema, type DinksterWireSchema } from '../src/schema/dinkster-wire.js'
import { DINKSTER_GRAPH_FEATURE_ABSENT_INPUT, DINKSTER_GRAPH_FEATURE_DECIMAL_INT, DINKSTER_GRAPH_FEATURE_REGIONS } from '../src/compile/dinkster-graph.js'
import { coreVirtualNodeKind } from '../src/virtual-node.js'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { DocumentStore } from '../src/commands/store.js'
import { occurrenceWalker } from '../src/companion.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (rel: string): unknown => JSON.parse(readFileSync(join(root, rel), 'utf8'))

const backendResolve = (type: string) => schemas.get(type)

const loadWorkflow = (name: string): WorkflowDocument =>
  loadDocument(readJson(`fixtures/workflows/${name}.json`)).document!

const compileInput = (
  doc: WorkflowDocument,
  scope: ExecutionScope = { kind: 'full' },
  resolve: CompileInput['resolve'] = backendResolve,
): CompileInput => ({
  document: doc,
  revision: 1,
  resolve,
  scope,
  connection: asConnectionId('c0'),
  schemaHash: 'test-schema-hash',
})

describe('golden pairs', () => {
  it('preserves a host refusal and anchors the unavailable node before submit', () => {
    const reason = "Pack 'example' requires a writable mount that was not granted."
    const resolve: CompileInput['resolve'] = (type) => {
      const schema = backendResolve(type)
      return schema === undefined ? undefined : {
        ...schema,
        ...(type === 'CLIPTextEncode' ? { unavailableReason: reason } : {}),
      }
    }
    const result = compile({ ...compileInput(loadWorkflow('minimal'), { kind: 'full' }, resolve), graphFeatures: ['regions', 'typedLiteral'] })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      const problem = result.diagnostics.find((diagnostic) => diagnostic.code === 'dinksterGraph.nodeUnavailable')
      expect(problem?.message).toBe(reason)
      expect(problem?.anchor?.occurrence?.node).toBe('n1')
    }
  })
  it('compiles one wired part alone as the whole workflow reads it, told whether the rest has an output node', () => {
    const minimal = loadWorkflow('minimal')
    const graph = minimal.graphs[minimal.root]!
    const stray = { ...graph.nodes['n1']!, id: asNodeId('stray'), type: 'NotInTheCatalog', values: {} }
    const document: WorkflowDocument = { ...minimal, graphs: { ...minimal.graphs, [minimal.root]: { ...graph, nodes: { ...graph.nodes, stray } } } }
    const resolve: CompileInput['resolve'] = (type) => {
      const schema = backendResolve(type)
      return schema === undefined || type !== 'CLIPTextEncode' ? schema : { ...schema, isOutputNode: true }
    }
    const input = { ...compileInput(document, { kind: 'full' }, resolve), graphFeatures: ['regions', 'typedLiteral'] }
    // The whole workflow runs: nothing its output node needs reaches the stray node.
    expect(compile(input).ok).toBe(true)
    const [alone, ...others] = workflowPartsWith(document, (_def, node) => node.id === 'stray')
    expect(others).toEqual([])
    const strayOnly = { ...input, document: documentOfParts(document, [alone!]) }
    const errorsOf = (summary: PartCompileSummary) => summary.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').map((diagnostic) => diagnostic.code)
    const withOutputsElsewhere = compilePart(strayOnly, true)
    expect(withOutputsElsewhere).toMatchObject({ stage: 'done', hasOutputs: false })
    expect(errorsOf(withOutputsElsewhere)).toEqual([])
    // With no output node anywhere every node counts, and an unknown node is an error.
    expect(errorsOf(compilePart(strayOnly, false))).toEqual(['compile.schema.unknown'])
    const rest = workflowPartsWith(document, (_def, node) => node.id !== 'stray')
    expect(compilePart({ ...input, document: documentOfParts(document, rest) }, false)).toMatchObject({ stage: 'done', hasOutputs: true, diagnostics: [] })
  })
  it('puts together the recipes of the parts of a workflow into the recipe of the whole', () => {
    const used = loadWorkflow('exec-subgraph')
    const chain = loadWorkflow('exec-basic')
    const outer = used.graphs[used.root]!
    const other = chain.graphs[chain.root]!
    const renamed = (prefix: string, graph: typeof outer) => ({
      nodes: Object.fromEntries(Object.values(graph.nodes).map((node) => [`${prefix}${node.id}`, { ...node, id: asNodeId(`${prefix}${node.id}`) }])),
      links: Object.fromEntries(Object.values(graph.links).map((link) => [`${prefix}${link.id}`, {
        ...link, id: `${prefix}${link.id}`,
        from: { ...link.from, node: asNodeId(`${prefix}${(link.from as { node: string }).node}`) },
        to: { ...link.to, node: asNodeId(`${prefix}${(link.to as { node: string }).node}`) },
      }])),
    })
    // Two nodes use one subgraph, which joins them into one part; the plain chain is the other part.
    const [a, b, c] = [renamed('a', outer), renamed('b', outer), renamed('c', other)]
    const document = {
      ...used,
      graphs: { ...used.graphs, [used.root]: { ...outer, nodes: { ...a.nodes, ...b.nodes, ...c.nodes }, links: { ...a.links, ...b.links, ...c.links } } },
    } as WorkflowDocument
    const input = compileInput(document)
    const whole = compile(input)
    if (!whole.ok) throw new Error(JSON.stringify(whole.diagnostics))
    const parts = workflowPartsWith(document, () => true)
    expect(parts).toHaveLength(2)
    const recipes = parts.map((part) => compilePart({ ...input, document: documentOfParts(document, [part]) }, true).recipe!)
    expect(recipes.map((recipe) => recipe.outputNodes).sort()).toEqual([1, 2])
    const union = <T>(pick: (recipe: typeof recipes[number]) => Readonly<Record<string, T>> | undefined) =>
      Object.assign({}, ...recipes.map((recipe) => pick(recipe) ?? {})) as Record<string, T>
    expect(Object.keys(whole.artifact.prompt)).toHaveLength(6)
    expect(union((recipe) => recipe.prompt)).toEqual(whole.artifact.prompt)
    expect(union((recipe) => recipe.provenance.toSource)).toEqual(whole.artifact.provenance.toSource)
    expect(union((recipe) => recipe.provenance.fromSource)).toEqual(whole.artifact.provenance.fromSource)
    expect(union((recipe) => recipe.provenance.inputSources)).toEqual(whole.artifact.provenance.inputSources)
    expect(union((recipe) => recipe.listCountChoices)).toEqual(whole.artifact.listCountChoices ?? {})
  })
  it.each([false, true])('checks resident process affinity before submit (shared=%s)', (shared) => {
    const document = loadWorkflow('minimal')
    const resolve: CompileInput['resolve'] = (type) => {
      const schema = backendResolve(type)
      if (!schema) return undefined
      return {
        ...schema,
        residentAffinity: {
          types: ['MODEL', 'CLIP', 'VAE', 'CONDITIONING'],
          routes: [{ process: shared || type === 'CheckpointLoaderSimple' ? 'shared' : 'isolated',
            pack: type === 'CheckpointLoaderSimple' ? 'models' : 'conditioning', worker: 'local' }],
        },
      }
    }
    const result = compile({ ...compileInput(document, { kind: 'full' }, resolve), graphFeatures: ['regions', 'typedLiteral'] })
    expect(result.ok).toBe(shared)
    if (!result.ok) {
      const problem = result.diagnostics.find((diagnostic) => diagnostic.code === 'dinksterGraph.residentProcessBoundary')
      expect(problem?.message).toBe("Pack 'conditioning' cannot receive a resident value from pack 'models' in another process; admit the pack to the shared inference process or use the owner's node through an engine-run node on a reference.")
      expect(problem?.anchor?.occurrence?.node).toBe('n1')
      expect(problem?.anchor?.port?.port).toBe('clip')
    }
  })
  it.each([false, true])('honors explicit producer placement instead of an unused compatible route (placed=%s)', (placed) => {
    const resolve: CompileInput['resolve'] = (type) => {
      const schema = backendResolve(type)
      if (!schema) return undefined
      return { ...schema, residentAffinity: {
        types: ['MODEL', 'CLIP', 'VAE', 'CONDITIONING'],
        routes: type === 'CheckpointLoaderSimple' ? [
          { process: 'isolated', pack: 'models', worker: 'local' },
          { process: 'shared', pack: 'models', worker: 'remote', unplaced: false },
        ] : [{ process: 'shared', pack: 'conditioning', worker: 'local' }],
      } }
    }
    const result = compile({ ...compileInput(loadWorkflow('minimal'), { kind: 'full' }, resolve),
      graphFeatures: ['regions', 'typedLiteral'], ...(placed ? { placement: { n0: 'remote' } } : {}),
    })
    expect(result.ok).toBe(placed)
    if (!result.ok) expect(result.diagnostics.some((problem) => problem.code === 'dinksterGraph.residentProcessBoundary')).toBe(true)
  })
  it.each([25, 29.97, undefined])('stamps numeric-union widget value %s without changing concrete numerics', (value) => {
    const schema = parseDinksterSchema('Numeric', {
      schemaVersion: 2,
      nodeType: 'Numeric',
      outputNode: true,
      body: [
        { kind: 'input', id: 'frame_rate', type: { kind: 'union', types: ['FLOAT', 'INT'] }, required: true, default: 23.976, widget: { type: 'NUMBER', step: 0.01 } },
        { kind: 'input', id: 'count', type: { kind: 'concrete', types: ['INT'] }, required: true, widget: { type: 'NUMBER', min: 0 } },
      ],
    }).schema!
    expect(schema).toBeDefined()
    const base = loadWorkflow('minimal')
    const document: WorkflowDocument = { ...base, graphs: { [base.root]: {
      ...base.graphs[base.root]!, links: {}, nodes: {
        n0: { id: asNodeId('n0'), type: 'Numeric', values: { count: 7, ...(value === undefined ? {} : { frame_rate: value }) } },
      },
    } } }
    const before = structuredClone(document)
    const input = compileInput(document, { kind: 'full' }, () => schema)
    const supported = compile({ ...input, graphFeatures: ['regions', 'typedLiteral'] })
    expect(supported.ok, JSON.stringify(!supported.ok && supported.diagnostics)).toBe(true)
    if (supported.ok) expect(supported.artifact.dinksterGraph?.nodes.n0).toEqual({
      nodeType: 'Numeric', inputs: { frame_rate: { $typed: { type: 'FLOAT', value: value ?? 23.976 } }, count: 7 },
    })
    expect(compile({ ...input, graphFeatures: ['regions'] }).ok).toBe(false)
    const legacy = compile(input)
    expect(legacy.ok).toBe(true)
    if (legacy.ok) expect(legacy.artifact.prompt.n0!.inputs).toEqual({ frame_rate: value ?? 23.976, count: 7 })
    expect(document).toEqual(before)
  })

  it.each([
    { severity: undefined, fixed: false, accepted: false, level: 'error' },
    { severity: undefined, fixed: true, accepted: true, level: 'warning' },
    { severity: 'warning', fixed: false, accepted: true, level: 'warning' },
    { severity: 'warning', fixed: true, accepted: true, level: 'warning' },
    { severity: 'error', fixed: false, accepted: false, level: 'error' },
    { severity: 'error', fixed: true, accepted: false, level: 'error' },
  ] as const)('honors rule severity $severity with fix=$fixed without changing the workflow', ({ severity, fixed, accepted, level }) => {
    const fix = fixed ? [{ step: 'Set', row: 'w', value: { value: 6 } }] : []
    const schema = parseDinksterSchema('Ruled', {
      schemaVersion: 2,
      nodeType: 'Ruled',
      outputNode: true,
      body: [
        { kind: 'input', id: 'w', type: { kind: 'concrete', types: ['INT'] }, required: true, default: 3, widget: { type: 'NUMBER', min: 0 } },
        { kind: 'input', id: 'h', type: { kind: 'concrete', types: ['INT'] }, required: true, default: 3, widget: { type: 'NUMBER', min: 0 } },
      ],
      validate: [
        { check: { formula: 'w <= 6' }, message: 'Width must be 6 or less', fix, ...(fixed ? { fixLabel: 'Use 6' } : {}), ...(severity === undefined ? {} : { severity }) },
        { check: { formula: 'w + h <= 10' }, message: 'Too big', fix, ...(fixed ? { fixLabel: 'Use 6' } : {}), ...(severity === undefined ? {} : { severity }) },
        { check: { formula: '1 // 0 > 0' }, message: 'Unknown checks pass', ...(severity === undefined ? {} : { severity }) },
      ],
    } as never).schema!
    const base = loadWorkflow('minimal')
    const document: WorkflowDocument = { ...base, graphs: { [base.root]: {
      ...base.graphs[base.root]!, links: {}, nodes: { n0: { id: asNodeId('n0'), type: 'Ruled', values: { w: 7, h: 4 } } },
    } } }
    const rules = (diagnostics: readonly Diagnostic[]) => diagnostics.filter((item) => item.code === 'node.rule.failed')
      .map((item) => [item.severity, item.refs, item.data])

    const before = structuredClone(document)
    const result = compile(compileInput(document, { kind: 'full' }, () => schema))
    expect(result.ok).toBe(accepted)
    expect(rules(result.ok ? result.artifact.diagnostics : result.diagnostics)).toEqual([
      [level, [{ graphId: base.root, nodeId: 'n0', portId: 'w', valueKey: 'w', direction: 'input' }], { rule: 0, hasFix: fixed, fields: ['w'], nodeMessage: 'Width must be 6 or less' }],
      [level, [{ graphId: base.root, nodeId: 'n0' }], { rule: 1, hasFix: fixed, fields: ['w', 'h'], nodeMessage: 'Too big' }],
    ])
    expect(document).toEqual(before)
  })

  it('requires explicit supported type stamps for nonconcrete additional literals', () => {
    const schema = parseDinksterSchema('Authored', {
      schemaVersion: 2, nodeType: 'Authored', outputNode: true, additionalInputs: { kind: 'wildcard' }, body: [],
    }).schema!
    const base = loadWorkflow('minimal')
    for (const [value, features, accepted] of [
      [7, ['typedLiteral'], false],
      [{ $typed: { type: 'INT', value: 7 } }, [], false],
      [{ $typed: { type: 'INT', value: 7 } }, ['typedLiteral'], true],
    ] as const) {
      const document: WorkflowDocument = { ...base, graphs: { [base.root]: {
        ...base.graphs[base.root]!, links: {}, nodes: {
          n0: { id: asNodeId('n0'), type: 'Authored', values: { index: value }, additionalInputs: ['index'] },
        },
      } } }
      const result = compile({ ...compileInput(document, { kind: 'full' }, () => schema), graphFeatures: features })
      expect(result.ok).toBe(accepted)
      if (!result.ok) expect(result.diagnostics.map((item) => item.code)).toContain('compile.value.additionalInputType')
      else expect(result.artifact.prompt.n0!.inputs.index).toEqual({ $typed: { type: 'INT', value: 7 } })
    }
  })

  it('compiles explicit extra membership without deriving ports from dormant values', () => {
    const schema = parseDinksterSchema('Authored', {
      schemaVersion: 2,
      nodeType: 'Authored',
      outputNode: true,
      additionalInputs: { kind: 'concrete', types: ['INT'] },
      body: [{ kind: 'input', id: 'choice', type: { kind: 'concrete', types: ['COMBO'] }, widget: { type: 'COMBO', editableOptions: true, options: [] } }],
    }).schema!
    const base = loadWorkflow('minimal')
    const document = (additionalInputs: readonly string[]): WorkflowDocument => ({
      ...base,
      graphs: { [base.root]: {
        ...base.graphs[base.root]!, links: {},
        nodes: { n0: { id: asNodeId('n0'), type: 'Authored', values: { choice: 'outside', index: 7, unused: 42 }, additionalInputs,
          dynamic: { choice: { options: ['same', 'same'] } } } },
      } },
    })
    const withIndex = document(['index'])
    const withoutIndex = document([])
    const result = compile(compileInput(withIndex, { kind: 'full' }, () => schema))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.artifact.prompt['n0']!.inputs).toEqual({ choice: 'outside', index: 7 })
    const omitted = compile(compileInput(withoutIndex, { kind: 'full' }, () => schema))
    expect(omitted.ok).toBe(true)
    if (omitted.ok) expect(omitted.artifact.prompt['n0']!.inputs).toEqual({ choice: 'outside' })
    expect(semanticHashOf(withIndex)).not.toBe(semanticHashOf(withoutIndex))
  })

  it('strips virtual notes without changing the execution prompt or semantic hash', () => {
    const base = loadWorkflow('exec-basic')
    const graph = base.graphs[base.root]!
    const withNote: WorkflowDocument = {
      ...base,
      graphs: {
        ...base.graphs,
        [base.root]: {
          ...graph,
          nodes: {
            ...graph.nodes,
            note: {
              id: asNodeId('note'),
              type: 'dinkster.note',
              virtual: true,
              values: { text: 'not executable' },
            },
          },
        },
      },
    }
    const resolve = (type: string) => coreVirtualNodeKind(type)?.schema ?? backendResolve(type)
    const expected = compile(compileInput(base, { kind: 'full' }, resolve))
    const actual = compile(compileInput(withNote, { kind: 'full' }, resolve))
    expect(expected.ok).toBe(true)
    expect(actual.ok).toBe(true)
    if (!expected.ok || !actual.ok) return
    expect(actual.artifact.prompt).toEqual(expected.artifact.prompt)
    const isVirtualType = (type: string) => resolve(type)?.virtual === true
    expect(semanticHashOf(withNote, isVirtualType)).toBe(semanticHashOf(base, isVirtualType))
  })

  it.each(['exec-basic', 'exec-subgraph'] as const)('%s compiles to the expected prompt', (name) => {
    const doc = loadWorkflow(name)
    const expected = readJson(`fixtures/prompts/${name}.expected.json`)
    const result = compile(compileInput(doc))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.fromEntries(Object.entries(result.artifact.prompt)
      .map(([id, { outputIds, ...node }]) => {
        expect(outputIds).toEqual(['out0'])
        return [id, node]
      }))).toEqual(expected)
    expect(result.artifact.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
  })

  it('provenance maps runtime ids back to occurrences (subgraph)', () => {
    const result = compile(compileInput(loadWorkflow('exec-subgraph')))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.artifact.provenance.toSource['n0.n0']).toBe('n0.n0')
    expect(result.artifact.provenance.fromSource['n1']).toEqual(['n1'])
  })

})

// ---------------------------------------------------------------------------
// Document surgery helpers (fixtures are readonly; tests build variants)
// ---------------------------------------------------------------------------

type Mutable = Record<string, unknown>
const clone = <T>(v: T): T => structuredClone(v)
/** Deep-clone a fixture as an untyped JSON tree for surgical mutation. */
const mutableWorkflow = (name: string): Mutable =>
  clone(loadWorkflow(name)) as unknown as Mutable

describe('modes', () => {
  it('muted nodes and their links are omitted, with a warning', () => {
    const doc = mutableWorkflow('exec-basic')
    ;((doc['graphs'] as Mutable)['g0'] as Mutable)['nodes'] = {
      ...(((doc['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable),
      n1: { id: 'n1', type: 'PreviewImage', values: {}, mode: 'muted' },
    }
    const result = compile(compileInput(doc as unknown as WorkflowDocument))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt)).toEqual(['n0'])
    expect(result.artifact.diagnostics.some((d) => d.code === 'compile.link.dropped')).toBe(true)
  })

})

describe('named nets', () => {
  it('nets expand to direct links', () => {
    const doc = mutableWorkflow('exec-basic')
    const g0 = (doc['graphs'] as Mutable)['g0'] as Mutable
    g0['links'] = {}
    g0['nets'] = {
      net0: {
        id: 'net0',
        name: 'img',
        source: { node: 'n0', port: 'out0' },
        sinks: [{ node: 'n1', port: 'images' }],
      },
    }
    const result = compile(compileInput(doc as unknown as WorkflowDocument))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['n1']!.inputs['images']).toEqual(['n0', 0])
  })
})

describe('partial execution scope', () => {
  const withDisconnectedInvalidNode = (): WorkflowDocument => {
    const doc = mutableWorkflow('exec-basic')
    const nodes = ((doc['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable
    nodes['invalid'] = { id: 'invalid', type: 'PreviewImage', values: {} }
    return doc as unknown as WorkflowDocument
  }

  it('includes only the upstream closure and sets partialTargets', () => {
    // exec-basic + a second, disconnected branch that must be excluded.
    const doc = mutableWorkflow('exec-basic')
    const g0 = (doc['graphs'] as Mutable)['g0'] as Mutable
    const nodes = g0['nodes'] as Mutable
    nodes['n3'] = { id: 'n3', type: 'EmptyImage', values: { width: 8, height: 8, batch_size: 1, color: 0 } }
    nodes['n4'] = { id: 'n4', type: 'PreviewImage', values: {} }
    ;(g0['links'] as Mutable)['l5'] = { id: 'l5', from: { node: 'n3', port: 'out0' }, to: { node: 'n4', port: 'images' } }
    const scope: ExecutionScope = {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n1') }],
    }
    const result = compile(compileInput(doc as unknown as WorkflowDocument, scope))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['n0', 'n1'])
    expect(result.artifact.partialTargets).toEqual(['n1'])
  })

  it('ignores a missing required input outside the partial closure', () => {
    const result = compile(compileInput(withDisconnectedInvalidNode(), {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n1') }],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.diagnostics.filter((d) => d.code === 'compile.input.missing')).toEqual([])
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['n0', 'n1'])
  })

  it('compiles an acyclic partial closure with an unrelated plain-link cycle', () => {
    const doc = mutableWorkflow('exec-basic')
    const g0 = (doc['graphs'] as Mutable)['g0'] as Mutable
    const nodes = g0['nodes'] as Mutable
    const links = g0['links'] as Mutable
    nodes['cycleA'] = { id: 'cycleA', type: 'ImageInvert', values: {} }
    nodes['cycleB'] = { id: 'cycleB', type: 'ImageInvert', values: {} }
    links['cycleAB'] = { id: 'cycleAB', from: { node: 'cycleA', port: 'out0' }, to: { node: 'cycleB', port: 'image' } }
    links['cycleBA'] = { id: 'cycleBA', from: { node: 'cycleB', port: 'out0' }, to: { node: 'cycleA', port: 'image' } }
    const result = compile(compileInput(doc as unknown as WorkflowDocument, {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n1') }],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['n0', 'n1'])
    expect(result.artifact.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
  })

  it('full compile still reports a disconnected node missing a required input', () => {
    const result = compile(compileInput(withDisconnectedInvalidNode()))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const missing = result.artifact.diagnostics.filter((d) => d.code === 'compile.input.missing')
    expect(missing).toHaveLength(1)
    expect(missing[0]?.anchor?.occurrence?.node).toBe('invalid')
    expect(missing[0]?.blocksExecution).toBe(true)
  })

  it('a missing required input inside the partial closure still blocks execution', () => {
    const result = compile(compileInput(withDisconnectedInvalidNode(), {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('invalid') }],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const missing = result.artifact.diagnostics.filter((d) => d.code === 'compile.input.missing')
    expect(missing).toHaveLength(1)
    expect(missing[0]?.anchor?.occurrence?.node).toBe('invalid')
    expect(missing[0]?.blocksExecution).toBe(true)
  })

  it('scopeClosure agrees with compile', () => {
    const doc = loadWorkflow('exec-subgraph')
    const closure = scopeClosure(compileInput(doc))
    expect(closure).toBeDefined()
    expect([...closure!.included].sort()).toEqual(['n0.n0', 'n1'])
  })

  it('scopeClosure with multiple partial targets unions their upstream closures', () => {
    // exec-basic + a disconnected branch; targeting BOTH sinks includes both
    // chains, still excluding nothing that feeds neither.
    const doc = mutableWorkflow('exec-basic')
    const g0 = (doc['graphs'] as Mutable)['g0'] as Mutable
    const nodes = g0['nodes'] as Mutable
    nodes['n3'] = { id: 'n3', type: 'EmptyImage', values: { width: 8, height: 8, batch_size: 1, color: 0 } }
    nodes['n4'] = { id: 'n4', type: 'PreviewImage', values: {} }
    nodes['n5'] = { id: 'n5', type: 'PreviewImage', values: {} }
    ;(g0['links'] as Mutable)['l5'] = { id: 'l5', from: { node: 'n3', port: 'out0' }, to: { node: 'n4', port: 'images' } }
    const scope: ExecutionScope = {
      kind: 'partial',
      targets: [
        { instancePath: [], node: asNodeId('n1') },
        { instancePath: [], node: asNodeId('n4') },
      ],
    }
    const closure = scopeClosure(compileInput(doc as unknown as WorkflowDocument, scope))
    expect(closure).toBeDefined()
    expect([...closure!.included].sort()).toEqual(['n0', 'n1', 'n3', 'n4'])
  })
})

describe('value handling', () => {
  it('loads saved values by input id after reordering and fills added inputs without changing the node id', () => {
    const base = loadWorkflow('minimal')
    const saved: WorkflowDocument = { ...base, graphs: { [base.root]: {
      ...base.graphs[base.root]!, links: {}, nodes: {
        n0: { id: asNodeId('n0'), type: 'Evolving', values: { width: 37, height: 91, mode: 'nearest' } },
      },
    } } }
    const loaded = loadDocument(JSON.parse(JSON.stringify(saved)))
    expect(loaded.document).toBeDefined()
    for (const expanded of [false, true]) {
      const schema = parseDinksterSchema('Evolving', {
        schemaVersion: 2,
        nodeType: 'Evolving',
        outputNode: true,
        body: [
          { kind: 'input', id: 'mode', type: { kind: 'concrete', types: ['COMBO'] }, required: true,
            default: 'linear', widget: { type: 'COMBO', options: expanded ? ['linear', 'cubic', 'nearest'] : ['linear', 'nearest'] } },
          { kind: 'input', id: 'height', type: { kind: 'concrete', types: ['INT'] }, required: true, default: 512, widget: { type: 'NUMBER', min: 1 } },
          ...(expanded ? [{ kind: 'input', id: 'batch', type: { kind: 'concrete', types: ['INT'] }, required: true, default: 3, widget: { type: 'NUMBER', min: 1 } }] : []),
          { kind: 'input', id: 'width', type: { kind: 'concrete', types: ['INT'] }, required: true, default: 512, widget: { type: 'NUMBER', min: 1 } },
        ],
      }).schema!
      expect(schema).toBeDefined()
      const result = compile(compileInput(loaded.document!, { kind: 'full' }, () => schema))
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) throw new Error('saved additive workflow must compile')
      expect(result.artifact.prompt.n0!.class_type).toBe('Evolving')
      expect(result.artifact.prompt.n0!.inputs).toEqual({
        width: 37, height: 91, mode: 'nearest', ...(expanded ? { batch: 3 } : {}),
      })
    }
    expect(loaded.document!.graphs[base.root]!.nodes.n0!.values).toEqual({ width: 37, height: 91, mode: 'nearest' })
  })

  it('leaves an empty save target out so its declared default applies, and sends Project default as stored', () => {
    const schema: NodeSchema = {
      type: 'Save', displayName: 'Save', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'target', type: { kind: 'concrete', name: 'SAVE_TARGET' }, optional: true,
        widget: { widgetType: 'SAVE_TARGET', options: {}, default: { prefix: 'ComfyUI' } } }],
    }
    const sent = (target: Json) => {
      const loaded = loadDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'save-target', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: { n0: { id: 'n0', type: 'Save', values: { target } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
        view: { graphs: { g0: { nodes: { n0: { position: { x: 0, y: 0 } } } } } },
      })
      expect(loaded.document, JSON.stringify(loaded)).toBeDefined()
      const result = compile(compileInput(loaded.document!, { kind: 'full' }, () => schema))
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) throw new Error('save target workflow must compile')
      return result.artifact.prompt['n0']!.inputs['target']
    }
    expect(sent(null)).not.toBeNull()
    expect(sent(null)).toEqual({ prefix: 'ComfyUI' })
    expect(sent({ prefix: 'renders/portrait' })).toEqual({ prefix: 'renders/portrait' })
    expect(sent({ mount: 'archive', prefix: 'renders/portrait' })).toEqual({ mount: 'archive', prefix: 'renders/portrait' })
  })

  it('unknown value keys warn and are dropped', () => {
    const doc = mutableWorkflow('exec-basic')
    const nodes = ((doc['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable
    ;((nodes['n0'] as Mutable)['values'] as Mutable)['not_an_input'] = 42
    const result = compile(compileInput(doc as unknown as WorkflowDocument))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['n0']!.inputs['not_an_input']).toBeUndefined()
    expect(result.artifact.diagnostics.some((d) => d.code === 'compile.value.unknownInput')).toBe(true)
  })

  it('missing widget values fall back to schema defaults', () => {
    const doc = mutableWorkflow('exec-basic')
    const nodes = ((doc['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable
    ;(nodes['n0'] as Mutable)['values'] = { width: 64, height: 64 } // drop batch_size + color
    const result = compile(compileInput(doc as unknown as WorkflowDocument))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const inputs = result.artifact.prompt['n0']!.inputs
    expect(inputs['batch_size']).toBeDefined()
    expect(inputs['color']).toBeDefined()
  })

  it('leaves an automatic field with nothing stored for the engine to work out', () => {
    const resolve: CompileInput['resolve'] = (type) => {
      const schema = backendResolve(type)
      if (type !== 'EmptyImage' || schema === undefined) return schema
      const body = schema.body.map((row) =>
        row.kind !== 'input' || (row.id !== 'batch_size' && row.id !== 'color') ? row
          // batch_size cannot be worked out: that warning is the canvas's, not the compile's.
          : { ...row, automatic: { formula: row.id === 'color' ? 'width' : 'missing_name' } })
      return { ...schema, body }
    }
    const doc = mutableWorkflow('exec-basic')
    const nodes = ((doc['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable
    ;(nodes['n0'] as Mutable)['values'] = { width: 64, height: 64, color: 5 }
    const result = compile(compileInput(doc as unknown as WorkflowDocument, { kind: 'full' }, resolve))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const inputs = result.artifact.prompt['n0']!.inputs
    expect(inputs['batch_size']).toBeUndefined()
    expect(inputs['color']).toBe(5)
    expect(result.artifact.diagnostics.some((d) => d.code === 'compile.input.missing' || d.code === 'automatic.default')).toBe(false)
  })

  it('keeps the lookup call it made for each automatic field it leaves for the engine', () => {
    const callsOf = (values: Record<string, unknown>, hidden = false) => {
      const resolve: CompileInput['resolve'] = (type) => {
        const schema = backendResolve(type)
        if (type !== 'EmptyImage' || schema === undefined) return schema
        const automatic: Record<string, unknown> = { batch_size: { lookup: 'sizes.batch', args: ['width'] }, color: { formula: 'width * 2' } }
        return { ...schema, body: schema.body.map((row) => row.kind !== 'input' || automatic[row.id] === undefined ? row
          : { ...row, automatic: automatic[row.id], ...(hidden ? { visible: { formula: 'width > 100' } } : {}) }) } as NodeSchema
      }
      const doc = mutableWorkflow('exec-basic')
      ;((((doc['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable)['n0'] as Mutable)['values'] = values
      const result = compile({ ...compileInput(doc as unknown as WorkflowDocument, { kind: 'full' }, resolve), lookupAnswers: () => ({ state: 'ready', answer: 3 }) })
      return result.ok ? result.artifact.automaticCalls : 'failed'
    }
    const kept = [{ runtimeNodeId: 'n0', inputId: 'batch_size', lookup: 'sizes.batch', args: [24] }]
    // A formula makes no call; a stored value is not automatic; a field its visible hides is still worked out by the run.
    expect(callsOf({ width: 24, height: 64 })).toEqual(kept)
    expect(callsOf({ width: 24, height: 64, batch_size: 2 })).toBeUndefined()
    expect(callsOf({ width: 24, height: 64 }, true)).toEqual(kept)
  })

  it('passes on what a tapped automatic field shows, warning on the field only when that is its default', () => {
    const picked = { digest: `blake3:${'a'.repeat(64)}`, name: 'source.png', size: 12, mediaType: 'image/png', virtualPath: '' }
    const resolve: CompileInput['resolve'] = (type) => {
      const schema = backendResolve(type)
      if (type !== 'EmptyImage' || schema === undefined) return schema
      const automatic: Record<string, unknown> = {
        color: { formula: 'width * 2' },
        batch_size: { lookup: 'sizes.batch', args: ['width'] },
        height: { formula: 'missing_name' },
      }
      const body = [
        ...schema.body.map((row) =>
          row.kind !== 'input' || automatic[row.id] === undefined ? row : { ...row, automatic: automatic[row.id] }),
        { kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: true },
        { kind: 'input', id: 'decoded', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 0 }, automatic: { formula: 'width(file)' } },
      ]
      return { ...schema, body } as NodeSchema
    }
    const tapped = (tap: string, lookupAnswers?: CompileInput['lookupAnswers'], fileFacts?: CompileInput['fileFacts']) => {
      const doc = mutableWorkflow('exec-basic')
      const graph = (doc['graphs'] as Mutable)['g0'] as Mutable
      const nodes = graph['nodes'] as Mutable
      ;(nodes['n0'] as Mutable)['values'] = { width: 24, file: picked }
      nodes['n2'] = { id: 'n2', type: 'EmptyImage', title: 'Retime 2', values: { width: 8, height: 64, batch_size: 1, color: 0 } }
      graph['links'] = {
        l2: { id: 'l2', from: { node: 'n2', port: 'out0' }, to: { node: 'n1', port: 'images' } },
        l3: { id: 'l3', from: { node: 'n0', tap }, to: { node: 'n2', port: 'width' } },
      }
      const result = compile({ ...compileInput(doc as unknown as WorkflowDocument, { kind: 'full' }, resolve),
        ...(lookupAnswers !== undefined ? { lookupAnswers } : {}), ...(fileFacts !== undefined ? { fileFacts } : {}) })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) return undefined
      return {
        width: result.artifact.prompt['n2']!.inputs['width'],
        warnings: result.artifact.diagnostics.filter((d) => d.code === 'automatic.tapDefault').map((d) => [d.message, d.anchor?.port]),
        taps: result.artifact.automaticTaps,
      }
    }
    const answer = (state: LookupAnswerState): CompileInput['lookupAnswers'] => (lookup, args) =>
      lookup === 'sizes.batch' && JSON.stringify(args) === '[24]' ? state : undefined
    const batchDefault = [['Could not work out batch size. Retime 2 gets the default, 1.', { node: 'n0', port: 'batch_size' }]]
    // Every value passed on is kept with the run, keyed as the run records the field's own node.
    const tapOf = (inputId: string, value: Json) => [{ runtimeNodeId: 'n0', inputId, value, receiverRuntimeId: 'n2', receiver: 'Retime 2' }]
    expect(tapped('color')).toEqual({ width: 48, warnings: [], taps: tapOf('color', 48) })
    expect(tapped('decoded', undefined, (digest) => digest === picked.digest ? { width: 13 } : undefined))
      .toEqual({ width: 13, warnings: [], taps: tapOf('decoded', 13) })
    expect(tapped('decoded')).toEqual({ width: 0, taps: tapOf('decoded', 0), warnings: [
      ['Could not work out decoded. Retime 2 gets the default, 0.', { node: 'n0', port: 'decoded' }],
    ] })
    // A kept answer is what the row shows, fresh or not.
    expect(tapped('batch_size', answer({ state: 'ready', answer: 3 }))).toEqual({ width: 3, warnings: [], taps: tapOf('batch_size', 3) })
    expect(tapped('batch_size', answer({ state: 'stale', answer: 4, reason: 'failed' }))).toEqual({ width: 4, warnings: [], taps: tapOf('batch_size', 4) })
    // Loading, no editor answers at all, and a failed lookup pass on the default.
    expect(tapped('batch_size', answer({ state: 'loading' }))).toEqual({ width: 1, warnings: batchDefault, taps: tapOf('batch_size', 1) })
    expect(tapped('batch_size')).toEqual({ width: 1, warnings: batchDefault, taps: tapOf('batch_size', 1) })
    expect(tapped('batch_size', answer({ state: 'unavailable', reason: 'failed' }))).toEqual({ width: 1, warnings: batchDefault, taps: tapOf('batch_size', 1) })
    // A stored value is not automatic: nothing is kept.
    expect(tapped('width')?.taps).toBeUndefined()
    expect(tapped('height')?.warnings.map(([message]) => message)).toEqual([expect.stringMatching(/^Could not work out height\. Retime 2 gets the default, \d+\.$/)])
  })

  it('has a formula read for a field with no default what the run is sent for it', () => {
    const field = (id: string, name: string, widget: Record<string, unknown>, optional = false) =>
      ({ kind: 'input', id, type: { kind: 'concrete', name }, optional, widget })
    const read = ['num', 'text', 'pick', 'opt', 'hid', 'hid_def', 'secret', 'boxed', 'boxed_secret', 'limited', 'many', 'authored']
    const resolve: CompileInput['resolve'] = (type) => {
      const schema = backendResolve(type)
      if (type !== 'EmptyImage' || schema === undefined) return schema
      const body = [
        ...schema.body,
        field('num', 'INT', { widgetType: 'INT', options: { min: 16, max: 64 } }),
        field('text', 'STRING', { widgetType: 'STRING', options: {} }),
        field('pick', 'COMBO', { widgetType: 'COMBO', options: { options: ['slow', 'fast'] } }),
        field('opt', 'INT', { widgetType: 'INT', options: { min: 5 } }, true),
        // Looked-up limits, authored options and members past an optional minimum change what compile sends.
        // A row its visible hides is sent what it would be sent if shown; a field declared hidden only what it stores.
        { ...field('hid', 'INT', { widgetType: 'INT', options: { min: 7 } }), visible: { formula: 'width > 100' } },
        { ...field('hid_def', 'INT', { widgetType: 'INT', options: { min: 7 }, default: 9 }), visible: { formula: 'width > 100' } },
        { ...field('secret', 'INT', { widgetType: 'INT', options: { min: 4 } }), hidden: true },
        { kind: 'section', id: 'box', visible: { formula: 'width > 100' }, rows: [
          field('boxed', 'INT', { widgetType: 'INT', options: { min: 6 } }),
          { ...field('boxed_secret', 'INT', { widgetType: 'INT', options: { min: 5 } }), hidden: true },
        ] },
        field('limited', 'INT', { widgetType: 'INT', options: {}, looked: { min: { formula: 'width + 1' } } }),
        field('authored', 'COMBO', { widgetType: 'COMBO', options: { options: ['declared'] }, editableOptions: true }),
        {
          kind: 'group', id: 'many', minMembers: 1, optionalAfterMinimum: true, grows: 'button',
          keys: { kind: 'numbered', prefix: 'm', start: 0, pad: 0 },
          member: [field('entry', 'INT', { widgetType: 'INT', options: { min: 3 } })],
        },
        ...read.map((id) => ({ ...field(`reads_${id}`, 'INT', { widgetType: 'INT', options: {}, default: 0 }), automatic: { lookup: `probe.${id}`, args: [id === 'many' ? 'many.entry' : id] } })),
      ]
      return { ...schema, body } as NodeSchema
    }
    const doc = mutableWorkflow('exec-basic')
    const nodes = ((doc['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable
    ;(nodes['n0'] as Mutable)['values'] = { width: 64, height: 64, batch_size: 1, color: 0 }
    ;(nodes['n0'] as Mutable)['dynamic'] = { many: { members: ['m0', 'm1'] }, authored: { options: ['first', 'second'] } }
    const asked: Record<string, unknown> = {}
    const lookupAnswers: CompileInput['lookupAnswers'] = (lookup, args) => {
      asked[lookup.slice('probe.'.length)] = args[0]
      return { state: 'ready', answer: 1 }
    }
    const result = compile({ ...compileInput(doc as unknown as WorkflowDocument, { kind: 'full' }, resolve), lookupAnswers })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const inputs = result.artifact.prompt['n0']!.inputs
    // A required field reads its widget's start: the minimum, an empty text, the first option.
    const sent = Object.fromEntries(['num', 'text', 'pick', 'opt', 'hid', 'hid_def', 'secret', 'boxed', 'boxed_secret', 'limited', 'authored', 'many.m0.entry', 'many.m1.entry'].map((id) => [id, inputs[id]]))
    expect(sent).toEqual({ num: 16, text: '', pick: 'slow', opt: undefined, hid: 7, hid_def: 9, secret: undefined, boxed: 6, boxed_secret: undefined, limited: 65, authored: 'first', 'many.m0.entry': 3, 'many.m1.entry': undefined })
    // The lookup is called with what the run is sent; a field sent nothing waits.
    expect(asked).toEqual({ num: 16, text: '', pick: 'slow', hid: 7, hid_def: 9, boxed: 6, limited: 65, authored: 'first', many: [3, null] })
    // Shown, the same rows are sent the same values.
    ;(nodes['n0'] as Mutable)['values'] = { width: 200, height: 64, batch_size: 1, color: 0 }
    const shown = compile({ ...compileInput(doc as unknown as WorkflowDocument, { kind: 'full' }, resolve), lookupAnswers })
    expect(shown.ok && ['hid', 'hid_def', 'secret', 'boxed', 'boxed_secret'].map((id) => shown.artifact.prompt['n0']!.inputs[id])).toEqual([7, 9, undefined, 6, undefined])
  })
})

describe('semantic hash', () => {
  it('ignores view state and titles, tracks values', () => {
    const doc = loadWorkflow('exec-basic')
    const h0 = semanticHashOf(doc)

    const retitled = clone(doc) as unknown as Mutable
    const nodes = ((retitled['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable
    ;(nodes['n0'] as Mutable)['title'] = 'My source'
    ;(retitled['view'] as Mutable)['graphs'] = {}
    expect(semanticHashOf(retitled as unknown as WorkflowDocument)).toBe(h0)

    const changed = clone(doc) as unknown as Mutable
    const cn = ((changed['graphs'] as Mutable)['g0'] as Mutable)['nodes'] as Mutable
    ;((cn['n0'] as Mutable)['values'] as Mutable)['width'] = 128
    expect(semanticHashOf(changed as unknown as WorkflowDocument)).not.toBe(h0)
  })

  it('sha256Hex matches FIPS 180-2 vectors for string and byte input', () => {
    // Insecure-context fallback for crypto.subtle: correctness is pinned to
    // the published SHA-256 test vectors, including a multi-block input.
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
    expect(sha256Hex(new TextEncoder().encode('abc'))).toBe(sha256Hex('abc'))
  })

  it('fnv1a64 hashes each UTF-16 code unit as its low then high byte', () => {
    // Stored runs keep their semantic hashes, so the value of the hash must never change.
    expect(fnv1a64('')).toBe('cbf29ce484222325')
    expect(fnv1a64('abc')).toBe('cec64e155111225d')
    expect(fnv1a64('\u00e9\ud83d\ude00')).toBe('d8d1b753fa691777')
  })
})

// ---------------------------------------------------------------------------
// Dynamic interfaces (groups, choices and type choices in compile)
//
// The compiler resolves values and links by flattened id, submits each input
// under it, sends choice keys as slotVariants and member order as
// outputMembers, and wires outputs by non-ghost output index. These tests pin
// that contract with synthetic schemas (the object_info fixture is
// static-only).
// ---------------------------------------------------------------------------

import type { BodyRow, ChoiceSpec, GroupSpec, InputSpec, NodeSchema, OutputSpec, TypeExpr } from '../src/schema/model.js'

const IMAGE: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
const INT: TypeExpr = { kind: 'concrete', name: 'INT' }
const dynInput = (id: string, extra?: Partial<InputSpec>): InputSpec => ({
  kind: 'input',
  id,
  type: IMAGE,
  optional: false,
  ...extra,
})
const PICK = { kind: 'union', names: ['INT', 'BOOLEAN'] } as const
const BRANCHES = { branch: { members: ['on_false', 'on_true'] } }
const dynOutput = (id: string): OutputSpec => ({ kind: 'output', id, type: IMAGE })
const dynSchemaOf = (type: string, items: BodyRow[]): NodeSchema => ({
  type,
  displayName: type,
  category: 'test',
  source: 'v3',
  isOutputNode: true, // keeps every test node in full scope without sinks
  body: items,
})

const numbered = (prefix: string): GroupSpec['keys'] => ({ kind: 'numbered', prefix, start: 0, pad: 0 })
const group = (id: string, prefix: string, rows: Pick<GroupSpec, 'value' | 'member'>, extra: Partial<GroupSpec> = {}): GroupSpec => ({
  kind: 'group', id, ...rows, keys: numbered(prefix), grows: 'link', minMembers: 0, maxMembers: 4, ...extra,
})
const choice = (id: string, options: ChoiceSpec['options'], extra: Partial<ChoiceSpec> = {}): ChoiceSpec => ({
  kind: 'choice', id, options, shared: [], required: true, ...extra,
})

const dynSchemas: Record<string, NodeSchema> = {
  ImageSrc: dynSchemaOf('ImageSrc', [dynOutput('out')]),
  BooleanSrc: {
    ...dynSchemaOf('BooleanSrc', [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'BOOLEAN' } }]),
    isOutputNode: false,
  },
  MountSrc: dynSchemaOf('MountSrc', [{ kind: 'output', id: 'mount', type: { kind: 'concrete', name: 'MOUNT' } }]),
  Mount: {
    ...dynSchemaOf('Mount', [
      dynInput('value', { type: { kind: 'concrete', name: 'MOUNT' }, optional: true, widget: { widgetType: 'MOUNT', options: {} } }),
      { kind: 'output', id: 'mount', type: { kind: 'concrete', name: 'MOUNT' }, knownValue: { input: 'value' } },
    ]),
    isOutputNode: false,
  },
  MountSink: dynSchemaOf('MountSink', [dynInput('mount', {
    type: { kind: 'concrete', name: 'MOUNT' },
    optional: true,
    widget: {
      widgetType: 'MOUNT',
      options: {},
      default: null,
    },
  })]),
  ComfyImageSrc: dynSchemaOf('ComfyImageSrc', [{
    kind: 'output', id: 'image', type: { kind: 'concrete', name: 'comfy.IMAGE' },
  }]),
  NonOutputImageSrc: { ...dynSchemaOf('NonOutputImageSrc', [dynOutput('out')]), isOutputNode: false },
  Passthrough: dynSchemaOf('Passthrough', [dynInput('in'), dynOutput('out')]),
  TapWidget: dynSchemaOf('TapWidget', [dynInput('value', { widget: { widgetType: 'IMAGE', options: {} } })]),
  Sink: dynSchemaOf('Sink', [dynInput('in')]),
  NonOutputSink: { ...dynSchemaOf('NonOutputSink', [dynInput('in')]), isOutputNode: false },
  AssetLiteral: dynSchemaOf('AssetLiteral', [dynInput('in', {
    widget: { widgetType: 'ASSET', options: {} },
  })]),
  // A group of pins: flattened ids images.image0, images.image1...
  Batcher: dynSchemaOf('Batcher', [
    group('images', 'image', { value: dynInput('image') }, { minMembers: 1, maxMembers: 2 }),
    dynOutput('out'),
  ]),
  // A group of fields: member values live under their flattened ids.
  Weigher: dynSchemaOf('Weigher', [
    group('weights', 'w', { value: dynInput('w', { widget: { widgetType: 'FLOAT', options: {}, default: 0.5 } }) }, { grows: 'filled' }),
  ]),
  NamedRoute: dynSchemaOf('NamedRoute', [
    group('values', 'value', { value: dynInput('value', { optional: true }) }),
    dynOutput('out'),
  ]),
  // A group of outputs followed by a static output (index arithmetic).
  Splitter: dynSchemaOf('Splitter', [
    group('outs', 'o', { value: dynOutput('o') }),
    dynOutput('last'),
  ]),
  CountSplitter: dynSchemaOf('CountSplitter', [
    dynInput('count', {
      type: { kind: 'concrete', name: 'INT' },
      widget: { widgetType: 'INT', options: {}, default: 0 },
    }),
    group('images', '', { value: dynOutput('image') }, { grows: { count: 'count' } }),
  ]),
  CountMultiSplitter: dynSchemaOf('CountMultiSplitter', [
    dynInput('count', {
      type: { kind: 'concrete', name: 'INT' },
      widget: { widgetType: 'INT', options: {}, default: 0 },
    }),
    dynOutput('before'),
    group('images', '', { value: dynOutput('image') }, { grows: { count: 'count' } }),
    dynOutput('after'),
    group('masks', '', { value: dynOutput('mask') }, { grows: { count: 'count' } }),
  ]),
  // Schema-level id collisions: the compiler must reject, never overwrite.
  DupIn: dynSchemaOf('DupIn', [dynInput('x'), dynInput('x')]),
  DupOut: dynSchemaOf('DupOut', [dynOutput('y'), dynOutput('y')]),
  // Static ids containing '#'/'%': the document keys values by the raw id.
  Odd: dynSchemaOf('Odd', [
    dynInput('a#b', { widget: { widgetType: 'FLOAT', options: {}, default: 0 } }),
    dynInput('c%d', { widget: { widgetType: 'FLOAT', options: {}, default: 0 } }),
  ]),
  ExactInteger: dynSchemaOf('ExactInteger', [
    dynInput('seed', {
      type: { kind: 'concrete', name: 'INT' },
      widget: { widgetType: 'INT', options: { min: 0, max: '18446744073709551615' }, default: 0 },
    }),
  ]),
  HiddenProvider: dynSchemaOf('HiddenProvider', [
    dynInput('provider', {
      type: { kind: 'concrete', name: 'COMBO' },
      optional: true,
      widget: {
        widgetType: 'COMBO',
        options: { options: ['vision.depth.v2'] },
        default: 'vision.depth.v2',
      },
      hidden: true,
    }),
  ]),
  DecimalIntegerWildcardSink: dynSchemaOf('DecimalIntegerWildcardSink', [
    dynInput('value', { type: { kind: 'wildcard' } }),
  ]),
  DecimalIntegerFloatSink: dynSchemaOf('DecimalIntegerFloatSink', [
    dynInput('value', { type: { kind: 'concrete', name: 'FLOAT' } }),
  ]),
  // A choice: its key is stored state; option rows flatten as mode.<row>.
  Modal: dynSchemaOf('Modal', [
    choice('mode', [
      { key: 'simple', rows: [dynInput('strength', { widget: { widgetType: 'FLOAT', options: {}, default: 1 } })] },
      {
        key: 'advanced',
        rows: [
          dynInput('strength', { widget: { widgetType: 'FLOAT', options: {}, default: 1 } }),
          dynInput('bias', { widget: { widgetType: 'FLOAT', options: {}, default: 0 } }),
        ],
      },
    ]),
  ]),
  SpecializedSlot: dynSchemaOf('SpecializedSlot', [{
    kind: 'typeChoice',
    id: 'slot',
    variants: [
      { key: 'selected', type: IMAGE, rows: [dynInput('x', { widget: { widgetType: 'FLOAT', options: {}, default: 1 } })] },
      { key: 'other', type: IMAGE, rows: [dynInput('x', { widget: { widgetType: 'FLOAT', options: {}, default: 2 } })] },
      { key: 'empty', type: IMAGE, rows: [] },
    ],
    rows: [],
    required: false,
  }]),
  ItemGroup: dynSchemaOf('ItemGroup', [group('items', 'item', { value: dynInput('value', { optional: true }) })]),
  TapGroup: dynSchemaOf('TapGroup', [group('items', 'item', { value: dynInput('value', { type: INT, optional: true, widget: { widgetType: 'INT', options: {} } }) })]),
  TapChoice: dynSchemaOf('TapChoice', [choice('mode', [
    { key: 'a', rows: [dynInput('amount', { type: INT, optional: true, widget: { widgetType: 'INT', options: {} } })] },
    { key: 'b', rows: [] },
  ])]),
  TapSlot: dynSchemaOf('TapSlot', [{
    kind: 'typeChoice', id: 'model', type: IMAGE, required: false,
    rows: [dynInput('weight', { type: INT, optional: true, widget: { widgetType: 'INT', options: {} } })],
  }]),
  OrderedGroup: dynSchemaOf('OrderedGroup', [group('items', 'item', { value: dynInput('value', { optional: true }) }, { reorderable: true })]),
  NamedGroup: dynSchemaOf('NamedGroup', [{
    kind: 'group', id: 'args', value: dynInput('value'), keys: { kind: 'named', names: ['a', 'b'] }, grows: 'link', minMembers: 1,
  }]),
  RecordGroup: dynSchemaOf('RecordGroup', [
    group('pairs', 'pair', { member: [dynInput('left', { optional: true }), dynInput('right', { optional: true })] }, { maxMembers: 3 }),
  ]),
  ChoiceGroup: dynSchemaOf('ChoiceGroup', [
    group('items', 'item', { member: [choice('mode', [
      { key: 'a', rows: [dynInput('amount', { optional: true })] },
      { key: 'b', rows: [] },
    ])] }, { maxMembers: 3 }),
  ]),
  NestedChoice: dynSchemaOf('NestedChoice', [
    choice('mode', [
      { key: 'none', rows: [] },
      { key: 'batch', rows: [
        group('frames', 'frame', { value: dynInput('value', { optional: true }) }),
        choice('quality', [
          { key: 'draft', rows: [] },
          { key: 'full', rows: [dynInput('steps', { optional: true })] },
        ]),
      ] },
    ]),
  ]),
  PunctuationChoice: dynSchemaOf('PunctuationChoice', [
    choice('mode', [
      { key: 'Flux.2 [pro]', rows: [dynInput('scale', { optional: true })] },
      { key: 'Flux.2 [max]', rows: [] },
    ], { default: 'Flux.2 [pro]' }),
  ]),
  NonFirstDefaultChoice: dynSchemaOf('NonFirstDefaultChoice', [
    choice('mode', [
      { key: 'first', rows: [dynInput('scale', { optional: true })] },
      { key: 'descriptor default', rows: [] },
    ], { default: 'descriptor default' }),
  ]),
  OpenSlot: dynSchemaOf('OpenSlot', [{
    kind: 'typeChoice', id: 'model', type: IMAGE, rows: [dynInput('weight', { optional: true })], required: false,
  }]),
  LazySelector: {
    ...dynSchemaOf('LazySelector', [
      dynInput('switch', { type: PICK, optional: true }),
      { kind: 'group', id: 'branch', value: dynInput('value', { optional: true, lazy: true }), keys: { kind: 'named', names: ['on_false', 'on_true'] }, grows: 'button', minMembers: 1 },
      dynOutput('result'),
    ]),
    selector: { input: 'switch', group: 'branch' },
  },
  Primitive: {
    ...dynSchemaOf('Primitive', [
      dynInput('value', { type: INT, widget: { widgetType: 'INT', options: {}, default: 0, controller: 'after_generate' } }),
      { kind: 'output', id: 'INT', type: INT, knownValue: { input: 'value' } },
    ]),
    isOutputNode: false,
  },
  VarPrimitive: {
    ...dynSchemaOf('VarPrimitive', [
      dynInput('value', { type: { kind: 'variable', templateId: 'T' } }),
      { kind: 'output', id: 'out', type: { kind: 'variable', templateId: 'T' }, knownValue: { input: 'value' } },
    ]),
    isOutputNode: false,
  },
  Choice: {
    ...dynSchemaOf('Choice', [
      dynInput('value', { type: { kind: 'concrete', name: 'COMBO' }, widget: { widgetType: 'COMBO', options: { options: ['euler', 'dpm'] } } }),
      { kind: 'output', id: 'COMBO', type: { kind: 'concrete', name: 'COMBO' }, knownValue: { input: 'value' } },
    ]),
    isOutputNode: false,
  },
  SamplerSink: dynSchemaOf('SamplerSink', [dynInput('sampler', { type: { kind: 'concrete', name: 'COMBO' }, widget: { widgetType: 'COMBO', options: { options: ['euler', 'dpm'] } } })]),
  IntSrc: { ...dynSchemaOf('IntSrc', [{ kind: 'output', id: 'out', type: INT }]), isOutputNode: false },
  AnyValue: dynSchemaOf('AnyValue', [dynInput('value', { type: { kind: 'variable', templateId: 'T' }, optional: true })]),
  IntSink: dynSchemaOf('IntSink', [dynInput('steps', { type: INT, widget: { widgetType: 'INT', options: {}, default: 20 } })]),
  Switch: {
    ...dynSchemaOf('Switch', [
      dynInput('pick', { type: PICK, optional: true }),
      { kind: 'group', id: 'branch', value: dynInput('value', { optional: true, lazy: true }), keys: { kind: 'named', names: ['a', 'b', 'c'] }, grows: 'button', minMembers: 1 },
      dynOutput('result'),
    ]),
    selector: { input: 'pick', group: 'branch' },
  },
  NamedSwitch: {
    ...dynSchemaOf('NamedSwitch', [
      dynInput('pick', { type: { kind: 'union', names: ['INT', 'BOOLEAN', 'STRING', 'COMBO'] }, optional: true }),
      dynInput('names', { type: { kind: 'list', element: { kind: 'concrete', name: 'STRING' } }, optional: true, hidden: true }),
      { kind: 'group', id: 'branch', value: dynInput('value', { optional: true, lazy: true }), keys: { kind: 'named', names: ['a', 'b', 'c'] }, grows: 'button', minMembers: 1 },
      dynOutput('result'),
    ]),
    selector: { input: 'pick', group: 'branch', names: 'names' },
  },
  TextPrimitive: {
    ...dynSchemaOf('TextPrimitive', [
      dynInput('value', { type: { kind: 'concrete', name: 'STRING' }, widget: { widgetType: 'STRING', options: {}, default: '' } }),
      { kind: 'output', id: 'STRING', type: { kind: 'concrete', name: 'STRING' }, knownValue: { input: 'value' } },
    ]),
    isOutputNode: false,
  },
  TextSrc: { ...dynSchemaOf('TextSrc', [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'STRING' } }]), isOutputNode: false },
  ModeSwitch: {
    ...dynSchemaOf('ModeSwitch', [
      dynInput('pick', { type: PICK, optional: true, widget: { widgetType: 'COMBO', options: {}, controller: 'after_generate', controllerInitial: 'fixed' } }),
      { kind: 'group', id: 'branch', value: dynInput('value', { optional: true, lazy: true }), keys: { kind: 'named', names: ['a', 'b'] }, grows: 'button', minMembers: 1 },
      dynOutput('result'),
    ]),
    selector: { input: 'pick', group: 'branch' },
  },
  'comfy.ResizeImageMaskNode': parseDinksterSchema(
    'comfy.ResizeImageMaskNode',
    { ...readJson('fixtures/dinkster-resize-image-mask-wire16.json') as DinksterWireSchema, schemaVersion: 2 },
  ).schema!,
}
const dynResolve = (type: string) => dynSchemas[type]

type DynNode = {
  type: string
  values?: Record<string, unknown>
  dynamic?: Record<string, unknown>
  controllers?: Record<string, string>
  mode?: 'active' | 'muted' | 'bypassed'
  title?: string
}
type DynEnd =
  | [node: string, port: string]
  | { reroute: string }
  | { node: string; tap: string }
const dynDoc = (parts: {
  nodes: Record<string, DynNode>
  links?: [from: DynEnd, to: DynEnd][]
  reroutes?: string[]
  nets?: [name: string, source: [node: string, port: string], sinks: [node: string, port: string][]][]
  boundary?: { inputs?: unknown[]; outputs?: unknown[] }
  subgraphs?: Record<string, {
    nodes: Record<string, DynNode>
    links?: [from: DynEnd, to: DynEnd][]
    reroutes?: string[]
    boundary: { inputs?: unknown[]; outputs?: unknown[] }
  }>
}): WorkflowDocument => {
  const end = (e: DynEnd) => Array.isArray(e)
    ? { node: e[0], port: e[1] }
    : e
  const defOf = (
    id: string,
    nodes: Record<string, DynNode>,
    links: [DynEnd, DynEnd][],
    boundary?: { inputs?: unknown[]; outputs?: unknown[] },
    reroutes: readonly string[] = [],
  ): unknown => ({
    id,
    name: id,
    nodes: Object.fromEntries(
      Object.entries(nodes).map(([nid, n]) => [
        nid,
        { id: nid, type: n.type, values: n.values ?? {}, ...(n.dynamic ? { dynamic: n.dynamic } : {}), ...(n.controllers ? { controllers: n.controllers } : {}), ...(n.mode ? { mode: n.mode } : {}), ...(n.title ? { title: n.title } : {}) },
      ]),
    ),
    links: Object.fromEntries(links.map((l, i) => [`l${i}`, { id: `l${i}`, from: end(l[0]), to: end(l[1]) }])),
    nets: id === 'g0' ? Object.fromEntries((parts.nets ?? []).map(([name, source, sinks]) => [name, {
      name, source: end(source), sinks: sinks.map((sink) => end(sink)),
    }])) : {},
    reroutes: Object.fromEntries(reroutes.map((reroute) => [reroute, { id: reroute }])),
    nextOrdinal: 100,
    ...(boundary ? { boundary: boundaryOf((boundary.inputs ?? []) as BoundaryItem[], (boundary.outputs ?? []) as BoundaryItem[]) } : {}),
  })
  const graphs: Record<string, unknown> = {
    g0: defOf('g0', parts.nodes, parts.links ?? [], undefined, parts.reroutes),
  }
  for (const [id, sub] of Object.entries(parts.subgraphs ?? {})) {
    graphs[id] = defOf(id, sub.nodes, sub.links ?? [], sub.boundary, sub.reroutes)
  }
  return {
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: 'test-lineage',
    root: 'g0',
    graphs,
    view: { graphs: {} },
  } as unknown as WorkflowDocument
}

const dynCompile = (doc: WorkflowDocument, scope: ExecutionScope = { kind: 'full' }) =>
  compile({ ...compileInput(doc, scope), resolve: dynResolve })

it('warns for cleared required file lists without rejecting optional or non-file empty lists', () => {
  const file: TypeExpr = { kind: 'asset', element: IMAGE }
  const list: TypeExpr = { kind: 'list', element: file }
  const schema = dynSchemaOf('Files', [
    dynInput('required', { type: list, widget: { widgetType: 'ASSET', options: {} } }),
    dynInput('optional', { type: list, optional: true, widget: { widgetType: 'ASSET', options: {} } }),
    dynInput('single', { type: file, widget: { widgetType: 'ASSET', options: {} } }),
    dynInput('numbers', { type: { kind: 'list', element: INT } }),
  ])
  for (const element of [file, { kind: 'concrete', name: 'ASSET' }] as const) {
    const resolve = () => ({ ...schema, body: schema.body.map((row) =>
      row.kind === 'input' && (row.id === 'required' || row.id === 'optional')
        ? { ...row, type: { kind: 'list' as const, element } } : row) })
    const run = (values: Record<string, unknown>) => {
      const result = compile({ ...compileInput(dynDoc({ nodes: { files: { type: 'Files', values } } })), resolve })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
      return result.artifact.diagnostics.filter((diagnostic) => diagnostic.code === 'compile.input.missing')
    }
    const cleared = run({ required: [], optional: [], single: null, numbers: [] })
    const unset = run({ single: null, numbers: [] })
    expect(cleared).toEqual(unset)
    expect(cleared.map((diagnostic) => diagnostic.anchor?.port?.port)).toEqual(['required', 'single'])
    expect(cleared.every((diagnostic) => diagnostic.blocksExecution)).toBe(true)
  }
  const native = parseDinksterSchema('LoadVideo', {
    schemaVersion: 2, nodeType: 'LoadVideo', outputNode: true, body: [
      { kind: 'input', id: 'file', required: true, type: { kind: 'union', types: ['ASSET', 'VIDEO'] },
        widget: { type: 'ASSET', kind: 'media/video', accept: ['video/*'], allowUpload: true },
        sourceFilename: { kind: 'media/video', category: 'input' },
        fileReader: { nodeType: 'LoadVideo', input: 'file', output: 'video' } },
    ],
  }).schema!
  for (const values of [{}, { file: null }]) {
    const result = compile({ ...compileInput(dynDoc({ nodes: { load: { type: 'LoadVideo', values } } })),
      resolve: () => native, graphFeatures: ['typedLiteral', 'absentInput'],
    })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    expect(result.artifact.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['compile.input.missing'])
    expect(result.artifact.diagnostics[0]!.anchor?.port?.port).toBe('file')
  }
})

describe('secret names', () => {
  it('refuses outgoing name taps on active and bypassed nodes, including selected choice fields', () => {
    const concrete = (name: string) => ({ kind: 'concrete', types: [name] })
    const key = { kind: 'input', id: 'key', type: concrete('STRING'), pin: false, default: 'caption-service' }
    const sink = parseDinksterSchema('TextSink', { outputNode: true, body: [
      { kind: 'input', id: 'text', type: concrete('STRING') },
    ] }).schema!
    for (const nested of [false, true]) {
      for (const secret of [false, true]) {
        const field = { ...key, secret }
        const source = parseDinksterSchema('SecretSource', { body: nested
          ? [{ kind: 'choice', id: 'service', options: [{ key: 'caption', rows: [field] }] }]
          : [field],
        }).schema!
        const resolve = (type: string) => type === 'SecretSource' ? source : type === 'TextSink' ? sink : undefined
        for (const mode of ['active', 'bypassed'] as const) {
          const document = dynDoc({ nodes: {
            source: { type: 'SecretSource', mode, ...(nested ? { dynamic: { service: { selected: 'caption' } } } : {}) },
            sink: { type: 'TextSink' },
          }, links: [[{ node: 'source', tap: nested ? 'service.key' : 'key' }, ['sink', 'text']]] })
          const result = compile(compileInput(document, { kind: 'full' }, resolve))
          if (!secret) {
            expect(result.ok && result.artifact.prompt['sink']!.inputs['text']).toBe('caption-service')
            continue
          }
          expect(result.ok).toBe(false)
          if (result.ok) throw new Error('A secret-name tap reached a run')
          expect(result.diagnostics.some((diagnostic) => diagnostic.severity === 'error'
            && diagnostic.code === 'compile.tap.secret'), JSON.stringify({ nested, mode, diagnostics: result.diagnostics })).toBe(true)
        }
      }
    }
  })
})

it('subgraph lookups read the effective submitted value of an unshown inner sibling', () => {
  const probe = (id: string, arg: string) => dynInput(id, {
    type: { kind: 'concrete', name: 'COMBO' }, widget: {
      widgetType: 'COMBO', options: { options: ['ok'] },
      looked: { options: { lookup: 'probe.options', args: [arg] } },
    },
  })
  const siblings = ['limited', 'authored', 'hid', 'secret']
  const schema = dynSchemaOf('Picker', [
    dynInput('limited', { type: INT, widget: { widgetType: 'INT', options: {}, looked: { min: { formula: '2 + 5' } } } }),
    dynInput('authored', { type: { kind: 'concrete', name: 'COMBO' }, widget: {
      widgetType: 'COMBO', options: { options: ['declared'] }, editableOptions: true,
    } }),
    dynInput('hid', { type: INT, visible: { formula: 'False' }, widget: { widgetType: 'INT', options: { min: 9 } } }),
    dynInput('secret', { type: INT, hidden: true, widget: { widgetType: 'INT', options: { min: 13 } } }),
    ...siblings.map((id) => probe(`reads_${id}`, id)),
    group('g', 'm', { member: [
      dynInput('entry', { type: INT, widget: { widgetType: 'INT', options: { min: 3 } } }),
      probe('pick', 'entry'),
    ] }, { grows: 'button', minMembers: 1, optionalAfterMinimum: true }),
  ])
  const exposed = [...['m0', 'm1'].map((member) => ({
    id: member, promoted: true, binds: { kind: 'port', node: 'p', port: `g.${member}.pick` },
  })), ...siblings.map((id) => ({ id: `reads_${id}`, promoted: true, binds: { kind: 'port', node: 'p', port: `reads_${id}` } }))]
  const resolve = (type: string) => type === 'Picker' ? schema : undefined
  const lookupAnswers: CompileInput['lookupAnswers'] = () => ({ state: 'ready', answer: ['ok'] })
  for (const nested of [false, true]) {
    for (const stored of [false, true]) {
      const doc = dynDoc({ nodes: { s: { type: nested ? '#outer' : '#sub' } }, subgraphs: {
        sub: {
          nodes: { p: { type: 'Picker', values: stored ? { 'g.m1.entry': 11 } : {}, dynamic: {
            g: { members: ['m0', 'm1'] }, authored: { options: ['first', 'second'] },
          } } },
          boundary: { inputs: exposed },
        },
        outer: { nodes: { inner: { type: '#sub' } }, boundary: { inputs: exposed.map(({ id }) => ({
          id, promoted: true, binds: { kind: 'port', node: 'inner', port: id },
        })) } },
      } })
      const result = compile({ ...compileInput(doc, { kind: 'full' }, resolve), lookupAnswers })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) return
      const inputs = result.artifact.prompt[nested ? 's.inner.p' : 's.p']!.inputs
      expect([inputs['g.m0.entry'], inputs['g.m1.entry'], ...siblings.map((id) => inputs[id])])
        .toEqual([3, stored ? 11 : undefined, 7, 'first', 9, undefined])
      const face = documentResolver(doc, resolve)(nested ? '#outer' : '#sub')!
      const rows = elabInputsOf(elaborateInterface(face, { values: {} }, undefined, { lookupAnswers: () => undefined }))
      for (const [id, inner] of [['m0', 'g.m0.entry'], ['m1', 'g.m1.entry'], ...siblings.map((id) => [`reads_${id}`, id])]) {
        const value = inputs[inner!]
        expect(rows.find((row) => row.spec.id === id)?.looked?.options, JSON.stringify({ nested, stored, id, value }))
          .toMatchObject(value === undefined ? { state: 'unavailable', reason: 'invalid-arguments' } : { state: 'loading', call: { args: [value] } })
      }
    }
  }
})

it('submits the saved empty-record selector instead of its display-only placeholder', () => {
  const record = { kind: 'record', types: ['settings'], fields: [] } as const
  const wire = { schemaVersion: 2, nodeType: 'change', body: [
    { kind: 'input', id: 'record', type: { ...record, templateId: 'Record' }, required: true },
    { kind: 'input', id: 'field', type: { kind: 'concrete', types: ['COMBO'] }, pin: false,
      default: '[]', widget: { type: 'COMBO' } },
    { kind: 'input', id: 'value', type: { kind: 'record_field', input: 'record', index: 'field' } },
    { kind: 'output', id: 'record', type: { kind: 'variable', templateId: 'Record' } },
  ] } as never
  const parsed = parseDinksterSchema('change', wire)
  expect(parsed.diagnostics).toEqual([])
  const source = parseDinksterSchema('source', { body: [{ kind: 'output', id: 'record', type: record }] } as never).schema!
  for (const values of [{}, { field: '[]' }]) {
    const document = dynDoc({ nodes: { source: { type: 'source' }, change: { type: 'change', values } },
      links: [[['source', 'record'], ['change', 'record']]] })
    const result = compile({ ...compileInput(document, { kind: 'full' }, (type) => type === 'source' ? source : parsed.schema),
      graphFeatures: ['regions', 'typedLiteral'] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt.change?.inputs).toEqual({ record: ['source', 0], field: '[]' })
  }
})

it('compiles a record selected from generic list and tuple nodes through a subgraph', () => {
  const variable = { kind: 'variable', templateId: 'T' } as const
  const integer = { kind: 'concrete', types: ['INT'] } as const
  const text = { kind: 'concrete', types: ['STRING'] } as const
  const record = { kind: 'record', types: ['settings'], fields: [
    { id: 'seed', name: 'seed', type: integer },
    { id: 'prompt', name: 'prompt', type: text },
  ] } as const
  const bodies = {
    source: [{ kind: 'output', id: 'record', type: record }],
    collect: [{ kind: 'input', id: 'value', type: variable, required: true },
      { kind: 'output', id: 'value', type: { kind: 'list', element: variable } }],
    pair: [{ kind: 'input', id: 'value', type: { kind: 'list', element: variable }, required: true },
      { kind: 'output', id: 'value', type: { kind: 'tuple', elements: [text, variable] } }],
    pick: [{ kind: 'input', id: 'value', type: variable, required: true },
      { kind: 'input', id: 'index', type: integer, required: true, default: 0 },
      { kind: 'output', id: 'value', type: { kind: 'tuple_element', input: 'value', index: 'index' } }],
    sink: [{ kind: 'input', id: 'record', type: record, required: true }],
  } as const
  const schemas = new Map(Object.entries(bodies).map(([type, body]) => [type,
    parseDinksterSchema(type, { schemaVersion: 2, nodeType: type, outputNode: type === 'sink', body }).schema!]))
  const document = dynDoc({
    nodes: { source: { type: 'source' }, sub: { type: '#container' }, sink: { type: 'sink' } },
    links: [[['source', 'record'], ['sub', 'record']], [['sub', 'result'], ['sink', 'record']]],
    subgraphs: { container: {
      nodes: { collect: { type: 'collect' }, pair: { type: 'pair' }, pick: { type: 'pick', values: { index: 1 } } },
      links: [[['collect', 'value'], ['pair', 'value']], [['pair', 'value'], ['pick', 'value']]],
      boundary: {
        inputs: [{ id: 'record', binds: { kind: 'port', node: 'collect', port: 'value' } }],
        outputs: [{ id: 'result', binds: { kind: 'port', node: 'pick', port: 'value' } }],
      },
    } },
  })
  const result = compile({ ...compileInput(document, { kind: 'full' }, (type) => schemas.get(type)),
    graphFeatures: ['regions', 'typedLiteral'] })
  expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
  if (!result.ok) return
  expect(result.artifact.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
  expect(result.artifact.prompt.sink?.inputs).toEqual({ record: ['sub.pick', 0] })
  expect(result.artifact.prompt['sub.pick']?.inputs).toEqual({ value: ['sub.pair', 0], index: 1 })
})

describe('small flow nodes', () => {
  const flowSchemas = new Map(Object.entries(readJson('test/fixtures/flow_schemas.json') as Record<string, DinksterWireSchema>)
    .map(([type, wire]) => [type, parseDinksterSchema(type, wire).schema!]))
  const resolve = (type: string) => flowSchemas.get(type) ?? backendResolve(type)
  const run = (document: WorkflowDocument, target: string) => compile({
    ...compileInput(document, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId(target) }] }),
    resolve,
    graphFeatures: ['regions', 'typedLiteral'],
  })

  it('stamps an empty Or else fallback from its linked list type, not the literal contents', () => {
    const source = dynSchemaOf('ListSource', [{ ...dynOutput('items'), type: { kind: 'list', element: INT } }])
    for (const linked of [true, false]) {
      const document = dynDoc({
        nodes: {
          source: { type: source.type },
          flow: { type: 'dinkster.utilities.or_else', values: { 'values.2': [] }, dynamic: { values: { members: ['1', '2'] } } },
        },
        links: linked ? [[['source', 'items'], ['flow', 'values.1']]] : [],
      })
      const result = compile({
        ...compileInput(document, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('flow') }] }),
        resolve: (type) => type === source.type ? source : resolve(type),
        graphFeatures: ['regions', 'typedLiteral'],
      })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(linked)
      if (result.ok) expect(result.artifact.prompt.flow!.inputs['values.2']).toEqual({ $typed: { type: 'list<INT>', value: [] } })
      else expect(result.diagnostics.map((item) => item.code)).toContain('dinksterGraph.literalOnNonConcrete')
    }
  })

  it('submits Unpack output members from the stored count without inventing document state', () => {
    for (const count of [0, 3, 512]) {
      const document = dynDoc({ nodes: { unpack: { type: 'dinkster.utilities.unpack', values: { count } } } })
      const before = JSON.stringify(document)
      const result = run(document, 'unpack')
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) continue
      const members = Array.from({ length: count }, (_, index) => String(index))
      expect(result.artifact.dinksterGraph?.nodes.unpack).toEqual({
        nodeType: 'dinkster.utilities.unpack', inputs: { count }, outputMembers: { items: members },
      })
      expect(JSON.stringify(document)).toBe(before)
    }
  })

  it('keeps wired Unpack positions past the count and rejects invalid output names', () => {
    for (const port of ['items.2', 'items.02', 'items.512', 'items.2.unknown']) {
      const document = dynDoc({
        nodes: { unpack: { type: 'dinkster.utilities.unpack', values: { count: 2 } },
          sink: { type: 'dinkster.utilities.has_value' } },
        links: [[['unpack', port], ['sink', 'value']]],
      })
      const before = structuredClone(document)
      const result = compile({ ...compileInput(document), resolve,
        graphFeatures: ['regions', 'typedLiteral', DINKSTER_GRAPH_FEATURE_ABSENT_INPUT] })
      expect(result.ok, port).toBe(port === 'items.2')
      if (result.ok) expect(result.artifact.dinksterGraph?.nodes.sink).toMatchObject({
        inputs: { value: { $absent: expect.anything() } },
      })
      if (!result.ok) expect(result.diagnostics.some((d) => d.code === 'compile.port.unknownOutput')).toBe(true)
      expect(document).toEqual(before)
    }
    const forwarded = dynDoc({
      nodes: { box: { type: '#inner' }, sink: { type: 'dinkster.utilities.has_value' } },
      links: [[['box', 'third'], ['sink', 'value']]],
      subgraphs: { inner: { nodes: { unpack: { type: 'dinkster.utilities.unpack', values: { count: 2 } } },
        boundary: { outputs: [{ id: 'third', binds: { kind: 'port', node: 'unpack', port: 'items.2' } }] } } },
    })
    const before = structuredClone(forwarded)
    const throughBoundary = compile({ ...compileInput(forwarded), resolve,
      graphFeatures: ['regions', 'typedLiteral', DINKSTER_GRAPH_FEATURE_ABSENT_INPUT] })
    expect(throughBoundary.ok).toBe(true)
    if (throughBoundary.ok) expect(throughBoundary.artifact.dinksterGraph?.nodes.sink).toMatchObject({
      inputs: { value: { $absent: expect.anything() } },
    })
    expect(forwarded).toEqual(before)
  })

  it('shrinks estimated Unpack outputs without editing stored counts and replays the submitted decision', () => {
    const parsed = resolve('dinkster.utilities.unpack')!
    const unpack = { ...parsed, body: parsed.body.map(row => row.kind === 'input' && row.id === 'count'
      ? { ...row, listCountOf: 'list' } : row) }
    const source = parseDinksterSchema('Estimated images', { body: [
      { kind: 'output', id: 'images', type: { kind: 'list', element: { kind: 'concrete', types: ['IMAGE'] } } },
    ] } as never).schema!
    const document = dynDoc({
      nodes: { source: { type: source.type }, unpack: { type: 'dinkster.utilities.unpack', values: { count: 3 } },
        first: { type: 'dinkster.utilities.has_value' }, sink: { type: 'dinkster.utilities.has_value' } },
      links: [[['source', 'images'], ['unpack', 'list']], [['unpack', 'items.0'], ['first', 'value']],
        [['unpack', 'items.2'], ['sink', 'value']]],
    })
    const before = JSON.stringify(document)
    const input = { ...compileInput(document), resolve: (type: string) => type === source.type ? source : type === unpack.type ? unpack : resolve(type),
      graphFeatures: ['regions', 'typedLiteral', DINKSTER_GRAPH_FEATURE_ABSENT_INPUT] }
    for (const count of [1, 0, 3, 5, undefined]) {
      const result = compile({ ...input, listCountEstimateOf: () => count === undefined ? undefined
        : { kind: 'estimate', count, sources: ['last-run'] } })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) continue
      const shrunk = count !== undefined && count < 3
      const warnings = result.artifact.diagnostics.filter(diagnostic => diagnostic.code === 'elab.group.retainedOutputs')
      expect(warnings.length).toBe(shrunk ? 1 : 0)
      if (shrunk) expect(warnings[0]).toMatchObject({ severity: 'warning', data: { construct: 'items' } })
      const sink = result.artifact.dinksterGraph?.nodes.sink
      expect(sink).toMatchObject({ inputs: { value: shrunk ? { $absent: expect.anything() }
        : { $link: { node: 'unpack', output: 'items.2' } } } })
      if (count !== 0) expect(result.artifact.dinksterGraph?.nodes.unpack).toMatchObject({
        inputs: { count: shrunk ? count : 3 }, outputMembers: { items: shrunk ? ['0'] : ['0', '1', '2'] },
      })
      const replay = compile({ ...input, document: result.artifact.snapshot,
        listCountChoices: result.artifact.listCountChoices ?? {},
        listCountEstimateOf: () => ({ kind: 'estimate', count: 2, sources: ['last-run'] }) })
      expect(replay.ok).toBe(true)
      if (replay.ok) expect(replay.artifact.dinksterGraph).toEqual(result.artifact.dinksterGraph)
      expect(result.artifact.snapshot).toEqual(document)
    }
    expect(JSON.stringify(document)).toBe(before)
    for (const nested of [false, true]) {
      const independent = dynDoc({
        nodes: { source: { type: nested ? '#sourceBox' : source.type }, unpack: { type: unpack.type, values: { count: 3 } },
          sink: { type: 'dinkster.utilities.has_value' },
          otherSource: { type: nested ? '#sourceBox' : source.type }, otherUnpack: { type: unpack.type, values: { count: 4 } },
          otherSink: { type: 'dinkster.utilities.has_value' } },
        links: [[['source', 'images'], ['unpack', 'list']], [['unpack', 'items.2'], ['sink', 'value']],
          [['otherSource', 'images'], ['otherUnpack', 'list']], [['otherUnpack', 'items.3'], ['otherSink', 'value']]],
        ...(nested ? { subgraphs: { sourceBox: { nodes: { producer: { type: source.type } },
          boundary: { outputs: [{ id: 'images', binds: { kind: 'port', node: 'producer', port: 'images' } }] } } } } : {}),
      })
      const fallback = { [occurrenceKey({ instancePath: [], node: asNodeId('otherUnpack') })]: { count: 1 } }
      for (const count of [undefined, 2]) {
        const result = compile({ ...input, document: independent, listCountFallback: fallback,
          listCountEstimateOf: (path, node) => (nested ? path[0] === 'source' : node === 'source') && count !== undefined
            ? { kind: 'estimate', count, sources: ['last-run'] } : undefined })
        expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
        if (!result.ok) continue
        expect(result.artifact.dinksterGraph?.nodes.otherSink).toMatchObject({ inputs: { value: { $absent: expect.anything() } } })
        expect(result.artifact.dinksterGraph?.nodes.otherUnpack).toMatchObject({ inputs: { count: 1 }, outputMembers: { items: ['0'] } })
        expect(result.artifact.snapshot).toEqual(independent)
      }
    }
  })

  it.each([
    ['dinkster.utilities.or_else', 'values.1', { values: { members: ['1', '2'] } }],
    ['dinkster.utilities.has_value', 'value', {}],
    ['dinkster.utilities.only_if', 'value', {}],
  ] as const)('treats a muted producer as no wire for %s', (type, port, dynamic) => {
    const document = (linked: boolean) => dynDoc({
      nodes: { source: { type: 'EmptyImage', mode: 'muted' }, flow: { type, dynamic } },
      links: linked ? [[['source', 'out0'], ['flow', port]]] : [],
    })
    const linked = run(document(true), 'flow')
    const unplugged = run(document(false), 'flow')
    expect(linked.ok, JSON.stringify(!linked.ok && linked.diagnostics)).toBe(true)
    expect(unplugged.ok, JSON.stringify(!unplugged.ok && unplugged.diagnostics)).toBe(true)
    if (!linked.ok || !unplugged.ok) return
    expect(linked.artifact.prompt).toEqual(unplugged.artifact.prompt)
    expect(linked.artifact.prompt.flow!.inputs).not.toHaveProperty(port)
    expect(linked.artifact.prompt.source).toBeUndefined()
  })

  it('changes Or else priority through the row move command without changing wire identities', () => {
    const document = dynDoc({
      nodes: {
        first: { type: 'EmptyImage' }, next: { type: 'EmptyImage' },
        flow: { type: 'dinkster.utilities.or_else', dynamic: { values: { members: ['1', '2', '3'], seq: 3 } } },
      },
      links: [[['first', 'out0'], ['flow', 'values.1']], [['next', 'out0'], ['flow', 'values.3']]],
    })
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const before = run(store.doc, 'flow')
    expect(before.ok).toBe(true)
    if (!before.ok) return
    expect(before.artifact.prompt.flow!.outputMembers).toEqual({ values: ['1', '2', '3'] })
    expect(store.dispatch({ command: 'dynamic.moveMember', params: {
      graphId: 'g0', nodeId: 'flow', construct: 'values', member: '3', index: 0,
    } }).ok).toBe(true)
    const after = run(store.doc, 'flow')
    expect(after.ok, JSON.stringify(!after.ok && after.diagnostics)).toBe(true)
    if (!after.ok) return
    expect(after.artifact.prompt.flow!.outputMembers).toEqual({ values: ['3', '1', '2'] })
    expect(after.artifact.prompt.flow!.inputs).toEqual({ 'values.1': ['first', 0], 'values.3': ['next', 0] })
    expect(store.doc.graphs.g0!.links).toEqual(document.graphs.g0!.links)
    store.undo()
    expect(run(store.doc, 'flow')).toEqual(before)
  })

  it.each([
    ['dinkster.utilities.or_else', 'value', { values: { members: ['1', '2'] } }, { 'values.1': 0, 'values.2': 9 }],
    ['dinkster.utilities.has_value', 'has_value', {}, { value: 0 }],
    ['dinkster.utilities.only_if', 'value', {}, { condition: false, value: 7 }],
  ] as const)('keeps %s output runtime-only even with stored inputs', (type, output, dynamic, values) => {
    const boolean = type === 'dinkster.utilities.has_value'
    const port = boolean ? 'condition' : 'value'
    const document = dynDoc({
      nodes: { flow: { type, dynamic, values }, sink: { type: 'dinkster.utilities.only_if' } },
      links: [[['flow', output], ['sink', port]]],
    })
    expect(occurrenceWalker(document, resolve).sourcesOf({ graphId: 'g0', instancePath: [] }).get('sink')?.get(port))
      .toEqual({ kind: 'producer', node: 'flow', output, graphId: 'g0', instancePath: [] })
  })
})

describe('dynamic interfaces', () => {
  it('keeps blocked-field wires and promoted execution identity when representation choices are saved and reopened', () => {
    const source = dynSchemaOf('ValueSource', [
      dynInput('value', { type: INT, widget: { widgetType: 'INT', options: {} } }),
      { kind: 'output', id: 'value', type: INT },
    ])
    const target = dynSchemaOf('BlockedFields', [
      dynInput('locked', { type: INT, readOnly: true, widget: { widgetType: 'INT', options: {} } }),
      dynInput('disabled', { type: INT, disabled: true, widget: { widgetType: 'INT', options: {} } }),
      dynInput('gain', { type: { kind: 'concrete', name: 'FLOAT' }, readOnly: true,
        widget: { widgetType: 'FLOAT', options: { min: 0, max: 1 } } }),
      dynInput('text', { type: { kind: 'concrete', name: 'STRING' }, disabled: true,
        widget: { widgetType: 'STRING', options: {} } }),
    ])
    const resolve = (type: string) => type === source.type ? source : type === target.type ? target : undefined
    const initial = dynDoc({ nodes: {
      source: { type: source.type, values: { value: 24 } },
      first: { type: target.type, values: { locked: 12, disabled: 12, gain: 0.65, text: 'first' } },
      sibling: { type: target.type, values: { locked: 7, disabled: 9, gain: 0.35, text: 'sibling' } },
      promoted: { type: '#sub', values: { amount: 0.65, caption: 'entered first' } },
      other: { type: '#sub', values: { amount: 0.35, caption: 'entered sibling' } },
    }, links: [[['source', 'value'], ['first', 'locked']], [['source', 'value'], ['first', 'disabled']]],
      subgraphs: { sub: {
        nodes: { inner: { type: target.type, values: { locked: 3, disabled: 5, gain: 0.1, text: 'definition' } } },
        boundary: { inputs: [
          { id: 'amount', promoted: true, wireHidden: true, binds: { kind: 'port', node: 'inner', port: 'gain' } },
          { id: 'caption', promoted: true, wireHidden: true, binds: { kind: 'port', node: 'inner', port: 'text' } },
        ] },
      } },
    })
    const artifactOf = (document: WorkflowDocument) => {
      const result = compile({ ...compileInput(document, { kind: 'full' }, resolve), graphFeatures: ['regions'] })
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
      return result.artifact
    }
    const before = artifactOf(initial)
    expect(before.dinksterGraph?.nodes.first).toEqual({ nodeType: target.type, inputs: {
      locked: { $link: { node: 'source', output: 'value' } },
      disabled: { $link: { node: 'source', output: 'value' } }, gain: 0.65, text: 'first',
    } })
    expect(before.dinksterGraph?.nodes['promoted.inner']).toEqual({ nodeType: target.type, inputs: {
      locked: 3, disabled: 5, gain: 0.65, text: 'entered first',
    } })
    expect(before.dinksterGraph?.nodes['other.inner']).toEqual({ nodeType: target.type, inputs: {
      locked: 3, disabled: 5, gain: 0.35, text: 'entered sibling',
    } })
    const store = new DocumentStore(initial, coreCommandRegistry())
    for (const [inputId, representation] of [['gain', 'slider'], ['text', 'multiline']] as const) {
      expect(store.dispatch({ command: 'view.setWidgetRepresentation', params: {
        graphId: 'g0', nodeId: 'first', inputId, representation,
      } }).ok).toBe(true)
    }
    for (const [inputId, representation] of [['amount', 'slider'], ['caption', 'multiline']] as const) {
      expect(store.dispatch({ command: 'view.setWidgetRepresentation', params: {
        graphId: 'g0', nodeId: 'promoted', inputId, representation,
      } }).ok).toBe(true)
    }
    const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
    expect(reopened).toBeDefined()
    expect(reopened.view.graphs.g0!.nodes.first!.views).toEqual({ gain: 'slider', text: 'multiline' })
    expect(reopened.view.graphs.g0!.nodes.sibling?.views).toBeUndefined()
    expect(reopened.view.graphs.g0!.nodes.promoted!.views).toEqual({ amount: 'slider', caption: 'multiline' })
    expect(reopened.view.graphs.g0!.nodes.other?.views).toBeUndefined()
    expect(reopened.graphs).toEqual(initial.graphs)
    const after = artifactOf(reopened)
    expect(after.dinksterGraph).toEqual(before.dinksterGraph)
    expect(after.prompt).toEqual(before.prompt)
    expect(after.semanticHash).toBe(before.semanticHash)
  })

  it('keeps member labels out of execution while submitting the member key', () => {
    const document = dynDoc({ nodes: { route: {
      type: 'NamedRoute',
      values: { 'values.value7': 4 },
      dynamic: { values: { members: ['value7'], memberLabels: { value7: 'Background' } } },
    } } })
    const labeled = dynCompile(document)
    const unlabeled = dynCompile({
      ...document,
      graphs: {
        ...document.graphs,
        g0: {
          ...document.graphs.g0!,
          nodes: {
            ...document.graphs.g0!.nodes,
            route: { ...document.graphs.g0!.nodes.route!, dynamic: { values: { members: ['value7'] } } },
          },
        },
      },
    })

    expect(labeled.ok, JSON.stringify(!labeled.ok && labeled.diagnostics)).toBe(true)
    expect(unlabeled.ok, JSON.stringify(!unlabeled.ok && unlabeled.diagnostics)).toBe(true)
    if (!labeled.ok || !unlabeled.ok) return
    expect(labeled.artifact.prompt.route?.inputs).toEqual({ 'values.value7': 4 })
    expect(labeled.artifact.prompt).toEqual(unlabeled.artifact.prompt)
    expect(labeled.artifact.semanticHash).toBe(unlabeled.artifact.semanticHash)
    expect(JSON.stringify(labeled.artifact.prompt)).not.toContain('Background')
  })

  it('lowers an unsafe integer through $int only when the backend advertises decimalInt', () => {
    const document = dynDoc({
      nodes: { target: { type: 'ExactInteger', values: { seed: '18446744073709551615' } } },
    })
    const supported = compile({
      ...compileInput(document),
      resolve: dynResolve,
      graphFeatures: [DINKSTER_GRAPH_FEATURE_DECIMAL_INT],
    })
    expect(supported.ok, JSON.stringify(!supported.ok && supported.diagnostics)).toBe(true)
    if (supported.ok) expect(supported.artifact.prompt.target?.inputs.seed).toEqual({ $int: '18446744073709551615' })

    const unsupported = dynCompile(document)
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) {
      expect(unsupported.diagnostics.map((diagnostic) => diagnostic.code)).toContain('compile.value.decimalIntUnsupported')
    }
  })

  it('preserves $int when a widget tap bakes an unsafe integer into INT', () => {
    const document = dynDoc({
      nodes: {
        source: { type: 'ExactInteger', values: { seed: '18446744073709551615' } },
        target: { type: 'ExactInteger' },
      },
      links: [[{ node: 'source', tap: 'seed' }, ['target', 'seed']]],
    })
    const supported = compile({
      ...compileInput(document),
      resolve: dynResolve,
      graphFeatures: [DINKSTER_GRAPH_FEATURE_DECIMAL_INT],
    })
    expect(supported.ok, JSON.stringify(!supported.ok && supported.diagnostics)).toBe(true)
    if (supported.ok) expect(supported.artifact.prompt.target?.inputs.seed).toEqual({ $int: '18446744073709551615' })

    const unsupported = dynCompile(document)
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) {
      expect(unsupported.diagnostics.map((diagnostic) => diagnostic.code)).toContain('compile.value.decimalIntUnsupported')
    }
  })

  it('compiles saved mount names and project defaults with a concrete mount type', () => {
    for (const values of [{ mount: 'archive' }, { mount: null }, {}]) {
      const stored = dynDoc({ nodes: { save: { type: 'MountSink', values } } })
      const document = loadDocument(JSON.parse(JSON.stringify(stored))).document!
      const result = dynCompile(document)
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) continue
      expect(result.artifact.prompt.save?.inputs.mount).toEqual(values.mount ?? null)
      expect(result.artifact.snapshot).toEqual(document)
    }
    const wired = dynCompile(dynDoc({
        nodes: { source: { type: 'MountSrc' }, save: { type: 'MountSink', values: { mount: 'archive' } } },
        links: [[['source', 'mount'], ['save', 'mount']]],
    }))
    expect(wired.ok, JSON.stringify(!wired.ok && wired.diagnostics)).toBe(true)
    if (wired.ok) expect(wired.artifact.prompt.save?.inputs.mount).toEqual(['source', 0])
  })

  it('compiles a MOUNT producer into a mount widget without changing dormant values', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        producer: { type: 'MountSrc' },
        consumer: {
          type: 'MountSink',
          values: { mount: 'archive' },
        },
      },
      links: [[['producer', 'mount'], ['consumer', 'mount']]],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt.consumer?.inputs.mount).toEqual(['producer', 0])
    expect(result.artifact.snapshot.graphs.g0!.nodes.consumer!.values.mount).toBe('archive')
  })

  it('submits a link-fed lazy-switch decision and keeps both branches neutral in would-run', () => {
    const doc = dynDoc({
      nodes: {
        decisionSource: { type: 'BooleanSrc' },
        falseSource: { type: 'NonOutputImageSrc' },
        trueSource: { type: 'NonOutputImageSrc' },
        selector: { type: 'LazySelector', values: { switch: false }, dynamic: BRANCHES },
      },
      links: [
        [['decisionSource', 'out'], ['selector', 'switch']],
        [['falseSource', 'out'], ['selector', 'branch.on_false']],
        [['trueSource', 'out'], ['selector', 'branch.on_true']],
      ],
    })
    const result = dynCompile(doc)
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.diagnostics).toEqual([])
    expect(result.artifact.prompt).toEqual({
      decisionSource: { class_type: 'BooleanSrc', inputs: {}, outputIds: ['out'] },
      falseSource: { class_type: 'NonOutputImageSrc', inputs: {}, outputIds: ['out'] },
      trueSource: { class_type: 'NonOutputImageSrc', inputs: {}, outputIds: ['out'] },
      selector: {
        class_type: 'LazySelector',
        outputIds: ['result'],
        outputMembers: { branch: ['on_false', 'on_true'] },
        inputs: {
          switch: ['decisionSource', 0],
          'branch.on_false': ['falseSource', 0],
          'branch.on_true': ['trueSource', 0],
        },
      },
    })
    const closure = scopeClosure({ ...compileInput(doc), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual(['decisionSource', 'falseSource', 'selector', 'trueSource'])
    expect(closure.inactiveExclusive.size).toBe(0)
  })

  it('submits a stored lazy-switch decision and both branch inputs unchanged', () => {
    const valued = dynCompile(dynDoc({
      nodes: {
        falseSource: { type: 'ImageSrc' },
        trueSource: { type: 'ImageSrc' },
        selector: { type: 'LazySelector', values: { switch: true }, dynamic: BRANCHES },
      },
      links: [
        [['falseSource', 'out'], ['selector', 'branch.on_false']],
        [['trueSource', 'out'], ['selector', 'branch.on_true']],
      ],
    }))
    expect(valued.ok, JSON.stringify(!valued.ok && valued.diagnostics)).toBe(true)
    if (valued.ok) {
      expect(valued.artifact.prompt.selector?.inputs.switch).toBe(true)
      expect(valued.artifact.prompt.selector?.inputs['branch.on_false']).toEqual(['falseSource', 0])
      expect(valued.artifact.prompt.selector?.inputs['branch.on_true']).toEqual(['trueSource', 0])
      expect(Object.keys(valued.artifact.prompt).sort()).toEqual(['falseSource', 'selector', 'trueSource'])
    }
  })

  it('projects a stored lazy-switch choice without changing exact prompt bytes', () => {
    const doc = dynDoc({
      nodes: {
        falseSource: { type: 'ImageSrc' },
        trueSource: { type: 'ImageSrc' },
        selector: { type: 'LazySelector', values: { switch: true }, dynamic: BRANCHES },
      },
      links: [
        [['falseSource', 'out'], ['selector', 'branch.on_false']],
        [['trueSource', 'out'], ['selector', 'branch.on_true']],
      ],
    })
    const scope: ExecutionScope = {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('selector') }],
    }
    const exact = dynCompile(doc, scope)
    expect(exact.ok).toBe(true)
    if (!exact.ok) return
    expect(exact.artifact.prompt.selector?.inputs).toMatchObject({
      switch: true,
      'branch.on_false': ['falseSource', 0],
      'branch.on_true': ['trueSource', 0],
    })
    expect(Object.keys(exact.artifact.prompt).sort()).toEqual(['falseSource', 'selector', 'trueSource'])
    const exactBytes = JSON.stringify(exact.artifact.prompt)
    const exactHash = exact.artifact.semanticHash

    const closure = scopeClosure({ ...compileInput(doc, scope), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual(['selector', 'trueSource'])
    expect([...closure.inactiveExclusive.get('selector') ?? []]).toEqual(['falseSource'])
    const afterProjection = dynCompile(doc, scope)
    expect(afterProjection.ok).toBe(true)
    if (afterProjection.ok) {
      expect(JSON.stringify(afterProjection.artifact.prompt)).toBe(exactBytes)
      expect(afterProjection.artifact.semanticHash).toBe(exactHash)
    }
  })

  it.each([
    [true, 'selectedSource', 'inactiveSource', ['selected-route']],
    [false, 'inactiveSource', 'selectedSource', []],
  ] as const)('composes lazy choice %s with bypass on either branch, net, reroute, and a group member destination', (choice, liveSource, dimmedSource, reroutes) => {
    const doc = dynDoc({
      nodes: {
        inactiveSource: { type: 'ImageSrc' },
        selectedSource: { type: 'ImageSrc' },
        bypass: { type: 'Passthrough', mode: 'bypassed' },
        selector: { type: 'LazySelector', values: { switch: choice }, dynamic: BRANCHES },
        target: { type: 'ItemGroup', dynamic: { items: { members: ['item0'] } } },
      },
      reroutes: ['selected-route'],
      nets: [['inactive-feed', ['inactiveSource', 'out'], [['bypass', 'in']]]],
      links: [
        [['bypass', 'out'], ['selector', 'branch.on_false']],
        [['selectedSource', 'out'], { reroute: 'selected-route' }],
        [{ reroute: 'selected-route' }, ['selector', 'branch.on_true']],
        [['selector', 'result'], ['target', 'items.item0']],
      ],
    })
    const scope: ExecutionScope = {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('target') }],
    }
    const closure = scopeClosure({ ...compileInput(doc, scope), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual([liveSource, 'selector', 'target'].sort())
    expect([...closure.inactiveExclusive.get('selector') ?? []]).toEqual([dimmedSource])
    expect([...closure.structural.get('g0')?.reroutes ?? []]).toEqual(reroutes)
  })

  it('keeps lazy-switch inactive cones occurrence-qualified inside subgraphs', () => {
    const doc = dynDoc({
      nodes: { left: { type: '#branch' }, right: { type: '#branch' } },
      subgraphs: {
        branch: {
          nodes: {
            falseSource: { type: 'ImageSrc' },
            trueSource: { type: 'ImageSrc' },
            selector: { type: 'LazySelector', values: { switch: true }, dynamic: BRANCHES },
          },
          links: [
            [['falseSource', 'out'], ['selector', 'branch.on_false']],
            [['trueSource', 'out'], ['selector', 'branch.on_true']],
          ],
          boundary: { inputs: [], outputs: [] },
        },
      },
    })
    const scope: ExecutionScope = {
      kind: 'partial',
      targets: [{ instancePath: [asNodeId('left')], node: asNodeId('selector') }],
    }
    const closure = scopeClosure({ ...compileInput(doc, scope), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual(['left.selector', 'left.trueSource'])
    expect([...closure.inactiveExclusive.keys()]).toEqual(['left.selector'])
    expect([...closure.inactiveExclusive.get('left.selector') ?? []]).toEqual(['left.falseSource'])
  })

  it('uses occurrence-promoted picks and keeps a promoted pick outside the branches neutral', () => {
    const doc = dynDoc({
      nodes: {
        decided: { type: '#branch', values: { decision: false } },
        neutral: { type: '#branch', values: { decision: 2 } },
      },
      subgraphs: {
        branch: {
          nodes: {
            falseSource: { type: 'ImageSrc' },
            trueSource: { type: 'ImageSrc' },
            selector: { type: 'LazySelector', values: { switch: true }, dynamic: BRANCHES },
          },
          links: [
            [['falseSource', 'out'], ['selector', 'branch.on_false']],
            [['trueSource', 'out'], ['selector', 'branch.on_true']],
          ],
          boundary: {
            inputs: [{ id: 'decision', binds: { kind: 'port', node: 'selector', port: 'switch' } }],
            outputs: [],
          },
        },
      },
    })
    const scope: ExecutionScope = { kind: 'partial', targets: [
      { instancePath: [asNodeId('decided')], node: asNodeId('selector') },
      { instancePath: [asNodeId('neutral')], node: asNodeId('selector') },
    ] }
    const closure = scopeClosure({ ...compileInput(doc, scope), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual([
      'decided.falseSource', 'decided.selector',
      'neutral.falseSource', 'neutral.selector', 'neutral.trueSource',
    ])
    expect([...closure.inactiveExclusive.keys()]).toEqual(['decided.selector'])
    expect([...closure.inactiveExclusive.get('decided.selector') ?? []]).toEqual(['decided.trueSource'])
  })

  it('composes nested lazy-switch inactive-exclusive projections', () => {
    const doc = dynDoc({
      nodes: {
        outerOff: { type: 'ImageSrc' },
        innerOn: { type: 'ImageSrc' },
        innerOff: { type: 'ImageSrc' },
        inner: { type: 'LazySelector', values: { switch: false }, dynamic: BRANCHES },
        outer: { type: 'LazySelector', values: { switch: true }, dynamic: BRANCHES },
      },
      links: [
        [['innerOn', 'out'], ['inner', 'branch.on_false']],
        [['innerOff', 'out'], ['inner', 'branch.on_true']],
        [['outerOff', 'out'], ['outer', 'branch.on_false']],
        [['inner', 'result'], ['outer', 'branch.on_true']],
      ],
    })
    const scope: ExecutionScope = { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('outer') }] }
    const closure = scopeClosure({ ...compileInput(doc, scope), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual(['inner', 'innerOn', 'outer'])
    expect([...closure.inactiveExclusive.get('outer') ?? []]).toEqual(['outerOff'])
    expect([...closure.inactiveExclusive.get('inner') ?? []]).toEqual(['innerOff'])
  })

  it.each([
    ['out-of-range', { switch: 2 }],
    ['fractional', { switch: 0.5 }],
  ])('keeps %s lazy-switch state neutral', (_name, values) => {
    const doc = dynDoc({
      nodes: {
        falseSource: { type: 'ImageSrc' },
        trueSource: { type: 'ImageSrc' },
        selector: { type: 'LazySelector', values, dynamic: BRANCHES },
      },
      links: [
        [['falseSource', 'out'], ['selector', 'branch.on_false']],
        [['trueSource', 'out'], ['selector', 'branch.on_true']],
      ],
    })
    const scope: ExecutionScope = {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('selector') }],
    }
    const closure = scopeClosure({ ...compileInput(doc, scope), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual(['falseSource', 'selector', 'trueSource'])
    expect(closure.inactiveExclusive.size).toBe(0)
  })

  it.each([
    ['a stored key by id, not position', 'a', 'sourceA', ['sourceB', 'sourceC']],
    ['a removed key as the first member', 'gone', 'sourceC', ['sourceA', 'sourceB']],
    ['no pick as the first member', undefined, 'sourceC', ['sourceA', 'sourceB']],
    ['a position in stored order', 2, 'sourceB', ['sourceA', 'sourceC']],
  ] as const)('projects %s among three branches', (_name, pick, live, dimmed) => {
    const doc = dynDoc({
      nodes: {
        sourceA: { type: 'ImageSrc' },
        sourceB: { type: 'ImageSrc' },
        sourceC: { type: 'ImageSrc' },
        selector: {
          type: 'Switch',
          values: pick === undefined ? {} : { pick },
          dynamic: { branch: { members: ['c', 'a', 'b'] } },
        },
      },
      links: [
        [['sourceA', 'out'], ['selector', 'branch.a']],
        [['sourceB', 'out'], ['selector', 'branch.b']],
        [['sourceC', 'out'], ['selector', 'branch.c']],
      ],
    })
    const scope: ExecutionScope = {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('selector') }],
    }
    const closure = scopeClosure({ ...compileInput(doc, scope), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual([live, 'selector'].sort())
    expect([...closure.inactiveExclusive.get('selector') ?? []].sort()).toEqual(dimmed)
  })

  it('rewires a group member destination after its producer becomes bypassed', () => {
    const clean = dynDoc({
      nodes: {
        source: { type: 'ImageSrc' },
        modeNode: { type: 'Passthrough' },
        target: { type: 'ItemGroup', dynamic: { items: { members: ['item0'] } } },
      },
      links: [[['source', 'out'], ['modeNode', 'in']], [['modeNode', 'out'], ['target', 'items.item0']]],
    })
    const before = dynCompile(clean)
    expect(before.ok, JSON.stringify(!before.ok && before.diagnostics)).toBe(true)
    if (before.ok) expect(before.artifact.prompt['target']!.inputs).toEqual({ 'items.item0': ['modeNode', 0] })
    const changed = structuredClone(clean) as unknown as Mutable
    const graphs = changed['graphs'] as Mutable
    const root = graphs['g0'] as Mutable
    const nodes = root['nodes'] as Mutable
    ;(nodes['modeNode'] as Mutable)['mode'] = 'bypassed'
    const after = dynCompile(changed as unknown as WorkflowDocument)
    expect(after.ok, JSON.stringify(!after.ok && after.diagnostics)).toBe(true)
    if (after.ok) {
      expect(after.artifact.prompt['target']!.inputs).toEqual({ 'items.item0': ['source', 0] })
      expect(Object.keys(after.artifact.prompt)).not.toContain('modeNode')
    }
  })

  it('lowers group member values at their flattened ids', () => {
    const result = dynCompile(dynDoc({
      nodes: { target: { type: 'ItemGroup', values: { 'items.item0': 7 }, dynamic: { items: { members: ['item0'] } } } },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']!.inputs).toEqual({ 'items.item0': 7 })
    expect(result.artifact.prompt['target']!.outputMembers).toEqual({ items: ['item0'] })
  })

  it('ignores retained inactive option inputs without ignoring undeclared or unstored members', () => {
    const integer = (id: string) => dynInput(id, { type: INT, optional: true, widget: { widgetType: 'INT', options: {}, default: 7 } })
    for (const dependencyFirst of [true, false]) {
      const dependency = choice('pick', [{ key: 'b', rows: [] }, { key: 'a', rows: [] }], { leader: '"b"' })
      const mode = choice('mode', [
        { key: 'on', rows: [integer('value')] }, { key: 'off', rows: [] },
      ], { leader: '"off" if pick == "b" else "on"' })
      const schema = dynSchemaOf('LedChoice', dependencyFirst ? [dependency, mode] : [mode, dependency])
      const document = dynDoc({ nodes: { source: { type: 'IntSink', values: { steps: 31 } }, target: { type: schema.type } },
        links: [[{ node: 'source', tap: 'steps' }, ['target', 'mode.value']]] })
      const result = compile({ ...compileInput(document), resolve: (type) => type === schema.type ? schema : dynResolve(type) })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (result.ok) expect(result.artifact.prompt.target!.inputs).not.toHaveProperty('mode.value')

      const count = { ...integer('count'), widget: { widgetType: 'INT', options: {}, default: 0 }, automatic: { formula: '1' } }
      const countedMode = choice('mode', [
        { key: 'on', rows: [group('group', 'item', { member: [integer('value')] }, { grows: { count: 'count' } })] },
        { key: 'off', rows: [] },
      ])
      const countedSchema = dynSchemaOf('CountedChoice', dependencyFirst ? [count, countedMode] : [countedMode, count])
      const countedDocument = dynDoc({ nodes: { source: { type: 'IntSink', values: { steps: 31 } },
        target: { type: countedSchema.type, dynamic: { mode: { selected: 'off' } } } },
      links: [[{ node: 'source', tap: 'steps' }, ['target', 'mode.group.item0.value']]] })
      const counted = compile({ ...compileInput(countedDocument), resolve: (type) => type === countedSchema.type ? countedSchema : dynResolve(type) })
      expect(counted.ok, JSON.stringify(!counted.ok && counted.diagnostics)).toBe(true)
      if (counted.ok) expect(counted.artifact.prompt.target!.inputs).not.toHaveProperty('mode.group.item0.value')
      const outsideCount = structuredClone(countedDocument)
      Object.assign(outsideCount.graphs.g0!.links.l0!, { to: { node: 'target', port: 'mode.group.item1.value' } })
      const countedRefusal = compile({ ...compileInput(outsideCount), resolve: (type) => type === countedSchema.type ? countedSchema : dynResolve(type) })
      expect(countedRefusal.ok).toBe(false)
      expect(!countedRefusal.ok && countedRefusal.diagnostics.some((diagnostic) => diagnostic.code === 'compile.port.unknownInput')).toBe(true)
    }
    for (const nested of [true, false]) {
      const rows = Array.from({ length: 600 }, (_, index) => integer(`field${index}`))
      const target = nested ? 'mode.group.item0.value' : 'mode.field599'
      const schema = dynSchemaOf('RetainedChoice', [choice('mode', [
        { key: 'a', rows: nested ? [group('group', 'item', { member: [integer('value')] })] : rows },
        { key: 'b', rows: nested ? [integer('other')] : rows.map((row) => ({ ...row, id: `other${row.id}` })) },
      ]), integer('unrelated')])
      const doc = dynDoc({ nodes: {
        source: { type: 'IntSink', values: { steps: 31 } },
        target: { type: 'RetainedChoice', values: { [target]: 19, unrelated: 43 },
          dynamic: { mode: { selected: 'b' }, ...(nested ? { 'mode.group': { members: ['item0'], seq: 1 } } : {}) } },
      }, links: [[{ node: 'source', tap: 'steps' }, ['target', target]]] })
      const run = (document: WorkflowDocument) => compile({ ...compileInput(document), resolve: (type) => type === schema.type ? schema : dynResolve(type) })
      const inactive = run(doc)
      expect(inactive.ok, JSON.stringify(!inactive.ok && inactive.diagnostics)).toBe(true)
      if (inactive.ok) {
        expect(inactive.artifact.prompt.target!.inputs.unrelated).toBe(43)
        expect(inactive.artifact.prompt.target!.inputs).not.toHaveProperty(target)
      }
      const active = structuredClone(doc)
      Object.assign(active.graphs.g0!.nodes.target!, { dynamic: { mode: { selected: 'a' }, ...(nested ? { 'mode.group': { members: ['item0'], seq: 1 } } : {}) } })
      const restored = run(active)
      expect(restored.ok, JSON.stringify(!restored.ok && restored.diagnostics)).toBe(true)
      if (restored.ok) expect(restored.artifact.prompt.target!.inputs[target]).toBe(31)
      const invalid = structuredClone(doc)
      Object.assign(invalid.graphs.g0!.links.l0!, { to: { node: 'target', port: nested ? 'mode.group.item1.value' : 'mode.unknown' } })
      const refused = run(invalid)
      expect(refused.ok).toBe(false)
      expect(!refused.ok && refused.diagnostics.some((diagnostic) => diagnostic.code === 'compile.port.unknownInput')).toBe(true)
    }
  })

  it("sends a field's output from a member, an option and a type-led pin, and leaves the input out once the field is gone", () => {
    const tapInto = (source: DynNode, tap: string, extra: Record<string, DynNode> = {}) => dynCompile(dynDoc({
      nodes: { source, sink: { type: 'IntSink' }, ...extra },
      links: [[{ node: 'source', tap }, ['sink', 'steps']], ...(extra['image'] ? [[['image', 'out'], ['source', 'model']] as [DynEnd, DynEnd]] : [])],
    }))
    const sent = (result: ReturnType<typeof dynCompile>) => {
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      return result.ok ? result.artifact.prompt['sink']!.inputs : undefined
    }
    const member = { type: 'TapGroup', values: { 'items.item0': 4, 'items.item1': 9 }, dynamic: { items: { members: ['item0', 'item1'], seq: 2 } } }
    expect(sent(tapInto(member, 'items.item1'))).toEqual({ steps: 9 })
    expect(sent(tapInto({ type: 'TapChoice', values: { 'mode.amount': 5 }, dynamic: { mode: { selected: 'a' } } }, 'mode.amount'))).toEqual({ steps: 5 })
    expect(sent(tapInto({ type: 'TapSlot', values: { 'model.weight': 6 } }, 'model.weight', { image: { type: 'ImageSrc' } }))).toEqual({ steps: 6 })

    // The member removed, the other option chosen, the pin unplugged: the
    // wire gives nothing. A run cannot send nothing yet, so the input is left
    // out with a warning and the receiving field sends its own value. The
    // receiving node is not skipped.
    const leftOut = (result: ReturnType<typeof dynCompile>, tap: string) => {
      expect(sent(result)).toEqual({ steps: 20 })
      if (result.ok) expect(result.artifact.diagnostics.map((d) => [d.code, d.message])).toContainEqual(['compile.link.dropped',
        `The wire from 'source.${tap}' into 'sink.steps' gives nothing: that field is no longer part of its node. Until a run can send nothing, the input is left out: a field sends its own value, and a required input without one refuses the run.`])
    }
    leftOut(tapInto({ type: 'TapGroup', values: { 'items.item0': 4 }, dynamic: { items: { members: ['item0'], seq: 2 } } }, 'items.item1'), 'items.item1')
    leftOut(tapInto({ type: 'TapChoice', values: { 'mode.amount': 5 }, dynamic: { mode: { selected: 'b' } } }, 'mode.amount'), 'mode.amount')
    leftOut(tapInto({ type: 'TapSlot', values: { 'model.weight': 6 } }, 'model.weight'), 'model.weight')

    // A server that takes the $absent marker gets it in place of the value,
    // for a field with its own value, so its on_absent policy decides.
    const gone = dynDoc({
      nodes: { source: { type: 'TapChoice', values: { 'mode.amount': 5 }, dynamic: { mode: { selected: 'b' } } }, sink: { type: 'IntSink' } },
      links: [[{ node: 'source', tap: 'mode.amount' }, ['sink', 'steps']]],
    })
    const marked = compile({ ...compileInput(gone), resolve: dynResolve, graphFeatures: [DINKSTER_GRAPH_FEATURE_ABSENT_INPUT] })
    expect(marked.ok, JSON.stringify(!marked.ok && marked.diagnostics)).toBe(true)
    if (marked.ok) {
      expect(marked.artifact.prompt['sink']!.inputs).toEqual({ steps: { $absent: { reason: "field 'source.mode.amount' is no longer part of its node" } } })
      expect(marked.artifact.diagnostics.map((d) => d.code)).not.toContain('compile.link.dropped')
    }

    // A field the node never declares is still an error.
    const unknown = tapInto(member, 'itemz.item0')
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.diagnostics.map((d) => d.code)).toContain('compile.tap.missingInput')
  })

  it('sends the member order a move leaves, with each value and wire still on its member', () => {
    const store = new DocumentStore(dynDoc({
      nodes: {
        source: { type: 'ImageSrc' },
        target: { type: 'OrderedGroup', values: { 'items.item0': 1, 'items.item2': 3 }, dynamic: { items: { members: ['item0', 'item1', 'item2'], seq: 3 } } },
      },
      links: [[['source', 'out'], ['target', 'items.item1']]],
    }), coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial', schemaResolverFor: () => dynResolve }))
    expect(store.dispatch({ command: 'dynamic.moveMember', params: { graphId: 'g0', nodeId: 'target', construct: 'items', member: 'item2', index: 0 } }).ok).toBe(true)
    const result = dynCompile(store.doc)
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']!.outputMembers).toEqual({ items: ['item2', 'item0', 'item1'] })
    expect(result.artifact.prompt['target']!.inputs).toEqual({ 'items.item0': 1, 'items.item1': ['source', 0], 'items.item2': 3 })
  })

  it('lowers named members by their names and enforces minimum membership', () => {
    const lowered = dynCompile(dynDoc({
      nodes: { target: { type: 'NamedGroup', values: { 'args.b': 9 }, dynamic: { args: { members: ['b'] } } } },
    }))
    expect(lowered.ok, JSON.stringify(!lowered.ok && lowered.diagnostics)).toBe(true)
    if (lowered.ok) expect(lowered.artifact.prompt['target']!.inputs).toEqual({ 'args.b': 9 })

    const missing = dynCompile(dynDoc({ nodes: { target: { type: 'NamedGroup' } } }))
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.diagnostics.map((diagnostic) => diagnostic.code)).toContain('elab.autogrow.underMin')
  })

  it('submits record member rows at <group>.<key>.<row>', () => {
    const result = dynCompile(dynDoc({ nodes: { target: {
      type: 'RecordGroup',
      values: { 'pairs.pair0.left': 1, 'pairs.pair0.right': 2 },
      dynamic: { pairs: { members: ['pair0'] } },
    } } }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']!.inputs).toEqual({
      'pairs.pair0.left': 1,
      'pairs.pair0.right': 2,
    })
  })

  it('carries the choices of group members as slotVariants under their flattened ids', () => {
    const result = dynCompile(dynDoc({ nodes: { target: {
      type: 'ChoiceGroup',
      values: { 'items.item0.mode.amount': 5 },
      dynamic: {
        items: { members: ['item0', 'item1'] },
        'items.item0.mode': { selected: 'a' },
        'items.item1.mode': { selected: 'b' },
      },
    } } }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt.target).toEqual({
      class_type: 'ChoiceGroup',
      outputIds: [],
      inputs: { 'items.item0.mode.amount': 5 },
      outputMembers: { items: ['item0', 'item1'] },
      slotVariants: {
        'items.item0.mode': 'a',
        'items.item1.mode': 'b',
      },
    })
  })

  it('lowers nested choices and only the rows of chosen options', () => {
    const result = dynCompile(dynDoc({ nodes: { target: {
      type: 'NestedChoice',
      values: { 'mode.frames.frame0': 1, 'mode.quality.steps': 2 },
      dynamic: {
        mode: { selected: 'batch' },
        'mode.frames': { members: ['frame0'] },
        'mode.quality': { selected: 'full' },
      },
    } } }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']).toEqual({
      class_type: 'NestedChoice',
      outputIds: [],
      inputs: {
        'mode.frames.frame0': 1,
        'mode.quality.steps': 2,
      },
      outputMembers: { 'mode.frames': ['frame0'] },
      slotVariants: { mode: 'batch', 'mode.quality': 'full' },
    })
  })

  it('rejects a required nested choice with nothing stored instead of deriving the first option', () => {
    const result = dynCompile(dynDoc({ nodes: { target: {
      type: 'NestedChoice',
      dynamic: { mode: { selected: 'batch' }, 'mode.frames': { members: [] } },
    } } }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error',
      message: expect.stringContaining("required choice 'mode.quality' has no stored option"),
    }))
  })

  it('carries the Flux.2 [pro] option key verbatim and lowers its rows', () => {
    const result = dynCompile(dynDoc({ nodes: { target: {
      type: 'PunctuationChoice',
      values: { 'mode.scale': 2 },
      dynamic: { mode: { selected: 'Flux.2 [pro]' } },
    } } }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']!.inputs).toEqual({ 'mode.scale': 2 })
    expect(result.artifact.prompt['target']!.slotVariants).toEqual({ mode: 'Flux.2 [pro]' })
  })

  it('submits the start option when a stored choice names an option the pack no longer has', () => {
    const result = dynCompile(dynDoc({ nodes: { target: {
      type: 'NestedChoice',
      dynamic: { mode: { selected: 'gone' } },
    } } }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt.target).toEqual({
      class_type: 'NestedChoice', inputs: {}, slotVariants: { mode: 'none' }, outputIds: [],
    })
  })

  it('submits an explicitly stored first option rather than the declared default', () => {
    const result = dynCompile(dynDoc({ nodes: { target: {
      type: 'NonFirstDefaultChoice',
      values: { 'mode.scale': 3 },
      dynamic: { mode: { selected: 'first' } },
    } } }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']).toEqual({
      class_type: 'NonFirstDefaultChoice',
      outputIds: [],
      inputs: { 'mode.scale': 3 },
      slotVariants: { mode: 'first' },
    })
  })

  it('compiles a persisted-first ResizeImageMaskNode with its selector and widget values', () => {
    const result = dynCompile(
      dynDoc({
        nodes: {
          source: { type: 'ComfyImageSrc' },
          target: {
            type: 'comfy.ResizeImageMaskNode',
            values: {
              scale_method: 'bicubic',
              'resize_type.width': 640,
              'resize_type.height': 480,
              'resize_type.crop': 'disabled',
            },
            dynamic: { resize_type: { selected: 'scale dimensions' } },
          },
          excluded: { type: 'PunctuationChoice' },
        },
        links: [[['source', 'image'], ['target', 'input']]],
      }),
      { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('target') }] },
    )
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt.target).toEqual({
      class_type: 'comfy.ResizeImageMaskNode',
      outputIds: ['resized'],
      inputs: {
        input: ['source', 0],
        scale_method: 'bicubic',
        'resize_type.width': 640,
        'resize_type.height': 480,
        'resize_type.crop': 'disabled',
      },
      slotVariants: { resize_type: 'scale dimensions' },
    })
    expect(result.artifact.prompt.excluded).toBeUndefined()
  })

  it('lowers open-slot values, links, and dependents only while the slot is active', () => {
    const valued = dynCompile(dynDoc({ nodes: { target: {
      type: 'OpenSlot', values: { model: 'value', 'model.weight': 0.5 },
    } } }))
    expect(valued.ok, JSON.stringify(!valued.ok && valued.diagnostics)).toBe(true)
    if (valued.ok) expect(valued.artifact.prompt['target']!.inputs).toEqual({ model: 'value', 'model.weight': 0.5 })

    const linked = dynCompile(dynDoc({
      nodes: { source: { type: 'ImageSrc' }, target: { type: 'OpenSlot', values: { 'model.weight': 0.75 } } },
      links: [[['source', 'out'], ['target', 'model']]],
    }))
    expect(linked.ok, JSON.stringify(!linked.ok && linked.diagnostics)).toBe(true)
    if (linked.ok) expect(linked.artifact.prompt['target']!.inputs).toEqual({ model: ['source', 0], 'model.weight': 0.75 })

    // A dependent's value is kept while the slot is inactive, never compiled and never warned about.
    const inactive = dynCompile(dynDoc({ nodes: { target: { type: 'OpenSlot', values: { 'model.weight': 0.5 } } } }))
    expect(inactive.ok, JSON.stringify(!inactive.ok && inactive.diagnostics)).toBe(true)
    if (inactive.ok) {
      expect(inactive.artifact.prompt['target']!.inputs).toEqual({})
      expect(inactive.artifact.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain('compile.value.unknownInput')
    }

    const absent = dynCompile(dynDoc({ nodes: { target: { type: 'OpenSlot' } } }))
    expect(absent.ok).toBe(true)
    if (absent.ok) expect(absent.artifact.prompt['target']!.inputs).toEqual({})
  })

  it('delivers into a group member through a reroute, a net, and a bypassed node', () => {
    const rerouted = dynCompile(dynDoc({
      nodes: { source: { type: 'ImageSrc' }, target: { type: 'ItemGroup', dynamic: { items: { members: ['item0'] } } } },
      reroutes: ['r'],
      links: [[['source', 'out'], { reroute: 'r' }], [{ reroute: 'r' }, ['target', 'items.item0']]],
    }))
    expect(rerouted.ok, JSON.stringify(!rerouted.ok && rerouted.diagnostics)).toBe(true)
    if (rerouted.ok) expect(rerouted.artifact.prompt['target']!.inputs).toEqual({ 'items.item0': ['source', 0] })

    const net = dynCompile(dynDoc({
      nodes: { source: { type: 'ImageSrc' }, target: { type: 'ItemGroup', dynamic: { items: { members: ['item0'] } } } },
      nets: [['images', ['source', 'out'], [['target', 'items.item0']]]],
    }))
    expect(net.ok, JSON.stringify(!net.ok && net.diagnostics)).toBe(true)
    if (net.ok) expect(net.artifact.prompt['target']!.inputs).toEqual({ 'items.item0': ['source', 0] })

    const bypassed = dynCompile(dynDoc({
      nodes: {
        source: { type: 'ImageSrc' },
        pass: { type: 'Passthrough', mode: 'bypassed' },
        target: { type: 'ItemGroup', dynamic: { items: { members: ['item0'] } } },
      },
      links: [[['source', 'out'], ['pass', 'in']], [['pass', 'out'], ['target', 'items.item0']]],
    }))
    expect(bypassed.ok, JSON.stringify(!bypassed.ok && bypassed.diagnostics)).toBe(true)
    if (bypassed.ok) expect(bypassed.artifact.prompt['target']!.inputs).toEqual({ 'items.item0': ['source', 0] })
  })

  it('activates an open type choice per subgraph occurrence from its live link', () => {
    const result = dynCompile(dynDoc({
      nodes: { source: { type: 'ImageSrc' }, linked: { type: '#sub' }, absent: { type: '#sub' } },
      links: [[['source', 'out'], ['linked', 'model']]],
      subgraphs: {
        sub: {
          nodes: { inner: { type: 'OpenSlot' } },
          boundary: { inputs: [{ id: 'model', binds: { kind: 'port', node: 'inner', port: 'model' } }] },
        },
      },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['linked.inner']!.inputs).toEqual({ model: ['source', 0] })
    expect(result.artifact.prompt['absent.inner']!.inputs).toEqual({})
  })

  it('lowers a linked input of the chosen variant at its flattened id with a slotVariants entry', () => {
    // Rows of the chosen variant submit under '<slotId>.<row>' and the stored
    // key travels once per node as slotVariants.
    const result = dynCompile(dynDoc({
      nodes: {
        slotSource: { type: 'ImageSrc' },
        valueSource: { type: 'ImageSrc' },
        target: { type: 'SpecializedSlot', dynamic: { slot: { selected: 'selected' } } },
      },
      links: [
        [['slotSource', 'out'], ['target', 'slot']],
        [['valueSource', 'out'], ['target', 'slot.x']],
      ],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']).toEqual({
      class_type: 'SpecializedSlot',
      outputIds: [],
      inputs: { slot: ['slotSource', 0], 'slot.x': ['valueSource', 0] },
      slotVariants: { slot: 'selected' },
    })
  })

  it('lowers a stored value on an input of the chosen variant', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        source: { type: 'ImageSrc' },
        target: {
          type: 'SpecializedSlot',
          dynamic: { slot: { selected: 'selected' } },
          values: { 'slot.x': 3 },
        },
      },
      links: [[['source', 'out'], ['target', 'slot']]],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']).toEqual({
      class_type: 'SpecializedSlot',
      outputIds: [],
      inputs: { slot: ['source', 0], 'slot.x': 3 },
      slotVariants: { slot: 'selected' },
    })
  })

  it('omits a disconnected stored type choice from a run but still refuses a required pin', () => {
    const doc = dynDoc({ nodes: {
      target: { type: 'SpecializedSlot', dynamic: { slot: { selected: 'selected' } }, values: { 'slot.x': 7 } },
    } })
    const optional = dynCompile(doc)
    expect(optional.ok, JSON.stringify(!optional.ok && optional.diagnostics)).toBe(true)
    if (optional.ok) expect(optional.artifact.prompt['target']).toEqual({
      class_type: 'SpecializedSlot', inputs: {}, outputIds: [],
    })
    const schema = dynSchemas['SpecializedSlot']!
    const required = compile({ ...compileInput(doc), resolve: (type) => type === schema.type ? {
      ...schema, body: schema.body.map((row) => row.kind === 'typeChoice' ? { ...row, required: true } : row),
    } : dynSchemas[type] })
    expect(required.ok ? required.artifact.diagnostics : required.diagnostics).toContainEqual(expect.objectContaining({
      code: 'compile.input.missing', blocksExecution: true,
      anchor: expect.objectContaining({ port: expect.objectContaining({ port: 'slot' }) }),
    }))
  })

  it('emits slotVariants for a connected variant with no rows (the key travels even with no dependents)', () => {
    // Settled contract (c2ac572): the elaborated schema's slotChoices join
    // the backend schema signature, so switching variants is a cache miss
    // even when the variant contributes no dependent inputs. The choice must
    // therefore travel whenever the slot participates in the prompt,
    // independent of dependent count.
    const result = dynCompile(dynDoc({
      nodes: {
        source: { type: 'ImageSrc' },
        target: { type: 'SpecializedSlot', dynamic: { slot: { selected: 'empty' } } },
      },
      links: [[['source', 'out'], ['target', 'slot']]],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['target']).toEqual({
      class_type: 'SpecializedSlot',
      outputIds: [],
      inputs: { slot: ['source', 0] },
      slotVariants: { slot: 'empty' },
    })
  })

  it('rejects a connected type choice whose stored variant the pack no longer has', () => {
    // A removed variant is no pick, so a connected type choice still needs
    // one before a run, as with no stored key.
    const result = dynCompile(dynDoc({
      nodes: {
        source: { type: 'ImageSrc' },
        target: { type: 'SpecializedSlot', dynamic: { slot: { selected: 'gone' } } },
      },
      links: [[['source', 'out'], ['target', 'slot']]],
    }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.diagnostics.find((c) => c.code === 'elab.slot.removedVariant')?.severity).toBe('warning')
    expect(result.diagnostics.some((d) => d.code === 'compile.slot.missingVariant')).toBe(true)
  })

  it('rejects a connected type choice with variants and no stored key', () => {
    // The backend elaborates the interface FROM the stored choice; a
    // connected slot with none (or an unknown key) is a deterministic
    // elaboration failure there, surfaced early here.
    const result = dynCompile(dynDoc({
      nodes: {
        source: { type: 'ImageSrc' },
        target: { type: 'SpecializedSlot' },
      },
      links: [[['source', 'out'], ['target', 'slot']]],
    }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.diagnostics.some((d) => d.code === 'compile.slot.missingVariant')).toBe(true)
  })

  it('scopes type choice variant validation to the partial closure', () => {
    const doc = dynDoc({
      nodes: {
        selectedSource: { type: 'ImageSrc' },
        selected: { type: 'Sink' },
        invalidSource: { type: 'ImageSrc' },
        invalid: { type: 'SpecializedSlot' },
      },
      links: [
        [['selectedSource', 'out'], ['selected', 'in']],
        [['invalidSource', 'out'], ['invalid', 'slot']],
      ],
    })
    const partial = dynCompile(doc, {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('selected') }],
    })
    expect(partial.ok, JSON.stringify(!partial.ok && partial.diagnostics)).toBe(true)
    if (partial.ok) {
      expect(partial.artifact.diagnostics.some((d) => d.code === 'compile.slot.missingVariant')).toBe(false)
      expect(Object.keys(partial.artifact.prompt).sort()).toEqual(['selected', 'selectedSource'])
    }

    const full = dynCompile(doc)
    expect(full.ok).toBe(false)
    if (!full.ok) expect(full.diagnostics.some((d) => d.code === 'compile.slot.missingVariant')).toBe(true)
  })

  it('keeps structural route errors that break an included partial path', () => {
    const doc = dynDoc({
      nodes: {
        source: { type: 'ImageSrc' },
        selected: { type: 'Sink' },
      },
      links: [[['source', 'missing'], ['selected', 'in']]],
    })
    const result = dynCompile(doc, {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('selected') }],
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'compile.port.unknownOutput')).toBe(true)
  })

  it('keeps declared UI-only state out of the run without warning about it', () => {
    const schema = dynSchemaOf('UIState', [
      { kind: 'state', id: 'follow_run', type: { kind: 'concrete', name: 'STRING' }, default: '', partOfRun: false },
      { kind: 'state', id: 'boxes', type: { kind: 'concrete', name: 'STRING' }, default: '', partOfRun: true },
    ])
    const doc = dynDoc({ nodes: { editor: { type: 'UIState', values: { follow_run: 'run-7', boxes: 'drawn', removed: 3 } } } })
    const result = compile({ ...compileInput(doc), resolve: () => schema })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['editor']?.inputs).toEqual({ boxes: 'drawn' })
    expect(result.artifact.diagnostics.filter((item) => item.code === 'compile.value.unknownInput').map((item) => item.data?.['input'])).toEqual(['removed'])
  })

  it('scopes staged value diagnostics to the partial closure', () => {
    const assetRef = {
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'cat.png',
      size: 3,
      mediaType: 'image/png',
      virtualPath: '',
    }
    const doc = dynDoc({
      nodes: {
        selectedSource: { type: 'ImageSrc' },
        selected: { type: 'Sink' },
        staleValue: { type: 'Sink', values: { removed: 1 } },
        unsupportedAsset: { type: 'AssetLiteral', values: { in: assetRef } },
      },
      links: [[['selectedSource', 'out'], ['selected', 'in']]],
    })
    const partial = dynCompile(doc, {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('selected') }],
    })
    expect(partial.ok, JSON.stringify(!partial.ok && partial.diagnostics)).toBe(true)
    if (!partial.ok) return
    expect(partial.artifact.diagnostics.some((d) => d.code === 'compile.value.unknownInput')).toBe(false)
    expect(partial.artifact.diagnostics.some((d) => d.code === 'compile.value.assetSourceUnsupported')).toBe(false)

    const full = dynCompile(doc)
    expect(full.ok).toBe(false)
    if (!full.ok) {
      expect(full.diagnostics.some((d) => d.code === 'compile.value.unknownInput')).toBe(true)
      expect(full.diagnostics.some((d) => d.code === 'compile.value.assetSourceUnsupported')).toBe(true)
    }
  })

  it('group members: links and prompt keys use the flattened id', () => {
    const result = dynCompile(
      dynDoc({
        nodes: {
          a: { type: 'ImageSrc' },
          b: { type: 'ImageSrc' },
          g: { type: 'Batcher', dynamic: { images: { members: ['image0', 'image1'] } } },
        },
        links: [
          [['a', 'out'], ['g', 'images.image0']],
          [['b', 'out'], ['g', 'images.image1']],
        ],
      }),
    )
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['g']!.inputs).toEqual({
      'images.image0': ['a', 0],
      'images.image1': ['b', 0],
    })
    expect(result.artifact.provenance.inputSources?.['g']).toEqual({
      'images.image0': { node: 'g', port: 'images.image0' },
      'images.image1': { node: 'g', port: 'images.image1' },
    })
  })

  it('member values compile under flattened ids; unset stored members take the member default; ghosts never compile', () => {
    const result = dynCompile(
      dynDoc({
        nodes: {
          g: {
            type: 'Weigher',
            values: { 'weights.w0': 2 },
            dynamic: { weights: { members: ['w0', 'w1'] } },
          },
        },
      }),
    )
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    // Exactly the two stored members: the spare ghost has no apiName.
    expect(result.artifact.prompt['g']!.inputs).toEqual({ 'weights.w0': 2, 'weights.w1': 0.5 })
    expect(result.artifact.diagnostics).toEqual([])
  })

  it('member order travels in outputMembers; values stay with their keys', () => {
    const result = dynCompile(
      dynDoc({
        nodes: {
          g: {
            type: 'Weigher',
            values: { 'weights.w0': 1, 'weights.w1': 2 },
            dynamic: { weights: { members: ['w1', 'w0'] } }, // w1 now first
          },
        },
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['g']!.inputs).toEqual({ 'weights.w0': 1, 'weights.w1': 2 })
    expect(result.artifact.prompt['g']!.outputMembers).toEqual({ weights: ['w1', 'w0'] })
  })

  it('output groups: link indexes count non-ghost elaborated outputs', () => {
    const result = dynCompile(
      dynDoc({
        nodes: {
          s: { type: 'Splitter', dynamic: { outs: { members: ['o0', 'o1'] } } },
          k0: { type: 'Sink' },
          k1: { type: 'Sink' },
        },
        links: [
          [['s', 'outs.o1'], ['k0', 'in']],
          [['s', 'last'], ['k1', 'in']],
        ],
      }),
    )
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['s']).toEqual({
      class_type: 'Splitter',
      inputs: {},
      outputIds: ['outs.o0', 'outs.o1', 'last'],
      outputMembers: { outs: ['o0', 'o1'] },
    })
    expect(result.artifact.prompt['k0']!.inputs).toEqual({ in: ['s', 1] })
    // 'last' sits after members o0(0), o1(1); the ghost is skipped in wiring.
    expect(result.artifact.prompt['k1']!.inputs).toEqual({ in: ['s', 2] })
  })

  it('count groups of outputs compile their positional members and link member 1', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        s: { type: 'CountSplitter', values: { count: 3 } },
        k: { type: 'Sink' },
      },
      links: [[['s', 'images.1'], ['k', 'in']]],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt.s).toEqual({
      class_type: 'CountSplitter',
      inputs: { count: 3 },
      outputIds: ['images.0', 'images.1', 'images.2'],
      outputMembers: { images: ['0', '1', '2'] },
    })
    expect(result.artifact.prompt.k!.inputs).toEqual({ in: ['s', 1] })
    const restored = dynCompile(loadDocument(JSON.parse(JSON.stringify(result.artifact.snapshot))).document!)
    expect(restored.ok).toBe(true)
    if (restored.ok) expect(restored.artifact.prompt).toEqual(result.artifact.prompt)
  })

  it('keeps static output positions around count groups that share one count input', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        source: { type: 'CountMultiSplitter', values: { count: 2 } },
        before: { type: 'Sink' },
        image: { type: 'Sink' },
        after: { type: 'Sink' },
        mask: { type: 'Sink' },
      },
      links: [
        [['source', 'before'], ['before', 'in']],
        [['source', 'images.1'], ['image', 'in']],
        [['source', 'after'], ['after', 'in']],
        [['source', 'masks.0'], ['mask', 'in']],
      ],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt.source?.outputIds).toEqual(['before', 'images.0', 'images.1', 'after', 'masks.0', 'masks.1'])
    expect(result.artifact.prompt.source?.outputMembers).toEqual({ images: ['0', '1'], masks: ['0', '1'] })
    expect(result.artifact.prompt.before?.inputs.in).toEqual(['source', 0])
    expect(result.artifact.prompt.image?.inputs.in).toEqual(['source', 2])
    expect(result.artifact.prompt.after?.inputs.in).toEqual(['source', 3])
    expect(result.artifact.prompt.mask?.inputs.in).toEqual(['source', 4])
  })

  it('choice: the stored key travels in slotVariants, chosen option values submit, values of other options never warn', () => {
    const result = dynCompile(
      dynDoc({
        nodes: {
          m: {
            type: 'Modal',
            values: { 'mode.strength': 0.7 },
            dynamic: { mode: { selected: 'advanced' } },
          },
        },
      }),
    )
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['m']!.inputs).toEqual({
      'mode.strength': 0.7,
      'mode.bias': 0, // option widget default
    })
    expect(result.artifact.prompt['m']!.slotVariants).toEqual({ mode: 'advanced' })
    expect(result.artifact.diagnostics).toEqual([])

    const simple = dynCompile(dynDoc({ nodes: { m: {
      type: 'Modal',
      values: { 'mode.strength': 0.3, 'mode.bias': 5 }, // bias: kept, not compiled, no warning
      dynamic: { mode: { selected: 'simple' } },
    } } }))
    expect(simple.ok, JSON.stringify(!simple.ok && simple.diagnostics)).toBe(true)
    if (!simple.ok) return
    expect(simple.artifact.prompt['m']!.inputs).toEqual({ 'mode.strength': 0.3 })
    expect(simple.artifact.prompt['m']!.slotVariants).toEqual({ mode: 'simple' })
    expect(simple.artifact.diagnostics).toEqual([])
  })

  it('boundary items bind individual group members through subgraphs', () => {
    const result = dynCompile(
      dynDoc({
        nodes: {
          a: { type: 'ImageSrc' },
          s0: { type: '#sub' },
        },
        links: [[['a', 'out'], ['s0', 'first']]],
        subgraphs: {
          sub: {
            nodes: { b: { type: 'Batcher', dynamic: { images: { members: ['image0'] } } } },
            boundary: {
              inputs: [{ id: 'first', binds: { kind: 'port', node: 'b', port: 'images.image0' } }],
            },
          },
        },
      }),
    )
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['s0.b']!.inputs).toEqual({ 'images.image0': ['a', 0] })
  })
})

// ---------------------------------------------------------------------------
// Wireability, synthetic members, duplicates, and muted endpoints.
// ---------------------------------------------------------------------------

describe('dynamic wireability and interface integrity', () => {

  it('duplicate elaborated input ids are compile errors, not overwrites', () => {
    const result = dynCompile(dynDoc({ nodes: { d: { type: 'DupIn' } } }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'elab.projectedNamespaceCollision',
    }))
  })

  it('static input ids containing #/% compile stored raw-keyed values', () => {
    const result = dynCompile(
      dynDoc({ nodes: { o: { type: 'Odd', values: { 'a#b': 1, 'c%d': 2 } } } }),
    )
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    // Wire names are the RAW schema ids; neither value warns nor drops.
    expect(result.artifact.prompt['o']!.inputs).toEqual({ 'a#b': 1, 'c%d': 2 })
    expect(result.artifact.diagnostics.some((d) => d.code === 'compile.value.unknownInput')).toBe(false)
  })

})

describe('muted endpoints skip port validation', () => {
  const droppedOnly = (result: ReturnType<typeof dynCompile>): void => {
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const codes = result.artifact.diagnostics.map((d) => d.code)
    expect(codes).toContain('compile.link.dropped')
    // The consumer's required input legitimately goes unfilled once the link
    // is dropped - but NO schema/port validation error may surface.
    const allowed = new Set(['compile.link.dropped', 'compile.input.missing'])
    expect(codes.filter((c) => c.startsWith('compile.') && !allowed.has(c))).toEqual([])
  }

  it('a muted producer of an UNKNOWN type only drops the link', () => {
    droppedOnly(
      dynCompile(
        dynDoc({
          nodes: { u: { type: 'NoSuchType', mode: 'muted' }, k: { type: 'Sink' } },
          links: [[['u', 'out'], ['k', 'in']]],
        }),
      ),
    )
  })

})

describe("a muted node's outputs give nothing", () => {
  const target = { type: 'ItemGroup', dynamic: { items: { members: ['item0'] } } }
  const marked = (doc: WorkflowDocument, features: string[] = []) => {
    const result = compile({ ...compileInput(doc), resolve: dynResolve, graphFeatures: [DINKSTER_GRAPH_FEATURE_ABSENT_INPUT, ...features] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return undefined
    expect(result.artifact.diagnostics.map((d) => d.code)).not.toContain('compile.link.dropped')
    return result.artifact.prompt
  }
  const absent = (reason: string) => ({ 'items.item0': { $absent: { reason } } })
  const inner = (mode?: 'muted') => ({
    nodes: { loader: { type: 'ImageSrc', title: 'Inner loader', ...(mode ? { mode } : {}) } },
    boundary: { outputs: [{ id: 'image', binds: { kind: 'port', node: 'loader', port: 'out' } }] },
  })

  it('sends $absent naming the muted node, directly, through a reroute, a net and a subgraph boundary', () => {
    const source = { type: 'ImageSrc', title: 'Loader', mode: 'muted' as const }
    expect(marked(dynDoc({ nodes: { source, target }, links: [[['source', 'out'], ['target', 'items.item0']]] }))?.['target']!.inputs)
      .toEqual(absent("'Loader' is muted"))
    expect(marked(dynDoc({ nodes: { source: { type: 'ImageSrc', mode: 'muted' }, target }, links: [[['source', 'out'], ['target', 'items.item0']]] }))?.['target']!.inputs)
      .toEqual(absent("'ImageSrc' is muted"))
    expect(marked(dynDoc({
      nodes: { source, target },
      reroutes: ['r'],
      links: [[['source', 'out'], { reroute: 'r' }], [{ reroute: 'r' }, ['target', 'items.item0']]],
    }))?.['target']!.inputs).toEqual(absent("'Loader' is muted"))
    expect(marked(dynDoc({ nodes: { source, target }, nets: [['images', ['source', 'out'], [['target', 'items.item0']]]] }))?.['target']!.inputs)
      .toEqual(absent("'Loader' is muted"))

    const throughBoundary = marked(dynDoc({
      nodes: { sub: { type: '#sub' }, target },
      links: [[['sub', 'image'], ['target', 'items.item0']]],
      subgraphs: { sub: inner('muted') },
    }))
    expect(throughBoundary?.['target']!.inputs).toEqual(absent("'Inner loader' is muted"))
    expect(Object.keys(throughBoundary ?? {})).toEqual(['target'])

    const mutedSubgraph = marked(dynDoc({
      nodes: { sub: { type: '#sub', title: 'Image stage', mode: 'muted' }, target },
      links: [[['sub', 'image'], ['target', 'items.item0']]],
      subgraphs: { sub: inner() },
    }))
    expect(mutedSubgraph?.['target']!.inputs).toEqual(absent("'Image stage' is muted"))
    expect(Object.keys(mutedSubgraph ?? {})).toEqual(['target'])

    // A bypassed node hands on what it receives, here nothing; the reason names the muted node.
    expect(marked(dynDoc({
      nodes: { source, pass: { type: 'Passthrough', title: 'Pass', mode: 'bypassed' }, target },
      links: [[['source', 'out'], ['pass', 'in']], [['pass', 'out'], ['target', 'items.item0']]],
    }))?.['target']!.inputs).toEqual(absent("'Loader' is muted"))

    // An input whose type is a variable takes the marker too: it is not a literal needing a type.
    const anyValue = dynDoc({ nodes: { source, has: { type: 'AnyValue' } }, links: [[['source', 'out'], ['has', 'value']]] })
    expect(marked(anyValue, [DINKSTER_GRAPH_FEATURE_REGIONS])?.['has']!.inputs)
      .toEqual({ value: { $absent: { reason: "'Loader' is muted" } } })
  })

  it.each([1, 2])('preserves absence policies and dormant values through %s renamed boundaries', (depth) => {
    for (const policy of ['skip', 'omit', 'accept', 'fail'] as const) {
      const amount = dynInput('amount', {
        type: INT, displayName: 'Amount', optional: policy === 'omit', onAbsent: policy,
        widget: { widgetType: 'INT', options: {}, default: 4 },
      })
      const receiver = dynSchemaOf('Receiver', [amount, { kind: 'output', id: 'out', type: INT }])
      const resolve = (type: string) => type === receiver.type ? receiver : dynResolve(type)
      const field = depth === 1 ? 'gain' : 'boost'
      const initial = dynDoc({
        nodes: {
          literal: { type: 'Primitive', values: { value: 90 } },
          runtime: { type: 'IntSrc', title: 'Outside source' },
          first: { type: depth === 1 ? '#detail' : '#portrait', values: { [field]: 10 } },
          second: { type: depth === 1 ? '#detail' : '#portrait', values: { [field]: 80 } },
        },
        subgraphs: {
          detail: {
            nodes: { inner: { type: 'Receiver', values: { amount: 3 } }, extra: { type: 'Receiver', values: { amount: 13 } } },
            boundary: { inputs: [{ id: 'gain', promoted: true,
              binds: { kind: 'port', node: 'inner', port: 'amount' },
              alsoBinds: [{ kind: 'port', node: 'extra', port: 'amount' }],
            }] },
          },
          ...(depth === 2 ? { portrait: {
            nodes: { detail: { type: '#detail', values: { gain: 31 } } },
            boundary: { inputs: [{ id: 'boost', promoted: true, binds: { kind: 'port', node: 'detail', port: 'gain' } }] },
          } } : {}),
        },
      })
      const first = depth === 1 ? 'first.inner' : 'first.detail.inner'
      const extra = depth === 1 ? 'first.extra' : 'first.detail.extra'
      const second = depth === 1 ? 'second.inner' : 'second.detail.inner'
      const secondExtra = depth === 1 ? 'second.extra' : 'second.detail.extra'
      const compiled = (document: WorkflowDocument) => {
        const result = compile({ ...compileInput(document, { kind: 'full' }, resolve), graphFeatures: [DINKSTER_GRAPH_FEATURE_ABSENT_INPUT] })
        expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
        if (!result.ok) throw new Error('Absence fixture did not compile')
        return result.artifact
      }
      const baseline = compiled(initial).prompt
      expect(baseline).toEqual({
        [first]: { class_type: 'Receiver', inputs: { amount: 10 }, outputIds: ['out'] },
        [extra]: { class_type: 'Receiver', inputs: { amount: 10 }, outputIds: ['out'] },
        [second]: { class_type: 'Receiver', inputs: { amount: 80 }, outputIds: ['out'] },
        [secondExtra]: { class_type: 'Receiver', inputs: { amount: 80 }, outputIds: ['out'] },
      })
      const forwarded = documentResolver(initial, resolve)(initial.graphs.g0!.nodes.first!.type)!.body[0]!
      const { outer: _outer, ...shown } = forwarded as InputSpec
      expect(shown).toEqual({ ...amount, id: field, optional: true,
        widget: { ...amount.widget!, default: depth === 1 ? 3 : 31 },
      })
      for (const middle of depth === 1 ? [undefined] : [31, undefined]) {
        const fallback = structuredClone(initial)
        Object.assign(fallback.graphs.g0!.nodes.first!, { values: {} })
        if (depth === 2) Object.assign(fallback.graphs.portrait!.nodes.detail!, { values: middle === undefined ? {} : { gain: middle } })
        const plain = compiled(dynDoc({ nodes: {
          first: { type: 'Receiver', values: { amount: middle ?? 3 } },
          extra: { type: 'Receiver', values: { amount: middle ?? 13 } },
          second: { type: 'Receiver', values: { amount: 80 } },
          secondExtra: { type: 'Receiver', values: { amount: 80 } },
        } })).prompt
        expect(compiled(fallback).prompt).toEqual({
          [first]: plain.first, [extra]: plain.extra, [second]: plain.second, [secondExtra]: plain.secondExtra,
        })
      }
      for (const source of ['literal', 'runtime'] as const) {
        const store = new DocumentStore(initial, coreCommandRegistry(), 100, undefined,
          () => ({ kind: 'initial', schemaResolverFor: doc => documentResolver(doc, resolve) }))
        expect(store.dispatch({ command: 'link.connect', params: {
          graphId: 'g0', from: { node: source, port: source === 'literal' ? 'INT' : 'out' }, to: { node: 'first', port: field },
        } }).ok).toBe(true)
        const connected = store.doc
        const expected = { ...baseline,
          [first]: { ...baseline[first]!, inputs: { amount: source === 'literal' ? 90 : ['runtime', 0] } },
          [extra]: { ...baseline[extra]!, inputs: { amount: source === 'literal' ? 90 : ['runtime', 0] } },
          ...(source === 'runtime' ? { runtime: { class_type: 'IntSrc', inputs: {}, outputIds: ['out'] } } : {}),
        }
        expect(compiled(connected).prompt).toEqual(expected)
        expect(connected.graphs.g0!.nodes.first!.values).toEqual({ [field]: 10 })
        expect(connected.graphs.g0!.nodes.second).toEqual(initial.graphs.g0!.nodes.second)
        expect(connected.graphs.detail).toEqual(initial.graphs.detail)
        if (depth === 2) expect(connected.graphs.portrait).toEqual(initial.graphs.portrait)
        expect(store.dispatch({ command: 'node.setMode', params: { graphId: 'g0', nodeIds: [source], mode: 'muted' } }).ok).toBe(true)
        const muted = store.doc
        const absent = compiled(muted)
        expect(absent.prompt).toEqual({ ...baseline,
          [first]: { ...baseline[first]!, inputs: { amount: { $absent: { reason: source === 'literal' ? "'Primitive' is muted" : "'Outside source' is muted" } } } },
          [extra]: { ...baseline[extra]!, inputs: { amount: { $absent: { reason: source === 'literal' ? "'Primitive' is muted" : "'Outside source' is muted" } } } },
        })
        expect(absent.diagnostics.filter(d => d.code === 'compile.input.skipped').map(d => d.anchor).sort((a, b) =>
          String(a?.occurrence?.node).localeCompare(String(b?.occurrence?.node))))
          .toEqual(policy === 'skip' ? ['extra', 'inner'].map(node => ({
            occurrence: { instancePath: depth === 1 ? ['first'] : ['first', 'detail'], node },
            port: { node, port: 'amount' },
          })) : [])
        const reopened = loadDocument(JSON.parse(JSON.stringify(muted))).document!
        expect(reopened).toEqual(muted)
        expect(compiled(reopened).prompt).toEqual(absent.prompt)
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(connected)
        expect(compiled(store.doc).prompt).toEqual(expected)
        expect(store.redo()).toBe(true)
        expect(store.doc).toEqual(muted)
        const link = Object.values(connected.graphs.g0!.links)[0]!
        expect(store.dispatch({ command: 'link.disconnect', params: { graphId: 'g0', linkId: link.id } }).ok).toBe(true)
        expect(compiled(store.doc).prompt).toEqual(baseline)
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(muted)
        expect(store.redo()).toBe(true)
        expect(compiled(store.doc).prompt).toEqual(baseline)
        const disconnected = store.doc
        expect(store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'first', inputId: field, value: 24 } }).ok).toBe(true)
        const edited = compiled(store.doc).prompt
        expect(edited).toEqual({ ...baseline,
          [first]: { ...baseline[first]!, inputs: { amount: 24 } },
          [extra]: { ...baseline[extra]!, inputs: { amount: 24 } },
        })
        const afterEdit = store.doc
        expect(afterEdit.graphs.detail).toEqual(initial.graphs.detail)
        expect(afterEdit.graphs.portrait).toEqual(initial.graphs.portrait)
        expect(afterEdit.graphs.g0!.nodes.second).toEqual(initial.graphs.g0!.nodes.second)
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(disconnected)
        expect(store.redo()).toBe(true)
        expect(store.doc).toEqual(afterEdit)
        const loadedEdit = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
        expect(loadedEdit).toEqual(afterEdit)
        expect(compiled(loadedEdit).prompt).toEqual(edited)
      }
    }
  })

  it("sends $absent for a field's output on a muted node", () => {
    const prompt = marked(dynDoc({
      nodes: {
        source: { type: 'TapChoice', title: 'Amounts', mode: 'muted', values: { 'mode.amount': 5 }, dynamic: { mode: { selected: 'a' } } },
        sink: { type: 'TapGroup', dynamic: { items: { members: ['item0'] } } },
      },
      links: [[{ node: 'source', tap: 'mode.amount' }, ['sink', 'items.item0']]],
    }))
    expect(prompt?.['sink']!.inputs).toEqual(absent("'Amounts' is muted"))
  })

  it('leaves the input out with a warning on a server without $absent', () => {
    const plain = dynCompile(dynDoc({
      nodes: { source: { type: 'ImageSrc', mode: 'muted' }, target },
      links: [[['source', 'out'], ['target', 'items.item0']]],
    }))
    expect(plain.ok && plain.artifact.prompt['target']!.inputs).toEqual({})
    expect(plain.ok && plain.artifact.diagnostics.map((d) => d.code)).toContain('compile.link.dropped')
  })

  it('skips a node whose required input receives nothing, and what needs it, with a warning on the first', () => {
    // k needs the muted image; after needs k's output; maybe takes it only if present.
    const nodes = {
      source: { type: 'ImageSrc', title: 'Loader', mode: 'muted' as const },
      k: { type: 'Passthrough', title: 'Blur' },
      after: { type: 'Sink', title: 'Save' },
      maybe: target,
      other: { type: 'ImageSrc' },
    }
    const links: [DynEnd, DynEnd][] = [
      [['source', 'out'], ['k', 'in']], [['k', 'out'], ['after', 'in']], [['k', 'out'], ['maybe', 'items.item0']],
    ]
    const result = compile({ ...compileInput(dynDoc({ nodes, links })), resolve: dynResolve, graphFeatures: [DINKSTER_GRAPH_FEATURE_ABSENT_INPUT] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['k']!.inputs).toEqual({ in: { $absent: { reason: "'Loader' is muted" } } })
    expect(result.artifact.diagnostics.filter((d) => d.code === 'compile.input.skipped').map((d) => [d.anchor?.occurrence?.node, d.anchor?.port?.port, d.severity, d.message])).toEqual([
      ['k', 'in', 'warning', "Receives nothing because 'Loader' is muted, so this node is skipped in the run."],
    ])
    expect(result.artifact.diagnostics.map((d) => d.code)).not.toContain('compile.link.dropped')

    // When every node the run asks for would be skipped, the run is not sent:
    // after is skipped only because k is, so the refusal names no warning of its own.
    const only = compile({
      ...compileInput(dynDoc({ nodes, links }), { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('after') }] }),
      resolve: dynResolve,
      graphFeatures: [DINKSTER_GRAPH_FEATURE_ABSENT_INPUT],
    })
    expect(only.ok).toBe(false)
    if (!only.ok) expect(only.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining(['compile.input.skipped', 'compile.run.allSkipped']))
    // What such a run would include is still known, so the editor can offer it and say why it is refused.
    const closure = scopeClosure({
      ...compileInput(dynDoc({ nodes, links }), { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('after') }] }),
      resolve: dynResolve,
      graphFeatures: [DINKSTER_GRAPH_FEATURE_ABSENT_INPUT],
    })
    expect([...closure?.included ?? []].sort()).toEqual(['after', 'k'])
  })

  it('keeps a wire into a muted node as before', () => {
    const into = compile({
      ...compileInput(dynDoc({
        nodes: { source: { type: 'ImageSrc' }, pass: { type: 'Passthrough', mode: 'muted' } },
        links: [[['source', 'out'], ['pass', 'in']]],
      })),
      resolve: dynResolve,
      graphFeatures: [DINKSTER_GRAPH_FEATURE_ABSENT_INPUT],
    })
    expect(into.ok && Object.keys(into.artifact.prompt)).toEqual(['source'])
    expect(into.ok && into.artifact.diagnostics.map((d) => d.code)).toContain('compile.link.dropped')
  })
})

describe('unresolved nodes outside the executed scope', () => {
  const unknownDiags = (diagnostics: readonly { code: string; severity: string }[]) =>
    diagnostics.filter((diagnostic) => diagnostic.code === 'compile.schema.unknown')

  it('a disconnected unresolved node does not block a full compile and stays out of the prompt', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        src: { type: 'ImageSrc' },
        sink: { type: 'Sink' },
        ghost: { type: 'NotARealNode' },
      },
      links: [[['src', 'out'], ['sink', 'in']]],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['sink', 'src'])
    const unknown = unknownDiags(result.artifact.diagnostics)
    expect(unknown).toHaveLength(1)
    expect(unknown[0]!.severity).toBe('warning')
  })

  it('partial execution of a valid selection succeeds while an unresolved node exists elsewhere', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        src: { type: 'ImageSrc' },
        sink: { type: 'Sink' },
        ghost: { type: 'NotARealNode' },
        orphan: { type: 'NonOutputSink' },
      },
      links: [
        [['src', 'out'], ['sink', 'in']],
        [['ghost', 'out'], ['orphan', 'in']],
      ],
    }), { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('sink') }] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['sink', 'src'])
    const unknown = unknownDiags(result.artifact.diagnostics)
    expect(unknown.length).toBeGreaterThan(0)
    for (const diagnostic of unknown) expect(diagnostic.severity).toBe('warning')
  })

  it('still fails a full compile when the unresolved node feeds an output node', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        ghost: { type: 'NotARealNode' },
        sink: { type: 'Sink' },
      },
      links: [[['ghost', 'out'], ['sink', 'in']]],
    }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(unknownDiags(result.diagnostics).some((diagnostic) => diagnostic.severity === 'error')).toBe(true)
  })

  it('still fails partial execution when the unresolved node feeds the executed scope', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        src: { type: 'ImageSrc' },
        ghost: { type: 'NotARealNode' },
        sink: { type: 'Sink' },
      },
      links: [
        [['ghost', 'out'], ['sink', 'in']],
      ],
    }), { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('sink') }] })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(unknownDiags(result.diagnostics).some((diagnostic) => diagnostic.severity === 'error')).toBe(true)
  })

})

describe('Primitive and Switch as ordinary nodes', () => {
  const soften = {
    nodes: {
      prim: { type: 'Primitive', values: { value: 4 } },
      sink: { type: 'IntSink', values: { steps: 3 } },
    },
    links: [[['prim', 'INT'], ['sink', 'steps']]] as [DynEnd, DynEnd][],
    boundary: { inputs: [{ id: 'amount', binds: { kind: 'port', node: 'prim', port: 'value' } }] },
  }

  it('bakes a known value into every field it feeds and does not run the Primitive', () => {
    const doc = dynDoc({
      nodes: {
        prim: { type: 'Primitive', values: { value: 11 } },
        a: { type: 'IntSink', values: { steps: 3 } },
        b: { type: 'IntSink', values: { steps: 5 } },
      },
      links: [[['prim', 'INT'], ['a', 'steps']], [['prim', 'INT'], ['b', 'steps']]],
    })
    const result = dynCompile(doc)
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['a', 'b'])
    expect(result.artifact.prompt['a']!.inputs).toEqual({ steps: 11 })
    expect(result.artifact.prompt['b']!.inputs).toEqual({ steps: 11 })
    expect(doc.graphs.g0!.nodes['a']!.values).toEqual({ steps: 3 })
  })

  it('bakes a known choice into the choice field it feeds', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        choice: { type: 'Choice', values: { value: 'dpm' } },
        sink: { type: 'SamplerSink', values: { sampler: 'euler' } },
      },
      links: [[['choice', 'COMBO'], ['sink', 'sampler']]],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt)).toEqual(['sink'])
    expect(result.artifact.prompt['sink']!.inputs).toEqual({ sampler: 'dpm' })
  })

  it.each(['p-123', null])('passes the exact mount identity %s rather than the stored destination', (value) => {
    const result = dynCompile(dynDoc({
      nodes: { source: { type: 'Mount', values: { value } }, sink: { type: 'MountSink', values: { mount: 'archive' } } },
      links: [[['source', 'mount'], ['sink', 'mount']]],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt)).toEqual(['sink'])
    expect(result.artifact.prompt['sink']!.inputs).toEqual({ mount: value })
  })

  it('runs a Primitive typed by a type variable instead of baking its value', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        prim: { type: 'VarPrimitive', values: { value: { $typed: { type: 'INT', value: 7 } } } },
        sink: { type: 'IntSink', values: { steps: 3 } },
      },
      links: [[['prim', 'out'], ['sink', 'steps']]],
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['prim', 'sink'])
    expect(result.artifact.prompt['sink']!.inputs).toEqual({ steps: ['prim', 0] })
  })

  it('advances the Primitive control only for consumers that run', () => {
    const doc = dynDoc({
      nodes: {
        prim: { type: 'Primitive', values: { value: 11 } },
        a: { type: 'IntSink', values: { steps: 3 } },
        b: { type: 'IntSink', values: { steps: 5 } },
      },
      links: [[['prim', 'INT'], ['a', 'steps']], [['prim', 'INT'], ['b', 'steps']]],
    })
    const result = dynCompile(doc, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('a') }] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    const controllers = result.artifact.provenance.controllerInputs ?? []
    expect(controllers.map((controller) => [controller.runtimeId, controller.sources.map((source) => 'valueKey' in source && source.occurrence.node)])).toEqual([
      ['a', ['prim']],
    ])
  })

  it('gives each subgraph node its own promoted Primitive value', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        first: { type: '#soften', values: { amount: 11 } },
        second: { type: '#soften', values: { amount: 37 } },
      },
      subgraphs: { soften },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['first.sink', 'second.sink'])
    expect(result.artifact.prompt['first.sink']!.inputs).toEqual({ steps: 11 })
    expect(result.artifact.prompt['second.sink']!.inputs).toEqual({ steps: 37 })
  })

  it('passes the producer of a wired Primitive on, inside and across a subgraph boundary', () => {
    const result = dynCompile(dynDoc({
      nodes: {
        counter: { type: 'IntSrc' },
        prim: { type: 'Primitive', values: { value: 11 } },
        sink: { type: 'IntSink', values: { steps: 3 } },
        outer: { type: 'IntSrc' },
        inst: { type: '#soften', values: { amount: 37 } },
      },
      links: [
        [['counter', 'out'], ['prim', 'value']],
        [['prim', 'INT'], ['sink', 'steps']],
        [['outer', 'out'], ['inst', 'amount']],
      ],
      subgraphs: { soften },
    }))
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.artifact.prompt).sort()).toEqual(['counter', 'inst.sink', 'outer', 'sink'])
    expect(result.artifact.prompt['sink']!.inputs).toEqual({ steps: ['counter', 0] })
    expect(result.artifact.prompt['inst.sink']!.inputs).toEqual({ steps: ['outer', 0] })
  })

  it('prunes by a pick that a known Primitive feeds, counting positions in stored order', () => {
    const doc = dynDoc({
      nodes: {
        prim: { type: 'Primitive', values: { value: 2 } },
        sourceA: { type: 'ImageSrc' },
        sourceB: { type: 'ImageSrc' },
        sourceC: { type: 'ImageSrc' },
        selector: { type: 'Switch', values: { pick: 'a' }, dynamic: { branch: { members: ['c', 'a', 'b'] } } },
      },
      links: [
        [['prim', 'INT'], ['selector', 'pick']],
        [['sourceA', 'out'], ['selector', 'branch.a']],
        [['sourceB', 'out'], ['selector', 'branch.b']],
        [['sourceC', 'out'], ['selector', 'branch.c']],
      ],
    })
    const scope: ExecutionScope = { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('selector') }] }
    const result = compile({ ...compileInput(doc, scope), resolve: dynResolve, graphFeatures: ['typedLiteral'] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    const closure = scopeClosure({ ...compileInput(doc, scope), resolve: dynResolve, graphFeatures: ['typedLiteral'] })!
    expect([...closure.included].sort()).toEqual(['selector', 'sourceB'])
    if (result.ok) expect(result.artifact.prompt['selector']!.inputs['pick']).toEqual({ $typed: { type: 'INT', value: 2 } })
  })

  // Member a is named "c" and member c "Quick": a name wins over a key.
  const namedSwitchDoc = (pickSource: DynNode) => dynDoc({
    nodes: {
      source: pickSource,
      sourceA: { type: 'ImageSrc' },
      sourceB: { type: 'ImageSrc' },
      sourceC: { type: 'ImageSrc' },
      selector: { type: 'NamedSwitch', values: { pick: 'b' }, dynamic: { branch: { members: ['a', 'b', 'c'], memberLabels: { a: 'c', c: 'Quick' } } } },
    },
    links: [
      [['source', pickSource.type === 'TextPrimitive' ? 'STRING' : 'out'], ['selector', 'pick']],
      [['sourceA', 'out'], ['selector', 'branch.a']],
      [['sourceB', 'out'], ['selector', 'branch.b']],
      [['sourceC', 'out'], ['selector', 'branch.c']],
    ],
  })
  const namedCompile = (doc: WorkflowDocument) => {
    const scope: ExecutionScope = { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('selector') }] }
    const input = { ...compileInput(doc, scope), resolve: dynResolve, graphFeatures: ['typedLiteral'] as const }
    return { result: compile(input), closure: scopeClosure(input) }
  }

  it('resolves known text on a Switch by branch name, then key, and sends the member key without names', () => {
    for (const [text, key, kept] of [['c', 'a', 'sourceA'], ['Quick', 'c', 'sourceC'], ['b', 'b', 'sourceB']] as const) {
      const { result, closure } = namedCompile(namedSwitchDoc({ type: 'TextPrimitive', values: { value: text } }))
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) return
      expect(result.artifact.prompt['selector']!.inputs['pick']).toEqual({ $typed: { type: 'STRING', value: key } })
      expect(result.artifact.prompt['selector']!.inputs).not.toHaveProperty('names')
      expect([...closure!.included].sort()).toEqual(['selector', kept].sort())
    }
  })

  it('refuses known text that names no branch on the Switch pick', () => {
    const { result } = namedCompile(namedSwitchDoc({ type: 'TextPrimitive', values: { value: 'quick' } }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.diagnostics.filter((d) => d.severity === 'error').map((d) => [d.code, d.message])).toEqual([
      ['compile.switch.noBranchNamed', 'Switch received "quick". The branches are c, b and Quick.'],
    ])
  })

  it('sends the branch names only when the pick is a wire whose text is not known before the run', () => {
    const text = namedCompile(namedSwitchDoc({ type: 'TextSrc' })).result
    expect(text.ok, JSON.stringify(!text.ok && text.diagnostics)).toBe(true)
    if (text.ok) expect(text.artifact.prompt['selector']!.inputs['names']).toEqual(['c', 'b', 'Quick'])
    const position = namedCompile(namedSwitchDoc({ type: 'IntSrc' })).result
    expect(position.ok, JSON.stringify(!position.ok && position.diagnostics)).toBe(true)
    if (position.ok) expect(position.artifact.prompt['selector']!.inputs).not.toHaveProperty('names')
    const stored = dynCompile(dynDoc({ nodes: { selector: { type: 'NamedSwitch', values: { pick: 'b' }, dynamic: { branch: { members: ['a', 'b'] } } } } }))
    expect(stored.ok, JSON.stringify(!stored.ok && stored.diagnostics)).toBe(true)
    if (stored.ok) expect(stored.artifact.prompt['selector']!.inputs).toEqual({ pick: 'b' })
  })

  const routeBody = (extra: { nodes?: Record<string, DynNode>; links?: [DynEnd, DynEnd][]; controllers?: Record<string, string>; boundary?: { inputs?: unknown[] } } = {}) => ({
    nodes: {
      sourceA: { type: 'ImageSrc' },
      sourceB: { type: 'ImageSrc' },
      ...extra.nodes,
      selector: { type: 'ModeSwitch', values: { pick: 'a' }, controllers: extra.controllers ?? { pick: 'randomize' }, dynamic: { branch: { members: ['a', 'b'] } } },
    },
    links: [
      [['sourceA', 'out'], ['selector', 'branch.a']],
      [['sourceB', 'out'], ['selector', 'branch.b']],
      ...(extra.links ?? []),
    ] as [DynEnd, DynEnd][],
    boundary: extra.boundary ?? {},
  })
  const randomDoc = (route = routeBody(), outer: Record<string, DynNode> = { first: { type: '#route' }, second: { type: '#route' } }) =>
    dynDoc({ nodes: outer, subgraphs: { route } })
  const rollCompile = (doc: WorkflowDocument, rolls: number[], scope: ExecutionScope = { kind: 'full' }) =>
    compile({ ...compileInput(doc, scope), resolve: dynResolve, graphFeatures: ['typedLiteral'], pickCandidate: () => rolls.shift()! })

  it('rolls a random pick once per occurrence, records it and replays the record', () => {
    const rolled = rollCompile(randomDoc(), [0, 1])
    expect(rolled.ok, JSON.stringify(!rolled.ok && rolled.diagnostics)).toBe(true)
    if (!rolled.ok) return
    expect(rolled.artifact.prompt['first.selector']!.inputs['pick']).toBe('a')
    expect(rolled.artifact.prompt['second.selector']!.inputs['pick']).toBe('b')
    const choices = rolled.artifact.choices ?? []
    expect(choices).toEqual([
      { graph: 'route', selector: 'first.selector', policy: 'random', candidate: 'a' },
      { graph: 'route', selector: 'second.selector', policy: 'random', candidate: 'b' },
    ])
    expect((rolled.artifact.provenance.controllerInputs ?? []).filter((controller) => controller.terminal.valueKey === 'pick')).toEqual([])
    const replayed = compile({
      ...compileInput(randomDoc(), { kind: 'full' }),
      resolve: dynResolve,
      candidateOverride: ({ graph, selector }) => choices.find((choice) => choice.graph === graph && choice.selector === selector)?.candidate,
      pickCandidate: () => 0,
    })
    expect(replayed.ok && replayed.artifact.prompt['second.selector']!.inputs['pick']).toBe('b')
    const closure = scopeClosure({ ...compileInput(randomDoc(), { kind: 'partial', targets: [{ instancePath: [asNodeId('first')], node: asNodeId('selector') }] }), resolve: dynResolve })!
    expect([...closure.included].sort()).toEqual(['first.selector', 'first.sourceA', 'first.sourceB'])
  })

  it('rolls only Switches that run, and needs no chooser when none does', () => {
    const doc = randomDoc(routeBody(), { first: { type: '#route' }, other: { type: 'ImageSrc' } })
    const result = compile({ ...compileInput(doc, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('other') }] }), resolve: dynResolve })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.choices).toBeUndefined()
  })

  it.each([
    ['a wired pick', routeBody({ nodes: { index: { type: 'IntSrc' } }, links: [[['index', 'out'], ['selector', 'pick']]] }), ['first.index', 0]],
    ['a pick a known Primitive feeds', routeBody({ nodes: { prim: { type: 'Primitive', values: { value: 1 } } }, links: [[['prim', 'INT'], ['selector', 'pick']]] }), { $typed: { type: 'INT', value: 1 } }],
    ['the Fixed mode the pick declares when none is stored', routeBody({ controllers: {} }), 'a'],
  ] as const)('does not roll %s', (_name, route, pick) => {
    const result = rollCompile(randomDoc(route, { first: { type: '#route' } }), [1])
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['first.selector']!.inputs['pick']).toEqual(pick)
    expect(result.artifact.choices).toBeUndefined()
  })

  it('takes Random mode from the subgraph node that promotes the pick', () => {
    const route = routeBody({ boundary: { inputs: [{ id: 'which', promoted: true, binds: { kind: 'port', node: 'selector', port: 'pick' } }] } })
    const result = rollCompile(randomDoc(route, {
      fixed: { type: '#route', values: { which: 'b' }, controllers: { which: 'fixed' } },
      random: { type: '#route', values: { which: 'a' }, controllers: { which: 'randomize' } },
    }), [1])
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (!result.ok) return
    expect(result.artifact.prompt['fixed.selector']!.inputs['pick']).toBe('b')
    expect(result.artifact.prompt['random.selector']!.inputs['pick']).toBe('b')
    expect(result.artifact.choices).toEqual([{ graph: 'route', selector: 'random.selector', policy: 'random', candidate: 'b' }])
  })

  it('passes nothing on through the Primitive from a muted node, not the Primitive\'s own value', () => {
    const doc = (sink: { type: string; values?: Record<string, unknown>; dynamic?: Record<string, unknown> }, port: string) => dynDoc({
      nodes: { counter: { type: 'IntSrc', title: 'Counter', mode: 'muted' }, prim: { type: 'Primitive', values: { value: 11 } }, sink },
      links: [[['counter', 'out'], ['prim', 'value']], [['prim', 'INT'], ['sink', port]]],
    })
    const marked = compile({
      ...compileInput(doc({ type: 'TapGroup', dynamic: { items: { members: ['item0'] } } }, 'items.item0')),
      resolve: dynResolve,
      graphFeatures: [DINKSTER_GRAPH_FEATURE_ABSENT_INPUT],
    })
    expect(marked.ok, JSON.stringify(!marked.ok && marked.diagnostics)).toBe(true)
    if (marked.ok) expect(marked.artifact.prompt['sink']!.inputs).toEqual({ 'items.item0': { $absent: { reason: "'Counter' is muted" } } })

    // Without the marker the input is left out with a warning, and the field sends its own value.
    const plain = dynCompile(doc({ type: 'IntSink', values: { steps: 3 } }, 'steps'))
    expect(plain.ok, JSON.stringify(!plain.ok && plain.diagnostics)).toBe(true)
    if (plain.ok) {
      expect(plain.artifact.prompt['sink']!.inputs).toEqual({ steps: 3 })
      expect(plain.artifact.diagnostics.map((d) => d.code)).toContain('compile.link.dropped')
    }
  })
})

describe('numeric tap delivery', () => {
  it('preserves the ordered conversions when only a wildcard consumer runs', () => {
    const float = { kind: 'concrete', name: 'FLOAT' } as const
    const schemas: Record<string, NodeSchema> = {
      Source: dynSchemaOf('Source', [{ ...dynOutput('out'), type: float }]),
      Rate: dynSchemaOf('Rate', [dynInput('fps', { type: float, widget: { widgetType: 'FLOAT', options: {} } })]),
      Whole: dynSchemaOf('Whole', [dynInput('count', { type: INT, widget: { widgetType: 'INT', options: {} } })]),
      Sink: dynSchemaOf('Sink', [dynInput('x', { type: { kind: 'wildcard' } })]),
    }
    const edge = Number.MAX_SAFE_INTEGER
    for (const [value, expected] of [[23.976, 23], [-23.976, -23], [-0.99, 0], [24, 24], [edge, edge], [edge + 1, undefined], [undefined, undefined]] as const) {
      const doc = dynDoc({ nodes: {
        src: value === undefined ? { type: 'Source' } : { type: 'Rate', values: { fps: value } },
        whole: { type: 'Whole' }, rate: { type: 'Rate' }, sink: { type: 'Sink' },
      }, links: [
        [value === undefined ? ['src', 'out'] : { node: 'src', tap: 'fps' }, ['whole', 'count']],
        [{ node: 'whole', tap: 'count' }, ['rate', 'fps']],
        [{ node: 'rate', tap: 'fps' }, ['sink', 'x']],
      ] })
      const result = compile({ ...compileInput(doc, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('sink') }] },
        (type) => schemas[type]), graphFeatures: ['typedLiteral', 'regions'] })
      if (value !== undefined && expected === undefined) {
        expect(!result.ok && result.diagnostics.some((d) => d.code === 'compile.numeric.range')).toBe(true)
        continue
      }
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
      const nodes = result.artifact.dinksterGraph!.nodes
      if (value === undefined) {
        expect(nodes).toMatchObject({
          'whole.$numeric:count': { nodeType: '$toInt', inputs: { value: { $link: { node: 'src', output: 'out' } } } },
          'rate.$numeric:fps': { nodeType: '$toFloat', inputs: { value: { $link: { node: 'whole.$numeric:count', output: 'result' } } } },
          sink: { inputs: { x: { $link: { node: 'rate.$numeric:fps', output: 'result' } } } },
        })
      } else {
        expect(nodes['sink']).toMatchObject({ inputs: { x: { $typed: { type: 'FLOAT', value: expected } } } })
      }
    }
  })
})

describe('media file row delivery', () => {
  it('reads content for image and mask consumers but preserves the file between file rows', () => {
    const reader = parseDinksterSchema('ReadImage', {
      schemaVersion: 2, nodeType: 'ReadImage', body: [
        { kind: 'input', id: 'file', type: { kind: 'union', types: ['ASSET', 'IMAGE'] }, required: true,
          widget: { type: 'ASSET', kind: 'media/image', accept: ['image/png'], allowUpload: true },
          sourceFilename: { kind: 'media/image', category: 'input' },
          fileReader: { nodeType: 'ReadImage', input: 'file', output: 'rgb' } },
        { kind: 'output', id: 'rgb', type: { kind: 'concrete', types: ['IMAGE'] } },
        { kind: 'output', id: 'alpha', type: { kind: 'concrete', types: ['MASK'] } },
      ],
    } as DinksterWireSchema).schema!
    const sink = dynSchemaOf('Sink', [dynInput('image', { type: { kind: 'concrete', name: 'IMAGE' } }),
      dynInput('mask', { type: { kind: 'concrete', name: 'MASK' } })])
    const resolve = (type: string) => type === 'ReadImage' ? reader : type === 'Sink' ? sink : dynResolve(type)
    const file = { digest: 'a'.repeat(64), name: 'paint.png', size: 71, mediaType: 'image/png' }
    for (const made of [false, true]) {
      const doc = dynDoc({ nodes: {
        chosen: { type: 'ReadImage', values: { file } },
        copy: { type: 'ReadImage' }, sink: { type: 'Sink' },
        ...(made ? { made: { type: 'ImageSrc' } } : {}),
      }, links: [
        [{ node: 'chosen', tap: 'file' }, ['copy', 'file']],
        [{ node: 'copy', tap: 'file' }, ['sink', 'image']],
        [{ node: 'copy', tap: 'file' }, ['sink', 'mask']],
        ...(made ? [[['made', 'out'], ['chosen', 'file']] as [DynEnd, DynEnd]] : []),
      ] })
      const result = compile({ ...compileInput(doc, { kind: 'partial', targets: ['sink', 'copy'].map((node) => ({ instancePath: [], node: asNodeId(node) })) }, resolve), graphFeatures: ['typedLiteral', 'regions'] })
      expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
      if (!result.ok) continue
      const nodes = result.artifact.dinksterGraph!.nodes
      expect(nodes['sink']).toMatchObject({ inputs: {
        image: { $link: { node: 'copy.$fileReader:file', output: 'rgb' } },
        mask: { $link: { node: 'copy.$fileReader:file', output: 'alpha' } },
      } })
      const delivered = made ? { $link: { node: 'made', output: 'out' } } : { $typed: { type: 'ASSET', value: file } }
      expect(nodes['copy']).toMatchObject({ inputs: { file: delivered } })
      expect(nodes['copy.$fileReader:file']).toMatchObject({ inputs: { file: delivered } })
    }
  })
})

describe('a type variable fed two different types', () => {
  const T = { kind: 'variable', templateId: 'T' } as const
  const LATENT = { kind: 'concrete', name: 'LATENT' } as const
  const local: Record<string, NodeSchema> = {
    ImageSrc: dynSchemas['ImageSrc']!,
    LatentSrc: { ...dynSchemaOf('LatentSrc', [{ kind: 'output', id: 'out', type: LATENT }]), isOutputNode: false },
    IntSrc: dynSchemas['IntSrc']!,
    Primitive: dynSchemas['Primitive']!,
    Pair: dynSchemaOf('Pair', [dynInput('first', { type: T }), dynInput('second', { type: T }), { kind: 'output', id: 'out', type: T }]),
    AnySwitch: {
      ...dynSchemaOf('AnySwitch', [
        dynInput('pick', { type: PICK, optional: true }),
        { kind: 'group', id: 'branch', value: dynInput('value', { type: T, optional: true, lazy: true }), keys: { kind: 'named', names: ['a', 'b'] }, grows: 'button', minMembers: 1 },
        { kind: 'output', id: 'result', type: T },
      ]),
      selector: { input: 'pick', group: 'branch' },
    },
  }
  const run = (doc: WorkflowDocument, target: string) => compile({
    ...compileInput(doc, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId(target) }] }),
    resolve: (type) => local[type],
    graphFeatures: ['regions', 'typedLiteral'],
  })
  const refusals = (result: ReturnType<typeof compile>) =>
    result.ok ? [] : result.diagnostics.filter((d) => d.code === 'compile.typeVariableConflict').map((d) => [d.message, d.anchor?.occurrence?.node])

  it('refuses the queue for a node whose inputs bring two types', () => {
    const result = run(dynDoc({
      nodes: { img: { type: 'ImageSrc' }, lat: { type: 'LatentSrc' }, pair: { type: 'Pair' } },
      links: [[['img', 'out'], ['pair', 'first']], [['lat', 'out'], ['pair', 'second']]],
    }), 'pair')
    expect(refusals(result)).toEqual([['Pair: The inputs must be the same type, but first is an image and second is latent data.', 'pair']])
    if (!result.ok) expect(result.diagnostics.find((diagnostic) => diagnostic.code === 'compile.typeVariableConflict')?.accessibleDescription).toBe('IMAGE, LATENT')
  })

  it.each([
    ['a run-time pick', 'IntSrc', false],
    ['a known pick', 'Primitive', true],
  ])('refuses a Switch with branches of two types only for %s', (_, pickType, ok) => {
    const result = run(dynDoc({
      nodes: {
        img: { type: 'ImageSrc' },
        lat: { type: 'LatentSrc' },
        pick: { type: pickType, values: { value: 1 } },
        sw: { type: 'AnySwitch', dynamic: { branch: { members: ['a', 'b'] } } },
      },
      links: [
        [['pick', pickType === 'IntSrc' ? 'out' : 'INT'], ['sw', 'pick']],
        [['img', 'out'], ['sw', 'branch.a']],
        [['lat', 'out'], ['sw', 'branch.b']],
      ],
    }), 'sw')
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(ok)
    if (!ok) expect(refusals(result)).toEqual([['AnySwitch: The inputs must be the same type, but a is an image and b is latent data.', 'sw']])
  })
})
