/**
 * Interface elaboration tests. The contract under test:
 * (schema body, stored state, link existence) -> effective ordered interface,
 * deterministic, with every row at its flattened id, members in stored order
 * with their keys as identity, the chosen option's rows only, type choice
 * rows that follow the pin, and input/output symmetry.
 * Elaboration never sees solved types - nothing here constructs any.
 */
import { describe, expect, it } from 'vitest'
import type { GraphDef, WorkflowDocument } from '../src/format/document.js'
import { asGraphDefId, asLineageId, asNodeId } from '../src/ids.js'
import { buildGraphConnectivity, elabInputsOf, elabOutputsOf, elaborateInterface, ElaborationMemory, EMPTY_CONNECTIVITY, inGoneMember, lookupAnswerFits, lookupSitesOf, type Connectivity, type FormulaContext, type LookupAnswerState } from '../src/schema/elaborate.js'
import { UNKNOWN } from '../src/mirror/formula.js'
import { checkBody, initialDynamicStateOf } from '../src/schema/body.js'
import { declaredWidgetLooksOnly, resolveWidgetRepresentation } from '../src/schema/model.js'
import type { BodyRow, ChoiceSpec, GroupSpec, InputSpec, NodeSchema, OutputSpec, TypeChoiceSpec } from '../src/schema/model.js'
import { parseDinksterSchema } from '../src/schema/dinkster-wire.js'
import { registerCatalog } from '../src/i18n/index.js'
import english from '../../app/src/locales/en.json'

registerCatalog('en', english)

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

const schemaOf = (body: BodyRow[]): NodeSchema => ({
  type: 'Test',
  displayName: 'Test',
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body,
})

const intInput = (id: string, extra: Partial<InputSpec> = {}): InputSpec => ({
  kind: 'input',
  id,
  type: { kind: 'concrete', name: 'INT' },
  optional: false,
  widget: { widgetType: 'INT', options: {}, default: 0 },
  ...extra,
})

const socketInput = (id: string, type = 'IMAGE', extra: Partial<InputSpec> = {}): InputSpec => ({
  kind: 'input',
  id,
  type: { kind: 'concrete', name: type },
  optional: false,
  ...extra,
})

const output = (id: string, type = 'IMAGE', extra: Partial<OutputSpec> = {}): OutputSpec => ({
  kind: 'output',
  id,
  type: { kind: 'concrete', name: type },
  ...extra,
})

/** A group of IMAGE pins named image0, image1, ... (or by the given names). */
const imageGroup = (id: string, opts: { min?: number; max?: number; names?: string[] } = {}): GroupSpec => ({
  kind: 'group',
  id,
  value: socketInput('item', 'IMAGE'),
  keys: opts.names ? { kind: 'named', names: opts.names } : { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
  grows: 'link',
  minMembers: opts.min ?? 1,
  ...(opts.max !== undefined ? { maxMembers: opts.max } : opts.names ? {} : { maxMembers: 4 }),
})

/** A group of records: each member holds an image and an optional mask. */
const recordGroup = (id: string, opts: { min?: number; max?: number } = {}): GroupSpec => ({
  kind: 'group',
  id,
  member: [socketInput('image', 'IMAGE'), socketInput('mask', 'MASK', { optional: true })],
  keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
  grows: 'link',
  minMembers: opts.min ?? 1,
  maxMembers: opts.max ?? 3,
})

const choiceOf = (id: string, options: ChoiceSpec['options'], extra: Partial<ChoiceSpec> = {}): ChoiceSpec => ({
  kind: 'choice',
  id,
  options,
  shared: [],
  required: true,
  ...extra,
})

const openSlot = (id: string, rows: BodyRow[], type = 'MODEL'): TypeChoiceSpec => ({
  kind: 'typeChoice',
  id,
  type: { kind: 'concrete', name: type },
  rows,
  required: false,
})

const connectedInputs = (...ports: string[]): Connectivity => ({
  isInputConnected: (port) => ports.includes(port),
  isOutputConnected: () => false,
})

const ghostOf = (input: { origin: { kind: string; ghost?: boolean } }): boolean =>
  input.origin.kind === 'member' && input.origin.ghost === true

const noState = { values: {} }

// ---------------------------------------------------------------------------
// Static pass-through
// ---------------------------------------------------------------------------

describe('static schemas', () => {
  it('keeps authored choices separate from values and scopes explicit extra input types', () => {
    const schema: NodeSchema = {
      ...schemaOf([{ ...socketInput('choice', 'COMBO'), widget: { widgetType: 'COMBO', options: { options: ['seed'] }, editableOptions: true } }]),
      additionalInputs: { kind: 'variable', templateId: 'T' },
    }
    const names = ['index', 'sparse.009', ...Array.from({ length: 150 }, (_, index) => `extra_${index * 3}`)]
    const values = { choice: 'outside', unlisted: 42 }
    const result = elaborateInterface(schema, {
      values, additionalInputs: names, dynamic: { choice: { options: ['same', 'same', false, 7] } },
    })
    expect(result.diagnostics).toEqual([])
    const inputs = elabInputsOf(result)
    expect(inputs.map((input) => input.apiName)).toEqual(['choice', ...names])
    expect(inputs[0]!.spec.widget!.options['options']).toEqual(['same', 'same', false, 7])
    expect(inputs[1]!.spec).toMatchObject({ optional: true, type: { kind: 'variable', templateId: 'index:T' } })
    expect(inputs[2]!.spec.type).toEqual({ kind: 'variable', templateId: 'sparse.009:T' })
    expect(values.choice).toBe('outside')
    expect(elabInputsOf(elaborateInterface(schema, { values, dynamic: { choice: { options: [] } } }))[0]!.spec.widget!.options['options']).toEqual([])
    const closed = elaborateInterface(schemaOf([socketInput('choice', 'COMBO')]), { values, additionalInputs: ['index'] })
    expect(closed.diagnostics.map((diag) => diag.code)).toContain('elab.additionalInput.closed')
    expect(elabInputsOf(closed).map((input) => input.apiName)).toEqual(['choice'])
    const collision = elaborateInterface({ ...schema, body: [...schema.body, imageGroup('items')] }, {
      values, additionalInputs: ['choice', 'items.inactive', 'items'],
    })
    expect(collision.diagnostics.filter((diag) => diag.code === 'elab.additionalInput.reserved')).toHaveLength(3)
  })

  it('formats raw row names without changing identity or authored labels', () => {
    const values = { noise_seed: 19 }
    const schema = schemaOf([
      intInput('noise_seed'),
      intInput('pack_label', { displayName: 'Pack_Label' }),
      output('FLOAT'),
      output('custom_output', 'IMAGE', { displayName: 'Image A' }),
      { kind: 'section', id: 'advanced_options', rows: [intInput('sampler_name')] },
      imageGroup('values', { names: ['a', 'image_b'], min: 2 }),
    ])
    const before = JSON.stringify({ schema, values })
    const e = elaborateInterface(schema, { values, dynamic: { values: { members: ['a', 'image_b'] } } })
    expect(elabInputsOf(e).map((i) => [i.spec.displayName, i.address.port, i.apiName])).toEqual([
      ['noise seed', 'noise_seed', 'noise_seed'],
      ['Pack_Label', 'pack_label', 'pack_label'],
      ['sampler name', 'sampler_name', 'sampler_name'],
      ['a', 'values.a', 'values.a'],
      ['image b', 'values.image_b', 'values.image_b'],
    ])
    expect(elabOutputsOf(e).map((o) => [o.spec.displayName, o.address.port])).toEqual([
      ['float', 'FLOAT'], ['Image A', 'custom_output'],
    ])
    expect(e.items.find((i) => i.kind === 'section')).toMatchObject({ spec: { id: 'advanced_options', displayName: 'Advanced options' } })
    expect(e.items.find((i) => i.kind === 'box')).toMatchObject({ label: 'Values' })
    expect(JSON.stringify({ schema, values })).toBe(before)
    const records = elaborateInterface(schemaOf([recordGroup('layers')]), noState)
    expect(records.items.find((i) => i.kind === 'box' && i.box === 'member')).toMatchObject({ label: 'Item 1' })
    expect(elabInputsOf(records)[0]).toMatchObject({ ownLabel: 'image', spec: { displayName: 'item 1 image' } })
    const choice = elaborateInterface(schemaOf([choiceOf('output_mode', [
      { key: 'body_mesh', rows: [intInput('noise_seed')] },
    ])]), noState)
    expect(choice.items.find((i) => i.kind === 'box' && i.box === 'option')).toMatchObject({ label: 'Body mesh' })
    expect(elabInputsOf(choice)[0]).toMatchObject({ spec: { displayName: 'output mode', widget: { options: { options: ['body_mesh'] } } } })
    const unnamed = parseDinksterSchema('example.raw_node', { body: [] } as never)
    expect(unnamed.schema).toMatchObject({ type: 'example.raw_node', displayName: 'Example.raw_node' })
  })

  it('elaborates a static schema unchanged, in declared order', () => {
    const schema = schemaOf([
      output('out0'),
      socketInput('image'),
      { kind: 'section', id: 'adv', displayName: 'Advanced', rows: [intInput('strength')] },
    ])
    const e = elaborateInterface(schema, noState)
    expect(e.diagnostics).toEqual([])
    expect(e.items.map((i) => (i.kind === 'section' ? `section:${i.spec.id}` : i.kind === 'input' || i.kind === 'output' ? `${i.kind}:${i.address.port}` : i.kind))).toEqual([
      'output:out0',
      'input:image',
      'section:adv',
      'input:strength',
    ])
    const strength = elabInputsOf(e).find((i) => i.address.port === 'strength')!
    expect(strength.origin).toEqual({ kind: 'static' })
    expect(strength.apiName).toBe('strength')
    expect(strength.spec.section).toBe('adv')
  })

  it('keeps a choice output address when its selected type changes', () => {
    const image = output('images')
    const list = output('images', 'IMAGE', { type: { kind: 'list', element: image.type } })
    const schema = schemaOf([choiceOf('as', [
      { key: 'list', rows: [list] },
      { key: 'batch', rows: [image] },
    ])])
    checkBody(schema.body)
    for (const [selected, type] of [['list', list.type], ['batch', image.type]] as const) {
      const active = elaborateInterface(schema, { values: {}, dynamic: { as: { selected } } })
      expect(elabOutputsOf(active).map((row) => [row.address.port, row.spec.type])).toEqual([['as.images', type]])
    }
    expect(() => checkBody([choiceOf('as', [{ key: 'batch', rows: [image, image] }])])).toThrow('declared twice')
  })

  it('censuses every option of a choice, including a shared row two options use, without changing the active interface', () => {
    const schema = schemaOf([choiceOf('mode', [
      { key: 'a', rows: [{ kind: 'use', id: 'file' }] },
      { key: 'b', rows: [{ kind: 'use', id: 'file' }, socketInput('other', 'AUDIO')] },
    ], { shared: [socketInput('file', 'IMAGE')] })])
    expect(() => checkBody(schema.body)).not.toThrow()
    const node = { values: {}, dynamic: { mode: { selected: 'a' } } }
    const active = elaborateInterface(schema, node)
    expect(active.diagnostics).toEqual([])
    expect(elabInputsOf(active).map((input) => input.spec.id)).toEqual(['mode', 'mode.file'])
    const stored = elaborateInterface(schema, node, EMPTY_CONNECTIVITY, { includeDormant: true })
    expect(stored.diagnostics).toEqual([])
    expect(elabInputsOf(stored).map((input) => input.spec.id)).toEqual(expect.arrayContaining(['mode.file', 'mode.other']))
    expect(elabInputsOf(stored).find((input) => input.spec.id === 'mode.other')!.apiName).toBeUndefined()
    expect(elaborateInterface(schema, node)).toEqual(active)
  })

  it('reads a shared choice key an unchosen option leaves out as that option\'s start key, and reports an undeclared key once', () => {
    // Save Video's shape: webm offers only auto and av1 of the shared codec.
    const schema = schemaOf([choiceOf('format', [
      { key: 'mp4', rows: [{ kind: 'use', id: 'codec' }] },
      { key: 'webm', rows: [{ kind: 'use', id: 'codec', only: ['auto', 'av1'] }] },
    ], { shared: [choiceOf('codec', [
      { key: 'auto', rows: [] },
      { key: 'h264', rows: [intInput('crf')] },
      { key: 'av1', rows: [intInput('cq')] },
    ], { default: 'h264' })] })])
    const census = (format: string, codec: string) => elaborateInterface(schema,
      { values: {}, dynamic: { format: { selected: format }, 'format.codec': { selected: codec } } },
      EMPTY_CONNECTIVITY, { includeDormant: true })

    const stored = census('mp4', 'h264')
    expect(stored.diagnostics).toEqual([])
    expect(stored.choices).toEqual({ format: 'mp4', 'format.codec': 'h264' })
    expect(stored.unstoredChoices).toBeUndefined()
    // The census still reaches the rows of every codec option.
    expect(elabInputsOf(stored).map((input) => input.spec.id)).toEqual(expect.arrayContaining(['format.codec.crf', 'format.codec.cq']))
    const selectors = elabInputsOf(stored).filter((input) => input.spec.id === 'format.codec')
    expect(selectors.map((input) => input.derivedValue)).toEqual(['h264', 'auto'])

    // The chosen option that leaves the key out treats it as a removed
    // option and goes to its own start key.
    const removed = (format: string, codec: string) => census(format, codec).diagnostics
      .map((diagnostic) => [diagnostic.code, diagnostic.severity, diagnostic.data])
    expect(removed('webm', 'h264')).toEqual([['elab.combo.removedOption', 'warning', { construct: 'format.codec', selected: 'auto', removed: 'h264', row: 'codec' }]])
    // A key no option declares is reported once, not once per place, with
    // the chosen place's start key whichever place is read first.
    expect(removed('mp4', 'vp9')).toEqual([['elab.combo.removedOption', 'warning', { construct: 'format.codec', selected: 'h264', removed: 'vp9', row: 'codec' }]])
    expect(removed('webm', 'vp9')).toEqual([['elab.combo.removedOption', 'warning', { construct: 'format.codec', selected: 'auto', removed: 'vp9', row: 'codec' }]])
  })
})

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

describe('groups', () => {
  it.each([false, true])('a new node stores the first minimum keys; members past the minimum of an optional-after-minimum group are optional (named=%s)', (named) => {
    const parsed = parseDinksterSchema('Positional', {
      schemaVersion: 2,
      nodeType: 'Positional',
      body: [{
        kind: 'group', id: 'items', minMembers: 2, optionalAfterMinimum: true, grows: 'link',
        ...(named ? { keys: { named: ['z', 'a', 'b', 'c'] } } : { keys: { numbered: { prefix: 'item', start: 0 } }, maxMembers: 12 }),
        value: { kind: 'input', id: 'entry', type: { kind: 'concrete', types: ['IMAGE'] }, required: true },
      }],
    })
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.schema).toBeDefined()
    const first = named ? ['z', 'a'] : ['item0', 'item1']
    expect(initialDynamicStateOf(parsed.schema!).items?.members).toEqual(first)
    const tails = named ? ['c', 'b'] : ['item10', 'item2']
    const e = elaborateInterface(parsed.schema!, { values: {}, dynamic: { items: { members: [...first, ...tails] } } })
    expect(e.diagnostics).toEqual([])
    const stored = elabInputsOf(e).filter((input) => !ghostOf(input))
    expect(stored.map((input) => [input.address.port, input.apiName, input.spec.optional])).toEqual(
      [...first, ...(named ? ['b', 'c'] : tails)].map((key, index) => [`items.${key}`, `items.${key}`, index >= 2]),
    )
  })

  it('a node with no stored members offers members up to the minimum, which never compile', () => {
    const schema = schemaOf([imageGroup('images', { min: 2, max: 4 })])
    const fresh = elabInputsOf(elaborateInterface(schema, noState))
    expect(fresh.map((i) => i.address.port)).toEqual(['images.image0', 'images.image1'])
    expect(fresh.map((i) => i.origin)).toEqual([
      { kind: 'member', construct: 'images', ordinal: 0, key: 'image0', ghost: true },
      { kind: 'member', construct: 'images', ordinal: 1, key: 'image1', ghost: true },
    ])
    expect(fresh.map((i) => [i.spec.optional, i.apiName])).toEqual([[true, undefined], [true, undefined]])

    const dynamic = initialDynamicStateOf(schema)
    expect(dynamic).toEqual({ images: { members: ['image0', 'image1'], seq: 2 } })
    const stored = elabInputsOf(elaborateInterface(schema, { values: {}, dynamic }))
    expect(stored.map((i) => [i.address.port, i.spec.optional, i.apiName])).toEqual([
      ['images.image0', false, 'images.image0'],
      ['images.image1', false, 'images.image1'],
    ])
    // A spare member appears once every member is in use.
    const used = elabInputsOf(elaborateInterface(schema, { values: {}, dynamic }, connectedInputs('images.image0', 'images.image1')))
    expect(used.map((i) => [i.address.port, ghostOf(i), i.apiName])).toEqual([
      ['images.image0', false, 'images.image0'],
      ['images.image1', false, 'images.image1'],
      ['images.image2', true, undefined],
    ])
  })

  it('stored members keep their keys and stored order; a spare continues past the highest key', () => {
    const node = { values: {}, dynamic: { images: { members: ['image5', 'image2'] } } }
    const e = elaborateInterface(schemaOf([imageGroup('images', { min: 1, max: 4 })]), node, connectedInputs('images.image5', 'images.image2'))
    expect(elabInputsOf(e).map((i) => [i.address.port, i.apiName, i.origin.kind === 'member' ? i.origin.ordinal : undefined])).toEqual([
      ['images.image5', 'images.image5', 0],
      ['images.image2', 'images.image2', 1],
      ['images.image6', undefined, 2],
    ])
  })

  it('stops growing at the cap and refuses a group stored above it', () => {
    const capped = elaborateInterface(
      schemaOf([imageGroup('images', { min: 1, max: 2 })]),
      { values: {}, dynamic: { images: { members: ['image0', 'image1'] } } },
      connectedInputs('images.image0', 'images.image1'),
    )
    expect(elabInputsOf(capped)).toHaveLength(2) // no spare at the cap
    expect(capped.diagnostics).toEqual([])

    const over = elaborateInterface(
      schemaOf([imageGroup('images', { min: 1, max: 2 })]),
      { values: {}, dynamic: { images: { members: ['image0', 'image1', 'image2'] } } },
    )
    expect(over.diagnostics.some((d) => d.code === 'elab.autogrow.overMax')).toBe(true)
    expect(elabInputsOf(over)).toEqual([])
  })

  it('named keys are the flattened ids and labels; the spare takes the first unused name', () => {
    const e = elaborateInterface(
      schemaOf([imageGroup('ops', { names: ['first', 'second'], min: 1 })]),
      { values: {}, dynamic: { ops: { members: ['first'] } } },
      connectedInputs('ops.first'),
    )
    expect(elabInputsOf(e).map((i) => [i.spec.displayName, i.apiName])).toEqual([
      ['first', 'ops.first'],
      ['second', undefined], // spare
    ])
  })

  it('members take the section that holds their group', () => {
    const e = elaborateInterface(schemaOf([{ kind: 'section', id: 's', rows: [imageGroup('images', { min: 1 })] }]), noState)
    expect(elabInputsOf(e).length).toBeGreaterThan(0)
    for (const input of elabInputsOf(e)) expect(input.spec.section).toBe('s')
  })
})

// ---------------------------------------------------------------------------
// Groups of records (one member = several rows)
// ---------------------------------------------------------------------------

describe('groups of records', () => {
  it('stamps every member row per member, in declared order, sharing member key and ordinal', () => {
    const node = { values: {}, dynamic: { items: { members: ['item0'] } } }
    const e = elaborateInterface(schemaOf([recordGroup('items', { min: 1, max: 3 })]), node, connectedInputs('items.item0.image'))
    expect(e.diagnostics).toEqual([])
    const inputs = elabInputsOf(e)
    expect(inputs.map((i) => i.address.port)).toEqual([
      'items.item0.image',
      'items.item0.mask',
      'items.item1.image',
      'items.item1.mask',
    ])
    expect(inputs.map((i) => i.origin)).toEqual([
      { kind: 'member', construct: 'items', ordinal: 0, key: 'item0' },
      { kind: 'member', construct: 'items', ordinal: 0, key: 'item0' },
      { kind: 'member', construct: 'items', ordinal: 1, key: 'item1', ghost: true },
      { kind: 'member', construct: 'items', ordinal: 1, key: 'item1', ghost: true },
    ])
    // A row's own optionality holds inside a stored member; a spare member's
    // rows are always optional.
    expect(inputs.map((i) => i.spec.optional)).toEqual([false, true, true, true])
    // A numbered member is labeled by its prefix and position.
    expect(inputs.map((i) => i.spec.displayName)).toEqual([
      'item 1 image',
      'item 1 mask',
      'item 2 image',
      'item 2 mask',
    ])
    expect(inputs.map((i) => i.apiName)).toEqual([
      'items.item0.image',
      'items.item0.mask',
      undefined,
      undefined,
    ])
  })

  it('a link on any row of a member counts as use and offers the spare member', () => {
    const node = { values: {}, dynamic: { items: { members: ['item0'] } } }
    const unused = elabInputsOf(elaborateInterface(schemaOf([recordGroup('items')]), node))
    expect(unused.map((i) => i.address.port)).toEqual(['items.item0.image', 'items.item0.mask'])
    // Only the OPTIONAL mask row of the stored member is wired.
    const used = elabInputsOf(elaborateInterface(schemaOf([recordGroup('items')]), node, connectedInputs('items.item0.mask')))
    expect(used.filter(ghostOf).map((i) => i.address.port)).toEqual(['items.item1.image', 'items.item1.mask'])
  })

  describe('growth items (members of only boxes)', () => {
    const growthsOf = (e: ReturnType<typeof elaborateInterface>) =>
      e.items.filter((i): i is Extract<typeof i, { kind: 'growth' }> => i.kind === 'growth')
    const nested = (opts: { innerMin: number; outerMin?: number; outerMax?: number; withStatic?: boolean }): GroupSpec => ({
      kind: 'group',
      id: 'items',
      member: [
        ...(opts.withStatic ? [socketInput('img')] : []),
        {
          kind: 'group',
          id: 'sub',
          value: socketInput('s'),
          keys: { kind: 'numbered', prefix: 'sub', start: 0, pad: 0 },
          grows: 'link',
          minMembers: opts.innerMin,
          maxMembers: 4,
        },
      ],
      keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
      grows: 'link',
      minMembers: opts.outerMin ?? 0,
      maxMembers: opts.outerMax ?? 5,
    })

    it('a spare member that shows nothing is replaced by a growth item with materialize frames', () => {
      // Fresh node, min-0 outer, min-0 inner: the spare member offers no
      // inner members of its own, so a growth item stands in. Its frames
      // persist the offered member.
      const bare = elaborateInterface(schemaOf([nested({ innerMin: 0 })]), noState)
      expect(elabInputsOf(bare)).toHaveLength(0)
      expect(growthsOf(bare)).toEqual([
        {
          kind: 'growth',
          construct: 'items',
          side: 'input',
          label: 'items',
          frames: [{ construct: 'items', members: ['item0'], seq: 1 }],
          boxes: ['group:items'],
        },
      ])
    })

    it('no growth item when the spare member shows something', () => {
      // Inner min > 0: the spare member offers its inner minimum, so pins
      // exist and connecting one grows the group.
      const minFill = elaborateInterface(schemaOf([nested({ innerMin: 1 })]), noState)
      expect(growthsOf(minFill)).toHaveLength(0)
      expect(elabInputsOf(minFill).length).toBeGreaterThan(0)

      // A plain row beside the inner group shows the spare member: no growth.
      const mixed = elaborateInterface(schemaOf([nested({ innerMin: 0, withStatic: true })]), noState)
      expect(growthsOf(mixed)).toHaveLength(0)
    })

    it('stored members shift the offer; capacity removes it', () => {
      const node = {
        values: {},
        dynamic: { items: { members: ['item0'], seq: 1 }, 'items.item0.sub': { members: ['sub0'], seq: 1 } },
      }
      const wired = connectedInputs('items.item0.sub.sub0')
      const one = elaborateInterface(schemaOf([nested({ innerMin: 0 })]), node, wired)
      expect(growthsOf(one).filter((g) => g.construct === 'items').map((g) => g.frames)).toEqual([
        [{ construct: 'items', members: ['item1'], seq: 2 }],
      ])
      // At the group's maximum there is no spare member and no growth offer.
      const full = elaborateInterface(schemaOf([nested({ innerMin: 0, outerMax: 1 })]), node, wired)
      expect(growthsOf(full).filter((g) => g.construct === 'items')).toHaveLength(0)
    })

    it('an inner group of a stored member offers growth with its own frame', () => {
      // items > sub > leaf, every level min-0 until the leaf's value.
      const doubly: GroupSpec = {
        kind: 'group',
        id: 'items',
        member: [{
          kind: 'group',
          id: 'sub',
          member: [{
            kind: 'group',
            id: 'leaf',
            value: socketInput('s'),
            keys: { kind: 'numbered', prefix: 'leaf', start: 0, pad: 0 },
            grows: 'link',
            minMembers: 0,
            maxMembers: 3,
          }],
          keys: { kind: 'numbered', prefix: 'sub', start: 0, pad: 0 },
          grows: 'link',
          minMembers: 0,
          maxMembers: 3,
        }],
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
        grows: 'link',
        minMembers: 0,
        maxMembers: 3,
      }
      // Fresh: only the OUTER group offers growth (the inner groups do not
      // exist until a member does).
      const fresh = elaborateInterface(schemaOf([doubly]), noState)
      expect(growthsOf(fresh).map((g) => g.construct)).toEqual(['items'])
      // With item0 stored, the group under it offers growth through its own
      // frame; the stored outer member needs none.
      const grown = elaborateInterface(schemaOf([doubly]), {
        values: {},
        dynamic: { items: { members: ['item0'], seq: 1 } },
      })
      expect(growthsOf(grown).find((g) => g.construct === 'items.item0.sub')).toEqual({
        kind: 'growth',
        construct: 'items.item0.sub',
        side: 'input',
        label: 'sub',
        frames: [{ construct: 'items.item0.sub', members: ['sub0'], seq: 1 }],
        boxes: ['group:items', 'group:items.item0.sub'],
      })
    })
  })

  it('groups of output records elaborate symmetrically', () => {
    const family: GroupSpec = {
      kind: 'group',
      id: 'results',
      member: [output('image', 'IMAGE'), output('mask', 'MASK')],
      keys: { kind: 'numbered', prefix: 'result', start: 0, pad: 0 },
      grows: 'link',
      minMembers: 1,
      maxMembers: 2,
    }
    const connected: Connectivity = {
      isInputConnected: () => false,
      isOutputConnected: (port) => port === 'results.result0.image',
    }
    const e = elaborateInterface(schemaOf([family]), { values: {}, dynamic: { results: { members: ['result0'] } } }, connected)
    const outs = elabOutputsOf(e)
    expect(outs.map((o) => [o.address.port, o.spec.displayName, o.wireable])).toEqual([
      ['results.result0.image', 'result 1 image', undefined],
      ['results.result0.mask', 'result 1 mask', undefined],
      ['results.result1.image', 'result 2 image', false], // spare member
      ['results.result1.mask', 'result 2 mask', false],
    ])
    expect(outs[1]!.spec.type).toEqual({ kind: 'concrete', name: 'MASK' })
  })
})

// ---------------------------------------------------------------------------
// Choices
// ---------------------------------------------------------------------------

describe('choices', () => {
  it('keeps one output address while a choice switches between list and batch', () => {
    const batch = output('result')
    const list = output('result', 'IMAGE', { type: { kind: 'list', element: batch.type } })
    const schema = schemaOf([choiceOf('mode', [
      { key: 'list', rows: [list] },
      { key: 'batch', rows: [batch] },
    ])])
    checkBody(schema.body)
    for (const [selected, expected] of [['list', list.type], ['batch', batch.type]] as const) {
      const effective = elaborateInterface(schema, { values: {}, dynamic: { mode: { selected } } })
      expect(effective.diagnostics).toEqual([])
      expect(elabOutputsOf(effective).map((item) => [item.address.port, item.spec.type])).toEqual([
        ['mode.result', expected],
      ])
    }
    expect(() => checkBody([choiceOf('mode', [
      { key: 'list', rows: [list, batch] },
    ])])).toThrow('declared twice')
    expect(() => checkBody([choiceOf('mode', [
      { key: 'list', rows: [list] },
    ], { shared: [batch] })])).toThrow('declared twice')
  })

  const modes = choiceOf('mode', [
    { key: 'simple', rows: [{ kind: 'use', id: 'strength' }] },
    { key: 'advanced', rows: [{ kind: 'use', id: 'strength' }, socketInput('mask', 'MASK')] },
  ], { shared: [intInput('strength')] })

  it('emits a COMBO selector whose value is the stored key, then the chosen option rows', () => {
    const e = elaborateInterface(schemaOf([modes]), { values: {}, dynamic: { mode: { selected: 'simple' } } })
    const inputs = elabInputsOf(e)
    const selector = inputs[0]!
    expect(selector.origin).toEqual({ kind: 'selector', construct: 'mode', selected: 'simple' })
    expect(selector.spec.widget).toMatchObject({ widgetType: 'COMBO', options: { options: ['simple', 'advanced'] } })
    expect(selector.derivedValue).toBe('simple')
    // The key travels with the node's choices, never as a prompt input.
    expect(selector.apiName).toBeUndefined()
    expect(e.choices).toEqual({ mode: 'simple' })
    expect(inputs.slice(1).map((i) => [i.address.port, i.apiName])).toEqual([['mode.strength', 'mode.strength']])
  })

  it('switching options swaps the rows; a shared row keeps one flattened id', () => {
    const simple = elaborateInterface(schemaOf([modes]), { values: {}, dynamic: { mode: { selected: 'simple' } } })
    const advanced = elaborateInterface(schemaOf([modes]), { values: {}, dynamic: { mode: { selected: 'advanced' } } })
    const keysOf = (e: ReturnType<typeof elaborateInterface>) => elabInputsOf(e).slice(1).map((i) => i.address.port)
    expect(keysOf(simple)).toEqual(['mode.strength'])
    expect(keysOf(advanced)).toEqual(['mode.strength', 'mode.mask'])
    for (const i of elabInputsOf(advanced).slice(1)) {
      expect(i.origin).toEqual({ kind: 'branch', construct: 'mode', option: 'advanced' })
    }
  })

  it('option rows keep the short id as displayName', () => {
    // spec.id becomes the flattened id ('mode.strength'); without an
    // authored displayName the human label must stay the row id.
    const e = elaborateInterface(schemaOf([modes]), { values: {}, dynamic: { mode: { selected: 'simple' } } })
    for (const i of elabInputsOf(e).slice(1)) {
      expect(i.spec.displayName).toBe('strength')
    }
  })

  it('a save target the node did not name reads as save to, and a named one keeps its name', () => {
    const e = elaborateInterface(schemaOf([
      socketInput('target', 'SAVE_TARGET'),
      socketInput('backup', 'SAVE_TARGET', { displayName: 'Backup' }),
      socketInput('target_name', 'STRING'),
    ]), { values: {}, dynamic: {} })
    expect(elabInputsOf(e).map((i) => i.spec.displayName)).toEqual(['save to', 'Backup', 'target name'])
  })

  it('a stored option the pack no longer has is no pick: a required choice shows its start option', () => {
    const e = elaborateInterface(schemaOf([modes]), { values: { 'mode.mask': 4 }, dynamic: { mode: { selected: 'gone' } } })
    expect(e.diagnostics.map((d) => [d.code, d.severity, d.data])).toEqual([
      ['elab.combo.removedOption', 'warning', { construct: 'mode', selected: 'simple', removed: 'gone', row: 'mode' }],
    ])
    expect(elabInputsOf(e).map((input) => input.address.port)).toEqual(['mode', 'mode.strength'])
    expect(e.choices).toEqual({ mode: 'simple' })
    const optional = choiceOf('mode', [{ key: 'on', rows: [intInput('value')] }], { required: false })
    const none = elaborateInterface(schemaOf([optional]), { values: {}, dynamic: { mode: { selected: 'gone' } } })
    expect(none.diagnostics.map((d) => [d.code, d.data])).toEqual([['elab.combo.removedOption', { construct: 'mode', selected: null, removed: 'gone', row: 'mode' }]])
    expect(none.diagnostics[0]!.message).toContain("option 'gone' of 'mode' is no longer in the pack. It is now none.")
    expect(elabInputsOf(none).map((input) => input.address.port)).toEqual(['mode'])
  })

  it('draws a required choice of exactly off and on as the on/off switch, true for on', () => {
    const frames = choiceOf('frames', [{ key: 'on', rows: [intInput('count')] }, { key: 'off', rows: [] }], { default: 'off' })
    const on = elaborateInterface(schemaOf([frames]), { values: {}, dynamic: { frames: { selected: 'on' } } })
    expect(elabInputsOf(on).map((input) => input.address.port)).toEqual(['frames', 'frames.count'])
    expect(elabInputsOf(on)[0]).toMatchObject({
      origin: { kind: 'selector', construct: 'frames', selected: 'on' },
      derivedValue: true,
      spec: { type: { kind: 'concrete', name: 'BOOLEAN' }, widget: { widgetType: 'BOOLEAN', options: { labelOn: 'on', labelOff: 'off' }, default: false } },
    })
    const off = elaborateInterface(schemaOf([frames]), { values: {}, dynamic: { frames: { selected: 'off' } } })
    expect(elabInputsOf(off).map((input) => [input.address.port, input.derivedValue])).toEqual([['frames', false]])
    // An optional off/on choice may be none, which a switch cannot show.
    const optional = elaborateInterface(schemaOf([choiceOf('frames', frames.options, { required: false })]), { values: {}, dynamic: {} })
    expect(elabInputsOf(optional)[0]!.spec.widget?.widgetType).toBe('COMBO')
  })

  it('shows the declared start option for a required choice with nothing stored; a run refuses it', () => {
    const combo = choiceOf('resize_type', [
      { key: 'scale dimensions', rows: [intInput('width')] },
      { key: 'scale by multiplier', rows: [intInput('multiplier')] },
    ], { default: 'scale by multiplier' })
    const node = { values: {}, dynamic: {} }
    const e = elaborateInterface(schemaOf([combo]), node)
    expect(e.diagnostics).toEqual([])
    expect(elabInputsOf(e).map((input) => input.address.port)).toEqual(['resize_type', 'resize_type.multiplier'])
    expect(elabInputsOf(e)[0]).toMatchObject({
      origin: { kind: 'selector', construct: 'resize_type' },
      derivedValue: 'scale by multiplier',
      spec: {
        widget: {
          widgetType: 'COMBO',
          options: { options: ['scale dimensions', 'scale by multiplier'] },
          default: 'scale by multiplier',
        },
      },
    })
    expect(e.unstoredChoices).toEqual({ resize_type: 'scale by multiplier' })
    expect(e.submissionValues).toEqual([])
    expect(node.dynamic).toEqual({})

    const run = elaborateInterface(schemaOf([combo]), node, EMPTY_CONNECTIVITY, { promoteGhosts: false })
    expect(run.diagnostics).toEqual([expect.objectContaining({
      severity: 'error',
      message: expect.stringContaining("required choice 'resize_type' has no stored option"),
    })])

    const explicit = elaborateInterface(schemaOf([combo]), {
      values: {},
      dynamic: { resize_type: { selected: 'scale dimensions' } },
    })
    expect(explicit.diagnostics).toEqual([])
    expect(elabInputsOf(explicit).map((input) => input.address.port)).toEqual(['resize_type', 'resize_type.width'])
    expect(elabInputsOf(explicit)[0]?.derivedValue).toBe('scale dimensions')
    expect(explicit.unstoredChoices).toBeUndefined()
  })

  it('starts on the first option without a declared default', () => {
    const combo = choiceOf('mode', [
      { key: 'first', rows: [intInput('value')] },
      { key: 'second', rows: [] },
    ])
    const fresh = elaborateInterface(schemaOf([combo]), noState)
    expect(elabInputsOf(fresh).map((input) => input.address.port)).toEqual(['mode', 'mode.value'])
    expect(fresh.unstoredChoices).toEqual({ mode: 'first' })
    expect(initialDynamicStateOf(schemaOf([combo]))).toEqual({ mode: { selected: 'first' } })
  })

  it('a new node stores nested start options but not those of options it does not start on', () => {
    const inner = choiceOf('inner', [{ key: 'inner first', rows: [] }, { key: 'inner second', rows: [] }])
    const inactive = choiceOf('inactive', [{ key: 'inactive first', rows: [] }])
    const outer = choiceOf('outer', [{ key: 'outer first', rows: [inner] }, { key: 'outer second', rows: [inactive] }])
    const optional = choiceOf('extra', [{ key: 'on', rows: [] }], { required: false })
    expect(initialDynamicStateOf(schemaOf([outer, optional]))).toEqual({
      outer: { selected: 'outer first' },
      'outer.inner': { selected: 'inner first' },
    })
  })
})

// ---------------------------------------------------------------------------
// Type choices
// ---------------------------------------------------------------------------

describe('type choices', () => {
  const slot = openSlot('model', [intInput('lora_strength'), socketInput('clip', 'CLIP')])

  it('a required type choice with nothing stored shows its pin; a run refuses it', () => {
    const required: TypeChoiceSpec = {
      kind: 'typeChoice',
      id: 'source',
      variants: [
        { key: 'text', type: { kind: 'concrete', name: 'STRING' }, rows: [] },
        { key: 'integer', type: { kind: 'concrete', name: 'INT' }, rows: [] },
      ],
      rows: [],
      required: true,
    }
    const cleared = elaborateInterface(schemaOf([required]), { values: { source: 7 }, dynamic: { source: {} } })
    expect(cleared.diagnostics).toEqual([])
    expect(elabInputsOf(cleared)).toHaveLength(1)
    expect(elabInputsOf(cleared)[0]).toMatchObject({
      address: { port: 'source' }, spec: { optional: false, type: { kind: 'concrete', name: 'STRING' } },
      origin: { kind: 'slot', construct: 'source', variants: [
        { key: 'text', type: { kind: 'concrete', name: 'STRING' } },
        { key: 'integer', type: { kind: 'concrete', name: 'INT' } },
      ] },
    })
    expect(elabInputsOf(cleared)[0]!.apiName).toBe('source')
    const run = elaborateInterface(schemaOf([required]), { values: { source: 7 }, dynamic: { source: {} } }, EMPTY_CONNECTIVITY, { promoteGhosts: false })
    expect(run.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', code: 'prompt.missing_dynamic_choice' }))

    const reselected = elaborateInterface(schemaOf([required]), { values: { source: 7 }, dynamic: { source: { selected: 'integer' } } })
    expect(reselected.diagnostics).toEqual([])
    expect(elabInputsOf(reselected)[0]).toMatchObject({ apiName: 'source', spec: { type: { kind: 'concrete', name: 'INT' } } })
    expect(reselected.choices).toEqual({ source: 'integer' })
    const optional = elaborateInterface(schemaOf([{ ...required, required: false }]), noState, EMPTY_CONNECTIVITY, { promoteGhosts: false })
    expect(elabInputsOf(optional)).toEqual([])
    expect(optional.diagnostics).toEqual([])
  })

  const specialized = (variantRows: BodyRow[] = [intInput('weight')]): TypeChoiceSpec => ({
    kind: 'typeChoice',
    id: 'model',
    rows: [intInput('shared')],
    variants: [{ key: 'lora', type: { kind: 'concrete', name: 'LORA' }, rows: variantRows }],
    required: false,
  })

  it('censuses the rows of variants that are not chosen without submitting them', () => {
    const source: TypeChoiceSpec = {
      kind: 'typeChoice',
      id: 'source',
      rows: [intInput('shared')],
      variants: [
        { key: 'text', type: { kind: 'concrete', name: 'STRING' }, rows: [intInput('amount')] },
        { key: 'integer', type: { kind: 'concrete', name: 'INT' }, rows: [socketInput('amount', 'ASSET')] },
      ],
      required: true,
    }
    expect(() => checkBody([source])).not.toThrow()
    const node = { values: { source: 'hello' }, dynamic: { source: { selected: 'text' } } }
    const active = elaborateInterface(schemaOf([source]), node)
    expect(elabInputsOf(active).map((input) => input.apiName)).toEqual(['source', 'source.shared', 'source.amount'])
    const census = elaborateInterface(schemaOf([source]), node, EMPTY_CONNECTIVITY, { includeDormant: true })
    expect(census.diagnostics).toEqual([])
    expect(elabInputsOf(census).map((input) => input.spec.type)).toContainEqual({ kind: 'concrete', name: 'ASSET' })
    expect(elaborateInterface(schemaOf([source]), node, EMPTY_CONNECTIVITY, { includeDormant: true, budget: { maxItems: 2 } })
      .diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['elab.budget.items'])
  })

  it('disconnected open slot: only the pin itself, typed and optional', () => {
    const e = elaborateInterface(schemaOf([slot]), noState)
    const inputs = elabInputsOf(e)
    expect(inputs).toHaveLength(1)
    expect(inputs[0]!.origin).toEqual({ kind: 'slot', construct: 'model' })
    expect(inputs[0]!.spec.type).toEqual({ kind: 'concrete', name: 'MODEL' })
    expect(inputs[0]!.spec.optional).toBe(true)
    expect(inputs[0]!.apiName).toBe('model')
    expect(inputs[0]!.origin).not.toHaveProperty('variants')
  })

  it('connected open slot: its rows appear at slot-scoped ids; disconnect hides, never deletes', () => {
    const e = elaborateInterface(schemaOf([slot]), noState, connectedInputs('model'))
    const inputs = elabInputsOf(e)
    expect(inputs.map((i) => [i.address.port, i.apiName])).toEqual([
      ['model', 'model'],
      ['model.lora_strength', 'model.lora_strength'],
      ['model.clip', 'model.clip'],
    ])
    expect(inputs[1]!.origin).toEqual({ kind: 'dependent', construct: 'model' })
    // Hiding is pure derivation: the same node state with no connection just
    // elaborates fewer ports - values in the document are untouched.
    const hidden = elaborateInterface(schemaOf([slot]), noState)
    expect(elabInputsOf(hidden)).toHaveLength(1)
  })

  it('the chosen variant keeps its rows visible on disconnect but omits unwired optional inputs from a run', () => {
    const e = elaborateInterface(schemaOf([specialized()]), { values: {}, dynamic: { model: { selected: 'lora' } } }, connectedInputs('model'))
    expect(elabInputsOf(e).map((i) => [i.address.port, i.apiName])).toEqual([
      ['model', 'model'], ['model.shared', 'model.shared'], ['model.weight', 'model.weight'],
    ])
    expect(elabInputsOf(e)[2]!.origin).toEqual({ kind: 'dependent', construct: 'model', variant: 'lora' })
    expect(e.choices).toEqual({ model: 'lora' })
    const schema = schemaOf([specialized()])
    const node = { values: { 'model.shared': 3, 'model.weight': 7 }, dynamic: { model: { selected: 'lora' } } }
    const disconnected = elaborateInterface(schema, node)
    expect(elabInputsOf(disconnected).map((input) => input.address.port)).toEqual(['model', 'model.shared', 'model.weight'])
    expect(disconnected.choices).toBeUndefined()
    const run = elaborateInterface(schema, node, EMPTY_CONNECTIVITY, { promoteGhosts: false })
    expect(elabInputsOf(run)).toEqual([])
    expect(run.choices).toBeUndefined()
    const reconnected = elaborateInterface(schema, node, connectedInputs('model'))
    expect(elabInputsOf(reconnected).map((input) => input.address.port)).toEqual(['model', 'model.shared', 'model.weight'])
    expect(reconnected.choices).toEqual({ model: 'lora' })
    expect(node).toEqual({ values: { 'model.shared': 3, 'model.weight': 7 }, dynamic: { model: { selected: 'lora' } } })
    const valued = elaborateInterface(schema, { ...node, values: { ...node.values, model: 0 } })
    expect(elabInputsOf(valued).map((input) => input.address.port)).toEqual(['model', 'model.shared', 'model.weight'])
    expect(valued.choices).toEqual({ model: 'lora' })
  })

  it('surfaces the per-variant widget spec', () => {
    const e = elaborateInterface(schemaOf([specialized([intInput('weight', { widget: { widgetType: 'FLOAT', options: { min: 0 }, default: 0.5 } })])]), { values: {}, dynamic: { model: { selected: 'lora' } } }, connectedInputs('model'))
    expect(elabInputsOf(e)[2]!.spec.widget).toEqual({ widgetType: 'FLOAT', options: { min: 0 }, default: 0.5 })
  })

  it('a stored variant the pack no longer has is no pick', () => {
    const e = elaborateInterface(schemaOf([specialized()]), { values: {}, dynamic: { model: { selected: 'gone' } } }, connectedInputs('model'))
    expect(e.diagnostics.map((d) => [d.code, d.severity, d.data])).toEqual([
      ['elab.slot.removedVariant', 'warning', { construct: 'model', selected: null, removed: 'gone', row: 'model' }],
    ])
    expect(e.choices?.model).toBeUndefined()
    expect(elabInputsOf(e).map((input) => input.address.port)).not.toContain('model.weight')
  })

  it('reads a member type choice from state at its flattened id', () => {
    const family: GroupSpec = {
      kind: 'group',
      id: 'items',
      member: [specialized()],
      keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
      grows: 'link',
      minMembers: 0,
      maxMembers: 2,
    }
    const state = { values: {}, dynamic: { items: { members: ['item0'] }, 'items.item0.model': { selected: 'lora' } } }
    const e = elaborateInterface(schemaOf([family]), state, connectedInputs('items.item0.model'))
    expect(elabInputsOf(e).map((i) => i.address.port)).toEqual(['items.item0.model', 'items.item0.model.shared', 'items.item0.model.weight', 'items.item1.model', 'items.item1.model.shared', 'items.item1.model.weight'])
    expect(e.choices).toEqual({ 'items.item0.model': 'lora' })
  })
})

// ---------------------------------------------------------------------------
// Nesting
// ---------------------------------------------------------------------------

describe('nested boxes', () => {
  it('a group inside a choice option keys state and members by flattened path', () => {
    const schema = schemaOf([
      choiceOf('mode', [
        { key: 'multi', rows: [imageGroup('images', { min: 1, max: 3 })] },
        { key: 'single', rows: [socketInput('image')] },
      ]),
    ])
    const node = {
      values: {},
      dynamic: {
        'mode': { selected: 'multi' },
        'mode.images': { members: ['image0', 'image1'] },
      },
    }
    const e = elaborateInterface(schema, node)
    expect(e.diagnostics).toEqual([])
    expect(elabInputsOf(e).map((i) => [i.address.port, i.apiName])).toEqual([
      ['mode', undefined],
      ['mode.images.image0', 'mode.images.image0'],
      ['mode.images.image1', 'mode.images.image1'],
    ])
    expect(e.outputMembers).toEqual({ 'mode.images': ['image0', 'image1'] })
  })

  it('a choice inside an open slot only elaborates while the slot is connected', () => {
    const schema = schemaOf([
      openSlot('model', [choiceOf('mode', [{ key: 'a', rows: [intInput('x')] }])]),
    ])
    expect(elabInputsOf(elaborateInterface(schema, noState))).toHaveLength(1)
    const e = elaborateInterface(schema, { values: {}, dynamic: { 'model.mode': { selected: 'a' } } }, connectedInputs('model'))
    expect(elabInputsOf(e).map((i) => i.address.port)).toEqual(['model', 'model.mode', 'model.mode.x'])
  })

  it('runaway nesting is cut off with ONE budget error, not a stack overflow', () => {
    let inner: BodyRow = intInput('leaf')
    for (let i = 0; i < 40; i++) inner = choiceOf(`c${i}`, [{ key: 'k', rows: [inner] }])
    const e = elaborateInterface(schemaOf([inner]), noState)
    expect(e.diagnostics.filter((d) => d.code === 'elab.budget.depth')).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Groups in groups
// ---------------------------------------------------------------------------

/**
 * Outer group 'items': each member holds an image plus an INNER group 'sub'
 * of latents ("each item takes an image and any number of latents").
 */
const nestedFamily = (opts: { outerMin?: number; innerMin?: number } = {}): GroupSpec => ({
  kind: 'group',
  id: 'items',
  member: [
    socketInput('image', 'IMAGE'),
    {
      kind: 'group',
      id: 'sub',
      value: socketInput('item', 'LATENT'),
      keys: { kind: 'numbered', prefix: 'g', start: 0, pad: 0 },
      grows: 'link',
      minMembers: opts.innerMin ?? 0,
      maxMembers: 3,
    },
  ],
  keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
  grows: 'link',
  minMembers: opts.outerMin ?? 1,
  maxMembers: 3,
})

/** Two stored outer members with independent inner groups. */
const nestedState = {
  values: {},
  dynamic: {
    items: { members: ['item0', 'item1'] },
    'items.item0.sub': { members: ['g10', 'g11'] },
    'items.item1.sub': { members: ['g5'] },
  },
}

describe('groups in groups', () => {
  it('nested members are addressed by their full flattened path', () => {
    const e = elaborateInterface(schemaOf([nestedFamily()]), nestedState)
    expect(e.diagnostics).toEqual([])
    const inputs = elabInputsOf(e)
    expect(inputs.map((i) => [i.address.port, i.apiName])).toEqual([
      ['items.item0.image', 'items.item0.image'],
      ['items.item0.sub.g10', 'items.item0.sub.g10'],
      ['items.item0.sub.g11', 'items.item0.sub.g11'],
      ['items.item1.image', 'items.item1.image'],
      ['items.item1.sub.g5', 'items.item1.sub.g5'],
    ])
    for (const i of inputs) expect(i.spec.id).toBe(i.address.port)
    expect(e.outputMembers).toEqual({
      items: ['item0', 'item1'],
      'items.item0.sub': ['g10', 'g11'],
      'items.item1.sub': ['g5'],
    })
  })

  it('reordering outer members moves ordinals, never nested identity or state', () => {
    const reordered = { ...nestedState, dynamic: { ...nestedState.dynamic, items: { members: ['item1', 'item0'] } } }
    const inputs = elabInputsOf(elaborateInterface(schemaOf([nestedFamily()]), reordered))
    expect(inputs.map((i) => i.address.port)).toEqual([
      'items.item1.image',
      'items.item1.sub.g5',
      'items.item0.image',
      'items.item0.sub.g10',
      'items.item0.sub.g11',
    ])
    expect(inputs[0]!.origin).toEqual({ kind: 'member', construct: 'items', ordinal: 0, key: 'item1' })
  })

  it('nothing under an offered member compiles', () => {
    const e = elaborateInterface(schemaOf([nestedFamily({ innerMin: 1 })]), noState)
    const inputs = elabInputsOf(e)
    for (const i of inputs) {
      if ((i.ancestry ?? []).some((a) => a.ghost)) {
        expect(i.apiName, i.address.port).toBeUndefined()
        expect(i.spec.optional, i.address.port).toBe(true)
      }
    }
    // The offered outer member shows its image and its inner minimum.
    expect(inputs.filter((i) => i.ancestry?.[0]?.ghost).map((i) => i.address.port)).toEqual([
      'items.item0.image',
      'items.item0.sub.g0',
    ])
  })

  it('a choice inside a member keeps selector and option roles; state and values are member-scoped', () => {
    const family: GroupSpec = {
      kind: 'group',
      id: 'items',
      member: [choiceOf('mode', [{ key: 'a', rows: [intInput('x')] }, { key: 'b', rows: [] }])],
      keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
      grows: 'link',
      minMembers: 1,
      maxMembers: 3,
    }
    const node = {
      values: {},
      dynamic: {
        items: { members: ['item0', 'item1'] },
        'items.item1.mode': { selected: 'b' },
      },
    }
    const e = elaborateInterface(schemaOf([family]), node)
    const inputs = elabInputsOf(e)
    expect(inputs.map((i) => [i.address.port, i.origin.kind, i.derivedValue])).toEqual([
      ['items.item0.mode', 'selector', 'a'], // start option: nothing stored
      ['items.item0.mode.x', 'branch', undefined],
      ['items.item1.mode', 'selector', 'b'], // item1's own key
    ])
    expect(e.unstoredChoices).toEqual({ 'items.item0.mode': 'a' })
    const branch = inputs.find((i) => i.address.port === 'items.item0.mode.x')!
    expect(branch.ancestry).toEqual([{ construct: 'items', member: 'item0', ordinal: 0 }])
  })

  it('a spare member never reuses a removed key: it continues from seq', () => {
    const node = { values: {}, dynamic: { images: { members: ['image0'], seq: 2 } } }
    const inputs = elabInputsOf(elaborateInterface(schemaOf([imageGroup('images', { min: 1, max: 4 })]), node, connectedInputs('images.image0')))
    expect(inputs.map((i) => i.address.port)).toEqual(['images.image0', 'images.image2'])
  })
})

// ---------------------------------------------------------------------------
// Groups of outputs
// ---------------------------------------------------------------------------

describe('groups of outputs', () => {
  it('a group of output values elaborates through the same rules', () => {
    const family: GroupSpec = {
      kind: 'group',
      id: 'results',
      value: output('item', 'IMAGE'),
      keys: { kind: 'numbered', prefix: 'result', start: 0, pad: 0 },
      grows: 'link',
      minMembers: 1,
      maxMembers: 3,
    }
    const node = { values: {}, dynamic: { results: { members: ['result0', 'result1'] } } }
    const e = elaborateInterface(schemaOf([family]), node)
    const outs = elabOutputsOf(e)
    expect(outs.map((o) => [o.address.port, o.spec.displayName])).toEqual([
      ['results.result0', 'result 1'],
      ['results.result1', 'result 2'],
    ])
    expect(outs[0]!.spec.type).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(e.outputMembers).toEqual({ results: ['result0', 'result1'] })
  })
})

// ---------------------------------------------------------------------------
// Connectivity facts
// ---------------------------------------------------------------------------

describe('formulas', () => {
  it('works out number presentation from another field without changing stored numbers', () => {
    const decoded = parseDinksterSchema('Precision', { body: [
      { kind: 'input', id: 'unit', type: { kind: 'concrete', types: ['STRING'] }, default: 'pixels' },
      { kind: 'input', id: 'size', type: { kind: 'concrete', types: ['FLOAT'] }, widget: {
        type: 'NUMBER', precision: { formula: "0 if unit == 'pixels' else 1" },
        step: { formula: "1 if unit == 'pixels' else 0.1" },
        unit: { formula: "'%' if unit == 'percent' else ''" },
      } },
    ] } as never)
    expect(decoded.diagnostics).toEqual([])
    for (const [unit, precision, step] of [['pixels', 0, 1], ['percent', 1, 0.1]] as const) {
      const values = { unit, size: 640 }
      const row = elabInputsOf(elaborateInterface(decoded.schema!, { values })).find((input) => input.spec.id === 'size')!
      expect(row.spec.widget!.options).toEqual({ precision, step, unit: unit === 'percent' ? '%' : '',
        ...(unit === 'percent' ? { min: 0, max: 100 } : {}) })
      expect(values.size).toBe(640)
    }
  })

  const int = { kind: 'concrete', types: ['INT'] }
  const outputsUnder = (body: unknown[], values: Record<string, unknown> = {}, dynamic: Record<string, unknown> = {}) => {
    const { schema, diagnostics } = parseDinksterSchema('Formulas', { body } as never)
    expect(diagnostics).toEqual([])
    const elaborated = elaborateInterface(schema!, { values, dynamic } as never, EMPTY_CONNECTIVITY, { promoteGhosts: false })
    expect(elaborated.diagnostics).toEqual([])
    return elabOutputsOf(elaborated).map((output) => output.spec.id)
  }
  const counted = (count: string) => ({
    kind: 'group', id: 'a', grows: { count }, keys: { numbered: { prefix: '', start: 1, pad: 0 } }, maxMembers: 5,
    value: { kind: 'output', id: 'v', type: int },
  })

  it('reads a led choice the same whether it is declared before or after the formula', () => {
    const led = { kind: 'choice', id: 'b', leader: '"x"', options: [
      { key: 'x', rows: [{ kind: 'input', id: 'n', type: int, pin: false, default: 3 }] },
      { key: 'y', rows: [] },
    ] }
    for (const count of ['b.n', '3 if b == "x" else 1']) {
      expect(outputsUnder([counted(count), led], { 'b.n': 3 })).toEqual(['a.1', 'a.2', 'a.3'])
      expect(outputsUnder([led, counted(count)], { 'b.n': 3 })).toEqual(['a.1', 'a.2', 'a.3'])
    }
  })

  it('reads the size of a group under an option that is not chosen as unknown', () => {
    // Unknown counts fall back to the minimum (1), not to the 2 members stored under the unchosen option.
    const c = { kind: 'choice', id: 'c', options: [
      { key: 'a', rows: [{ kind: 'group', id: 'g', keys: { numbered: { prefix: '', start: 1, pad: 0 } },
        member: [{ kind: 'input', id: 's', type: int, required: false }] }] },
      { key: 'b', rows: [] },
    ] }
    const size = { ...counted('len(c.g)'), id: 'o', minMembers: 1 }
    const sum = { ...counted('sum(c.g.s)'), id: 'p', minMembers: 1 }
    expect(outputsUnder([c, size, sum], { 'c.g.1.s': 2, 'c.g.2.s': 3 }, { c: { selected: 'b' }, 'c.g': { members: ['1', '2'] } }))
      .toEqual(['o.1', 'p.1'])
    expect(outputsUnder([c, size, sum], { 'c.g.1.s': 2, 'c.g.2.s': 3 }, { c: { selected: 'a' }, 'c.g': { members: ['1', '2'] } }))
      .toEqual(['o.1', 'o.2', 'p.1', 'p.2', 'p.3', 'p.4', 'p.5'])
  })

  it('refuses at load a formula or argument that reads across a counted group, and allows reads within a member', () => {
    const n = { kind: 'input', id: 'n', type: int, pin: false, default: 2 }
    const g = { kind: 'group', id: 'g', grows: { count: 'n' }, keys: { numbered: { prefix: '', start: 1, pad: 0 } }, maxMembers: 4,
      member: [{ kind: 'input', id: 's', type: int, pin: false, default: 1 }] }
    const refusal = (body: unknown[], extra: Record<string, unknown> = {}) => {
      const { schema, diagnostics } = parseDinksterSchema('Counted', { body, ...extra } as never)
      return schema === undefined ? diagnostics.map((diagnostic) => diagnostic.message).join() : undefined
    }
    const note = (text: string) => ({ kind: 'note', id: 'x', text: { formula: text } })
    expect(refusal([n, g, note('len(g)')])).toContain("reads 'g': reading the size or the members of group 'g', whose count is a formula, is not built yet")
    expect(refusal([n, { kind: 'choice', id: 'c', options: [{ key: 'a', rows: [g] }] }, note('sum(c.g.s)')]))
      .toContain("reads 'c.g.s': reading the size or the members of group 'c.g'")
    expect(refusal([n, g, { kind: 'choice', id: 'c', leader: '"a" if len(g) > 1 else "b"', options: [{ key: 'a', rows: [] }, { key: 'b', rows: [] }] }]))
      .toContain('is not built yet')
    expect(refusal([n, { ...g, grows: { count: 'len(g)' } }])).toContain('is not built yet')
    expect(refusal([n, g, note('total')], { derived: { total: 'sum(g.s)' } })).toContain("reads 'g.s'")
    expect(refusal([n, g, { kind: 'note', id: 'x', text: { lookup: 'pack.mod.fn', args: ['g'] } }]))
      .toContain("pack.mod.fn: argument 'g' reads the members of a group whose count is a formula, which is not built yet")
    expect(refusal([n, g], { titleSuffix: { formula: 'str(len(g))' } })).toContain('is not built yet')
    const ask = { step: 'ask', title: 'Count', rows: [{ id: 'answer', type: int }] }
    expect(refusal([n, g, { kind: 'button', id: 'set', label: 'Set', steps: [ask,
      { step: 'set', field: 'n', value: { formula: 'answer + len(g)' } }] }])).toContain("reads 'g'")
    // A member reads its own sibling and its position, and a group that grows by hand is read as before.
    expect(refusal([n, { ...g, memberLabel: { formula: 'str(s)' } }])).toBeUndefined()
    expect(refusal([n, { ...g, member: [{ ...g.member[0], label: { formula: '"s " + str(index() + 1)' } }] }])).toBeUndefined()
    expect(refusal([n, g, { kind: 'group', id: 'h', grows: 'button', keys: { numbered: { prefix: '', start: 1, pad: 0 } },
      value: { kind: 'output', id: 'o', type: int, label: { formula: 'str(len(g))' } } }])).toContain('is not built yet')
    expect(refusal([n, { ...g, grows: 'button' }, note('len(g)')])).toBeUndefined()
  })

  it('censuses what a member past a shrunk count stored, up to the limit the keys allow', () => {
    const body = [
      { kind: 'input', id: 'n', type: int, pin: false, default: 2 },
      { kind: 'group', id: 'g', grows: { count: 'n' }, keys: { numbered: { prefix: '', start: 1, pad: 0 } }, maxMembers: 4,
        member: [{ kind: 'choice', id: 'c', options: [{ key: 'x', rows: [] }, { key: 'y', rows: [] }] }] },
    ]
    const { schema } = parseDinksterSchema('Shrunk', { body } as never)
    const census = (dynamic: Record<string, unknown>) => elaborateInterface(schema!, { values: { n: 2 }, dynamic } as never,
      EMPTY_CONNECTIVITY, { includeDormant: true }).diagnostics.map((diagnostic) => diagnostic.message)
    const start = { 'g.1.c': { selected: 'x' }, 'g.2.c': { selected: 'x' } }
    expect(census({ ...start, 'g.4.c': { selected: 'y' } })).toEqual([])
    expect(census({ ...start, 'g.5.c': { selected: 'y' } })).toEqual(["Shrunk: 'g.5.c' is no longer part of this node. What was stored for it is kept in the file."])
    expect(census({ ...start, 'g.z.c': { selected: 'y' } })).toEqual(["Shrunk: 'g.z.c' is no longer part of this node. What was stored for it is kept in the file."])
    const active = elaborateInterface(schema!, { values: { n: 2 }, dynamic: { ...start, 'g.4.c': { selected: 'y' } } } as never)
    expect(elabInputsOf(active).map((input) => input.spec.id)).toEqual(['n', 'g.1.c', 'g.2.c'])
  })
})

describe('automatic values', () => {
  it('does not use an unavailable input default for another row visibility or lookup', () => {
    const leaf = intInput('leaf', {
      unavailable: { code: 'boundary.branchInactive', message: 'Inactive option', inactive: true },
      widget: { widgetType: 'INT', options: {}, default: 37 },
    })
    const observer = intInput('observer', { automatic: { lookup: 'captionFor', args: ['leaf'] } })
    const visible = intInput('visible', { visible: { formula: 'leaf == 37' } })
    const inspect = (source: InputSpec, values: Record<string, number> = {}) => {
      const result = elaborateInterface(schemaOf([source, observer, visible]), { values })
      return {
        calls: lookupSitesOf(result.items).map((site) => site.call),
        hidden: elabInputsOf(result).find((row) => row.spec.id === 'visible')?.spec.hidden === true,
      }
    }
    expect(inspect(leaf)).toEqual({ calls: [], hidden: true })
    expect(inspect(leaf, { leaf: 19 })).toEqual({
      calls: [{ lookup: 'captionFor', args: [19] }], hidden: true,
    })
    const unsent = intInput('leaf', {
      sent: false, widget: { widgetType: 'INT', options: {}, default: 37 },
    })
    expect(inspect(unsent)).toEqual({
      calls: [{ lookup: 'captionFor', args: [37] }], hidden: false,
    })
  })

  const rate = intInput('rate', { widget: { widgetType: 'INT', options: {}, default: 48 } })
  const fps = intInput('fps', {
    automatic: { lookup: 'video.rate_of', args: ['rate'] },
    widget: { widgetType: 'INT', options: {}, default: 24 },
  })
  const automaticOf = (lookupAnswers?: (lookup: string, args: readonly unknown[]) => unknown, values: Record<string, unknown> = { rate: 50 }) => {
    const elaborated = elaborateInterface(schemaOf([rate, fps]), { values: values as never }, EMPTY_CONNECTIVITY,
      lookupAnswers === undefined ? {} : { lookupAnswers: lookupAnswers as never })
    return {
      automatic: elabInputsOf(elaborated).find((input) => input.spec.id === 'fps')!.automatic,
      warned: elaborated.diagnostics.some((d) => d.code === 'automatic.default'),
      sites: lookupSitesOf(elaborated.items),
      openSites: lookupSitesOf(elaborated.items, 'fps'),
    }
  }

  it('asks for the lookup with arguments worked out from the values and waits on it with the default', () => {
    const asked: unknown[] = []
    const { automatic, warned, sites } = automaticOf((lookup, args) => { asked.push([lookup, args]); return undefined })
    expect(asked).toContainEqual(['video.rate_of', [50]])
    expect(automatic).toEqual({ value: 24, state: 'loading', call: { lookup: 'video.rate_of', args: [50] } })
    expect(warned).toBe(false)
    // The node on screen asks for the call; an answer of any kind arrives,
    // so one that is not a value of the field warns as the run does.
    expect(sites.map((site) => site.call)).toEqual([{ lookup: 'video.rate_of', args: [50] }])
    expect(lookupAnswerFits(sites[0]!, 'not a rate')).toBe(true)
    // A typed value asks, for what emptying the field would give, only while its field is open.
    const typed = automaticOf(() => undefined, { rate: 50, fps: 30 })
    expect(typed.sites).toEqual([])
    expect(typed.openSites.map((site) => site.call)).toEqual([{ lookup: 'video.rate_of', args: [50] }])
  })

  it('uses an answer and a kept answer, and refuses a decimal that is not whole for a whole-number field', () => {
    expect(automaticOf(() => ({ state: 'ready', answer: 25 })).automatic).toEqual({ value: 25, state: 'worked-out', call: { lookup: 'video.rate_of', args: [50] } })
    expect(automaticOf(() => ({ state: 'loading', answer: 26 })).automatic).not.toHaveProperty('kept')
    expect(automaticOf(() => ({ state: 'stale', answer: 30, reason: 'failed' }))).toMatchObject({ automatic: { value: 30, state: 'worked-out', kept: 'stale' }, warned: false })
    expect(automaticOf(() => ({ state: 'paused', answer: 31 }))).toMatchObject({ automatic: { value: 31, state: 'worked-out', kept: 'paused' }, warned: false })
    // Paused with nothing kept, or waiting for a file to be checked: the default, not loading, and no warning.
    expect(automaticOf(() => ({ state: 'paused' }))).toMatchObject({ automatic: { value: 24, state: 'not-known', reason: 'paused' }, warned: false })
    expect(automaticOf(() => ({ state: 'unavailable', reason: 'file-unchecked' }))).toMatchObject({
      automatic: { value: 24, state: 'not-known', reason: 'file-unchecked' }, warned: false,
    })
    expect(automaticOf(() => ({ state: 'ready', answer: 25.5 })).automatic).toMatchObject({ value: 24, state: 'default', reason: 'wrong-type' })
  })

  it('uses the default with a warning when the lookup fails or runs out of time, and without one offline', () => {
    expect(automaticOf(() => ({ state: 'unavailable', reason: 'timeout' }))).toMatchObject({
      automatic: { value: 24, state: 'default', reason: 'lookup-timeout' }, warned: true,
    })
    expect(automaticOf(() => ({ state: 'unavailable', reason: 'wrong-shape' })).automatic?.reason).toBe('lookup-failed')
    expect(automaticOf(() => ({ state: 'unavailable', reason: 'offline' }))).toMatchObject({
      automatic: { value: 24, state: 'not-known', reason: 'offline' }, warned: false,
    })
  })

  it('waits without a warning while an argument reads an automatic field still waiting, and warns for one never known', () => {
    const base = intInput('base', {
      automatic: { lookup: 'video.base_of', args: ['rate'] },
      widget: { widgetType: 'INT', options: {}, default: 10 },
    })
    const reads = intInput('reads', {
      automatic: { lookup: 'video.rate_of', args: ['base'] },
      widget: { widgetType: 'INT', options: {}, default: 24 },
    })
    const doubled = intInput('doubled', {
      automatic: { formula: 'base * 2' },
      widget: { widgetType: 'INT', options: {}, default: 0 },
    })
    const elaborate = (answers: (lookup: string) => unknown, connectivity: Connectivity = EMPTY_CONNECTIVITY) => {
      const elaborated = elaborateInterface(schemaOf([rate, base, reads, doubled]), { values: { rate: 50 } }, connectivity, { lookupAnswers: answers as never })
      return {
        automatic: elabInputsOf(elaborated).find((input) => input.spec.id === 'reads')!.automatic,
        doubled: elabInputsOf(elaborated).find((input) => input.spec.id === 'doubled')!.automatic?.state,
        warned: elaborated.diagnostics.some((d) => d.code === 'automatic.default' && d.message.includes('reads')),
      }
    }
    expect(elaborate(() => undefined)).toMatchObject({ automatic: { value: 24, state: 'not-known', reason: 'argument-unknown' }, warned: false })
    // A paused field with nothing kept is still waiting: what reads it does not read its default.
    expect(elaborate((lookup) => lookup === 'video.base_of' ? { state: 'paused' } : { state: 'ready', answer: 30 }))
      .toMatchObject({ automatic: { value: 24, state: 'not-known', reason: 'argument-unknown' }, doubled: 'default', warned: false })
    expect(elaborate((lookup) => lookup === 'video.base_of' ? { state: 'ready', answer: 12 } : { state: 'ready', answer: 30 }))
      .toMatchObject({ automatic: { value: 30, state: 'worked-out', call: { lookup: 'video.rate_of', args: [12] } }, doubled: 'worked-out', warned: false })
    // A wired argument is never known in the editor; the run gives the default, so the field warns.
    const wired: Connectivity = { isInputConnected: (port) => port === 'rate', isOutputConnected: () => false }
    const elaborated = elaborateInterface(schemaOf([rate, base]), { values: {} }, wired, { lookupAnswers: (() => ({ state: 'ready', answer: 12 })) as never })
    expect(elabInputsOf(elaborated).find((input) => input.spec.id === 'base')!.automatic)
      .toEqual({ value: 10, state: 'default', reason: 'argument-unknown' })
    expect(elaborated.diagnostics.some((d) => d.code === 'automatic.default')).toBe(true)
  })

  it('waits quietly for an argument field left empty, and warns for a stored value that does not fit', () => {
    const video = intInput('video', { type: { kind: 'concrete', name: 'STRING' }, displayName: 'Video', optional: true, widget: { widgetType: 'STRING', options: {} } })
    const delay = intInput('delay', { widget: { widgetType: 'INT', options: {}, default: 0 } })
    const lookupRate = (args: readonly (string | { readonly formula: string })[]) => intInput('fps', {
      automatic: { lookup: 'video.rate_of', args: args as never },
      widget: { widgetType: 'INT', options: {}, default: 24 },
    })
    const elaborate = (args: readonly (string | { readonly formula: string })[], values: Record<string, unknown>) => {
      const asked: unknown[] = []
      const elaborated = elaborateInterface(schemaOf([video, delay, lookupRate(args)]), { values: values as never }, EMPTY_CONNECTIVITY,
        { lookupAnswers: ((lookup: string, called: unknown) => { asked.push([lookup, called]); return { state: 'ready', answer: 30 } }) as never })
      return {
        automatic: elabInputsOf(elaborated).find((input) => input.spec.id === 'fps')!.automatic,
        warned: elaborated.diagnostics.some((d) => d.code === 'automatic.default'),
        asked,
      }
    }
    // A new node stores nothing; clearing a file field stores null. Both wait for the field by its label.
    for (const values of [{}, { video: null }]) {
      expect(elaborate(['video'], values)).toEqual({
        automatic: { value: 24, state: 'not-known', reason: 'argument-empty', waitingFor: 'Video' }, warned: false, asked: [],
      })
    }
    // An argument that is not one plain field waits for a value.
    expect(elaborate([{ formula: 'video if delay == 0 else video' }], {}).automatic)
      .toEqual({ value: 24, state: 'not-known', reason: 'argument-empty' })
    // A field with a default that stores null holds a value that does not fit: the default, with the warning.
    expect(elaborate(['delay'], { delay: null })).toEqual({
      automatic: { value: 24, state: 'default', reason: 'argument-unknown' }, warned: true, asked: [],
    })
    expect(elaborate(['video'], { video: 'clip.mp4' }).automatic).toMatchObject({ value: 30, state: 'worked-out' })
  })

  it('hands a lookup argument that names a file field the picked file as stored, and waits quietly for one', () => {
    const video = socketInput('video', 'ASSET', { displayName: 'Video', optional: true })
    const fpsOf = intInput('fps', {
      automatic: { lookup: 'video.rate_of', args: ['video'] },
      widget: { widgetType: 'INT', options: {}, default: 24 },
    })
    const picked = { digest: `blake3:${'a'.repeat(64)}`, name: 'clip_25fps.mp4', size: 12, mediaType: 'video/mp4', virtualPath: '' }
    const local = { verification: 'unverified', localBinding: 'b1', name: 'clip.mp4', size: 12, virtualPath: 'mounts/m/clip.mp4' }
    const elaborate = (values: Record<string, unknown>, held: (args: readonly unknown[]) => unknown, connectivity = EMPTY_CONNECTIVITY) => {
      const asked: unknown[] = []
      const elaborated = elaborateInterface(schemaOf([video, fpsOf]), { values: values as never }, connectivity,
        { lookupAnswers: ((_lookup: string, args: readonly unknown[]) => { asked.push(args); return held(args) }) as never })
      return {
        automatic: elabInputsOf(elaborated).find((input) => input.spec.id === 'fps')!.automatic,
        warned: elaborated.diagnostics.some((d) => d.code === 'automatic.default'),
        asked: [...new Set(asked.map((args) => JSON.stringify(args)))].map((args) => JSON.parse(args) as unknown),
      }
    }
    const answered = () => ({ state: 'ready', answer: 25 })
    // Nothing picked, or cleared: wait for the file field by its label, without a call or a warning.
    for (const values of [{}, { video: null }]) {
      expect(elaborate(values, answered)).toEqual({
        automatic: { value: 24, state: 'not-known', reason: 'argument-empty', waitingFor: 'Video' }, warned: false, asked: [],
      })
    }
    // A picked file is sent as the node stores it, the same value a run sends.
    expect(elaborate({ video: picked }, answered)).toEqual({
      automatic: { value: 25, state: 'worked-out', call: { lookup: 'video.rate_of', args: [picked] } }, warned: false, asked: [[picked]],
    })
    // A local file the host has not checked yet waits for it, still without a warning.
    expect(elaborate({ video: local }, () => ({ state: 'unavailable', reason: 'file-unchecked' }))).toMatchObject({
      automatic: { value: 24, state: 'not-known', reason: 'file-unchecked', call: { args: [local] } }, warned: false,
    })
    // A wired file is never known in the editor; the run gives the default, so the field warns.
    const wired: Connectivity = { isInputConnected: (port) => port === 'video', isOutputConnected: () => false }
    expect(elaborate({ video: picked }, answered, wired)).toEqual({
      automatic: { value: 24, state: 'default', reason: 'argument-unknown' }, warned: true, asked: [],
    })
  })

  it('resolves a declared shape pair and its zero readout from the existing input facts', () => {
    const schema = schemaOf([
      socketInput('picture', 'IMAGE'),
      { kind: 'choice', id: 'size', required: true, shared: [], options: [{ key: 'pixels', rows: [
        intInput('wide', { widget: { widgetType: 'INT', default: 512, options: { special: [{ value: 0, label: 'auto' }] }, chain: { members: ['wide', 'tall'], behavior: 'follow_picture' },
          autoValue: { formula: 'round(width(picture) * tall / height(picture))' } } }),
        intInput('tall', { widget: { widgetType: 'INT', default: 0, options: { special: [{ value: 0, label: 'auto' }] }, chain: { members: ['wide', 'tall'], behavior: 'follow_picture' },
          autoValue: { formula: 'round(height(picture) * wide / width(picture))' } } }),
      ] }] },
    ])
    const node = { values: {} }
    const rows = (facts?: { width: number; height: number }) => elabInputsOf(elaborateInterface(schema, node, connectedInputs('picture'), {
      inputFacts: (path) => path === 'picture' ? facts : undefined,
    })).filter((row) => row.spec.widget?.chain !== undefined)
    expect(rows({ width: 1920, height: 1080 }).map((row) => [row.spec.widget!.chain!.members, row.spec.widget!.options['autoValue']]))
      .toEqual([[['size.wide', 'size.tall'], undefined], [['size.wide', 'size.tall'], 288]])
    expect(rows({ width: 800, height: 1200 })[1]!.spec.widget!.options['autoValue']).toBe(768)
    expect(rows()[1]!.spec.widget!.options['autoValue']).toBeUndefined()
    expect(node.values).toEqual({})
    const grouped = schemaOf([{ kind: 'group', id: 'copies', member: schema.body,
      keys: { kind: 'numbered', prefix: '', start: 1, pad: 0 }, grows: 'button', minMembers: 2 }])
    const members = elabInputsOf(elaborateInterface(grouped, node, EMPTY_CONNECTIVITY, {
      inputFacts: path => path === 'copies.1.picture' ? { width: 1920, height: 1080 }
        : path === 'copies.2.picture' ? { width: 800, height: 1200 } : undefined,
    })).filter(row => row.spec.widget?.chain !== undefined)
    expect(members.map(row => [row.spec.widget!.chain!.members, row.spec.widget!.options['autoValue']]))
      .toEqual([
        [['copies.1.size.wide', 'copies.1.size.tall'], undefined],
        [['copies.1.size.wide', 'copies.1.size.tall'], 288],
        [['copies.2.size.wide', 'copies.2.size.tall'], undefined],
        [['copies.2.size.wide', 'copies.2.size.tall'], 768],
      ])
  })

  it('shares held file facts across formulas and lookup arguments without reading a wired or unchosen file', () => {
    const video = { digest: `blake3:${'a'.repeat(64)}`, name: 'clip.mp4', size: 12, mediaType: 'video/mp4', virtualPath: '' }
    const image = { ...video, digest: `blake3:${'b'.repeat(64)}`, name: 'image.png', mediaType: 'image/png' }
    const audio = { ...video, digest: `blake3:${'c'.repeat(64)}`, name: 'audio.wav', mediaType: 'audio/wav' }
    const fileFacts = new Map([
      [video.digest, { width: 16, frames: 7, fps: 25 }],
      [image.digest, { width: 13, frames: 1 }],
      [audio.digest, { duration: 0.3 }],
    ])
    const file = socketInput('file', 'ASSET')
    const rows: BodyRow[] = [
      file,
      intInput('w', { automatic: { formula: 'width(file)' } }),
      intInput('count', { automatic: { formula: 'frames(file)' } }),
      intInput('rate', { automatic: { lookup: 'video.rate_of', args: [{ formula: 'fps(file)' }] } }),
      intInput('seconds', {
        type: { kind: 'concrete', name: 'FLOAT' },
        widget: { widgetType: 'FLOAT', options: {}, default: -1 },
        automatic: { formula: 'duration(file)' },
      }),
    ]
    const options = {
      fileFacts: (digest: string) => fileFacts.get(digest),
      lookupAnswers: (_name: string, args: readonly unknown[]) => ({ state: 'ready' as const, answer: args[0] as number }),
    }
    const automatic = (picked: typeof video | null, connectivity = EMPTY_CONNECTIVITY) =>
      elabInputsOf(elaborateInterface(schemaOf(rows), { values: { file: picked } }, connectivity, options))
        .filter((input) => input.automatic !== undefined).map((input) => input.automatic!)
    const answers = (picked: typeof video | null, connectivity = EMPTY_CONNECTIVITY) =>
      automatic(picked, connectivity).map((outcome) => outcome.value)
    expect(answers(video)).toEqual([16, 7, 25, -1])
    expect(answers({ ...video, name: 'renamed.png', mediaType: 'image/png' })).toEqual([16, 7, 25, -1])
    expect(answers(image)).toEqual([13, 1, 0, -1])
    expect(answers(audio)).toEqual([0, 0, 0, 0.3])
    expect(answers({ ...video, digest: `blake3:${'d'.repeat(64)}` })).toEqual([0, 0, 0, -1])
    expect(answers(null)).toEqual([0, 0, 0, -1])
    expect(answers(video, connectedInputs('file'))).toEqual([0, 0, 0, -1])
    for (const type of [{ kind: 'concrete' as const, name: 'VIDEO' }, { kind: 'union' as const, names: ['ASSET', 'VIDEO'] }]) {
      const edited = elaborateInterface(schemaOf([{ ...file, type }, ...rows.slice(1)]), { values: {} }, connectedInputs('file'), {
        ...options, inputFacts: (path) => path === 'file' ? { width: 9, frames: 3, fps: 12, duration: 0.25 } : undefined,
      })
      expect(elabInputsOf(edited).filter((input) => input.automatic !== undefined).map((input) => input.automatic!.value))
        .toEqual([9, 3, 12, 0.25])
      const formulas = schemaOf([
        { ...file, type },
        intInput('width', { automatic: { formula: 'width(file)' } }),
        intInput('twice', { automatic: { formula: 'width * 2' } }),
      ])
      for (const values of [{}, { file: null }]) {
        const empty = elaborateInterface(formulas, { values }, EMPTY_CONNECTIVITY, options)
        expect(empty.diagnostics).toEqual([])
        expect(elabInputsOf(empty).filter((input) => input.automatic !== undefined).map((input) => input.automatic))
          .toEqual([
            { value: 0, state: 'not-known', reason: 'argument-empty', waitingFor: 'file' },
            { value: 0, state: 'not-known', reason: 'argument-empty', waitingFor: 'file' },
          ])
      }
    }
    expect(automatic(null)[0]).toEqual({ value: 0, state: 'not-known', reason: 'argument-empty', waitingFor: 'file' })
    for (const picked of [{ ...video, digest: `blake3:${'d'.repeat(64)}` }, { ...video, digest: `blake3:${'e'.repeat(64)}`, mediaType: 'text/plain' }]) {
      expect(automatic(picked)[0]).toEqual({ value: 0, state: 'default', reason: 'unknown' })
    }
    expect(automatic(video, connectedInputs('file'))[0]).toEqual({ value: 0, state: 'default', reason: 'unknown' })
    expect(automatic(audio)[3]).toMatchObject({ value: 0.3, state: 'worked-out' })

    for (const width of [13.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const invalid = elaborateInterface(schemaOf(rows), { values: { file: image } }, EMPTY_CONNECTIVITY, {
        fileFacts: () => ({ width }),
      })
      expect(elabInputsOf(invalid).find((input) => input.spec.id === 'w')!.automatic)
        .toEqual({ value: 0, state: 'default', reason: 'unknown' })
    }

    const defaultFile = { ...file, widget: { widgetType: 'ASSET', options: {}, default: image } }
    const defaulted = elaborateInterface(schemaOf([defaultFile, rows[1]!]), { values: {} }, EMPTY_CONNECTIVITY, options)
    expect(elabInputsOf(defaulted).find((input) => input.spec.id === 'w')!.automatic)
      .toEqual({ value: 13, state: 'worked-out' })

    const grouped = schemaOf([
      file,
      { ...recordGroup('clips', { min: 1 }), member: rows },
      choiceOf('pick', [{ key: 'yes', rows: [file] }, { key: 'no', rows: [] }]),
      intInput('chosenWidth', { automatic: { formula: 'width(pick.file)' } }),
    ])
    const nested = elaborateInterface(grouped, {
      values: { file: video, 'clips.item0.file': image, 'pick.file': video },
      dynamic: { clips: { members: ['item0'] }, pick: { selected: 'no' } },
    }, EMPTY_CONNECTIVITY, { ...options, promoteGhosts: false })
    expect(elabInputsOf(nested).find((input) => input.spec.id === 'clips.item0.w')!.automatic?.value).toBe(13)
    expect(elabInputsOf(nested).find((input) => input.spec.id === 'chosenWidth')!.automatic)
      .toMatchObject({ state: 'default', reason: 'unknown' })
  })

  it('works out a fixed field only for its open field, without a warning, while the fixed value stays in use', () => {
    const doubled = intInput('doubled', {
      automatic: { formula: 'rate * 2' },
      widget: { widgetType: 'INT', options: {}, default: 24 },
    })
    const reads = intInput('reads', {
      automatic: { formula: 'doubled + 1' },
      widget: { widgetType: 'INT', options: {}, default: 0 },
    })
    const elaborated = elaborateInterface(schemaOf([rate, doubled, reads]), { values: { rate: 50, doubled: 7 } }, EMPTY_CONNECTIVITY)
    const inputs = elabInputsOf(elaborated)
    const fixed = inputs.find((input) => input.spec.id === 'doubled')!
    expect(fixed.automatic).toBeUndefined()
    expect(fixed.automaticIfEmptied).toEqual({ value: 100, state: 'worked-out' })
    expect(inputs.find((input) => input.spec.id === 'reads')!.automatic).toEqual({ value: 8, state: 'worked-out' })
    expect(elaborated.diagnostics.some((d) => d.code === 'automatic.default')).toBe(false)
  })
})

describe('formula properties', () => {
  const int = { kind: 'concrete', types: ['INT'] }
  const field = (id: string, extra: Record<string, unknown> = {}) =>
    ({ kind: 'input', id, type: int, default: 3, widget: { type: 'INT' }, ...extra })
  const wired = (inputs: string[] = [], outputs: string[] = []): Connectivity => ({
    isInputConnected: (port) => inputs.includes(port),
    isOutputConnected: (port) => outputs.includes(port),
    inputPorts: () => inputs,
    outputPorts: () => outputs,
  })
  const elaborate = (body: unknown[], values: Record<string, unknown> = {}, connectivity = EMPTY_CONNECTIVITY, dynamic: Record<string, unknown> = { pick: { selected: 'a' } }) => {
    const { schema, diagnostics } = parseDinksterSchema('Formulas', { body } as never)
    expect(diagnostics).toEqual([])
    const elaborated = elaborateInterface(schema!, { values, dynamic } as never, connectivity, { promoteGhosts: false })
    expect(elaborated.diagnostics).toEqual([])
    return elaborated
  }
  const hiddenInputs = (elaborated: ReturnType<typeof elaborate>) =>
    elabInputsOf(elaborated).filter((input) => input.spec.hidden === true).map((input) => input.spec.id)
  // `pick` holds `under` only while option a is chosen, so a formula outside reads it as unknown under b.
  const pick = { kind: 'choice', id: 'pick', options: [{ key: 'a', rows: [field('under')] }, { key: 'b', rows: [] }] }

  it('uses current group key order for combo options and leaves an inactive group unknown', () => {
    const group = { kind: 'group', id: 'layers', grows: 'button', keys: { named: ['red', 'blue', 'gold'] }, value: field('name') }
    const body = [group,
      { kind: 'choice', id: 'mode', options: [{ key: 'on', rows: [group] }, { key: 'off', rows: [] }] },
      field('selection', { type: { kind: 'concrete', types: ['COMBO'] }, widget: { type: 'COMBO', options: { formula: 'keys(layers)' } } }),
      { kind: 'note', id: 'order', text: { formula: 'join(",", keys(mode.layers))' }, unknown: 'unknown' },
    ]
    const run = (members: string[], selected: string) => elaborate(body, { selection: 'blue' }, EMPTY_CONNECTIVITY, {
      layers: { members }, 'mode.layers': { members: ['blue', 'gold'] }, mode: { selected },
    })
    const options = (result: ReturnType<typeof run>) => elabInputsOf(result).find((input) => input.spec.id === 'selection')!.spec.widget!.options['options']
    expect(options(run(['gold', 'red'], 'on'))).toEqual(['gold', 'red'])
    expect(options(run(['red', 'gold'], 'on'))).toEqual(['red', 'gold'])
    expect(options(run([], 'off'))).toEqual([])
    expect(run(['gold'], 'on').items.find((item) => item.kind === 'note')).toMatchObject({ text: 'blue,gold' })
    expect(run(['gold'], 'off').items.find((item) => item.kind === 'note')).toMatchObject({ text: 'unknown', unknown: true })
  })
  it('uses text formula fallbacks without turning missing hints into row names', () => {
    const text = { kind: 'concrete', types: ['STRING'] }
    const run = (formula: string, fallback?: string, connected = false) => {
      const declared = { formula, ...(fallback === undefined ? {} : { fallback }) }
      const decoded = parseDinksterSchema('Hints', { titleSuffix: declared, menu: [{ kind: 'button', id: 'menu', label: declared, steps: [] }], body: [
        { kind: 'input', id: 'subject', type: text, widget: { type: 'STRING', multiline: false } },
        { kind: 'input', id: 'prompt', type: text, label: declared, widget: { type: 'STRING', placeholder: declared } },
        { kind: 'note', id: 'hint', text: declared },
        { kind: 'button', id: 'act', label: declared, steps: [] },
      ] } as never)
      expect(decoded.diagnostics).toEqual([])
      const result = elaborateInterface(decoded.schema!, { values: { subject: 'cat', prompt: '' } }, connected ? wired(['subject']) : EMPTY_CONNECTIVITY)
      expect(result.diagnostics).toEqual([])
      const prompt = elabInputsOf(result).find((item) => item.spec.id === 'prompt')!
      return { result, prompt }
    }
    const known = run("'Describe the ' + subject", 'Describe the picture')
    expect(known.prompt.spec.widget!.options['placeholder']).toBe('Describe the cat')
    expect(known.prompt.spec.displayName).toBe('Describe the cat')
    expect(known.result.titleSuffix).toBe('Describe the cat')
    expect(known.result.menu).toEqual([{ id: 'menu', label: 'Describe the cat' }])
    for (const [formula, connected] of [["'Describe the ' + subject", true], ['str(1 // 0)', false], ['7', false]] as const) {
      const { result, prompt } = run(formula, 'Describe the picture', connected)
      expect(prompt.spec.widget!.options['placeholder']).toBe('Describe the picture')
      expect(prompt.spec.displayName).toBe('Describe the picture')
      expect(result.titleSuffix).toBe('Describe the picture')
      expect(result.menu).toEqual([{ id: 'menu', label: 'Describe the picture' }])
      expect(result.items.find((item) => item.kind === 'note')).toMatchObject({ text: 'Describe the picture' })
      expect(result.items.find((item) => item.kind === 'button')).toMatchObject({ label: 'Describe the picture' })
    }
    const absent = run("'Describe the ' + subject", undefined, true)
    expect(absent.prompt.spec.widget!.options['placeholder']).toBe('')
    expect(absent.prompt.spec.displayName).toBe('prompt')
    expect(absent.result.titleSuffix).toBeUndefined()
    expect(run('str(1 // 0)', '').prompt.spec.widget!.options['placeholder']).toBe('')
    for (const [formula, fallback, connected, expected] of [
      ["'Describe the ' + subject", 'Backup', false, 'Describe the cat'],
      ['str(1 // 0)', 'Backup', false, 'Backup'],
      ['str(1 // 0)', '', false, ''],
      ['subject', undefined, true, ''],
    ] as const) {
      const placeholder = { formula, ...(fallback === undefined ? {} : { fallback }) }
      const decoded = parseDinksterSchema('Represented', { body: [
        { kind: 'input', id: 'subject', type: text },
        { kind: 'input', id: 'lines', type: { kind: 'list', element: text }, widget: { type: 'STRING', placeholder } },
        { kind: 'input', id: 'prompt', type: text, widget: {
          type: 'REPRESENTATIONS', default: 'plain', userSwitchable: true, representations: [
            { id: 'plain', widget: { type: 'STRING', placeholder: 'Plain hint' } },
            { id: 'computed', widget: { type: 'STRING', placeholder } },
          ],
        } },
      ] } as never)
      expect(decoded.diagnostics).toEqual([])
      const result = elaborateInterface(decoded.schema!, { values: { subject: 'cat', prompt: '' } }, connected ? wired(['subject']) : EMPTY_CONNECTIVITY)
      const widget = elabInputsOf(result).find((item) => item.spec.id === 'prompt')!.spec.widget!
      expect(resolveWidgetRepresentation(widget, 'plain', declaredWidgetLooksOnly).spec.options['placeholder']).toBe('Plain hint')
      expect(resolveWidgetRepresentation(widget, 'computed', declaredWidgetLooksOnly).spec.options['placeholder']).toBe(expected)
      expect(elabInputsOf(result).find((item) => item.spec.id === 'lines')!.spec.widget!.element!.options['placeholder']).toBe(expected)
    }
    const fallback = { formula: '1', fallback: '' }
    for (const row of [
      field('n', { visible: fallback }),
      field('n', { widget: { type: 'NUMBER', min: fallback } }),
      field('n', { widget: { type: 'NUMBER', offset: fallback } }),
      field('n', { widget: { type: 'COMBO', options: fallback } }),
      field('n', { automatic: fallback }),
      { kind: 'output', id: 'n', type: int, mirror: fallback },
      { kind: 'note', id: 'n', text: { lookup: 'pack.hint', args: [fallback] } },
      { kind: 'button', id: 'n', label: 'Run', steps: [{ step: 'set', field: 'subject', value: fallback }] },
      { kind: 'button', id: 'n', label: 'Run', steps: [{ step: 'call', function: 'pack.run', args: [{ label: fallback }], writes: [] }] },
      { kind: 'input', id: 'n', type: text, widget: { type: 'STRING', placeholder: { formula: 'subject', fallback: 7 } } },
      { kind: 'input', id: 'n', type: text, widget: { type: 'STRING', placeholder: { formula: 'subject', fallback: '', extra: true } } },
    ]) expect(parseDinksterSchema('Refused', { body: [{ kind: 'input', id: 'subject', type: text }, row] } as never).schema).toBeUndefined()
    for (const values of [
      { value: fallback },
      { type: { value: 'STRING' }, label: fallback },
      { kind: { value: 'input' }, placeholder: fallback },
      { widgetType: { value: 'STRING' }, tooltip: fallback },
    ]) {
      for (const step of ['addNode', 'addMember']) {
        const decoded = parseDinksterSchema('Refused', { body: [
          { kind: 'button', id: 'run', label: 'Run', steps: [{ step, nodeType: 'Target', to: 'added', group: 'items', values }] },
        ] } as never)
        expect(decoded.schema).toBeUndefined()
        expect(decoded.diagnostics[0]?.message).toContain('fallback')
      }
    }
    for (const key of ['kind', 'type', 'widgetType', 'value']) {
      for (const argument of [{ [key]: 'STRING', label: fallback }, { [key]: { label: fallback } }]) {
        const decoded = parseDinksterSchema('Refused', { body: [
          { kind: 'button', id: 'run', label: 'Run', steps: [{ step: 'call', function: 'pack.run', args: [argument], writes: ['subject'] }] },
        ] } as never)
        expect(decoded.schema).toBeUndefined()
        expect(decoded.diagnostics[0]?.message).toContain('fallback')
      }
    }
    const literal = parseDinksterSchema('Literal', { body: [
      { kind: 'input', id: 'prompt', type: text, widget: { type: 'STRING', placeholder: 'Plain hint' } },
      { kind: 'button', id: 'set', label: 'Set', steps: [
        { step: 'set', field: 'prompt', value: { value: { formula: 'data', fallback: '' } } },
        { step: 'addNode', nodeType: 'Target', to: 'added', values: { value: { value: fallback } } },
        { step: 'addMember', group: 'items', values: { type: { value: 'STRING' }, label: { value: fallback } } },
        { step: 'ask', title: 'Prompt', rows: [{ id: 'answer', type: text, widget: { type: 'STRING', placeholder: fallback } }] },
      ] },
    ] } as never)
    expect(literal.diagnostics).toEqual([])
    expect(elabInputsOf(elaborateInterface(literal.schema!, { values: {} }))[0]!.spec.widget!.options['placeholder']).toBe('Plain hint')
  })

  it('hides a row whose visible is false, still sends it to the run, and shows it while unknown, failed or wired', () => {
    const body = (visible: string) => [field('w'), pick, field('extra', { visible: { formula: visible } })]
    expect(hiddenInputs(elaborate(body('w > 5'), { w: 3 }))).toEqual(['extra'])
    expect(elabInputsOf(elaborate(body('w > 5'), { w: 3 })).find((input) => input.spec.id === 'extra')!.apiName).toBe('extra')
    expect(hiddenInputs(elaborate(body('w > 5'), { w: 7 }))).toEqual([])
    // Unknown: `pick.under` exists only under option a; b is chosen.
    expect(hiddenInputs(elaborate(body('pick.under > 5'), {}, EMPTY_CONNECTIVITY, { pick: { selected: 'b' } }))).toEqual([])
    expect(hiddenInputs(elaborate(body('pick.under > 5'), {}, EMPTY_CONNECTIVITY, { pick: { selected: 'a' } }))).toEqual(['extra'])
    // Failed.
    expect(hiddenInputs(elaborate(body('1 // 0 > 5'), { w: 3 }))).toEqual([])
    // A wire into the row, or out of its field, shows it.
    expect(hiddenInputs(elaborate(body('w > 5'), { w: 3 }, wired(['extra'])))).toEqual([])
    expect(hiddenInputs(elaborate(body('w > 5'), { w: 3 }, wired([], ['extra'])))).toEqual([])
  })

  it('works out lookup fields and notes for their own arguments and uses only an answer for exactly them', () => {
    const type = (name: string) => ({ kind: 'concrete', types: [name] })
    const lookup = (name: string, ...args: string[]) => ({ lookup: `pack.${name}`, args })
    const { schema } = parseDinksterSchema('Picker', { body: [
      { kind: 'input', id: 'category', type: type('COMBO'), pin: false, sent: false, widget: { type: 'COMBO', options: ['sd', 'sdxl'] } },
      { kind: 'input', id: 'lora', type: type('COMBO'), widget: { type: 'COMBO', options: lookup('loras', 'category') } },
      { kind: 'input', id: 'frames', type: int, widget: { type: 'NUMBER', min: 0, max: lookup('most', 'category'), step: 4, offset: lookup('start', 'category') } },
      { kind: 'input', id: 'trigger', type: type('STRING'), widget: { type: 'STRING', completions: [{ items: lookup('words', 'lora') }] } },
      { kind: 'note', id: 'count', text: lookup('count', 'category'), unknown: 'Counting...' },
    ] } as never)
    const run = (category: string, held: Record<string, LookupAnswerState> = {}, connectivity = EMPTY_CONNECTIVITY) => {
      const elaborated = elaborateInterface(schema!, { values: { category, lora: 'a.safetensors', frames: 6 } }, connectivity,
        { lookupAnswers: (name, args) => held[JSON.stringify([name, args])] })
      const input = (id: string) => elabInputsOf(elaborated).find((item) => item.spec.id === id)!
      return { input, note: elaborated.items.find((item) => item.kind === 'note')! }
    }
    const key = (name: string, ...args: unknown[]) => JSON.stringify([`pack.${name}`, args])

    // Nothing held yet: each site is loading for its own call, with no list, no max and no step grid.
    const first = run('sd')
    expect(first.input('lora').looked).toEqual({ options: { state: 'loading', call: { lookup: 'pack.loras', args: ['sd'] } } })
    expect(first.input('lora').spec.widget!.options).not.toHaveProperty('options')
    expect(first.input('frames').spec.widget!.options).toEqual({ min: 0, step: 4, offsetUnknown: true })
    expect(first.note).toMatchObject({ text: 'Counting...', unknown: true, lookup: { state: 'loading' } })
    expect(first.input('trigger').looked).toEqual({ 'completion:0': { state: 'loading', call: { lookup: 'pack.words', args: ['a.safetensors'] } } })

    // Answers for sd are never shown for sdxl.
    const forSd = { [key('loras', 'sd')]: { state: 'ready', answer: ['old.safetensors'] }, [key('count', 'sd')]: { state: 'ready', answer: '3 LoRAs' } } as const
    const changed = run('sdxl', forSd)
    expect(changed.input('lora').looked!.options).toMatchObject({ state: 'loading', call: { args: ['sdxl'] } })
    expect(changed.note).toMatchObject({ text: 'Counting...', unknown: true })

    // Ready answers replace the fields.
    const ready = run('sdxl', {
      [key('loras', 'sdxl')]: { state: 'ready', answer: ['x.safetensors', { value: 'y.safetensors', label: 'Y', folder: 'styles' }] },
      [key('most', 'sdxl')]: { state: 'ready', answer: 40 },
      [key('start', 'sdxl')]: { state: 'ready', answer: 2 },
      [key('count', 'sdxl')]: { state: 'stale', answer: '2 LoRAs', reason: 'timeout' },
      [key('words', 'a.safetensors')]: { state: 'loading', answer: ['glow', { value: 'mist', info: 'soft' }] },
    })
    expect(ready.input('lora').spec.widget!.options['options']).toEqual(['x.safetensors', { value: 'y.safetensors', label: 'Y', folder: 'styles' }])
    expect(ready.input('frames').spec.widget!.options).toEqual({ min: 0, max: 40, step: 4, offset: 2 })
    expect(ready.note).toEqual(expect.objectContaining({ text: '2 LoRAs', lookup: { state: 'stale', call: { lookup: 'pack.count', args: ['sdxl'] }, reason: 'timeout' } }))
    expect(ready.note).not.toHaveProperty('unknown')
    expect(ready.input('trigger').looked!['completion:0']).toMatchObject({ state: 'ready', refreshing: true })
    expect(ready.input('trigger').spec.widget!.completionSources![0]!.items).toEqual([
      { value: 'glow', label: 'glow', insertText: 'glow', detail: '', kind: 'identifier' },
      { value: 'mist', label: 'mist', insertText: 'mist', detail: 'soft', kind: 'identifier' },
    ])

    // A max below min, a whole-number field given a fraction, or a note given a number is a wrong shape, never repaired.
    const wrong = run('sdxl', {
      [key('most', 'sdxl')]: { state: 'ready', answer: -4 },
      [key('start', 'sdxl')]: { state: 'ready', answer: 2.5 },
      [key('count', 'sdxl')]: { state: 'ready', answer: 7 },
    })
    expect(wrong.input('frames').looked).toMatchObject({ max: { state: 'unavailable', reason: 'wrong-shape' }, offset: { state: 'unavailable', reason: 'wrong-shape' } })
    expect(wrong.input('frames').spec.widget!.options).toEqual({ min: 0, step: 4, offsetUnknown: true })
    expect(wrong.note).toMatchObject({ text: 'Counting...', unknown: true, lookup: { state: 'unavailable', reason: 'wrong-shape' } })
    // None means no limit, and no offset: the step counts from min.
    const none = run('sdxl', { [key('most', 'sdxl')]: { state: 'ready', answer: null }, [key('start', 'sdxl')]: { state: 'ready', answer: null } })
    expect(none.input('frames').spec.widget!.options).toEqual({ min: 0, step: 4 })

    // A wired argument is not known: nothing is called, and the row names the input it waits for.
    const wired = run('sd', {}, { ...EMPTY_CONNECTIVITY, isInputConnected: (port: string) => port === 'lora' })
    expect(wired.input('trigger').looked).toEqual({ 'completion:0': { state: 'waiting', input: 'lora' } })
    // Without lookup answers (search, registry previews) lookups are off.
    const off = elaborateInterface(schema!, { values: { category: 'sd' } })
    expect(elabInputsOf(off).find((item) => item.spec.id === 'lora')!.looked).toEqual({ options: { state: 'off' } })
  })

  it('hides a box with everything in it, unless a row inside has a wire', () => {
    const body = [field('w'), { kind: 'section', id: 'more', label: 'More', visible: { formula: 'w > 5' }, rows: [
      field('a'), { kind: 'output', id: 'o', type: int }, { kind: 'note', id: 'n', text: 'hi' },
      { kind: 'group', id: 'g', grows: 'button', keys: { numbered: { prefix: 'g', start: 0, pad: 0 } }, value: { kind: 'input', id: 'v', type: int } },
    ] }]
    const members = { g: { members: ['g0'], seq: 1 } }
    const hidden = elaborate(body, { w: 3 }, EMPTY_CONNECTIVITY, members)
    expect(hidden.items.map((item) => item.kind === 'input' || item.kind === 'output' ? `${item.kind}:${item.spec.id}:${item.spec.hidden === true}` : item.kind))
      .toEqual(['input:w:false', 'input:a:true', 'output:o:true', 'input:g.g0:true'])
    // A wire into a member inside: the box shows as if it were visible.
    const shown = elaborate(body, { w: 7 }, wired(['g.g0']), members)
    expect(elaborate(body, { w: 3 }, wired(['g.g0']), members).items).toEqual(shown.items)
    expect(shown.items.map((item) => item.kind)).toContain('section')
    expect(hiddenInputs(shown)).toEqual([])
  })

  it('shows a hidden row, and every box holding it, while the row has a problem', () => {
    const parse = (body: unknown[]) => {
      const { schema, diagnostics } = parseDinksterSchema('Formulas', { body } as never)
      expect(diagnostics).toEqual([])
      return schema!
    }
    const hiddenWith = (body: unknown[], values: Record<string, unknown>, dynamic: Record<string, unknown>, problemRows?: string[]) =>
      hiddenInputs(elaborateInterface(parse(body), { values, dynamic } as never, EMPTY_CONNECTIVITY,
        { promoteGhosts: false, ...(problemRows !== undefined ? { problemRows: new Set(problemRows) } : {}) }))
    const row = [field('w'), field('extra', { visible: { formula: 'w > 5' } })]
    expect(hiddenWith(row, { w: 3 }, {})).toEqual(['extra'])
    expect(hiddenWith(row, { w: 3 }, {}, ['extra'])).toEqual([])
    expect(hiddenWith(row, { w: 3 }, {}, ['w'])).toEqual(['extra'])
    // A box shows whole while a row it holds at any depth has a problem.
    const box = [field('w'), { kind: 'section', id: 'more', label: 'More', visible: { formula: 'w > 5' }, rows: [
      field('a'), { kind: 'section', id: 'deeper', label: 'Deeper', rows: [field('b')] },
    ] }]
    expect(hiddenWith(box, { w: 3 }, {})).toEqual(['a', 'b'])
    expect(hiddenWith(box, { w: 3 }, {}, ['b'])).toEqual([])
    // A problem elaboration finds itself: a stored option the choice no longer offers.
    const choice = [field('w'), { kind: 'choice', id: 'mode', required: true, visible: { formula: 'w > 5' },
      options: [{ key: 'fit', rows: [field('m')] }, { key: 'fill', rows: [] }] }]
    expect(hiddenWith(choice, { w: 3 }, { mode: { selected: 'fit' } })).toEqual(['mode', 'mode.m'])
    expect(hiddenWith(choice, { w: 3 }, { mode: { selected: 'gone' } })).not.toContain('mode')
    // A failed rule that reads one hidden field is that field's problem.
    const ruled = (w: number, severity?: 'warning' | 'error', fix: unknown[] = []) => {
      const { schema } = parseDinksterSchema('Formulas', { body: row, validate: [{ check: { formula: 'extra < 5' }, message: 'Too big', fix,
        ...(fix.length > 0 ? { fixLabel: 'Use 4' } : {}), ...(severity === undefined ? {} : { severity }) }] } as never)
      return hiddenInputs(elaborateInterface(schema!, { values: { w, extra: 9 } } as never, EMPTY_CONNECTIVITY, { promoteGhosts: false }))
    }
    expect(ruled(3)).toEqual([])
    expect(ruled(3, 'warning')).toEqual(['extra'])
    const fix = [{ step: 'set', field: 'extra', value: { value: 4 } }]
    expect(ruled(3, undefined, fix)).toEqual([])
    expect(ruled(3, 'error', fix)).toEqual([])
    expect(ruled(3, 'warning', fix)).toEqual(['extra'])
  })

  it('labels a row by its formula, and by its id while the formula is unknown or fails', () => {
    const body = (label: string) => [field('w'), pick, field('size', { label: { formula: label } }), { kind: 'output', id: 'o', type: int, label: { formula: label } }]
    const labels = (elaborated: ReturnType<typeof elaborate>) => elaborated.items
      .filter((item) => item.kind === 'input' || item.kind === 'output')
      .filter((item) => item.spec.id === 'size' || item.spec.id === 'o').map((item) => item.spec.displayName)
    expect(labels(elaborate(body('"Size " + str(w)'), { w: 4 }))).toEqual(['Size 4', 'Size 4'])
    expect(labels(elaborate(body('"Size " + str(pick.under)'), {}, EMPTY_CONNECTIVITY, { pick: { selected: 'b' } }))).toEqual(['size', 'o'])
    expect(labels(elaborate(body('"Size " + str(1 // 0)'), { w: 4 }))).toEqual(['size', 'o'])
  })

  it("shows a note's formula text, and its unknown text while the formula is unknown or fails", () => {
    const body = (text: string) => [field('w'), pick, { kind: 'note', id: 'n', text: { formula: text }, unknown: 'working it out' }]
    const note = (elaborated: ReturnType<typeof elaborate>) => elaborated.items.find((item) => item.kind === 'note')
    expect(note(elaborate(body('str(w * 2) + " px"'), { w: 4 }))).toEqual({ kind: 'note', id: 'n', text: '8 px' })
    expect(note(elaborate(body('str(pick.under)'), {}, EMPTY_CONNECTIVITY, { pick: { selected: 'b' } })))
      .toEqual({ kind: 'note', id: 'n', text: 'working it out', unknown: true })
    expect(note(elaborate(body('str(1 // 0)'), { w: 4 }))).toEqual({ kind: 'note', id: 'n', text: 'working it out', unknown: true })
  })

  it('reports a failed rule of the node, an error without a fix and a warning with one, naming the fields it reads, and passes it while unknown or failed', () => {
    const sizes = { kind: 'group', id: 'g', member: [field('s')], keys: { numbered: { prefix: 'item', start: 0 } }, grows: 'link', minMembers: 2 }
    const rules = (check: string, fix: unknown[] = []) => {
      const { schema, diagnostics } = parseDinksterSchema('Formulas', { body: [field('w'), field('h'), pick, sizes], validate: [
        { check: { formula: check }, message: 'Too big', fix, ...(fix.length > 0 ? { fixLabel: 'Use 4' } : {}) },
      ] } as never)
      expect(diagnostics).toEqual([])
      return (values: Record<string, unknown>, dynamic: Record<string, unknown> = { pick: { selected: 'a' } }) =>
        elaborateInterface(schema!, { values, dynamic: { g: { members: ['item0', 'item1'] }, ...dynamic } } as never, EMPTY_CONNECTIVITY, { promoteGhosts: false, nodeId: 'n' as never })
          .diagnostics.map((diagnostic) => [diagnostic.severity, diagnostic.code, diagnostic.message, diagnostic.data, diagnostic.anchor?.port?.port])
    }
    expect(rules('w % 2 == 0')({ w: 3 })).toEqual([['error', 'node.rule.failed', 'Too big', { rule: 0, hasFix: false, fields: ['w'] }, 'w']])
    expect(rules('w % 2 == 0')({ w: 4 })).toEqual([])
    expect(rules('w % 2 == 0', [{ step: 'Set', row: 'w', value: { value: 4 } }])({ w: 3 }))
      .toEqual([['warning', 'node.rule.failed', 'Too big', { rule: 0, hasFix: true, fields: ['w'] }, 'w']])
    // Two fields, or none: a problem of the whole node, with no row anchor.
    expect(rules('w + h < 6')({ w: 3, h: 4 })).toEqual([['error', 'node.rule.failed', 'Too big', { rule: 0, hasFix: false, fields: ['w', 'h'] }, undefined]])
    expect(rules('len(g) < 2')({})).toEqual([['error', 'node.rule.failed', 'Too big', { rule: 0, hasFix: false, fields: [] }, undefined]])
    // A column of a group's members reads each member's field.
    expect(rules('sum(g.s) < 5')({ 'g.item0.s': 3, 'g.item1.s': 4 }))
      .toEqual([['error', 'node.rule.failed', 'Too big', { rule: 0, hasFix: false, fields: ['g.item0.s', 'g.item1.s'] }, undefined]])
    expect(rules('pick.under > 5')({}, { pick: { selected: 'b' } })).toEqual([])
    expect(rules('1 // 0 > 5')({ w: 3 })).toEqual([])
  })

  it("asks the host for a place's file count, bounded by the rule, and passes while the count is unknown or the place is wired", () => {
    // A pack's own node: the host knows nothing of it beyond its declared rule.
    const { schema, diagnostics } = parseDinksterSchema('acme.scan', { body: [
      { kind: 'input', id: 'folder', required: true, type: { kind: 'concrete', types: ['STRING'] },
        widget: { type: 'ASSET', accept: ['image/png'], place: true } },
      field('skip'),
    ], validate: [
      { check: { formula: 'file_count(folder, False, skip + 1) > skip' }, message: 'Nothing past the skip.', severity: 'warning' },
    ] } as never)
    expect(diagnostics).toEqual([])
    const asked: unknown[] = []
    const failed = (count: number | undefined, connectivity = EMPTY_CONNECTIVITY) =>
      elaborateInterface(schema!, { values: { folder: 'mounts/shots', skip: 2 } } as never, connectivity, {
        placeFileCount: (place, accept, recursive, atMost) => {
          asked.push([place, accept, recursive, atMost])
          return count
        },
      }).diagnostics.filter((item) => item.code === 'node.rule.failed').map((item) => [item.severity, item.message])
    expect(failed(2)).toEqual([['warning', 'Nothing past the skip.']])
    expect(asked).toEqual([['mounts/shots', ['image/png'], false, 3]])
    expect(failed(3)).toEqual([])
    expect(failed(undefined)).toEqual([])
    asked.length = 0
    expect(failed(0, connectedInputs('folder'))).toEqual([])
    expect(asked).toEqual([])
  })

  it('names differing group sizes in stored order only when every active member is known', () => {
    const { schema, diagnostics } = parseDinksterSchema('Batch', {
      body: [{ kind: 'choice', id: 'media', required: true, default: 'pictures', options: [
        { key: 'pictures', rows: [{ kind: 'group', id: 'items',
          value: { kind: 'input', id: 'item', required: true, type: { kind: 'concrete', types: ['IMAGE'] } },
          keys: { numbered: { prefix: 'item', start: 0 } }, grows: 'link', minMembers: 1, optionalAfterMinimum: true }] },
        { key: 'none', rows: [] },
      ] }],
      validate: [{ check: { formula: 'all([s == sizes(media.items)[0] for s in sizes(media.items)])' },
        message: { formula: 'kind(media.items) + ": " + sizes(media.items)[0] + " and " + [s for s in sizes(media.items) if s != sizes(media.items)[0]][0]' } }],
    } as never)
    expect(diagnostics).toEqual([])
    const messages = (facts: Record<string, { kind: 'image' | 'mask'; sizes: string[] }>, selected = 'pictures', lastLinked = true) =>
      elaborateInterface(schema!, { values: {}, dynamic: { media: { selected },
        'media.items': { members: ['item4', 'item1', 'item2'] } } } as never,
      connectedInputs('media.items.item4', 'media.items.item1', ...(lastLinked ? ['media.items.item2'] : [])), {
        inputFacts: (path) => facts[path],
      }).diagnostics.filter((item) => item.code === 'node.rule.failed').map((item) => item.message)
    const facts = {
      'media.items.item4': { kind: 'image' as const, sizes: ['312 x 404'] },
      'media.items.item1': { kind: 'image' as const, sizes: ['312 x 404', '512 x 512'] },
      'media.items.item2': { kind: 'image' as const, sizes: ['768 x 512'] },
    }
    expect(messages(facts)).toEqual(['image: 312 x 404 and 512 x 512'])
    expect(messages({ ...facts, 'media.items.item1': { kind: 'image', sizes: ['312 x 404'] },
      'media.items.item2': { kind: 'image', sizes: ['312 x 404'] } })).toEqual([])
    expect(messages({ 'media.items.item4': facts['media.items.item4'] })).toEqual([])
    expect(messages({ ...facts, 'media.items.item2': { kind: 'mask', sizes: ['768 x 512'] } })).toEqual([])
    expect(messages({ 'media.items.item4': facts['media.items.item4'], 'media.items.item1': facts['media.items.item1'] },
      'pictures', false)).toEqual(['image: 312 x 404 and 512 x 512'])
    expect(messages(facts, 'none')).toEqual([])
  })

  it('names the actual failed values in rule messages, falling back without hiding the problem', () => {
    const messages = (width: number, height: number, linked = false) => {
      const { schema, diagnostics } = parseDinksterSchema('Sizes', {
        body: [field('w'), field('h')],
        validate: [
          { check: { formula: 'w == h' }, message: { formula: 'str(w) + " x " + str(h)' } },
          { check: { formula: 'w > 0' }, message: 'Width must be positive.' },
          { check: { formula: 'h > 0' }, message: { formula: 'str(1 // 0)', fallback: 'Height is invalid.' } },
        ],
      } as never)
      expect(diagnostics).toEqual([])
      return elaborateInterface(schema!, { values: { w: width, h: height } } as never,
        linked ? wired(['w', 'h']) : EMPTY_CONNECTIVITY)
        .diagnostics.filter((item) => item.code === 'node.rule.failed').map((item) => item.message)
    }
    expect(messages(512, 312)).toEqual(['512 x 312'])
    expect(messages(312, 312)).toEqual([])
    expect(messages(-2, -3)).toEqual(['-2 x -3', 'Width must be positive.', 'Height is invalid.'])
    expect(messages(512, 312, true)).toEqual([])
  })

  it('works out the title suffix: at most 64 characters, a line break read as a space, and none while unknown, failed or empty', () => {
    const suffix = (titleSuffix: unknown, values: Record<string, unknown> = { w: 4 }, dynamic: Record<string, unknown> = { pick: { selected: 'a' } }) => {
      const { schema, diagnostics } = parseDinksterSchema('Formulas', { body: [field('w'), pick], titleSuffix } as never)
      expect(diagnostics).toEqual([])
      return elaborateInterface(schema!, { values, dynamic } as never, EMPTY_CONNECTIVITY, { promoteGhosts: false }).titleSuffix
    }
    expect(suffix('fast')).toBe('fast')
    expect(suffix({ formula: 'str(w) + " steps"' })).toBe('4 steps')
    expect(suffix({ formula: '"two\\nlines"' })).toBe('two lines')
    expect(suffix('x'.repeat(70))).toBe('x'.repeat(64))
    expect(suffix({ formula: '""' })).toBeUndefined()
    expect(suffix({ formula: 'str(pick.under)' }, {}, { pick: { selected: 'b' } })).toBeUndefined()
    expect(suffix({ formula: 'str(1 // 0)' })).toBeUndefined()
  })

  it('works out input access without changing sent values, and allows editing while a flag is unknown or failed', () => {
    const body = [
      field('mode', { pin: false, sent: false }),
      field('fixed', { readOnly: true }),
      field('both', { readOnly: true, disabled: true, disabledReason: 'Preset controls this field' }),
      field('limited', { readOnly: { formula: 'mode > 5' }, disabled: { formula: 'mode < 2' }, disabledReason: { formula: '"Preset " + str(mode)' } }),
      field('failed', { readOnly: { formula: '1 // 0 > 0' }, disabled: { formula: '1 // 0 > 0' } }),
      pick,
      field('unknown', { readOnly: { formula: 'pick.under > 0' }, disabled: { formula: 'pick.under > 0' } }),
    ]
    const access = (value: number) => elabInputsOf(elaborate(body, { mode: value, limited: 24 }, EMPTY_CONNECTIVITY, { pick: { selected: 'b' } }))
    const high = access(9)
    expect(high.find((row) => row.spec.id === 'fixed')).toMatchObject({ readOnly: true, apiName: 'fixed' })
    expect(high.find((row) => row.spec.id === 'both')).toMatchObject({ readOnly: true, disabled: true, disabledReason: 'Preset controls this field', apiName: 'both' })
    expect(high.find((row) => row.spec.id === 'limited')).toMatchObject({ readOnly: true, apiName: 'limited' })
    expect(high.find((row) => row.spec.id === 'limited')).not.toHaveProperty('disabled')
    const low = access(1).find((row) => row.spec.id === 'limited')!
    expect(low).toMatchObject({ disabled: true, disabledReason: 'Preset 1', apiName: 'limited' })
    expect(low).not.toHaveProperty('readOnly')
    for (const row of high.filter((item) => item.spec.id === 'failed' || item.spec.id === 'unknown')) {
      expect(row).not.toHaveProperty('readOnly')
      expect(row).not.toHaveProperty('disabled')
      expect(row).not.toHaveProperty('disabledReason')
    }
    expect(high.find((row) => row.spec.id === 'mode')).not.toHaveProperty('apiName')
    expect(high.map((row) => row.apiName)).toEqual(access(1).map((row) => row.apiName))
    expect(body[3]).toMatchObject({ readOnly: { formula: 'mode > 5' }, disabled: { formula: 'mode < 2' } })
  })

  it("works out a button's enabled, reason and tooltip, and leaves it enabled while unknown or failed", () => {
    const body = (enabled: string) => [field('w'), pick, { kind: 'button', id: 'go', label: 'Go', steps: [],
      enabled: { formula: enabled }, disabledReason: { formula: '"needs " + str(w) + " more"' }, tooltip: { formula: '"Go " + str(w)' } }]
    // What elaboration works out; the declaration it carries is the body's own.
    const button = (elaborated: ReturnType<typeof elaborate>) => {
      const found = elaborated.items.find((item) => item.kind === 'button')
      if (found?.kind !== 'button') return found
      const { spec: _spec, ...rest } = found
      return rest
    }
    expect(button(elaborate(body('w > 5'), { w: 2 }))).toEqual({ kind: 'button', id: 'go', label: 'Go', enabled: false, disabledReason: 'needs 2 more', tooltip: 'Go 2' })
    expect(button(elaborate(body('w > 5'), { w: 9 }))).toEqual({ kind: 'button', id: 'go', label: 'Go', tooltip: 'Go 9' })
    expect(button(elaborate(body('pick.under > 5'), { w: 2 }, EMPTY_CONNECTIVITY, { pick: { selected: 'b' } })))
      .toEqual({ kind: 'button', id: 'go', label: 'Go', tooltip: 'Go 2' })
    expect(button(elaborate(body('1 // 0 > 5'), { w: 2 }))).toEqual({ kind: 'button', id: 'go', label: 'Go', tooltip: 'Go 2' })
  })
})

describe('buildGraphConnectivity', () => {

  it('indexes links and nets once by flattened id, ignoring reroute endpoints', () => {
    const def = {
      id: 'g0',
      nodes: {},
      links: {
        l0: { id: 'l0', from: { node: 'a', port: 'out0' }, to: { node: 'b', port: 'images.m1' } },
        l1: { id: 'l1', from: { node: 'a', port: 'out0' }, to: { reroute: 'r0' } },
        l2: { id: 'l2', from: { reroute: 'r0' }, to: { node: 'b', port: 'model' } },
      },
      nets: {
        n0: { id: 'n0', name: 'vae', source: { node: 'c', port: 'out0' }, sinks: [{ node: 'b', port: 'vae' }] },
      },
      reroutes: { r0: { id: 'r0' } },
      nextOrdinal: 3,
    } as unknown as GraphDef
    const facts = buildGraphConnectivity(def)
    const b = facts(asNodeId('b'))
    expect(b.isInputConnected('images.m1')).toBe(true)
    expect(b.isInputConnected('images.m0')).toBe(false) // one member, not the whole group
    expect(b.isInputConnected('model')).toBe(true) // reroute-driven links still land on the input
    expect(b.isInputConnected('vae')).toBe(true) // net sinks count
    expect(facts(asNodeId('a')).isOutputConnected('out0')).toBe(true)
  })

})

describe('boxes around rows', () => {
  const body: BodyRow[] = [{
    kind: 'section',
    id: 'sampling',
    rows: [
      recordGroup('loras', { min: 1 }),
      choiceOf('resize', [
        { key: 'scale', rows: [intInput('factor')] },
        { key: 'keep', rows: [] },
      ]),
    ],
  }]
  const chains = (state: { dynamic?: Record<string, { selected?: string }> } = {}) =>
    elaborateInterface(schemaOf(body), { values: {}, ...state }).items.map((item) => [
      item.kind === 'input' || item.kind === 'output' ? item.address.port
        : item.kind === 'box' ? item.id : item.kind === 'section' ? item.spec.id : item.kind,
      item.boxes ?? [],
    ])

  it('names every box around a row, outermost first, without changing its id', () => {
    expect(chains()).toEqual([
      ['sampling', []],
      ['group:loras', ['sampling']],
      ['member:loras.item0', ['sampling', 'group:loras']],
      ['loras.item0.image', ['sampling', 'group:loras', 'member:loras.item0']],
      ['loras.item0.mask', ['sampling', 'group:loras', 'member:loras.item0']],
      ['resize', ['sampling']],
      ['option:resize', ['sampling']],
      ['resize.factor', ['sampling', 'option:resize']],
    ])
  })

  it('draws no box for an option with no rows', () => {
    expect(chains({ dynamic: { resize: { selected: 'keep' } } }).map(([id]) => id)).toEqual([
      'sampling', 'group:loras', 'member:loras.item0', 'loras.item0.image', 'loras.item0.mask', 'resize',
    ])
  })
})

describe('rows retained by wires', () => {
  const taps = (...ports: string[]): Connectivity => ({
    isInputConnected: () => false,
    isOutputConnected: (port) => ports.includes(port),
    outputPorts: () => ports,
  })
  const shown = (schema: NodeSchema, node: object, connectivity: Connectivity) =>
    elabInputsOf(elaborateInterface(schema, node as never, connectivity))
      .map((input) => [input.spec.id, input.kept, input.apiName !== undefined] as const)

  it('names the known or estimated count in node warnings without changing retained-row hover text', () => {
    const counted = (id: string, count: string): GroupSpec => ({
      kind: 'group', id, value: output('item'),
      keys: { kind: 'numbered', prefix: '', start: 0, pad: 0 },
      grows: { count }, minMembers: 0, maxMembers: 8,
    })
    const schema = schemaOf([intInput('count'), intInput('other'), counted('items', 'count'), counted('others', 'other')])
    const result = elaborateInterface(schema, { values: { count: 3, other: 1 } }, taps('items.2', 'others.2'), {
      listCountValues: { count: 1 },
    })
    expect(result.diagnostics.filter(diagnostic => diagnostic.code === 'elab.group.retainedOutputs')
      .map(diagnostic => diagnostic.data?.['nodeMessage'])).toEqual([
      'Some outputs are outside the estimated list count. Their wires give nothing.',
      'Some outputs are outside the list count. Their wires give nothing.',
    ])
    expect(elabOutputsOf(result).filter(item => item.kept !== undefined).map(item => item.kept))
      .toEqual(['Outside the current count. Its wire gives nothing.', 'Outside the current count. Its wire gives nothing.'])
  })

  it('retains inactive ports only for wires in their own direction', () => {
    const schema = schemaOf([{
      kind: 'choice', id: 'mode', displayName: 'Mode', required: true, shared: [],
      options: [
        { key: 'fast', label: 'Fast', rows: [intInput('steps'), output('passes', 'INT')] },
        { key: 'fine', label: 'Fine', rows: [intInput('detail'), intInput('passes')] },
      ],
    }])
    const node = { values: {}, dynamic: { mode: { selected: 'fast' } } }
    expect(shown(schema, node, taps('mode.passes'))).toEqual([
      ['mode', undefined, false],
      ['mode.steps', undefined, true],
    ])
    expect(shown(schema, node, connectedInputs('mode.passes'))).toEqual([
      ['mode', undefined, false],
      ['mode.steps', undefined, true],
      ['mode.passes', 'Not used while Mode is Fast. Its wire gives nothing.', false],
    ])
    const graph = {
      id: 'root', nodes: { source: { id: 'source', type: schema.type, ...node } },
      links: { wire: { id: 'wire', from: { node: 'source', tap: 'mode.passes' }, to: { reroute: 'end' } } },
      nets: {}, reroutes: { end: { id: 'end' } }, nextOrdinal: 1,
    } as unknown as GraphDef
    expect(shown(schema, node, buildGraphConnectivity(graph)(asNodeId('source')))).toEqual([
      ['mode', undefined, false],
      ['mode.steps', undefined, true],
      ['mode.passes', 'Not used while Mode is Fast. Its wire gives nothing.', false],
    ])
    const outputGraph = { ...graph, links: {
      wire: { id: 'wire', from: { node: 'source', port: 'mode.passes' }, to: { reroute: 'end' } },
    } } as unknown as GraphDef
    expect(shown(schema, node, buildGraphConnectivity(outputGraph)(asNodeId('source')))).toEqual([
      ['mode', undefined, false],
      ['mode.steps', undefined, true],
    ])
    const fine = { ...node, dynamic: { mode: { selected: 'fine' } } }
    for (const unwired of [graph, { ...graph, links: {} }]) {
      expect(elabOutputsOf(elaborateInterface(schema, fine, buildGraphConnectivity(unwired)(asNodeId('source')))))
        .toEqual([])
    }
    const bothGraph = { ...graph, links: { ...graph.links,
      output: { ...outputGraph.links['wire']!, id: 'output' },
    } } as unknown as GraphDef
    for (const wired of [outputGraph, bothGraph]) {
      expect(elabOutputsOf(elaborateInterface(schema, fine, buildGraphConnectivity(wired)(asNodeId('source'))))
        .map(item => [item.spec.id, item.kept])).toEqual([
        ['mode.passes', 'Not used while Mode is Fine. Its wire gives nothing.'],
      ])
    }
    expect(elabOutputsOf(elaborateInterface(schema, fine, taps('mode.passes')))
      .map(item => [item.spec.id, item.kept])).toEqual([
      ['mode.passes', 'Not used while Mode is Fine. Its wire gives nothing.'],
    ])
    expect(elabOutputsOf(elaborateInterface(schema, fine, connectedInputs('mode.passes')))).toEqual([])
    // Chosen again, it is an ordinary row; with no wire, it is not drawn.
    expect(shown(schema, { ...node, dynamic: { mode: { selected: 'fine' } } }, taps('mode.passes')).map(([id, kept]) => [id, kept]))
      .toEqual([['mode', undefined], ['mode.detail', undefined], ['mode.passes', undefined]])
    expect(shown(schema, node, taps()).map(([id]) => id)).toEqual(['mode', 'mode.steps'])
    // The run's view has no kept rows.
    expect(elabInputsOf(elaborateInterface(schema, node as never, connectedInputs('mode.passes'), { promoteGhosts: false }))
      .some((input) => input.kept !== undefined)).toBe(false)
  })

  it('keeps a wired row of another type under its type-led pin', () => {
    const schema = schemaOf([{
      kind: 'typeChoice', id: 'model', displayName: 'Model', required: false, rows: [],
      variants: [
        { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [intInput('width')] },
        { key: 'latent', type: { kind: 'concrete', name: 'LATENT' }, rows: [intInput('scale')] },
      ],
    }])
    const node = { values: {}, dynamic: { model: { selected: 'image' } } }
    expect(shown(schema, node, { ...taps('model.scale'), isInputConnected: (port) => port === 'model' })).toEqual([
      ['model', undefined, true],
      ['model.width', undefined, true],
    ])
    expect(shown(schema, node, { ...taps(), isInputConnected: (port) => port === 'model' || port === 'model.scale' })).toEqual([
      ['model', undefined, true],
      ['model.width', undefined, true],
      ['model.scale', 'Not used while Model is image. Its wire gives nothing.', false],
    ])
    expect(shown(schema, node, taps('model.width', 'model.scale'))).toEqual([
      ['model', undefined, true],
      ['model.width', undefined, true],
    ])
  })

  it('draws no member the group does not store, even with a wire on its field', () => {
    const schema = schemaOf([{
      kind: 'group', id: 'items', displayName: 'Items', member: [intInput('amount'), intInput('weight')],
      keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, grows: 'button', minMembers: 0, maxMembers: 8,
    }])
    const node = { values: {}, dynamic: { items: { members: ['item0', 'item2'], seq: 3 } } }
    expect(shown(schema, node, taps('items.item1.weight'))).toEqual([
      ['items.item0.amount', undefined, true],
      ['items.item0.weight', undefined, true],
      ['items.item2.amount', undefined, true],
      ['items.item2.weight', undefined, true],
    ])
    expect(inGoneMember(elaborateInterface(schema, node as never, taps('items.item1.weight')), 'items.item1.weight')).toBe(true)
    expect(inGoneMember(elaborateInterface(schema, node as never, taps()), 'items.item2.weight')).toBe(false)
    // The spare offered under the same key is not a member the node has.
    const valued = schemaOf([{
      kind: 'group', id: 'weights', value: intInput('weight', { optional: true }),
      keys: { kind: 'numbered', prefix: 'weight', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 8,
    }])
    const spare = elaborateInterface(valued, { values: { 'weights.weight0': 2 }, dynamic: { weights: { members: ['weight0'] } } } as never, taps('weights.weight1'))
    expect(elabInputsOf(spare).map((input) => input.address.port)).toEqual(['weights.weight0', 'weights.weight1'])
    expect(inGoneMember(spare, 'weights.weight1')).toBe(true)
    expect(inGoneMember(spare, 'weights.weight0')).toBe(false)
  })
})

describe('a conditional output estimate', () => {
  it('keeps what the output represents only while its condition is known true', () => {
    const boxes = schemaOf([
      socketInput('incoming', 'REGION', { optional: true }),
      { kind: 'input', id: 'keep', type: { kind: 'concrete', name: 'BOOLEAN' }, optional: false,
        widget: { widgetType: 'BOOLEAN', options: {}, default: false } },
      output('regions', 'REGION', { represents: { input: 'drawn', rendition: 'regions',
        when: { formula: 'not linked(incoming) or keep' } } }),
    ])
    const held = (values: Record<string, boolean>, ...wired: string[]) =>
      elabOutputsOf(elaborateInterface(boxes, { values }, connectedInputs(...wired)))[0]!.spec.represents
    expect(held({})).toEqual({ input: 'drawn', rendition: 'regions' })
    expect(held({ keep: false }, 'incoming')).toBeUndefined()
    expect(held({ keep: true }, 'incoming')).toEqual({ input: 'drawn', rendition: 'regions' })
  })
})

it('reuses unchanged interfaces without retaining stale file facts or uncloneable lazy values', () => {
  const schema = schemaOf([
    socketInput('file', 'ASSET'),
    intInput('width', { automatic: { formula: 'width(file)' } }),
    socketInput('unfilled', 'INT'),
    socketInput('other', 'ASSET'),
    output('image', 'IMAGE', { mirror: { formula: 'width' } }),
  ])
  const file = { digest: `blake3:${'a'.repeat(64)}`, name: 'image.png', size: 12, mediaType: 'image/png', virtualPath: '' }
  const other = { ...file, digest: `blake3:${'b'.repeat(64)}` }
  const node = { id: asNodeId('node'), type: schema.type, values: { file, other } }
  const graph: GraphDef = { id: asGraphDefId('graph'), name: 'Graph', nodes: { node }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 }
  const document: WorkflowDocument = { format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('memory'),
    root: graph.id, graphs: { graph }, view: { graphs: {} } }
  const memory = new ElaborationMemory()
  const read = (width = 31, otherWidth = 77) => {
    const formulaContexts = new Map<string, FormulaContext>()
    const result = elaborateInterface(schema, node, connectedInputs('unfilled'), {
      fileFacts: (digest) => ({ width: digest === other.digest ? otherWidth : width }), formulaContexts,
    })
    return { result, context: formulaContexts.get('')! }
  }
  try {
    memory.activate(document)
    const before = read()
    expect(elabInputsOf(before.result)[1]!.automatic?.value).toBe(31)
    expect(elabInputsOf(read().result)[1]!.automatic?.value).toBe(31)
    expect(elabInputsOf(structuredClone(before.result))[1]!.automatic?.value).toBe(31)
    expect(before.context.values.values?.get('unfilled')).toBe(UNKNOWN)
    const changedLateFact = read(31, 91)
    expect(changedLateFact.context.values.facts?.get('width(other)')).toBe(91n)
    expect(before.context.values.facts?.get('width(other)')).toBe(77n)
    expect(read(31, 91).context.values.facts?.get('width(other)')).toBe(91n)
    const after = read(47)
    expect(elabInputsOf(after.result)[1]!.automatic?.value).toBe(47)
    expect(after.context.values.facts?.get('width(file)')).toBe(47n)
    expect(before.context.values.facts?.get('width(file)')).toBe(31n)
    expect(elabInputsOf(read(47).result)[1]!.automatic?.value).toBe(47)
    const projected = elaborateInterface(schema, { ...node, values: { ...node.values, file: other } }, connectedInputs('unfilled'), {
      fileFacts: (digest) => ({ width: digest === other.digest ? 91 : 47 }), formulaContexts: new Map(),
    })
    expect(elabInputsOf(projected)[1]!.automatic?.value).toBe(91)
    memory.activate(document)
    expect(elabInputsOf(read(47).result)[1]!.automatic?.value).toBe(47)
    expect(elabInputsOf(projected)[1]!.automatic?.value).toBe(91)
    memory.release(document.lineage)
    memory.activate(document)
    expect(elabInputsOf(read().result)[1]!.automatic?.value).toBe(31)
    const declared = schemaOf([intInput('value')])
    const resolved = schemaOf([intInput('value', { widget: { widgetType: 'INT', options: { min: 2 }, default: 2 } })])
    memory.activate(document, new Map([[declared.type, declared]]))
    const widget = (definition: NodeSchema) => elabInputsOf(elaborateInterface(definition, node, EMPTY_CONNECTIVITY))[0]!.spec.widget
    expect(widget(declared)?.default).toBe(0)
    expect(widget(resolved)?.default).toBe(2)
    const hits = memory.counts.hits
    for (let edit = 0; edit < 25; edit++) {
      memory.activate(document, new Map([[declared.type, declared]]))
      expect(widget(declared)?.default).toBe(0)
      expect(widget(structuredClone(resolved))?.default).toBe(2)
    }
    expect(memory.counts.hits - hits).toBe(50)
    const replacement = schemaOf([intInput('value', { widget: { widgetType: 'INT', options: {}, default: 7 } })])
    memory.activate(document, new Map([[replacement.type, replacement]]))
    expect(widget(replacement)?.default).toBe(7)
    expect(widget(resolved)?.default).toBe(2)

    // Shared subgraph declarations must not be walked once per path to a leaf.
    let reads = 0
    const shared = () => {
      let branch: object = { get value() { reads++; return 1 } }
      for (let depth = 0; depth < 12; depth++) branch = { left: branch, right: branch }
      return branch
    }
    const tree = shared()
    const first = { ...declared, left: tree, right: tree }
    const otherTree = shared()
    const equal = { ...declared, left: otherTree, right: otherTree }
    expect(memory.canonicalSubgraphSchema(first)).toBe(first)
    expect(memory.canonicalSubgraphSchema(equal)).toBe(first)
    expect(reads).toBeLessThan(10)
    const different = { ...equal, right: { value: 2 } }
    expect(memory.canonicalSubgraphSchema(different)).toBe(different)

    // A changed declaration can still produce the same interface. Comparing
    // the retained results must also visit each shared branch only once.
    for (const [displayName, options] of [['First', tree], ['Second', otherTree]] as const) {
      const schema = { ...schemaOf([intInput('value', { widget: { widgetType: 'INT', options: { ...options }, default: 9 } })]), displayName }
      memory.activate(document, new Map([[schema.type, schema]]))
      expect(widget(schema)?.default).toBe(9)
    }
    expect(reads).toBeLessThan(20)
  } finally {
    memory.dispose()
  }
  const compared = new ElaborationMemory(true)
  try {
    compared.activate(document)
    const lookupSchema = schemaOf([
      intInput('looked', { automatic: { lookup: 'size', args: [] } }),
      intInput('dependent', { automatic: { formula: 'looked + 1' } }),
    ])
    const lookup = () => elaborateInterface(lookupSchema, node, EMPTY_CONNECTIVITY, { lookupAnswers: () => ({ state: 'ready', answer: 5 }) })
    lookup()
    expect(elabInputsOf(lookup())[1]!.automatic?.value).toBe(6)
  } finally {
    compared.dispose()
  }
})
