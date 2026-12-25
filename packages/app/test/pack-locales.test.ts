import { asConnectionId, type NodeSchema } from '@dinkster/core'
import { describe, expect, it } from 'vitest'
import {
  decodePackLocaleCatalog,
  overlayPackLocales,
  preferredPackLocaleKeys,
} from '../src/pack-locales.js'

const schema: NodeSchema = {
  type: 'demo.paint',
  editorRole: 'demo.paint.editor',
  hostRole: { name: 'demo.paint.host', parts: { image: 'image' } },
  displayName: 'Paint',
  description: 'Base description',
  category: 'demo',
  source: 'v3',
  pack: 'demo-pack',
  isOutputNode: false,
  searchTerms: ['base-term'],
  validate: [
    { check: { formula: 'color == "red"' }, message: 'Choose red, not blue.', fixLabel: 'Use red',
      fix: [{ step: 'set', field: 'color', value: { value: 'red' } }] },
    { check: { formula: 'true' }, message: 'No translation.', fixLabel: 'Keep the declared label', fix: [] },
    { check: { formula: 'true' }, message: 'toString', fix: [] },
  ],
  body: [
    {
      kind: 'input',
      id: 'color',
      displayName: 'Color',
      tooltip: 'Base color help',
      type: { kind: 'concrete', name: 'STRING' },
      optional: false,
      widget: {
        widgetType: 'COMBO',
        options: { options: ['red', { value: 'blue', label: 'Base blue' }] },
        default: 'red',
      },
    },
    {
      kind: 'group',
      id: 'group',
      keys: { kind: 'numbered', prefix: 'item', start: 1, pad: 0 },
      grows: 'link',
      minMembers: 0,
      maxMembers: 3,
      value: {
        kind: 'input',
        id: 'caption',
        displayName: 'Caption',
        type: { kind: 'concrete', name: 'STRING' },
        optional: true,
      },
    },
    {
      kind: 'output',
      id: 'image',
      displayName: 'Image',
      type: { kind: 'concrete', name: 'IMAGE' },
    },
  ],
}

const registry = {
  connection: asConnectionId('native'),
  hash: 'RAW-schema-hash',
  schemas: new Map([[schema.type, schema]]),
  diagnostics: [],
  resolve: (type: string) => type === schema.type || type === 'legacy.paint' ? schema : undefined,
  packs: new Map([['demo-pack', {
    displayName: 'Demo Pack',
    blueprints: [{ id: 'starter', name: 'Starter', description: 'Base blueprint', digest: 'sha256:raw' }],
  }]]),
}

describe('pack locale catalogs', () => {
  it('strictly decodes the closed catalog vocabulary', () => {
    const catalog = decodePackLocaleCatalog({
      nodes: { 'demo.paint': {
        displayName: 'Malen',
        inputs: { color: { displayName: 'Farbe', doc: 'RAW port help' } },
        combos: { color: { red: 'Rot' } },
      } },
      blueprints: { starter: { name: 'Start' } },
      guides: { basics: { title: 'Grundlagen' } },
      searchTerms: { 'demo.paint': ['malen', 'farbe'] },
    })
    expect(catalog.nodes?.['demo.paint']?.inputs?.['color']?.doc).toBe('RAW port help')
    expect(catalog.searchTerms?.['demo.paint']).toEqual(['malen', 'farbe'])

    for (const table of ['inputs', 'outputs', 'combos']) {
      for (const id of ['', '1model', 'model.port', 'model-port', 'model port', 'class', 'True']) {
        const entry = table === 'combos' ? { red: 'Rot' } : { doc: 'Help' }
        expect(() => decodePackLocaleCatalog({ nodes: { node: { [table]: { [id]: entry } } } }))
          .toThrow('not a valid name')
      }
    }
    for (const table of ['nodes', 'blueprints', 'guides', 'searchTerms']) {
      for (const id of ['MODEL', '_model', 'a'.repeat(65)]) {
        expect(() => decodePackLocaleCatalog({ [table]: { [id]: {} } })).toThrow('not a valid name')
      }
    }
    for (const port of [{}, { doc: '' }, { doc: 7 }, { doc: 'Help', extra: true }, []]) {
      expect(() => decodePackLocaleCatalog({ nodes: { node: { outputs: { MODEL: port } } } })).toThrow()
    }
    expect(() => decodePackLocaleCatalog({ unknown: {} })).toThrow('unknown fields')
    expect(() => decodePackLocaleCatalog({ nodes: { node: {} } })).toThrow('must be non-empty')
    expect(() => decodePackLocaleCatalog({ guides: { guide: { title: 'Title', extra: true } } }))
      .toThrow('must contain only title')
    expect(() => decodePackLocaleCatalog({ searchTerms: { node: [] } })).toThrow('non-empty array')
    for (const messages of [{ '': 'Empty source' }, { Text: '' }, { Text: 7 }, []]) {
      expect(() => decodePackLocaleCatalog({ nodes: { node: { messages } } })).toThrow()
    }
    const source = 'A declared message can contain punctuation, spaces, and more than sixty-four characters.'
    expect(decodePackLocaleCatalog({ nodes: { node: { messages: { [source]: 'Translated' } } } })
      .nodes?.['node']?.messages?.[source]).toBe('Translated')
  })

  it('translates declared port identifiers exactly without changing stored IDs', () => {
    const input = schema.body[0]!
    const output = schema.body[2]!
    if (input.kind !== 'input' || output.kind !== 'output') throw new Error('Expected fixture ports')
    const longId = `_${'Mixed_'.repeat(12)}`
    const declared: NodeSchema = { ...schema, body: [
      { ...input, id: longId },
      { ...output, id: 'MODEL' },
      { ...output, id: 'model' },
    ] }
    const catalog = decodePackLocaleCatalog({ nodes: { 'demo.paint': {
      inputs: { [longId]: { displayName: 'Translated input' } },
      combos: { [longId]: { red: 'Rot' } },
      outputs: { MODEL: { doc: 'Translated model help' }, model: { doc: 'Distinct lowercase help' } },
    } } })
    const localized = overlayPackLocales({
      ...registry, schemas: new Map([[declared.type, declared]]),
    }, new Map([['demo-pack', [catalog]]]))
    expect(localized.resolve('demo.paint')?.body).toMatchObject([
      { id: longId, displayName: 'Translated input', widget: { options: { options: [
        { value: 'red', label: 'Rot' }, { value: 'blue', label: 'Base blue' },
      ] } } },
      { id: 'MODEL', tooltip: 'Translated model help' },
      { id: 'model', tooltip: 'Distinct lowercase help' },
    ])
    expect(declared.body).toEqual([
      { ...input, id: longId }, { ...output, id: 'MODEL' }, { ...output, id: 'model' },
    ])
  })

  it('orders exact, base, related, and English catalogs without duplicate fetches', () => {
    expect(preferredPackLocaleKeys('pt_BR', ['en', 'pt-pt', 'pt', 'pt-br', 'DE', 'pt-br']))
      .toEqual(['pt-br', 'pt', 'pt-pt', 'en'])
    expect(preferredPackLocaleKeys('de-DE', ['en', 'fr'])).toEqual(['en'])
  })

  it('overlays presentation per field while preserving raw schema identity', () => {
    const preferred = decodePackLocaleCatalog({
      nodes: { 'demo.paint': {
        displayName: 'Malen',
        messages: { 'Choose red, not blue.': 'Rot statt Blau verwenden.' },
        inputs: {
          color: { displayName: 'Farbe' },
          caption: { displayName: 'Bildtext', doc: 'Beschriftung' },
        },
        outputs: { image: { displayName: 'Bild' } },
        combos: { color: { red: 'Rot' } },
      } },
      blueprints: { starter: { name: 'Start' } },
      searchTerms: { 'demo.paint': ['malen'] },
    })
    const fallback = decodePackLocaleCatalog({
      nodes: { 'demo.paint': {
        description: 'Fallback description',
        messages: { 'Choose red, not blue.': 'Wrong fallback', 'Use red': 'Rot verwenden' },
        inputs: { color: { doc: 'Fallback color help' } },
        outputs: { image: { doc: 'Fallback image help' } },
        combos: { color: { blue: 'Blau' } },
      } },
      blueprints: { starter: { description: 'Fallback blueprint' } },
      searchTerms: { 'demo.paint': ['fallback-term'] },
    })
    const localized = overlayPackLocales(registry, new Map([['demo-pack', [preferred, fallback]]]))
    const translated = localized.resolve('legacy.paint')!
    const color = translated.body[0]!
    const group = translated.body[1]!
    const image = translated.body[2]!

    expect(localized.hash).toBe(registry.hash)
    expect(localized.resolve.forEditorRole?.('demo.paint.editor')).toBe(translated)
    expect(localized.resolve.forHostRole?.('demo.paint.host')).toBe(translated)
    expect(translated.displayName).toBe('Malen')
    expect(translated.description).toBe('Fallback description')
    expect(color).toMatchObject({ displayName: 'Farbe', tooltip: 'Fallback color help' })
    expect(color.kind === 'input' ? color.widget?.options['options'] : undefined).toEqual([
      { value: 'red', label: 'Rot' },
      { value: 'blue', label: 'Blau' },
    ])
    expect(group.kind === 'group' ? group.value : undefined).toMatchObject({ displayName: 'Bildtext', tooltip: 'Beschriftung' })
    expect(image).toMatchObject({ displayName: 'Bild', tooltip: 'Fallback image help' })
    expect(translated.searchTerms).toEqual(['malen', 'base-term'])
    expect(translated.validate).toEqual([
      { ...schema.validate![0], message: 'Rot statt Blau verwenden.', fixLabel: 'Rot verwenden' },
      schema.validate![1], schema.validate![2],
    ])
    expect(schema.validate![0]).toMatchObject({ message: 'Choose red, not blue.', fixLabel: 'Use red' })
    expect(localized.packs?.get('demo-pack')?.blueprints?.[0]).toMatchObject({
      id: 'starter', name: 'Start', description: 'Fallback blueprint', digest: 'sha256:raw',
    })
    expect(schema.displayName).toBe('Paint')
    expect(registry.packs.get('demo-pack')?.blueprints?.[0]?.name).toBe('Starter')
  })

  it('does not apply one pack catalog to another pack or unowned entries', () => {
    const foreign: NodeSchema = { ...schema, type: 'other.paint', pack: 'other-pack' }
    const twoPacks = {
      ...registry,
      schemas: new Map([[schema.type, schema], [foreign.type, foreign]]),
      resolve: (type: string) => type === schema.type ? schema : type === foreign.type ? foreign : undefined,
    }
    const catalog = decodePackLocaleCatalog({
      nodes: { 'demo.paint': { displayName: 'Localized' }, 'other.paint': { displayName: 'Wrong pack' } },
    })
    const localized = overlayPackLocales(twoPacks, new Map([['demo-pack', [catalog]]]))
    expect(localized.resolve('demo.paint')?.displayName).toBe('Localized')
    expect(localized.resolve('other.paint')).toBe(foreign)
  })
})
