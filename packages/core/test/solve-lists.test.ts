/**
 * Recursive list types (Dinkster schema wire v2, DESIGN 3.13). The contract:
 * - `list<T>` is ONE value on ONE edge; the canonical runtime identity of a
 *   closed list is the parametric string 'list<...>' (nesting composes)
 * - one schema representation: `{ kind: 'list' }`, never concrete('list<...>')
 * - cardinality is STRUCTURAL: definite list-vs-scalar edges are errors
 *   (solve.listIntoScalar / solve.scalarIntoList), unlike advisory atom
 *   mismatches which stay warnings
 * - closed lists behave as ordinary atoms in solver domains; open lists
 *   (variable below the constructor) peel the constructor and unify elements
 * - deliberate under-constraint: open list vs bare variable records nothing
 */
import { describe, expect, it } from 'vitest'
import { typesCompatible } from '../src/schema/type-relations.js'
import { asGraphDefId, asLineageId, asLinkId, asNodeId, asPortId, asRerouteId } from '../src/ids.js'
import type { GraphDef, WorkflowDocument } from '../src/format/document.js'
import { deriveBoundarySchema, type SchemaResolver } from '../src/schema/derive-boundary.js'
import { type GroupSpec, type InputSpec, type NodeSchema, type OutputSpec, type TypeExpr } from '../src/schema/model.js'
import { solveGraphTypes, typeProblemWords, type SolveOptions } from '../src/schema/solve.js'
import { parseDinksterSchema } from '../src/schema/dinkster-wire.js'
import { typeDisplayNamesForCatalog } from '../src/schema/type-presentation.js'
import { elabInputsOf, elabOutputsOf, elaborateInterface, EMPTY_CONNECTIVITY } from '../src/schema/elaborate.js'
import { projectedParentTypes, solveOccurrenceTypes } from '../src/compile/occurrence-solve.js'
import { documentResolver } from '../src/compile/compile.js'
import { registerCatalog, setLocale } from '../src/i18n/index.js'
import english from '../../app/src/locales/en.json'
import chinese from '../../app/src/locales/zh.json'

registerCatalog('en', english)

// ---------------------------------------------------------------------------
// Builders (house style of solve.test.ts)
// ---------------------------------------------------------------------------

const concrete = (name: string): TypeExpr => ({ kind: 'concrete', name })
const list = (element: TypeExpr): TypeExpr => ({ kind: 'list', element })
const T = (templateId: string, allowed?: string[]): TypeExpr => ({
  kind: 'variable',
  templateId,
  ...(allowed ? { allowedTypes: allowed.map(concrete) } : {}),
})

const input = (id: string, type: TypeExpr): InputSpec => ({ kind: 'input', id, type, optional: false })
const output = (id: string, type: TypeExpr): OutputSpec => ({ kind: 'output', id, type })

const schemaOf = (type: string, items: (InputSpec | OutputSpec)[]): NodeSchema => ({
  type,
  displayName: type,
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: items,
})

const schemas: Record<string, NodeSchema> = {
  ImageSrc: schemaOf('ImageSrc', [output('out', concrete('IMAGE'))]),
  LatentSrc: schemaOf('LatentSrc', [output('out', concrete('LATENT'))]),
  ImageSink: schemaOf('ImageSink', [input('in', concrete('IMAGE'))]),
  ListImageSrc: schemaOf('ListImageSrc', [output('out', list(concrete('IMAGE')))]),
  ListLatentSrc: schemaOf('ListLatentSrc', [output('out', list(concrete('LATENT')))]),
  ListImageSink: schemaOf('ListImageSink', [input('in', list(concrete('IMAGE')))]),
  ListLatentSink: schemaOf('ListLatentSink', [input('in', list(concrete('LATENT')))]),
  NestedListSrc: schemaOf('NestedListSrc', [output('out', list(list(concrete('IMAGE'))))]),
  NestedListSink: schemaOf('NestedListSink', [input('in', list(list(concrete('IMAGE'))))]),
  // Open list: a Map-style node relating element types across the constructor
  ListMap: schemaOf('ListMap', [input('in', list(T('T'))), output('out', list(T('T')))]),
  // Element extractor: list<T> in, T out
  ListGet: schemaOf('ListGet', [input('in', list(T('T'))), output('out', T('T'))]),
  // Bare variable passthrough
  Switch: schemaOf('Switch', [input('in', T('T')), output('out', T('T'))]),
  // Append to List's list<T> plus one representative member from its T family.
  Append: schemaOf('Append', [input('list', list(T('T'))), input('item', T('T')), output('out', list(T('T')))]),
  AnySrc: schemaOf('AnySrc', [output('out', { kind: 'wildcard' })]),
  AnySink: schemaOf('AnySink', [input('in', { kind: 'wildcard' })]),
}
const resolve: SchemaResolver = (type) => schemas[type]

const defOf = (parts: {
  nodes: Record<string, { type: string; values?: Record<string, string> }>
  links?: Record<string, { from: [string, string]; to: [string, string] }>
}): GraphDef =>
  ({
    id: 'g0',
    name: 'test',
    nodes: Object.fromEntries(
      Object.entries(parts.nodes).map(([id, node]) => [id, { id, type: node.type, values: node.values ?? {} }]),
    ),
    links: Object.fromEntries(
      Object.entries(parts.links ?? {}).map(([id, l]) => [
        id,
        { id, from: { node: l.from[0], port: l.from[1] }, to: { node: l.to[0], port: l.to[1] } },
      ]),
    ),
    nets: {},
    reroutes: {},
    nextOrdinal: 99,
  }) as unknown as GraphDef

const n = asNodeId

describe('declared record connections', () => {
  it('presents accepted type alternatives as a list in problem sentences', () => {
    for (const [names, expected] of [
      [['IMAGE'], ['an image', 'image', 'images', 'one image']],
      [['IMAGE', 'MASK'], ['an image or a mask', 'image or mask', 'images or masks', 'one image or one mask']],
      [['IMAGE', 'MASK', 'VIDEO'], ['an image, a mask or a video', 'image, mask or video', 'images, masks or videos', 'one image, one mask or one video']],
    ] as const) {
      for (const type of [{ kind: 'union', names: [...names] }, T('T', [...names])] as TypeExpr[]) {
        expect((['value', 'name', 'plural', 'one'] as const).map((form) => typeProblemWords(type, form))).toEqual(expected)
      }
    }
  })

  it('formats group counts through the active locale plural rules', () => {
    registerCatalog('zh', chinese)
    try {
      for (const [count, value, name, plural] of [
        [0, 'a group of 0 values', 'group of 0 values', 'groups of 0 values'],
        [1, 'a group of 1 value', 'group of 1 value', 'groups of 1 value'],
        [2, 'a group of 2 values', 'group of 2 values', 'groups of 2 values'],
      ] as const) {
        const tuple: TypeExpr = { kind: 'tuple', elements: Array.from({ length: count }, () => concrete('INT')) }
        expect(['value', 'name', 'plural', 'one'].map((form) => typeProblemWords(tuple, form as 'value' | 'name' | 'plural' | 'one'))).toEqual([value, name, plural, value])
      }
      setLocale('zh')
      expect([0, 1, 2].map((count) => typeProblemWords({ kind: 'tuple', elements: Array.from({ length: count }, () => concrete('INT')) }))).toEqual([
        '0 \u4e2a\u503c\u7ec4\u6210\u7684\u4e00\u7ec4', '1 \u4e2a\u503c\u7ec4\u6210\u7684\u4e00\u7ec4', '2 \u4e2a\u503c\u7ec4\u6210\u7684\u4e00\u7ec4',
      ])
    } finally {
      setLocale('en')
    }
  })

  it.each([
    [undefined, ['a record', 'record', 'records', 'one record']],
    ['Generation settings', ['a Generation settings record', 'Generation settings record', 'Generation settings records', 'one Generation settings record']],
  ] as const)('uses record display words in every form and in solver problems (%s)', (displayName, expected) => {
    const source = parseDinksterSchema('Source', { body: [{ kind: 'output', id: 'out', type: {
      kind: 'record', types: ['pack.bundle'], fields: [], ...(displayName === undefined ? {} : { displayName }),
    } }] } as never).schema!
    const record = elabOutputsOf(elaborateInterface(source, { values: {} }, EMPTY_CONNECTIVITY))[0]!.spec.type
    const forms = ['value', 'name', 'plural', 'one'] as const
    expect(forms.map((form) => typeProblemWords(record, form))).toEqual(expected)
    const names = typeDisplayNamesForCatalog(new Map([['pack.bundle', 'pack']]), new Set(['pack']), [source])
    expect(forms.map((form) => typeProblemWords(concrete('pack.bundle'), form, names))).toEqual(expected)
    expect(typeProblemWords(list(record))).toBe(`a list of ${expected[2]}`)
    const sink = schemaOf('Int', [input('in', concrete('INT'))])
    const graph = defOf({ nodes: { source: { type: 'Source' }, sink: { type: 'Int' } }, links: {
      wrong: { from: ['source', 'out'], to: ['sink', 'in'] },
    } })
    const result = solveGraphTypes(graph, (type) => type === 'Source' ? source : sink)
    expect(result.linkVerdicts.get('wrong' as never)).toBe('mismatch')
    expect(result.diagnostics.map((problem) => problem.message)).toEqual([`Int: Expected a whole number; got ${expected[0]}.`])
    const target: TypeExpr = { kind: 'record', name: 'private.target', fields: [], displayName: 'Wanted' }
    const outer = (name: string, value: TypeExpr): TypeExpr => ({ kind: 'record', name, fields: [
      { id: `${name}.field`, name: 'value', type: value, optional: false },
    ] })
    for (const [from, to, message] of [
      [list(record), list(list(target)), `in needs a list of Wanted records, but Source sends ${expected[0]}.`],
      [outer('private.source', record), outer('private.sink', list(target)), `in needs a list of Wanted records in its field Value, but Source sends ${expected[0]}.`],
      [list(outer('private.source', record)), list(outer('private.sink', list(target))), `in needs a list of Wanted records in its field Value, but Source sends ${expected[0]}.`],
      [outer('private.source', { kind: 'tuple', elements: [record] }), outer('private.sink', list(target)), 'in needs a list of Wanted records in its field Value, but Source sends a group of 1 value.'],
      [outer('private.source', list(record)), outer('private.sink', { kind: 'tuple', elements: [target] }), `in needs a group of 1 value in its field Value, but Source sends a list of ${expected[2]}.`],
      [outer('private.source', { kind: 'tuple', elements: [record] }), outer('private.sink', { kind: 'tuple', elements: [list(target)] }), `in needs a list of Wanted records in its field Value, but Source sends ${expected[0]}.`],
    ] as const) {
      const producer = schemaOf('Source', [output('out', from)])
      const consumer = schemaOf('Sink', [input('in', to)])
      const solved = solveGraphTypes(graph, (type) => type === 'Source' ? producer : consumer)
      expect(solved.linkVerdicts.get('wrong' as never)).toBe('mismatch')
      expect(solved.diagnostics.map((problem) => problem.message)).toEqual([`Sink: ${message}`])
    }
    for (const fieldDisplayName of [undefined, 'Sampling options']) {
      const decode = (nodeType: string, output: boolean, value: unknown) => parseDinksterSchema(nodeType, { body: [{
        kind: output ? 'output' : 'input', id: output ? 'out' : 'seed', label: output ? 'Generator' : 'Configuration',
        type: { kind: 'record', types: [`private.${nodeType.toLowerCase()}`], fields: [{
          id: `${nodeType}-field`, name: 'sampleValues', displayName: fieldDisplayName, type: value, optional: false,
        }] },
      }] } as never).schema!
      const producer = decode('Source', true, { kind: 'record', types: ['private.provided'], fields: [], displayName })
      const consumer = decode('Sink', false, { kind: 'list', element: { kind: 'record', types: ['private.wanted'], fields: [], displayName } })
      for (const withAcceptance of [false, true]) {
        const decodedGraph = defOf({ nodes: { source: { type: 'Source' }, sink: { type: 'Sink' } }, links: {
          wrong: { from: ['source', 'out'], to: ['sink', 'seed'] },
        } })
        const solved = solveGraphTypes(decodedGraph, Object.assign((type: string) => type === 'Source' ? producer : consumer,
          withAcceptance ? { typeAcceptance: () => ({ atoms: {}, assetDecoders: [], batchMerges: [] }) } : {}))
        expect(solved.linkVerdicts.get('wrong' as never)).toBe('mismatch')
        expect(solved.diagnostics.map((problem) => problem.message)).toEqual([
          `Sink: Configuration needs a list of ${expected[2]} in its field ${fieldDisplayName ?? 'Sample Values'}, but Source sends ${expected[0]}.`,
        ])
      }
    }
  })

  it.each([false, true])('binds a generated Change to its complete producer record through independent subgraph instances (catalog=%s)', (withAcceptance) => {
    const atom = (name: string) => ({ kind: 'concrete', types: [name] })
    const field = (id: string, name: string, type: unknown) => ({ id, name, type, optional: false })
    const record = (name: string, fields: unknown[]) => ({ kind: 'record', types: [name], fields })
    const source = record('source.settings', [field('s', 'seed', atom('INT')), field('g', 'guidance', atom('FLOAT'))])
    const other = record('other.settings', [field('n', 'seed', atom('INT')), field('p', 'prompt', atom('STRING'))])
    const subset = record('target.settings', [field('seed', 'seed', atom('INT'))])
    const decode = (type: string, body: unknown[]): NodeSchema => {
      const decoded = parseDinksterSchema(type, { body } as never)
      expect(decoded.diagnostics).toEqual([])
      return decoded.schema!
    }
    const change = decode('Change', [
      { kind: 'input', id: 'record', required: true, type: { ...subset, templateId: 'Record' } },
      { kind: 'input', id: 'field', pin: false, type: atom('COMBO'), default: '["seed"]', widget: { type: 'COMBO', options: ['["seed"]'] } },
      { kind: 'input', id: 'value', type: { kind: 'record_field', input: 'record', index: 'field' } },
      { kind: 'output', id: 'record', type: { kind: 'variable', templateId: 'Record' } },
    ])
    const catalog: Record<string, NodeSchema> = {
      Source: decode('Source', [{ kind: 'output', id: 'out', type: source }]),
      Other: decode('Other', [{ kind: 'output', id: 'out', type: other }]),
      Change: change,
      Generic: schemaOf('Generic', [input('record', T('T')), output('record', T('T'))]),
      Subset: decode('Subset', [{ kind: 'input', id: 'record', type: subset, required: true }]),
      Int: schemaOf('Int', [input('record', concrete('INT'))]),
    }
    const inner = defOf({ nodes: { change: { type: 'Change' } } })
    const subgraph = { ...inner, boundary: { body: [
      { kind: 'input' as const, id: 'record', binds: { kind: 'port' as const, node: n('change'), port: asPortId('record') } },
      { kind: 'output' as const, id: 'result', binds: { kind: 'port' as const, node: n('change'), port: asPortId('record') } },
    ] } }
    catalog['Subgraph'] = deriveBoundarySchema(subgraph, (type) => catalog[type]).schema!
    for (const type of ['Change', 'Subgraph']) {
      const outputPort = type === 'Change' ? 'record' : 'result'
      let graph = defOf({ nodes: { source: { type: 'Source' }, other: { type: 'Other' },
        first: { type }, second: { type }, sink: { type: 'Subset' } }, links: {
        incoming: { from: ['source', 'out'], to: ['first', 'record'] },
        second: { from: ['other', 'out'], to: ['second', 'record'] },
      } })
      const solve = () => solveGraphTypes(graph, Object.assign((name: string) => catalog[name],
        withAcceptance ? { typeAcceptance: () => ({ atoms: {}, assetDecoders: [], batchMerges: [] }) } : {}))
      let result = solve()
      const firstType = result.portTypeOf(n('source'), 'output', 'out')
      const secondType = result.portTypeOf(n('other'), 'output', 'out')
      expect(result.portTypeOf(n('first'), 'output', outputPort)).toEqual(firstType)
      expect(result.portTypeOf(n('second'), 'output', outputPort)).toEqual(secondType)
      graph = { ...graph, links: { ...graph.links,
        out: { id: 'out', from: { node: 'first', port: outputPort }, to: { node: 'sink', port: 'record' } } as never,
      } }
      result = solve()
      expect(result.linkVerdicts.get('out' as never)).toBe('ok')
      expect(result.portTypeOf(n('first'), 'output', outputPort)).toEqual(firstType)
      graph = { ...graph, nodes: { ...graph.nodes, [n('generic')]: { id: n('generic'), type: 'Generic', values: {} } },
        links: { ...graph.links,
          incoming: { id: 'incoming', from: { node: 'generic', port: 'record' }, to: { node: 'first', port: 'record' } } as never,
          generic: { id: 'generic', from: { node: 'source', port: 'out' }, to: { node: 'generic', port: 'record' } } as never,
        } }
      result = solve()
      expect(result.portTypeOf(n('first'), 'output', outputPort)).toEqual(firstType)
      expect([...result.linkVerdicts.values()]).not.toContain('mismatch')
      graph = { ...graph, nodes: { ...graph.nodes, [n('sink')]: { ...graph.nodes[n('sink')]!, type: 'Int' } } }
      result = solve()
      expect(result.linkVerdicts.get('out' as never)).toBe('mismatch')
      expect(result.portTypeOf(n('second'), 'output', outputPort)).toEqual(secondType)
    }
  })

  it('decodes nested Read/Change declarations, checks fields and keeps a saved selection through rename and removal', () => {
    const atom = (name: string) => ({ kind: 'concrete', types: [name] })
    const field = (id: string, name: string, type: unknown) => ({ id, name, type, optional: false })
    const record = (name: string, fields: unknown[]) => ({ kind: 'record', types: [name], fields })
    const inner = record('producer.settings', [field('seed-id', 'seed', atom('INT')), field('text-id', 'label', atom('STRING'))])
    const outer = record('producer.bundle', [field('settings-id', 'settings', inner)])
    const selected = JSON.stringify({ path: ['settings-id', 'seed-id'], name: 'seed', type: atom('INT') })
    const decode = (type: string, body: unknown[]): NodeSchema => {
      const decoded = parseDinksterSchema(type, { body } as never)
      expect(decoded.diagnostics).toEqual([])
      return decoded.schema!
    }
    const reader = (declared: unknown) => decode('Read', [
      { kind: 'input', id: 'record', type: declared, required: true },
      { kind: 'input', id: 'field', type: atom('COMBO'), required: true, default: selected },
      { kind: 'input', id: 'replacement', type: { kind: 'record_field', input: 'record', index: 'field' }, required: false },
      { kind: 'output', id: 'value', type: { kind: 'record_field', input: 'record', index: 'field' } },
    ])
    const catalog: Record<string, NodeSchema> = {
      Source: decode('Source', [{ kind: 'output', id: 'out', type: outer }]),
      Read: reader(outer),
      Int: schemaOf('Int', [input('in', concrete('INT'))]),
      Text: schemaOf('Text', [input('in', concrete('STRING'))]),
      Generic: schemaOf('Generic', [input('record', T('T')), output('out', T('T'))]),
      Subset: decode('Subset', [{ kind: 'input', id: 'record', type: record('consumer.bundle', [field('foreign-id', 'settings', record('consumer.settings', [field('foreign-seed', 'seed', atom('INT'))]))]), required: true }]),
    }
    const graph = defOf({ nodes: { source: { type: 'Source' }, read: { type: 'Read', values: { field: selected } }, int: { type: 'Int' }, text: { type: 'Text' }, generic: { type: 'Generic' }, subset: { type: 'Subset' } }, links: {
      into: { from: ['source', 'out'], to: ['read', 'record'] },
      scalar: { from: ['read', 'value'], to: ['int', 'in'] },
      wrong: { from: ['read', 'value'], to: ['text', 'in'] },
      structural: { from: ['generic', 'out'], to: ['subset', 'record'] },
      generic: { from: ['source', 'out'], to: ['generic', 'record'] },
    } })
    const solve = () => solveGraphTypes(graph, (type) => catalog[type])
    let result = solve()
    expect([...result.linkVerdicts]).toEqual([['into', 'ok'], ['scalar', 'ok'], ['wrong', 'mismatch'], ['structural', 'ok'], ['generic', 'ok']])
    expect(result.portTypeOf(n('read'), 'output', asPortId('value'))).toEqual(concrete('INT'))
    expect(result.portTypeOf(n('generic'), 'output', asPortId('out'))).toEqual(result.portTypeOf(n('source'), 'output', asPortId('out')))
    const rename = record('producer.bundle', [field('settings-id', 'settings', record('producer.settings', [field('text-id', 'label', atom('STRING')), field('seed-id', 'noise', atom('INT'))]))])
    catalog['Read'] = reader(rename)
    result = solve()
    expect(result.linkVerdicts.get('scalar' as never)).toBe('ok')
    const node = (JSON.parse(JSON.stringify(graph)) as GraphDef).nodes[n('read')]!
    const removed = reader(record('producer.bundle', [field('settings-id', 'settings', record('producer.settings', [field('different-id', 'seed', atom('STRING'))]))]))
    const elaborated = elaborateInterface(removed, node, EMPTY_CONNECTIVITY)
    expect(elabOutputsOf(elaborated)[0]!.spec.type).toEqual(concrete('INT'))
    expect(elabInputsOf(elaborated).find((item) => item.spec.id === 'replacement')!.spec.type).toEqual(concrete('INT'))
    expect(elaborated.diagnostics.some((problem) => problem.code === 'record-field-removed' && problem.message.includes('seed'))).toBe(true)
    const changed = elaborateInterface(reader(record('producer.bundle', [field('settings-id', 'settings', record('producer.settings', [field('seed-id', 'seed', atom('STRING'))]))])), node, EMPTY_CONNECTIVITY)
    expect(elabOutputsOf(changed)[0]!.spec.type).toEqual(concrete('INT'))
    expect(changed.diagnostics.some((problem) => problem.code === 'record-field-removed' && problem.message.includes('INT') && problem.message.includes('STRING'))).toBe(true)
    catalog['Subset'] = decode('Subset', [{ kind: 'input', id: 'record', type: record('consumer.bundle', [field('foreign-id', 'settings', record('consumer.settings', [field('foreign-seed', 'seed', atom('FLOAT'))]))]), required: true }])
    result = solve()
    expect(result.linkVerdicts.get('structural' as never)).toBe('mismatch')
    expect(result.diagnostics.some((problem) => problem.code === 'solve.recordMismatch' && problem.message.includes('Seed') && problem.message.includes('a whole number') && problem.message.includes('a number'))).toBe(true)
  })
})

describe('declared list counts', () => {
  const strings = list(concrete('STRING'))
  const localSchemas: Record<string, NodeSchema> = {
    Four: schemaOf('Four', [{ ...output('out', strings), listCount: 4 }]),
    Unknown: schemaOf('Unknown', [output('out', strings)]),
    Empty: schemaOf('Empty', [{ ...output('out', strings), listCount: 0 }]),
    Scalar: schemaOf('Scalar', [output('out', concrete('STRING'))]),
    Preserve: schemaOf('Preserve', [input('in', strings), { ...output('out', strings), listCount: { input: 'in' } }]),
    Local: schemaOf('Local', [{
      ...input('in', strings),
      widget: { widgetType: 'LIST', options: {}, element: { widgetType: 'STRING', options: {} }, default: [] },
    }]),
    Join: {
      ...schemaOf('Join', []),
      body: [{
        kind: 'group', id: 'parts', value: { ...input('value', T('T')), acceptsList: true as const },
        keys: { kind: 'numbered', prefix: 'part', start: 0, pad: 0 },
        grows: 'link', minMembers: 0, maxMembers: 8,
      } satisfies GroupSpec, { ...output('out', strings), listCount: { input: 'value', group: 'parts' } }],
    },
  }
  const resolveCounts: SchemaResolver = (type) => localSchemas[type]

  it('does not make counts known through lookup-selected members or choices', () => {
    for (const automatic of [{ lookup: 'pack.size', args: [] }, { formula: '1' }] as const) {
      const size: InputSpec = { ...input('size', concrete('INT')),
        widget: { widgetType: 'INT', options: {}, default: 1 }, automatic }
      const source: NodeSchema = { ...schemaOf('Source', []), body: [size, {
        kind: 'group', id: 'parts', grows: { count: 'size' },
        keys: { kind: 'numbered', prefix: 'part', start: 1, pad: 0 }, minMembers: 0, maxMembers: 8,
        member: [{ ...output('out', strings), listCount: 3 }],
      }, {
        kind: 'choice', id: 'pick', required: true, leader: '"yes" if size > 0 else "no"', shared: [],
        options: [{ key: 'yes', rows: [{ ...output('out', strings), listCount: 5 }, {
          ...input('width', concrete('INT')), widget: { widgetType: 'INT', options: {}, default: 3 },
        }, {
          kind: 'group', id: 'vacant', grows: { count: '0' }, minMembers: 0, maxMembers: 8,
          keys: { kind: 'numbered', prefix: 'part', start: 1, pad: 0 },
          member: [input('value', concrete('INT'))],
        }] }, { key: 'no', rows: [] }],
      }, {
        kind: 'group', id: 'joined', grows: { count: 'size' },
        keys: { kind: 'numbered', prefix: 'part', start: 1, pad: 0 }, minMembers: 0, maxMembers: 8,
        value: { ...input('value', strings),
          widget: { widgetType: 'LIST', options: {}, element: { widgetType: 'STRING', options: {} }, default: ['a', 'b'] } },
      }, { ...output('joinedOut', strings), listCount: { input: 'value', group: 'joined' } },
      { ...output('keyCount', strings), listCount: { formula: '3 if pick == "yes" else 0' } },
      { ...output('fieldCount', strings), listCount: { formula: 'pick.width' } },
      { ...output('emptyCount', strings), listCount: { formula: 'len(pick.vacant.value)' } }, {
        kind: 'group', id: 'options', grows: 'button', minMembers: 0, maxMembers: 8,
        keys: { kind: 'numbered', prefix: 'part', start: 1, pad: 0 }, member: [{
          kind: 'choice', id: 'pick', required: true, leader: '"yes" if size > 0 else "no"', shared: [],
          options: [{ key: 'yes', rows: [] }, { key: 'no', rows: [] }],
        }],
      }, { ...output('aggregateCount', strings), listCount: { formula: '3 if "yes" in options.pick else 0' } },
      { ...output('unusedAggregate', strings), listCount: { formula: '5 if True else len(options.pick)' } }] }
      for (const authored of [false, true]) {
        const base = defOf({ nodes: { source: { type: 'Source' } } })
        const graph: GraphDef = { ...base, nodes: { ...base.nodes,
          source: { ...base.nodes.source!, values: authored ? { size: 1 } : {},
            dynamic: { options: { members: ['part1'] } } } } }
        const before = JSON.stringify(graph)
        for (const held of [false, true]) {
          const solved = solveGraphTypes(graph, () => source, held
            ? { lookupAnswers: () => ({ state: 'ready', answer: 1 }) } : {})
          for (const [port, count] of [['parts.part1.out', 3], ['pick.out', 5], ['joinedOut', 2],
            ['keyCount', 3], ['fieldCount', 3], ['emptyCount', 0], ['aggregateCount', 3]] as const) {
            expect.soft(solved.listCountFactOf(n('source'), 'output', port))
              .toEqual(authored || 'formula' in automatic ? { kind: 'known', count } : undefined)
          }
          expect(solved.listCountFactOf(n('source'), 'output', 'unusedAggregate')).toEqual({ kind: 'known', count: 5 })
          const estimated = solveGraphTypes(graph, () => source, {
            ...(held ? { lookupAnswers: () => ({ state: 'ready' as const, answer: 1 }) } : {}),
            outputListCountEstimateOf: () => ({ kind: 'estimate', count: 7, sources: ['last-run'] }),
          })
          for (const [port, count] of [['pick.out', 5], ['joinedOut', 2]] as const) {
            expect.soft(estimated.listCountFactOf(n('source'), 'output', port))
              .toEqual(authored || 'formula' in automatic ? { kind: 'known', count }
                : { kind: 'estimate', count: 7, sources: ['last-run'] })
          }
        }
        const empty = solveGraphTypes({ ...graph, nodes: { ...graph.nodes,
          source: { ...graph.nodes.source!, dynamic: { options: { members: [] } } } } }, () => source)
        expect(empty.listCountFactOf(n('source'), 'output', 'aggregateCount')).toEqual({ kind: 'known', count: 0 })
        expect(JSON.stringify(graph)).toBe(before)
      }
    }
  })

  it('keeps count file dependencies independent of query order through a cycle', () => {
    const asset = { digest: `blake3:${'c'.repeat(64)}`, name: 'cycle.mp4', size: 12, mediaType: 'video/mp4', virtualPath: '' }
    const frames: NodeSchema = schemaOf('Frames', [input('file', concrete('ASSET')),
      { ...output('out', strings), listCount: { formula: 'frames(file)' } }])
    const graph = defOf({ nodes: { join: { type: 'Join' }, copy: { type: 'Preserve' }, file: { type: 'Frames' } }, links: {
      back: { from: ['copy', 'out'], to: ['join', 'parts.part0'] },
      forward: { from: ['join', 'out'], to: ['copy', 'in'] },
      file: { from: ['file', 'out'], to: ['join', 'parts.part1'] },
    } })
    const selected: GraphDef = { ...graph, nodes: { ...graph.nodes,
      file: { ...graph.nodes.file!, values: { file: asset } },
      join: { ...graph.nodes.join!, dynamic: { parts: { members: ['part0', 'part1'] } } },
    } }
    for (const first of ['join', 'copy']) {
      const solved = solveGraphTypes(selected, type => type === 'Frames' ? frames : resolveCounts(type))
      expect(solved.listCountFilesOf(n(first), 'output', 'out')).toEqual([asset.digest])
      for (const node of ['join', 'copy']) {
        expect(solved.listCountFactOf(n(node), 'output', 'out')).toBeUndefined()
        expect(solved.listCountFilesOf(n(node), 'output', 'out')).toEqual([asset.digest])
      }
    }
  })

  it('keeps runtime-only count inputs unknown through an availability fallback, but preserves stored and intrinsic zero', () => {
    const decoded = parseDinksterSchema('Count', { body: [
      { kind: 'input', id: 'count', type: { kind: 'concrete', types: ['INT'] }, required: true },
      { kind: 'output', id: 'out', type: { kind: 'list', element: { kind: 'concrete', types: ['STRING'] } },
        listCount: { formula: 'count if known(count) else 0' } },
    ] } as never)
    const runtime = schemaOf('Runtime', [output('out', concrete('INT'))])
    const resolver: SchemaResolver = (type) => type === 'Count' ? decoded.schema : runtime
    const graph = defOf({ nodes: { source: { type: 'Count' }, runtime: { type: 'Runtime' } } })
    const read = (graph: GraphDef) => solveGraphTypes(graph, resolver).listCountFactOf(n('source'), 'output', 'out')
    expect.soft(read(graph)).toEqual({ kind: 'known', count: 0 })
    const wired: GraphDef = { ...graph, links: { feed: { id: asLinkId('feed'),
      from: { node: n('runtime'), port: asPortId('out') }, to: { node: n('source'), port: asPortId('count') } } } }
    expect.soft(read(wired)).toBeUndefined()
    for (const count of [0, 7]) {
      const stored: GraphDef = { ...graph, nodes: { ...graph.nodes, source: { ...graph.nodes['source']!, values: { count } } } }
      expect.soft(read(stored)).toEqual({ kind: 'known', count })
      expect.soft(read({ ...stored, links: wired.links })).toBeUndefined()
    }
  })

  it('evaluates output count formulas from scoped workflow facts without promoting estimates or unknown fallbacks', () => {
    const formula = schemaOf('Formula', [input('items', strings),
      { ...output('out', strings), listCount: { formula: 'list_count(items) + 2 if known(list_count(items)) else 0' } }])
    const member: NodeSchema = { ...schemaOf('Member', []), body: [{
      kind: 'group', id: 'parts', member: formula.body,
      keys: { kind: 'numbered', prefix: 'part', start: 0, pad: 0 },
      grows: 'button', minMembers: 0, maxMembers: 8,
    }] }
    const resolver: SchemaResolver = type => type === 'Formula' ? formula : type === 'Member' ? member : resolveCounts(type)
    for (const [source, expected] of [['Four', 6], ['Empty', 2], ['Unknown', undefined]] as const) {
      const graph = defOf({ nodes: { source: { type: source }, copy: { type: 'Formula' }, members: { type: 'Member' } }, links: {
        copy: { from: ['source', 'out'], to: ['copy', 'items'] },
        member: { from: ['source', 'out'], to: ['members', 'parts.part0.items'] },
      } })
      const selected: GraphDef = { ...graph, nodes: { ...graph.nodes,
        members: { ...graph.nodes.members!, dynamic: { parts: { members: ['part0'] } } },
      } }
      const solved = solveGraphTypes(selected, resolver, {
        outputListCountEstimateOf: node => node === 'source' ? { kind: 'estimate', count: 7, sources: ['last-run'] } : undefined,
      })
      for (const [node, port] of [['copy', 'out'], ['members', 'parts.part0.out']] as const) {
        expect.soft(solved.listCountFactOf(n(node), 'output', port))
          .toEqual(expected === undefined ? undefined : { kind: 'known', count: expected })
        expect.soft(solved.listCountFilesOf(n(node), 'output', port)).toEqual([])
      }
    }
    const cycle = defOf({ nodes: { a: { type: 'Formula' }, b: { type: 'Formula' } }, links: {
      a: { from: ['a', 'out'], to: ['b', 'items'] }, b: { from: ['b', 'out'], to: ['a', 'items'] },
    } })
    expect(solveGraphTypes(cycle, resolver).listCountFactOf(n('a'), 'output', 'out')).toBeUndefined()
  })

  it('evaluates declared counts from stored values and held decoded facts without making file estimates exact', () => {
    const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'clip_999.mp4', size: 12, mediaType: 'video/mp4', virtualPath: '' }
    const decoded = parseDinksterSchema('Frames', { body: [
      { kind: 'input', id: 'file', type: { kind: 'concrete', types: ['ASSET'] }, required: true },
      { kind: 'input', id: 'count', type: { kind: 'concrete', types: ['INT'] }, required: true,
        default: 0, widget: { type: 'INT' }, automatic: { formula: 'frames(file)' } },
      { kind: 'output', id: 'out', type: { kind: 'list', element: { kind: 'concrete', types: ['STRING'] } }, listCount: { formula: 'count + 2' } },
    ] } as never)
    expect(decoded.diagnostics).toEqual([])
    const frames = decoded.schema!
    const graph = defOf({ nodes: { source: { type: 'Frames' }, copy: { type: 'Preserve' } }, links: { feed: { from: ['source', 'out'], to: ['copy', 'in'] } } })
    const selected: GraphDef = { ...graph, nodes: { ...graph.nodes, source: { ...graph.nodes['source']!, values: { file: asset } } } }
    const resolver: SchemaResolver = (type) => type === 'Frames' ? frames : resolveCounts(type)
    const before = JSON.stringify(selected)
    const elaborated = elaborateInterface(frames, selected.nodes.source!)
    const context = elabOutputsOf(elaborated)[0]!.countContext!
    expect(context.fileFactDigests?.get('file')).toBe(asset.digest)
    const transferred = structuredClone(elaborated)
    expect(elabOutputsOf(transferred)[0]!.countContext!.fileFactDigests?.get('file')).toBe(asset.digest)
    const solve = (frames?: number, graph = selected) => solveGraphTypes(graph, resolver, { fileFacts: (digest) => digest === asset.digest && frames !== undefined ? { frames } : undefined })
    expect(solve().listCountFilesOf(n('copy'), 'output', 'out')).toEqual([asset.digest])
    expect(solve(7, graph).listCountFilesOf(n('copy'), 'output', 'out')).toEqual([])
    for (const count of [0, 7]) {
      const solved = solve(count)
      expect(solved.listCountFactOf(n('copy'), 'output', 'out')).toEqual({ kind: 'estimate', count: count + 2, sources: ['asset'] })
      expect(solved.listCountFilesOf(n('copy'), 'output', 'out')).toEqual([asset.digest])
      expect(solved.listCountOf(n('source'), 'output', 'out')).toBeUndefined()
      expect(solved.itemCountOf(n('copy'), 'output', 'out')).toBeUndefined()
    }
    expect(solve().listCountFactOf(n('source'), 'output', 'out')).toBeUndefined()
    expect(solve(7, graph).listCountFactOf(n('source'), 'output', 'out')).toBeUndefined()
    const fixed: GraphDef = { ...selected, nodes: { ...selected.nodes, source: { ...selected.nodes['source']!, values: { file: asset, count: 3 } } } }
    expect(solve(undefined, fixed).listCountOf(n('copy'), 'output', 'out')).toBe(5)
    expect(solve(undefined, fixed).listCountFilesOf(n('copy'), 'output', 'out')).toEqual([])
    for (const count of [-3, 1.5, Number.MAX_SAFE_INTEGER]) {
      const invalid: GraphDef = { ...fixed, nodes: { ...fixed.nodes, source: { ...fixed.nodes['source']!, values: { count } } } }
      expect(solve(undefined, invalid).listCountFactOf(n('source'), 'output', 'out')).toBeUndefined()
    }
    const direct = { ...frames, body: [frames.body[0]!, { ...output('out', strings), listCount: { formula: 'frames(file)' } }] }
    expect(solveGraphTypes(selected, () => direct, { fileFacts: () => ({ frames: 11 }) }).listCountFactOf(n('source'), 'output', 'out'))
      .toEqual({ kind: 'estimate', count: 11, sources: ['asset'] })
    const pure = schemaOf('Pure', [{ ...input('count', concrete('INT')), automatic: { formula: '3 + 4' } }, { ...output('out', strings), listCount: { formula: 'count * 2' } }])
    expect(solveGraphTypes(defOf({ nodes: { pure: { type: 'Pure' } } }), () => pure).listCountOf(n('pure'), 'output', 'out')).toBe(14)
    const fallback = { ...frames, body: [frames.body[0]!, { ...output('out', strings), listCount: { formula: 'frames(file) if known(frames(file)) else 0' } }] }
    expect(solveGraphTypes(selected, () => fallback).listCountFactOf(n('source'), 'output', 'out')).toBeUndefined()
    const grouped: NodeSchema = { ...frames, body: [{
      kind: 'group', id: 'parts', member: [frames.body[0]!, frames.body[1]!] as InputSpec[],
      keys: { kind: 'numbered', prefix: 'part', start: 0, pad: 0 }, grows: 'button', minMembers: 0, maxMembers: 8,
    }, { ...output('out', strings), listCount: { formula: 'sum(parts.count)' } }] }
    const other = { ...asset, digest: `blake3:${'b'.repeat(64)}` }
    for (const [formula, files] of [
      ['frames(file) + frames(other)', [asset.digest, other.digest]],
      ['frames(file) if 1 == 1 else frames(other)', [asset.digest]],
    ] as const) {
      const pair: NodeSchema = { ...frames, body: [frames.body[0]!, input('other', concrete('ASSET')),
        { ...output('out', strings), listCount: { formula } }] }
      const twoFiles: GraphDef = { ...selected, nodes: { ...selected.nodes,
        source: { ...selected.nodes['source']!, values: { file: asset, other } } } }
      expect(solveGraphTypes(twoFiles, type => type === 'Frames' ? pair : resolveCounts(type))
        .listCountFilesOf(n('copy'), 'output', 'out')).toEqual(files)
    }
    const members: GraphDef = { ...graph, nodes: { ...graph.nodes, source: { ...graph.nodes['source']!,
      values: { 'parts.part0.file': asset, 'parts.part1.file': other }, dynamic: { parts: { members: ['part0', 'part1'] } } } } }
    expect(solveGraphTypes(members, (type) => type === 'Frames' ? grouped : resolveCounts(type), {
      fileFacts: (digest) => ({ frames: digest === asset.digest ? 3 : 5 }),
    }).listCountFactOf(n('copy'), 'output', 'out')).toEqual({ kind: 'estimate', count: 8, sources: ['asset'] })
    expect(solveGraphTypes(members, (type) => type === 'Frames' ? grouped : resolveCounts(type))
      .listCountFilesOf(n('copy'), 'output', 'out')).toEqual([asset.digest, other.digest])
    const root = defOf({ nodes: { a: { type: '#body' }, b: { type: '#body' } } })
    const rootValues: GraphDef = { ...root, nodes: { ...root.nodes,
      a: { ...root.nodes['a']!, values: { file: asset } }, b: { ...root.nodes['b']!, values: { file: other } },
    } }
    const body: GraphDef = { ...selected, id: asGraphDefId('body'), boundary: { body: [
      { kind: 'input', id: 'file', binds: { kind: 'port', node: n('source'), port: asPortId('file') } },
      { kind: 'output', id: 'out', binds: { kind: 'port', node: n('source'), port: asPortId('out') } },
    ] } }
    const document: WorkflowDocument = { format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('file-counts'), root: root.id,
      graphs: { g0: rootValues, body }, view: { graphs: {} } }
    const outer = solveOccurrenceTypes(document, resolver, 'g0', [], { fileFacts: (digest) => ({ frames: digest === asset.digest ? 7 : 0 }) })!
    expect(outer.listCountFactOf(n('a'), 'output', 'out')).toEqual({ kind: 'estimate', count: 9, sources: ['asset'] })
    expect(outer.listCountFactOf(n('b'), 'output', 'out')).toEqual({ kind: 'estimate', count: 2, sources: ['asset'] })
    const pending = solveOccurrenceTypes(document, resolver, 'g0', [], {})!
    expect(pending.listCountFilesOf(n('a'), 'output', 'out')).toEqual([asset.digest])
    expect(pending.listCountFilesOf(n('b'), 'output', 'out')).toEqual([other.digest])
    const resolveDocument = documentResolver(document, resolver)
    const projected = projectedParentTypes(document, resolveDocument, undefined, rootValues.id)
    const displayed = solveGraphTypes(rootValues, resolveDocument, {
      projectedInputs: projected.constraints, ...projected,
    })
    expect(displayed.listCountFilesOf(n('a'), 'output', 'out')).toEqual([asset.digest])
    expect(displayed.listCountFilesOf(n('b'), 'output', 'out')).toEqual([other.digest])
    const conflict = solveGraphTypes(selected, resolver, {
      fileFacts: () => ({ frames: 7 }), outputListCountEstimateOf: () => ({ kind: 'estimate', count: 5, sources: ['last-run'] }),
    })
    expect(conflict.listCountFactOf(n('source'), 'output', 'out')).toBeUndefined()
    const authoritative = solveGraphTypes(fixed, resolver, {
      outputListCountEstimateOf: () => ({ kind: 'estimate', count: 99, sources: ['last-run'] }),
    })
    expect(authoritative.listCountOf(n('source'), 'output', 'out')).toBe(5)
    expect(JSON.stringify(selected)).toBe(before)
  })

  it('adds joined item counts, traces nets and widget taps, and leaves type checking unchanged', () => {
    const base = defOf({
      nodes: { four: { type: 'Four' }, scalar: { type: 'Scalar' }, local: { type: 'Local' }, join: { type: 'Join' }, copy: { type: 'Preserve' } },
      links: {
        a: { from: ['four', 'out'], to: ['join', 'parts.part0'] },
        b: { from: ['scalar', 'out'], to: ['join', 'parts.part1'] },
      },
    })
    const graph: GraphDef = {
      ...base,
      nodes: {
        ...base.nodes,
        local: { ...base.nodes['local']!, values: { in: ['a', 'b', 'c'] } },
        join: { ...base.nodes['join']!, dynamic: { parts: { members: ['part0', 'part1', 'part2'] } } },
      },
      links: {
        ...base.links,
        tap: { id: asLinkId('tap'), from: { node: n('local'), tap: asPortId('in') }, to: { node: n('join'), port: asPortId('parts.part2') } },
      },
      nets: { net: { id: 'net' as never, name: 'joined', source: { node: n('join'), port: asPortId('out') }, sinks: [{ node: n('copy'), port: asPortId('in') }] } },
    }
    const solved = solveGraphTypes(graph, resolveCounts)
    expect(solved.listCountOf(n('join'), 'output', 'out')).toBe(8)
    expect(solved.listCountOf(n('copy'), 'output', 'out')).toBe(8)
    expect(solved.portTypeOf(n('copy'), 'output', 'out')).toEqual(strings)
    expect(solved.listCountOf(n('scalar'), 'output', 'out')).toBeUndefined()
    const unknown = solveGraphTypes({ ...graph, nodes: { ...graph.nodes, four: { ...graph.nodes['four']!, type: 'Unknown' } } }, resolveCounts)
    expect(unknown.listCountOf(n('join'), 'output', 'out')).toBeUndefined()
    expect(unknown.portTypeOf(n('copy'), 'output', 'out')).toEqual(strings)
    const estimatedGraph = { ...graph, nodes: { ...graph.nodes, four: { ...graph.nodes['four']!, type: 'Unknown' } } }
    const estimated = solveGraphTypes(estimatedGraph, resolveCounts, {
      outputListCountEstimateOf: (node) => node === 'four' ? { kind: 'estimate', count: 6, sources: ['asset'] } : undefined,
    })
    expect(estimated.listCountFactOf(n('copy'), 'output', 'out')).toEqual({ kind: 'estimate', count: 10, sources: ['asset'] })
    expect(estimated.itemCountOf(n('join'), 'output', 'out')).toBeUndefined()
    expect(estimated.listCountOf(n('copy'), 'output', 'out')).toBeUndefined()
    expect(estimated.portTypeOf(n('copy'), 'output', 'out')).toEqual(strings)
  })

  it('keeps empty distinct from unknown and does not derive counts through cycles or muted nodes', () => {
    const graph = defOf({
      nodes: { empty: { type: 'Empty' }, copy: { type: 'Preserve' }, cycle: { type: 'Preserve' }, loose: { type: 'Preserve' } },
      links: {
        empty: { from: ['empty', 'out'], to: ['copy', 'in'] },
        cycle: { from: ['cycle', 'out'], to: ['cycle', 'in'] },
      },
    })
    const solved = solveGraphTypes(graph, resolveCounts)
    expect(solved.listCountOf(n('copy'), 'output', 'out')).toBe(0)
    expect(solved.listCountOf(n('cycle'), 'output', 'out')).toBeUndefined()
    expect(solved.listCountOf(n('loose'), 'output', 'out')).toBeUndefined()
    const muted = solveGraphTypes({ ...graph, nodes: { ...graph.nodes, empty: { ...graph.nodes['empty']!, mode: 'muted' } } }, resolveCounts)
    expect(muted.listCountOf(n('copy'), 'output', 'out')).toBeUndefined()
    const rerouted: GraphDef = {
      ...graph,
      reroutes: { r: { id: asRerouteId('r') } },
      links: {
        feed: { id: asLinkId('feed'), from: { node: n('empty'), port: asPortId('out') }, to: { reroute: asRerouteId('r') } },
        end: { id: asLinkId('end'), from: { reroute: asRerouteId('r') }, to: { node: n('copy'), port: asPortId('in') } },
      },
    }
    expect(solveGraphTypes(rerouted, resolveCounts).listCountOf(n('copy'), 'output', 'out')).toBe(0)
  })

  it('uses each occurrence producer count instead of an inner default, preserving unknown and conflicting arrivals', () => {
    const body = defOf({ nodes: { local: { type: 'Local' }, copy: { type: 'Preserve' } } })
    const graph: GraphDef = {
      ...body,
      nodes: { ...body.nodes, local: { ...body.nodes['local']!, values: { in: ['default'] } } },
      links: { tap: { id: asLinkId('tap'), from: { node: n('local'), tap: asPortId('in') }, to: { node: n('copy'), port: asPortId('in') } } },
    }
    const to = { node: n('local'), port: asPortId('in') }
    const project = (itemCount?: number) => ({ to, type: strings, ...(itemCount === undefined ? {} : { itemCount }) })
    const seven = solveGraphTypes(graph, resolveCounts, { projectedInputs: [project(7)] })
    const two = solveGraphTypes(graph, resolveCounts, { projectedInputs: [project(2)] })
    expect(seven.listCountOf(n('copy'), 'output', 'out')).toBe(7)
    expect(two.listCountOf(n('copy'), 'output', 'out')).toBe(2)
    expect(seven.listCountOf(n('copy'), 'output', 'out')).toBe(7)
    expect(seven.portTypeOf(n('copy'), 'output', 'out')).toEqual(strings)
    expect(solveGraphTypes(graph, resolveCounts).listCountOf(n('copy'), 'output', 'out')).toBe(1)
    expect(solveGraphTypes(graph, resolveCounts, { projectedInputs: [project(0)] }).listCountOf(n('copy'), 'output', 'out')).toBe(0)
    for (const projectedInputs of [[project()], [project(2), project(7)], [project(2), project()]]) {
      expect(solveGraphTypes(graph, resolveCounts, { projectedInputs }).listCountOf(n('copy'), 'output', 'out')).toBeUndefined()
    }
    expect(solveGraphTypes(graph, resolveCounts, {
      connectivityOf: (node) => ({ isInputConnected: (port) => node === to.node && port === to.port, isOutputConnected: () => false }),
    }).listCountOf(n('copy'), 'output', 'out')).toBeUndefined()
    expect(graph.nodes['local']!.values).toEqual({ in: ['default'] })
  })

  it('preserves estimate provenance across shared occurrences without changing exact counts or the document', () => {
    const root = defOf({ nodes: { aSource: { type: 'Unknown' }, bSource: { type: 'Unknown' }, a: { type: '#body' }, b: { type: '#body' } },
      links: { a: { from: ['aSource', 'out'], to: ['a', 'in'] }, b: { from: ['bSource', 'out'], to: ['b', 'in'] } } })
    const body: GraphDef = { ...defOf({ nodes: { copy: { type: 'Preserve' } } }), id: asGraphDefId('body'), boundary: { body: [
      { kind: 'input', id: 'in', binds: { kind: 'port', node: n('copy'), port: asPortId('in') } },
      { kind: 'output', id: 'out', binds: { kind: 'port', node: n('copy'), port: asPortId('out') } },
    ] } }
    const document: WorkflowDocument = { format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('estimated-counts'), root: root.id,
      graphs: { g0: root, body }, view: { graphs: {} } }
    const before = JSON.stringify(document)
    const estimateOf = (path: readonly string[], node: string) => path.length === 0 && node.endsWith('Source')
      ? { kind: 'estimate' as const, count: node === 'aSource' ? 7 : 0, sources: ['last-run' as const] } : undefined
    const outer = solveOccurrenceTypes(document, resolveCounts, 'g0', [], { estimateOf })!
    for (const [node, count] of [['a', 7], ['b', 0]] as const) {
      expect(outer.listCountFactOf(n(node), 'output', 'out')).toEqual({ kind: 'estimate', count, sources: ['last-run'] })
      expect(outer.listCountOf(n(node), 'output', 'out')).toBeUndefined()
      const inner = solveOccurrenceTypes(document, resolveCounts, 'body', [n(node)], { estimateOf })!
      expect(inner.listCountFactOf(n('copy'), 'input', 'in')).toEqual({ kind: 'estimate', count, sources: ['last-run'] })
      expect(inner.listCountOf(n('copy'), 'output', 'out')).toBeUndefined()
    }
    expect(JSON.stringify(document)).toBe(before)
    const to = { node: n('copy'), port: asPortId('in') }
    const project = (count: number, source: 'asset' | 'last-run') => ({ type: strings, to,
      itemCountEstimate: { kind: 'estimate' as const, count, sources: [source] } })
    const solve = (projectedInputs: NonNullable<SolveOptions['projectedInputs']>) =>
      solveGraphTypes(body, resolveCounts, { projectedInputs }).listCountFactOf(n('copy'), 'output', 'out')
    expect(solve([project(7, 'asset'), project(7, 'last-run')])).toEqual({ kind: 'estimate', count: 7, sources: ['asset', 'last-run'] })
    expect(solve([project(7, 'asset'), project(2, 'last-run')])).toBeUndefined()
    expect(solve([project(7, 'asset'), { type: strings, to }])).toBeUndefined()
    expect(solve([project(7, 'asset'), { type: strings, to, itemCount: 3 }])).toEqual({ kind: 'known', count: 3 })
  })
})

// ---------------------------------------------------------------------------
// Advisory compatibility
// ---------------------------------------------------------------------------

describe('exact declared list counts', () => {
  const strings = list(concrete('STRING'))
  const local: Record<string, NodeSchema> = {
    Three: schemaOf('Three', [{ ...output('out', strings), listCount: 3 }]),
    Empty: schemaOf('Empty', [{ ...output('out', strings), listCount: 0 }]),
    Unknown: schemaOf('Unknown', [output('out', strings)]),
    Preserve: schemaOf('Preserve', [{ ...input('in', strings), widget: { widgetType: 'LIST', options: {},
      element: { widgetType: 'STRING', options: {} }, default: ['default'] } }, { ...output('out', strings), listCount: { input: 'in' } }]),
    Formula: schemaOf('Formula', [input('items', strings), { ...output('out', strings), listCount: { formula: 'list_count(items) + 2' } }]),
    Join: { ...schemaOf('Join', []), body: [{ kind: 'group', id: 'parts',
      keys: { kind: 'numbered', prefix: 'part', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 8,
      value: { ...input('value', T('T')), acceptsList: true as const },
    }, { ...output('out', strings), listCount: { input: 'value', group: 'parts' } }] },
    Scalar: schemaOf('Scalar', [output('out', concrete('STRING'))]),
  }
  const resolveCounts: SchemaResolver = type => local[type]

  it('propagates declared, joined and Formula counts without changing types or documents', () => {
    const base = defOf({ nodes: { three: { type: 'Three' }, scalar: { type: 'Scalar' }, join: { type: 'Join' },
      copy: { type: 'Preserve' }, formula: { type: 'Formula' }, cycle: { type: 'Preserve' } }, links: {
      list: { from: ['three', 'out'], to: ['join', 'parts.part0'] },
      item: { from: ['scalar', 'out'], to: ['join', 'parts.part1'] },
      copy: { from: ['join', 'out'], to: ['copy', 'in'] },
      formula: { from: ['copy', 'out'], to: ['formula', 'items'] },
      cycle: { from: ['cycle', 'out'], to: ['cycle', 'in'] },
    } })
    const graph: GraphDef = { ...base, nodes: { ...base.nodes, join: { ...base.nodes.join!, dynamic: { parts: { members: ['part0', 'part1'] } } } } }
    const before = JSON.stringify(graph)
    const solved = solveGraphTypes(graph, resolveCounts)
    expect(solved.listCountOf(n('copy'), 'output', 'out')).toBe(4)
    expect(solved.listCountOf(n('formula'), 'output', 'out')).toBe(6)
    expect(solved.listCountOf(n('scalar'), 'output', 'out')).toBeUndefined()
    expect(solved.listCountOf(n('cycle'), 'output', 'out')).toBeUndefined()
    expect(solved.portTypeOf(n('formula'), 'output', 'out')).toEqual(strings)
    expect(solved.linkVerdicts.get('list' as never)).toBe('ok')
    for (const [type, count] of [['Empty', 1], ['Unknown', undefined]] as const) {
      const changed = { ...graph, nodes: { ...graph.nodes, three: { ...graph.nodes.three!, type } } }
      expect(solveGraphTypes(changed, resolveCounts).listCountOf(n('copy'), 'output', 'out')).toBe(count)
    }
    expect(JSON.stringify(graph)).toBe(before)
  })

  it('keeps automatic Lookup membership unknown even with a held answer, while authored and Formula membership are known', () => {
    for (const automatic of [{ lookup: 'pack.size', args: [] }, { formula: '1' }] as const) {
      const source: NodeSchema = { ...schemaOf('Source', []), body: [{ ...input('size', concrete('INT')),
        widget: { widgetType: 'INT', options: {}, default: 1 }, automatic }, {
        kind: 'group', id: 'parts', grows: { count: 'size' }, minMembers: 0, maxMembers: 8,
        keys: { kind: 'numbered', prefix: 'part', start: 1, pad: 0 },
        member: [{ ...output('out', strings), listCount: 3 }],
      }, { ...output('total', strings), listCount: { formula: 'size * 3' } }] }
      for (const authored of [false, true]) {
        const base = defOf({ nodes: { source: { type: 'Source' } } })
        const graph = { ...base, nodes: { ...base.nodes, source: { ...base.nodes.source!, values: authored ? { size: 1 } : {} } } }
        for (const held of [false, true]) {
          const result = solveGraphTypes(graph, () => source, held ? { lookupAnswers: () => ({ state: 'ready', answer: 1 }) } : {})
          for (const port of ['parts.part1.out', 'total'])
            expect(result.listCountOf(n('source'), 'output', port)).toBe(authored || 'formula' in automatic ? 3 : undefined)
        }
      }
    }
  })

  it('uses concrete occurrence producers instead of inner defaults and preserves zero and unknown', () => {
    const root = defOf({ nodes: { aSource: { type: 'Three' }, bSource: { type: 'Empty' },
      a: { type: '#body' }, b: { type: '#body' } }, links: {
      a: { from: ['aSource', 'out'], to: ['a', 'in'] }, b: { from: ['bSource', 'out'], to: ['b', 'in'] },
    } })
    const body: GraphDef = { ...defOf({ nodes: { copy: { type: 'Preserve' } } }), id: asGraphDefId('body'), boundary: { body: [
      { kind: 'input', id: 'in', binds: { kind: 'port', node: n('copy'), port: asPortId('in') } },
      { kind: 'output', id: 'out', binds: { kind: 'port', node: n('copy'), port: asPortId('out') } },
    ] } }
    const document: WorkflowDocument = { format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('counts'),
      root: root.id, graphs: { g0: root, body }, view: { graphs: {} } }
    const before = JSON.stringify(document)
    const solved = solveOccurrenceTypes(document, resolveCounts, root.id, [])!
    for (const [node, count] of [['a', 3], ['b', 0]] as const) {
      expect(solved.listCountOf(n(node), 'output', 'out')).toBe(count)
      expect(solveOccurrenceTypes(document, resolveCounts, 'body', [n(node)])!.listCountOf(n('copy'), 'output', 'out')).toBe(count)
    }
    const unknown = { ...document, graphs: { ...document.graphs, g0: { ...root,
      nodes: { ...root.nodes, aSource: { ...root.nodes.aSource!, type: 'Unknown' } } } } }
    expect(solveOccurrenceTypes(unknown, resolveCounts, root.id, [])!.listCountOf(n('a'), 'output', 'out')).toBeUndefined()
    expect(JSON.stringify(document)).toBe(before)
  })
})

describe('typesCompatible with lists', () => {
  it('same closed lists match; different elements do not; nesting is exact', () => {
    expect(typesCompatible(list(concrete('IMAGE')), list(concrete('IMAGE')))).toBe(true)
    expect(typesCompatible(list(concrete('IMAGE')), list(concrete('LATENT')))).toBe(false)
    expect(typesCompatible(list(list(concrete('IMAGE'))), list(concrete('IMAGE')))).toBe(false)
  })

  it('cardinality never coerces: list vs scalar is incompatible in both directions', () => {
    expect(typesCompatible(list(concrete('IMAGE')), concrete('IMAGE'))).toBe(false)
    expect(typesCompatible(concrete('IMAGE'), list(concrete('IMAGE')))).toBe(false)
  })

  it('open lists match structurally: wildcards/variables inside stay permissive', () => {
    expect(typesCompatible(list(T('T')), list(concrete('IMAGE')))).toBe(true)
    expect(typesCompatible(list({ kind: 'wildcard' }), list(concrete('IMAGE')))).toBe(true)
    expect(typesCompatible(list(T('T', ['IMAGE'])), list(concrete('LATENT')))).toBe(false)
    // Wildcard at the top matches anything, including lists.
    expect(typesCompatible({ kind: 'wildcard' }, list(concrete('IMAGE')))).toBe(true)
    // Unconstrained bare variable stays permissive against an open list.
    expect(typesCompatible(T('U'), list(T('T')))).toBe(true)
  })

  it('list<union> denotes one atom per member', () => {
    expect(typesCompatible(list({ kind: 'union', names: ['IMAGE', 'LATENT'] }), list(concrete('LATENT')))).toBe(true)
    expect(typesCompatible(list({ kind: 'union', names: ['IMAGE', 'LATENT'] }), list(concrete('MASK')))).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------

describe('solver: closed lists as atoms', () => {
  it('matching closed lists are ok; mismatched elements warn with type words', () => {
    const def = defOf({
      nodes: { src: { type: 'ListImageSrc' }, ok: { type: 'ListImageSink' }, bad: { type: 'ListLatentSink' } },
      links: {
        l0: { from: ['src', 'out'], to: ['ok', 'in'] },
        l1: { from: ['src', 'out'], to: ['bad', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.linkVerdicts.get('l1' as never)).toBe('mismatch')
    const d = s.diagnostics.find((x) => x.code === 'solve.linkMismatch')
    expect(d?.severity).toBe('warning')
    expect(d?.message).toBe('ListLatentSink: in needs a list of latent values, but ListImageSrc sends a list of images.')
  })

  it('nested closed lists compare by exact canonical identity', () => {
    const def = defOf({
      nodes: { src: { type: 'NestedListSrc' }, ok: { type: 'NestedListSink' }, bad: { type: 'ListImageSink' } },
      links: {
        l0: { from: ['src', 'out'], to: ['ok', 'in'] },
        l1: { from: ['src', 'out'], to: ['bad', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.linkVerdicts.get('l1' as never)).toBe('mismatch')
  })
})

describe('solver: structural cardinality errors', () => {
  it.each([false, true])('list into scalar is an ERROR (catalog=%s)', (withAcceptance) => {
    const def = defOf({
      nodes: { src: { type: 'ListImageSrc' }, sink: { type: 'ImageSink' } },
      links: { l0: { from: ['src', 'out'], to: ['sink', 'in'] } },
    })
    const s = solveGraphTypes(def, Object.assign((type: string) => resolve(type),
      withAcceptance ? { typeAcceptance: () => ({ atoms: {}, assetDecoders: [], batchMerges: [] }) } : {}))
    expect(s.linkVerdicts.get('l0' as never)).toBe('mismatch')
    const d = s.diagnostics.find((x) => x.code === 'solve.listIntoScalar')
    expect(d?.severity).toBe('error')
    expect(d?.anchor?.link).toBe('l0')
  })

  it.each([false, true])('scalar into list is an ERROR (catalog=%s)', (withAcceptance) => {
    const def = defOf({
      nodes: { src: { type: 'ImageSrc' }, sink: { type: 'ListImageSink' } },
      links: { l0: { from: ['src', 'out'], to: ['sink', 'in'] } },
    })
    const s = solveGraphTypes(def, Object.assign((type: string) => resolve(type),
      withAcceptance ? { typeAcceptance: () => ({ atoms: {}, assetDecoders: [], batchMerges: [] }) } : {}))
    expect(s.linkVerdicts.get('l0' as never)).toBe('mismatch')
    expect(s.diagnostics.find((x) => x.code === 'solve.scalarIntoList')?.severity).toBe('error')
  })

  it('wildcards still impose nothing across cardinality', () => {
    const def = defOf({
      nodes: { any: { type: 'AnySrc' }, sink: { type: 'ListImageSink' }, src: { type: 'ListImageSrc' }, anySink: { type: 'AnySink' } },
      links: {
        l0: { from: ['any', 'out'], to: ['sink', 'in'] },
        l1: { from: ['src', 'out'], to: ['anySink', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.linkVerdicts.get('l1' as never)).toBe('ok')
    expect(s.diagnostics).toEqual([])
  })
})

describe('solver: open lists peel the constructor', () => {
  it.each(['ListMap', 'Switch'] as const)('preserves a heterogeneous runtime collection through %s', (type) => {
    const heterogeneous = list({ kind: 'wildcard' })
    const solved = solveGraphTypes(defOf({ nodes: { node: { type } } }), resolve, {
      projectedInputs: [{ type: heterogeneous, to: { node: n('node'), port: asPortId('in') } }],
    })
    expect(solved.portTypeOf(n('node'), 'output', 'out')).toEqual(heterogeneous)
    expect(solved.diagnostics).toEqual([])
  })

  it('projects nested list structure through a shared template without flattening it', () => {
    const def = defOf({ nodes: { map: { type: 'ListMap' } } })
    const solved = solveGraphTypes(def, resolve, {
      projectedInputs: [{
        type: list(concrete('IMAGE')),
        to: { node: n('map'), port: asPortId('in') },
      }],
    })
    expect(solved.resolutionOf(n('map'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(solved.portTypeOf(n('map'), 'input', 'in')).toEqual(list(concrete('IMAGE')))
    expect(solved.portTypeOf(n('map'), 'output', 'out')).toEqual(list(concrete('IMAGE')))
    expect(solved.diagnostics).toEqual([])
  })

  it('list<T> fed by a closed list resolves T to the element', () => {
    const def = defOf({
      nodes: { src: { type: 'ListImageSrc' }, map: { type: 'ListMap' } },
      links: { l0: { from: ['src', 'out'], to: ['map', 'in'] } },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.resolutionOf(n('map'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    // Substitution rebuilds structure under the constructor.
    expect(s.portTypeOf(n('map'), 'output', 'out')).toEqual(list(concrete('IMAGE')))
  })

  it('Append to List infers its items and output from the list input', () => {
    const def = defOf({
      nodes: { src: { type: 'ListImageSrc' }, append: { type: 'Append' } },
      links: { l0: { from: ['src', 'out'], to: ['append', 'list'] } },
    })
    const solved = solveGraphTypes(def, resolve)

    expect(solved.resolutionOf(n('append'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(solved.portTypeOf(n('append'), 'input', 'item')).toEqual(concrete('IMAGE'))
    expect(solved.portTypeOf(n('append'), 'output', 'out')).toEqual(list(concrete('IMAGE')))
  })

  it('Append to List remains valid while its type is unconstrained', () => {
    const solved = solveGraphTypes(defOf({ nodes: { append: { type: 'Append' } } }), resolve)

    expect(solved.resolutionOf(n('append'), 'T')).toEqual({ kind: 'unconstrained' })
    expect(solved.portTypeOf(n('append'), 'input', 'list')).toEqual(list(T('T')))
    expect(solved.portTypeOf(n('append'), 'input', 'item')).toEqual(T('T'))
    expect(solved.portTypeOf(n('append'), 'output', 'out')).toEqual(list(T('T')))
    expect(solved.diagnostics).toEqual([])
  })

  it('Append to List infers its list and output from an item, including nested lists', () => {
    const scalar = solveGraphTypes(defOf({
      nodes: { src: { type: 'ImageSrc' }, append: { type: 'Append' } },
      links: { l0: { from: ['src', 'out'], to: ['append', 'item'] } },
    }), resolve)
    expect(scalar.portTypeOf(n('append'), 'input', 'list')).toEqual(list(concrete('IMAGE')))
    expect(scalar.portTypeOf(n('append'), 'output', 'out')).toEqual(list(concrete('IMAGE')))

    const nested = solveGraphTypes(defOf({
      nodes: { src: { type: 'ListImageSrc' }, append: { type: 'Append' } },
      links: { l0: { from: ['src', 'out'], to: ['append', 'item'] } },
    }), resolve)
    expect(nested.resolutionOf(n('append'), 'T')).toEqual({ kind: 'resolved', name: 'list<IMAGE>' })
    expect(nested.portTypeOf(n('append'), 'input', 'list')).toEqual(list(list(concrete('IMAGE'))))
    expect(nested.portTypeOf(n('append'), 'output', 'out')).toEqual(list(list(concrete('IMAGE'))))
  })

  it('Append to List reports conflicting list and item constraints', () => {
    const solved = solveGraphTypes(defOf({
      nodes: { images: { type: 'ListImageSrc' }, latent: { type: 'LatentSrc' }, append: { type: 'Append' } },
      links: {
        l0: { from: ['images', 'out'], to: ['append', 'list'] },
        l1: { from: ['latent', 'out'], to: ['append', 'item'] },
      },
    }), resolve)
    expect(solved.resolutionOf(n('append'), 'T')).toEqual({ kind: 'conflict' })
    expect(solved.linkVerdicts.get('l0' as never)).toBe('mismatch')
    expect(solved.linkVerdicts.get('l1' as never)).toBe('mismatch')
    expect(solved.diagnostics.filter((diagnostic) => diagnostic.code === 'solve.varConflict')).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: 'Append: The inputs must be the same type, but list is an image and item is latent data.',
        anchor: { port: { node: 'append', port: 'item' }, link: 'l1' },
      }),
    ])
  })

  it('list<T> in, T out relates element to downstream scalar consumers', () => {
    const def = defOf({
      nodes: { src: { type: 'ListImageSrc' }, get: { type: 'ListGet' }, sink: { type: 'ImageSink' } },
      links: {
        l0: { from: ['src', 'out'], to: ['get', 'in'] },
        l1: { from: ['get', 'out'], to: ['sink', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.linkVerdicts.get('l1' as never)).toBe('ok')
    expect(s.resolutionOf(n('get'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
  })

  it('conflicting element constraints mark every contributing edge', () => {
    const def = defOf({
      nodes: { a: { type: 'ListImageSrc' }, b: { type: 'ListLatentSrc' }, map: { type: 'ListMap' }, map2: { type: 'ListMap' } },
      links: {
        l0: { from: ['a', 'out'], to: ['map', 'in'] },
        // map -> map2 merges their element variables; b conflicts with a.
        l1: { from: ['map', 'out'], to: ['map2', 'in'] },
        l2: { from: ['b', 'out'], to: ['map2', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('map'), 'T')).toEqual({ kind: 'conflict' })
    expect(s.linkVerdicts.get('l0' as never)).toBe('mismatch')
    expect(s.linkVerdicts.get('l2' as never)).toBe('mismatch')
    expect(s.diagnostics.some((d) => d.code === 'solve.varConflict')).toBe(true)
  })

  it('a bare variable fed by a closed list resolves to the canonical id and renders structurally', () => {
    const def = defOf({
      nodes: { src: { type: 'ListImageSrc' }, sw: { type: 'Switch' } },
      links: { l0: { from: ['src', 'out'], to: ['sw', 'in'] } },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'resolved', name: 'list<IMAGE>' })
    // Never concrete('list<...>'): substitution rebuilds the structured form.
    expect(s.portTypeOf(n('sw'), 'output', 'out')).toEqual(list(concrete('IMAGE')))
  })

  it('two instances of one open-list schema resolve independently', () => {
    const def = defOf({
      nodes: { a: { type: 'ListImageSrc' }, b: { type: 'ListLatentSrc' }, m1: { type: 'ListMap' }, m2: { type: 'ListMap' } },
      links: {
        l0: { from: ['a', 'out'], to: ['m1', 'in'] },
        l1: { from: ['b', 'out'], to: ['m2', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('m1'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(s.resolutionOf(n('m2'), 'T')).toEqual({ kind: 'resolved', name: 'LATENT' })
  })
})
