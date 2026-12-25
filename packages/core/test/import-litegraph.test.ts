/**
 * Legacy litegraph importer tests: positional widget values map onto ID-keyed
 * values via the CURRENT schema, every mismatch surfaces as a diagnostic
 * (never a silent shift), Reroute nodes survive as first-class reroutes,
 * Set/Get pairs become named nets, and the output passes the same gates as
 * any natively-loaded document.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { compile, documentPrimitiveResolver } from '../src/compile/compile.js'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { DocumentStore } from '../src/commands/store.js'
import type { Diagnostic } from '../src/diagnostics.js'
import type { Json, JsonObject } from '../src/format/document.js'
import { boundaryItems } from '../src/format/document.js'
import { importLitegraph, importLitegraphAsync, resolveImportedAssetLiterals, resolveImportedNodePacks, type ComfyNodeUpgradeTable, type ComfyTranslation } from '../src/format/import-litegraph.js'
import { loadDocument } from '../src/format/migrate.js'
import { asConnectionId, asNodeId, isPortEndpoint } from '../src/ids.js'
import { checkDocument } from '../src/invariants.js'
import { elabInputsOf, elaborateInterface } from '../src/schema/elaborate.js'
import type { ChoiceSpec, GroupSpec, InputSpec, NodeSchema, NoteSpec, OutputSpec } from '../src/schema/model.js'
import { parseDinksterNodes, parseDinksterSchema, type DinksterNodesPayload, type DinksterWireSchema } from '../src/schema/dinkster-wire.js'
import { historicalSchemas as schemas } from './fixtures/historical-schemas.js'
import { PRIMITIVE_SCHEMAS, withPrimitives } from './fixtures/primitive-schemas.js'
import { solveGraphTypes } from '../src/schema/solve.js'
import { createReplacementRegistry } from '../src/replace/registry.js'
import { scanReplacements } from '../src/replace/scan.js'
import type { JoinReplacementRule } from '../src/replace/import-model.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (rel: string): unknown => JSON.parse(readFileSync(join(root, rel), 'utf8'))

const resolve = (type: string) => schemas.get(type)

it('preserves saved mask, video and model-merge values and wires with named or positional widgets', () => {
  const catalog = parseDinksterNodes(readJson('fixtures/dinkster-saved-widget-orders-wire2.json') as DinksterNodesPayload)
  expect(catalog.diagnostics).toEqual([])
  const hashes = readJson('fixtures/workflows/saved-widget-orders/sha256.json') as Record<string, { original: string; positional: string }>
  const installed = [...catalog.schemas.values()]
  const localResolve = (type: string) => catalog.schemas.get(type)
  const translations = installed.flatMap((schema) => (schema.replacements ?? []).map((rule) => ({ rule, schema, interfaces: installed })))
  const targets = {
    ImageCompositeMasked: 'dinkster.image.composite_images',
    ImageCompositeMaskedOriginalSize: 'dinkster.image.composite_images',
    FeatherMask: 'dinkster.image.adjust_mask',
    GrowMask: 'dinkster.image.adjust_mask',
    SaveWEBM: 'dinkster.video.save_video',
    ModelMergeBlocks: 'dinkster.models.model_merge_blocks',
    ModelMergeSD1: 'dinkster.models.model_merge_sd1',
    ModelMergeSD2: 'dinkster.models.model_merge_sd2',
    ModelMergeSDXL: 'dinkster.models.model_merge_sdxl',
    ModelMergeSD3_2B: 'dinkster.models.model_merge_sd3_2_b',
    ModelMergeAuraflow: 'dinkster.models.model_merge_auraflow',
    ModelMergeFlux1: 'dinkster.models.model_merge_flux1',
    ModelMergeSD35_Large: 'dinkster.models.model_merge_sd35_large',
    ModelMergeMochiPreview: 'dinkster.models.model_merge_mochi_preview',
    ModelMergeLTXV: 'dinkster.models.model_merge_ltxv',
    ModelMergeCosmos7B: 'dinkster.models.model_merge_cosmos7_b',
    ModelMergeCosmos14B: 'dinkster.models.model_merge_cosmos14_b',
    ModelMergeWAN2_1: 'dinkster.models.model_merge_wan2_1',
    ModelMergeCosmosPredict2_2B: 'dinkster.models.model_merge_cosmos_predict2_2_b',
    ModelMergeCosmosPredict2_14B: 'dinkster.models.model_merge_cosmos_predict2_14_b',
    ModelMergeQwenImage: 'dinkster.models.model_merge_qwen_image',
    ModelMergeKrea2: 'dinkster.models.model_merge_krea2',
    ModelMergeMOSSImage: 'dinkster.models.model_merge_moss_image',
    ModelMergeMiniMaxH3: 'dinkster.models.model_merge_minimax_h3',
  }
  for (const [fixture, target] of Object.entries(targets)) {
    const original = readFileSync(join(root, `fixtures/workflows/saved-widget-orders/${fixture}.json`))
    expect(createHash('sha256').update(original).digest('hex')).toBe(hashes[fixture]!.original)
    const saved = JSON.parse(original.toString('utf8')) as JsonObject & {
      nodes: { id: number; type: string; widgets_values_named?: Record<string, Json>; inputs: { name: string }[]; outputs: { name: string }[] }[]
      links: [number, number, number, number, number, string][]
    }
    // The reference exporter writes both forms. The untouched named map is an
    // independent oracle for the same source-generated positional stream.
    const source = saved.nodes.find((node) => node.id === 1)!.type
    const named = saved.nodes.find((node) => node.id === 1)!.widgets_values_named!
    const model = source.startsWith('ModelMerge')
    const field = (name: string) => model ? `ratios.${name.replace(/\.$/, '').replaceAll('.', '_')}`
      : source === 'ImageCompositeMasked' ? ({ x: 'at.x', y: 'at.y' }[name] ?? name)
        : source === 'GrowMask' && name === 'expand' ? 'grow'
          : source === 'SaveWEBM' ? ({ fps: 'video.fps', crf: 'format.crf' }[name] ?? name) : name
    const expected = Object.fromEntries(Object.entries(named).filter(([name]) => !['codec', 'resize_source'].includes(name)).map(([name, value]) => [field(name), value]))
    const port = (name: string) => source === 'ImageCompositeMasked'
      ? ({ destination: 'background', source: 'foreground', IMAGE: 'image' }[name] ?? name)
      : ['FeatherMask', 'GrowMask'].includes(source) && name === 'MASK' ? 'mask'
        : source === 'SaveWEBM' && name === 'images' ? 'video' : name
    for (const positional of [false, true]) {
      const workflow = structuredClone(saved)
      if (positional) for (const node of workflow.nodes) delete node.widgets_values_named
      if (positional) expect(createHash('sha256').update(JSON.stringify(workflow)).digest('hex')).toBe(hashes[fixture]!.positional)
      const imported = importLitegraph(workflow, localResolve, undefined, translations, installed)
      expect(imported.diagnostics.filter((d) => d.severity === 'error' || d.code === 'import.translation.unmarkedWidgets'), `${source}/${positional}`).toEqual([])
      const graph = imported.document!.graphs[imported.document!.root]!
      const node = graph.nodes.n1!
      expect(node.type, `${source}/${positional}`).toBe(target)
      expect(node.values).toMatchObject(expected)
      if (model) expect(node.values).toEqual(expected)
      if (source === 'ImageCompositeMasked') {
        expect(node.values.fit).toBe(named.resize_source ? 'stretch' : 'original size')
        expect(imported.diagnostics).toContainEqual(expect.objectContaining({
          code: 'replace.case.warning',
          message: 'See-through parts of the top picture now show what is behind them.',
        }))
      }
      if (source === 'SaveWEBM') expect(node.dynamic).toMatchObject({ format: { selected: named.codec }, video: { selected: 'images' } })
      const links = Object.values(graph.links)
      expect(links).toHaveLength(saved.links.length)
      for (const [, from, fromSlot, to, toSlot] of saved.links) {
        const producer = saved.nodes.find((item) => item.id === from)!
        const output = producer.type === 'SolidMask' ? 'mask' : producer.outputs[fromSlot]!.name
        const input = saved.nodes.find((item) => item.id === to)!.inputs[toSlot]!.name
        expect(links).toContainEqual(expect.objectContaining({
          from: { node: `n${from}`, port: from === 1 ? source === 'SaveWEBM' ? 'result' : port(output) : output },
          to: { node: `n${to}`, port: to === 1 ? port(input) : input },
        }))
      }
    }
  }
})

it('keeps saved input labels when a replacement is refused, just as when its rule is absent', () => {
  const target = parseDinksterSchema('native.paste', { body: [
    { kind: 'input', id: 'background', label: 'Background picture', type: { kind: 'concrete', types: ['IMAGE'] } },
    { kind: 'input', id: 'foreground', label: 'Foreground picture', type: { kind: 'concrete', types: ['IMAGE'] } },
    { kind: 'input', id: 'offset', label: 'Offset', type: { kind: 'concrete', types: ['INT'] },
      widget: { type: 'NUMBER', min: 0 }, default: 0 },
  ] }).schema!
  const translation: ComfyTranslation = { schema: target, rule: {
    from: 'SavedPaste', migration: { historicalInputs: ['x', 'unknown'] }, cases: [{ to: target.type,
      inputs: { background: { kind: 'copy', input: 'destination' }, foreground: { kind: 'copy', input: 'source' },
        offset: { kind: 'copy', input: 'x' } },
    }],
  } }
  for (const inputs of [[{ name: 'destination' }, { name: 'source' }, { name: 'mask' }], []]) {
    const workflow = { nodes: [{ id: 1, type: 'SavedPaste', inputs, widgets_values: [7, 14] }], links: [] }
    const absent = importLitegraph(workflow, () => undefined).document!.graphs.g0!.nodes.n1!
    const present = importLitegraph(workflow, () => undefined, undefined, [translation]).document!.graphs.g0!.nodes.n1!
    expect(present.type).toBe('SavedPaste')
    expect(present.values).toEqual(absent.values)
    expect(present.ext?.['importer.rawWidgetValues']).toEqual([7, 14])
    expect(present.ext?.['importer.inputs']).toEqual(absent.ext?.['importer.inputs'])
    expect(present.ext?.['importer.inputs']).toEqual({ type: 'SavedPaste', name: 'SavedPaste',
      labels: Object.fromEntries(inputs.map(({ name }) => [name, name])) })
  }
})

it.each([
  ['IMAGE', false], ['MASK', false], ['LATENT', true], [undefined, false],
  ['*', false], ['IMAGE,LATENT', false], [42, false], [['IMAGE', 'LATENT'], false],
] as const)('selects import notices from saved source output type %j, not installed types', (savedType, warns) => {
  const image = { kind: 'concrete', types: ['IMAGE'] }
  const producer = parseDinksterSchema('native.producer', { body: [{ kind: 'output', id: 'batch', type: image }],
    replacements: [{ from: 'SavedProducer', cases: [{ to: 'native.producer', outputs: { batch: 'second' } }] }],
  }).schema!
  const parsed = parseDinksterSchema('native.batch', { body: [{ kind: 'input', id: 'batch', type: image }],
    replacements: [{ from: 'SavedBatch', migration: { historicalInputs: ['batch'] }, cases: [
      { to: 'native.batch', when: { kind: 'all', of: [
        { kind: 'inputTypeNotIn', input: 'batch', types: ['IMAGE', 'MASK'] },
      ] }, warning: 'Only image and mask batches are supported.', inputs: { batch: { kind: 'copy', input: 'batch' } } },
      { to: 'native.batch', inputs: { batch: { kind: 'copy', input: 'batch' } } },
    ] }],
  })
  expect(parsed.diagnostics).toEqual([])
  const target = parsed.schema!
  const catalog = new Map([producer, target].map((schema) => [schema.type, schema]))
  const translations = [...catalog.values()].flatMap((schema) => (schema.replacements ?? []).map((rule) => ({ schema, rule })))
  // Set/Get import already rejects non-string serialized types before replacement.
  const topologies = typeof savedType === 'string' || savedType === undefined ? ['link', 'reroute', 'net', 'unwired'] : ['link']
  if (savedType === 'IMAGE' || savedType === 'MASK' || savedType === 'LATENT') topologies.push('ue')
  for (const topology of topologies) {
    const wired = topology !== 'unwired'
    const nodes: JsonObject[] = [
      { id: 1, type: 'SavedProducer', outputs: [{ name: 'first', type: 'MASK', links: [] },
        { name: 'second', ...(savedType === undefined ? {} : { type: savedType as Json }), links: wired ? [1] : [] }] },
      { id: 4, type: 'SavedBatch', inputs: [{ name: 'batch', type: '*', link: wired ? 2 : null }] },
    ]
    let links: Json[] = []
    if (topology === 'link') {
      links = [[2, 1, 1, 4, 0, '*']]
    } else if (topology === 'reroute') {
      nodes.push({ id: 2, type: 'Reroute', inputs: [{ name: '', link: 1 }], outputs: [{ name: '', type: '*', links: [2] }] })
      links = [[1, 1, 1, 2, 0, '*'], [2, 2, 0, 4, 0, '*']]
    } else if (topology === 'net') {
      nodes.push(
        { id: 2, type: 'SetNode', widgets_values: ['batch'], inputs: [{ name: 'value', link: 1 }], outputs: [{ name: 'value', type: '*', links: [] }] },
        { id: 3, type: 'GetNode', widgets_values: ['batch'], inputs: [], outputs: [{ name: 'value', type: '*', links: [2] }] },
      )
      links = [[1, 1, 1, 2, 0, '*'], [2, 3, 0, 4, 0, '*']]
    }
    let extra: JsonObject = {}
    if (topology === 'ue') {
      nodes.push({ id: 5, type: 'Anything Everywhere', inputs: [{ name: 'anything', link: 3 }] })
      links = [[2, 1, 1, 4, 0, savedType as Json], [3, 1, 1, 5, 0, savedType as Json]]
      extra = {
        ue_links: [{ downstream: 4, downstream_slot: 0, upstream: 1, upstream_slot: 1, controller: 5, type: savedType as Json }],
        links_added_by_ue: [2],
      }
    }
    const imported = importLitegraph({ nodes, links, extra }, (type) => catalog.get(type), undefined, translations)
    expect(errorsOf(imported.diagnostics), topology).toEqual([])
    expect(imported.document!.graphs.g0!.nodes.n4!.type, topology).toBe(target.type)
    expect(imported.diagnostics.filter((entry) => entry.code === 'replace.case.warning').map((entry) => entry.message), topology)
      .toEqual(warns && wired ? ['Only image and mask batches are supported.'] : [])
  }
})

it('preserves official SaveVideo widgets and wires through declared import and reopen', () => {
  const catalog = readJson('fixtures/recorded-edits-catalog.json') as DinksterNodesPayload
  const available = new Map(parseDinksterNodes(catalog).schemas)
  const parsed = parseDinksterSchema('dinkster.video.save_video',
    readJson('fixtures/save-video-declaration.json') as DinksterWireSchema)
  expect(parsed.diagnostics).toEqual([])
  const target = parsed.schema!
  available.set(target.type, target)
  const translations = [...available.values()].flatMap((schema) =>
    (schema.replacements ?? []).map((rule) => ({ schema, rule })))
  const workflow = readJson('fixtures/workflows/official-subgraphs/video_wan_vace_flf2v.json') as JsonObject
  const original = JSON.stringify(workflow)
  const localResolve = (type: string) => available.get(type)
  const baseline = importLitegraph(workflow, localResolve, undefined,
    translations.filter(({ rule }) => rule.from !== 'SaveVideo'), available.values()).document!
  for (const [format, codec, expected] of [['auto', 'h264', 'h264'], ['mp4', 'av1', 'av1']]) {
    const input = JSON.parse(original) as JsonObject
    if (format !== 'auto') {
      const node = (input.nodes as Record<string, Json>[]).find((node) => node.id === 69)!
      node.widgets_values = ['video/asymmetric-prefix', format!, codec!]
    }
    // Wire mapping serialization is alphabetical, not historical widget order.
    const reordered = translations.map(({ schema, rule }) => ({ schema, rule: {
      ...rule, cases: rule.cases.map((branch) => ({ ...branch,
        inputs: Object.fromEntries(Object.entries(branch.inputs ?? {}).reverse()),
      })),
    } }))
    const imported = importLitegraph(input, localResolve, undefined, reordered, available.values())
    const document = imported.document!
    const node = document.graphs.g0!.nodes.n69!
    expect(node).toMatchObject({ type: target.type,
      values: { filename_prefix: format === 'auto' ? 'video/wan2.1_vace' : 'video/asymmetric-prefix' },
      dynamic: { video: { selected: 'video' }, format: { selected: expected } },
    })
    expect(node.ext?.['importer.unmarkedWidgets']).toBeUndefined()
    expect(imported.diagnostics.filter((diagnostic) => diagnostic.severity !== 'info' &&
      diagnostic.refs?.some((ref) => ref.nodeId === 'n69'))).toEqual([])
    expect(Object.values(document.graphs.g0!.links)).toContainEqual({ id: 'l340',
      from: { node: 'n220', port: '085fccaf-8412-45c4-9608-27c5ce7e51b5' },
      to: { node: 'n69', port: 'video' },
      ext: { 'importer.sourceOutputType': 'VIDEO' },
    })
    expect(document.graphs.g0!.links).toEqual(baseline.graphs.g0!.links)
    for (const [graphId, graph] of Object.entries(document.graphs)) for (const [id, other] of Object.entries(graph.nodes)) {
      if (graphId !== 'g0' || id !== 'n69') expect(other).toEqual(baseline.graphs[graphId]!.nodes[id])
    }
    const reopened = loadDocument(JSON.parse(JSON.stringify(document)))
    expect(reopened.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
    expect(reopened.document!.graphs).toEqual(document.graphs)
  }
  expect(JSON.stringify(workflow)).toBe(original)
})

it('removes only automatic pass-through imports, preserving their exact value and refusing a used unjoined output', async () => {
  const float = { kind: 'concrete', types: ['FLOAT'] }
  const body = [
    { kind: 'input', id: 'first', type: float, required: true, default: 91, widget: { type: 'NUMBER', step: 0.01 } },
    { kind: 'input', id: 'second', type: float, required: true, default: 32, widget: { type: 'NUMBER', step: 0.01 } },
    { kind: 'output', id: 'value', type: float },
    { kind: 'output', id: 'time', type: float },
  ]
  const sink = parseDinksterSchema('Sink', { outputNode: true, body: [
    { kind: 'input', id: 'amount', type: float, required: true, default: -1, widget: { type: 'NUMBER', step: 0.01 } },
  ] }).schema!
  const available = [...PRIMITIVE_SCHEMAS, sink]
  const localResolve = (type: string) => available.find((schema) => schema.type === type)
  const rule: JoinReplacementRule = { kind: 'join', from: 'OldPass', apply: 'automatic', sourceBody: body,
    joins: [{ input: 'second', output: 'value' }] }
  const workflow = (output = 0) => ({ nodes: [
    { id: 1, type: 'OldPass', widgets_values: [63, 0], outputs: [
      { name: 'value', type: 'FLOAT', links: output === 0 ? [1] : [] },
      { name: 'time', type: 'FLOAT', links: output === 1 ? [1] : [] },
    ] },
    { id: 2, type: 'Sink', inputs: [{ name: 'amount', type: 'FLOAT', link: 1 }] },
  ], links: [[1, 1, output, 2, 0, 'FLOAT']] })
  const imported = importLitegraph(workflow(), localResolve, undefined, [{ schema: sink, rule }], available)
  expect(imported.document!.graphs.g0!.nodes.n1).toBeUndefined()
  const compiled = compile({ document: imported.document!, revision: 0, resolve: localResolve,
    scope: { kind: 'full' }, connection: asConnectionId('join-import'), schemaHash: 'join' })
  expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
  expect(compiled.artifact.prompt.n2!.inputs.amount).toBe(0)
  expect(imported.diagnostics).toContainEqual(expect.objectContaining({ code: 'import.join.removed',
    message: expect.stringContaining('removed, not needed here') }))

  let checkpoint!: () => void
  let resume!: () => void
  const checkpointReached = new Promise<void>((resolve) => { checkpoint = resolve })
  const resumed = new Promise<void>((resolve) => { resume = resolve })
  const deferredWorkflow = workflow()
  let completed = false
  const converting = importLitegraphAsync(() => {
    checkpoint()
    return resumed
  }, deferredWorkflow, localResolve, undefined, [{ schema: sink, rule }], available)
    .then((result) => { completed = true; return result })
  await checkpointReached
  expect(completed).toBe(false)
  deferredWorkflow.nodes[0]!.widgets_values![1] = 22
  resume()
  const converted = await converting
  expect(converted.document!.graphs.g0!.nodes.n1).toBeUndefined()
  const convertedPrompt = compile({ document: converted.document!, revision: 0, resolve: localResolve,
    scope: { kind: 'full' }, connection: asConnectionId('join-import'), schemaHash: 'join' })
  if (!convertedPrompt.ok) throw new Error(JSON.stringify(convertedPrompt.diagnostics))
  expect(convertedPrompt.artifact.prompt.n2!.inputs.amount).toBe(0)

  const refused = importLitegraph(workflow(1), localResolve, undefined, [{ schema: sink, rule }], available)
  expect(refused.document!.graphs.g0!.nodes.n1!.values).toEqual({ first: 63, second: 0 })
  expect(Object.values(refused.document!.graphs.g0!.links)).toEqual([
    expect.objectContaining({ from: { node: 'n1', port: 'time' }, to: { node: 'n2', port: 'amount' } }),
  ])
  expect(refused.diagnostics).toContainEqual(expect.objectContaining({ code: 'import.join.unmapped',
    message: 'Its time output is still used by Sink. Unplug it first.' }))

  const explicit = importLitegraph(workflow(), localResolve, undefined,
    [{ schema: sink, rule: { ...rule, apply: 'fix' } }], available)
  const reopened = loadDocument(JSON.parse(JSON.stringify(explicit.document)))
  expect(reopened.document!.graphs.g0!.nodes.n1).toMatchObject({ type: 'OldPass', values: { first: 63, second: 0 },
    ext: { 'importer.joinRule': { ...rule, apply: 'fix' } } })
  expect(Object.keys(reopened.document!.graphs.g0!.links)).toHaveLength(1)
  expect(scanReplacements(reopened.document!, createReplacementRegistry(), localResolve, available)).toEqual([])
})
const resizeImageMaskSchema = parseDinksterSchema(
  'comfy.ResizeImageMaskNode',
  { ...readJson('fixtures/dinkster-resize-image-mask-wire16.json') as DinksterWireSchema, schemaVersion: 2 },
).schema!

const errorsOf = (d: readonly Diagnostic[]) => d.filter((x) => x.severity === 'error')
const codesOf = (d: readonly Diagnostic[]) => d.map((x) => x.code)

it('imports selected historical choice rows from replacement source bodies', () => {
  const number = (id: string) => ({ kind: 'input', id, type: { kind: 'concrete', types: ['FLOAT'] }, widget: { type: 'FLOAT' } })
  const method = { kind: 'input', id: 'method', type: { kind: 'concrete', types: ['COMBO'] },
    widget: { type: 'COMBO', options: ['area', 'nearest-exact'] } }
  const parsed = parseDinksterSchema('native.resize', { body: [number('width'), number('height'), number('factor'), method],
    replacements: [{ from: 'HistoricalResize', sourceBody: [
      { kind: 'choice', id: 'resize_type', options: [
        { key: 'dimensions', rows: [number('width'), number('height')] },
        { key: 'multiplier', rows: [number('scale')] },
      ] }, method,
    ], cases: [
      { to: 'native.resize', when: { kind: 'valueEquals', input: 'resize_type', value: 'multiplier' },
        inputs: { factor: { kind: 'copy', input: 'resize_type.scale' }, method: { kind: 'copy', input: 'method' } } },
      { to: 'native.resize', inputs: { width: { kind: 'copy', input: 'resize_type.width' },
        height: { kind: 'copy', input: 'resize_type.height' }, method: { kind: 'copy', input: 'method' } } },
    ] }],
  })
  expect(parsed.diagnostics).toEqual([])
  const schema = parsed.schema!
  const rule = schema.replacements![0]!
  for (const installed of [false, true]) {
    for (const [widgets_values, expected] of [
      [['dimensions', 320, 192, 'nearest-exact'], { width: 320, height: 192, method: 'nearest-exact' }],
      [['multiplier', 1.75, 'area'], { factor: 1.75, method: 'area' }],
    ] as const) {
      const imported = importLitegraph({ nodes: [{ id: 1, type: rule.from, widgets_values: [...widgets_values] }], links: [] },
        (type) => installed && type === schema.type ? schema : undefined, undefined,
        [{ rule, schema, ...(installed ? {} : { interfaces: [schema] }) }])
      expect(imported.diagnostics).toEqual([])
      expect(imported.document!.graphs.g0!.nodes.n1).toMatchObject({ type: schema.type, values: expected })
    }
  }
})

it('preserves bounding-box canvas edits, stored upstream state and connections through public import', () => {
  // Actual first-party declarations captured at dinkster-nodes e5f75aeb7a7bccb5b3bb3a1709bd2565bb189063.
  const catalog = parseDinksterNodes(readJson('fixtures/dinkster-bounding-boxes-wire2.json') as DinksterNodesPayload)
  expect(errorsOf(catalog.diagnostics)).toEqual([])
  const installed = catalog.schemas
  const resolve = (type: string) => installed.get(type)
  const translations = [...installed.values()].flatMap((schema) =>
    (schema.replacements ?? []).map((rule) => ({ rule, schema, interfaces: [...installed.values()] })))
  const edited = [{ x: 37, y: 91, width: 203, height: 157, metadata: { type: 'text', text: 'Keep this edit', palette: ['#123456'] } }]
  const previous = [{ x: 11, y: 29, width: 71, height: 83 }]
  const authored = { width: 896, height: 1152, editor_state: edited, last_incoming: previous }
  for (const named of [false, true]) {
    const foreign: JsonObject = { nodes: [
      { id: 1, type: 'LoadImage', widgets_values: ['background.png'], outputs: [{ name: 'IMAGE' }, { name: 'MASK' }] },
      { id: 91, type: 'CreateBoundingBoxes',
        inputs: [{ name: 'background', link: 1 }, { name: 'bboxes', link: null }],
        outputs: [{ name: 'preview' }, { name: 'bboxes' }, { name: 'elements' }],
        ...(named ? { widgets_values: [64, 64, [], []], widgets_values_named: authored } : { widgets_values: authored }) },
      ...[2, 3, 4].map((id) => ({ id, type: 'PreviewAny', inputs: [{ name: 'source', link: id }], outputs: [{ name: 'STRING' }, { name: 'source' }] })),
    ], links: [[1, 1, 0, 91, 0, 'IMAGE'], [2, 91, 0, 2, 0, 'IMAGE'], [3, 91, 1, 3, 0, 'BOUNDING_BOX'], [4, 91, 2, 4, 0, 'ARRAY']] }
    const imported = importLitegraph(foreign, resolve, undefined, translations, installed.values())
    expect(imported.diagnostics.filter((d) => d.severity === 'error' || d.code.startsWith('replace.') || d.code.startsWith('import.widgets.'))).toEqual([])
    const document = imported.document!
    expect(document.graphs.g0!.nodes.n91).toMatchObject({ type: 'dinkster.image.create_bounding_boxes', values: authored })
    expect(Object.values(document.graphs.g0!.links).map((link) => [link.from, link.to])).toEqual([
      [{ node: 'n1', port: 'IMAGE' }, { node: 'n91', port: 'background' }],
      [{ node: 'n91', port: 'preview' }, { node: 'n2', port: 'source' }],
      [{ node: 'n91', port: 'bboxes' }, { node: 'n3', port: 'source' }],
      [{ node: 'n91', port: 'elements' }, { node: 'n4', port: 'source' }],
    ])
    expect(compile({ document, revision: 0, resolve, scope: { kind: 'full' }, connection: asConnectionId('canvas-import'), schemaHash: 'canvas' }).ok).toBe(true)
  }
})

it('imports GGUF loaders with bound files, source settings and downstream links', () => {
  const catalog = parseDinksterNodes(readJson('fixtures/dinkster-gguf-loaders-wire2.json') as DinksterNodesPayload)
  const resolve = (type: string) => catalog.schemas.get(type)
  const translations = [...catalog.schemas.values()].flatMap((schema) =>
    (schema.replacements ?? []).map((rule) => ({ rule, schema, interfaces: [...catalog.schemas.values()] })))
  const cases: readonly [string, string, readonly Json[], JsonObject][] = [
    ['UnetLoaderGGUF', 'unet_loader', ['nested/flux.gguf'],
      { unet_name: 'nested/flux.gguf', weight_dtype: 'default', dequant_dtype: 'automatic', patch_dtype: 'automatic', patch_on_device: false }],
    ['UnetLoaderGGUFAdvanced', 'unet_loader', ['nested/flux.gguf', 'float32', 'bfloat16', true],
      { unet_name: 'nested/flux.gguf', weight_dtype: 'default', dequant_dtype: 'float32', patch_dtype: 'bfloat16', patch_on_device: true }],
    ['UnetLoaderGGUFAdvanced', 'unet_loader', ['nested/flux.gguf'],
      { unet_name: 'nested/flux.gguf', weight_dtype: 'default', dequant_dtype: 'default', patch_dtype: 'default', patch_on_device: false }],
    ['CLIPLoaderGGUF', 'clip_loader', ['nested/umt5.gguf', 'wan'],
      { clip_name: 'nested/umt5.gguf', type: 'wan', device: 'default' }],
    ['DualCLIPLoaderGGUF', 'dual_clip_loader', ['first/clip.safetensors', 'second/t5.gguf', 'flux'],
      { clip_name1: 'first/clip.safetensors', clip_name2: 'second/t5.gguf', type: 'flux', device: 'default' }],
    ['TripleCLIPLoaderGGUF', 'triple_clip_loader', ['first/clip.safetensors', 'second/t5.gguf', 'third/clip.gguf'],
      { clip_name1: 'first/clip.safetensors', clip_name2: 'second/t5.gguf', clip_name3: 'third/clip.gguf' }],
    ['QuadrupleCLIPLoaderGGUF', 'quadruple_clip_loader', ['first/clip.safetensors', 'second/t5.gguf', 'third/clip.gguf', 'fourth/llama.gguf'],
      { clip_name1: 'first/clip.safetensors', clip_name2: 'second/t5.gguf', clip_name3: 'third/clip.gguf', clip_name4: 'fourth/llama.gguf' }],
  ]
  for (const [source, target, widgets, expected] of cases) {
    const output = source.startsWith('Unet') ? 'MODEL' : 'CLIP'
    const imported = importLitegraph({ nodes: [
      { id: 7, type: source, widgets_values: [...widgets], outputs: [{ name: output, type: output, links: [19] }] },
      { id: 23, type: 'PreviewAny', inputs: [{ name: 'source', type: '*', link: 19 }] },
    ], links: [[19, 7, 0, 23, 0, output]] }, resolve, undefined, translations, catalog.schemas.values())
    expect(errorsOf(imported.diagnostics)).toEqual([])
    const document = imported.document!
    expect(document.graphs.g0!.nodes.n7).toMatchObject({ type: `dinkster.models.${target}`, values: expected })
    expect(document.graphs.g0!.nodes.n7!.values).toEqual(expected)
    const assets = new Map(Object.values(expected).filter((value): value is string =>
      typeof value === 'string' && value.includes('/')).map((name, index) => [name, {
      digest: `blake3:${String(index + 1).padStart(64, '0')}`, name, size: 17 + index,
      mediaType: 'application/octet-stream', virtualPath: `mounts/models/${name}`,
    }]))
    const bound = resolveImportedAssetLiterals(document, resolve, (name) => assets.get(name))
    expect(bound.unresolved).toEqual([])
    expect(bound.document.graphs.g0!.nodes.n7!.values).toEqual(Object.fromEntries(
      Object.entries(expected).map(([key, value]) => [key, typeof value === 'string' ? assets.get(value) ?? value : value])))
    expect(Object.values(bound.document.graphs.g0!.links).map((link) => [link.from, link.to])).toEqual([
      [{ node: 'n7', port: output }, { node: 'n23', port: 'source' }],
    ])
    expect(compile({ document: bound.document, revision: 0, resolve, scope: { kind: 'full' }, connection: asConnectionId('gguf-import'), schemaHash: 'gguf' }).ok).toBe(true)
  }
})

it.each([false, true])('converts supplied first-party interfaces before resolving installed packs: API=%s', (api) => {
  const translations: ComfyTranslation[] = [
    ['KSampler', 'dinkster-sampling', 'dinkster.sampling.k_sampler'],
    ['CheckpointLoaderSimple', 'dinkster-models', 'dinkster.models.checkpoint_loader_simple'],
    ['VAEDecode', 'dinkster-latent', 'dinkster.latent.vae_decode'],
    ['SaveImage', 'dinkster-image', 'dinkster.image.save_image'],
  ].map(([from, pack, type]) => {
    const source = schemas.get(from!)!
    return {
      pack: pack!, version: '0.0.1', schema: { ...source, type: type!, body: source.body.map((item) =>
        item.kind === 'input' && item.id === 'ckpt_name'
          ? { ...item, widget: { ...item.widget!, options: { options: ['other.safetensors', 'specific.safetensors'] } } }
          : item) },
      rule: { from: from!, cases: [{ to: type!,
        inputs: Object.fromEntries(source.body.filter((item) => item.kind === 'input').map((item) => [item.id, { kind: 'copy' as const, input: item.id }])),
        outputs: Object.fromEntries(source.body.filter((item) => item.kind === 'output').map((item) => [item.id, item.id])),
      }] },
    }
  })
  const foreign: JsonObject = api ? {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'specific.safetensors' } },
    '2': { class_type: 'KSampler', inputs: { model: ['1', 0], seed: 31415, steps: 17, cfg: 6.5,
      sampler_name: 'heun', scheduler: 'karras', denoise: 0.73 } },
    '3': { class_type: 'VAEDecode', inputs: { samples: ['2', 0], vae: ['1', 2] } },
    '4': { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: 'nested/specific-prefix' } },
    '5': { class_type: 'UnknownExample', inputs: { unrecognized: [81, 'keep me'] } },
  } : { nodes: [
    { id: 1, type: 'CheckpointLoaderSimple', widgets_values: ['specific.safetensors'], outputs: [{ name: 'MODEL' }, { name: 'CLIP' }, { name: 'VAE' }] },
    { id: 2, type: 'KSampler', widgets_values: [31415, 'increment', 17, 6.5, 'heun', 'karras', 0.73],
      inputs: [{ name: 'model', link: 1 }], outputs: [{ name: 'LATENT' }] },
    { id: 3, type: 'VAEDecode', inputs: [{ name: 'samples', link: 2 }, { name: 'vae', link: 3 }], outputs: [{ name: 'IMAGE' }] },
    { id: 4, type: 'SaveImage', widgets_values: ['nested/specific-prefix'], inputs: [{ name: 'images', link: 4 }] },
    { id: 5, type: 'UnknownExample', widgets_values: [81, 'keep me'] },
  ], links: [[1, 1, 0, 2, 0, 'MODEL'], [2, 2, 0, 3, 0, 'LATENT'], [3, 1, 2, 3, 1, 'VAE'], [4, 3, 0, 4, 0, 'IMAGE']] }
  const empty = () => undefined
  const imported = importLitegraph(foreign, empty, undefined, translations)
  expect(errorsOf(imported.diagnostics)).toEqual([])
  const document = imported.document!
  const graph = document.graphs.g0!
  expect(Object.values(graph.nodes).map((node) => node.type)).toEqual([
    'dinkster.models.checkpoint_loader_simple', 'dinkster.sampling.k_sampler',
    'dinkster.latent.vae_decode', 'dinkster.image.save_image', 'UnknownExample',
  ])
  expect(graph.nodes.n2!.values).toEqual({ seed: 31415, steps: 17, cfg: 6.5, sampler_name: 'heun', scheduler: 'karras', denoise: 0.73 })
  expect(graph.nodes.n2!.controllers).toEqual(api ? undefined : { seed: 'increment' })
  expect(graph.nodes.n4!.values.filename_prefix).toBe('nested/specific-prefix')
  expect(Object.values(graph.links).map((link) => [link.from, link.to])).toEqual([
    [{ node: 'n1', port: 'out0' }, { node: 'n2', port: 'model' }],
    [{ node: 'n2', port: 'out0' }, { node: 'n3', port: 'samples' }],
    [{ node: 'n1', port: 'out2' }, { node: 'n3', port: 'vae' }],
    [{ node: 'n3', port: 'out0' }, { node: 'n4', port: 'images' }],
  ])
  expect(graph.nodes.n5!.ext!['importer.rawWidgetValues']).toEqual(api ? { unrecognized: [81, 'keep me'] } : [81, 'keep me'])
  expect(imported.diagnostics.filter((entry) => entry.code === 'import.schema.missing')).toEqual([
    expect.objectContaining({ message: expect.stringContaining('UnknownExample') }),
  ])
  expect(resolveImportedNodePacks(document, empty).map((node) => [node.status, node.pack])).toEqual([
    ['installable', 'dinkster-models'], ['installable', 'dinkster-sampling'],
    ['installable', 'dinkster-latent'], ['installable', 'dinkster-image'], ['unknown', undefined],
  ])
  const oneInstalled = (type: string) => translations.find((record) => record.schema.type === type && record.pack === 'dinkster-sampling')?.schema
  expect(resolveImportedNodePacks(document, oneInstalled).map((node) => node.status)).toEqual([
    'installable', 'installed', 'installable', 'installable', 'unknown',
  ])
  const allInstalled = (type: string) => translations.find((record) => record.schema.type === type)?.schema
  expect(resolveImportedNodePacks(document, allInstalled).filter((node) => node.status === 'installable')).toEqual([])
  expect(loadDocument(JSON.parse(JSON.stringify(document))).document).toEqual(document)
  expect(importLitegraph(foreign, allInstalled, undefined, translations).document).toEqual(document)
  expect(checkDocument(document)).toEqual([])
})

it.each([false, true])('converts active choices and sparse input families before pack installation: keyed=%s', (keyed) => {
  const schema = parseDinksterSchema('dinkster.conditioning.reference_multi_latent', {
    schemaVersion: 2,
    body: [
      { kind: 'choice', id: 'resolution', required: true, options: [
        { key: 'keep resolution', rows: [] },
        { key: 'resize', rows: [{ kind: 'input', id: 'megapixels', required: true,
          type: { kind: 'concrete', types: ['FLOAT'] }, default: 1, widget: { type: 'NUMBER', min: 0.01, max: 16 } }] },
      ] },
      { kind: 'group', id: 'images', minMembers: 1, maxMembers: 100, keys: { numbered: { prefix: 'image', start: 0, pad: 0 } },
        optionalAfterMinimum: true,
        value: { kind: 'input', id: 'image', required: false, type: { kind: 'concrete', types: ['IMAGE'] } } },
    ],
  }).schema!
  const source = parseDinksterSchema('ImageProducer', { body: [
    { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } },
  ] }).schema!
  const translations: ComfyTranslation[] = [{ schema, pack: 'dinkster-conditioning', version: '0.0.2',
    rule: { from: 'ReferenceMultiLatent', cases: [{ to: schema.type,
      slotVariants: { resolution: 'resize' },
      inputs: { 'resolution.megapixels': { kind: 'copy', input: 'resolution.megapixels' } },
      inputFamilies: { images: { kind: 'copy', sourceFamily: 'images',
        inputs: { image: { kind: 'copy', input: 'image' } }, sourceTemplate: { inputs: ['image'] } } },
    }] },
  }]
  const imported = importLitegraph({ nodes: [
    { id: 1, type: source.type, outputs: [{ name: 'image', links: [1] }] },
    { id: 2, type: source.type, outputs: [{ name: 'image', links: [2] }] },
    { id: 3, type: 'ReferenceMultiLatent', widgets_values: keyed ? { resolution: 'resize', 'resolution.megapixels': 2.37 } : ['resize', 2.37],
      inputs: [{ name: 'images.image2', link: 1 }, { name: 'images.image0', link: 2 }] },
  ], links: [[1, 1, 0, 3, 0, 'IMAGE'], [2, 2, 0, 3, 1, 'IMAGE']] },
  (type) => type === source.type ? source : undefined, undefined, translations)
  expect(imported.diagnostics).toEqual([])
  const document = imported.document!
  const graph = document.graphs.g0!
  expect(graph.nodes.n3).toMatchObject({ type: schema.type, values: { 'resolution.megapixels': 2.37 },
    dynamic: { resolution: { selected: 'resize' }, images: { members: ['image2', 'image0'] } } })
  expect(Object.values(graph.links).map((link) => [link.from, link.to])).toEqual([
    [{ node: 'n1', port: 'image' }, { node: 'n3', port: 'images.image2' }],
    [{ node: 'n2', port: 'image' }, { node: 'n3', port: 'images.image0' }],
  ])
  expect(resolveImportedNodePacks(document, () => undefined).find((node) => node.nodeId === 'n3')).toMatchObject({
    sourceClass: 'ReferenceMultiLatent', status: 'installable', pack: 'dinkster-conditioning',
  })
  expect(checkDocument(document)).toEqual([])
  expect(loadDocument(JSON.parse(JSON.stringify(document))).document).toEqual(document)
})

it('omits only unused output helpers, keeping named sources, previews and authored nodes', () => {
  const type = { kind: 'concrete', types: ['INT'] }
  const number = parseDinksterSchema('Number', { body: [{ kind: 'output', id: 'out', type }] }).schema!
  const preview = { ...number, type: 'Preview', isOutputNode: true }
  const catalog = new Map([number, preview].map((schema) => [schema.type, schema]))
  const imported = importLitegraph({ nodes: [
    { id: 1, type: 'Preset', outputs: ['batch', 'width', 'height', 'preview'].map((name) => ({ name, type: 'INT' })) },
    { id: 2, type: 'SetNode', widgets_values: ['width'], inputs: [{ name: 'value', link: 1 }], outputs: [{ name: '*' }] },
    { id: 3, type: 'Number' },
  ], links: [[1, 1, 1, 2, 0, 'INT']] }, (id) => catalog.get(id), undefined, [{ schema: number, rule: {
    from: 'Preset', cases: [{ to: 'Number',
      nodes: { width: { type: 'Number' }, height: { type: 'Number' }, preview: { type: 'Preview' } },
      outputs: { out: 'batch', 'width:out': 'width', 'height:out': 'height', 'preview:out': 'preview' },
    }],
  } }])
  expect(errorsOf(imported.diagnostics)).toEqual([])
  const graph = imported.document!.graphs.g0!
  expect(Object.keys(graph.nodes).sort()).toEqual(['n1', 'n1:preview', 'n1:width', 'n3'])
  expect(Object.values(graph.nets)).toMatchObject([{ name: 'width', source: { node: 'n1:width', port: 'out' }, sinks: [] }])
})

it.each([false, true])('fully translates primary and helper chains inside a subgraph: %s', (nested) => {
  const schema = (type: string): NodeSchema => ({
    type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
        widget: { widgetType: 'FLOAT', options: {}, default: 0 } },
      { kind: 'input', id: 'dependency', type: { kind: 'concrete', name: 'FLOAT' }, optional: true },
      { kind: 'input', id: 'secondDependency', type: { kind: 'concrete', name: 'FLOAT' }, optional: true },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'FLOAT' } },
    ],
  })
  const translations: ComfyTranslation[] = [
    { pack: 'first-pack', version: '1', schema: schema('Intermediate'), rule: {
      from: 'Authored', cases: [{ to: 'Intermediate',
        inputs: { value: { kind: 'copy', input: 'value' } }, outputs: { out: 'out' },
        nodes: { helper: { type: 'Intermediate', values: { value: 17 } } },
        links: [{ from: 'helper:out', to: 'dependency' }],
      }],
    } },
    { pack: 'final-pack', version: '2', schema: schema('native.final'), rule: {
      from: 'Intermediate', cases: [{ to: 'native.final',
        inputs: { value: { kind: 'value', input: 'value', transform: { kind: 'scale', factor: 3 } },
          dependency: { kind: 'copy', input: 'dependency' }, 'helper:value': { kind: 'constant', value: 29 } },
        nodes: { helper: { type: 'native.helper' } },
        links: [{ from: 'helper:out', to: 'secondDependency' }],
        outputs: { out: 'out' },
      }],
    } },
  ]
  const nodes = [{ id: 1, type: 'Authored', widgets_values: [7], outputs: [{ name: 'out' }] }]
  const foreign: JsonObject = nested
    ? { nodes: [{ id: 2, type: 'inner' }], definitions: { subgraphs: [
      { id: 'inner', name: 'inner', version: 1, nodes, inputs: [], outputs: [], links: [] },
    ] } }
    : { nodes, links: [] }
  const installedHelper = schema('native.helper')
  const resolveHelper = (type: string) => type === installedHelper.type ? installedHelper : undefined
  const imported = importLitegraph(foreign, resolveHelper, undefined, translations)
  expect(errorsOf(imported.diagnostics)).toEqual([])
  const document = imported.document!
  const translated = Object.values(document.graphs).find((graph) => graph.nodes.n1?.type === 'native.final')!
  expect(Object.values(translated.nodes).map((node) => [node.id, node.type, node.values.value])).toEqual([
    ['n1', 'native.final', 21], ['n1:helper', 'native.final', 51],
    ['n1:helper_1', 'native.helper', 29], ['n1:helper:helper', 'native.helper', 29],
  ])
  expect(Object.values(translated.links).map((link) => [link.from, link.to])).toEqual([
    [{ node: 'n1:helper', port: 'out' }, { node: 'n1', port: 'dependency' }],
    [{ node: 'n1:helper_1', port: 'out' }, { node: 'n1', port: 'secondDependency' }],
    [{ node: 'n1:helper:helper', port: 'out' }, { node: 'n1:helper', port: 'secondDependency' }],
  ])
  const statuses = resolveImportedNodePacks(document, resolveHelper).filter((node) => node.graphId === translated.id)
  expect(statuses.map((node) => [node.sourceClass, node.status, node.pack, node.version])).toEqual([
    ['Authored', 'installable', 'final-pack', '2'], ['Intermediate', 'installable', 'final-pack', '2'],
    ['native.helper', 'installed', undefined, undefined], ['native.helper', 'installed', undefined, undefined],
  ])
  expect(checkDocument(document)).toEqual([])
})

it('imports historical widget mappings and renamed families without a retained source schema', () => {
  const target = parseDinksterSchema('native.batch', { schemaVersion: 2, body: [
    { kind: 'choice', id: 'edit', required: true, options: [{ key: 'repeat', rows: [
      { kind: 'input', id: 'times', type: { kind: 'concrete', types: ['INT'] }, default: 2, widget: { type: 'NUMBER', min: 1 } },
    ] }] },
    { kind: 'input', id: 'flip', type: { kind: 'concrete', types: ['COMBO'] }, default: 'none',
      widget: { type: 'COMBO', options: ['none', 'horizontal'] } },
    { kind: 'input', id: 'percent', type: { kind: 'concrete', types: ['FLOAT'] }, default: 100,
      widget: { type: 'NUMBER', min: 1 } },
    { kind: 'group', id: 'items', minMembers: 1, maxMembers: 50,
      keys: { numbered: { prefix: 'item', start: 0, pad: 0 } }, optionalAfterMinimum: true,
      value: { kind: 'input', id: 'item', type: { kind: 'concrete', types: ['IMAGE'] } } },
  ] }).schema!
  const source = parseDinksterSchema('Source', { body: [
    { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } },
  ] }).schema!
  const translation: ComfyTranslation = { schema: target, rule: {
    from: 'LegacyBatch', migration: { historicalInputs: ['flip_method', 'amount', 'fraction'] }, cases: [{
      to: target.type, slotVariants: { edit: 'repeat' },
      inputs: {
        'edit.times': { kind: 'copy', input: 'amount' },
        flip: { kind: 'value', input: 'flip_method', transform: { kind: 'enumRename', map: { 'old-horizontal': 'horizontal' } } },
        percent: { kind: 'value', input: 'fraction', transform: { kind: 'scale', factor: 100 } },
      },
      inputFamilies: { items: { kind: 'copy', sourceFamily: 'images', memberIds: 'targetPositions',
        sourceTemplate: { inputs: ['image'] }, inputs: { item: { kind: 'copy', input: 'image' } } } },
    }],
  } }
  for (const widgets_values of [['old-horizontal', 7, 0.125], { flip_method: 'old-horizontal', amount: 7, fraction: 0.125 }]) {
    const imported = importLitegraph({ nodes: [
      { id: 1, type: 'Source', outputs: [{ name: 'image' }] },
      { id: 2, type: 'Source', outputs: [{ name: 'image' }] },
      { id: 3, type: 'LegacyBatch', widgets_values, inputs: [
        { name: 'images.image9', link: 1 }, { name: 'images.image2', link: 2 },
      ] },
    ], links: [[1, 1, 0, 3, 0, 'IMAGE'], [2, 2, 0, 3, 1, 'IMAGE']] },
    (type) => [source, target].find((schema) => schema.type === type), undefined, [translation])
    expect(imported.diagnostics).toEqual([])
    const graph = imported.document!.graphs.g0!
    expect(graph.nodes.n3).toMatchObject({ type: target.type, values: { 'edit.times': 7, flip: 'horizontal', percent: 12.5 },
      dynamic: { edit: { selected: 'repeat' }, items: { members: ['item0', 'item1'] } } })
    expect(Object.values(graph.links).map((link) => [link.from, link.to])).toEqual([
      [{ node: 'n1', port: 'image' }, { node: 'n3', port: 'items.item0' }],
      [{ node: 'n2', port: 'image' }, { node: 'n3', port: 'items.item1' }],
    ])
  }
  const partialTarget = { ...target, body: target.body.filter((row) => row.kind !== 'group') }
  const partial: ComfyTranslation = { ...translation, schema: partialTarget, rule: { ...translation.rule,
    migration: { historicalInputs: ['unmapped_widget', 'amount'] },
    cases: [{ to: target.type, slotVariants: { edit: 'repeat' }, inputs: { 'edit.times': { kind: 'copy', input: 'amount' } } }],
  } }
  const positional = importLitegraph({ nodes: [{ id: 1, type: 'LegacyBatch', widgets_values: [91, 7] }], links: [] },
    (type) => type === partialTarget.type ? partialTarget : undefined, undefined, [partial])
  expect(positional.document!.graphs.g0!.nodes.n1!.type).toBe('LegacyBatch')
  expect(positional.document!.graphs.g0!.nodes.n1!.values).toEqual({})
  expect(positional.document!.graphs.g0!.nodes.n1!.ext?.['importer.rawWidgetValues']).toEqual([91, 7])
  expect(positional.diagnostics).toContainEqual(expect.objectContaining({ code: 'import.translation.unmarkedWidgets' }))
  const replacements = createReplacementRegistry()
  replacements.register('schema', partial.rule)
  expect(scanReplacements(positional.document!, replacements,
    (type) => type === partialTarget.type ? partialTarget : undefined)).toEqual([])
  const keyed = importLitegraph({ nodes: [{ id: 1, type: 'LegacyBatch', widgets_values: { unmapped_widget: 91, amount: 7 } }], links: [] },
    (type) => type === partialTarget.type ? partialTarget : undefined, undefined, [partial])
  expect(keyed.document!.graphs.g0!.nodes.n1).toMatchObject({ type: target.type, values: { 'edit.times': 7 } })
})

it.each([2, 50, 51, 99, 100, 1000].flatMap((count) => [false, true].map((named) => ({ count, named }))))(
  'imports $count indexed inputs with ordered fanout (named=$named)', ({ count, named }) => {
  const image = { kind: 'concrete', types: ['IMAGE'] }
  const inputIds = Array.from({ length: 1000 }, (_, i) => `image_${i + 1}`)
  const batch = parseDinksterSchema('native.batch', { body: [
    { kind: 'group', id: 'items', minMembers: 1, maxMembers: 50,
      keys: { numbered: { prefix: 'item', start: 0, pad: 0 } }, optionalAfterMinimum: true,
      value: { kind: 'input', id: 'item', type: image } },
    { kind: 'output', id: 'batch', type: image },
  ], replacements: [{ from: 'IndexedBatch', migration: { historicalInputs: ['count', ...inputIds] },
    sourceBody: [
      { kind: 'input', id: 'count', type: { kind: 'concrete', types: ['INT'] }, default: 2,
        widget: { type: 'NUMBER', min: 2, max: 1000, step: 1 } },
      ...inputIds.map((id) => ({ kind: 'input', id, type: image })),
      { kind: 'output', id: 'images', type: image },
    ], cases: [{ to: 'native.batch', outputs: { batch: 'images' }, indexedInputs: {
      countInput: 'count', minCount: 2, maxCount: 1000, sourcePrefix: 'image',
      targetFamily: 'items', targetMember: 'item', memberPrefix: 'item', capacity: 50,
    } }],
  }] }).schema!
  const source = parseDinksterSchema('Source', { body: [{ kind: 'output', id: 'image', type: image }] }).schema!
  const sink = parseDinksterSchema('Sink', { body: [{ kind: 'input', id: 'image', type: image }] }).schema!
  const localResolve = (type: string) => [batch, source, sink].find((schema) => schema.type === type)
  const widgets_values = named ? { count } : [count]
  {
    const imported = importLitegraph({ nodes: [
      ...Array.from({ length: count }, (_, i) => ({ id: i + 1, type: 'Source', outputs: [{ name: 'image' }] })),
      { id: 1001, type: 'IndexedBatch', widgets_values,
        inputs: inputIds.slice(0, count).map((name, i) => ({ name, link: i + 1 })).reverse(),
        outputs: [{ name: 'images', links: [1001, 1002] }] },
      ...[1002, 1003].map((id) => ({ id, type: 'Sink', inputs: [{ name: 'image', link: id - 1 }] })),
    ], links: [
      ...Array.from({ length: count }, (_, i) => [i + 1, i + 1, 0, 1001, count - 1 - i, 'IMAGE']),
      [1001, 1001, 0, 1002, 0, 'IMAGE'], [1002, 1001, 0, 1003, 0, 'IMAGE'],
    ] }, localResolve, undefined, batch.replacements!.map((rule) => ({ schema: batch, rule })))
    expect(imported.diagnostics).toEqual([])
    const graph = imported.document!.graphs.g0!
    const links = Object.values(graph.links)
    const orderedSources = (nodeId: string): string[] => {
      const node = graph.nodes[nodeId]!
      if (node.type === source.type) return [nodeId]
      return (node.dynamic?.items?.members ?? []).flatMap((member) => {
        const link = links.find((link) => isPortEndpoint(link.to) && link.to.node === nodeId && link.to.port === `items.${member}`)!
        if (!isPortEndpoint(link.from)) throw new Error('Expected an input source')
        return orderedSources(link.from.node)
      })
    }
    for (const sinkId of ['n1002', 'n1003']) {
      const last = links.find((link) => isPortEndpoint(link.to) && link.to.node === sinkId)!
      if (!isPortEndpoint(last.from)) throw new Error('Expected the final output')
      expect(orderedSources(last.from.node)).toEqual(Array.from({ length: count }, (_, i) => `n${i + 1}`))
    }
  }
  for (const count of [1, 1001, 2.5, 'bad', null, true]) {
    const imported = importLitegraph({ nodes: [{ id: 1, type: 'IndexedBatch', widgets_values: { count } }], links: [] },
      localResolve, undefined, batch.replacements!.map((rule) => ({ schema: batch, rule })))
    expect(imported.document!.graphs.g0!.nodes.n1!.type, JSON.stringify({ count, diagnostics: imported.diagnostics })).toBe('IndexedBatch')
    expect(imported.diagnostics.some((diagnostic) => diagnostic.code === 'replace.count.invalid')).toBe(true)
  }
})

it('preserves ImageBatch wires into imported Pick and Edit nodes', () => {
  const image = { kind: 'concrete', types: ['IMAGE'] }
  const batch = parseDinksterSchema('native.batch', { body: [
    { kind: 'group', id: 'items', minMembers: 1, maxMembers: 50,
      keys: { numbered: { prefix: 'item', start: 0, pad: 0 } }, optionalAfterMinimum: true,
      value: { kind: 'input', id: 'item', type: image } },
    { kind: 'output', id: 'batch', type: image },
  ] }).schema!
  const targets = ['native.pick', 'native.edit'].map((type) => parseDinksterSchema(type, { body: [
    { kind: 'input', id: 'batch', type: image },
    { kind: 'output', id: 'batch', type: image },
  ] }).schema!)
  const source = parseDinksterSchema('Source', { body: [{ kind: 'output', id: 'IMAGE', type: image }] }).schema!
  const translations: ComfyTranslation[] = [
    { schema: batch, rule: { from: 'ImageBatch', cases: [{ to: batch.type,
      inputFamilies: { items: { kind: 'members', members: [
        { suffix: 'item0', inputs: { item: { kind: 'copy', input: 'image1' } } },
        { suffix: 'item1', inputs: { item: { kind: 'copy', input: 'image2' } } },
      ] } }, outputs: { batch: 'IMAGE' },
    }] } },
    ...targets.map((schema, index): ComfyTranslation => ({ schema, rule: {
      from: index === 0 ? 'ImageFromBatch' : 'RepeatImageBatch', migration: { historicalInputs: [] },
      cases: [{ to: schema.type, inputs: { batch: { kind: 'copy', input: 'image' } }, outputs: { batch: 'IMAGE' } }],
    } })),
  ]
  const imported = importLitegraph({ nodes: [
    { id: 1, type: 'Source', outputs: [{ name: 'IMAGE' }] },
    { id: 2, type: 'ImageBatch', inputs: [{ name: 'image1', link: 1 }, { name: 'image2', link: 2 }],
      outputs: [{ name: 'IMAGE', links: [3, 4] }] },
    { id: 3, type: 'ImageFromBatch', inputs: [{ name: 'image', link: 3 }], outputs: [{ name: 'IMAGE' }] },
    { id: 4, type: 'RepeatImageBatch', inputs: [{ name: 'image', link: 4 }], outputs: [{ name: 'IMAGE' }] },
  ], links: [[1, 1, 0, 2, 0, 'IMAGE'], [2, 1, 0, 2, 1, 'IMAGE'],
    [3, 2, 0, 3, 0, 'IMAGE'], [4, 2, 0, 4, 0, 'IMAGE']] },
  (type) => [source, batch, ...targets].find((schema) => schema.type === type), undefined, translations)
  expect(imported.diagnostics).toEqual([])
  const graph = imported.document!.graphs.g0!
  expect([graph.nodes.n2!.type, graph.nodes.n3!.type, graph.nodes.n4!.type]).toEqual([
    batch.type, targets[0]!.type, targets[1]!.type,
  ])
  expect(Object.values(graph.links).map((link) => [link.from, link.to])).toEqual([
    [{ node: 'n1', port: 'IMAGE' }, { node: 'n2', port: 'items.item0' }],
    [{ node: 'n1', port: 'IMAGE' }, { node: 'n2', port: 'items.item1' }],
    [{ node: 'n2', port: 'batch' }, { node: 'n3', port: 'batch' }],
    [{ node: 'n2', port: 'batch' }, { node: 'n4', port: 'batch' }],
  ])
})

describe('a rule that names the inputs of a node nothing describes', () => {
  const int = { kind: 'concrete', name: 'INT' } as const
  const value = { kind: 'variable', templateId: 'value' } as const
  const switchSchema: NodeSchema = {
    type: 'test.switch', displayName: 'Switch', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'pick', type: { kind: 'union', names: ['BOOLEAN', 'STRING'] }, optional: true },
      { kind: 'group', id: 'branch', value: { kind: 'input', id: 'value', type: value, optional: true, lazy: true },
        keys: { kind: 'named', names: ['b1', 'b2'] }, grows: 'link', minMembers: 0 },
      { kind: 'output', id: 'result', type: value },
    ],
    selector: { input: 'pick', group: 'branch' },
  }
  const branches = { branch: { kind: 'members', members: [
    { suffix: 'b1', inputs: { value: { kind: 'copy', input: 'on_false' } } },
    { suffix: 'b2', inputs: { value: { kind: 'copy', input: 'on_true' } } },
  ] } } as const
  const translation = { schema: switchSchema, rule: {
    from: 'ComfySwitchNode',
    migration: { historicalInputs: ['switch', 'on_false', 'on_true'] },
    cases: [
      { when: { kind: 'inputConnected', input: 'switch' }, to: 'test.switch', inputs: { pick: { kind: 'link', input: 'switch' } }, inputFamilies: branches, outputs: { result: 'output' } },
      { when: { kind: 'valueEquals', input: 'switch', value: true }, to: 'test.switch', inputs: { pick: { kind: 'constant', value: 'b2' } }, inputFamilies: branches, outputs: { result: 'output' } },
      { to: 'test.switch', inputs: { pick: { kind: 'constant', value: 'b1' } }, inputFamilies: branches, outputs: { result: 'output' } },
    ],
  } } satisfies ComfyTranslation
  const installed = new Map([
    sdSchema('Src', 'Src', [sdOutput('value', 'INT')]),
    sdSchema('BoolSrc', 'BoolSrc', [sdOutput('value', 'BOOLEAN')]),
    sdSchema('Sink', 'Sink', [sdInput('value', 'INT')], true),
    switchSchema,
  ].map((schema) => [schema.type, schema]))
  /** The switch input is first when the saved node lists it; old saves list only converted widgets. */
  const imported = (switchInput: LgIn | undefined, widgets: unknown[], wired = false) => {
    const offset = switchInput === undefined ? 0 : 1
    return importLitegraph(workflow([
      lgNode(1, 'Src', { outputs: [{ name: 'INT', type: 'INT', links: [1] }] }),
      lgNode(2, 'Src', { outputs: [{ name: 'INT', type: 'INT', links: [2] }] }),
      lgNode(3, 'BoolSrc', { outputs: [{ name: 'BOOLEAN', type: 'BOOLEAN', links: wired ? [3] : [] }] }),
      lgNode(4, 'ComfySwitchNode', {
        inputs: [
          ...(switchInput === undefined ? [] : [{ ...switchInput, link: wired ? 3 : null }]),
          { name: 'on_false', type: '*', link: 1 }, { name: 'on_true', type: '*', link: 2 },
        ],
        outputs: [{ name: 'output', type: '*', links: [4] }],
        widgets_values: widgets,
      }),
      lgNode(5, 'Sink', { inputs: [{ name: 'value', type: 'INT', link: 4 }] }),
    ], [
      lgLink(1, 1, 0, 4, offset), lgLink(2, 2, 0, 4, offset + 1), lgLink(4, 4, 0, 5, 0),
      ...(wired ? [lgLink(3, 3, 0, 4, 0)] : []),
    ]), (type) => installed.get(type), undefined, [translation])
  }
  const marked: LgIn = { name: 'switch', type: 'BOOLEAN', widget: { name: 'switch' }, link: null }
  const wiresOf = (document: NonNullable<ReturnType<typeof importLitegraph>['document']>) => Object.values(document.graphs.g0!.links).map((link) => [link.from, link.to])

  it.each([[true, 'b2'], [false, 'b1']])('opens a stored switch of %s as the Switch picking %s', (stored, pick) => {
    const { document, diagnostics } = imported(marked, [stored])
    expect(errorsOf(diagnostics)).toEqual([])
    expect(document!.graphs.g0!.nodes['n4']).toMatchObject({ type: 'test.switch', values: { pick } })
    expect(wiresOf(document!)).toEqual(expect.arrayContaining([
      [{ node: 'n1', port: 'value' }, { node: 'n4', port: 'branch.b1' }],
      [{ node: 'n2', port: 'value' }, { node: 'n4', port: 'branch.b2' }],
      [{ node: 'n4', port: 'result' }, { node: 'n5', port: 'value' }],
    ]))
  })

  it('opens a wired switch with the wire on Pick and every other wire in place', () => {
    const { document, diagnostics } = imported(marked, [false], true)
    expect(errorsOf(diagnostics)).toEqual([])
    expect(document!.graphs.g0!.nodes['n4']!.type).toBe('test.switch')
    expect(wiresOf(document!)).toEqual(expect.arrayContaining([
      [{ node: 'n3', port: 'value' }, { node: 'n4', port: 'pick' }],
      [{ node: 'n1', port: 'value' }, { node: 'n4', port: 'branch.b1' }],
      [{ node: 'n2', port: 'value' }, { node: 'n4', port: 'branch.b2' }],
      [{ node: 'n4', port: 'result' }, { node: 'n5', port: 'value' }],
    ]))
    expect(Object.keys(document!.graphs.g0!.links)).toHaveLength(4)
  })

  it('uses a typed predicate for unmarked widgets but keeps an untyped source for review', () => {
    const { document, diagnostics } = imported(undefined, [true])
    expect(errorsOf(diagnostics)).toEqual([])
    expect(document!.graphs.g0!.nodes['n4']).toMatchObject({ type: 'test.switch', values: { pick: 'b2' } })
    const untyped = importLitegraph(workflow([lgNode(1, 'ComfySwitchNode', { widgets_values: [true] })]),
      (type) => installed.get(type), undefined, [{ ...translation, rule: { ...translation.rule,
        cases: translation.rule.cases.map((branch) => branch.when?.kind === 'valueEquals'
          ? { ...branch, when: { kind: 'valuePresent', input: 'switch' } } : branch),
      } }])
    expect(untyped.document!.graphs.g0!.nodes.n1!.type).toBe('ComfySwitchNode')
    expect(untyped.diagnostics).toContainEqual(expect.objectContaining({
      code: 'import.translation.unmarkedWidgets', message: expect.stringContaining('n1'),
    }))
  })
})

it.each(['type-cycle', 'recursive-helper', 'same-type'])('keeps %s translations finite and editable', (shape) => {
  const schema = (type: string): NodeSchema => ({
    type, displayName: type, category: 'test', source: 'v3', isOutputNode: false, body: [],
  })
  const translations: ComfyTranslation[] = [
    { pack: 'first', version: '1', schema: schema(shape === 'same-type' ? 'A' : 'B'),
      rule: { from: 'A', cases: [{ to: shape === 'same-type' ? 'A' : 'B',
        ...(shape === 'recursive-helper' ? { nodes: { helper: { type: 'A' } } } : {}),
      }] } },
    ...(shape === 'type-cycle' ? [{ pack: 'second', version: '2', schema: schema('A'),
      rule: { from: 'B', cases: [{ to: 'A' }] } }] : []),
  ]
  const result = importLitegraph({ nodes: [{ id: 1, type: 'A' }], links: [] }, () => undefined, undefined, translations)
  expect(errorsOf(result.diagnostics)).toEqual([])
  expect(Object.values(result.document!.graphs.g0!.nodes).map((node) => node.type)).toEqual(
    shape === 'recursive-helper' ? ['B', 'A'] : ['A'],
  )
  expect(result.diagnostics.filter((entry) => entry.code === 'import.translation.cycle')).toHaveLength(shape === 'same-type' ? 0 : 1)
  expect(checkDocument(result.document!)).toEqual([])
})

it('uses a replacement only for the recorded source node version, not the pack version', () => {
  const schema: NodeSchema = {
    type: 'native.percent', displayName: 'Percent', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
      widget: { widgetType: 'FLOAT', options: {}, default: 0 } }],
  }
  const translations: ComfyTranslation[] = [{ schema, version: '9.0', rule: {
    from: 'Fraction', fromVersion: '1.2', cases: [{ to: schema.type, inputs: {
      value: { kind: 'value', input: 'value', transform: { kind: 'scale', factor: 100 } },
    } }],
  } }]
  for (const version of [undefined, '9.0', '1.3', '1.2']) {
    const imported = importLitegraph({ nodes: [{ id: 1, type: 'Fraction', widgets_values: [0.37],
      ...(version !== undefined ? { properties: { ver: version } } : {}),
    }], links: [] }, () => undefined, undefined, translations)
    expect(errorsOf(imported.diagnostics)).toEqual([])
    const node = imported.document!.graphs.g0!.nodes.n1!
    expect(node.type).toBe(version === '1.2' ? 'native.percent' : 'Fraction')
    expect(node.values).toEqual({ value: version === '1.2' ? 37 : 0.37 })
    const reopened = loadDocument(JSON.parse(JSON.stringify(imported.document)))
    expect(reopened.document).toEqual(imported.document)
  }
})

it('applies a same-type import value transform exactly once', () => {
  const schema: NodeSchema = {
    type: 'SameType', displayName: 'Same Type', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
      widget: { widgetType: 'FLOAT', options: {}, default: 0 } }],
  }
  const imported = importLitegraph({ nodes: [{ id: 1, type: 'SameType', widgets_values: [7] }], links: [] },
    () => undefined, undefined, [{ schema, pack: 'example-pack', version: '1',
      rule: { from: 'SameType', cases: [{ to: 'SameType', inputs: {
        value: { kind: 'value', input: 'value', transform: { kind: 'scale', factor: 3, offset: 5 } },
      } }] },
    }])
  expect(imported.diagnostics).toEqual([])
  const document = imported.document!
  expect(document.graphs.g0!.nodes.n1!.values).toEqual({ value: 26 })
  expect(resolveImportedNodePacks(document, () => undefined)).toEqual([
    expect.objectContaining({ sourceClass: 'SameType', status: 'installable', pack: 'example-pack' }),
  ])
  expect(loadDocument(JSON.parse(JSON.stringify(document))).document).toEqual(document)
  expect(checkDocument(document)).toEqual([])
})

it('imports authored combo choices, drops the stored index, and keeps linked extra dependencies', () => {
  const combo = parseDinksterSchema('CustomCombo', {
    outputNode: true, additionalInputs: { kind: 'wildcard' },
    body: [
      { kind: 'input', id: 'choice', type: { kind: 'concrete', types: ['COMBO'] }, widget: { type: 'COMBO', editableOptions: true, optionsInput: 'options' } },
      { kind: 'input', id: 'options', type: { kind: 'list', element: { kind: 'concrete', types: ['STRING'] } }, required: false, hidden: true },
    ],
  }).schema!
  const source = parseDinksterSchema('Source', { body: [
    { kind: 'output', id: 'out', type: { kind: 'concrete', types: ['STRING'] } },
  ] }).schema!
  const resolver = (type: string) => type === 'CustomCombo' ? combo : type === 'Source' ? source : undefined
  for (const widgets of [
    ['outside', 7, 'duplicate', 'duplicate', '', false, 0],
    { choice: 'outside', index: 7, option88: 'duplicate', option2: 'duplicate', option_sparse: '', other: { kept: true } },
  ]) {
    const imported = importLitegraph({ nodes: [
      { id: 1, type: 'Source', outputs: [{ name: 'out', links: [1] }] },
      { id: 2, type: 'CustomCombo', inputs: [{ name: 'sparse.172', type: 'STRING', link: 1 }], widgets_values: widgets },
    ], links: [[1, 1, 0, 2, 0, 'STRING']] }, resolver)
    expect(errorsOf(imported.diagnostics)).toEqual([])
    expect(codesOf(imported.diagnostics)).toContain('import.combo.index')
    const node = imported.document!.graphs.g0!.nodes.n2!
    expect(node.additionalInputs).toEqual(['sparse.172'])
    expect(node.values).toEqual({ choice: 'outside' })
    expect(node.dynamic!.choice!.options).toEqual(Array.isArray(widgets) ? ['duplicate', 'duplicate', '', false, 0] : ['duplicate', 'duplicate', ''])
    if (!Array.isArray(widgets)) expect(node.ext!['importer.unknownWidgetValues']).toEqual({ other: { kept: true } })
    const reopened = loadDocument(JSON.parse(JSON.stringify(imported.document)))
    expect(reopened.document).toEqual(imported.document)
    expect(importLitegraph(reopened.document!.ext!['importer.comfyWorkflow'] as JsonObject, resolver).document).toEqual(imported.document)
    const compiled = compile({ document: reopened.document!, revision: 0, resolve: resolver, scope: { kind: 'full' }, connection: asConnectionId('combo'), schemaHash: 'combo', graphFeatures: ['typedLiteral'] })
    expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
    if (compiled.ok) expect(compiled.artifact.prompt.n2!.inputs).toEqual({ choice: 'outside', options: Array.isArray(widgets) ? ['duplicate', 'duplicate', '', 'false', '0'] : ['duplicate', 'duplicate', ''], 'sparse.172': ['n1', 0] })
  }
  const omitted = importLitegraph({ nodes: [{ id: 2, type: 'CustomCombo', widgets_values: ['outside'] }], links: [] }, resolver)
  expect(omitted.document!.graphs.g0!.nodes.n2!.values).toEqual({ choice: 'outside' })
  expect(omitted.document!.graphs.g0!.nodes.n2!.additionalInputs).toBeUndefined()
  expect(omitted.document!.graphs.g0!.nodes.n2!.dynamic!.choice!.options).toEqual([])
  expect(codesOf(omitted.diagnostics)).not.toContain('import.combo.index')
  const many = Array.from({ length: 152 }, (_, i) => `entry${i * 3}`)
  const large = importLitegraph({ nodes: [{ id: 2, type: 'CustomCombo', widgets_values: ['outside', -1, ...many] }], links: [] }, resolver)
  expect(large.document!.graphs.g0!.nodes.n2!.dynamic!.choice!.options).toEqual(many)
  expect(large.document!.graphs.g0!.nodes.n2!.values).toEqual({ choice: 'outside' })
  const text = importLitegraph({ nodes: [{ id: 2, type: 'CustomCombo', widgets_values: ['outside', '7'] }], links: [] }, resolver)
  expect(text.document!.graphs.g0!.nodes.n2!.values).toEqual({ choice: 'outside' })
  expect(codesOf(text.diagnostics)).toContain('import.combo.index')
})

// -- litegraph JSON builders --------------------------------------------------

interface LgIn {
  name: string
  type?: string
  link?: number | null
  widget?: { name: string }
}
interface LgOut {
  name: string
  type?: string
  links?: number[]
}
const lgNode = (
  id: number,
  type: string,
  o: {
    pos?: [number, number]
    size?: [number, number]
    color?: string
    mode?: number
    flags?: JsonObject
    title?: string
    inputs?: LgIn[]
    outputs?: LgOut[]
    widgets_values?: unknown
    properties?: JsonObject
  } = {},
) => ({
  id,
  type,
  pos: o.pos ?? [id * 100, 0],
  ...(o.size !== undefined ? { size: o.size } : {}),
  ...(o.color !== undefined ? { color: o.color } : {}),
  ...(o.mode !== undefined ? { mode: o.mode } : {}),
  ...(o.flags !== undefined ? { flags: o.flags } : {}),
  ...(o.title !== undefined ? { title: o.title } : {}),
  ...(o.inputs ? { inputs: o.inputs } : {}),
  ...(o.outputs ? { outputs: o.outputs } : {}),
  ...(o.widgets_values !== undefined ? { widgets_values: o.widgets_values } : {}),
  ...(o.properties !== undefined ? { properties: o.properties } : {}),
})

/** link tuple: [id, fromNode, fromSlot, toNode, toSlot, type] */
const lgLink = (id: number, fromNode: number, fromSlot: number, toNode: number, toSlot: number) =>
  [id, fromNode, fromSlot, toNode, toSlot, '*'] as const

const workflow = (nodes: unknown[], links: unknown[] = [], extra: JsonObject = {}): JsonObject =>
  ({ nodes, links, groups: [], version: 0.4, ...extra }) as unknown as JsonObject

/** CheckpointLoaderSimple(1) --CLIP--> CLIPTextEncode(2). */
const basicPair = (): JsonObject =>
  workflow(
    [
      lgNode(1, 'CheckpointLoaderSimple', {
        outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', links: [1] }, { name: 'dinkster.vae' }],
        widgets_values: ['v1-5-pruned-emaonly.safetensors'],
      }),
      lgNode(2, 'CLIPTextEncode', {
        inputs: [{ name: 'clip', link: 1 }],
        outputs: [{ name: 'dinkster.conditioning' }],
        widgets_values: ['a photo of a cat'],
      }),
    ],
    [lgLink(1, 1, 1, 2, 0)],
  )

const sdInput = (id: string, type: string, widgetType?: string): InputSpec => ({
  kind: 'input',
  id,
  type: { kind: 'concrete', name: type },
  optional: false,
  ...(widgetType !== undefined ? { widget: { widgetType, options: {} } } : {}),
})
const sdOutput = (id: string, type: string): OutputSpec => ({
  kind: 'output',
  id,
  type: { kind: 'concrete', name: type },
})
const sdSchema = (
  type: string,
  displayName: string,
  items: readonly (InputSpec | OutputSpec | NoteSpec)[],
  isOutputNode = false,
): NodeSchema => ({
  type,
  displayName,
  category: 'test',
  source: 'v3',
  isOutputNode,
  body: items,
})

const sd15Schemas = [
  sdSchema('CheckpointLoaderSimple', 'CheckpointLoaderSimple', [
    sdInput('ckpt_name', 'STRING', 'STRING'),
    sdOutput('model', 'core.model'),
    sdOutput('clip', 'core.clip'),
    sdOutput('vae', 'core.vae'),
  ]),
  sdSchema('CLIPTextEncode', 'CLIPTextEncode', [
    sdInput('clip', 'core.clip'),
    sdInput('text', 'STRING', 'STRING'),
    sdOutput('conditioning', 'core.conditioning'),
  ]),
  sdSchema('EmptyLatentImage', 'EmptyLatentImage', [
    sdInput('width', 'core.integer', 'INT'),
    sdInput('height', 'core.integer', 'INT'),
    sdInput('batch_size', 'core.integer', 'INT'),
    sdOutput('latent', 'LATENT'),
  ]),
  sdSchema('KSampler', 'KSampler', [
    sdInput('model', 'core.model'),
    sdInput('positive', 'core.conditioning'),
    sdInput('negative', 'core.conditioning'),
    sdInput('latent_image', 'LATENT'),
    sdInput('seed', 'core.integer', 'INT'),
    sdInput('steps', 'core.integer', 'INT'),
    sdInput('cfg', 'FLOAT', 'FLOAT'),
    sdInput('sampler_name', 'COMBO', 'COMBO'),
    sdInput('scheduler', 'COMBO', 'COMBO'),
    sdInput('denoise', 'FLOAT', 'FLOAT'),
    sdOutput('latent', 'LATENT'),
  ]),
  sdSchema('VAEDecode', 'VAEDecode', [
    sdInput('samples', 'LATENT'),
    sdInput('vae', 'core.vae'),
    sdOutput('image', 'IMAGE'),
  ]),
  sdSchema('SaveImage', 'SaveImage', [
    sdInput('images', 'IMAGE'),
    sdInput('filename_prefix', 'STRING', 'STRING'),
  ], true),
  sdSchema('PreviewImage', 'PreviewImage', [
    sdInput('images', 'IMAGE'),
    sdOutput('images', 'IMAGE'),
  ], true),
] as const

const sd15Resolve = (type: string): NodeSchema | undefined =>
  sd15Schemas.find((schema) => schema.type === type)

const schemaFromLitegraphNode = (node: any): NodeSchema => {
  const connectedInputs: InputSpec[] = (node.inputs ?? []).map((input: any) => sdInput(input.name, input.type ?? '*'))
  const connectedNames = new Set(connectedInputs.map((input) => input.id))
  const widgetInputs = Object.keys(node.widgets_values_named ?? {})
    .filter((name) => !connectedNames.has(name))
    .map((name) => sdInput(name, 'core.value', 'UNKNOWN'))
  const outputs = (node.outputs ?? []).map((output: any) => sdOutput(output.name.toLowerCase(), output.type ?? '*'))
  return {
    type: node.type,
    displayName: node.type,
    category: 'test fixture',
    source: 'v3',
    isOutputNode: outputs.length === 0,
    body: [...connectedInputs, ...widgetInputs, ...outputs],
  }
}

const sd15Workflow = (): JsonObject => workflow(
  [
    lgNode(1, 'CheckpointLoaderSimple', { outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip' }, { name: 'dinkster.vae' }], widgets_values: ['sd15.safetensors'] }),
    lgNode(2, 'CLIPTextEncode', { inputs: [{ name: 'foreign_clip' }], outputs: [{ name: 'dinkster.conditioning' }], widgets_values: ['positive'] }),
    lgNode(3, 'CLIPTextEncode', { inputs: [{ name: 'foreign_clip' }], outputs: [{ name: 'dinkster.conditioning' }], widgets_values: ['negative'] }),
    lgNode(4, 'EmptyLatentImage', { outputs: [{ name: 'LATENT' }], widgets_values: [512, 512, 1] }),
    lgNode(5, 'KSampler', {
      inputs: [{ name: 'm' }, { name: 'p' }, { name: 'n' }, { name: 'latent' }],
      outputs: [{ name: 'LATENT' }],
      widgets_values: [7, 20, 8, 'euler', 'normal', 1],
    }),
    lgNode(6, 'VAEDecode', { inputs: [{ name: 's' }, { name: 'v' }], outputs: [{ name: 'IMAGE' }] }),
    lgNode(7, 'SaveImage', { inputs: [{ name: 'pixels' }], widgets_values: ['Dinkster'] }),
    lgNode(8, 'PreviewImage', { inputs: [{ name: 'preview_pixels' }], outputs: [{ name: 'IMAGE' }] }),
  ],
  [
    lgLink(1, 1, 0, 5, 0),
    lgLink(2, 1, 1, 2, 0),
    lgLink(3, 1, 1, 3, 0),
    lgLink(4, 2, 0, 5, 1),
    lgLink(5, 3, 0, 5, 2),
    lgLink(6, 4, 0, 5, 3),
    lgLink(7, 5, 0, 6, 0),
    lgLink(8, 1, 2, 6, 1),
    lgLink(9, 6, 0, 7, 0),
    lgLink(10, 6, 0, 8, 0),
  ],
)

// -- basics -------------------------------------------------------------------

describe('basic translation', () => {
  it('retains an owned original workflow across native export and reopen', () => {
    const source = basicPair()
    const expected = JSON.parse(JSON.stringify(source)) as JsonObject
    const imported = importLitegraph(source, resolve)
    expect(imported.document!.ext?.['importer.comfyWorkflow']).toEqual(expected)
    ;(source as Record<string, unknown>)['extra'] = { changed: true }
    const reopened = loadDocument(JSON.parse(JSON.stringify(imported.document)))
    expect(reopened.document!.ext?.['importer.comfyWorkflow']).toEqual(expected)
    expect(Object.isFrozen(imported.document!.ext?.['importer.comfyWorkflow'])).toBe(true)
  })

  it('imports and compiles the official TRELLIS.2 Pixal3D workflow', () => {
    const official = readJson('fixtures/workflows/3d_pixal3d_trellis2_image_to_model.json') as JsonObject
    const nodes = (official as any).nodes as any[]
    expect(nodes).toHaveLength(66)

    const fixtureSchemas = new Map<string, NodeSchema>()
    for (const node of nodes) {
      if (resolve(node.type) || node.type === 'Note' || node.type === 'MarkdownNote') continue
      const schema = schemaFromLitegraphNode(node)
      fixtureSchemas.set(schema.type, schema)
    }
    const officialResolve = (type: string) => fixtureSchemas.get(type) ?? resolve(type)
    const imported = importLitegraph(official, officialResolve)

    expect(errorsOf(imported.diagnostics)).toEqual([])
    const graph = imported.document!.graphs[imported.document!.root]!
    expect(Object.keys(graph.nodes)).toHaveLength(66)
    for (const type of new Set<string>(nodes.map((node) => node.type))) {
      if (type === 'Note' || type === 'MarkdownNote') continue
      const authoredCount = nodes.filter((node) => node.type === type).length
      expect(Object.values(graph.nodes).filter((node) => node.type === type)).toHaveLength(authoredCount)
    }

    const pathTypes = Object.values(graph.nodes).map((node) => node.type)
    expect(pathTypes.filter((type) => type === 'CFGOverride')).toHaveLength(2)
    expect(pathTypes.filter((type) => type === 'RescaleCFG')).toHaveLength(2)
    expect(pathTypes.filter((type) => type === 'ModelSamplingSD3')).toHaveLength(1)

    const compiled = compile({
      document: imported.document!,
      revision: 1,
      resolve: officialResolve,
      scope: { kind: 'full' },
      connection: asConnectionId('trellis2-official'),
      schemaHash: 'trellis2-official-fixture',
    })
    expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
    if (compiled.ok)
      expect(Object.keys(compiled.artifact.prompt)).toHaveLength(63)
  })

  it('translates nodes, positions, links and ID-keyed widget values', () => {
    const { document, diagnostics } = importLitegraph(basicPair(), resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    expect(g.nodes['n1']!.type).toBe('CheckpointLoaderSimple')
    expect(g.nodes['n1']!.values).toEqual({ ckpt_name: 'v1-5-pruned-emaonly.safetensors' })
    expect(g.nodes['n2']!.values).toEqual({ text: 'a photo of a cat' })
    const link = Object.values(g.links)[0]!
    expect(link.from).toEqual({ node: 'n1', port: 'out1' }) // CLIP is output slot 1
    expect(link.to).toEqual({ node: 'n2', port: 'clip' })
    expect(document!.view.graphs[document!.root]!.nodes['n1']!.position).toEqual({ x: 100, y: 0 })
  })

  it('keeps node title overrides but drops default titles', () => {
    const json = workflow([
      lgNode(1, 'CheckpointLoaderSimple', { title: 'My Loader', widgets_values: ['x.safetensors'] }),
      lgNode(2, 'CLIPTextEncode', { title: 'CLIP Text Encode (Prompt)', widgets_values: ['y'] }),
    ])
    const { document } = importLitegraph(json, resolve)
    const g = document!.graphs[document!.root]!
    expect(g.nodes['n1']!.title).toBe('My Loader')
    expect(g.nodes['n2']!.title).toBeUndefined()
  })

  it('preserves SD1.5 classes while mapping positional ports through exact schemas', () => {
    const imported = importLitegraph(sd15Workflow(), sd15Resolve)
    expect(imported.diagnostics).toEqual([])
    const document = imported.document!
    const graph = document.graphs.g0!
    expect(Object.values(graph.nodes).map((node) => node.type)).toEqual([
      'CheckpointLoaderSimple',
      'CLIPTextEncode',
      'CLIPTextEncode',
      'EmptyLatentImage',
      'KSampler',
      'VAEDecode',
      'SaveImage',
      'PreviewImage',
    ])
    expect(graph.links.l4).toMatchObject({
      from: { node: 'n2', port: 'conditioning' },
      to: { node: 'n5', port: 'positive' },
    })
    expect(graph.links.l5).toMatchObject({
      from: { node: 'n3', port: 'conditioning' },
      to: { node: 'n5', port: 'negative' },
    })
    expect(graph.links.l9).toMatchObject({
      from: { node: 'n6', port: 'image' },
      to: { node: 'n7', port: 'images' },
    })
    expect(graph.links.l10).toMatchObject({
      from: { node: 'n6', port: 'image' },
      to: { node: 'n8', port: 'images' },
    })
    expect(graph.nodes.n8!.type).toBe('PreviewImage')
    expect(graph.nodes.n1!.values).toEqual({ ckpt_name: 'sd15.safetensors' })
    expect(graph.nodes.n2!.values).toEqual({ text: 'positive' })
    expect(graph.nodes.n3!.values).toEqual({ text: 'negative' })

    const reopened = loadDocument(JSON.parse(JSON.stringify(document)))
    expect(reopened.diagnostics).toEqual([])
    expect(reopened.document).toEqual(document)
    const compiled = compile({
      document: reopened.document!,
      revision: 1,
      resolve: sd15Resolve,
      scope: { kind: 'full' },
      connection: asConnectionId('c0'),
      schemaHash: 'sd15-test',
    })
    expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
    if (!compiled.ok) return
    expect(compiled.artifact.diagnostics).toEqual([])
    expect(compiled.artifact.prompt['n2']!.class_type).toBe('CLIPTextEncode')
    expect(compiled.artifact.prompt['n5']!.inputs['positive']).toEqual(['n2', 0])
    expect(compiled.artifact.prompt['n5']!.inputs['negative']).toEqual(['n3', 0])
  })

  it('preserves separate MiniMax H3 positive and negative conditioning nodes', () => {
    const h3Schemas = [
      sdSchema('H3Sources', 'H3Sources', [
        sdOutput('clip', 'core.clip'),
        sdOutput('vae', 'core.vae'),
        sdOutput('model', 'core.model'),
      ]),
      sdSchema('MiniMaxH3ImageToVideo', 'MiniMaxH3ImageToVideo', [
        sdInput('clip', 'core.clip'),
        sdInput('vae', 'core.vae'),
        sdInput('prompt', 'STRING', 'STRING'),
        sdInput('width', 'core.integer', 'INT'),
        sdInput('height', 'core.integer', 'INT'),
        sdInput('length', 'core.integer', 'INT'),
        sdOutput('conditioning', 'core.conditioning'),
        sdOutput('latent', 'LATENT'),
      ]),
      sdSchema('CFGGuider', 'CFGGuider', [
        sdInput('model', 'core.model'),
        sdInput('positive', 'core.conditioning'),
        sdInput('negative', 'core.conditioning'),
        sdOutput('guider', 'core.guider'),
      ]),
      sdSchema('GuiderSink', 'GuiderSink', [sdInput('guider', 'core.guider')], true),
    ] as const
    const h3Resolve = (type: string): NodeSchema | undefined =>
      h3Schemas.find((schema) => schema.type === type)
    const imported = importLitegraph(workflow([
      lgNode(1, 'H3Sources', {
        outputs: [
          { name: 'dinkster.clip', links: [1, 3] },
          { name: 'dinkster.vae', links: [2, 4] },
          { name: 'dinkster.model', links: [5] },
        ],
      }),
      lgNode(2, 'MiniMaxH3ImageToVideo', {
        inputs: [{ name: 'clip', link: 1 }, { name: 'vae', link: 2 }],
        outputs: [{ name: 'positive', links: [6] }, { name: 'LATENT' }],
        widgets_values: ['cinematic sunrise', 1344, 768, 124],
      }),
      lgNode(3, 'MiniMaxH3ImageToVideo', {
        inputs: [{ name: 'clip', link: 3 }, { name: 'vae', link: 4 }],
        outputs: [{ name: 'positive', links: [7] }, { name: 'LATENT' }],
        widgets_values: ['camera shake, artifacts', 1344, 768, 124],
      }),
      lgNode(4, 'CFGGuider', {
        inputs: [
          { name: 'model', link: 5 },
          { name: 'positive', link: 6 },
          { name: 'negative', link: 7 },
        ],
        outputs: [{ name: 'dinkster.guider', links: [8] }],
      }),
      lgNode(5, 'GuiderSink', { inputs: [{ name: 'guider', link: 8 }] }),
    ], [
      lgLink(1, 1, 0, 2, 0),
      lgLink(2, 1, 1, 2, 1),
      lgLink(3, 1, 0, 3, 0),
      lgLink(4, 1, 1, 3, 1),
      lgLink(5, 1, 2, 4, 0),
      lgLink(6, 2, 0, 4, 1),
      lgLink(7, 3, 0, 4, 2),
      lgLink(8, 4, 0, 5, 0),
    ]), h3Resolve)

    expect(imported.diagnostics).toEqual([])
    const document = imported.document!
    const graph = document.graphs.g0!
    expect(Object.values(graph.nodes).map((node) => node.type)).toEqual([
      'H3Sources',
      'MiniMaxH3ImageToVideo',
      'MiniMaxH3ImageToVideo',
      'CFGGuider',
      'GuiderSink',
    ])
    expect(graph.nodes.n2!.values).toEqual({
      prompt: 'cinematic sunrise', width: 1344, height: 768, length: 124,
    })
    expect(graph.nodes.n3!.values).toEqual({
      prompt: 'camera shake, artifacts', width: 1344, height: 768, length: 124,
    })
    expect(graph.links.l6).toMatchObject({
      from: { node: 'n2', port: 'conditioning' },
      to: { node: 'n4', port: 'positive' },
    })
    expect(graph.links.l7).toMatchObject({
      from: { node: 'n3', port: 'conditioning' },
      to: { node: 'n4', port: 'negative' },
    })

    const compiled = compile({
      document,
      revision: 1,
      resolve: h3Resolve,
      scope: { kind: 'full' },
      connection: asConnectionId('h3-conditioning-import'),
      schemaHash: 'h3-conditioning-import',
    })
    expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
    if (!compiled.ok) return
    expect(compiled.artifact.prompt['n2']!.inputs).not.toHaveProperty('negative_prompt')
    expect(compiled.artifact.prompt['n3']!.inputs).not.toHaveProperty('negative_prompt')
    expect(compiled.artifact.prompt['n4']!.inputs['positive']).toEqual(['n2', 0])
    expect(compiled.artifact.prompt['n4']!.inputs['negative']).toEqual(['n3', 0])
  })

  it('keeps an unresolved class raw and diagnosed', () => {
    const { document, diagnostics } = importLitegraph(
      workflow([lgNode(1, 'CLIPTextEncode', { widgets_values: ['text'] })]),
      () => undefined,
    )
    expect(document!.graphs.g0!.nodes.n1!.type).toBe('CLIPTextEncode')
    expect(document!.graphs.g0!.nodes.n1!.ext?.['importer.rawWidgetValues']).toEqual(['text'])
    expect(codesOf(diagnostics)).toContain('import.schema.missing')
  })

  it('keeps mixed converted-widget sockets from shifting ordinary positional inputs', () => {
    const mixed = sdSchema('Mixed', 'Mixed', [
      sdInput('model', 'core.model'),
      sdInput('seed', 'core.integer', 'INT'),
      sdInput('positive', 'core.conditioning'),
      { ...sdInput('forced', 'FLOAT', 'FLOAT'), forceInput: true },
      sdInput('negative', 'core.conditioning'),
    ])
    const source = sdSchema('Sources', 'Sources', [
      sdOutput('model', 'core.model'),
      sdOutput('integer', 'core.integer'),
      sdOutput('conditioning', 'core.conditioning'),
      sdOutput('float', 'FLOAT'),
    ])
    const localResolve = (type: string): NodeSchema | undefined =>
      [mixed, source].find((schema) => schema.type === type)
    const json = workflow(
      [
        lgNode(1, 'Sources', { outputs: [{ name: 'M' }, { name: 'I' }, { name: 'C' }, { name: 'F' }] }),
        lgNode(2, 'Mixed', {
          inputs: [
            { name: 'foreign_model' },
            // The foreign socket name collides with a different schema input;
            // widget.name is the authoritative converted-widget identity.
            { name: 'model', widget: { name: 'seed' } },
            { name: 'foreign_positive' },
            { name: 'foreign_forced' },
            { name: 'foreign_negative' },
          ],
        }),
      ],
      [
        lgLink(1, 1, 0, 2, 0),
        lgLink(2, 1, 1, 2, 1),
        lgLink(3, 1, 2, 2, 2),
        lgLink(4, 1, 3, 2, 3),
        lgLink(5, 1, 2, 2, 4),
      ],
    )
    const { document, diagnostics } = importLitegraph(json, localResolve)
    expect(diagnostics).toEqual([])
    expect(Object.values(document!.graphs.g0!.links).map((link) => link.to)).toEqual([
      { node: 'n2', port: 'model' },
      { node: 'n2', port: 'seed' },
      { node: 'n2', port: 'positive' },
      { node: 'n2', port: 'forced' },
      { node: 'n2', port: 'negative' },
    ])
  })
})

describe('serialized output slot identity', () => {
  const imageType = { kind: 'concrete', name: 'IMAGE' } as const
  const sink: NodeSchema = {
    type: 'OutputSink',
    displayName: 'Output Sink',
    category: 'test',
    source: 'v3',
    isOutputNode: true,
    body: [{ kind: 'input', id: 'image', type: imageType, optional: false }],
  }
  const counted: NodeSchema = {
    type: 'CountedSource',
    displayName: 'Counted Source',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [
      {
        kind: 'input',
        id: 'count',
        type: { kind: 'concrete', name: 'INT' },
        optional: false,
        widget: { widgetType: 'INT', options: {}, default: 0 },
      },
      {
        kind: 'group',
        id: 'results',
        value: { kind: 'output', id: 'result', type: imageType },
        keys: { kind: 'numbered', prefix: '', start: 0, pad: 0 },
        grows: { count: 'count' },
        minMembers: 0,
        maxMembers: 4,
      },
    ],
  }
  const countedResolve = (type: string): NodeSchema | undefined =>
    type === counted.type ? counted : type === sink.type ? sink : undefined

  it('uses serialized static output names before schema declaration order', () => {
    const source: NodeSchema = {
      type: 'NamedSource',
      displayName: 'Named Source',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [
        { ...sdOutput('left', 'IMAGE'), displayName: 'LEFT' },
        { ...sdOutput('right', 'IMAGE'), displayName: 'RIGHT' },
      ],
    }
    const imported = importLitegraph(workflow([
      lgNode(1, source.type, { outputs: [{ name: 'RIGHT', links: [1] }, { name: 'LEFT' }] }),
      lgNode(2, sink.type, { inputs: [{ name: 'image', link: 1 }] }),
    ], [lgLink(1, 1, 0, 2, 0)]), (type) => type === source.type ? source : type === sink.type ? sink : undefined)
    expect(imported.diagnostics).toEqual([])
    expect(imported.document!.graphs.g0!.links.l1!.from).toEqual({ node: 'n1', port: 'right' })
  })

  it('imports actual count-family members through direct links and named nets', () => {
    const imported = importLitegraph(workflow([
      lgNode(1, counted.type, {
        outputs: [
          { name: 'results.0' },
          { name: 'results.1', links: [1, 2] },
          { name: 'results.2' },
        ],
        widgets_values: [3],
      }),
      lgNode(2, sink.type, { inputs: [{ name: 'image', link: 1 }] }),
      lgNode(3, 'SetNode', {
        inputs: [{ name: 'value', link: 2 }], outputs: [{ name: '*' }], widgets_values: ['selected'],
      }),
      lgNode(4, 'GetNode', { outputs: [{ name: '*', links: [3] }], widgets_values: ['selected'] }),
      lgNode(5, sink.type, { inputs: [{ name: 'image', link: 3 }] }),
    ], [
      lgLink(1, 1, 1, 2, 0),
      lgLink(2, 1, 1, 3, 0),
      lgLink(3, 4, 0, 5, 0),
    ]), countedResolve)
    expect(imported.diagnostics).toEqual([
      expect.objectContaining({ code: 'import.net.converted', severity: 'info' }),
    ])
    const graph = imported.document!.graphs.g0!
    expect(graph.links.l1!.from).toEqual({ node: 'n1', port: 'results.1' })
    expect(Object.values(graph.nets)[0]!.source).toEqual({ node: 'n1', port: 'results.1' })
  })

  it('preserves a count-family member on a reroute driver', () => {
    const imported = importLitegraph(workflow([
      lgNode(1, counted.type, {
        outputs: [{ name: 'results.0', links: [1] }],
        widgets_values: [1],
      }),
      lgNode(2, 'Reroute', {
        inputs: [{ name: '', link: 1 }],
        outputs: [{ name: '*', links: [2] }],
      }),
      lgNode(3, sink.type, { inputs: [{ name: 'image', link: 2 }] }),
    ], [lgLink(1, 1, 0, 2, 0), lgLink(2, 2, 0, 3, 0)]), countedResolve)
    const graph = imported.document!.graphs.g0!
    expect(graph.links.l1!.from).toEqual({ node: 'n1', port: 'results.0' })
    expect(graph.links.l1!.to).toEqual({ reroute: 'r2' })
    expect(graph.links.l2!.from).toEqual({ reroute: 'r2' })
  })

  it('does not positionally reinterpret an invalid family member as a later static output', () => {
    const mixed: NodeSchema = {
      ...counted,
      body: [
        sdOutput('before', 'IMAGE'),
        ...counted.body,
        sdOutput('after', 'IMAGE'),
      ],
    }
    const imported = importLitegraph(workflow([
      lgNode(1, mixed.type, {
        outputs: [{ name: 'before' }, { name: 'results.0' }, { name: 'IMAGE', links: [1] }, { name: 'after' }],
        widgets_values: [2],
      }),
      lgNode(2, sink.type, { inputs: [{ name: 'image', link: 1 }] }),
    ], [lgLink(1, 1, 2, 2, 0)]), (type) => type === mixed.type ? mixed : countedResolve(type))
    expect(imported.document).toBeUndefined()
    expect(codesOf(errorsOf(imported.diagnostics))).toContain('import.link.outputSlot')
  })

  it('resolves API output slots after expansion and refuses an out-of-range member', () => {
    const prompt = (slot: number) => ({
      '1': { class_type: counted.type, inputs: { count: 2 } },
      '2': { class_type: sink.type, inputs: { image: ['1', slot] } },
    })
    const imported = importLitegraph(prompt(1), countedResolve)
    expect(Object.values(imported.document!.graphs.g0!.links)[0]!.from).toEqual({ node: 'n1', port: 'results.1' })
    const invalid = importLitegraph(prompt(2), countedResolve)
    expect(invalid.document).toBeUndefined()
    expect(codesOf(errorsOf(invalid.diagnostics))).toContain('import.link.outputSlot')
  })

  it('rejects families whose combined members exceed the shared budget', () => {
    const countedFamily = counted.body[1] as GroupSpec
    const overBudget: NodeSchema = {
      ...counted,
      body: [
        counted.body[0]!,
        { ...countedFamily, maxMembers: 512 },
        { ...countedFamily, id: 'masks', maxMembers: 512 },
      ],
    }
    const imported = importLitegraph(workflow([
      lgNode(1, overBudget.type, { outputs: [{ name: 'results.0', links: [1] }], widgets_values: [300] }),
      lgNode(2, sink.type, { inputs: [{ name: 'image', link: 1 }] }),
    ], [lgLink(1, 1, 0, 2, 0)]), (type) => type === overBudget.type ? overBudget : countedResolve(type))
    expect(imported.document).toBeUndefined()
    expect(codesOf(errorsOf(imported.diagnostics))).toContain('import.link.outputSlot')
  })

  it.each([
    ['missing slot', 'results.0', 1, 1],
    ['empty name', '', 0, 1],
    ['non-canonical suffix', 'results.01', 0, 2],
    ['member beyond count', 'results.1', 0, 1],
    ['unknown family', 'other.0', 0, 1],
  ])('rejects a linked %s', (_case, outputName, sourceSlot, count) => {
    const imported = importLitegraph(workflow([
      lgNode(1, counted.type, { outputs: [{ name: outputName, links: [1] }], widgets_values: [count] }),
      lgNode(2, sink.type, { inputs: [{ name: 'image', link: 1 }] }),
    ], [lgLink(1, 1, sourceSlot, 2, 0)]), countedResolve)
    expect(imported.document).toBeUndefined()
    expect(codesOf(errorsOf(imported.diagnostics))).toContain('import.link.outputSlot')
  })

  it.each([undefined, 1.5, -1, '0x2'])(
    'rejects a family member backed by the invalid stored count %s',
    (count) => {
      const imported = importLitegraph(workflow([
        lgNode(1, counted.type, {
          outputs: [{ name: 'results.0', links: [1] }],
          ...(count === undefined ? {} : { widgets_values: [count] }),
        }),
        lgNode(2, sink.type, { inputs: [{ name: 'image', link: 1 }] }),
      ], [lgLink(1, 1, 0, 2, 0)]), countedResolve)
      expect(imported.document).toBeUndefined()
      expect(codesOf(errorsOf(imported.diagnostics))).toContain('import.link.outputSlot')
    },
  )

  it('rejects output-family slots when the count input is linked', () => {
    const countSource: NodeSchema = {
      type: 'CountSource', displayName: 'Count Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'count', type: { kind: 'concrete', name: 'INT' } }],
    }
    const imported = importLitegraph(workflow([
      lgNode(1, countSource.type, { outputs: [{ name: 'count', links: [1] }] }),
      lgNode(2, counted.type, {
        inputs: [{ name: 'count', link: 1, widget: { name: 'count' } }],
        outputs: [{ name: 'results.0', links: [2] }],
        widgets_values: [1],
      }),
      lgNode(3, sink.type, { inputs: [{ name: 'image', link: 2 }] }),
    ], [lgLink(1, 1, 0, 2, 0), lgLink(2, 2, 0, 3, 0)]), (type) =>
      type === countSource.type ? countSource : countedResolve(type))
    expect(imported.document).toBeUndefined()
    expect(codesOf(errorsOf(imported.diagnostics))).toContain('import.link.outputSlot')
  })

  it('rejects an ambiguous serialized name for an unresolved source', () => {
    const imported = importLitegraph(workflow([
      lgNode(1, 'MissingSource', { outputs: [{ name: 'value', links: [1] }, { name: 'value' }] }),
      lgNode(2, sink.type, { inputs: [{ name: 'image', link: 1 }] }),
    ], [lgLink(1, 1, 0, 2, 0)]), countedResolve)
    expect(imported.document).toBeUndefined()
    expect(codesOf(errorsOf(imported.diagnostics))).toContain('import.link.outputSlot')
  })
})

// -- widget value mapping -----------------------------------------------------

describe('versioned node widget upgrades', () => {
  // Save Video as the node declares it: the prefix beside the mount, and the
  // codec and encoding mode shared by the container's options. ComfyUI's
  // hidden fallback codec is not a row of this node.
  const saveVideoSchema = (): NodeSchema => {
    const crf = (fallback: number, max: number) => ({ id: 'crf', kind: 'input', required: true, default: fallback,
      type: { kind: 'concrete', types: ['FLOAT'] }, widget: { type: 'NUMBER', min: 0, max, step: 1 } })
    const wire = {
      outputNode: true,
      body: [
        { kind: 'input', id: 'video', required: true, type: { kind: 'concrete', types: ['VIDEO'] } },
        { kind: 'row', rows: [
          { kind: 'input', id: 'filename_prefix', required: true, default: 'video/ComfyUI',
            type: { kind: 'concrete', types: ['STRING'] }, widget: { type: 'STRING', multiline: false } },
          { kind: 'input', id: 'mount', required: false, type: { kind: 'concrete', types: ['MOUNT'] }, widget: { type: 'MOUNT' } },
        ] },
        { kind: 'choice', id: 'format', options: [
          { key: 'auto', rows: [{ kind: 'use', id: 'codec' }] },
          { key: 'mp4', rows: [{ kind: 'use', id: 'codec' }] },
          { key: 'webm', rows: [{ kind: 'use', id: 'codec', only: ['auto', 'av1'] }] },
        ], shared: [{ kind: 'choice', id: 'codec', options: [
          { key: 'auto', rows: [] },
          { key: 'h264', rows: [{ kind: 'use', id: 'encoding' }] },
          { key: 'av1', rows: [{ kind: 'use', id: 'encoding', inside: [{ kind: 'use', id: 'crf', default: 24, widget: { type: 'NUMBER', min: 0, max: 63, step: 1 } }] }] },
        ], shared: [{ kind: 'choice', id: 'encoding', required: false, options: [
          { key: 'auto', rows: [] }, { key: 're-encode', rows: [crf(18, 51)] },
        ] }] }] },
      ],
    } as unknown as DinksterWireSchema
    return parseDinksterSchema('SaveVideo', wire).schema!
  }

  it.each([['auto', 'auto'], ['mp4', 'h264'], ['webm', 'av1']])('recognizes unlisted SaveVideo %s/%s layouts without inventing a source version', (format, codec) => {
    const schema = saveVideoSchema()
    const localResolve = (type: string) => type === schema.type ? schema : undefined
    for (const version of [undefined, '0.28.0', 'unknown']) for (const { widgets_values, recognized } of [
      { widgets_values: ['video/unversioned', format, codec], recognized: true },
      { widgets_values: ['video/unversioned', 'mp4'], recognized: false },
      { widgets_values: ['video/unversioned', 'webm', 'h264'], recognized: false },
      { widgets_values: ['video/unversioned', 'avi', codec], recognized: false },
      { widgets_values: ['video/unversioned', format, 'vp9'], recognized: false },
      { widgets_values: [format, 'video/unversioned', codec], recognized: false },
      { widgets_values: ['extra', 'video/unversioned', format, codec], recognized: false },
    ]) {
      const source = workflow([lgNode(1, 'SaveVideo', { properties: version === undefined ? {} : { ver: version }, widgets_values })])
      const before = JSON.stringify(source)
      const imported = importLitegraph(source, localResolve)
      expect(JSON.stringify(source)).toBe(before)
      expect(imported.document!.ext!['importer.comfyWorkflow']).toEqual(source)
      expect(Object.keys(imported.document!.graphs.g0!.nodes)).toEqual(['n1'])
      expect(codesOf(imported.diagnostics).includes('import.widgets.layoutInferred')).toBe(recognized)
      const marker = imported.document!.graphs.g0!.nodes.n1!.ext?.['importer.inferredWidgetLayout']
      if (recognized) {
        expect(marker).toEqual({ layout: 'SaveVideo:filename_prefix,format,codec', sourceVersion: version ?? null })
        expect(imported.diagnostics.find(d => d.code === 'import.widgets.layoutInferred')!.message).toContain(version === undefined ? 'absent' : JSON.stringify(version))
      } else expect(marker).toBeUndefined()
      const compiled = compile({ document: imported.document!, revision: 1, resolve: localResolve,
        scope: { kind: 'full' }, connection: asConnectionId('c0'), schemaHash: 'versionless-save-video' })
      expect(compiled.ok).toBe(recognized)
      if (compiled.ok) {
        expect(compiled.artifact.prompt.n1!.inputs).toEqual({ filename_prefix: 'video/unversioned' })
        // The three-widget layout predates the encoding mode, so a codec other than auto encodes automatically.
        expect(compiled.artifact.prompt.n1!.slotVariants).toEqual({
          format, 'format.codec': codec, ...(codec === 'auto' ? {} : { 'format.codec.encoding': 'auto' }),
        })
      }
    }
    const [video, row, choice] = schema.body
    for (const body of [
      [sdInput('extra', 'STRING', 'STRING'), ...schema.body],
      [video!, { kind: 'row' as const, rows: [sdInput('filename_prefix', 'INT', 'INT'), { ...sdInput('mount', 'MOUNT', 'MOUNT'), optional: true }] }, choice!],
    ]) {
      const drifted = { ...schema, body }
      const resolveDrifted = (type: string) => type === schema.type ? drifted : undefined
      const source = workflow([lgNode(1, 'SaveVideo', { properties: { ver: '0.28.0' }, widgets_values: ['video/unversioned', format, codec] })])
      const imported = importLitegraph(source, resolveDrifted)
      expect(codesOf(imported.diagnostics)).not.toContain('import.widgets.layoutInferred')
      expect(imported.document!.graphs.g0!.nodes.n1!.ext?.['importer.inferredWidgetLayout']).toBeUndefined()
    }
    // Rows are found by id, so drawing the format before the prefix changes nothing.
    const reordered = { ...schema, body: [video!, choice!, row!] }
    const resolveReordered = (type: string) => type === schema.type ? reordered : undefined
    const imported = importLitegraph(workflow([lgNode(1, 'SaveVideo', { widgets_values: ['video/unversioned', format, codec] })]), resolveReordered)
    expect(codesOf(imported.diagnostics)).toEqual(['import.widgets.layoutInferred'])
  })

  it('reads past the hidden fallback codec and keeps an appended mount in the last position', () => {
    const schema = saveVideoSchema()
    const localResolve = (type: string) => type === schema.type ? schema : undefined
    for (const [widgets_values, values, dynamic] of [
      [['video/a', 'mp4', 'h264', 're-encode', 20, 'auto'],
        { filename_prefix: 'video/a', 'format.codec.encoding.crf': 20 }, { format: 'mp4', 'format.codec': 'h264', 'format.codec.encoding': 're-encode' }],
      [['video/b', 'webm', 'av1', 're-encode', 30, 'h264', 're-encode', 22, 'outputs/b'],
        { filename_prefix: 'video/b', 'format.codec.encoding.crf': 30, mount: 'outputs/b' }, { format: 'webm', 'format.codec': 'av1', 'format.codec.encoding': 're-encode' }],
      [['video/c', 'auto', 'auto', 'av1', 'auto'],
        { filename_prefix: 'video/c' }, { format: 'auto', 'format.codec': 'auto' }],
    ] as const) {
      const imported = importLitegraph(workflow([lgNode(1, 'SaveVideo', { widgets_values })]), localResolve)
      expect(imported.diagnostics).toEqual([])
      const node = imported.document!.graphs.g0!.nodes.n1!
      expect(node.values).toEqual(values)
      expect(Object.fromEntries(Object.entries(node.dynamic ?? {}).map(([key, state]) => [key, state.selected]))).toEqual(dynamic)
    }
    // A value that is not a codec is no fallback codec: the mount takes it.
    const mounted = importLitegraph(workflow([lgNode(1, 'SaveVideo', { widgets_values: ['video/d', 'auto', 'auto', 'outputs/d'] })]), localResolve)
    expect(mounted.document!.graphs.g0!.nodes.n1!.values).toEqual({ filename_prefix: 'video/d', mount: 'outputs/d' })
  })

  it.each(['auto', 'h264', 'av1'])('upgrades SaveVideo 0.3.68 %s choices without shifting the prefix or changing the source', (codec) => {
    const schema = saveVideoSchema()
    const localResolve = (type: string) => type === schema.type ? schema : undefined
    const choices = { format: 'mp4', 'format.codec': codec, ...(codec === 'auto' ? {} : { 'format.codec.encoding': 'auto' }) }
    for (const version of ['0.3.68', 'unknown']) for (const expanded of [false, true]) {
      const widgets_values = ['video/Kandinsky5', 'mp4', codec, ...(expanded ? [...(codec === 'auto' ? [] : ['auto']), 'auto'] : [])]
      const source = workflow([lgNode(1, 'SaveVideo', { properties: { ver: version }, widgets_values })])
      const before = JSON.stringify(source)
      const imported = importLitegraph(source, localResolve)
      expect(JSON.stringify(source)).toBe(before)
      const compiled = compile({ document: imported.document!, revision: 1, resolve: localResolve,
        scope: { kind: 'full' }, connection: asConnectionId('c0'), schemaHash: 'save-video-upgrade' })
      expect(compiled.ok).toBe(true)
      if (compiled.ok) {
        const inferred = version === 'unknown' && !expanded
        expect(codesOf(imported.diagnostics)).toEqual(inferred ? ['import.widgets.layoutInferred'] : [])
        expect(compiled.artifact.prompt.n1!.inputs).toEqual({ filename_prefix: 'video/Kandinsky5' })
        expect(compiled.artifact.prompt.n1!.slotVariants).toEqual(choices)
      }
    }
    const widgets_values = { filename_prefix: 'video/keyed', ...choices, codec: 'av1', 'codec.encoding': 'auto' }
    const source = workflow([lgNode(1, 'SaveVideo', { properties: { ver: '0.3.68' }, widgets_values })])
    const before = JSON.stringify(source)
    const imported = importLitegraph(source, localResolve)
    expect(JSON.stringify(source)).toBe(before)
    expect(imported.diagnostics).toEqual([])
    const compiled = compile({ document: imported.document!, revision: 1, resolve: localResolve,
      scope: { kind: 'full' }, connection: asConnectionId('c0'), schemaHash: 'save-video-keyed' })
    expect(compiled.ok).toBe(true)
    if (compiled.ok) {
      expect(compiled.artifact.prompt.n1!.inputs).toEqual({ filename_prefix: 'video/keyed' })
      expect(compiled.artifact.prompt.n1!.slotVariants).toEqual(choices)
    }
  })

  it('selects the saved class and version without rewriting nodes, links or source JSON', () => {
    const producer: NodeSchema = {
      type: 'UpgradeSource', displayName: 'Upgrade source', category: 'test', source: 'v3', isOutputNode: false,
      body: [sdInput('first', 'INT', 'INT'), sdInput('second', 'INT', 'INT'), sdOutput('value', 'INT')],
    }
    const consumer: NodeSchema = {
      type: 'UpgradeSink', displayName: 'Upgrade sink', category: 'test', source: 'v3', isOutputNode: true,
      body: [sdInput('value', 'INT')],
    }
    const upgrades: ComfyNodeUpgradeTable = new Map([['UpgradeSource', new Map([
      ['0.1.0', (values) => Array.isArray(values) ? [values[1]!, values[0]!] : []],
    ])]])
    const resolveNative = (type: string) => type === producer.type ? producer : type === consumer.type ? consumer : undefined
    for (const nested of [false, true]) for (const version of ['0.1.0', '0.2.0', undefined]) {
      const graphSource = workflow([
        lgNode(1, producer.type, { widgets_values: [7, 29], properties: version ? { ver: version } : {}, outputs: [{ name: 'value', links: [1] }] }),
        lgNode(2, consumer.type, { properties: { ver: '0.1.0' }, inputs: [{ name: 'value', link: 1 }] }),
      ], [lgLink(1, 1, 0, 2, 0)])
      const source = nested ? workflow([], [], { definitions: { subgraphs: [
        { ...graphSource, id: 'inner', name: 'inner', inputs: [], outputs: [] },
      ] } }) : graphSource
      const before = JSON.stringify(source)
      const result = importLitegraph(source, resolveNative, upgrades)
      expect(result.diagnostics).toEqual([])
      expect(JSON.stringify(source)).toBe(before)
      const graph = result.document!.graphs[nested ? 'inner' : 'g0']!
      expect(Object.keys(graph.nodes)).toEqual(['n1', 'n2'])
      expect(Object.values(graph.nodes).map((node) => node.type)).toEqual(['UpgradeSource', 'UpgradeSink'])
      expect(graph.nodes.n1!.values).toEqual(version === '0.1.0' ? { first: 29, second: 7 } : { first: 7, second: 29 })
      expect(graph.nodes.n2!.values).toEqual({})
      expect(Object.values(graph.links)).toEqual([
        { id: 'l1', from: { node: 'n1', port: 'value' }, to: { node: 'n2', port: 'value' } },
      ])
    }
  })
})

describe('deprecated resize widget recovery', () => {
  it.each([false, true])('recovers named values without a predecessor schema, nested=%s', (nested) => {
    const inner = workflow([lgNode(1, 'ResizeImagesByLongerEdge', {
      properties: { ver: '0.5.1' }, widgets_values: [1536],
    })])
    const source = nested ? workflow([], [], { definitions: { subgraphs: [
      { ...inner, id: 'inner', name: 'inner', inputs: [], outputs: [] },
    ] } }) : inner
    const before = JSON.stringify(source)
    const imported = importLitegraph(source, () => undefined)
    expect(errorsOf(imported.diagnostics)).toEqual([])
    expect(imported.document!.graphs[nested ? 'inner' : 'g0']!.nodes.n1!.values).toEqual({ longer_edge: 1536 })
    expect(imported.document!.ext!['importer.comfyWorkflow']).toEqual(source)
    expect(JSON.stringify(source)).toBe(before)
  })

  it.each([
    ['0.5.1', { longer_edge: 1792 }, { longer_edge: 1792 }],
    ['0.6.0', [1536], {}],
    ['0.5.1', [1536, 512], {}],
    ['0.5.1', ['1536'], {}],
    ['0.5.1', [], {}],
  ])('preserves keyed values and leaves unsupported streams raw (%s, %j)', (version, widgets, expected) => {
    const source = workflow([lgNode(1, 'ResizeImagesByLongerEdge', {
      properties: { ver: version }, widgets_values: widgets,
    })])
    const imported = importLitegraph(source, () => undefined)
    const node = imported.document!.graphs.g0!.nodes.n1!
    expect(node.values).toEqual(expected)
    expect(node.ext!['importer.rawWidgetValues']).toEqual(widgets)
    expect(imported.document!.ext!['importer.comfyWorkflow']).toEqual(source)
  })
})

describe('positional widget mapping', () => {
  const ksampler = (widgets: unknown[]) =>
    workflow([
      lgNode(1, 'KSampler', {
        inputs: [
          { name: 'model' },
          { name: 'positive' },
          { name: 'negative' },
          { name: 'latent_image' },
        ],
        outputs: [{ name: 'LATENT' }],
        widgets_values: widgets,
      }),
    ])

  it('does not consume a positional widget value for a forceInput socket', () => {
    const schema = sdSchema('ForceThenLabel', 'ForceThenLabel', [
      { ...sdInput('forced', 'FLOAT', 'FLOAT'), forceInput: true },
      sdInput('label', 'STRING', 'STRING'),
    ])
    const { document, diagnostics } = importLitegraph(
      workflow([
        lgNode(1, 'ForceThenLabel', {
          inputs: [{ name: 'forced' }],
          widgets_values: ['kept'],
        }),
      ]),
      (type) => type === schema.type ? schema : undefined,
    )
    expect(diagnostics).toEqual([])
    expect(document!.graphs.g0!.nodes.n1!.values).toEqual({ label: 'kept' })
  })

  it('does not assign a saved resolution multiple to the display-only Note', () => {
    const schema = sdSchema('ResolutionSelector', 'Resolution Selector', [
      sdInput('aspect_ratio', 'COMBO', 'COMBO'),
      sdInput('megapixels', 'FLOAT', 'FLOAT'),
      { kind: 'note', id: 'preview', text: '1024 x 1024 pixels' },
      { ...sdInput('multiple', 'INT'), widget: { widgetType: 'INT', options: {}, default: 8 } },
    ], true)
    const localResolve = (type: string) => type === schema.type ? schema : undefined
    const source = workflow([lgNode(1, schema.type, { widgets_values: ['1:1 (Square)', 0.4, 32] })])
    const before = JSON.stringify(source)
    const imported = importLitegraph(source, localResolve)
    expect(JSON.stringify(source)).toBe(before)
    expect(imported.diagnostics).toEqual([])
    expect(imported.document!.graphs.g0!.nodes.n1!.values).toEqual({ aspect_ratio: '1:1 (Square)', megapixels: 0.4, multiple: 32 })
    const compiled = compile({ document: imported.document!, revision: 1, resolve: localResolve,
      scope: { kind: 'full' }, connection: asConnectionId('c0'), schemaHash: 'resolution-preview' })
    expect(compiled.ok).toBe(true)
    if (compiled.ok) expect(compiled.artifact.prompt.n1!.inputs.multiple).toBe(32)
  })

  it('skips a display-only Note in an Autogrow member template', () => {
    const schema: NodeSchema = { ...sdSchema('FamilyPreview', 'Family preview', [], true), body: [{
      kind: 'group', id: 'values', keys: { kind: 'named', names: ['a'] }, grows: 'link', minMembers: 1,
      member: [
        { kind: 'note', id: 'preview', text: '1024 x 1024 pixels' },
        { ...sdInput('multiple', 'INT'), widget: { widgetType: 'INT', options: {}, default: 8 } },
      ],
    }] }
    const localResolve = (type: string) => type === schema.type ? schema : undefined
    const imported = importLitegraph(workflow([lgNode(1, schema.type, { widgets_values: [32] })]), localResolve)
    expect(imported.diagnostics).toEqual([])
    expect(imported.document!.graphs.g0!.nodes.n1!.values).toEqual({ 'values.a.multiple': 32 })
    const compiled = compile({ document: imported.document!, revision: 1, resolve: localResolve,
      scope: { kind: 'full' }, connection: asConnectionId('c0'), schemaHash: 'family-preview' })
    expect(compiled.ok).toBe(true)
    if (compiled.ok) expect(compiled.artifact.prompt.n1!.inputs['values.a.multiple']).toBe(32)
  })

  it.each([[false, 'fixed'], [true, 'randomize']] as const)(
    'accepts a legacy boolean controller %s before a display-only Note',
    (legacy, mode) => {
      const schema = sdSchema('SeedPreview', 'Seed preview', [
        { ...sdInput('seed', 'INT'), widget: { widgetType: 'INT', options: {}, controller: 'after_generate' as const } },
        { kind: 'note', id: 'preview', text: '1024 x 1024 pixels' },
      ])
      const imported = importLitegraph(workflow([lgNode(1, schema.type, { widgets_values: [42, legacy] })]),
        (type) => type === schema.type ? schema : undefined)
      expect(imported.diagnostics).toEqual([])
      expect(imported.document!.graphs.g0!.nodes.n1!.values).toEqual({ seed: 42 })
      expect(imported.document!.graphs.g0!.nodes.n1!.controllers).toEqual({ seed: mode })
      const withBoolean = { ...schema, body: [...schema.body, sdInput('enabled', 'BOOLEAN', 'BOOLEAN')] }
      const ambiguous = importLitegraph(workflow([lgNode(1, schema.type, { widgets_values: [42, legacy] })]),
        (type) => type === schema.type ? withBoolean : undefined)
      expect(ambiguous.document).toBeUndefined()
      expect(codesOf(errorsOf(ambiguous.diagnostics))).toContain('import.controller.ambiguousBoolean')
    },
  )

  it('maps the controller extra after seed into node.controllers', () => {
    // KSampler widgets: seed, control_after_generate, steps, cfg,
    // sampler_name, scheduler, denoise
    const { document, diagnostics } = importLitegraph(
      ksampler([42, 'randomize', 20, 8.0, 'euler', 'normal', 1.0]),
      resolve,
    )
    expect(errorsOf(diagnostics)).toEqual([])
    const n = document!.graphs[document!.root]!.nodes['n1']!
    expect(n.values).toEqual({
      seed: 42,
      steps: 20,
      cfg: 8.0,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1.0,
    })
    expect(n.controllers).toEqual({ seed: 'randomize' })
  })

  it.each([[false, 'fixed'], [true, 'randomize']] as const)(
    'consumes the legacy boolean controller %s without shifting later values',
    (legacy, mode) => {
      const { document, diagnostics } = importLitegraph(
        ksampler([42, legacy, 23, 7.5, 'euler', 'normal', 0.8]),
        resolve,
      )
      expect(diagnostics).toEqual([])
      const node = document!.graphs[document!.root]!.nodes.n1!
      expect(node.controllers).toEqual({ seed: mode })
      expect(node.values).toEqual({ seed: 42, steps: 23, cfg: 7.5, sampler_name: 'euler', scheduler: 'normal', denoise: 0.8 })
    },
  )

  it('tolerates a missing controller extra (older serializations)', () => {
    const { document, diagnostics } = importLitegraph(
      ksampler([42, 20, 8.0, 'euler', 'normal', 1.0]),
      resolve,
    )
    // No mode string after seed: 20 must land on steps, not be eaten.
    const n = document!.graphs[document!.root]!.nodes['n1']!
    expect(n.values['seed']).toBe(42)
    expect(n.values['steps']).toBe(20)
    expect(n.controllers).toBeUndefined()
    expect(errorsOf(diagnostics)).toEqual([])
  })

  it('refuses ambiguous boolean controllers rather than shifting a following BOOLEAN input', () => {
    const seed = { ...sdInput('seed', 'INT', 'INT'), widget: { widgetType: 'INT', options: {}, controller: 'after_generate' as const } }
    const enabled = sdInput('enabled', 'BOOLEAN', 'BOOLEAN')
    for (const nested of [false, true]) {
      const schema: NodeSchema = { ...sdSchema('BooleanAfterSeed', 'Boolean after seed', []), body: nested ? [
        { kind: 'choice', id: 'mode', required: true, shared: [], options: [{ key: 'seeded', rows: [seed] }] }, enabled,
      ] : [seed, enabled] }
      const resolveSchema = (type: string) => type === schema.type ? schema : undefined
      const prefix = nested ? ['seeded'] : []
      for (const tail of [[true], [false], [false, true]]) {
        const result = importLitegraph(workflow([lgNode(1, schema.type, { widgets_values: [...prefix, 42, ...tail] })]), resolveSchema)
        expect(result.document).toBeUndefined()
        expect(codesOf(errorsOf(result.diagnostics))).toContain('import.controller.ambiguousBoolean')
      }
      const explicit = importLitegraph(workflow([lgNode(1, schema.type, { widgets_values: [...prefix, 42, 'fixed', true] })]), resolveSchema)
      expect(explicit.diagnostics).toEqual([])
      expect(explicit.document!.graphs.g0!.nodes.n1!.values.enabled).toBe(true)
      expect(Object.values(explicit.document!.graphs.g0!.nodes.n1!.controllers!)).toEqual(['fixed'])
    }
  })

  it('reports missing positional values instead of inventing them', () => {
    const { document, diagnostics } = importLitegraph(ksampler([42, 'fixed']), resolve)
    const n = document!.graphs[document!.root]!.nodes['n1']!
    expect(n.values).toEqual({ seed: 42 })
    expect(n.controllers).toEqual({ seed: 'fixed' })
    expect(codesOf(diagnostics)).toContain('import.widgets.missing')
  })

  it('keeps excess positional values silently instead of shifting them', () => {
    const { document, diagnostics } = importLitegraph(
      ksampler([42, 'fixed', 20, 8.0, 'euler', 'normal', 1.0, 'EXTRA1', 'EXTRA2']),
      resolve,
    )
    const n = document!.graphs[document!.root]!.nodes['n1']!
    expect(n.values['denoise']).toBe(1.0)
    expect(n.ext?.['importer.rawWidgetValues']).toBeUndefined()
    expect(n.ext?.['importer.excessWidgetValues']).toEqual(['EXTRA1', 'EXTRA2'])
    expect(diagnostics).toEqual([])
  })

  it('imports keyed (object-form) widget values directly', () => {
    const json = workflow([
      lgNode(1, 'CLIPTextEncode', {
        widgets_values: { text: 'hello', bogus: 1 },
      }),
    ])
    const { document, diagnostics } = importLitegraph(json, resolve)
    const n = document!.graphs[document!.root]!.nodes['n1']!
    expect(n.values).toEqual({ text: 'hello' })
    expect(n.ext?.['importer.unknownWidgetValues']).toEqual({ bogus: 1 })
    expect(diagnostics).toEqual([])
  })

  it('normalizes numeric strings according to legacy widget schemas', () => {
    const schema = sdSchema('dinkster.numeric', 'Numeric', [
      sdInput('count', 'INT', 'INT'),
      sdInput('strength', 'FLOAT', 'FLOAT'),
    ])
    const localResolve = (type: string) => type === schema.type ? schema : undefined
    const positional = importLitegraph(workflow([
      lgNode(1, schema.type, { widgets_values: ['1536', '1.25e-1'] }),
    ]), localResolve)
    const keyed = importLitegraph(workflow([
      lgNode(1, schema.type, { widgets_values: { count: '2048', strength: '.5' } }),
    ]), localResolve)
    expect(positional.document!.graphs.g0!.nodes.n1!.values).toEqual({ count: 1536, strength: 0.125 })
    expect(keyed.document!.graphs.g0!.nodes.n1!.values).toEqual({ count: 2048, strength: 0.5 })
  })

  it.each([
    ['positional', ['daily/render', 'png', 'archive']],
    ['keyed', { filename_prefix: 'daily/render', format: 'png', mount: 'archive' }],
  ] as const)('preserves independent prefix and mount values from %s widgets through compilation', (_label, widgets_values) => {
    // The mount is drawn beside the prefix but was appended after the
    // node's original widgets, so it takes the last position.
    const schema: NodeSchema = { ...sdSchema('SaveImage', 'SaveImage', [], true), body: [
      { kind: 'row', rows: [
        sdInput('filename_prefix', 'STRING', 'STRING'),
        { ...sdInput('mount', 'MOUNT', 'MOUNT'), optional: true, widget: { widgetType: 'MOUNT', options: {}, default: null } },
      ] },
      sdInput('format', 'STRING', 'STRING'),
    ] }
    const localResolve = (type: string) => type === schema.type ? schema : undefined
    const imported = importLitegraph(workflow([lgNode(1, schema.type, { widgets_values })]), localResolve)
    expect(imported.diagnostics).toEqual([])
    expect(imported.document!.graphs.g0!.nodes.n1!.values).toEqual({ filename_prefix: 'daily/render', format: 'png', mount: 'archive' })
    const reopened = loadDocument(JSON.parse(JSON.stringify(imported.document)))
    const compiled = compile({
      document: reopened.document!, revision: 1, resolve: localResolve,
      scope: { kind: 'full' }, connection: asConnectionId('c0'), schemaHash: 'save-inputs-test',
    })
    expect(compiled.ok).toBe(true)
    if (compiled.ok) expect(compiled.artifact.prompt.n1!.inputs).toEqual({ filename_prefix: 'daily/render', format: 'png', mount: 'archive' })
  })

  it('imports ColorTransfer DynamicCombo selection without shifting strength', () => {
    const floatSource: NodeSchema = {
      type: 'FloatSource',
      displayName: 'Float Source',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [{ kind: 'output', id: 'out0', type: { kind: 'concrete', name: 'FLOAT' } }],
    }
    const localResolve = (type: string) => type === floatSource.type ? floatSource : resolve(type)
    const json = workflow(
      [
        lgNode(1, 'ColorTransfer', {
          inputs: [{ name: 'image_target' }, { name: 'image_ref' }, { name: 'strength', link: 1 }],
          outputs: [{ name: 'image' }],
          widgets_values: ['reinhard_lab', 'uniform', 0.75],
        }),
        lgNode(2, floatSource.type, { outputs: [{ name: 'FLOAT', links: [1] }] }),
      ],
      [lgLink(1, 2, 0, 1, 2)],
    )
    const { document, diagnostics } = importLitegraph(json, localResolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const imported = document!.graphs[document!.root]!.nodes['n1']!
    expect(imported.values).toEqual({ method: 'reinhard_lab', strength: 0.75 })
    expect(imported.dynamic).toEqual({ source_stats: { selected: 'uniform' } })
    expect(imported.ext?.['importer.excessWidgetValues']).toBeUndefined()

    const reloaded = loadDocument(JSON.parse(JSON.stringify(document)))
    expect(errorsOf(reloaded.diagnostics)).toEqual([])
    const loaded = reloaded.document!.graphs[reloaded.document!.root]!.nodes['n1']!
    const elaborated = elaborateInterface(localResolve('ColorTransfer')!, loaded)
    expect(elabInputsOf(elaborated).find((item) => item.origin.kind === 'selector')?.derivedValue).toBe('uniform')
    expect(elabInputsOf(elaborated).map((item) => item.address.port)).toContain('strength')
    const solved = solveGraphTypes(reloaded.document!.graphs[reloaded.document!.root]!, localResolve)
    expect(solved.diagnostics).toEqual([])
    expect([...solved.linkVerdicts.values()]).toEqual(['ok'])
  })

  it('keeps ResizeImageMaskNode selector, active branch, and trailing combo aligned', () => {
    const localResolve = (type: string) => type === resizeImageMaskSchema.type ? resizeImageMaskSchema : undefined
    const { document, diagnostics } = importLitegraph(
      workflow([lgNode(1, resizeImageMaskSchema.type, {
        widgets_values: ['bicubic', 'scale dimensions', 640, 480, 'disabled'],
      })]),
      localResolve,
    )
    expect(errorsOf(diagnostics)).toEqual([])
    const imported = document!.graphs[document!.root]!.nodes.n1!
    expect(imported.dynamic).toEqual({ resize_type: { selected: 'scale dimensions' } })
    expect(imported.values).toEqual({
      scale_method: 'bicubic',
      'resize_type.width': 640,
      'resize_type.height': 480,
      'resize_type.crop': 'disabled',
    })
    expect(imported.ext?.['importer.excessWidgetValues']).toBeUndefined()

    const reloaded = loadDocument(JSON.parse(JSON.stringify(document)))
    expect(errorsOf(reloaded.diagnostics)).toEqual([])
    const inputs = elabInputsOf(elaborateInterface(resizeImageMaskSchema, reloaded.document!.graphs[reloaded.document!.root]!.nodes.n1!))
    expect(inputs.map((input) => input.address.port)).toEqual([
      'input',
      'scale_method',
      'resize_type',
      'resize_type.width',
      'resize_type.height',
      'resize_type.crop',
    ])
    expect(inputs.find((input) => input.address.port === 'scale_method')?.derivedValue).toBeUndefined()
  })

  it('recursively imports nested DynamicCombo values and controller companion state', () => {
    const widget = (id: string, widgetType: string, controller = false): InputSpec => ({
      kind: 'input',
      id,
      type: { kind: 'concrete', name: widgetType },
      optional: false,
      widget: { widgetType, options: {}, ...(controller ? { controller: 'after_generate' } : {}) },
    })
    const nestedSchema: NodeSchema = {
      type: 'NestedCombos',
      displayName: 'Nested Combos',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [
        {
          kind: 'choice',
          id: 'model',
          required: true,
          shared: [],
          options: [{
            key: 'outer',
            rows: [
              widget('prompt', 'STRING'),
              {
                kind: 'choice',
                id: 'mode',
                required: true,
                shared: [],
                options: [{ key: 'fine', rows: [widget('quality', 'INT', true)] }],
              },
            ],
          }],
        },
        widget('seed', 'INT'),
      ],
    }
    const nestedResolve = (type: string) => type === nestedSchema.type ? nestedSchema : undefined
    const { document, diagnostics } = importLitegraph(
      workflow([lgNode(1, nestedSchema.type, { widgets_values: ['outer', 'describe scene', 'fine', 9, 'increment', 42] })]),
      nestedResolve,
    )
    expect(errorsOf(diagnostics)).toEqual([])
    const imported = document!.graphs[document!.root]!.nodes['n1']!
    expect(imported.dynamic).toEqual({
      model: { selected: 'outer' },
      'model.mode': { selected: 'fine' },
    })
    expect(imported.values).toEqual({
      'model.prompt': 'describe scene',
      'model.mode.quality': 9,
      seed: 42,
    })
    expect(imported.controllers).toEqual({ 'model.mode.quality': 'increment' })
    expect(imported.ext?.['importer.excessWidgetValues']).toBeUndefined()

    const reloaded = loadDocument(JSON.parse(JSON.stringify(document)))
    expect(errorsOf(reloaded.diagnostics)).toEqual([])
    const loaded = reloaded.document!.graphs[reloaded.document!.root]!.nodes['n1']!
    expect(elabInputsOf(elaborateInterface(nestedSchema, loaded)).map((item) => item.address.port)).toEqual([
      'model',
      'model.prompt',
      'model.mode',
      'model.mode.quality',
      'seed',
    ])
    expect(solveGraphTypes(reloaded.document!.graphs[reloaded.document!.root]!, nestedResolve).diagnostics).toEqual([])
  })

  it('stops at an unknown DynamicCombo selector and parks the unaligned tail', () => {
    const schema = resolve('ColorTransfer')!
    const { document, diagnostics } = importLitegraph(
      workflow([lgNode(1, 'ColorTransfer', { widgets_values: ['mkl_lab', 'not-a-branch', 0.25] })]),
      () => schema,
    )
    const imported = document!.graphs[document!.root]!.nodes['n1']!
    expect(imported.values).toEqual({ method: 'mkl_lab' })
    expect(imported.dynamic).toBeUndefined()
    expect(imported.ext?.['importer.excessWidgetValues']).toEqual([0.25])
    expect(codesOf(diagnostics)).toContain('import.dynamic.unknownSelector')
    expect(elabInputsOf(elaborateInterface(schema, imported)).find((item) => item.origin.kind === 'selector')?.derivedValue).toBe('per_frame')
  })

  it('stops at nested Autogrow and parks all remaining positional values', () => {
    const autogrowSchema: NodeSchema = {
      type: 'ComboGrow',
      displayName: 'Combo Grow',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [{
        kind: 'choice',
        id: 'model',
        required: true,
        shared: [],
        options: [{
          key: 'many',
          rows: [
            { kind: 'input', id: 'prompt', type: { kind: 'concrete', name: 'STRING' }, optional: false, widget: { widgetType: 'STRING', options: {} } },
            {
              kind: 'group',
              id: 'strengths',
              value: { kind: 'input', id: 'strength', type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } },
              keys: { kind: 'numbered', prefix: 'strength', start: 0, pad: 0 },
              grows: 'link',
              minMembers: 0,
            },
            { kind: 'input', id: 'after', type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } },
          ],
        }],
      }],
    }
    const { document, diagnostics } = importLitegraph(
      workflow([lgNode(1, autogrowSchema.type, { widgets_values: ['many', 'before grow', 7, 8] })]),
      () => autogrowSchema,
    )
    const imported = document!.graphs[document!.root]!.nodes['n1']!
    expect(imported.values).toEqual({ 'model.prompt': 'before grow' })
    expect(imported.ext?.['importer.excessWidgetValues']).toEqual([7, 8])
    expect(codesOf(diagnostics)).toContain('import.dynamic.autogrowUnsupported')
  })
})

// -- Autogrow endpoint reconstruction ----------------------------------------

describe('Autogrow endpoint reconstruction', () => {
  const imageType = { kind: 'concrete', name: 'IMAGE' } as const
  const imageSource: NodeSchema = {
    type: 'ImageSource',
    displayName: 'Image Source',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [{ kind: 'output', id: 'image', type: imageType }],
  }
  const input = (id: string): InputSpec => ({ kind: 'input', id, type: imageType, optional: false })

  const importFamily = (
    schema: NodeSchema,
    inputNames: string[],
    authoredType = schema.type,
  ) => {
    const sources = inputNames.map((_, index) => lgNode(index + 1, imageSource.type, {
      outputs: [{ name: 'IMAGE', links: [index + 1] }],
    }))
    const targetId = sources.length + 1
    const target = lgNode(targetId, authoredType, {
      inputs: inputNames.map((name, index) => ({ name, link: index + 1 })),
    })
    const links = inputNames.map((_, index) => lgLink(index + 1, index + 1, 0, targetId, index))
    const localResolve = (type: string) => type === imageSource.type ? imageSource : type === authoredType ? schema : undefined
    return {
      ...importLitegraph(
        workflow([...sources, target], links),
        localResolve,
      ),
      localResolve,
      targetId,
    }
  }

  it('reconstructs scoped prefix members in authored input order', () => {
    const schema: NodeSchema = {
      type: 'ComfyAndNode',
      displayName: 'Comfy And',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [{
        kind: 'group',
        id: 'values',
        value: input('value'),
        keys: { kind: 'numbered', prefix: 'value', start: 1, pad: 0 },
        grows: 'link',
        minMembers: 1,
      }],
    }
    const { document, diagnostics, targetId } = importFamily(
      schema,
      ['values.value2', 'values.value1'],
      'ComfyAndNode',
    )
    expect(errorsOf(diagnostics)).toEqual([])
    const graph = document!.graphs[document!.root]!
    expect(graph.nodes[`n${targetId}`]!.dynamic).toEqual({
      values: { members: ['value2', 'value1'], seq: 2 },
    })
    expect(Object.values(graph.links).map((link) => link.to)).toEqual([
      { node: `n${targetId}`, port: 'values.value2' },
      { node: `n${targetId}`, port: 'values.value1' },
    ])
  })

  it('preserves scoped named members in authored input order', () => {
    const schema: NodeSchema = {
      type: 'ComfyMathExpression',
      displayName: 'Comfy Math Expression',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [{
        kind: 'group',
        id: 'values',
        value: input('value'),
        keys: { kind: 'named', names: ['a', 'b'] },
        grows: 'link',
        minMembers: 1,
      }],
    }
    const { document, diagnostics, targetId } = importFamily(
      schema,
      ['values.b', 'values.a'],
      'ComfyMathExpression',
    )
    expect(errorsOf(diagnostics)).toEqual([])
    const graph = document!.graphs.g0!
    expect(graph.nodes[`n${targetId}`]!.dynamic).toEqual({
      values: { members: ['b', 'a'] },
    })
    expect(Object.values(graph.links).map((link) => link.to)).toEqual([
      { node: `n${targetId}`, port: 'values.b' },
      { node: `n${targetId}`, port: 'values.a' },
    ])
  })

  it('does not classify static inputs as unknown family members', () => {
    const schema: NodeSchema = {
      type: 'MixedInputs',
      displayName: 'Mixed Inputs',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [
        input('fixed'),
        {
          kind: 'group',
          id: 'values',
          value: input('value'),
          keys: { kind: 'numbered', prefix: 'value', start: 1, pad: 0 },
          grows: 'link',
          minMembers: 1,
        },
      ],
    }
    const { document, diagnostics, targetId } = importFamily(schema, ['fixed'], 'MixedInputs')
    expect(codesOf(diagnostics)).not.toContain('import.dynamic.autogrowWireUnknown')
    expect(document!.graphs.g0!.links.l1!.to).toEqual({ node: `n${targetId}`, port: 'fixed' })
  })

  it('decodes positional and keyed widgets for scoped named members', () => {
    const scalar: InputSpec = {
      kind: 'input',
      id: 'value',
      type: { kind: 'concrete', name: 'FLOAT' },
      optional: false,
      widget: { widgetType: 'FLOAT', options: {}, default: 0 },
    }
    const schema: NodeSchema = {
      type: 'ComfyMathExpression',
      displayName: 'Comfy Math Expression',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [{
        kind: 'group',
        id: 'values',
        value: scalar,
        keys: { kind: 'named', names: ['a', 'b'] },
        grows: 'link',
        minMembers: 1,
      }],
    }
    const resolveSchema = (type: string) => type === schema.type ? schema : undefined
    const positional = importLitegraph(workflow([
      lgNode(1, 'ComfyMathExpression', {
        inputs: [{ name: 'values.b' }, { name: 'values.a' }],
        widgets_values: [2, 1],
      }),
    ]), resolveSchema)
    expect(codesOf(positional.diagnostics)).not.toContain('import.dynamic.autogrowUnsupported')
    expect(positional.document!.graphs.g0!.nodes.n1).toMatchObject({
      dynamic: { values: { members: ['b', 'a'] } },
      values: { 'values.b': 2, 'values.a': 1 },
    })

    const keyed = importLitegraph(workflow([
      lgNode(1, 'ComfyMathExpression', {
        inputs: [{ name: 'values.b' }, { name: 'values.a' }],
        widgets_values: { 'values.b': 3, 'values.a': 4 },
      }),
    ]), resolveSchema)
    expect(codesOf(keyed.diagnostics)).not.toContain('import.widgets.unknownKeys')
    expect(keyed.document!.graphs.g0!.nodes.n1).toMatchObject({
      dynamic: { values: { members: ['b', 'a'] } },
      values: { 'values.b': 3, 'values.a': 4 },
    })
  })

  it('reconstructs prefix-family image0/image1 links as ordered persisted members', () => {
    const schema: NodeSchema = {
      type: 'ImageBatch', displayName: 'Image Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'images', value: input('image'),
        keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 }, grows: 'link', minMembers: 0,
      }],
    }
    const { document, diagnostics, localResolve, targetId } = importFamily(schema, ['images.image0', 'images.image1'])
    expect(errorsOf(diagnostics)).toEqual([])
    const graph = document!.graphs[document!.root]!
    expect(graph.nodes[`n${targetId}`]!.dynamic).toEqual({ images: { members: ['image0', 'image1'], seq: 2 } })
    expect(Object.values(graph.links).map((link) => link.to)).toEqual([
      { node: `n${targetId}`, port: 'images.image0' },
      { node: `n${targetId}`, port: 'images.image1' },
    ])
    const solved = solveGraphTypes(graph, localResolve)
    expect(solved.diagnostics.filter((diagnostic) => diagnostic.code === 'solve.portMissing')).toEqual([])
    expect([...solved.linkVerdicts.values()]).toEqual(['ok', 'ok'])

    // Imported identities remain retired after their links are removed and
    // the user explicitly compacts. The next affordance must not recycle image0.
    const store = new DocumentStore(document!, coreCommandRegistry())
    for (const linkId of Object.keys(graph.links))
      expect(store.dispatch({ command: 'link.disconnect', params: { graphId: graph.id, linkId } }).ok).toBe(true)
    expect(store.dispatch({
      command: 'dynamic.compact',
      params: { graphId: graph.id, nodeId: `n${targetId}` },
    }).ok).toBe(true)
    const elaborated = elaborateInterface(schema, store.doc.graphs[graph.id]!.nodes[`n${targetId}`]!)
    expect(elabInputsOf(elaborated).find((item) => item.origin.kind === 'member' && item.origin.ghost)?.address.port)
      .toBe('images.image2')
  })

  it('reconstructs grouped prefix and named-family wire variants', () => {
    const grouped: NodeSchema = {
      type: 'GroupedInputs', displayName: 'Grouped Inputs', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'items', member: [input('image'), input('mask')],
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, grows: 'link', minMembers: 0,
      }],
    }
    const groupedResult = importFamily(grouped, ['items.item0.image', 'items.mask0'])
    const groupedGraph = groupedResult.document!.graphs[groupedResult.document!.root]!
    expect(groupedGraph.nodes[`n${groupedResult.targetId}`]!.dynamic).toEqual({ items: { members: ['item0'], seq: 1 } })
    expect(Object.values(groupedGraph.links).map((link) => link.to)).toEqual([
      { node: `n${groupedResult.targetId}`, port: 'items.item0.image' },
      { node: `n${groupedResult.targetId}`, port: 'items.item0.mask' },
    ])
    expect(solveGraphTypes(groupedGraph, groupedResult.localResolve).diagnostics.filter((d) => d.code === 'solve.portMissing')).toEqual([])

    const named: NodeSchema = {
      type: 'NamedInputs', displayName: 'Named Inputs', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'channels', member: [input('image'), input('mask')],
        keys: { kind: 'named', names: ['left', 'right'] }, grows: 'link', minMembers: 0,
      }],
    }
    const namedResult = importFamily(named, ['channels.right.image', 'channels.left.mask'])
    const namedGraph = namedResult.document!.graphs[namedResult.document!.root]!
    expect(namedGraph.nodes[`n${namedResult.targetId}`]!.dynamic).toEqual({ channels: { members: ['right', 'left'] } })
    expect(Object.values(namedGraph.links).map((link) => link.to)).toEqual([
      { node: `n${namedResult.targetId}`, port: 'channels.right.image' },
      { node: `n${namedResult.targetId}`, port: 'channels.left.mask' },
    ])
    expect(solveGraphTypes(namedGraph, namedResult.localResolve).diagnostics.filter((d) => d.code === 'solve.portMissing')).toEqual([])
  })

  it('reconstructs an Autogrow family inside an active DynamicCombo', () => {
    const schema: NodeSchema = {
      type: 'ComboBatch', displayName: 'Combo Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'choice', id: 'mode', required: true, shared: [], options: [{
          key: 'batch', rows: [{
            kind: 'group', id: 'images', value: input('image'),
            keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 }, grows: 'link', minMembers: 0,
          }],
        }],
      }],
    }
    const source = lgNode(1, imageSource.type, { outputs: [{ name: 'IMAGE', links: [1] }] })
    const target = lgNode(2, schema.type, {
      inputs: [{ name: 'mode.images.image0', link: 1 }],
      widgets_values: ['batch'],
    })
    const localResolve = (type: string) => type === imageSource.type ? imageSource : type === schema.type ? schema : undefined
    const { document, diagnostics } = importLitegraph(workflow([source, target], [lgLink(1, 1, 0, 2, 0)]), localResolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const graph = document!.graphs[document!.root]!
    expect(graph.nodes['n2']!.values).toEqual({})
    expect(graph.nodes['n2']!.dynamic).toEqual({ mode: { selected: 'batch' }, 'mode.images': { members: ['image0'], seq: 1 } })
    expect(graph.links['l1']!.to).toEqual({ node: 'n2', port: 'mode.images.image0' })
    expect(solveGraphTypes(graph, localResolve).diagnostics.filter((d) => d.code === 'solve.portMissing')).toEqual([])
  })

  it.each([1, 2])('omits unlinked socket placeholders while retaining the declared minimum %s', (minimum) => {
    const schema: NodeSchema = {
      type: 'NamedSockets', displayName: 'Named Sockets', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'values', value: input('value'),
        keys: { kind: 'named', names: ['a', 'b', 'c'] }, grows: 'link', minMembers: minimum,
      }],
    }
    const result = importLitegraph(workflow([
      lgNode(1, imageSource.type, { outputs: [{ name: 'IMAGE', links: [1] }] }),
      lgNode(2, schema.type, { inputs: [{ name: 'values.a', link: null }, { name: 'values.b', link: 1 }, { name: 'values.c', link: null }] }),
    ], [lgLink(1, 1, 0, 2, 1)]), (type) => type === schema.type ? schema : type === imageSource.type ? imageSource : undefined)
    expect(errorsOf(result.diagnostics)).toEqual([])
    expect(result.document!.graphs.g0!.nodes.n2!.dynamic).toEqual({ values: { members: minimum === 1 ? ['b'] : ['b', 'a'] } })
    expect(result.document!.graphs.g0!.links.l1!.to).toEqual({ node: 'n2', port: 'values.b' })
  })

  it('fills minimum members without changing linked-member order', () => {
    const prefix: NodeSchema = {
      type: 'MinimumBatch', displayName: 'Minimum Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'images', value: input('image'),
        keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 }, grows: 'link', minMembers: 2,
      }],
    }
    const prefixResult = importFamily(prefix, ['images.image2'])
    const prefixGraph = prefixResult.document!.graphs[prefixResult.document!.root]!
    expect(prefixGraph.nodes[`n${prefixResult.targetId}`]!.dynamic).toEqual({ images: { members: ['image2', 'image0'], seq: 3 } })
    expect(solveGraphTypes(prefixGraph, prefixResult.localResolve).diagnostics.filter((d) => d.code === 'solve.portMissing')).toEqual([])

    const names: NodeSchema = {
      type: 'MinimumNames', displayName: 'Minimum Names', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'channels', value: input('image'),
        keys: { kind: 'named', names: ['left', 'right'] }, grows: 'link', minMembers: 2,
      }],
    }
    const namesResult = importFamily(names, ['channels.right'])
    const namesGraph = namesResult.document!.graphs[namesResult.document!.root]!
    expect(namesGraph.nodes[`n${namesResult.targetId}`]!.dynamic).toEqual({ channels: { members: ['right', 'left'] } })
    expect(solveGraphTypes(namesGraph, namesResult.localResolve).diagnostics.filter((d) => d.code === 'solve.portMissing')).toEqual([])
  })

  it('imports frontend PrimitiveNodes as the primitive the fed field drags out', () => {
    const consumer = sdSchema('Consumer', 'Consumer', [
      sdInput('seed', 'INT', 'INT'), sdInput('image', 'IMAGE'), sdInput('steps', 'INT', 'INT'),
    ], true)
    const localResolve = withPrimitives((type) => (type === consumer.type ? consumer : undefined))
    const result = importLitegraph(
      workflow([
        lgNode(1, 'PrimitiveNode', { outputs: [{ name: 'INT', links: [1] }], widgets_values: [42, 'randomize'], title: 'Seed', mode: 2 }),
        lgNode(2, 'PrimitiveNode', { outputs: [{ name: 'IMAGE', links: [2] }], widgets_values: ['pic.png'] }),
        lgNode(3, 'PrimitiveNode', { outputs: [{ name: 'INT', links: [3] }], widgets_values: [9] }),
        lgNode(4, 'SetNode', { inputs: [{ name: 'value', link: 3 }], outputs: [{ name: '*' }], widgets_values: ['count'] }),
        lgNode(5, 'GetNode', { outputs: [{ name: 'value', links: [4] }], widgets_values: ['count'] }),
        lgNode(6, 'PrimitiveNode', { outputs: [{ name: 'INT' }] }),
        lgNode(7, consumer.type, {
          inputs: [{ name: 'seed', link: 1, widget: { name: 'seed' } }, { name: 'image', link: 2 }, { name: 'steps', link: 4, widget: { name: 'steps' } }],
        }),
      ], [lgLink(1, 1, 0, 7, 0), lgLink(2, 2, 0, 7, 1), lgLink(3, 3, 0, 4, 0), lgLink(4, 5, 0, 7, 2)]),
      localResolve, undefined, [], PRIMITIVE_SCHEMAS,
    )
    const graph = result.document!.graphs.g0!
    expect(graph.nodes['n1']).toMatchObject({
      type: 'dinkster.utilities.primitive_int', values: { value: 42 }, controllers: { value: 'randomize' }, mode: 'muted', title: 'Seed',
    })
    expect(graph.nodes['n2']).toMatchObject({ type: 'dinkster.utilities.primitive', values: { value: 'pic.png' } })
    expect(graph.nodes['n3']).toMatchObject({ type: 'dinkster.utilities.primitive_int', values: { value: 9 } })
    expect(graph.nodes['n6']).toBeUndefined()
    expect(Object.values(graph.links).map((link) => [link.from, link.to])).toEqual(expect.arrayContaining([
      [{ node: 'n1', port: 'value' }, { node: 'n7', port: 'seed' }],
      [{ node: 'n2', port: 'value' }, { node: 'n7', port: 'image' }],
    ]))
    expect(Object.values(graph.nets)).toEqual([expect.objectContaining({
      source: { node: 'n3', port: 'value' }, sinks: [{ node: 'n7', port: 'steps' }],
    })])
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'import.primitive.dropped', severity: 'warning',
      message: '1 PrimitiveNode(s) had no value to keep or no installed primitive to become; dropped',
    }))
    expect(result.diagnostics.map((d) => d.code)).not.toContain('import.primitive.converted')
  })

  it.each([
    ['FLOAT', 'dinkster.utilities.primitive_float', 0.75],
    ['STRING', 'dinkster.utilities.primitive_string', 'a cat'],
    ['BOOLEAN', 'dinkster.utilities.primitive_boolean', true],
    ['COMBO', 'dinkster.utilities.primitive_choice', 'dpm'],
  ] as const)('imports a PrimitiveNode feeding a %s field as %s', (widgetType, primitiveType, value) => {
    const field: InputSpec = {
      kind: 'input', id: 'field', type: { kind: 'concrete', name: widgetType }, optional: false,
      widget: { widgetType, options: widgetType === 'COMBO' ? { options: ['euler', 'dpm', 'ddim'] } : {} },
    }
    const consumer = sdSchema('Consumer', 'Consumer', [field], true)
    const localResolve = withPrimitives((type) => (type === consumer.type ? consumer : undefined))
    const result = importLitegraph(
      workflow([
        lgNode(1, 'PrimitiveNode', { outputs: [{ name: widgetType, type: widgetType, links: [1] }], widgets_values: [value] }),
        lgNode(2, consumer.type, { inputs: [{ name: 'field', link: 1, widget: { name: 'field' } }] }),
      ], [lgLink(1, 1, 0, 2, 0)]),
      localResolve, undefined, [], PRIMITIVE_SCHEMAS,
    )
    expect(errorsOf(result.diagnostics)).toEqual([])
    const document = result.document!
    const primitive = document.graphs.g0!.nodes['n1']!
    expect(primitive).toMatchObject({ type: primitiveType, values: { value } })
    expect(Object.values(document.graphs.g0!.links).map((link) => [link.from, link.to])).toEqual([
      [{ node: 'n1', port: 'value' }, { node: 'n2', port: 'field' }],
    ])
    if (widgetType === 'COMBO') {
      // The Choice stores only its pick; its options are the fed field's.
      const effective = documentPrimitiveResolver(document, localResolve)('g0', primitive)
      expect(effective?.spec).toMatchObject({ widgetType: 'COMBO', options: { options: ['euler', 'dpm', 'ddim'] } })
    }
  })

  it('rewrites primitive and named-net Autogrow sinks', () => {
    const schema: NodeSchema = {
      type: 'RoutedBatch', displayName: 'Routed Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'images', value: input('image'),
        keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 }, grows: 'link', minMembers: 0,
      }],
    }
    const localResolve = (type: string) => type === imageSource.type ? imageSource : type === schema.type ? schema : undefined
    const primitive = importLitegraph(
      workflow([
        lgNode(1, 'PrimitiveNode', { outputs: [{ name: 'IMAGE', links: [1] }], widgets_values: ['asset'] }),
        lgNode(2, schema.type, { inputs: [{ name: 'images.image0', link: 1 }] }),
      ], [lgLink(1, 1, 0, 2, 0)]),
      withPrimitives(localResolve), undefined, [], PRIMITIVE_SCHEMAS,
    )
    expect(primitive.document!.graphs.g0!.links['l1']!).toMatchObject({
      from: { node: 'n1', port: 'value' }, to: { node: 'n2', port: 'images.image0' },
    })

    const net = importLitegraph(
      workflow([
        lgNode(1, imageSource.type, { outputs: [{ name: 'IMAGE', links: [1] }] }),
        lgNode(2, 'SetNode', {
          inputs: [{ name: 'value', link: 1 }], outputs: [{ name: '*' }], widgets_values: ['pictures'],
        }),
        lgNode(3, 'GetNode', { outputs: [{ name: 'value', links: [2] }], widgets_values: ['pictures'] }),
        lgNode(4, schema.type, { inputs: [{ name: 'images.image0', link: 2 }] }),
      ], [lgLink(1, 1, 0, 2, 0), lgLink(2, 3, 0, 4, 0)]),
      localResolve,
    )
    expect(Object.values(net.document!.graphs.g0!.nets)[0]!.sinks).toEqual([
      { node: 'n4', port: 'images.image0' },
    ])
  })

  it('assigns sparse and out-of-order prefix ordinals by observed input order', () => {
    const schema: NodeSchema = {
      type: 'SparseBatch', displayName: 'Sparse Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'images', value: input('image'),
        keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 4,
      }],
    }
    const { document, localResolve, targetId } = importFamily(schema, ['images.image2', 'images.image0'])
    const graph = document!.graphs[document!.root]!
    expect(graph.nodes[`n${targetId}`]!.dynamic).toEqual({ images: { members: ['image2', 'image0'], seq: 3 } })
    expect(Object.values(graph.links).map((link) => link.to)).toEqual([
      { node: `n${targetId}`, port: 'images.image2' },
      { node: `n${targetId}`, port: 'images.image0' },
    ])
    expect(solveGraphTypes(graph, localResolve).diagnostics.filter((d) => d.code === 'solve.portMissing')).toEqual([])
  })

  it('reports unmatched family wire names and leaves them unresolved', () => {
    const schema: NodeSchema = {
      type: 'StrictBatch', displayName: 'Strict Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'images', value: input('image'),
        keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 }, grows: 'link', minMembers: 0,
      }],
    }
    for (const wire of ['images.imagery0', 'images.image00', 'images.image0.image']) {
      const { document, diagnostics, localResolve } = importFamily(schema, [wire])
      expect(codesOf(diagnostics), wire).toContain('import.dynamic.autogrowWireUnknown')
      const graph = document!.graphs[document!.root]!
      expect(Object.values(graph.links), wire).toEqual([])
      expect(solveGraphTypes(graph, localResolve).diagnostics.map((diagnostic) => diagnostic.code), wire).not.toContain('solve.portMissing')
    }
  })

  it('imports and compiles structural bypass drops with exact first-hop attribution and no live-route warning', () => {
    const relay: NodeSchema = {
      type: 'ImportedRelay', displayName: 'Imported Relay', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'items', value: input('value'),
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 4,
      }, { kind: 'output', id: 'image', type: imageType }],
    }
    const sink: NodeSchema = {
      type: 'ImportedSink', displayName: 'Imported Sink', category: 'test', source: 'v3', isOutputNode: true,
      body: [{
        kind: 'group', id: 'items', value: input('value'),
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 4,
      }],
    }
    const localResolve = (type: string) => type === imageSource.type
      ? imageSource
      : type === relay.type
        ? relay
        : type === sink.type
          ? sink
          : undefined
    const imported = (deadMode: 0 | 2) => importLitegraph(workflow([
      lgNode(1, imageSource.type, { mode: deadMode, outputs: [{ name: 'IMAGE', links: [1] }] }),
      lgNode(2, imageSource.type, { outputs: [{ name: 'IMAGE', links: [2] }] }),
      lgNode(3, relay.type, {
        mode: 4,
        inputs: [{ name: 'items.item0', link: 1 }, { name: 'items.item1', link: 2 }],
        outputs: [{ name: 'IMAGE', links: [3] }],
      }),
      lgNode(4, relay.type, {
        mode: 4,
        inputs: [{ name: 'items.item0', link: 3 }],
        outputs: [{ name: 'IMAGE', links: [4] }],
      }),
      lgNode(5, sink.type, { inputs: [{ name: 'items.item0', link: 4 }] }),
    ], [
      lgLink(1, 1, 0, 3, 0), lgLink(2, 2, 0, 3, 1),
      lgLink(3, 3, 0, 4, 0), lgLink(4, 4, 0, 5, 0),
    ]), localResolve)
    const compileImported = (deadMode: 0 | 2) => {
      const result = imported(deadMode)
      expect(errorsOf(result.diagnostics)).toEqual([])
      expect(result.document!.graphs.g0!.nodes.n3!.mode).toBe('bypassed')
      expect(result.document!.graphs.g0!.nodes.n4!.mode).toBe('bypassed')
      expect(result.document!.graphs.g0!.links.l3!.to).toEqual({ node: 'n4', port: 'items.item0' })
      expect(result.document!.graphs.g0!.links.l4!.to).toEqual({ node: 'n5', port: 'items.item0' })
      return compile({
        document: result.document!, revision: 1, resolve: localResolve,
        scope: { kind: 'full' }, connection: asConnectionId('c0'), schemaHash: 'import-routing',
      })
    }

    const live = compileImported(0)
    expect(live.ok, JSON.stringify(!live.ok && live.diagnostics)).toBe(true)
    if (live.ok) {
      expect(codesOf(live.artifact.diagnostics)).not.toContain('compile.bypass.structuralRouteDropped')
      expect(live.artifact.prompt.n5!.inputs['items.item0']).toEqual(['n1', 0])
    }

    const dead = compileImported(2)
    expect(dead.ok, JSON.stringify(!dead.ok && dead.diagnostics)).toBe(true)
    if (!dead.ok) return
    const warnings = dead.artifact.diagnostics.filter((diagnostic) =>
      diagnostic.code === 'compile.bypass.structuralRouteDropped')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.anchor?.occurrence).toEqual({ instancePath: [], node: 'n4' })
    expect(warnings[0]!.message).toBe('n4.items.item0: selected bypass route has no value')
    expect(warnings[0]!.data).toMatchObject({
      inputIndex: 0, route: ['n4', 'n3'], reason: "'Image Source' is muted",
    })
    expect(dead.artifact.prompt.n5!.inputs).toEqual({})
  })
})

// -- modes ---------------------------------------------------------------------

describe('node modes', () => {
  it.each([
    [0, undefined],
    [1, undefined],
    [2, 'muted'],
    [4, 'bypassed'],
  ] as const)('litegraph mode %i imports as %s', (lgMode, expected) => {
    const json = workflow([lgNode(1, 'CLIPTextEncode', { mode: lgMode, widgets_values: ['x'] })])
    const { document } = importLitegraph(json, resolve)
    expect(document!.graphs[document!.root]!.nodes['n1']!.mode).toBe(expected)
  })

  it('warns on unknown modes and imports as active', () => {
    const json = workflow([lgNode(1, 'CLIPTextEncode', { mode: 3, widgets_values: ['x'] })])
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document!.graphs[document!.root]!.nodes['n1']!.mode).toBeUndefined()
    expect(codesOf(diagnostics)).toContain('import.node.mode')
  })
})

// -- malformed input -----------------------------------------------------------

describe('malformed input', () => {
  it('rejects duplicate node IDs instead of overwriting the first node', () => {
    const json = workflow([
      lgNode(1, 'CheckpointLoaderSimple', { widgets_values: ['first.safetensors'] }),
      lgNode(1, 'CLIPTextEncode', { widgets_values: ['second'] }),
    ])
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.node.duplicateId')
  })

  it('rejects duplicate link IDs instead of overwriting the first link', () => {
    const json = workflow(
      [
        lgNode(1, 'CheckpointLoaderSimple', { outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip' }] }),
        lgNode(2, 'CLIPTextEncode', { inputs: [{ name: 'clip' }], widgets_values: ['x'] }),
      ],
      [lgLink(1, 1, 1, 2, 0), lgLink(1, 1, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.link.duplicateId')
  })

  // Non-finite values (NaN/Infinity) never reach the per-field checks: the
  // ownJson ingress boundary rejects the whole workflow as not-JSON first.
  // The per-field CO9 codes cover FINITE-but-invalid values.
  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects unsafe node ID %s', (id) => {
    const { document, diagnostics } = importLitegraph(
      workflow([lgNode(id, 'CLIPTextEncode', { widgets_values: ['x'] })]),
      resolve,
    )
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.node.invalidId')
  })

  it.each([
    ['link ID', lgLink(-1, 1, 0, 2, 0)],
    ['source node ID', lgLink(1, 1.5, 0, 2, 0)],
    ['source slot', lgLink(1, 1, Number.MAX_SAFE_INTEGER + 1, 2, 0)],
    ['target node ID', lgLink(1, 1, 0, Number.MAX_SAFE_INTEGER + 1, 0)],
    ['target slot', lgLink(1, 1, 0, 2, -1)],
  ])('rejects an unsafe %s in a link', (_field, link) => {
    const { document, diagnostics } = importLitegraph(workflow([], [link]), resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.link.invalidId')
  })

  it('rejects finite-but-fractional node geometry with the per-node code', () => {
    const node = { ...lgNode(7, 'CLIPTextEncode', { widgets_values: ['x'] }), pos: ['a', 0] }
    const { document, diagnostics } = importLitegraph(workflow([node]), resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.node.geometry')
    expect(diagnostics.find((d) => d.code === 'import.node.geometry')?.message).toContain('node 7')
  })

  it('rejects a workflow whose values are not JSON (Infinity widget value) at ingress', () => {
    const node = lgNode(7, 'CLIPTextEncode', { widgets_values: [Number.POSITIVE_INFINITY] })
    const { document, diagnostics } = importLitegraph(workflow([node]), resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.notJson')
  })

  it('drops malformed link entries and nodes with diagnostics', () => {
    const json = workflow(
      [lgNode(1, 'CLIPTextEncode', { widgets_values: ['x'] }), { type: 'NoId' }],
      [[1, 2], 'garbage'],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeDefined()
    expect(codesOf(diagnostics)).toContain('import.link.malformed')
    expect(codesOf(diagnostics)).toContain('import.node.malformed')
  })

  it('drops links referencing missing nodes', () => {
    const json = workflow(
      [lgNode(2, 'CLIPTextEncode', { inputs: [{ name: 'clip', link: 1 }], widgets_values: ['x'] })],
      [lgLink(1, 99, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(Object.keys(document!.graphs[document!.root]!.links)).toEqual([])
    expect(codesOf(diagnostics)).toContain('import.link.dangling')
  })

  it('drops links to nonexistent input slots', () => {
    const json = workflow(
      [
        lgNode(1, 'CheckpointLoaderSimple', {
          outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', links: [1] }],
          widgets_values: ['x'],
        }),
        lgNode(2, 'CLIPTextEncode', { inputs: [{ name: 'clip', link: null }], widgets_values: ['x'] }),
      ],
      [lgLink(1, 1, 1, 2, 5)],
    )
    const { diagnostics } = importLitegraph(json, resolve)
    expect(codesOf(diagnostics)).toContain('import.link.slot')
  })

  it('fails loudly on malformed subgraph definitions instead of dropping them', () => {
    const json = workflow([lgNode(1, 'CLIPTextEncode', { widgets_values: ['x'] })], [], {
      definitions: { subgraphs: [{ id: 'abc' }] },
    })
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.subgraphs.invalid')
  })

  it('accepts an empty subgraph-definition envelope', () => {
    const json = workflow([lgNode(1, 'CLIPTextEncode', { widgets_values: ['x'] })], [], {
      definitions: { subgraphs: [] },
    })
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    expect(document!.graphs.g0!.nodes.n1!.type).toBe('CLIPTextEncode')
  })

  it.each([
    ['non-array subgraphs', { subgraphs: { id: 'abc' } }],
    ['null definitions', null],
    ['array definitions', []],
    ['primitive definitions', 'subgraphs'],
  ])('refuses malformed %s', (_label, definitions) => {
    const json = workflow([lgNode(1, 'CLIPTextEncode', { widgets_values: ['x'] })], [], {
      definitions,
    })
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.subgraphs.invalid')
  })
})

// -- reroutes -------------------------------------------------------------------

describe('reroute import (first-class)', () => {
  const reroute = (id: number, inLink: number | null, outLinks: number[]) =>
    lgNode(id, 'Reroute', {
      inputs: [{ name: '', link: inLink }],
      outputs: [{ name: '', links: outLinks }],
    })

  const producer = (id: number, links: number[]) =>
    lgNode(id, 'CheckpointLoaderSimple', {
      outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', links }, { name: 'dinkster.vae' }],
      widgets_values: ['x'],
    })
  const consumer = (id: number, link: number) =>
    lgNode(id, 'CLIPTextEncode', { inputs: [{ name: 'clip', link }], widgets_values: ['x'] })

  it('preserves a single reroute as a first-class junction with position', () => {
    const json = workflow(
      [producer(1, [10]), reroute(5, 10, [11]), consumer(2, 11)],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 5, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    expect(g.nodes['n5']).toBeUndefined()
    expect(Object.keys(g.reroutes)).toEqual(['r5'])
    const links = Object.values(g.links)
    expect(links).toHaveLength(2)
    expect(links.find((l) => l.id === 'l10')!.from).toEqual({ node: 'n1', port: 'out1' })
    expect(links.find((l) => l.id === 'l10')!.to).toEqual({ reroute: 'r5' })
    expect(links.find((l) => l.id === 'l11')!.from).toEqual({ reroute: 'r5' })
    expect(links.find((l) => l.id === 'l11')!.to).toEqual({ node: 'n2', port: 'clip' })
    expect(document!.view.graphs[document!.root]?.reroutes?.['r5']?.position).toEqual({ x: 500, y: 0 })
    expect(codesOf(diagnostics)).toContain('import.reroute.converted')
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it('preserves reroute chains and fan-out', () => {
    const json = workflow(
      [
        producer(1, [10]),
        reroute(5, 10, [11]),
        reroute(6, 11, [12, 13]),
        consumer(2, 12),
        consumer(3, 13),
      ],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 5, 0, 6, 0), lgLink(12, 6, 0, 2, 0), lgLink(13, 6, 0, 3, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    expect(Object.keys(g.reroutes).sort()).toEqual(['r5', 'r6'])
    const links = Object.values(g.links)
    expect(links).toHaveLength(4)
    expect(links.find((l) => l.id === 'l11')!.from).toEqual({ reroute: 'r5' })
    expect(links.find((l) => l.id === 'l11')!.to).toEqual({ reroute: 'r6' })
    const fanOut = links.filter((l) => 'reroute' in l.from && l.from.reroute === 'r6')
    expect(fanOut.map((l) => ('node' in l.to ? l.to.node : '')).sort()).toEqual(['n2', 'n3'])
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it('keeps dangling reroutes, undriven, and their downstream links', () => {
    const json = workflow([reroute(5, null, [11]), consumer(2, 11)], [lgLink(11, 5, 0, 2, 0)])
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    expect(Object.keys(g.reroutes)).toEqual(['r5'])
    const links = Object.values(g.links)
    expect(links).toHaveLength(1)
    expect(links[0]!.from).toEqual({ reroute: 'r5' })
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it('breaks reroute cycles with a diagnostic instead of hanging', () => {
    const json = workflow(
      [reroute(5, 11, [11, 12]), consumer(2, 12)],
      [lgLink(11, 5, 0, 5, 0), lgLink(12, 5, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeDefined()
    expect(codesOf(diagnostics)).toContain('import.reroute.cycle')
    const g = document!.graphs[document!.root]!
    // The self-loop link is dropped; the reroute and its consumer link stay.
    expect(Object.keys(g.reroutes)).toEqual(['r5'])
    expect(Object.keys(g.links)).toEqual(['l12'])
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it('retains native fanout, shared chain geometry and pins across save and reopen', () => {
    const json = workflow(
      [{ ...producer(1, [10, 11]), flags: { pinned: true } }, consumer(2, 10), consumer(3, 11)],
      [lgLink(10, 1, 1, 2, 0), lgLink(11, 1, 1, 3, 0)],
      { extra: { reroutes: [{ id: 2, pos: [70, 80], parentId: 1 }, { id: 1, pos: [50, 60], linkIds: [10, 11] }],
        linkExtensions: [{ id: 10, parentId: 2 }] } },
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const reopened = loadDocument(JSON.parse(JSON.stringify(document))).document!
    expect(reopened.view.graphs.g0!.nodes.n1!.pinned).toBe(true)
    expect(reopened.view.graphs.g0!.reroutes).toEqual({
      rn1: { position: { x: 50, y: 60 } }, rn2: { position: { x: 70, y: 80 } },
    })
    expect(Object.values(reopened.graphs.g0!.links).map(({ from, to }) => ({ from, to }))).toEqual([
      { from: { node: 'n1', port: 'out1' }, to: { reroute: 'rn1' } },
      { from: { reroute: 'rn1' }, to: { reroute: 'rn2' } },
      { from: { reroute: 'rn2' }, to: { node: 'n2', port: 'clip' } },
      { from: { reroute: 'rn1' }, to: { node: 'n3', port: 'clip' } },
    ])
  })
})

// -- Set/Get -> named nets --------------------------------------------------------

describe('Set/Get to named nets', () => {
  const producer = (id: number, links: number[]) =>
    lgNode(id, 'CheckpointLoaderSimple', {
      outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', links }, { name: 'dinkster.vae' }],
      widgets_values: ['x'],
    })
  const consumer = (id: number, link: number) =>
    lgNode(id, 'CLIPTextEncode', { inputs: [{ name: 'clip', link }], widgets_values: ['x'] })
  const setNode = (id: number, name: string, inLink: number | null, outLinks: number[] = []) =>
    lgNode(id, 'SetNode', {
      inputs: [{ name: '*', link: inLink }],
      outputs: [{ name: '*', links: outLinks }],
      widgets_values: [name],
    })
  const getNode = (id: number, name: string, outLinks: number[]) =>
    lgNode(id, 'GetNode', { outputs: [{ name: '*', links: outLinks }], widgets_values: [name] })

  it('converts a Set/Get pair into a named net', () => {
    const json = workflow(
      [producer(1, [10]), setNode(5, 'clip', 10), getNode(6, 'clip', [11]), consumer(2, 11)],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    expect(Object.keys(g.links)).toEqual([])
    const nets = Object.values(g.nets)
    expect(nets).toHaveLength(1)
    expect(nets[0]!.name).toBe('clip')
    expect(nets[0]!.source).toEqual({ node: 'n1', port: 'out1' })
    expect(nets[0]!.sinks).toEqual([{ node: 'n2', port: 'clip' }])
    expect(g.nodes['n5']).toBeUndefined()
    expect(g.nodes['n6']).toBeUndefined()
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it("connects a SetNode's passthrough output directly to the origin", () => {
    const json = workflow(
      [producer(1, [10]), setNode(5, 'clip', 10, [11]), consumer(2, 11)],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 5, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    const links = Object.values(g.links)
    expect(links).toHaveLength(1)
    expect(links[0]!.from).toEqual({ node: 'n1', port: 'out1' })
    expect(links[0]!.to).toEqual({ node: 'n2', port: 'clip' })
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it('absorbs a reroute chain that feeds only a SetNode instead of leaving a dangling branch', () => {
    // producer -> Reroute(7) -> Reroute(8) -> Set('clip'); Get('clip') -> consumer.
    // The net delivers straight from the producer, so the reroutes are pure
    // net plumbing: they must vanish, not survive as producer->reroute stubs.
    const json = workflow(
      [
        producer(1, [10]),
        lgNode(7, 'Reroute', { inputs: [{ name: '', link: 10 }], outputs: [{ name: '', links: [13] }] }),
        lgNode(8, 'Reroute', { inputs: [{ name: '', link: 13 }], outputs: [{ name: '', links: [14] }] }),
        setNode(5, 'clip', 14),
        getNode(6, 'clip', [11]),
        consumer(2, 11),
      ],
      [lgLink(10, 1, 1, 7, 0), lgLink(13, 7, 0, 8, 0), lgLink(14, 8, 0, 5, 0), lgLink(11, 6, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    expect(codesOf(diagnostics)).toContain('import.reroute.absorbed')
    const g = document!.graphs[document!.root]!
    expect(Object.keys(g.reroutes)).toEqual([])
    expect(Object.keys(g.links)).toEqual([])
    const nets = Object.values(g.nets)
    expect(nets).toHaveLength(1)
    expect(nets[0]!.source).toEqual({ node: 'n1', port: 'out1' })
    expect(nets[0]!.sinks).toEqual([{ node: 'n2', port: 'clip' }])
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it('keeps a reroute fanning out to both a SetNode and a real consumer', () => {
    // producer -> Reroute(7) -> { Set('clip'), consumer(2) }; Get('clip') -> consumer(3).
    const json = workflow(
      [
        producer(1, [10]),
        lgNode(7, 'Reroute', { inputs: [{ name: '', link: 10 }], outputs: [{ name: '', links: [13, 14] }] }),
        setNode(5, 'clip', 13),
        consumer(2, 14),
        getNode(6, 'clip', [11]),
        consumer(3, 11),
      ],
      [lgLink(10, 1, 1, 7, 0), lgLink(13, 7, 0, 5, 0), lgLink(14, 7, 0, 2, 0), lgLink(11, 6, 0, 3, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    // The junction survives for its real consumer...
    expect(Object.keys(g.reroutes)).toEqual(['r7'])
    const links = Object.values(g.links)
    expect(links).toHaveLength(2)
    expect(links).toContainEqual(
      expect.objectContaining({ from: { node: 'n1', port: 'out1' }, to: { reroute: 'r7' } }),
    )
    expect(links).toContainEqual(
      expect.objectContaining({ from: { reroute: 'r7' }, to: { node: 'n2', port: 'clip' } }),
    )
    // ...while the net still delivers straight from the producing output.
    const nets = Object.values(g.nets)
    expect(nets).toHaveLength(1)
    expect(nets[0]!.source).toEqual({ node: 'n1', port: 'out1' })
    expect(nets[0]!.sinks).toEqual([{ node: 'n3', port: 'clip' }])
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it('routes Get behind a reroute into the net, not a direct link', () => {
    const json = workflow(
      [
        producer(1, [10]),
        setNode(5, 'clip', 10),
        getNode(6, 'clip', [11]),
        lgNode(7, 'Reroute', {
          inputs: [{ name: '', link: 11 }],
          outputs: [{ name: '', links: [12] }],
        }),
        consumer(2, 12),
      ],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 7, 0), lgLink(12, 7, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    expect(Object.keys(g.links)).toEqual([])
    expect(Object.values(g.nets)[0]!.sinks).toEqual([{ node: 'n2', port: 'clip' }])
  })

  it('collapses chained nets (Set fed by a Get) to the real origin', () => {
    const json = workflow(
      [
        producer(1, [10]),
        setNode(5, 'a', 10),
        getNode(6, 'a', [11]),
        setNode(7, 'b', 11),
        getNode(8, 'b', [12]),
        consumer(2, 12),
      ],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 7, 0), lgLink(12, 8, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    const g = document!.graphs[document!.root]!
    const byName = new Map(Object.values(g.nets).map((n) => [n.name, n]))
    expect(byName.get('a')!.source).toEqual({ node: 'n1', port: 'out1' })
    expect(byName.get('b')!.source).toEqual({ node: 'n1', port: 'out1' })
    expect(byName.get('b')!.sinks).toEqual([{ node: 'n2', port: 'clip' }])
    expect(errorsOf(checkDocument(document!))).toEqual([])
  })

  it('refuses a Get with no matching Set', () => {
    const json = workflow(
      [getNode(6, 'ghost', [11]), consumer(2, 11)],
      [lgLink(11, 6, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.net.danglingGet')
  })

  it('refuses Sets without a name or input', () => {
    const json = workflow(
      [producer(1, [10]), setNode(5, '', 10), setNode(9, 'orphan', null)],
      [lgLink(10, 1, 1, 5, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeUndefined()
    expect(errorsOf(diagnostics).filter((d) => d.code === 'import.net.danglingSet')).toHaveLength(2)
  })

  it('refuses Set/Get cycles', () => {
    const json = workflow(
      [getNode(6, 'a', [11]), setNode(5, 'a', 11), getNode(8, 'a', [12]), consumer(2, 12)],
      [lgLink(11, 6, 0, 5, 0), lgLink(12, 8, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.net.cycle')
  })

  it('refuses duplicate Set names instead of choosing a source', () => {
    const json = workflow(
      [producer(1, [10, 13]), setNode(5, 'clip', 10), setNode(7, 'clip', 13), getNode(6, 'clip', [11]), consumer(2, 11)],
      [lgLink(10, 1, 1, 5, 0), lgLink(13, 1, 1, 7, 0), lgLink(11, 6, 0, 2, 0)],
    )
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(document).toBeUndefined()
    expect(codesOf(errorsOf(diagnostics))).toContain('import.net.duplicateSet')
  })

  it('preserves exact nonempty Set/Get names', () => {
    const { document, diagnostics } = importLitegraph(workflow(
      [producer(1, [10]), setNode(5, ' clip ', 10), getNode(6, ' clip ', [11]), consumer(2, 11)],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 2, 0)],
    ), resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    expect(Object.values(document!.graphs.g0!.nets).map((net) => net.name)).toEqual([' clip '])
  })

  it('refuses malformed node shapes and unsupported slots', () => {
    const malformed = importLitegraph(workflow([
      producer(1, [10]),
      lgNode(5, 'SetNode', { inputs: [{ name: '*', link: 10 }], widgets_values: ['clip'] }),
    ], [lgLink(10, 1, 1, 5, 0)]), resolve)
    expect(malformed.document).toBeUndefined()
    expect(codesOf(errorsOf(malformed.diagnostics))).toContain('import.net.nodeInvalid')

    const unsupportedSlot = importLitegraph(workflow(
      [producer(1, [10]), setNode(5, 'clip', 10), getNode(6, 'clip', [11]), consumer(2, 11)],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 1, 2, 0)],
    ), resolve)
    expect(unsupportedSlot.document).toBeUndefined()
    expect(codesOf(errorsOf(unsupportedSlot.diagnostics))).toContain('import.net.wireInvalid')

    const wrongInputLink = importLitegraph(workflow(
      [producer(1, [10]), setNode(5, 'clip', 10), consumer(2, 10)],
      [lgLink(10, 1, 1, 2, 0)],
    ), resolve)
    expect(wrongInputLink.document).toBeUndefined()
    expect(codesOf(errorsOf(wrongInputLink.diagnostics))).toContain('import.net.wireInvalid')

    const ambiguousInput = importLitegraph(workflow(
      [producer(1, [10]), producer(9, [12]), setNode(5, 'clip', 10)],
      [lgLink(10, 1, 1, 5, 0), lgLink(12, 9, 1, 5, 0)],
    ), resolve)
    expect(ambiguousInput.document).toBeUndefined()
    expect(codesOf(errorsOf(ambiguousInput.diagnostics))).toContain('import.net.wireInvalid')

    const staleOutputLinks = importLitegraph(workflow(
      [producer(1, [10]), setNode(5, 'clip', 10), getNode(6, 'clip', [11, 12]), consumer(2, 11)],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 2, 0)],
    ), resolve)
    expect(staleOutputLinks.document).toBeUndefined()
    expect(codesOf(errorsOf(staleOutputLinks.diagnostics))).toContain('import.net.wireInvalid')

    const missingSourceSlot = importLitegraph(workflow(
      [
        producer(1, [10]), setNode(5, 'clip', 10),
        getNode(6, 'clip', [11]), consumer(2, 11),
      ],
      [lgLink(10, 1, 9, 5, 0), lgLink(11, 6, 0, 2, 0)],
    ), resolve)
    expect(missingSourceSlot.document).toBeUndefined()
    expect(codesOf(errorsOf(missingSourceSlot.diagnostics))).toContain('import.net.endpointUnavailable')

    const missingSinkSlot = importLitegraph(workflow(
      [producer(1, [10]), setNode(5, 'clip', 10), getNode(6, 'clip', [11]), consumer(2, 11)],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 2, 9)],
    ), resolve)
    expect(missingSinkSlot.document).toBeUndefined()
    expect(codesOf(errorsOf(missingSinkSlot.diagnostics))).toContain('import.net.endpointUnavailable')

    const typeMismatch = importLitegraph(workflow(
      [
        lgNode(1, 'CheckpointLoaderSimple', {
          outputs: [{ name: 'dinkster.model', type: 'MODEL' }, { name: 'dinkster.clip', type: 'CLIP', links: [10] }],
          widgets_values: ['x'],
        }),
        lgNode(5, 'SetNode', {
          inputs: [{ name: 'dinkster.model', type: 'MODEL', link: 10 }],
          outputs: [{ name: 'dinkster.model', type: 'MODEL' }],
          widgets_values: ['clip'],
        }),
        lgNode(6, 'GetNode', {
          outputs: [{ name: 'dinkster.clip', type: 'CLIP', links: [11] }], widgets_values: ['clip'],
        }),
        consumer(2, 11),
      ],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 2, 0)],
    ), resolve)
    expect(typeMismatch.document).toBeUndefined()
    expect(codesOf(errorsOf(typeMismatch.diagnostics))).toContain('import.net.typeMismatch')

    const sinkTypeMismatch = importLitegraph(workflow(
      [
        lgNode(1, 'CheckpointLoaderSimple', {
          outputs: [{ name: 'dinkster.model', type: 'MODEL' }, { name: 'dinkster.clip', type: 'CLIP', links: [10] }],
          widgets_values: ['x'],
        }),
        setNode(5, 'clip', 10),
        getNode(6, 'clip', [11]),
        lgNode(2, 'CLIPTextEncode', {
          inputs: [{ name: 'clip', type: 'MODEL', link: 11 }], widgets_values: ['x'],
        }),
      ],
      [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 2, 0)],
    ), resolve)
    expect(sinkTypeMismatch.document).toBeUndefined()
    expect(codesOf(errorsOf(sinkTypeMismatch.diagnostics))).toContain('import.net.typeMismatch')

    const linkTypeMismatch = importLitegraph(workflow(
      [
        lgNode(1, 'CheckpointLoaderSimple', {
          outputs: [{ name: 'dinkster.model', type: 'MODEL' }, { name: 'dinkster.clip', type: 'CLIP', links: [10] }],
          widgets_values: ['x'],
        }),
        setNode(5, 'clip', 10),
        getNode(6, 'clip', [11]),
        lgNode(2, 'CLIPTextEncode', {
          inputs: [{ name: 'clip', type: 'CLIP', link: 11 }], widgets_values: ['x'],
        }),
      ],
      [[10, 1, 1, 5, 0, 'CLIP'], [11, 6, 0, 2, 0, 'MODEL']],
    ), resolve)
    expect(linkTypeMismatch.document).toBeUndefined()
    expect(codesOf(errorsOf(linkTypeMismatch.diagnostics))).toContain('import.net.typeMismatch')
  })
})

describe('Use Everywhere to named nets', () => {
  const maxUeLinks = 1024
  const producer = (links: number[] = [10]) => lgNode(1, 'CheckpointLoaderSimple', {
    outputs: [
      { name: 'dinkster.model', type: 'MODEL' },
      { name: 'dinkster.clip', type: 'CLIP', links },
      { name: 'dinkster.vae', type: 'VAE' },
    ],
    widgets_values: ['x'],
  })
  const consumer = (link: number | null) => lgNode(2, 'CLIPTextEncode', {
    inputs: [{ name: 'clip', link }], outputs: [{ name: 'dinkster.conditioning' }], widgets_values: ['prompt'],
  })
  const controller = (inputLink: number | null = null) => lgNode(5, 'Anything Everywhere', {
    inputs: [{ name: 'anything', link: inputLink }],
  })
  const ue = (overrides: JsonObject = {}): JsonObject => ({
    downstream: 2, downstream_slot: 0, upstream: 1, upstream_slot: 1,
    controller: 5, type: 'CLIP', ...overrides,
  })

  it('uses the resolved manifest, excludes temporary links, and retains ordinary ue_convert nodes', () => {
    const ordinary = lgNode(6, 'CLIPTextEncode', {
      widgets_values: ['ordinary'], properties: { ue_convert: true },
    })
    const nodes = [producer(), consumer(10), controller(11), ordinary]
      .map((node) => ({ ...node, id: String(node.id) }))
    const result = importLitegraph(workflow(
      nodes,
      [[10, '1', 1, '2', 0], [11, '1', 1, '5', 0]],
      { extra: { ue_links: [ue({ downstream: '2', upstream: '1', controller: '5' })], links_added_by_ue: ['10'] } },
    ), resolve)
    expect(errorsOf(result.diagnostics)).toEqual([])
    expect(codesOf(result.diagnostics)).toContain('import.ue.converted')
    const graph = result.document!.graphs.g0!
    expect(Object.keys(graph.links)).toEqual([])
    expect(graph.nodes.n5).toBeUndefined()
    expect(graph.nodes.n6).toBeDefined()
    expect(Object.values(graph.nets)).toEqual([expect.objectContaining({
      name: 'use_everywhere_0',
      source: { node: 'n1', port: 'out1' },
      sinks: [{ node: 'n2', port: 'clip' }],
    })])
  })

  it('accepts an ordinary producer enabled as a Use Everywhere broadcaster', () => {
    const broadcaster = lgNode(1, 'CheckpointLoaderSimple', {
      outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', type: 'CLIP' }, { name: 'dinkster.vae' }],
      widgets_values: ['x'],
      properties: {
        ue_convert: true,
        ue_properties: { output_not_broadcasting: { 'dinkster.clip': false } },
      },
    })
    const result = importLitegraph(workflow(
      [broadcaster, consumer(null)],
      [],
      { extra: { ue_links: [ue({ controller: 1 })] } },
    ), resolve)

    expect(errorsOf(result.diagnostics)).toEqual([])
    expect(result.document!.graphs.g0!.nodes.n1).toBeDefined()
    expect(Object.values(result.document!.graphs.g0!.nets)).toEqual([expect.objectContaining({
      source: { node: 'n1', port: 'out1' },
      sinks: [{ node: 'n2', port: 'clip' }],
    })])
  })

  it('accepts every linked dynamic Anything Everywhere input', () => {
    const secondProducer = lgNode(9, 'CheckpointLoaderSimple', {
      outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', type: 'CLIP', links: [12] }, { name: 'dinkster.vae' }],
      widgets_values: ['y'],
    })
    const secondConsumer = lgNode(3, 'CLIPTextEncode', {
      inputs: [{ name: 'clip', link: null }], outputs: [{ name: 'dinkster.conditioning' }], widgets_values: ['second'],
    })
    const dynamicController = lgNode(5, 'Anything Everywhere', {
      inputs: [
        { name: 'anything', link: 11 },
        { name: 'anything_1', link: 12 },
        { name: 'anything_2', link: null },
      ],
    })
    const result = importLitegraph(workflow(
      [producer([11]), secondProducer, consumer(null), secondConsumer, dynamicController],
      [lgLink(11, 1, 1, 5, 0), lgLink(12, 9, 1, 5, 1)],
      { extra: { ue_links: [ue(), ue({ downstream: 3, upstream: 9 })] } },
    ), resolve)

    expect(errorsOf(result.diagnostics)).toEqual([])
    expect(result.document!.graphs.g0!.nodes.n5).toBeUndefined()
    expect(Object.values(result.document!.graphs.g0!.nets).map((net) => net.source)).toEqual([
      { node: 'n1', port: 'out1' },
      { node: 'n9', port: 'out1' },
    ])
  })

  it('accepts an empty authoritative manifest and retains an enabled producer', () => {
    const broadcaster = lgNode(1, 'CheckpointLoaderSimple', {
      outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', type: 'CLIP' }, { name: 'dinkster.vae' }],
      widgets_values: ['x'],
      properties: { ue_convert: true },
    })
    const result = importLitegraph(workflow(
      [broadcaster],
      [],
      { extra: { ue_links: [] } },
    ), resolve)

    expect(errorsOf(result.diagnostics)).toEqual([])
    expect(result.document!.graphs.g0!.nodes.n1).toBeDefined()
    expect(Object.values(result.document!.graphs.g0!.nets)).toEqual([])

    const stale = importLitegraph(workflow([
      lgNode(1, 'CheckpointLoaderSimple', {
        outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', type: 'CLIP' }, { name: 'dinkster.vae' }],
        widgets_values: ['x'],
        properties: {
          ue_convert: true,
          ue_properties: { output_not_broadcasting: { CLPI: false } },
        },
      }),
    ], [], { extra: { ue_links: [] } }), resolve)
    expect(stale.document).toBeUndefined()
    expect(codesOf(errorsOf(stale.diagnostics))).toContain('import.ue.controllerStateInvalid')
  })

  it('refuses stale controller sources and invalid converted broadcasters', () => {
    const otherProducer = lgNode(9, 'CheckpointLoaderSimple', {
      outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', type: 'CLIP' }, { name: 'dinkster.vae' }],
      widgets_values: ['other'],
    })
    const converted = (ueProperties?: JsonObject | string) => lgNode(1, 'CheckpointLoaderSimple', {
      outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', type: 'CLIP' }, { name: 'dinkster.vae' }],
      widgets_values: ['x'],
      properties: {
        ue_convert: true,
        ...(ueProperties !== undefined ? { ue_properties: ueProperties } : {}),
      },
    })
    const cases: [JsonObject, string][] = [
      [workflow(
        [producer([11]), otherProducer, consumer(null), controller(11)],
        [lgLink(11, 1, 1, 5, 0)],
        { extra: { ue_links: [ue({ upstream: 9 })] } },
      ), 'import.ue.controllerSourceMismatch'],
      [workflow(
        [converted(), otherProducer, consumer(null)],
        [],
        { extra: { ue_links: [ue({ upstream: 9, controller: 1 })] } },
      ), 'import.ue.controllerSourceMismatch'],
      [workflow(
        [converted({ output_not_broadcasting: { 'dinkster.clip': true } }), consumer(null)],
        [],
        { extra: { ue_links: [ue({ controller: 1 })] } },
      ), 'import.ue.controllerOutputDisabled'],
      [workflow(
        [converted('invalid'), consumer(null)],
        [],
        { extra: { ue_links: [ue({ controller: 1 })] } },
      ), 'import.ue.controllerStateInvalid'],
      [workflow(
        [converted({ output_not_broadcasting: { CLIP: 'false' } }), consumer(null)],
        [],
        { extra: { ue_links: [ue({ controller: 1 })] } },
      ), 'import.ue.controllerStateInvalid'],
      [workflow(
        [converted({ output_not_broadcasting: { CLPI: true } }), consumer(null)],
        [],
        { extra: { ue_links: [ue({ controller: 1 })] } },
      ), 'import.ue.controllerStateInvalid'],
      [workflow([
        lgNode(1, 'CheckpointLoaderSimple', {
          outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', type: 'CLIP' }],
          properties: { ue_convert: 'true' }, widgets_values: ['x'],
        }),
        consumer(null),
      ]), 'import.ue.controllerStateInvalid'],
      [workflow(
        [producer([11]), consumer(null), controller(null)],
        [lgLink(11, 1, 1, 5, 0)],
        { extra: { ue_links: [ue()] } },
      ), 'import.ue.controllerStateInvalid'],
      [workflow(
        [producer([11]), consumer(null), controller(11)],
        [lgLink(11, 1, 1, 5, 1)],
        { extra: { ue_links: [ue()] } },
      ), 'import.ue.controllerStateInvalid'],
      [workflow([
        producer([11, 12]),
        consumer(null),
        lgNode(5, 'Anything Everywhere', {
          inputs: [{ name: 'anything', link: 11 }, { name: 'stale', link: 12 }],
        }),
        lgNode(9, 'CLIPTextEncode', { inputs: [{ name: 'clip', link: 12 }] }),
      ], [lgLink(11, 1, 1, 5, 0), lgLink(12, 1, 1, 9, 0)], {
        extra: { ue_links: [ue()] },
      }), 'import.ue.controllerStateInvalid'],
      [workflow(
        [producer([11]), consumer(null), controller(11)],
        [lgLink(11, 1, 1, 5, 0)],
        { extra: { ue_links: [ue({ type: 'MODEL' })] } },
      ), 'import.ue.sourceTypeMismatch'],
      [workflow(
        [producer([11]), consumer(null), controller(11)],
        [[11, 1, 1, 5, 0, 'MODEL']],
        { extra: { ue_links: [ue()] } },
      ), 'import.ue.sourceTypeMismatch'],
      [workflow([
        lgNode(1, 'CheckpointLoaderSimple', {
          outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip', type: 42 as unknown as string, links: [11] }],
          widgets_values: ['x'],
        }),
        consumer(null), controller(11),
      ], [lgLink(11, 1, 1, 5, 0)], {
        extra: { ue_links: [ue()] },
      }), 'import.ue.sourceTypeMismatch'],
      [workflow(
        [producer([11]), consumer(null), controller(11)],
        [[11, 1, 1, 5, 0, 42]],
        { extra: { ue_links: [ue()] } },
      ), 'import.ue.sourceTypeMismatch'],
      [workflow([
        producer([11]),
        lgNode(2, 'CLIPTextEncode', {
          inputs: [{ name: 'clip', type: 'MODEL', link: null }],
          outputs: [{ name: 'dinkster.conditioning' }],
          widgets_values: ['prompt'],
        }),
        controller(11),
      ], [lgLink(11, 1, 1, 5, 0)], {
        extra: { ue_links: [ue()] },
      }), 'import.ue.targetTypeMismatch'],
      [workflow([
        lgNode(5, 'Seed Everywhere', { outputs: [{ name: 'INT' }], widgets_values: [42, 'fixed'] }),
        consumer(null),
      ], [], {
        extra: { ue_links: [ue({ upstream: 5, upstream_slot: 0, controller: 5, type: 'FLOAT' })] },
      }), 'import.ue.controllerSourceMismatch'],
    ]
    for (const [input, code] of cases) {
      const result = importLitegraph(input, resolve)
      expect(result.document, code).toBeUndefined()
      expect(codesOf(errorsOf(result.diagnostics)), code).toContain(code)
    }
  })

  it('compiles ordinary links, Set/Get, and Use Everywhere to equivalent prompts', () => {
    const cases = [
      workflow([producer(), consumer(10)], [lgLink(10, 1, 1, 2, 0)]),
      workflow([
        producer(), consumer(11),
        lgNode(5, 'SetNode', {
          inputs: [{ name: '*', link: 10 }], outputs: [{ name: '*' }], widgets_values: ['clip'],
        }),
        lgNode(6, 'GetNode', { outputs: [{ name: '*', links: [11] }], widgets_values: ['clip'] }),
      ], [lgLink(10, 1, 1, 5, 0), lgLink(11, 6, 0, 2, 0)]),
      workflow(
        [producer([12]), consumer(null), controller(12)],
        [lgLink(12, 1, 1, 5, 0)],
        { extra: { ue_links: [ue()] } },
      ),
    ]
    const prompts = cases.map((input) => {
      const imported = importLitegraph(input, resolve)
      expect(errorsOf(imported.diagnostics)).toEqual([])
      const compiled = compile({
        document: imported.document!, revision: 1, resolve, scope: { kind: 'full' },
        connection: asConnectionId('c0'), schemaHash: 'equivalence',
      })
      expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
      if (!compiled.ok) throw new Error('compile failed')
      return compiled.artifact.prompt
    })
    expect(prompts[1]).toEqual(prompts[0])
    expect(prompts[2]).toEqual(prompts[0])
  })

  it('preserves a mixed translation across repeated import, save/reopen, and compilation', () => {
    const secondConsumer = (link: number | null) => lgNode(3, 'CLIPTextEncode', {
      inputs: [{ name: 'clip', type: 'CLIP', link }],
      outputs: [{ name: 'dinkster.conditioning', type: 'CONDITIONING' }],
      widgets_values: ['second prompt'],
    })
    const explicit = workflow(
      [producer([20, 21]), consumer(20), secondConsumer(21)],
      [lgLink(20, 1, 1, 2, 0), lgLink(21, 1, 1, 3, 0)],
    )
    const translated = workflow([
      producer([10, 12]),
      consumer(11),
      secondConsumer(null),
      lgNode(5, 'SetNode', {
        inputs: [{ name: '*', link: 10 }], outputs: [{ name: '*' }], widgets_values: ['clip'],
      }),
      lgNode(6, 'GetNode', { outputs: [{ name: '*', links: [11] }], widgets_values: ['clip'] }),
      lgNode(7, 'Anything Everywhere', { inputs: [{ name: 'anything', link: 12 }] }),
    ], [
      lgLink(10, 1, 1, 5, 0),
      lgLink(11, 6, 0, 2, 0),
      lgLink(12, 1, 1, 7, 0),
    ], {
      extra: { ue_links: [ue({ downstream: 3, controller: 7 })] },
    })

    const first = importLitegraph(translated, resolve)
    const repeated = importLitegraph(translated, resolve)
    expect(errorsOf(first.diagnostics)).toEqual([])
    expect(repeated).toEqual(first)
    expect(errorsOf(checkDocument(first.document!))).toEqual([])

    const reopened = loadDocument(JSON.parse(JSON.stringify(first.document)))
    expect(reopened.diagnostics).toEqual([])
    expect(reopened.document).toEqual(first.document)

    const explicitImport = importLitegraph(explicit, resolve)
    expect(errorsOf(explicitImport.diagnostics)).toEqual([])
    const prompts = [explicitImport.document!, first.document!, reopened.document!].map((document) => {
      const compiled = compile({
        document, revision: 1, resolve, scope: { kind: 'full' },
        connection: asConnectionId('c0'), schemaHash: 'mixed-import-equivalence',
      })
      expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
      if (!compiled.ok) throw new Error('compile failed')
      return compiled.artifact.prompt
    })
    expect(prompts[1]).toEqual(prompts[0])
    expect(prompts[2]).toEqual(prompts[0])

    const graph = first.document!.graphs.g0!
    expect(Object.keys(graph.nodes).sort()).toEqual(['n1', 'n2', 'n3'])
    const nets = Object.values(graph.nets)
    expect(new Set(nets.map((net) => net.name)).size).toBe(nets.length)
    expect(nets).toEqual([
      expect.objectContaining({
        name: 'clip', source: { node: 'n1', port: 'out1' }, sinks: [{ node: 'n2', port: 'clip' }],
      }),
      expect.objectContaining({
        name: 'use_everywhere_0', source: { node: 'n1', port: 'out1' }, sinks: [{ node: 'n3', port: 'clip' }],
      }),
    ])
  })

  it('converts Seed Everywhere to PrimitiveInt and preserves execution semantics', () => {
    const intNode = (
      id: number,
      type: 'PrimitiveInt' | 'Seed Everywhere',
      link: number | null,
      converted = false,
    ) => lgNode(id, type, {
      ...(type === 'PrimitiveInt' ? { inputs: [{ name: 'value', link }] } : {}),
      outputs: [{ name: 'INT', type: 'INT', links: link === null ? [] : [10] }],
      widgets_values: [42, 'fixed'],
      ...(converted ? { properties: { ue_convert: true } } : {}),
    })
    const explicit = workflow(
      [intNode(5, 'PrimitiveInt', null), intNode(2, 'PrimitiveInt', 10)],
      [lgLink(10, 5, 0, 2, 0)],
    )
    const everywhere = workflow(
      [intNode(5, 'Seed Everywhere', null), intNode(2, 'PrimitiveInt', null)],
      [],
      { extra: { ue_links: [{ downstream: 2, downstream_slot: 0, upstream: 5, upstream_slot: 0, controller: 5, type: 'INT' }] } },
    )
    const convertedEverywhere = workflow(
      [intNode(5, 'PrimitiveInt', null, true), intNode(2, 'PrimitiveInt', null)],
      [],
      { extra: { ue_links: [{ downstream: 2, downstream_slot: 0, upstream: '5', upstream_slot: 0, controller: 5, type: 'INT' }] } },
    )
    const results = [explicit, everywhere, convertedEverywhere].map((input) => {
      const imported = importLitegraph(input, resolve)
      expect(errorsOf(imported.diagnostics)).toEqual([])
      const compiled = compile({
        document: imported.document!, revision: 1, resolve, scope: { kind: 'full' },
        connection: asConnectionId('c0'), schemaHash: 'seed-equivalence',
      })
      expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
      if (!compiled.ok) throw new Error('compile failed')
      return { document: imported.document!, prompt: compiled.artifact.prompt }
    })
    expect(results[1]!.document.graphs.g0!.nodes.n5).toMatchObject({
      type: 'PrimitiveInt',
      values: { value: 42 },
      controllers: { value: 'fixed' },
    })
    expect(results[1]!.prompt).toEqual(results[0]!.prompt)
    expect(results[2]!.prompt).toEqual(results[0]!.prompt)
  })

  it('groups fanout by source and avoids existing named-net names', () => {
    const secondConsumer = lgNode(3, 'CLIPTextEncode', {
      inputs: [{ name: 'clip', link: null }], outputs: [{ name: 'dinkster.conditioning' }], widgets_values: ['second'],
    })
    const result = importLitegraph(workflow([
      producer([10, 11]),
      consumer(null),
      secondConsumer,
      controller(11),
      lgNode(6, 'SetNode', {
        inputs: [{ name: '*', link: 10 }], outputs: [{ name: '*' }], widgets_values: ['use_everywhere_0'],
      }),
    ], [lgLink(10, 1, 1, 6, 0), lgLink(11, 1, 1, 5, 0)], {
      extra: { ue_links: [ue(), ue({ downstream: 3 })] },
    }), resolve)
    expect(errorsOf(result.diagnostics)).toEqual([])
    const nets = new Map(Object.values(result.document!.graphs.g0!.nets).map((net) => [net.name, net]))
    expect(nets.get('use_everywhere_0')).toEqual(expect.objectContaining({ sinks: [] }))
    expect(nets.get('use_everywhere_1')).toEqual(expect.objectContaining({
      source: { node: 'n1', port: 'out1' },
      sinks: [{ node: 'n2', port: 'clip' }, { node: 'n3', port: 'clip' }],
    }))
  })

  it.each([
    ['noncanonical ID', ue({ upstream: '01' })],
    ['sentinel ID', ue({ upstream: -10 })],
    ['unsafe slot', ue({ downstream_slot: Number.MAX_SAFE_INTEGER + 1 })],
    ['empty type', ue({ type: '' })],
    ['extra field', ue({ priority: 1 })],
  ])('rejects a manifest entry with %s', (_label, entry) => {
    const result = importLitegraph(workflow([producer(), consumer(null), controller()], [], {
      extra: { ue_links: [entry] },
    }), resolve)
    expect(result.document).toBeUndefined()
    expect(codesOf(errorsOf(result.diagnostics))).toContain('import.ue.entryInvalid')
  })

  it('fails closed for missing endpoints, target conflicts, duplicate targets, bad controllers, and over-budget manifests', () => {
    const inputs: [JsonObject, string][] = [
      [workflow([producer(), consumer(null), controller()], [], { extra: { ue_links: [ue({ upstream: 99 })] } }), 'import.ue.nodeMissing'],
      [workflow(
        [producer([10, 11]), consumer(10), controller(11)],
        [lgLink(10, 1, 1, 2, 0), lgLink(11, 1, 1, 5, 0)],
        { extra: { ue_links: [ue()] } },
      ), 'import.ue.targetConflict'],
      [workflow(
        [producer([11]), consumer(null), controller(11)],
        [lgLink(11, 1, 1, 5, 0)],
        { extra: { ue_links: [ue(), ue({ upstream: '1' })] } },
      ), 'import.ue.targetDuplicate'],
      [workflow([producer(), consumer(null), lgNode(5, 'CLIPTextEncode')], [], { extra: { ue_links: [ue()] } }), 'import.ue.controllerInvalid'],
      [workflow(
        [producer([11]), consumer(null), controller(11)],
        [lgLink(11, 1, 9, 5, 0)],
        { extra: { ue_links: [ue({ upstream_slot: 9 })] } },
      ), 'import.ue.endpointUnavailable'],
      [workflow([
        producer([11]),
        consumer(10),
        lgNode(5, 'Anything Everywhere', {
          inputs: [{ name: 'anything', link: 11 }], outputs: [{ name: '*', links: [10] }],
        }),
      ], [lgLink(10, 5, 0, 2, 0), lgLink(11, 1, 1, 5, 0)], {
        extra: { ue_links: [ue()] },
      }), 'import.ue.controllerWireUnsupported'],
      [workflow([producer(), consumer(null), controller()], [], { extra: { ue_links: Array.from({ length: maxUeLinks + 1 }, () => ue()) } }), 'import.ue.manifestInvalid'],
    ]
    for (const [input, code] of inputs) {
      const result = importLitegraph(input, resolve)
      expect(result.document, code).toBeUndefined()
      expect(codesOf(errorsOf(result.diagnostics)), code).toContain(code)
    }
  })

  it('rejects malformed or absent temporary-link markers', () => {
    for (const [value, code] of [[['01'], 'import.ue.temporaryLinksInvalid'], [[10], 'import.ue.temporaryLinkMissing']] as const) {
      const result = importLitegraph(workflow([producer(), consumer(null), controller()], [], {
        extra: { ue_links: [ue()], links_added_by_ue: value },
      }), resolve)
      expect(result.document).toBeUndefined()
      expect(codesOf(errorsOf(result.diagnostics))).toContain(code)
    }
    const missingManifest = importLitegraph(workflow([producer(), consumer(10), controller()], [lgLink(10, 1, 1, 2, 0)], {
      extra: { links_added_by_ue: [10] },
    }), resolve)
    expect(missingManifest.document).toBeUndefined()
    expect(codesOf(errorsOf(missingManifest.diagnostics))).toContain('import.ue.manifestMissing')

    const missingControllerManifest = importLitegraph(workflow([
      producer(), consumer(null), controller(),
    ]), resolve)
    expect(missingControllerManifest.document).toBeUndefined()
    expect(codesOf(errorsOf(missingControllerManifest.diagnostics))).toContain('import.ue.manifestMissing')

    const missingConvertedManifest = importLitegraph(workflow([
      lgNode(1, 'CheckpointLoaderSimple', {
        outputs: [{ name: 'dinkster.model' }, { name: 'dinkster.clip' }, { name: 'dinkster.vae' }],
        widgets_values: ['x'], properties: { ue_convert: true },
      }),
      consumer(null),
    ]), resolve)
    expect(missingConvertedManifest.document).toBeUndefined()
    expect(codesOf(errorsOf(missingConvertedManifest.diagnostics))).toContain('import.ue.manifestMissing')

    const unrelated = importLitegraph(workflow([producer(), consumer(10), controller()], [lgLink(10, 1, 0, 2, 0)], {
      extra: { ue_links: [ue()], links_added_by_ue: [10] },
    }), resolve)
    expect(unrelated.document).toBeUndefined()
    expect(codesOf(errorsOf(unrelated.diagnostics))).toContain('import.ue.temporaryLinkUnclaimed')
  })
})

// -- view extras ------------------------------------------------------------------

describe('view extras', () => {
  it('imports only an exact true flags.collapsed value as minimized view state', () => {
    const json = workflow([
      lgNode(1, 'CLIPTextEncode', { widgets_values: ['a'], flags: { collapsed: true } }),
      lgNode(2, 'CLIPTextEncode', { widgets_values: ['b'], flags: { collapsed: false } }),
      lgNode(3, 'CLIPTextEncode', { widgets_values: ['c'], flags: { collapsed: 'yes' } }),
    ])
    const { document, diagnostics } = importLitegraph(json, resolve)
    expect(errorsOf(diagnostics)).toEqual([])
    expect(document!.view.graphs.g0!.nodes.n1).toMatchObject({ collapsed: true })
    expect(document!.view.graphs.g0!.nodes.n2).not.toHaveProperty('collapsed')
    expect(document!.view.graphs.g0!.nodes.n3).not.toHaveProperty('collapsed')
  })

  it('imports groups', () => {
    const json = workflow([lgNode(1, 'CLIPTextEncode', { widgets_values: ['x'] })], [], {
      groups: [
        { title: 'Stage 1', bounding: [0, 0, 400, 300], color: '#3f789e' },
        { bounding: 'garbage' },
      ],
    })
    const { document, diagnostics } = importLitegraph(json, resolve)
    const groups = document!.view.graphs[document!.root]!.groups!
    expect(Object.keys(groups)).toEqual(['grp0'])
    expect(groups['grp0']).toMatchObject({
      id: 'grp0',
      title: 'Stage 1',
      bounds: { x: 0, y: 0, width: 400, height: 300 },
      color: '#3f789e',
    })
    expect(codesOf(diagnostics)).toContain('import.group.malformed')
  })

  it('imports Note nodes as visible virtual nodes', () => {
    const json = workflow([
      lgNode(1, 'Note', { pos: [50, 60], widgets_values: ['remember this'] }),
      lgNode(2, 'CLIPTextEncode', { widgets_values: ['x'] }),
    ])
    const { document, diagnostics } = importLitegraph(json, resolve)
    const g = document!.graphs[document!.root]!
    expect(g.nodes['n1']).toEqual({
      id: 'n1', type: 'dinkster.note', virtual: true,
      values: { text: 'remember this' },
    })
    expect(document!.view.graphs[document!.root]!.nodes['n1']).toEqual({
      position: { x: 50, y: 60 },
    })
    expect(codesOf(diagnostics)).not.toContain('import.schema.missing')
  })

  it('imports MarkdownNote text, geometry, and color', () => {
    const json = workflow([
      lgNode(7, 'MarkdownNote', {
        pos: [12, 34], size: [420, 210], widgets_values: ['# Heading'], color: '#335577',
      }),
    ])
    const { document } = importLitegraph(json, resolve)
    expect(document).toBeDefined()
    expect(document!.graphs.g0!.nodes.n7).toMatchObject({
      type: 'dinkster.markdown_note', virtual: true,
      values: { text: '# Heading' },
    })
    expect(document!.view.graphs.g0!.nodes.n7).toMatchObject({
      position: { x: 12, y: 34 }, size: { width: 420, height: 210 }, color: '#335577',
    })
  })
})

it('imports a ComfyUI FLOATS wire into Create Hook Keyframes From Floats as list<FLOAT>', () => {
  const float = { kind: 'concrete', types: ['FLOAT'] }
  const fromFloats = parseDinksterSchema('dinkster.models.create_hook_keyframes_from_floats', { schemaVersion: 2, body: [
    { kind: 'input', id: 'floats_strength', type: float, required: true, default: -1,
      widget: { type: 'NUMBER', min: -1, step: 0.001 }, pinFirst: true, acceptsList: true },
    { kind: 'input', id: 'start_percent', type: float, required: true, default: 0, widget: { type: 'NUMBER', min: 0, max: 1, step: 0.001 } },
    { kind: 'input', id: 'end_percent', type: float, required: true, default: 1, widget: { type: 'NUMBER', min: 0, max: 1, step: 0.001 } },
    { kind: 'input', id: 'prev_hook_kf', type: { kind: 'concrete', types: ['HOOK_KEYFRAMES'] }, required: false },
    { kind: 'output', id: 'HOOK_KF', type: { kind: 'concrete', types: ['HOOK_KEYFRAMES'] } },
  ] }).schema!
  const createList = parseDinksterSchema('dinkster.utilities.create_list', { schemaVersion: 2, body: [
    { kind: 'group', id: 'inputs', keys: { numbered: { prefix: 'input', start: 0, pad: 0 } }, grows: 'link',
      minMembers: 1, optionalAfterMinimum: true,
      value: { kind: 'input', id: 'input', type: { kind: 'variable', templateId: 'T' }, required: true, acceptsList: true } },
    { kind: 'output', id: 'list', type: { kind: 'list', element: { kind: 'variable', templateId: 'T' } } },
  ] }).schema!
  const source = parseDinksterSchema('FloatProducer', { body: [{ kind: 'output', id: 'FLOAT', type: float }] }).schema!
  const translations: ComfyTranslation[] = [
    { schema: createList, rule: { from: 'CreateList', cases: [{ to: createList.type, outputs: { list: 'list' },
      inputFamilies: { inputs: { kind: 'copy', sourceFamily: 'inputs', inputs: { input: { kind: 'copy', input: 'input' } },
        sourceTemplate: { inputs: ['input'] } } } }] } },
    { schema: fromFloats, rule: { from: 'CreateHookKeyframesFromFloats', cases: [{ to: fromFloats.type, outputs: { HOOK_KF: 'HOOK_KF' },
      inputs: Object.fromEntries(['floats_strength', 'start_percent', 'end_percent', 'prev_hook_kf']
        .map((id) => [id, { kind: 'copy' as const, input: id }])) }] } },
  ]
  const localResolve = (type: string) => [source, createList, fromFloats].find((schema) => schema.type === type)
  const imported = importLitegraph({ nodes: [
    { id: 1, type: source.type, outputs: [{ name: 'FLOAT', type: 'FLOAT', links: [1] }] },
    { id: 2, type: source.type, outputs: [{ name: 'FLOAT', type: 'FLOAT', links: [2] }] },
    { id: 3, type: 'CreateList', inputs: [{ name: 'inputs.input0', type: '*', link: 1 }, { name: 'inputs.input1', type: '*', link: 2 }],
      outputs: [{ name: 'list', type: 'FLOATS', links: [3] }] },
    { id: 4, type: 'CreateHookKeyframesFromFloats', widgets_values: [0.2, 0.8],
      inputs: [{ name: 'floats_strength', type: 'FLOATS', link: 3 }, { name: 'prev_hook_kf', type: 'HOOK_KEYFRAMES', link: null }],
      outputs: [{ name: 'HOOK_KF', type: 'HOOK_KEYFRAMES', links: [] }] },
    { id: 5, type: 'sg', inputs: [{ name: 'strengths', type: 'FLOATS' }], outputs: [] },
  ], links: [[1, 1, 0, 3, 0, 'FLOAT'], [2, 2, 0, 3, 1, 'FLOAT'], [3, 3, 0, 4, 0, 'FLOATS']],
  definitions: { subgraphs: [{ id: 'sg', name: 'Unused strengths', version: 1, nodes: [], links: [],
    inputs: [{ id: 'in', name: 'strengths', type: 'FLOATS', linkIds: [] }], outputs: [] }] } },
  localResolve, undefined, translations)
  expect(imported.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
  const graph = imported.document!.graphs.g0!
  expect(graph.nodes.n4).toMatchObject({ type: fromFloats.type, values: { start_percent: 0.2, end_percent: 0.8 } })
  expect(Object.values(graph.links).map((link) => [link.from, link.to])).toContainEqual(
    [{ node: 'n3', port: 'list' }, { node: 'n4', port: 'floats_strength' }])
  const solved = solveGraphTypes(graph, localResolve)
  expect(solved.portTypeOf(asNodeId('n3'), 'output', 'list')).toEqual({ kind: 'list', element: { kind: 'concrete', name: 'FLOAT' } })
  expect([...solved.linkVerdicts.values()]).toEqual(['ok', 'ok', 'ok'])
  // A FLOATS slot with nothing inside to take its type from still names list<FLOAT>.
  expect(boundaryItems(imported.document!.graphs.sg!.boundary, 'inputs')[0]!.binds).toEqual(
    { kind: 'unbound', type: { kind: 'list', element: { kind: 'concrete', name: 'FLOAT' } } })

  // FLOATS outputs in the wild come from custom packs: an uninstalled producer
  // imports as a missing node and keeps its wire into the list input.
  const uninstalled = importLitegraph({ nodes: [
    { id: 1, type: 'FloatsFromSomePack', widgets_values: ['0.1, 0.5'], outputs: [{ name: 'FLOATS', type: 'FLOATS', links: [1] }] },
    { id: 2, type: 'CreateHookKeyframesFromFloats', widgets_values: [0.2, 0.8],
      inputs: [{ name: 'floats_strength', type: 'FLOATS', link: 1 }, { name: 'prev_hook_kf', type: 'HOOK_KEYFRAMES', link: null }],
      outputs: [{ name: 'HOOK_KF', type: 'HOOK_KEYFRAMES', links: [] }] },
  ], links: [[1, 1, 0, 2, 0, 'FLOATS']] }, localResolve, undefined, translations)
  expect(uninstalled.diagnostics.map((item) => item.code)).toEqual(['import.schema.missing'])
  expect(Object.values(uninstalled.document!.graphs.g0!.links).map((link) => [link.from, link.to])).toEqual(
    [[{ node: 'n1', port: 'FLOATS' }, { node: 'n2', port: 'floats_strength' }]])
})
