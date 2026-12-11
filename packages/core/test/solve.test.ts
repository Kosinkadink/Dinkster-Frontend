/**
 * Type solver tests. The contract under test:
 * - '*' imposes no constraint and never captures ("no permanent wildcard capture")
 * - unions check per edge by atom overlap and are never collapsed
 * - MatchType variables freshen per node occurrence; occurrences of one
 *   template within a node are equal for free; var-var links merge classes
 * - allowedTypes seed the domain; edges intersect it; empty domain = conflict
 *   with EVERY contributing edge marked (deterministic blame)
 * - reroute chains constrain through to the real producer; undriven chains
 *   constrain nothing
 * - solving is advisory: it never changes which ports exist
 */
import { describe, expect, it } from 'vitest'
import type { GraphDef } from '../src/format/document.js'
import { asNodeId, asPortId } from '../src/ids.js'
import { deriveBoundarySchema, type SchemaResolver } from '../src/schema/derive-boundary.js'
import { elaborateInterface } from '../src/schema/elaborate.js'
import type { BodyRow, GroupSpec, InputSpec, NodeSchema, OutputSpec, TypeExpr } from '../src/schema/model.js'
import { netSinkKey, solveGraphTypes } from '../src/schema/solve.js'
import { parseDinksterSchema } from '../src/schema/dinkster-wire.js'
import { typeDisplayNamesForCatalog } from '../src/schema/type-presentation.js'
import { registerCatalog } from '../src/i18n/index.js'
import english from '../../app/src/locales/en.json'

registerCatalog('en', english)

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

const T = (templateId: string, allowed?: string[]): TypeExpr => ({
  kind: 'variable',
  templateId,
  ...(allowed ? { allowedTypes: allowed.map((name) => ({ kind: 'concrete', name }) as TypeExpr) } : {}),
})

const input = (id: string, type: TypeExpr): InputSpec => ({ kind: 'input', id, type, optional: false })
const output = (id: string, type: TypeExpr): OutputSpec => ({ kind: 'output', id, type })
const group = (id: string, prefix: string, rows: Pick<GroupSpec, 'value' | 'member'>, extra: Partial<GroupSpec> = {}): GroupSpec => ({
  kind: 'group',
  id,
  ...rows,
  keys: { kind: 'numbered', prefix, start: 0, pad: 0 },
  grows: 'link',
  minMembers: 0,
  maxMembers: 8,
  ...extra,
})

const schemaOf = (type: string, items: BodyRow[]): NodeSchema => ({
  type,
  displayName: type,
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: items,
})

/** Schema library used across tests. */
const schemas: Record<string, NodeSchema> = {
  // Concrete producers/consumers
  ImageSrc: schemaOf('ImageSrc', [output('out', { kind: 'concrete', name: 'IMAGE' })]),
  ListImageSrc: schemaOf('ListImageSrc', [output('out', { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } })]),
  LatentSrc: schemaOf('LatentSrc', [output('out', { kind: 'concrete', name: 'LATENT' })]),
  ImageSink: schemaOf('ImageSink', [input('in', { kind: 'concrete', name: 'IMAGE' })]),
  LatentSink: schemaOf('LatentSink', [input('in', { kind: 'concrete', name: 'LATENT' })]),
  // Prefixed spellings are distinct atoms, not aliases for native identities.
  DinksterImageSrc: schemaOf('DinksterImageSrc', [output('out', { kind: 'concrete', name: 'IMAGE' })]),
  ComfyImageSink: schemaOf('ComfyImageSink', [input('in', { kind: 'concrete', name: 'comfy.IMAGE' })]),
  DinksterMaskSrc: schemaOf('DinksterMaskSrc', [output('out', { kind: 'concrete', name: 'MASK' })]),
  ComfyMaskSink: schemaOf('ComfyMaskSink', [input('in', { kind: 'concrete', name: 'comfy.MASK' })]),
  ComfyImageSwitch: schemaOf('ComfyImageSwitch', [input('in', T('T', ['comfy.IMAGE'])), output('out', T('T', ['comfy.IMAGE']))]),
  // Union producer (MultiType) and wildcard endpoints
  EitherSrc: schemaOf('EitherSrc', [output('out', { kind: 'union', names: ['IMAGE', 'LATENT'] })]),
  AnySrc: schemaOf('AnySrc', [output('out', { kind: 'wildcard' })]),
  AnySink: schemaOf('AnySink', [input('in', { kind: 'wildcard' })]),
  FloatWidget: schemaOf('FloatWidget', [{
    ...input('value', { kind: 'concrete', name: 'FLOAT' }),
    widget: { widgetType: 'FLOAT', options: {}, default: 1 },
  }]),
  SpecializedSlot: schemaOf('SpecializedSlot', [{
    kind: 'typeChoice',
    id: 'model',
    variants: [{ key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] }],
    rows: [],
    required: false,
  }]),
  MatchedSlot: schemaOf('MatchedSlot', [
    {
      kind: 'typeChoice',
      id: 'source',
      variants: [
        { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [input('copy', T('T', ['IMAGE', 'MASK']))] },
        { key: 'mask', type: { kind: 'concrete', name: 'MASK' }, rows: [input('copy', T('T', ['IMAGE', 'MASK']))] },
      ],
      rows: [],
      required: true,
      typeVariable: 'T',
    },
    output('out', T('T', ['IMAGE', 'MASK'])),
    output('batch', { kind: 'list', element: T('T', ['IMAGE', 'MASK']) }),
    output('asset', { kind: 'asset', element: T('T', ['IMAGE', 'MASK']) }),
  ]),
  MatchedSlotEmptyFamily: schemaOf('MatchedSlotEmptyFamily', [
    input('count', { kind: 'concrete', name: 'INT' }),
    {
      kind: 'typeChoice',
      id: 'source',
      variants: [
        { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] },
        { key: 'mask', type: { kind: 'concrete', name: 'MASK' }, rows: [] },
      ],
      rows: [],
      required: true,
      typeVariable: 'T',
    },
    group('items', 'item', { value: output('item', T('T', ['IMAGE', 'MASK'])) }, { grows: { count: 'count' } }),
  ]),
  // MatchType: input and output share one template
  Switch: schemaOf('Switch', [input('in', T('T')), output('out', T('T'))]),
  // MatchType with an allowed-type domain
  Pickle: schemaOf('Pickle', [input('in', T('T', ['IMAGE', 'LATENT'])), output('out', T('T', ['IMAGE', 'LATENT']))]),
  // A group whose member value shares the node's output template
  VarGrower: schemaOf('VarGrower', [
    group('inputs', 'input', { value: input('item', T('T')) }, { minMembers: 1 }),
    output('out', T('T')),
  ]),
  ListVarGrower: schemaOf('ListVarGrower', [
    group('inputs', 'input', { value: input('value', { kind: 'list', element: T('T') }) }, { minMembers: 1 }),
    output('out', { kind: 'list', element: T('T') }),
  ]),
}
const resolve: SchemaResolver = (type) => schemas[type]

const tupleGet = parseDinksterSchema('std.tuple.get', {
  schemaVersion: 2,
  nodeType: 'std.tuple.get',
  body: [
    { kind: 'input', id: 'tuple', type: { kind: 'variable', templateId: 'Tuple' }, required: true },
    { kind: 'input', id: 'index', type: { kind: 'concrete', types: ['INT'] }, default: 0, required: true },
    { kind: 'output', id: 'item', type: { kind: 'tuple_element', input: 'tuple', index: 'index' } },
  ],
}).schema!

/** Assemble a GraphDef literal tersely (branded ids make literals noisy). */
type TestEndpoint =
  | [string, string]
  | { reroute: string }
  | { widgetTap: [string, string] }
const defOf = (parts: {
  nodes: Record<string, { type: string; title?: string; values?: Record<string, unknown>; dynamic?: Record<string, { members?: string[]; selected?: string }> }>
  links?: Record<string, { from: TestEndpoint; to: TestEndpoint }>
  nets?: Record<string, { source: [string, string]; sinks: [string, string][] }>
  reroutes?: string[]
}): GraphDef => {
  const end = (e: TestEndpoint): unknown =>
    Array.isArray(e)
      ? { node: e[0], port: e[1] }
      : 'widgetTap' in e
        ? { node: e.widgetTap[0], tap: e.widgetTap[1] }
        : e
  return {
    id: 'g0',
    name: 'test',
    nodes: Object.fromEntries(
      Object.entries(parts.nodes).map(([id, n]) => [
        id,
        { id, type: n.type, ...(n.title === undefined ? {} : { title: n.title }), values: n.values ?? {}, ...(n.dynamic ? { dynamic: n.dynamic } : {}) },
      ]),
    ),
    links: Object.fromEntries(
      Object.entries(parts.links ?? {}).map(([id, l]) => [id, { id, from: end(l.from), to: end(l.to) }]),
    ),
    nets: Object.fromEntries(
      Object.entries(parts.nets ?? {}).map(([id, n]) => [
        id,
        { id, name: id, source: end(n.source), sinks: n.sinks.map(end) },
      ]),
    ),
    reroutes: Object.fromEntries((parts.reroutes ?? []).map((id) => [id, { id }])),
    nextOrdinal: 99,
  } as unknown as GraphDef
}

const n = asNodeId

it('follows the first present group member without constraining later media', () => {
  const media = { kind: 'variable', templateId: 'media', allowed: ['IMAGE', 'MASK'] }
  const parsed = parseDinksterSchema('test.stitch', {
    schemaVersion: 2,
    nodeType: 'test.stitch',
    body: [
      { kind: 'output', id: 'out', type: media, typeFromFirst: 'items' },
      {
        kind: 'group',
        id: 'items',
        value: { kind: 'input', id: 'item', type: media, required: true },
        keys: { numbered: { prefix: 'item', start: 0 } },
        grows: 'link',
        minMembers: 1,
        maxMembers: 50,
        independentTypes: true,
        optionalAfterMinimum: true,
      },
    ],
  })
  expect(parsed.diagnostics).toEqual([])
  const stitch = parsed.schema!
  const definition = {
    ...defOf({ nodes: { inner: { type: stitch.type } } }),
    id: 'detail',
    boundary: {
      body: [
        { kind: 'input', id: 'pictures', binds: { kind: 'construct', node: 'inner', port: 'items' } },
        { kind: 'output', id: 'out', binds: { kind: 'port', node: 'inner', port: 'out' } },
      ],
    },
  } as unknown as GraphDef
  const boundary = deriveBoundarySchema(definition, () => stitch).schema!
  for (const [target, groupId, variable] of [
    [stitch, 'items', 'media'],
    [boundary, 'pictures', 'inner:media'],
  ] as const) {
    const resolve = (type: string) => (type === target.type ? target : schemas[type])
    for (const [members, connected, expected] of [
      [[], [], T(variable, ['IMAGE', 'MASK'])],
      [['item0'], ['item0'], { kind: 'concrete', name: 'IMAGE' }],
      [['item0', 'item7'], ['item0', 'item7'], { kind: 'concrete', name: 'IMAGE' }],
      [['item7'], ['item7'], { kind: 'concrete', name: 'MASK' }],
      [['item7', 'item0'], ['item0', 'item7'], { kind: 'concrete', name: 'MASK' }],
    ] as const) {
      const graph = defOf({
        nodes: {
          image: { type: 'ImageSrc' },
          mask: { type: 'DinksterMaskSrc' },
          stitch: { type: target.type, dynamic: { [groupId]: { members: [...members] } } },
        },
        links: Object.fromEntries(
          connected.map((key) => [
            key,
            {
              from: [key === 'item0' ? 'image' : 'mask', 'out'] as TestEndpoint,
              to: ['stitch', `${groupId}.${key}`] as TestEndpoint,
            },
          ]),
        ),
      })
      const solved = solveGraphTypes(graph, resolve)
      expect(solved.diagnostics).toEqual([])
      expect(solved.portTypeOf(n('stitch'), 'output', 'out')).toEqual(expected)
      for (const key of connected) {
        expect(solved.portTypeOf(n('stitch'), 'input', `${groupId}.${key}`)).toEqual({
          kind: 'concrete',
          name: key === 'item0' ? 'IMAGE' : 'MASK',
        })
      }
    }
  }
})

describe('solver problems in the reader\'s words', () => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const latent: TypeExpr = { kind: 'concrete', name: 'LATENT' }
  const named = (name: string, body: NodeSchema['body']): NodeSchema => schemaOf(name, [...body])
  const source = (type: TypeExpr, optional = false) => named('Load images', [{ ...output('source_internal', type), displayName: 'picture', optional }])
  const sink = (type: TypeExpr) => named('Decode', [{ ...input('target_internal', type), displayName: 'samples' }])
  const pair = (from: NodeSchema, to: NodeSchema, extra: { values?: Record<string, unknown>; dynamic?: Record<string, { selected?: string }> } = {}, native = false) => {
    const def = defOf({
      nodes: { producer_internal: { type: from.type, title: 'Load image' }, consumer_internal: { type: to.type, ...extra } },
      links: { wire_internal: { from: ['producer_internal', 'source_internal'], to: ['consumer_internal', 'target_internal'] } },
    })
    return solveGraphTypes(def, Object.assign((type: string) => type === from.type ? from : type === to.type ? to : undefined, {
      typeDisplayNames: typeDisplayNamesForCatalog(new Map([['seg-pack.SEGS', 'seg-pack'], ['other-pack.SEGS', 'other-pack']]), new Set(['seg-pack', 'other-pack'])),
      ...(native ? { typeAcceptance: () => ({ atoms: {}, assetDecoders: [], batchMerges: [] }) } : {}),
    }))
  }

  it.each([
    ['solve.linkMismatch', image, latent, 'samples needs latent data, but Load image sends an image.'],
    ['solve.linkMismatch', { kind: 'concrete', name: 'STRING' }, { kind: 'concrete', name: 'MOUNT' }, 'samples needs a place, but Load image sends text.'],
    ['solve.listIntoScalar', { kind: 'list', element: image }, image, 'samples needs one image, but Load image sends a list of images.'],
    ['solve.scalarIntoList', image, { kind: 'list', element: image }, 'samples needs a list of images, but Load image sends one image.'],
    ['solve.tupleArity', { kind: 'tuple', elements: [image, latent] }, { kind: 'tuple', elements: [image, latent, image] }, 'samples needs a group of 3 values, but Load image sends a group of 2.'],
    ['solve.linkMismatch', { kind: 'asset', element: image }, { kind: 'union', names: ['asset<LATENT>', 'INT'] }, 'samples needs stored latent data or a whole number, but Load image sends a stored image.'],
    ['solve.linkMismatch', { kind: 'stream', element: image }, { kind: 'stream', element: latent }, 'samples needs a stream of latent values, but Load image sends a stream of images.'],
    ['solve.linkMismatch', { kind: 'concrete', name: 'constructor' }, latent, 'samples cannot take Load image.'],
    ['solve.linkMismatch', { kind: 'concrete', name: 'seg-pack.SEGS' }, { kind: 'concrete', name: 'other-pack.SEGS' }, 'Expected SEGS from other-pack; got SEGS from seg-pack.'],
    ['solve.varConflict', { kind: 'concrete', name: 'seg-pack.SEGS' }, T('private', ['other-pack.SEGS']), 'Expected SEGS from other-pack; got SEGS from seg-pack.'],
  ] as const)('names the title, shown row and types for %s', (code, from, to, text) => {
    const problems = pair(source(from), sink(to)).diagnostics.filter((diagnostic) => diagnostic.code === code)
    expect(problems).toHaveLength(1)
    const problem = problems[0]
    expect(problem?.message).toBe(`Decode: ${text}`)
    expect(problem?.data?.['nodeMessage']).toBe(text)
  })

  it('names the source row only when the source has several outputs', () => {
    const from = source(image)
    const problem = pair({ ...from, body: [...from.body, output('other_internal', latent)] }, sink(latent)).diagnostics[0]
    expect(problem?.message).toBe('Decode: samples needs latent data, but picture of Load image sends an image.')
  })

  it('uses catalog names without treating a pack IMAGE as the builtin image', () => {
    const from = source({ kind: 'concrete', name: 'seg-pack.IMAGE' })
    const to = sink({ kind: 'list', element: { kind: 'concrete', name: 'other-pack.SEGS' } })
    const resolve = Object.assign((type: string) => type === from.type ? from : type === to.type ? to : undefined, {
      typeDisplayNames: new Map([['seg-pack.IMAGE', 'IMAGE'], ['other-pack.SEGS', 'SEGS']]),
    })
    const result = solveGraphTypes(defOf({
      nodes: { source: { type: from.type }, sink: { type: to.type } },
      links: { wire: { from: ['source', 'source_internal'], to: ['sink', 'target_internal'] } },
    }), resolve)
    expect(result.diagnostics.map((problem) => problem.message))
      .toEqual(['Decode: samples needs a list of SEGS values, but Load images sends one IMAGE.'])
    expect(result.diagnostics[0]?.accessibleDescription).toBe('list<other-pack.SEGS>, seg-pack.IMAGE')
  })

  it('describes a required value that may be absent', () => {
    const target = named('Decode', [{ ...input('target_internal', image), displayName: 'samples', onAbsent: 'fail' }])
    const problem = pair(source(image, true), target).diagnostics.find((diagnostic) => diagnostic.code === 'solve.maybeAbsent')
    expect(problem?.message).toBe('Decode: samples needs a value, but Load image may send nothing.')
  })

  it('identifies the missing connected input', () => {
    const problem = pair(source(image), named('Decode', [])).diagnostics.find((diagnostic) => diagnostic.code === 'solve.portMissing')
    expect(problem?.message).toBe('Decode: It no longer has target_internal. A wire is still connected to it.')
  })

  it('names an outer input rather than claiming the receiving node sends its own value', () => {
    const target = sink(latent)
    const def = defOf({ nodes: { consumer_internal: { type: target.type } } })
    const problem = solveGraphTypes(def, () => target, {
      projectedInputs: [{ to: { node: n('consumer_internal'), port: asPortId('target_internal') }, type: image }],
    }).diagnostics.find((diagnostic) => diagnostic.code === 'solve.linkMismatch')
    expect(problem?.message).toBe('Decode: samples needs latent data, but the outer input sends an image.')
  })

  it.each([
    [{ kind: 'tuple', elements: [image, latent] }, 'Position 3 was chosen, but the group has 2 values.'],
    [image, 'value needs a group and a fixed position in it.'],
  ] as const)('explains an invalid group position on the shown output for %j', (type, message) => {
    const groupSource = source(type)
    const get = { ...tupleGet, displayName: 'Pick value', body: tupleGet.body.map((row) => row.kind === 'output' ? { ...row, displayName: 'value' } : row) }
    const def = defOf({
      nodes: { producer_internal: { type: groupSource.type }, consumer_internal: { type: get.type, values: { index: 3 } } },
      links: { wire_internal: { from: ['producer_internal', 'source_internal'], to: ['consumer_internal', 'tuple'] } },
    })
    const problem = solveGraphTypes(def, (type) => type === get.type ? get : groupSource).diagnostics.find((diagnostic) => diagnostic.code === 'solve.tupleProjection')
    expect(problem?.message).toBe(`Pick value: ${message}`)
  })

  it.each([
    ['IMAGE', 'LATENT', 'The inputs must be the same type, but branch 1 is an image and branch 2 is latent data.'],
    ['seg-pack.SEGS', 'other-pack.SEGS', 'Expected SEGS from seg-pack; got SEGS from other-pack.'],
  ])('names conflicting inputs %s and %s without the type variable', (first, second, message) => {
    const same = T('private_template')
    const target = named('Switch', [{ ...input('first_internal', same), displayName: 'branch 1' }, { ...input('second_internal', same), displayName: 'branch 2' }])
    const img = source({ kind: 'concrete', name: first })
    const lat = { ...source({ kind: 'concrete', name: second }), type: 'Second producer' }
    const def = defOf({
      nodes: { a: { type: img.type }, b: { type: lat.type }, c: { type: target.type } },
      links: { l0: { from: ['a', 'source_internal'], to: ['c', 'first_internal'] }, l1: { from: ['b', 'source_internal'], to: ['c', 'second_internal'] } },
    })
    const resolve = Object.assign((type: string) => type === img.type ? img : type === lat.type ? lat : target, {
      typeDisplayNames: typeDisplayNamesForCatalog(new Map([['seg-pack.SEGS', 'seg-pack'], ['other-pack.SEGS', 'other-pack']]), new Set(['seg-pack', 'other-pack'])),
    })
    const problem = solveGraphTypes(def, resolve).diagnostics.find((diagnostic) => diagnostic.code === 'solve.varConflict')
    expect(problem?.message).toBe(`Switch: ${message}`)
    expect(problem?.anchor?.port?.node).toBe('c')
  })

  it('names a downstream constraint instead of a variable id', () => {
    const img = source(image)
    const passthrough = named('Switch', [{ ...input('in_internal', T('secret')), displayName: 'image' }, { ...output('out_internal', T('secret')), displayName: 'image' }])
    const target = sink(latent)
    const def = defOf({
      nodes: { a: { type: img.type }, b: { type: passthrough.type }, c: { type: target.type } },
      links: { l0: { from: ['a', 'source_internal'], to: ['b', 'in_internal'] }, l1: { from: ['b', 'out_internal'], to: ['c', 'target_internal'] } },
    })
    const problem = solveGraphTypes(def, (type) => type === img.type ? img : type === passthrough.type ? passthrough : target).diagnostics.find((diagnostic) => diagnostic.code === 'solve.varConflict')
    expect(problem?.message).toBe('Switch: image receives an image, but its output feeds samples of Decode, which needs latent data.')
    expect(problem?.anchor?.port).toEqual({ node: 'b', port: 'in_internal' })
  })

  it.each([
    [image, latent, 'source needs an image, but Load image sends latent data.', 'source is set to image, but Load image sends latent data.'],
    [{ kind: 'concrete', name: 'other-pack.SEGS' }, { kind: 'concrete', name: 'seg-pack.SEGS' }, 'Expected SEGS from other-pack; got SEGS from seg-pack.', 'Expected SEGS from other-pack; got SEGS from seg-pack.'],
  ] as const)('names the selected type %j rather than the stored variant key', (selected, incoming, errorMessage, warningMessage) => {
    const target = named('Choose model', [{ kind: 'typeChoice', id: 'target_internal', displayName: 'source', required: true, rows: [], variants: [{ key: 'private_variant', type: selected, rows: [] }] }])
    for (const native of [false, true]) {
      const diagnostics = pair(source(incoming), target, { dynamic: { target_internal: { selected: 'private_variant' } } }, native).diagnostics
      expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(native ? ['solve.linkMismatch'] : ['solve.linkMismatch', 'solve.slot.staleSpecialization'])
      expect(diagnostics[0]).toMatchObject({ severity: native ? 'error' : 'warning', message: `Choose model: ${errorMessage}` })
      if (!native) expect(diagnostics[1]?.message).toBe(`Choose model: ${warningMessage}`)
      for (const diagnostic of diagnostics) expect(diagnostic.data).toMatchObject({ sourceNode: 'producer_internal', sourcePort: 'source_internal' })
    }
  })
})

// ---------------------------------------------------------------------------
// Atom-vs-atom edges
// ---------------------------------------------------------------------------

describe('positional tuple types', () => {
  it.each([2, -3])('rejects out-of-range tuple index %s', (index) => {
    const source = schemaOf('Product', [output('out', { kind: 'tuple', elements: [{ kind: 'concrete', name: 'IMAGE' }, { kind: 'concrete', name: 'LATENT' }] })])
    const def = defOf({ nodes: { source: { type: source.type }, get: { type: tupleGet.type, values: { index } } }, links: { value: { from: ['source', 'out'], to: ['get', 'tuple'] } } })
    expect(solveGraphTypes(def, (type) => type === source.type ? source : tupleGet).diagnostics.some((diagnostic) => diagnostic.code === 'solve.tupleProjection')).toBe(true)
  })

  it('rejects connected and noninteger selectors while allowing the declared default', () => {
    for (const index of [true, 1.5, null]) {
      expect(elaborateInterface(tupleGet, { values: { index } }).diagnostics.some((diagnostic) => diagnostic.code === 'elab.tuple.literalIndex')).toBe(true)
    }
    expect(elaborateInterface(tupleGet, { values: {} }).diagnostics).toEqual([])
    expect(elaborateInterface(tupleGet, { values: {} }, { isInputConnected: (port) => port === 'index', isOutputConnected: () => false }).diagnostics.some((diagnostic) => diagnostic.code === 'elab.tuple.literalIndex')).toBe(true)
  })
})

describe('concrete and union edges', () => {
  it('admits text and integer lists at a text field without admitting float lists', () => {
    const parsed = parseDinksterSchema('Indexes', { body: [{
      kind: 'input', id: 'indexes', type: { kind: 'concrete', types: ['STRING'] },
      default: '0, 2', widget: { type: 'STRING', multiline: false }, acceptsList: 'INT',
    }] })
    expect(parsed.diagnostics).toEqual([])
    const sink = parsed.schema!
    const string: TypeExpr = { kind: 'concrete', name: 'STRING' }
    const integer: TypeExpr = { kind: 'list', element: { kind: 'concrete', name: 'INT' } }
    const float: TypeExpr = { kind: 'list', element: { kind: 'concrete', name: 'FLOAT' } }
    for (const [type, accepted] of [[string, true], [integer, true], [float, false]] as const) {
      const source = schemaOf('Source', [output('out', type)])
      const result = solveGraphTypes(defOf({
        nodes: { source: { type: source.type }, sink: { type: sink.type } },
        links: { wire: { from: ['source', 'out'], to: ['sink', 'indexes'] } },
      }), (name) => name === source.type ? source : sink)
      expect(result.linkVerdicts.get('wire' as never) === 'ok').toBe(accepted)
      if (accepted) expect(result.diagnostics).toEqual([])
      else expect(result.diagnostics.some((item) => item.code === 'solve.linkMismatch')).toBe(true)
    }
  })

  it('keeps a generic list relay distinct from a list-accepting consumer element', () => {
    const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
    const relay = schemaOf('Relay', [input('in', T('T')), output('out', T('T'))])
    const whole = schemaOf('Whole', [{ ...input('in', T('T')), acceptsList: true as const }, output('out', T('T'))])
    const anyList = schemaOf('AnyList', [input('in', { kind: 'list', element: { kind: 'wildcard' } })])
    const localResolve: SchemaResolver = (type) => type === relay.type ? relay : type === whole.type ? whole
      : type === anyList.type ? anyList : resolve(type)
    for (const reverse of [false, true]) {
      const links: Record<string, { from: [string, string]; to: [string, string] }> = {
        incoming: { from: ['source', 'out'], to: ['relay', 'in'] },
        outgoing: { from: ['relay', 'out'], to: ['sink', 'in'] },
        listOnly: { from: ['relay', 'out'], to: ['listOnly', 'in'] },
      }
      const result = solveGraphTypes(defOf({
        nodes: { source: { type: 'ListImageSrc' }, relay: { type: relay.type }, sink: { type: whole.type }, listOnly: { type: anyList.type } },
        links: reverse ? Object.fromEntries(Object.entries(links).reverse()) : links,
      }), localResolve)
      expect(result.diagnostics).toEqual([])
      expect(result.linkVerdicts.get('outgoing' as never)).toBe('ok')
      expect(result.portTypeOf(asNodeId('relay'), 'output', 'out')).toEqual({ kind: 'list', element: image })
      expect(result.portTypeOf(asNodeId('sink'), 'output', 'out')).toEqual(image)
    }
  })

  it.each(['link', 'net', 'projected'] as const)(
    'admits whole lists only at opted-in inputs through a %s',
    (route) => {
      const whole = schemaOf('Whole', [
        { ...input('in', T('T')), acceptsList: true as const },
        output('out', T('T')),
      ])
      const def = defOf({
        nodes: { source: { type: 'ListImageSrc' }, sink: { type: 'Whole' } },
        ...(route === 'link'
          ? { links: { edge: { from: ['source', 'out'], to: ['sink', 'in'] } } }
          : {}),
        ...(route === 'net'
          ? {
              nets: {
                edge: { source: ['source', 'out'], sinks: [['sink', 'in']] },
              },
            }
          : {}),
      })
      const result = solveGraphTypes(
        def,
        (type) => (type === 'Whole' ? whole : resolve(type)),
        {
          ...(route === 'projected'
            ? {
                projectedInputs: [
                  {
                    type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } as TypeExpr,
                    to: { node: asNodeId('sink'), port: asPortId('in') },
                    label: 'parent list',
                  },
                ],
              }
            : {}),
        },
      )
      expect(result.diagnostics).toEqual([])
      expect(result.portTypeOf(asNodeId('sink'), 'output', 'out')).toEqual({
        kind: 'concrete',
        name: 'IMAGE',
      })
      const ordinary = solveGraphTypes(
        defOf({
          nodes: {
            source: { type: 'ListImageSrc' },
            sink: { type: 'ImageSink' },
          },
          links: { edge: { from: ['source', 'out'], to: ['sink', 'in'] } },
        }),
        resolve,
      )
      expect(ordinary.linkVerdicts.get('edge' as never)).toBe('mismatch')
    },
  )

  it.each([
    ['a type variable', T('T')],
    ['IMAGE', { kind: 'concrete', name: 'IMAGE' } as TypeExpr],
  ])('admits a list into a subgraph input only when every inner input it feeds accepts lists (%s)', (_, type) => {
    // Shaped like a joining node: one value or a list in, a list out.
    const whole = schemaOf('Whole', [
      { ...input('in', type), acceptsList: true as const },
      output('out', { kind: 'list', element: type }),
    ])
    const listSink = schemaOf('ListSink', [input('in', { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } })])
    const resolveInner: SchemaResolver = (name) => (name === 'Whole' ? whole : name === 'ListSink' ? listSink : schemas[name])
    for (const alsoSingle of [false, true]) {
      const innerDef = {
        id: 'gsub',
        name: 'wrap',
        nodes: {
          whole: { id: 'whole', type: 'Whole', values: {} },
          single: { id: 'single', type: 'ImageSink', values: {} },
        },
        links: {},
        nets: {},
        reroutes: {},
        boundary: {
          body: [
            {
              kind: 'input',
              id: 'in',
              binds: { kind: 'port', node: 'whole', port: 'in' },
              ...(alsoSingle ? { alsoBinds: [{ kind: 'port', node: 'single', port: 'in' }] } : {}),
            },
            { kind: 'output', id: 'out', binds: { kind: 'port', node: 'whole', port: 'out' } },
          ],
        },
        nextOrdinal: 1,
      } as unknown as GraphDef
      const derived = deriveBoundarySchema(innerDef, resolveInner).schema!
      const result = solveGraphTypes(
        defOf({
          nodes: { source: { type: 'ListImageSrc' }, sub: { type: derived.type }, sink: { type: 'ListSink' } },
          links: {
            edge: { from: ['source', 'out'], to: ['sub', 'in'] },
            joined: { from: ['sub', 'out'], to: ['sink', 'in'] },
          },
        }),
        (name) => (name === derived.type ? derived : resolveInner(name)),
      )
      expect(result.linkVerdicts.get('edge' as never)).toBe(alsoSingle ? 'mismatch' : 'ok')
      expect(result.diagnostics.length > 0).toBe(alsoSingle)
    }
  })

  it('does not admit a nested or differently typed list into an opted-in concrete input', () => {
    const integer: TypeExpr = { kind: 'concrete', name: 'INT' }
    const whole = schemaOf('Whole', [
      { ...input('in', integer), acceptsList: true as const },
    ])
    for (const type of [
      integer,
      { kind: 'list', element: integer },
      { kind: 'list', element: { kind: 'list', element: integer } },
      { kind: 'list', element: { kind: 'concrete', name: 'STRING' } },
    ] as TypeExpr[]) {
      const source = schemaOf('Source', [output('out', type)])
      const result = solveGraphTypes(
        defOf({
          nodes: { source: { type: 'Source' }, sink: { type: 'Whole' } },
          links: { edge: { from: ['source', 'out'], to: ['sink', 'in'] } },
        }),
        (name) => (name === 'Source' ? source : whole),
      )
      expect(result.linkVerdicts.get('edge' as never)).toBe(
        type === integer || (type.kind === 'list' && type.element === integer)
          ? 'ok'
          : 'mismatch',
      )
    }
  })

  it('overlapping atom sets are ok; disjoint ones are mismatches with a diagnostic', () => {
    const def = defOf({
      nodes: { img: { type: 'ImageSrc' }, okSink: { type: 'ImageSink' }, badSink: { type: 'LatentSink' } },
      links: {
        l0: { from: ['img', 'out'], to: ['okSink', 'in'] },
        l1: { from: ['img', 'out'], to: ['badSink', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.linkVerdicts.get('l1' as never)).toBe('mismatch')
    const mismatch = s.diagnostics.find((d) => d.code === 'solve.linkMismatch')
    expect(mismatch?.severity).toBe('warning')
    expect(mismatch?.anchor?.link).toBe('l1')
  })

  it('an IMAGE output does not bridge to a prefixed input', () => {
    const def = defOf({
      nodes: { src: { type: 'DinksterImageSrc' }, sink: { type: 'ComfyImageSink' } },
      links: { l0: { from: ['src', 'out'], to: ['sink', 'in'] } },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('mismatch')
    expect(s.diagnostics.map((d) => d.code)).toEqual(['solve.linkMismatch'])
  })

  it('a union producer feeds different atoms simultaneously without collapsing', () => {
    const def = defOf({
      nodes: { src: { type: 'EitherSrc' }, a: { type: 'ImageSink' }, b: { type: 'LatentSink' } },
      links: {
        l0: { from: ['src', 'out'], to: ['a', 'in'] },
        l1: { from: ['src', 'out'], to: ['b', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.linkVerdicts.get('l1' as never)).toBe('ok')
    expect(s.diagnostics).toEqual([])
    // The union is rendered as declared, not narrowed by its consumers.
    expect(s.portTypeOf(n('src'), 'output', 'out')).toEqual({ kind: 'union', names: ['IMAGE', 'LATENT'] })
  })

  it('wildcards impose no constraint in either direction', () => {
    const def = defOf({
      nodes: { any: { type: 'AnySrc' }, sink: { type: 'ImageSink' }, img: { type: 'ImageSrc' }, anySink: { type: 'AnySink' } },
      links: {
        l0: { from: ['any', 'out'], to: ['sink', 'in'] },
        l1: { from: ['img', 'out'], to: ['anySink', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.linkVerdicts.get('l1' as never)).toBe('ok')
    expect(s.diagnostics).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// MatchType variables
// ---------------------------------------------------------------------------

describe('MatchType resolution', () => {
  it('projects an occurrence input into every same-template pin and reverts when absent', () => {
    const def = defOf({ nodes: { sw: { type: 'Switch' } } })
    const solveOccurrence = (name?: string) => solveGraphTypes(def, resolve, name === undefined ? {} : {
      projectedInputs: [{
        type: { kind: 'concrete', name },
        to: { node: n('sw'), port: asPortId('in') },
        label: 'parent input',
      }],
    })

    const image = solveOccurrence('IMAGE')
    expect(image.portTypeOf(n('sw'), 'input', 'in')).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(image.portTypeOf(n('sw'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(image.diagnostics).toEqual([])

    const latent = solveOccurrence('LATENT')
    expect(latent.portTypeOf(n('sw'), 'input', 'in')).toEqual({ kind: 'concrete', name: 'LATENT' })
    expect(latent.portTypeOf(n('sw'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'LATENT' })

    const disconnected = solveOccurrence()
    expect(disconnected.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'unconstrained' })
    expect(disconnected.portTypeOf(n('sw'), 'input', 'in')).toEqual(T('T'))
    expect(disconnected.portTypeOf(n('sw'), 'output', 'out')).toEqual(T('T'))
  })

  it('keeps an unresolved projected producer variable unconstrained', () => {
    const def = defOf({ nodes: { sw: { type: 'Switch' } } })
    const solved = solveGraphTypes(def, resolve, {
      projectedInputs: [{
        type: T('upstream'),
        to: { node: n('sw'), port: asPortId('in') },
      }],
    })
    expect(solved.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'unconstrained' })
    expect(solved.portTypeOf(n('sw'), 'input', 'in')).toEqual(T('T'))
    expect(solved.portTypeOf(n('sw'), 'output', 'out')).toEqual(T('T'))
    expect(solved.diagnostics).toEqual([])
  })

  it('preserves one projected producer variable across multiple destination classes', () => {
    const def = defOf({
      nodes: {
        first: { type: 'Switch' },
        second: { type: 'Switch' },
        image: { type: 'ImageSink' },
      },
      links: { constrain: { from: ['first', 'out'], to: ['image', 'in'] } },
    })
    const shared = Symbol('upstream node')
    const project = (node: string, variableSource: symbol) => ({
      type: T('upstream'),
      to: { node: n(node), port: asPortId('in') },
      variableSource,
    })

    const solved = solveGraphTypes(def, resolve, {
      projectedInputs: [project('first', shared), project('second', shared)],
    })
    expect(solved.resolutionOf(n('first'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(solved.resolutionOf(n('second'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(solved.portTypeOf(n('second'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(solved.diagnostics).toEqual([])

    const independent = solveGraphTypes(def, resolve, {
      projectedInputs: [project('first', Symbol('first producer')), project('second', Symbol('second producer'))],
    })
    expect(independent.resolutionOf(n('first'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(independent.resolutionOf(n('second'), 'T')).toEqual({ kind: 'unconstrained' })
  })

  it('reports conflicts shared through one projected producer variable', () => {
    const def = defOf({
      nodes: {
        first: { type: 'Switch' },
        second: { type: 'Switch' },
        image: { type: 'ImageSink' },
        latent: { type: 'LatentSink' },
      },
      links: {
        image: { from: ['first', 'out'], to: ['image', 'in'] },
        latent: { from: ['second', 'out'], to: ['latent', 'in'] },
      },
    })
    const shared = Symbol('upstream node')
    const solved = solveGraphTypes(def, resolve, {
      projectedInputs: [
        { type: T('upstream'), to: { node: n('first'), port: asPortId('in') }, label: 'parent first', variableSource: shared },
        { type: T('upstream'), to: { node: n('second'), port: asPortId('in') }, label: 'parent second', variableSource: shared },
      ],
    })

    expect(solved.resolutionOf(n('first'), 'T')).toEqual({ kind: 'conflict' })
    expect(solved.resolutionOf(n('second'), 'T')).toEqual({ kind: 'conflict' })
    expect(solved.linkVerdicts.get('image' as never)).toBe('mismatch')
    expect(solved.linkVerdicts.get('latent' as never)).toBe('mismatch')
    expect(solved.diagnostics).toHaveLength(1)
    expect(solved.diagnostics[0]).toEqual(expect.objectContaining({ code: 'solve.varConflict' }))
    expect(new Set(solved.diagnostics[0]!.data?.edges as string[])).toEqual(new Set([
      "link 'image'",
      "link 'latent'",
      'parent first',
      'parent second',
    ]))
  })

  it('anchors projected variable conflicts to the real target without claiming link verdicts', () => {
    const target = schemaOf('LatentVariable', [
      input('in', T('target', ['LATENT'])),
      output('out', T('target', ['LATENT'])),
    ])
    const def = defOf({ nodes: { target: { type: target.type } } })
    const to = { node: n('target'), port: asPortId('in') }
    const solved = solveGraphTypes(def, (type) => type === target.type ? target : resolve(type), {
      projectedInputs: [{ type: T('upstream', ['IMAGE']), to, label: 'parent input' }],
    })
    expect(solved.resolutionOf(n('target'), 'target')).toEqual({ kind: 'conflict' })
    expect(solved.diagnostics).toEqual([
      expect.objectContaining({
        code: 'solve.varConflict',
        message: 'LatentVariable: in needs latent data, but the outer input sends an image.',
        anchor: { port: to },
        data: { edges: ['parent input'], nodeMessage: 'in needs latent data, but the outer input sends an image.',
          nodeMessageParts: [{ kind: 'input', text: 'in' }, ' needs latent data, but the outer input sends an image.'] },
      }),
    ])
    expect(solved.diagnostics[0]!.message).not.toContain('links are marked')
    expect(solved.linkVerdicts.size).toBe(0)
    expect(solved.netSinkVerdicts.size).toBe(0)
  })

  it('a concrete edge resolves the variable; ports sharing the template follow', () => {
    const def = defOf({
      nodes: { img: { type: 'ImageSrc' }, sw: { type: 'Switch' } },
      links: { l0: { from: ['img', 'out'], to: ['sw', 'in'] } },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    // The OUTPUT display type follows the input's resolution - same variable.
    expect(s.portTypeOf(n('sw'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(s.diagnostics).toEqual([])
  })

  it('a union edge leaves the variable ambiguous, rendered as the remaining union', () => {
    const def = defOf({
      nodes: { src: { type: 'EitherSrc' }, sw: { type: 'Switch' } },
      links: { l0: { from: ['src', 'out'], to: ['sw', 'in'] } },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'ambiguous', names: ['IMAGE', 'LATENT'] })
    expect(s.portTypeOf(n('sw'), 'output', 'out')).toEqual({ kind: 'union', names: ['IMAGE', 'LATENT'] })
  })

  it('conflicting edges mark EVERY contributing edge and diagnose once', () => {
    const def = defOf({
      nodes: { img: { type: 'ImageSrc' }, sw: { type: 'Switch' }, lat: { type: 'LatentSink' } },
      links: {
        l0: { from: ['img', 'out'], to: ['sw', 'in'] },
        l1: { from: ['sw', 'out'], to: ['lat', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'conflict' })
    expect(s.linkVerdicts.get('l0' as never)).toBe('mismatch')
    expect(s.linkVerdicts.get('l1' as never)).toBe('mismatch')
    expect(s.diagnostics.filter((d) => d.code === 'solve.varConflict')).toHaveLength(1)
    // Conflict never rewrites the declared port type.
    expect(s.portTypeOf(n('sw'), 'input', 'in')).toEqual(T('T'))
  })

  it('allowedTypes seed the domain: out-of-domain edges conflict, narrowing edges resolve', () => {
    const bad = defOf({
      nodes: { mask: { type: 'ImageSrc' }, p: { type: 'Pickle' } },
      links: { l0: { from: ['mask', 'out'], to: ['p', 'in'] } },
    })
    // IMAGE is inside the allowed domain -> resolved.
    expect(solveGraphTypes(bad, resolve).resolutionOf(n('p'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })

    const maskSrc = schemaOf('MaskSrc', [output('out', { kind: 'concrete', name: 'MASK' })])
    const outOfDomain = defOf({
      nodes: { m: { type: 'MaskSrc' }, p: { type: 'Pickle' } },
      links: { l0: { from: ['m', 'out'], to: ['p', 'in'] } },
    })
    const s = solveGraphTypes(outOfDomain, (t) => (t === 'MaskSrc' ? maskSrc : schemas[t]))
    expect(s.resolutionOf(n('p'), 'T')).toEqual({ kind: 'conflict' })
    expect(s.linkVerdicts.get('l0' as never)).toBe('mismatch')
  })

  it('an unconnected variable is unconstrained even with allowedTypes declared', () => {
    const def = defOf({ nodes: { p: { type: 'Pickle' } } })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('p'), 'T')).toEqual({ kind: 'unconstrained' })
    expect(s.portTypeOf(n('p'), 'input', 'in')).toEqual(T('T', ['IMAGE', 'LATENT']))
  })

  it('no permanent wildcard capture: a wildcard edge neither resolves nor blocks resolution', () => {
    // Wildcard feeds T's input; a concrete IMAGE consumer hangs off T's
    // output. The wildcard must not capture T (else the IMAGE edge could
    // never resolve it) and must not block the concrete edge from doing so.
    const def = defOf({
      nodes: { any: { type: 'AnySrc' }, sw: { type: 'Switch' }, sink: { type: 'ImageSink' } },
      links: {
        l0: { from: ['any', 'out'], to: ['sw', 'in'] },
        l1: { from: ['sw', 'out'], to: ['sink', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.linkVerdicts.get('l1' as never)).toBe('ok')
    expect(s.diagnostics).toEqual([])
  })

  it('var-var edges merge classes: resolution flows through a generic chain', () => {
    const def = defOf({
      nodes: { img: { type: 'ImageSrc' }, a: { type: 'Switch' }, b: { type: 'Switch' } },
      links: {
        l0: { from: ['img', 'out'], to: ['a', 'in'] },
        l1: { from: ['a', 'out'], to: ['b', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('b'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(s.portTypeOf(n('b'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'IMAGE' })
  })

  it('variables freshen per node occurrence: two instances of one schema resolve independently', () => {
    const def = defOf({
      nodes: { img: { type: 'ImageSrc' }, lat: { type: 'LatentSrc' }, a: { type: 'Switch' }, b: { type: 'Switch' } },
      links: {
        l0: { from: ['img', 'out'], to: ['a', 'in'] },
        l1: { from: ['lat', 'out'], to: ['b', 'in'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('a'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(s.resolutionOf(n('b'), 'T')).toEqual({ kind: 'resolved', name: 'LATENT' })
    expect(s.diagnostics).toEqual([])
  })

  it.each([1, 2])('two instances of one subgraph resolve independently through %i boundaries', (depth) => {
    const innerDef = {
      id: 'gsub',
      name: 'wrap',
      nodes: {
        sw: { id: 'sw', type: 'Switch', values: {} },
        other: { id: 'other', type: 'Switch', values: {} },
      },
      links: {},
      nets: {},
      reroutes: {},
      boundary: {
        body: [
          { kind: 'input', id: 'in', binds: { kind: 'port', node: 'sw', port: 'in' } },
          { kind: 'output', id: 'out', binds: { kind: 'port', node: 'sw', port: 'out' } },
          { kind: 'input', id: 'otherIn', binds: { kind: 'port', node: 'other', port: 'in' } },
          { kind: 'output', id: 'otherOut', binds: { kind: 'port', node: 'other', port: 'out' } },
        ],
      },
      nextOrdinal: 1,
    } as unknown as GraphDef
    const derived = deriveBoundarySchema(innerDef, resolve).schema!
    const outerDef = {
      ...innerDef,
      id: 'gouter',
      nodes: { detail: { id: 'detail', type: derived.type, values: {} } },
      boundary: { body: [
        { kind: 'input', id: 'source', binds: { kind: 'port', node: 'detail', port: 'in' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'detail', port: 'out' } },
        { kind: 'input', id: 'companion', binds: { kind: 'port', node: 'detail', port: 'otherIn' } },
        { kind: 'output', id: 'companionResult', binds: { kind: 'port', node: 'detail', port: 'otherOut' } },
      ] },
    } as unknown as GraphDef
    const outer = deriveBoundarySchema(outerDef, (type) => type === derived.type ? derived : resolve(type)).schema!
    const shown = depth === 1 ? derived : outer
    const inputId = depth === 1 ? 'in' : 'source'
    const outputId = depth === 1 ? 'out' : 'result'
    const otherInputId = depth === 1 ? 'otherIn' : 'companion'
    const otherOutputId = depth === 1 ? 'otherOut' : 'companionResult'
    const resolveWith: SchemaResolver = (type) => type === shown.type ? shown : resolve(type)

    const def = defOf({
      nodes: {
        img: { type: 'ImageSrc' },
        lat: { type: 'LatentSrc' },
        i1: { type: shown.type },
        i2: { type: shown.type },
      },
      links: {
        l0: { from: ['img', 'out'], to: ['i1', inputId] },
        l1: { from: ['lat', 'out'], to: ['i2', inputId] },
        l2: { from: ['lat', 'out'], to: ['i1', otherInputId] },
        l3: { from: ['img', 'out'], to: ['i2', otherInputId] },
      },
    })
    const s = solveGraphTypes(def, resolveWith)
    // Each instance's boundary output follows ITS variable, not the sibling's.
    expect(s.portTypeOf(n('i1'), 'input', inputId)).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(s.portTypeOf(n('i2'), 'input', inputId)).toEqual({ kind: 'concrete', name: 'LATENT' })
    expect(s.portTypeOf(n('i1'), 'output', outputId)).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(s.portTypeOf(n('i2'), 'output', outputId)).toEqual({ kind: 'concrete', name: 'LATENT' })
    expect(s.portTypeOf(n('i1'), 'input', otherInputId)).toEqual({ kind: 'concrete', name: 'LATENT' })
    expect(s.portTypeOf(n('i2'), 'input', otherInputId)).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(s.portTypeOf(n('i1'), 'output', otherOutputId)).toEqual({ kind: 'concrete', name: 'LATENT' })
    expect(s.portTypeOf(n('i2'), 'output', otherOutputId)).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(s.diagnostics).toEqual([])
  })

  it.each([1, 2])('keeps independent member types through %i renamed boundaries and separate instances', (depth) => {
    const members = schemaOf('Members', [group('items', 'item', { member: [input('value', T('T')), output('result', T('T'))] }, {
      independentTypes: true, grows: 'button', minMembers: 0,
    })])
    const inner = {
      ...defOf({ nodes: { inner: { type: members.type } } }), id: 'detail',
      boundary: { body: [{ kind: 'input', id: 'rows', binds: { kind: 'construct', node: 'inner', port: 'items' } }] },
    } as unknown as GraphDef
    const first = deriveBoundarySchema(inner, () => members).schema!
    const outer = {
      ...defOf({ nodes: { detail: { type: first.type } } }), id: 'portrait',
      boundary: { body: [{ kind: 'input', id: 'payload', binds: { kind: 'construct', node: 'detail', port: 'rows' } }] },
    } as unknown as GraphDef
    const second = deriveBoundarySchema(outer, () => first).schema!
    const shown = depth === 1 ? first : second
    const prefix = depth === 1 ? 'rows' : 'payload'
    const def = defOf({
      nodes: {
        image: { type: 'ImageSrc' }, latent: { type: 'LatentSrc' },
        first: { type: shown.type, dynamic: { [prefix]: { members: ['item0', 'item1'] } } },
        second: { type: shown.type, dynamic: { [prefix]: { members: ['item0', 'item1'] } } },
      },
      links: {
        l0: { from: ['image', 'out'], to: ['first', `${prefix}.item0.value`] },
        l1: { from: ['latent', 'out'], to: ['first', `${prefix}.item1.value`] },
        l2: { from: ['latent', 'out'], to: ['second', `${prefix}.item0.value`] },
        l3: { from: ['image', 'out'], to: ['second', `${prefix}.item1.value`] },
      },
    })
    const before = structuredClone(def)
    const solved = solveGraphTypes(def, (type) => type === shown.type ? shown : resolve(type))
    for (const [owner, member, name] of [
      ['first', 'item0', 'IMAGE'], ['first', 'item1', 'LATENT'],
      ['second', 'item0', 'LATENT'], ['second', 'item1', 'IMAGE'],
    ]) {
      expect(solved.portTypeOf(n(owner!), 'input', `${prefix}.${member}.value`)).toEqual({ kind: 'concrete', name })
      expect(solved.portTypeOf(n(owner!), 'output', `${prefix}.${member}.result`)).toEqual({ kind: 'concrete', name })
    }
    expect(solved.diagnostics).toEqual([])
    expect(def).toEqual(before)
  })

  it('group members all constrain the shared template: mixed feeds conflict', () => {
    const def = defOf({
      nodes: {
        img: { type: 'ImageSrc' },
        lat: { type: 'LatentSrc' },
        g: { type: 'VarGrower', dynamic: { inputs: { members: ['input0', 'input1'] } } },
      },
      links: {
        l0: { from: ['img', 'out'], to: ['g', 'inputs.input0'] },
        l1: { from: ['lat', 'out'], to: ['g', 'inputs.input1'] },
      },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('g'), 'T')).toEqual({ kind: 'conflict' })
    expect(s.linkVerdicts.get('l0' as never)).toBe('mismatch')
    expect(s.linkVerdicts.get('l1' as never)).toBe('mismatch')

    const consistent = defOf({
      nodes: {
        img: { type: 'ImageSrc' },
        img2: { type: 'ImageSrc' },
        g: { type: 'VarGrower', dynamic: { inputs: { members: ['input0', 'input1'] } } },
      },
      links: {
        l0: { from: ['img', 'out'], to: ['g', 'inputs.input0'] },
        l1: { from: ['img2', 'out'], to: ['g', 'inputs.input1'] },
      },
    })
    const ok = solveGraphTypes(consistent, resolve)
    expect(ok.resolutionOf(n('g'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(ok.portTypeOf(n('g'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'IMAGE' })
  })

  it('a widget output constrains a group member and its shared output', () => {
    const def = defOf({
      nodes: {
        widget: { type: 'FloatWidget' },
        list: { type: 'VarGrower', dynamic: { inputs: { members: ['input0'] } } },
      },
      links: {
        l0: { from: { widgetTap: ['widget', 'value'] }, to: ['list', 'inputs.input0'] },
      },
    })
    const solved = solveGraphTypes(def, resolve)
    expect(solved.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(solved.resolutionOf(n('list'), 'T')).toEqual({ kind: 'resolved', name: 'FLOAT' })
    expect(solved.portTypeOf(n('list'), 'input', 'inputs.input0')).toEqual({ kind: 'concrete', name: 'FLOAT' })
    expect(solved.portTypeOf(n('list'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'FLOAT' })
    expect(solved.diagnostics).toEqual([])
  })

  it('list variables of a group member join the same-template outputs', () => {
    const def = defOf({
      nodes: {
        src: { type: 'ListImageSrc' },
        grow: { type: 'ListVarGrower', dynamic: { inputs: { members: ['input0'] } } },
      },
      links: { l0: { from: ['src', 'out'], to: ['grow', 'inputs.input0'] } },
    })
    const solved = solveGraphTypes(def, resolve)
    expect(solved.resolutionOf(n('grow'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(solved.portTypeOf(n('grow'), 'input', 'inputs.input0')).toEqual({
      kind: 'list', element: { kind: 'concrete', name: 'IMAGE' },
    })
    expect(solved.portTypeOf(n('grow'), 'output', 'out')).toEqual({
      kind: 'list', element: { kind: 'concrete', name: 'IMAGE' },
    })
    expect(solved.diagnostics).toEqual([])
  })

  it('solves through a nested group member by its flattened id', () => {
    // The outer group's member holds an inner group whose value shares the
    // node's MatchType template. The solver must find the port by its full
    // flattened id and constrain the template through it.
    const withNested: SchemaResolver = (t) =>
      t === 'NestedGrower'
        ? schemaOf('NestedGrower', [
            group('inputs', 'item', { member: [group('sub', 'g', { value: input('item', T('T')) })] }, { minMembers: 1 }),
            output('out', T('T')),
          ])
        : schemas[t]
    const def = defOf({
      nodes: {
        img: { type: 'ImageSrc' },
        g: {
          type: 'NestedGrower',
          dynamic: {
            inputs: { members: ['item0'] },
            'inputs.item0.sub': { members: ['g0'] },
          },
        },
      },
      links: { l0: { from: ['img', 'out'], to: ['g', 'inputs.item0.sub.g0'] } },
    })
    const s = solveGraphTypes(def, withNested)
    expect(s.linkVerdicts.get('l0' as never)).toBe('ok')
    expect(s.resolutionOf(n('g'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(s.portTypeOf(n('g'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(s.diagnostics).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Reroutes and nets
// ---------------------------------------------------------------------------

describe('edges through structure', () => {
  it('reroute chains constrain through to the real producer', () => {
    const def = defOf({
      nodes: { img: { type: 'ImageSrc' }, sw: { type: 'Switch' } },
      links: {
        l0: { from: ['img', 'out'], to: { reroute: 'r0' } },
        l1: { from: { reroute: 'r0' }, to: ['sw', 'in'] },
      },
      reroutes: ['r0'],
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    // The consumer-delivering hop carries the verdict; the structural feed has none.
    expect(s.linkVerdicts.get('l1' as never)).toBe('ok')
    expect(s.linkVerdicts.has('l0' as never)).toBe(false)
  })

  it('undriven reroutes constrain nothing', () => {
    const def = defOf({
      nodes: { sw: { type: 'Switch' } },
      links: {
        l0: { from: { reroute: 'r0' }, to: ['sw', 'in'] },
      },
      reroutes: ['r0'],
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.resolutionOf(n('sw'), 'T')).toEqual({ kind: 'unconstrained' })
    expect(s.linkVerdicts.has('l0' as never)).toBe(false)
  })

  it('named-net sinks are constrained and get per-sink verdicts', () => {
    const def = defOf({
      nodes: { img: { type: 'ImageSrc' }, ok: { type: 'ImageSink' }, bad: { type: 'LatentSink' } },
      nets: { net0: { source: ['img', 'out'], sinks: [['ok', 'in'], ['bad', 'in']] } },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.netSinkVerdicts.get(netSinkKey('net0', 0))).toBe('ok')
    expect(s.netSinkVerdicts.get(netSinkKey('net0', 1))).toBe('mismatch')
  })
})

// ---------------------------------------------------------------------------
// Unknowns and the anti-oscillation invariant
// ---------------------------------------------------------------------------

describe('unknown endpoints', () => {
  it('an unresolvable node type yields unknown verdicts, not mismatches', () => {
    const def = defOf({
      nodes: { ghost: { type: 'NoSuchNode' }, sink: { type: 'ImageSink' } },
      links: { l0: { from: ['ghost', 'out'], to: ['sink', 'in'] } },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('unknown')
    expect(s.diagnostics.filter((d) => d.code === 'solve.linkMismatch')).toEqual([])
  })

  it('a link to a missing input is unknown plus an error diagnostic', () => {
    const def = defOf({
      nodes: { img: { type: 'ImageSrc' }, sw: { type: 'Switch' } },
      links: { l0: { from: ['img', 'out'], to: ['sw', 'nope'] } },
    })
    const s = solveGraphTypes(def, resolve)
    expect(s.linkVerdicts.get('l0' as never)).toBe('unknown')
    const problem = s.diagnostics.find((d) => d.code === 'solve.portMissing')
    expect(problem?.severity).toBe('error')
  })
})

// ---------------------------------------------------------------------------
// Selector branches (policy-independent conservative solving)
// ---------------------------------------------------------------------------

describe('type choice MatchType binding', () => {
  const matched = (selected: 'image' | 'mask') => ({
    type: 'MatchedSlot',
    dynamic: { source: { selected } },
  })

  it('does not let an output wire change the stored current kind', () => {
    const pass = schemaOf('Pass', [schemas.MatchedSlot!.body[0]!, output('out', T('T'))])
    const catalog = Object.assign((type: string) => type === 'Pass' ? pass : resolve(type), {
      typeAcceptance: () => ({ atoms: {}, assetDecoders: [], batchMerges: [] }),
    })
    const nodes = { pass: { type: 'Pass', dynamic: { source: { selected: 'image' } } }, sink: { type: 'ImageSink' } }
    const empty = solveGraphTypes(defOf({ nodes }), catalog)
    const wired = solveGraphTypes(defOf({ nodes, links: { wire: { from: ['pass', 'out'], to: ['sink', 'in'] } } }), catalog)
    for (const [side, port] of [['input', 'source'], ['output', 'out']] as const) {
      expect(empty.portTypeOf(n('pass'), side, port)).toEqual({ kind: 'concrete', name: 'IMAGE' })
      expect(wired.portTypeOf(n('pass'), side, port)).toEqual({ kind: 'concrete', name: 'IMAGE' })
    }
  })

  it('preserves scalar or list outputs and keeps the current kind on unplug', () => {
    const parsed = parseDinksterSchema('ShapePass', {
      schemaVersion: 2,
      nodeType: 'ShapePass',
      body: [
        {
          kind: 'typeChoice', id: 'source', required: true, typeVariable: 'T', default: 'one',
          variants: [
            { key: 'one', type: { kind: 'concrete', types: ['IMAGE'] } },
            { key: 'many', type: { kind: 'list', element: { kind: 'concrete', types: ['IMAGE'] } } },
          ],
        },
        { kind: 'output', id: 'out', type: { kind: 'variable', templateId: 'T' } },
      ],
    })
    expect(parsed.diagnostics).toEqual([])
    const listSink = schemaOf('ListSink', [input('in', { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } })])
    const localResolve: SchemaResolver = (type) => type === 'ShapePass' ? parsed.schema : type === 'ListSink' ? listSink : resolve(type)
    for (const selected of ['one', 'many'] as const) {
      const source = selected === 'one' ? 'ImageSrc' : 'ListImageSrc'
      const def = defOf({
        nodes: { src: { type: source }, pass: { type: 'ShapePass', dynamic: { source: { selected } } },
          scalar: { type: 'ImageSink' }, list: { type: 'ListSink' } },
        links: {
          incoming: { from: ['src', 'out'], to: ['pass', 'source'] },
          scalar: { from: ['pass', 'out'], to: ['scalar', 'in'] },
          list: { from: ['pass', 'out'], to: ['list', 'in'] },
        },
      })
      const solved = solveGraphTypes(def, localResolve)
      expect(solved.portTypeOf(n('pass'), 'output', 'out')).toEqual(selected === 'one'
        ? { kind: 'concrete', name: 'IMAGE' }
        : { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } })
      expect(solved.linkVerdicts.get('incoming' as never)).toBe('ok')
      expect(solved.linkVerdicts.get('scalar' as never)).toBe(selected === 'one' ? 'ok' : 'mismatch')
      expect(solved.linkVerdicts.get('list' as never)).toBe(selected === 'many' ? 'ok' : 'mismatch')
    }
    for (const dynamic of [undefined, { source: { selected: 'many' } }]) {
      const unplugged = solveGraphTypes(defOf({ nodes: { pass: { type: 'ShapePass', ...(dynamic === undefined ? {} : { dynamic }) } } }), localResolve)
      const expected = dynamic === undefined ? { kind: 'concrete', name: 'IMAGE' }
        : { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } }
      expect(unplugged.portTypeOf(n('pass'), 'input', 'source')).toEqual(expected)
      expect(unplugged.portTypeOf(n('pass'), 'output', 'out')).toEqual(expected)
    }
  })

  it.each([
    ['image', 'IMAGE'],
    ['mask', 'MASK'],
  ] as const)('binds the selected %s variant through inputs and outputs', (selected, expected) => {
    const solved = solveGraphTypes(defOf({
      nodes: { src: { type: selected === 'image' ? 'ImageSrc' : 'DinksterMaskSrc' }, matched: matched(selected) },
      links: { l0: { from: ['src', 'out'], to: ['matched', 'source'] } },
    }), resolve)
    expect(solved.resolutionOf(n('matched'), 'T')).toEqual({ kind: 'resolved', name: expected })
    expect(solved.portTypeOf(n('matched'), 'input', 'source')).toEqual({ kind: 'concrete', name: expected })
    expect(solved.portTypeOf(n('matched'), 'input', 'source.copy')).toEqual({ kind: 'concrete', name: expected })
    expect(solved.portTypeOf(n('matched'), 'output', 'out')).toEqual({ kind: 'concrete', name: expected })
    expect(solved.portTypeOf(n('matched'), 'output', 'batch')).toEqual({
      kind: 'list', element: { kind: 'concrete', name: expected },
    })
    expect(solved.portTypeOf(n('matched'), 'output', 'asset')).toEqual({
      kind: 'asset', element: { kind: 'concrete', name: expected },
    })
  })

  it('keeps the stored choice authoritative across producer changes and disconnect', () => {
    const disconnected = defOf({ nodes: { matched: matched('mask') } })
    const imageDriven = defOf({
      nodes: { src: { type: 'ImageSrc' }, matched: matched('mask') },
      links: { l0: { from: ['src', 'out'], to: ['matched', 'source'] } },
    })
    const before = JSON.stringify(imageDriven)
    for (const def of [disconnected, imageDriven]) {
      const solved = solveGraphTypes(def, resolve)
      expect(solved.resolutionOf(n('matched'), 'T')).toEqual({ kind: 'resolved', name: 'MASK' })
      expect(solved.portTypeOf(n('matched'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'MASK' })
    }
    expect(solveGraphTypes(imageDriven, resolve).inputIsInactive(n('matched'), 'source')).toBe(true)
    expect(solveGraphTypes(imageDriven, resolve).diagnostics).toEqual([])
    expect(JSON.stringify(imageDriven)).toBe(before)
  })

  it('replaces a driver without re-elaborating sockets or changing other type constraints', () => {
    for (const driver of ['link', 'net', 'projected'] as const) {
      for (const consumer of [false, true]) {
        const def = defOf({
          nodes: { src: { type: 'ImageSrc' }, matched: matched('image'),
            peer: matched('mask'), sink: { type: 'ImageSink' }, free: { type: 'Pickle' } },
          links: {
            fixed: { from: ['src', 'out'], to: ['sink', 'in'] },
            ...(driver === 'link' ? { incoming: { from: ['src', 'out'] as [string, string], to: ['matched', 'source'] as [string, string] } } : {}),
            ...(consumer ? { outgoing: { from: ['matched', 'out'] as [string, string], to: ['sink', 'in'] as [string, string] } } : {}),
            ...(consumer ? { freeOutgoing: { from: ['free', 'out'] as [string, string], to: ['sink', 'in'] as [string, string] } } : {}),
          },
          nets: driver === 'net' ? { images: { source: ['src', 'out'], sinks: [['matched', 'source']] } } : {},
        })
        const visits = { node: 0, port: 0, constraint: 0 }
        const solved = solveGraphTypes(def, resolve, {
          onWork: (kind) => visits[kind]++,
          ...(driver === 'projected' ? { projectedInputs: [{
            type: { kind: 'concrete' as const, name: 'IMAGE' }, to: { node: n('matched'), port: asPortId('source') },
          }] } : {}),
        })
        const before = { ...visits }
        expect(solved.replacementInputTypeOf(n('sink'), 'in')).toEqual({ kind: 'concrete', name: 'IMAGE' })
        expect(solved.replacementInputTypeOf(n('free'), 'in')).toEqual(
          consumer ? { kind: 'concrete', name: 'IMAGE' } : T('T', ['IMAGE', 'LATENT']))
        expect(visits.constraint).toBe(before.constraint)
        if (driver === 'projected') {
          expect(solved.replacementInputTypeOf(n('matched'), 'source')).toEqual({ kind: 'concrete', name: 'IMAGE' })
        }
        const expected = consumer ? { kind: 'concrete', name: 'IMAGE' } : T('T', ['IMAGE', 'MASK'])
        expect(solved.replacementInputTypeOf(n('matched'), 'source', true)).toEqual(expected)
        expect(solved.replacementInputTypeOf(n('peer'), 'source', true)).toEqual(T('T', ['IMAGE', 'MASK']))
        const constraints = visits.constraint
        expect(solved.replacementInputTypeOf(n('matched'), 'source', true)).toEqual(expected)
        if (driver !== 'projected') expect(solved.replacementInputTypeOf(n('matched'), 'source')).toEqual(expected)
        expect(visits.constraint).toBe(constraints)
        expect(solved.portTypeOf(n('matched'), 'input', 'source')).toEqual({ kind: 'concrete', name: 'IMAGE' })
        expect(solved.portTypeOf(n('peer'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'MASK' })
        expect(visits.node).toBe(before.node)
        expect(visits.port).toBe(before.port)
      }
    }
  })

  it('blames downstream links that conflict with the selected type', () => {
    const def = defOf({
      nodes: { matched: matched('image'), sink: { type: 'LatentSink' } },
      links: { l0: { from: ['matched', 'out'], to: ['sink', 'in'] } },
    })
    const solved = solveGraphTypes(def, resolve)
    expect(solved.resolutionOf(n('matched'), 'T')).toEqual({ kind: 'resolved', name: 'IMAGE' })
    expect(solved.portTypeOf(n('matched'), 'output', 'out')).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(solved.linkVerdicts.get('l0' as never)).toBe('mismatch')
    expect(solved.diagnostics.filter((diag) => diag.code === 'solve.linkMismatch')).toHaveLength(1)
  })

  it('binds the selected type when a matched output group has zero members', () => {
    const solved = solveGraphTypes(defOf({
      nodes: {
        matched: {
          type: 'MatchedSlotEmptyFamily',
          values: { count: 0 },
          dynamic: { source: { selected: 'mask' } },
        },
      },
    }), resolve)
    expect(solved.diagnostics).toEqual([])
    expect(solved.resolutionOf(n('matched'), 'T')).toEqual({ kind: 'resolved', name: 'MASK' })
    expect(solved.portTypeOf(n('matched'), 'input', 'source')).toEqual({ kind: 'concrete', name: 'MASK' })
    expect(solved.portTypeOf(n('matched'), 'output', 'items.item0')).toBeUndefined()
  })

  it('diagnoses an active input allowlist that rejects the stored selection', () => {
    const narrowed = schemaOf('NarrowedMatchedSlot', [
      {
        kind: 'typeChoice',
        id: 'source',
        variants: [
          { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] },
          { key: 'mask', type: { kind: 'concrete', name: 'MASK' }, rows: [input('copy', T('T', ['IMAGE']))] },
        ],
        rows: [],
        required: true,
        typeVariable: 'T',
      },
      output('out', T('T', ['IMAGE', 'MASK'])),
    ])
    const solved = solveGraphTypes(defOf({
      nodes: { src: { type: 'DinksterMaskSrc' }, matched: { type: narrowed.type, dynamic: { source: { selected: 'mask' } } } },
      links: { l0: { from: ['src', 'out'], to: ['matched', 'source'] } },
    }), (type) => type === narrowed.type ? narrowed : resolve(type))
    expect(solved.resolutionOf(n('matched'), 'T')).toEqual({ kind: 'conflict' })
    expect(solved.portTypeOf(n('matched'), 'input', 'source.copy')).toEqual({ kind: 'concrete', name: 'MASK' })
    expect(solved.diagnostics).toEqual([
      expect.objectContaining({
        code: 'solve.varConflict',
        message: 'NarrowedMatchedSlot: source is set to mask, but copy needs image.',
        anchor: { port: { node: 'matched', port: 'source' } },
        data: { edges: [], slotSelections: ['matched/source=mask'], nodeMessage: 'source is set to mask, but copy needs image.',
          nodeMessageParts: [{ kind: 'input', text: 'source', type: 'MASK' }, ' is set to mask, but ', { kind: 'input', text: 'copy', type: 'MASK' }, ' needs image.'] },
      }),
    ])
  })
})

describe('type choice specialization staleness', () => {
  const staleWarnings = (def: GraphDef) => solveGraphTypes(def, resolve).diagnostics.filter((d) => d.code === 'solve.slot.staleSpecialization')
  const slotNode = (selected: boolean) => ({ type: 'SpecializedSlot', dynamic: { model: selected ? { selected: 'image' } : {} } })

  it('warns when a direct producer is incompatible with the selected variant', () => {
    const warnings = staleWarnings(defOf({
      nodes: { src: { type: 'LatentSrc' }, slot: slotNode(true) },
      links: { l0: { from: ['src', 'out'], to: ['slot', 'model'] } },
    }))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({ severity: 'warning', anchor: { port: { node: 'slot', port: 'model' } } })
  })

  it('traces an incompatible producer through a reroute', () => {
    const warnings = staleWarnings(defOf({
      nodes: { src: { type: 'LatentSrc' }, slot: slotNode(true) },
      reroutes: ['r0'],
      links: {
        l0: { from: ['src', 'out'], to: { reroute: 'r0' } },
        l1: { from: { reroute: 'r0' }, to: ['slot', 'model'] },
      },
    }))
    expect(warnings).toHaveLength(1)
  })

  it('abstains when the producer type is wildcard', () => {
    expect(staleWarnings(defOf({
      nodes: { src: { type: 'AnySrc' }, slot: slotNode(true) },
      links: { l0: { from: ['src', 'out'], to: ['slot', 'model'] } },
    }))).toEqual([])
  })

  it('does not warn when the producer is compatible with the selected variant', () => {
    expect(staleWarnings(defOf({
      nodes: { src: { type: 'ImageSrc' }, slot: slotNode(true) },
      links: { l0: { from: ['src', 'out'], to: ['slot', 'model'] } },
    }))).toEqual([])
  })

  it('does not warn before an older document has stored its current kind', () => {
    expect(staleWarnings(defOf({
      nodes: { src: { type: 'LatentSrc' }, slot: slotNode(false) },
      links: { l0: { from: ['src', 'out'], to: ['slot', 'model'] } },
    }))).toEqual([])
  })
})

describe('a type variable fed two different types', () => {
  const INT = { kind: 'concrete', name: 'INT' } as const
  const local: Record<string, NodeSchema> = {
    Pair: schemaOf('Pair', [input('first', T('T')), input('second', T('T')), output('out', T('T'))]),
    ImagePair: schemaOf('ImagePair', [input('first', T('T', ['IMAGE'])), input('second', T('T', ['IMAGE'])), output('out', T('T', ['IMAGE']))]),
    IntSrc: schemaOf('IntSrc', [output('out', INT)]),
    IntValue: schemaOf('IntValue', [input('value', INT), { ...output('out', INT), knownValue: { input: 'value' } }]),
    PickSwitch: {
      ...schemaOf('PickSwitch', [
        input('pick', INT),
        group('branch', 'branch', { value: input('branch', T('T')) }, { minMembers: 1 }),
        output('out', T('T')),
      ]),
      selector: { input: 'pick', group: 'branch' },
    },
  }
  const solve = (def: GraphDef) => solveGraphTypes(def, (type) => local[type] ?? resolve(type))
  const conflicts = (def: GraphDef) =>
    solve(def).diagnostics
      .filter((d) => d.code === 'solve.varConflict')
      .map((d) => ({ severity: d.severity, message: d.message, node: d.data?.['node'] }))

  it('is an error on the node, naming each input and the type it brings', () => {
    const solved = solve(defOf({
      nodes: { img: { type: 'ImageSrc' }, lat: { type: 'LatentSrc' }, pair: { type: 'Pair' } },
      links: {
        l0: { from: ['img', 'out'], to: ['pair', 'first'] },
        l1: { from: ['lat', 'out'], to: ['pair', 'second'] },
      },
    }))
    expect(solved.diagnostics).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'solve.varConflict',
        message: 'Pair: The inputs must be the same type, but first is an image and second is latent data.',
        anchor: { port: { node: 'pair', port: 'second' }, link: 'l1' },
        data: { node: 'pair', edges: ["link 'l0'", "link 'l1'"], nodeMessage: 'The inputs must be the same type, but first is an image and second is latent data.',
          nodeMessageParts: ['The inputs must be the same type, but ', { kind: 'input', text: 'first' }, ' is an image and ', { kind: 'input', text: 'second' }, ' is latent data.'] },
      }),
    ])
    expect(solved.linkVerdicts.get('l0' as never)).toBe('mismatch')
    expect(solved.linkVerdicts.get('l1' as never)).toBe('mismatch')
  })

  it('follows a generic producer to the node that receives both types', () => {
    expect(conflicts(defOf({
      nodes: { img: { type: 'ImageSrc' }, lat: { type: 'LatentSrc' }, sw: { type: 'Switch' }, pair: { type: 'Pair' } },
      links: {
        l0: { from: ['img', 'out'], to: ['sw', 'in'] },
        l1: { from: ['sw', 'out'], to: ['pair', 'first'] },
        l2: { from: ['lat', 'out'], to: ['pair', 'second'] },
      },
    }))).toEqual([{ severity: 'error', message: 'Pair: The inputs must be the same type, but first is an image and second is latent data.', node: 'pair' }])
  })

  it('stays a warning when the engine would run the node', () => {
    // A downstream input that wants another type.
    expect(conflicts(defOf({
      nodes: { img: { type: 'ImageSrc' }, sw: { type: 'Switch' }, lat: { type: 'LatentSink' } },
      links: { l0: { from: ['img', 'out'], to: ['sw', 'in'] }, l1: { from: ['sw', 'out'], to: ['lat', 'in'] } },
    })).map((c) => c.severity)).toEqual(['warning'])
    // A type outside the variable's allowlist.
    expect(conflicts(defOf({
      nodes: { img: { type: 'ImageSrc' }, sw: { type: 'ComfyImageSwitch' } },
      links: { l0: { from: ['img', 'out'], to: ['sw', 'in'] } },
    })).map((c) => c.severity)).toEqual(['warning'])
    // One input outside the allowlist beside one inside it.
    expect(conflicts(defOf({
      nodes: { img: { type: 'ImageSrc' }, lat: { type: 'LatentSrc' }, pair: { type: 'ImagePair' } },
      links: { l0: { from: ['img', 'out'], to: ['pair', 'first'] }, l1: { from: ['lat', 'out'], to: ['pair', 'second'] } },
    })).map((c) => c.severity)).toEqual(['warning'])
    // One untyped generic producer feeding two nodes that each get another type.
    expect(conflicts(defOf({
      nodes: {
        img: { type: 'ImageSrc' }, lat: { type: 'LatentSrc' }, sw: { type: 'Switch' },
        a: { type: 'Pair' }, b: { type: 'Pair' },
      },
      links: {
        l0: { from: ['sw', 'out'], to: ['a', 'first'] },
        l1: { from: ['img', 'out'], to: ['a', 'second'] },
        l2: { from: ['sw', 'out'], to: ['b', 'first'] },
        l3: { from: ['lat', 'out'], to: ['b', 'second'] },
      },
    })).map((c) => c.severity)).toEqual(['warning'])
    // A union that one member of can match.
    expect(conflicts(defOf({
      nodes: { either: { type: 'EitherSrc' }, img: { type: 'ImageSrc' }, pair: { type: 'Pair' } },
      links: { l0: { from: ['either', 'out'], to: ['pair', 'first'] }, l1: { from: ['img', 'out'], to: ['pair', 'second'] } },
    }))).toEqual([])
  })

  it('counts a Switch only when its pick is a run-time value', () => {
    const switchWith = (pick: 'runtime' | 'known' | 'stored') => defOf({
      nodes: {
        img: { type: 'ImageSrc' },
        lat: { type: 'LatentSrc' },
        pick: { type: pick === 'known' ? 'IntValue' : 'IntSrc', values: { value: 1 } },
        sw: { type: 'PickSwitch', values: pick === 'stored' ? { pick: 1 } : {}, dynamic: { branch: { members: ['branch0', 'branch1'] } } },
      },
      links: {
        l0: { from: ['img', 'out'], to: ['sw', 'branch.branch0'] },
        l1: { from: ['lat', 'out'], to: ['sw', 'branch.branch1'] },
        ...(pick === 'stored' ? {} : { l2: { from: ['pick', 'out'], to: ['sw', 'pick'] } }),
      },
    })
    expect(conflicts(switchWith('runtime'))).toEqual([
      { severity: 'error', message: 'PickSwitch: The inputs must be the same type, but branch 1 is an image and branch 2 is latent data.', node: 'sw' },
    ])
    // Only the picked branch runs, so it is a warning on the Switch, in the error's words.
    for (const pick of ['known', 'stored'] as const) {
      expect(conflicts(switchWith(pick))).toEqual([
        { severity: 'warning', message: 'PickSwitch: The inputs must be the same type, but branch 1 is an image and branch 2 is latent data.', node: 'sw' },
      ])
      expect(solve(switchWith(pick)).diagnostics.find((d) => d.code === 'solve.varConflict')?.anchor?.port)
        .toEqual({ node: 'sw', port: 'branch.branch1' })
    }
  })
})
