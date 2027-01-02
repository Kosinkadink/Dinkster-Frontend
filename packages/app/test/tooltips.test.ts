import { afterEach, describe, expect, it, vi } from 'vitest'
import { asGraphDefId, asLinkId, asNodeId, asPortId, documentResolver, loadDocument, solveGraphTypes, typeDisplayNamesForCatalog, type GraphDef, type NodeSchema, type TypeExpr, builtInWidgetLooks } from '@dinkster/core'
import { buildScene, defaultTokens } from '@dinkster/canvas'
import { renamedNodeHeaderOriginalTitle, resolveCanvasTooltip, TooltipController } from '../src/tooltips.js'
import '../src/locale.js'
import { measureNumbers } from '../../canvas/test/number-row.js'

afterEach(() => vi.useRealTimers())

describe('TooltipController', () => {
  it('honors delay and provider priority', () => {
    vi.useFakeTimers()
    const controller = new TooltipController(() => 500)
    controller.register({ id: 'first', resolve: () => ({ lines: ['first'] }) })
    controller.register({ id: 'second', resolve: () => ({ lines: ['second'] }) })
    controller.show({}, { x: 1, y: 2 })
    vi.advanceTimersByTime(499)
    expect(controller.visible).toBeUndefined()
    vi.advanceTimersByTime(1)
    expect(controller.visible?.lines).toEqual(['first'])
  })

  it('shows Alt detail instantly and reverts to basic on release', () => {
    vi.useFakeTimers()
    const controller = new TooltipController()
    controller.register({ id: 'p', resolve: (_target, opts) => ({ lines: ['basic'], ...(opts.detailed ? { detail: ['detail'] } : {}) }) })
    controller.show({}, { x: 1, y: 2 }, true)
    expect(controller.visible?.detail).toEqual(['detail'])
    controller.setDetailed(false)
    expect(controller.visible?.detail).toBeUndefined()
  })

  it('supports an immediate renamed-header show without changing normal delay', () => {
    vi.useFakeTimers()
    const controller = new TooltipController(() => 500)
    controller.register({ id: 'p', resolve: (target) => ({ lines: [(target as { name: string }).name] }) })
    controller.show({ name: 'normal' }, { x: 0, y: 0 })
    expect(controller.visible).toBeUndefined()
    controller.show({ name: 'renamed' }, { x: 0, y: 0 }, false, true)
    expect(controller.visible?.lines).toEqual(['renamed'])
  })

  it('hideMatching hides only a matching visible tooltip', () => {
    const controller = new TooltipController(() => 0)
    controller.register({ id: 'p', resolve: (target) => ({ lines: [(target as { kind: string }).kind] }) })
    controller.show({ kind: 'dom' }, { x: 0, y: 0 }, true)
    controller.hideMatching((target) => (target as { kind?: string }).kind !== 'dom')
    expect(controller.visible?.lines).toEqual(['dom'])
    controller.show({ kind: 'pin' }, { x: 0, y: 0 }, true)
    controller.hideMatching((target) => (target as { kind?: string }).kind !== 'dom')
    expect(controller.visible).toBeUndefined()
  })

  it('keeps a canvas tooltip visible when a sibling owner invalidates its scene', () => {
    const controller = new TooltipController(() => 0)
    const focused = Symbol('focused')
    const sibling = Symbol('sibling')
    controller.register({ id: 'p', resolve: (target) => ({ lines: [(target as { kind: string }).kind] }) })
    controller.show({ kind: 'pin' }, { x: 0, y: 0 }, true, false, focused)

    controller.hideMatching((target) => (target as { kind?: string }).kind !== 'dom', sibling)
    expect(controller.visible?.lines).toEqual(['pin'])

    controller.hideMatching((target) => (target as { kind?: string }).kind !== 'dom', focused)
    expect(controller.visible).toBeUndefined()
  })

  it('refreshes only the matching visible owned target without reopening a dismissed tooltip', () => {
    vi.useFakeTimers()
    const controller = new TooltipController()
    const owner = Symbol('canvas')
    const oldTarget = { value: 512 }
    const currentTarget = { value: 1024 }
    controller.register({ id: 'value', resolve: (target, opts) => ({
      lines: [String((target as { value: number }).value)],
      ...(opts.detailed ? { detail: ['detail'] } : {}),
    }) })
    controller.show(oldTarget, { x: 13, y: 29 }, true, true, owner)
    controller.refreshTarget(oldTarget, currentTarget, Symbol('other canvas'))
    controller.refreshTarget({ value: 512 }, currentTarget, owner)
    expect(controller.visible?.lines).toEqual(['512'])
    controller.refreshTarget(oldTarget, currentTarget, owner)
    expect(controller.visible).toEqual({ lines: ['1024'], detail: ['detail'], x: 13, y: 29, detailed: true })
    controller.show({ value: 99 }, { x: 1, y: 2 }, false, false, owner)
    controller.refreshTarget(currentTarget, { value: 2048 }, owner)
    expect(controller.visible?.lines).toEqual(['1024'])
    vi.advanceTimersByTime(500)
    expect(controller.visible?.lines).toEqual(['99'])
    controller.hide()
    controller.refreshTarget(currentTarget, { value: 2048 }, owner)
    expect(controller.visible).toBeUndefined()
  })
})

describe('canvas tooltip provider', () => {
  it('summarizes regions without implicit fields or redundant single-frame wording', () => {
    const hover = (region_count: number, region_frames: number, region_fields: string[]) =>
      resolveCanvasTooltip({ kind: 'link', hit: { link: {} }, regionMetadata: { region_count, region_frames, region_fields } }, { detailed: false })
    expect(hover(3, 2, ['id', 'label', 'reviewed', 'score'])?.lines).toEqual([
      '3 regions across 2 frames', 'Fields: id, label, reviewed, score',
    ])
    expect(hover(3, 1, ['label'])?.lines).toEqual(['3 regions', 'Fields: label'])
    expect(hover(0, 2, [])?.lines).toEqual(['0 regions across 2 frames'])
    expect(hover(2, 1, [])?.lines).toEqual(['2 regions'])
  })

  const node = { node: { type: 'Sampler', values: { steps: 20 } }, layout: { title: 'Sampler' } }
  const schema = {
    type: 'Sampler', displayName: 'Sampler', category: 'test', source: 'v3', isOutputNode: false,
    description: 'Samples a latent image.', pack: 'sampling-pack',
    body: [
      { kind: 'input', id: 'model', type: { kind: 'concrete', name: 'MODEL' }, optional: false, tooltip: 'Model used for sampling.' },
      { kind: 'input', id: 'steps', type: { kind: 'concrete', name: 'INT' }, optional: false, tooltip: 'Number of sampling steps.\n\nAdditional sampling details.',
        widget: { widgetType: 'INT', options: {} } },
    ],
  }
  const context = { resolveSchema: () => schema, resolvePack: () => ({ displayName: 'Sampling Pack' }) }

  it('reads the original multiline note without adding an editable field label', () => {
    const text = 'Result: 512 x 768, 128 images\nfrom the selected batch'
    expect(resolveCanvasTooltip({ kind: 'note', row: { text } }, { detailed: false })).toEqual({ lines: [text] })
    expect(resolveCanvasTooltip({ kind: 'note', row: { text: '' } }, { detailed: false })).toBeUndefined()
    const lookup = { tone: 'warning', text: 'Could not load note' }
    expect(resolveCanvasTooltip({ kind: 'note', row: { text: 'Counting...', unknown: true, lookup } }, { detailed: false }))
      .toEqual({ lines: ['Could not load note'] })
    expect(resolveCanvasTooltip({ kind: 'note', row: { text: '17 choices', lookup } }, { detailed: false }))
      .toEqual({ lines: ['17 choices'] })
    expect(resolveCanvasTooltip({ kind: 'lookupRetry' }, { detailed: false })).toEqual({ lines: ['Retry'] })
  })

  it('shows toolbox labels and disabled reasons', () => {
    const enabled = { kind: 'toolbox', button: { button: { label: 'Execute up to' } } }
    const disabled = {
      kind: 'toolbox',
      button: { button: { label: 'Execute from onwards', reason: 'no output node is downstream of the selection' } },
    }
    expect(resolveCanvasTooltip(enabled, { detailed: false })?.lines).toEqual(['Execute up to'])
    expect(resolveCanvasTooltip(disabled, { detailed: false })?.lines).toEqual([
      'Execute from onwards',
      'no output node is downstream of the selection',
    ])
  })

  it('adds the input doc string to detailed pin content', () => {
    const target = { kind: 'pin', hit: { node, direction: 'in', portId: 'model', pin: { label: 'model' }, type: { kind: 'concrete', name: 'MODEL' } } }
    expect(resolveCanvasTooltip(target, { detailed: true }, context)?.detail).toEqual(['Model used for sampling.'])
    for (const side of ['inputs', 'outputs']) {
      const direction = side === 'inputs' ? 'out' : 'in'
      const slot = { portId: 'model', label: 'The whole boundary name', type: target.hit.type }
      const boundary = { kind: 'boundary-pin', hit: { item: 'model', direction, type: slot.type,
        bnode: { side, layout: { pins: [{ portId: 'model' }], rows: [{ kind: 'ports', [direction === 'in' ? 'input' : 'output']: slot }] } } } }
      const ordinary = { ...target, hit: { ...target.hit, direction: side === 'inputs' ? 'in' : 'out', pin: { label: slot.label } } }
      expect(resolveCanvasTooltip(boundary, { detailed: false }))
        .toEqual(resolveCanvasTooltip(ordinary, { detailed: false }))
    }
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'field-pin-help', root: 'root',
      graphs: { root: { id: 'root', name: 'Body', nextOrdinal: 1,
        nodes: { sample: { id: 'sample', type: 'Sampler', values: {} } }, links: {}, nets: {}, reroutes: {},
        boundary: { body: [{ kind: 'input', id: 'count', displayName: 'Iteration count', promoted: true,
          binds: { kind: 'port', node: 'sample', port: 'steps' } }] } } }, view: { graphs: {} } }).document!
    const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document,
      (type) => type === 'Sampler' ? schema as NodeSchema : undefined), tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const panel = scene.boundaryNodes.find((panel) => panel.side === 'inputs')!
    const fieldPin = panel.layout.pins.find((pin) => pin.portId === 'count')!
    expect(resolveCanvasTooltip({ kind: 'boundary-pin', hit: { item: 'count', direction: 'out', type: fieldPin.type,
      bnode: panel } }, { detailed: false })).toMatchObject({ title: 'Iteration count', lines: ['INT'] })
  })

  it('names the owning pack only in pin provenance, never from storage or an unowned name', () => {
    const typeDisplayNames = typeDisplayNamesForCatalog(new Map([['seg-pack.SEGS', 'seg-pack'], ['SEGS', null]]), new Set(['seg-pack']))
    const type = { kind: 'list', element: { kind: 'concrete', name: 'seg-pack.SEGS' } }
    const target = { kind: 'pin', hit: { node, direction: 'in', portId: 'model', pin: { label: 'model' }, type } }
    expect(resolveCanvasTooltip(target, { detailed: false }, { ...context, typeDisplayNames }))
      .toMatchObject({ lines: ['list<SEGS>'], lineDetails: { 0: 'From seg-pack' } })
    expect(resolveCanvasTooltip({ kind: 'reroute', hit: { reroute: { typeName: 'seg-pack.SEGS' } } },
      { detailed: false }, { typeDisplayNames })).toEqual({ title: 'Reroute', lines: ['SEGS'] })
    expect(resolveCanvasTooltip({ kind: 'reroute', hit: { reroute: { typeName: 'unowned.Value' } } },
      { detailed: false }, { typeDisplayNames })).toEqual({ title: 'Reroute', lines: ['unowned.Value'] })
    expect(resolveCanvasTooltip({ ...target, hit: { ...target.hit, type: { kind: 'concrete', name: 'SEGS' } } },
      { detailed: false }, { ...context, typeDisplayNames })?.lineDetails).toBeUndefined()
  })

  it('keeps unambiguous constrained pin provenance before and after a refused connection', () => {
    const typeDisplayNames = typeDisplayNamesForCatalog(new Map([
      ['seg-pack.SEGS', 'seg-pack'], ['other-pack.SEGS', 'other-pack'], ['SEGS', null],
    ]), new Set(['seg-pack', 'other-pack']))
    const atom = (name: string): TypeExpr => ({ kind: 'concrete', name })
    const variable = (...allowedTypes: TypeExpr[]): TypeExpr => ({ kind: 'variable', templateId: 'T', allowedTypes })
    for (const [declared, sourceType, owner] of [
      [variable(atom('seg-pack.SEGS')), atom('other-pack.SEGS'), 'seg-pack'],
      [{ kind: 'list', element: variable(atom('seg-pack.SEGS')) }, { kind: 'list', element: atom('other-pack.SEGS') }, 'seg-pack'],
      [variable(atom('seg-pack.SEGS'), atom('other-pack.SEGS')), atom('unrelated.VALUE'), undefined],
      [variable(atom('SEGS')), atom('other-pack.SEGS'), undefined],
    ] as const) {
      const schemas: Record<string, NodeSchema> = {
        Consumer: { type: 'Consumer', displayName: 'Consumer', category: 'test', source: 'v3', isOutputNode: false,
          body: [{ kind: 'input', id: 'value', optional: false, type: declared }] },
        Producer: { type: 'Producer', displayName: 'Producer', category: 'test', source: 'v3', isOutputNode: false,
          body: [{ kind: 'output', id: 'out', type: sourceType }] },
      }
      const resolve = Object.assign((type: string) => schemas[type], { typeDisplayNames })
      for (const connected of [false, true]) {
        const graph: GraphDef = { id: asGraphDefId('g'), name: 'Constraints', nextOrdinal: 3, nodes: {
          c: { id: asNodeId('c'), type: 'Consumer', values: {} }, p: { id: asNodeId('p'), type: 'Producer', values: {} },
        }, links: connected ? { wire: { id: asLinkId('wire'), from: { node: asNodeId('p'), port: asPortId('out') },
          to: { node: asNodeId('c'), port: asPortId('value') } } } : {}, nets: {}, reroutes: {} }
        const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'constraints', root: 'g', graphs: { g: graph }, view: { graphs: {} } })
        const scene = buildScene({ document: loaded.document!, graphId: 'g', resolve, tokens: defaultTokens,
          measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
        expect(scene.diagnostics).toHaveLength(connected ? 1 : 0)
        const consumer = scene.nodes.find((item) => item.node.id === 'c')!
        const pin = consumer.layout.pins.find((item) => item.portId === 'value')!
        const tooltip = resolveCanvasTooltip({ kind: 'pin', hit: { node: consumer, direction: 'in', portId: 'value', pin, type: pin.type } },
          { detailed: false }, { typeDisplayNames, resolveSchema: resolve })
        expect(tooltip?.lineDetails?.[0]).toBe(owner === undefined ? undefined : `From ${owner}`)
      }
    }
  })

  it('identifies maybe-absent outputs before they are connected', () => {
    const target = {
      kind: 'pin',
      hit: {
        node,
        direction: 'out',
        portId: 'result',
        pin: { label: 'result', maybeAbsent: true },
        type: { kind: 'concrete', name: 'FLOAT' },
      },
    }
    expect(resolveCanvasTooltip(target, { detailed: false }, context)?.lines).toEqual([
      'FLOAT',
      'May give nothing.',
    ])
  })

  it('distinguishes a picker accepting named choices from its selected value and the loaded output', () => {
    const type = { kind: 'union', names: ['COMBO', 'ASSET'] }
    const row = { kind: 'widget', inputId: 'source', label: 'Decoder', spec: { selection: true } }
    const hit = { node: { ...node, layout: { rows: [row] } }, type, pin: { label: row.label, widgetBacked: true } }
    const hover = (target: unknown) => resolveCanvasTooltip(target, { detailed: false })
    expect(hover({ kind: 'pin', hit: { ...hit, direction: 'in', portId: 'source' } })).toEqual({
      title: 'Decoder input: file or named choice', lines: ['COMBO or ASSET'],
    })
    expect(hover({ kind: 'widgetTap', hit: { ...hit, input: 'source' } })).toEqual({
      title: 'Decoder picker: selected file or named choice', lines: ['COMBO or ASSET'],
    })
    expect(hover({ kind: 'pin', hit: { ...hit, direction: 'out', portId: 'VAE', pin: { label: 'vae' }, type: { kind: 'concrete', name: 'VAE' } } }))
      .toEqual({ title: 'vae', lines: ['VAE'] })
  })

  it('renders a widget tap hover target as an output tooltip with its widget label and input-id fallback', () => {
    const target = {
      kind: 'widgetTap',
      hit: {
        node: {
          ...node,
          layout: {
            ...node.layout,
            rows: [{ kind: 'widget', inputId: 'steps', label: 'Steps value' }],
          },
        },
        input: 'steps',
        pin: { portId: 'steps', address: { port: 'steps' }, widgetTap: true },
        type: { kind: 'concrete', name: 'core.integer' },
      },
    }
    expect(resolveCanvasTooltip(target, { detailed: false })).toEqual({
      title: 'Steps value',
      lines: ['core.integer'],
    })
    expect(resolveCanvasTooltip({
      ...target,
      hit: { ...target.hit, input: 'missing' },
    }, { detailed: false })).toMatchObject({ title: 'missing' })
  })

  it('warned pin shows its diagnostic messages one per line', () => {
    const target = {
      kind: 'pin',
      hit: { node, direction: 'in', portId: 'model', pin: { label: 'model' }, type: { kind: 'concrete', name: 'MODEL' } },
      diagnostics: [
        { severity: 'warning', message: 'specialization is stale' },
        { severity: 'error', message: 'types do not match' },
      ],
    }
    expect(resolveCanvasTooltip(target, { detailed: false }, context)?.lines).toEqual([
      'MODEL',
      'specialization is stale',
      'types do not match',
    ])
  })

  it('explains only author-set nondefault behavior when an input gets nothing', () => {
    for (const [optional, onAbsent, sentence] of [
      [false, undefined, undefined], [true, undefined, undefined],
      [false, 'skip', undefined], [true, 'omit', undefined],
      [true, 'skip', 'If this gets nothing, the node does not run and its outputs give nothing.'],
      [false, 'omit', 'If this gets nothing, the node runs as if nothing were wired here.'],
      [false, 'accept', 'If this gets nothing, the node still runs.'],
      [true, 'fail', 'If this gets nothing, the run stops with an error.'],
    ] as const) {
      const inputSchema = { ...schema, body: [{ kind: 'input', id: 'value', optional,
        type: { kind: 'concrete', name: 'INT' }, ...(onAbsent === undefined ? {} : { onAbsent }) }] }
      const target = { kind: 'pin', hit: { node, direction: 'in', portId: 'value', pin: {}, type: { kind: 'concrete', name: 'INT' } } }
      expect(resolveCanvasTooltip(target, { detailed: false }, { resolveSchema: () => inputSchema })?.lines)
        .toEqual(['INT', ...(sentence === undefined ? [] : [sentence])])
    }
  })

  it('explains unresolved and inferred match-type pins', () => {
    const unresolved = {
      kind: 'pin',
      hit: {
        node,
        direction: 'in',
        portId: 'item',
        pin: { matchVariable: 'T' },
        type: { kind: 'variable', templateId: 'T' },
      },
    }
    expect(resolveCanvasTooltip(unresolved, { detailed: false }, context)?.lines).toEqual([
      'Any type',
      'Takes the same type as the inputs and outputs it is tied to on this node.',
    ])

    const inferred = {
      ...unresolved,
      hit: {
        ...unresolved.hit,
        pin: { matchVariable: 'T', inferred: true },
        type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } },
      },
    }
    expect(resolveCanvasTooltip(inferred, { detailed: false }, context)?.lines).toEqual([
      'Currently list<IMAGE>.',
      'Takes the same type as the inputs and outputs it is tied to on this node.',
    ])
  })

  it('shows every constraint before and after a match type resolves', () => {
    const unresolved = {
      kind: 'pin',
      hit: {
        node,
        direction: 'out',
        portId: 'value',
        pin: {
          matchVariable: 'T',
          matchConstraint: {
            kind: 'variable',
            templateId: 'T',
            allowedTypes: [
              { kind: 'concrete', name: 'IMAGE' },
              { kind: 'concrete', name: 'MASK' },
            ],
          },
        },
        type: {
          kind: 'variable',
          templateId: 'T',
          allowedTypes: [
            { kind: 'concrete', name: 'IMAGE' },
            { kind: 'concrete', name: 'MASK' },
          ],
        },
      },
    }
    expect(resolveCanvasTooltip(unresolved, { detailed: false }, context)?.lines).toEqual([
      'Can be IMAGE or MASK.',
      'Takes the same type as the inputs and outputs it is tied to on this node.',
    ])
    expect(resolveCanvasTooltip({
      ...unresolved,
      hit: { ...unresolved.hit, pin: { ...unresolved.hit.pin, inferred: true }, type: { kind: 'concrete', name: 'IMAGE' } },
    }, { detailed: false }, context)?.lines).toEqual([
      'Currently IMAGE. Can be IMAGE or MASK.',
      'Takes the same type as the inputs and outputs it is tied to on this node.',
    ])
    expect(resolveCanvasTooltip({ ...unresolved, hit: { ...unresolved.hit, pin: {},
      type: { kind: 'union', names: ['INT', 'FLOAT', 'STRING'] } } }, { detailed: false }, context)?.lines)
      .toEqual(['INT, FLOAT or STRING'])
  })

  it('list wire help distinguishes known, estimated and unknown counts without reading values', () => {
    const read = (facts: object) => resolveCanvasTooltip({ kind: 'link', hit: { link: {
      fromType: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } }, ...facts,
      get value() { throw new Error('Value access is forbidden') },
    } } }, { detailed: false })?.lines
    expect(read({ listCount: 0 })).toEqual(['list of 0 images'])
    expect(read({ listCount: 1 })).toEqual(['list of 1 image'])
    expect(read({ listCount: 4 })).toEqual(['list of 4 images'])
    expect(read({})).toEqual(['list of images, count unknown'])
    expect(read({ listCountFact: { kind: 'estimate', count: 3, sources: ['asset'] } }))
      .toEqual(['list of 3 images (estimate from asset facts)'])
    expect(read({ listCountFact: { kind: 'estimate', count: 7, sources: ['last-run'] } }))
      .toEqual(['list of 7 images (estimate from last run)'])
  })

  it('record wire hover lists declared field names and types without reading values', () => {
    const record = { kind: 'record', name: 'pack.settings', displayName: 'Settings', fields: [
      { id: 'stable-seed', name: 'noise', type: { kind: 'concrete', name: 'INT' }, optional: false },
      { id: 'stable-images', name: 'images', type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } }, optional: true },
      { id: 'stable-inner', name: 'details', type: { kind: 'record', name: 'Details', fields: [] }, optional: false },
      { id: 'stable-segments', name: 'segments', type: { kind: 'concrete', name: 'seg-pack.SEGS' }, optional: false },
      { id: 'stable-others', name: 'others', type: { kind: 'list', element: { kind: 'concrete', name: 'other-pack.SEGS' } }, optional: false },
    ] }
    const link = { fromType: record, toType: { kind: 'wildcard' }, get value() { throw new Error('Value access is forbidden') } }
    expect(resolveCanvasTooltip({ kind: 'link', hit: { link } }, { detailed: false })).toEqual({
      title: 'Settings record', lines: ['noise: INT', 'images: list<IMAGE>', 'details: record', 'segments: seg-pack.SEGS', 'others: list<other-pack.SEGS>'],
    })
    const typeDisplayNames = typeDisplayNamesForCatalog(new Map([
      ['seg-pack.SEGS', 'seg-pack'], ['other-pack.SEGS', 'other-pack'],
    ]), new Set(['seg-pack', 'other-pack']))
    expect(resolveCanvasTooltip({ kind: 'link', hit: { link } }, { detailed: false }, { typeDisplayNames })).toEqual({
      title: 'Settings record',
      lines: ['noise: INT', 'images: list<IMAGE>', 'details: record', 'segments: SEGS', 'others: list<SEGS>'],
      lineEnds: { 3: 'seg-pack', 4: 'other-pack' },
    })
    expect(resolveCanvasTooltip({ kind: 'link', hit: { link: {
      fromType: record, mismatch: true, diagnostics: [{ severity: 'warning', message: 'Field noise must be STRING, got INT' }],
    } } }, { detailed: false })).toEqual({
      title: 'Type mismatch', lines: ['Field noise must be STRING, got INT', 'Settings record'],
    })
    expect(resolveCanvasTooltip({ kind: 'link', hit: { link: { fromType: { kind: 'concrete', name: 'INT' } } } }, { detailed: false })?.lines).toEqual(['whole number'])
  })

  it('mismatch link hover shows every retained solver diagnostic', () => {
    const target = {
      kind: 'link',
      hit: {
        link: {
          mismatch: true,
          fromType: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } },
          listCountFact: { kind: 'known', count: 4 },
          diagnostics: [
            { severity: 'warning', message: 'IMAGE cannot feed LATENT' },
            { severity: 'error', message: 'type variable has no solution' },
          ],
        },
      },
    }
    expect(resolveCanvasTooltip(target, { detailed: false })).toEqual({
      title: 'Type mismatch',
      lines: ['IMAGE cannot feed LATENT', 'type variable has no solution', 'list of 4 images'],
    })
  })

  it('names both owners in same-name refusal help without drawing stored IDs', () => {
    const schemas: Record<string, NodeSchema> = {
      Producer: { type: 'Producer', displayName: 'Producer', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'seg-pack.SEGS' } }] },
      Consumer: { type: 'Consumer', displayName: 'Consumer', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'in', optional: false, type: { kind: 'concrete', name: 'other-pack.SEGS' } }] },
    }
    const typeDisplayNames = typeDisplayNamesForCatalog(
      new Map([['seg-pack.SEGS', 'seg-pack'], ['other-pack.SEGS', 'other-pack']]), new Set(['seg-pack', 'other-pack']))
    const resolve = Object.assign((type: string) => schemas[type], { typeDisplayNames })
    const graph: GraphDef = { id: asGraphDefId('g0'), name: 'Mismatch', nextOrdinal: 3, nodes: {
      p: { id: asNodeId('p'), type: 'Producer', values: {} }, c: { id: asNodeId('c'), type: 'Consumer', values: {} },
    }, links: { wire: { id: asLinkId('wire'), from: { node: asNodeId('p'), port: asPortId('out') }, to: { node: asNodeId('c'), port: asPortId('in') } } }, nets: {}, reroutes: {} }
    const { diagnostics } = solveGraphTypes(graph, resolve)
    expect(diagnostics).toHaveLength(1)
    const warning = { severity: 'warning', message: 'Earlier warning' }
    const wire = resolveCanvasTooltip({ kind: 'link', hit: { link: { mismatch: true, fromType: { kind: 'concrete', name: 'seg-pack.SEGS' }, diagnostics: [warning, ...diagnostics] } } },
      { detailed: false }, { typeDisplayNames })
    expect(wire).toEqual({ title: 'Type mismatch', lines: ['Earlier warning', 'Consumer: Expected SEGS from other-pack; got SEGS from seg-pack.', 'SEGS'] })
    expect(diagnostics[0]?.accessibleDescription).toBe('other-pack.SEGS, seg-pack.SEGS')
    const pin = resolveCanvasTooltip({ kind: 'pin', hit: { node: { node: graph.nodes['c'] }, direction: 'in', portId: 'in',
      pin: { label: 'in' }, type: { kind: 'concrete', name: 'other-pack.SEGS' } }, diagnostics: [warning, ...diagnostics] },
      { detailed: false }, { typeDisplayNames, resolveSchema: resolve })
    expect(pin?.lines?.slice(-2)).toEqual(['Earlier warning', 'Consumer: Expected SEGS from other-pack; got SEGS from seg-pack.'])
    expect(pin?.lineDetails).toEqual({ 0: 'From other-pack' })
  })

  it('keeps the opening explanation after the value and reserves constraints and further paragraphs for Alt', () => {
    const target = { kind: 'widget', hit: { node, row: { inputId: 'steps', valueKey: 'steps', label: 'steps', spec: { options: { min: 1, max: 100, step: 1 } } } } }
    const basic = { title: 'steps', lines: ['Value: 20', 'Number of sampling steps.'] }
    expect(resolveCanvasTooltip(target, { detailed: false }, context)).toEqual(basic)
    expect(resolveCanvasTooltip(target, { detailed: true }, context)).toEqual({
      ...basic, detail: ['min: 1', 'max: 100', 'step: 1', 'Additional sampling details.'],
    })
  })

  it('explains why a numeric value was kept, without adding a note to ordinary values', () => {
    const target = { kind: 'widget', keptNumberNote: 'Kept until you change it.', hit: {
      node: { node: { type: 'Numbers', values: { amount: 14 } } },
      row: { inputId: 'amount', valueKey: 'amount', label: 'amount', spec: { widgetType: 'INT', options: { min: 0, max: 20, step: 4 } } },
    } }
    expect(resolveCanvasTooltip(target, { detailed: false })).toEqual({
      title: 'amount', lines: ['Value: 14'], note: 'Not a multiple of 4. Kept until you change it.',
    })
    expect(resolveCanvasTooltip({ ...target, keptNumberNote: undefined }, { detailed: false })?.lines).toEqual(['Value: 14'])
  })

  it('reads the whole automatic number instead of the declared default, while preserving a stored value', () => {
    const row = { inputId: 'fps', valueKey: 'fps', label: 'fps',
      spec: { widgetType: 'FLOAT', options: {}, default: 24 }, automatic: { value: 1234567, state: 'worked-out' } }
    for (const [values, expected] of [[{}, '1234567.0'], [{ fps: 99 }, '99.0']] as const) {
      const target = { kind: 'widget', hit: { node: { node: { type: 'Source', values } }, row } }
      expect(resolveCanvasTooltip(target, { detailed: false })?.lines).toEqual([`Value: ${expected}`])
    }
  })

  it('titles a row inside its member box with its full name, as for a kept row', () => {
    const row = { inputId: 'loras.lora0.name', valueKey: 'loras.lora0.name', label: 'name', name: 'lora 1 name', spec: { widgetType: 'STRING', options: {} } }
    const node = { node: { type: 'Stack', values: {} } }
    expect(resolveCanvasTooltip({ kind: 'widget', hit: { node, row } }, { detailed: false })?.title).toBe('lora 1 name')
    expect(resolveCanvasTooltip({ kind: 'widget', hit: { node, row: { ...row, kept: 'Kept for its wire.' } } }, { detailed: false })?.title).toBe('lora 1 name')
    expect(resolveCanvasTooltip({ kind: 'widget', hit: { node, row: { ...row, disabled: true } } }, { detailed: false })?.title).toBe('lora 1 name')
    for (const detailed of [false, true]) {
      expect(resolveCanvasTooltip({ kind: 'widget', hit: { node, row: { ...row, disabled: true, inert: true } } }, { detailed })).toBeUndefined()
    }
  })

  it('shows Save target naming help on its header but hides it under a wire', () => {
    const row = { inputId: 'target', valueKey: 'target', label: 'Target', viewId: 'core.saveTarget',
      spec: { widgetType: 'SAVE_TARGET', options: { suffix: '.png' } } }
    const target = { kind: 'widget', hit: { node: { node: { type: 'Save', values: { target: { prefix: 'ComfyUI' } } } }, row } }
    const help = 'A number and .png are added to the name. Use / for a sub-folder.'
    expect(resolveCanvasTooltip(target, { detailed: false })?.lines).toContain(help)
    expect(resolveCanvasTooltip({ ...target, connected: true }, { detailed: true })?.lines).not.toContain(help)
  })

  it('exposes the full stored value and the intrinsic default for clipped numeric rows', () => {
    const row = {
      inputId: 'seed', valueKey: 'seed', label: 'seed',
      spec: { widgetType: 'INT', options: { min: 0 } },
    }
    const unstored = { kind: 'widget', hit: { node: { node: { type: 'Sampler', values: {} } }, row } }
    expect(resolveCanvasTooltip(unstored, { detailed: false })?.lines).toEqual(['Value: 0'])
    const stored = {
      kind: 'widget',
      hit: { node: { node: { type: 'Sampler', values: { seed: 9007199254740991 } } }, row },
    }
    expect(resolveCanvasTooltip(stored, { detailed: false })?.lines)
      .toEqual(['Value: 9007199254740991'])
  })

  it.each([
    ['expected', 'From wire: 1.3'],
    ['estimate', 'Worked out before running: 1.3'],
    ['cached', 'From the last run: 1.3'],
    ['stale', 'From an earlier run, may have changed: 1.3'],
    ['unknown', 'Not known until it runs'],
    ['nothing', 'Nothing: the node this wire comes from was skipped'],
  ] as const)('names the %s connected display state and dormant stored value truthfully', (state, line) => {
    const row = {
      inputId: 'cfg', valueKey: 'cfg', label: 'cfg',
      spec: { widgetType: 'FLOAT', options: { step: 0.01 } },
    }
    const target = {
      kind: 'widget', connected: true,
      hit: { node: { node: { type: 'Sampler', values: { cfg: 8 } } }, row },
      companion: { value: 1.3, state },
    }
    expect(resolveCanvasTooltip(target, { detailed: false })?.lines).toEqual([
      line,
      'Stored (used when disconnected): 8.0',
    ])
  })

  it.each([
    ['FLOAT', {}, -11, 0, '-11.0', '0.0'],
    ['INT', {}, -11, 8, '-11', '8'],
    ['FLOAT', { precision: 0 }, -11, 0, '-11', '0'],
    ['FLOAT', { precision: 4 }, -1.234567, 8, '-1.2346', '8.0'],
    ['FLOAT', { unit: 'ms', unitSpace: true }, -11, 0, '-11.0 ms', '0.0 ms'],
  ])('uses the %s row formatting for arriving and stored numbers (%j)', (widgetType, options, arriving, stored, arrivingText, storedText) => {
    const row = { inputId: 'amount', valueKey: 'amount', label: 'amount', spec: { widgetType, options } }
    const target = {
      kind: 'widget', connected: true,
      hit: { node: { node: { type: 'Numbers', values: { amount: stored } } }, row },
      companion: { value: arriving, state: 'expected' },
    }
    expect(resolveCanvasTooltip(target, { detailed: false })?.lines).toEqual([
      `From wire: ${arrivingText}`,
      `Stored (used when disconnected): ${storedText}`,
    ])
  })

  it('adds schema description and source pack to detailed node-header content', () => {
    const target = { kind: 'header', hit: { node } }
    expect(resolveCanvasTooltip(target, { detailed: true }, context)?.detail).toEqual([
      'Samples a latent image.', 'Pack: Sampling Pack',
    ])
  })

  it('shows the original display name for a renamed node header', () => {
    const target = {
      kind: 'header',
      hit: { node: { ...node, node: { ...node.node, title: 'My Sampler' }, layout: { title: 'My Sampler' } } },
    }
    expect(resolveCanvasTooltip(target, { detailed: false }, context)).toEqual({ lines: ['Renamed from Sampler'] })
    expect(resolveCanvasTooltip({ ...target, titleCut: true }, { detailed: false }, context)).toEqual({
      title: 'My Sampler',
      lines: ['Renamed from Sampler'],
    })
    expect(renamedNodeHeaderOriginalTitle(target, context)).toBe('Sampler')
  })

  it('never shows the stored node type on a node header and repeats only a cut title', () => {
    const stored = { ...node, node: { ...node.node, type: 'dinkster.sampling.sampler' } }
    expect(resolveCanvasTooltip({ kind: 'header', hit: { node: stored } }, { detailed: false }, context)).toBeUndefined()
    expect(resolveCanvasTooltip({ kind: 'header', hit: { node: stored }, titleCut: true }, { detailed: false }, context))
      .toEqual({ title: 'Sampler', lines: [] })
  })

  it('says an unrecognized node is unknown without its stored type', () => {
    const unknown = {
      kind: 'header',
      hit: {
        node: {
          node: { type: 'Missing.Type', title: 'Custom' },
          layout: { title: 'Custom' },
          unrecognized: true,
          missingSchema: true,
        },
      },
    }
    expect(resolveCanvasTooltip(unknown, { detailed: false })).toEqual({ lines: ['Unknown node'] })
    expect(resolveCanvasTooltip(unknown, { detailed: true })?.detail).toBeUndefined()
  })

  it('uses a document-derived subgraph display name for equal and custom titles', () => {
    const subgraphContext = { resolveSchema: () => ({ displayName: 'Reusable Stage' }) }
    const subgraphNode = (title: string) => ({
      kind: 'header',
      hit: {
        node: {
          node: { type: '#sub1', title },
          layout: { title },
        },
      },
    })
    expect(renamedNodeHeaderOriginalTitle(subgraphNode('Reusable Stage'), subgraphContext)).toBeUndefined()
    expect(renamedNodeHeaderOriginalTitle(subgraphNode('Custom Stage'), subgraphContext)).toBe('Reusable Stage')
    expect(resolveCanvasTooltip(subgraphNode('Custom Stage'), { detailed: false }, subgraphContext)?.lines)
      .toEqual(['Renamed from Reusable Stage'])
  })

})
