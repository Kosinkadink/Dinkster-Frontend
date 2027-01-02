// @vitest-environment happy-dom
import { createMemo, createSignal, type JSX } from 'solid-js'
import { ProductRecoveryNotice, SubgraphIcon } from '@dinkster/ui'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countWork, loadDocument, registerCatalog, setLocale, typeDisplayNamesForCatalog, type TypeDisplayNames, type WidgetRegistry, builtInWidgetLooks } from '@dinkster/core'
import { buildScene, defaultTokens } from '@dinkster/canvas'
import { NodePalette, type PaletteAnchor, type PaletteEntry } from '../src/NodePalette.js'
import { replacementSearchRequirements } from '../src/replacement-selection.js'
import '../src/locale.js'

const key = (target: Element, value: string): void => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
}
const flush = async () => { await new Promise<void>((resolve) => queueMicrotask(resolve)) }
afterEach(() => { document.body.replaceChildren(); setLocale('en') })

const entry = (type: string, name: string, category = 'Image', input = 'IMAGE', output = 'LATENT'): PaletteEntry => ({
  type, name, category, description: `${name} description`, pack: 'Test pack', kind: 'node',
  schema: { type, displayName: name, category, source: 'v3', isOutputNode: false, body: [
    { kind: 'input', id: 'picture', type: { kind: 'concrete', name: input }, optional: false },
    { kind: 'output', id: 'result', type: { kind: 'concrete', name: output } },
  ] },
  fields: [{ text: name, weight: 3 }, { text: category, weight: 1 }],
})
const mount = (entries: () => PaletteEntry[], options: {
  anchor?: PaletteAnchor; recent?: readonly string[]; onCommit?: (entry: PaletteEntry) => void; onHelp?: (entry: PaletteEntry) => void
  onRemoveLinkDrop?: () => void; bounds?: { width: number; height: number }; catalogRecovery?: () => JSX.Element
  typeDisplayNames?: TypeDisplayNames
  replacement?: Parameters<typeof NodePalette>[0]['replacement']; onClose?: () => void
} = {}) => {
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => {
    const catalogRecovery = createMemo(() => options.catalogRecovery?.())
    return <NodePalette entries={entries}
    anchor={options.anchor ?? { x: 80, y: 60, worldX: 10, worldY: 20 }}
    recentTypes={() => options.recent ?? []} widgetRegistry={{ kind: () => undefined, viewsFor: () => [] } as unknown as WidgetRegistry}
    bounds={() => ({ left: 0, top: 0, ...(options.bounds ?? { width: 800, height: 600 }) })} onCommit={options.onCommit ?? (() => {})}
    catalogRecovery={catalogRecovery()}
    typeDisplayNames={options.typeDisplayNames}
    replacement={options.replacement}
    {...(options.onHelp === undefined ? {} : { onHelp: options.onHelp })}
    onRemoveLinkDrop={options.onRemoveLinkDrop ?? (() => {})} onClose={options.onClose ?? (() => {})} />
  }, root)
  const surface = document.body.querySelector<HTMLElement>('[data-testid="node-palette"]')!
  const input = surface.querySelector<HTMLInputElement>('[role="combobox"]')!
  const search = (query: string) => { input.value = query; input.dispatchEvent(new InputEvent('input', { bubbles: true })) }
  return { root: surface.parentElement!, input, search, dispose }
}
const rows = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[role="option"]')]
const button = (root: HTMLElement, name: string) => [...root.querySelectorAll<HTMLButtonElement>('button')]
  .find((element) => element.getAttribute('aria-label') === name || element.textContent === name)!

describe('NodePalette shared search', () => {
  it('distinguishes same-name workflow, blueprint and node placements', () => {
    const view = mount(() => [
      { ...entry('#sampler', 'KSampler'), kind: 'subgraph' },
      { ...entry('blueprint:pack/sampler', 'KSampler'), kind: 'blueprint' },
      entry('sampler', 'KSampler'),
    ])
    try {
      view.search('KSampler')
      const icon = (type: string) => view.root.querySelector(`[data-key="entry:${type}"] svg`)
      const expected = document.createElement('div')
      const dispose = render(() => <SubgraphIcon />, expected)
      expect(icon('#sampler')?.innerHTML).toBe(expected.firstElementChild?.innerHTML)
      dispose()
      expect(icon('blueprint:pack/sampler')?.classList.contains('lucide-drafting-compass')).toBe(true)
      expect(icon('sampler')?.classList.contains('lucide-panel-top')).toBe(true)
    } finally { view.dispose() }
  })

  it.each([false, true])('moves with Up and Down, chooses with Enter and closes with Escape (replacement %s)', (replacing) => {
    const commit = vi.fn()
    const close = vi.fn()
    const view = mount(() => [entry('alpha', 'Alpha'), entry('beta', 'Beta'), entry('gamma', 'Gamma')], {
      onCommit: commit, onClose: close,
      ...(replacing ? { replacement: { count: 1, losses: () => ({ wires: [], rows: [] }) } } : {}),
    })
    try {
      const selected = () => rows(view.root).find((row) => row.getAttribute('aria-selected') === 'true')?.dataset.key
      expect(selected()).toBe('entry:alpha')
      key(view.input, 'ArrowDown')
      key(view.input, 'ArrowDown')
      key(view.input, 'ArrowUp')
      expect(selected()).toBe('entry:beta')
      key(view.input, 'Enter')
      expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'beta' }))
      expect(close).not.toHaveBeenCalled()
      key(view.input, 'Escape')
      expect(close).toHaveBeenCalledOnce()
    } finally { view.dispose() }
  })

  it.each([
    [1, 0, 'loses 1 wire'], [0, 1, 'loses 1 subgraph row'], [2, 1, 'loses 2 wires and 1 subgraph row'],
  ] as const)('lists lossless replacements first and keeps %s wire/%s row losses choosable', (wires, rowCount, summary) => {
    const lossy = entry('lossy', 'Lossy image')
    const lossless = entry('lossless', 'Lossless image')
    const commit = vi.fn()
    const view = mount(() => [lossy, lossless], {
      recent: ['lossy'], onCommit: commit,
      replacement: { count: 2, losses: (candidate) => ({
        wires: candidate.type === 'lossy' ? Array.from({ length: wires }, () => ({ label: 'detail from Load Detail' })) : [],
        rows: candidate.type === 'lossy' && rowCount > 0 ? ['images on Blur stack'] : [],
      }) },
    })
    try {
      expect(view.input.placeholder).toBe('Replace 2 nodes with...')
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:lossless', 'entry:lossy'])
      expect(rows(view.root)[0]!.textContent).not.toContain('loses')
      expect(rows(view.root)[1]!.textContent).toContain(summary)
      key(view.input, 'ArrowDown')
      expect(document.body.querySelector('[data-testid="search-preview"]')!.textContent).toContain(wires > 0 ? 'detail from Load Detail' : 'images on Blur stack')
      if (wires === 2) expect([...document.body.querySelectorAll('.dinkster-search-node-losses > p')].map((line) => line.textContent))
        .toEqual(['Loses', 'detail from Load Detail, 2 wires', 'images on Blur stack'])
      key(view.input, 'Enter')
      expect(commit).toHaveBeenCalledWith(lossy)
    } finally { view.dispose() }
  })

  it('presets replacement search from single-node and selection boundary wires, not internal wires', () => {
    const first = entry('first', 'First', 'Test', 'IMAGE', 'LATENT')
    const second = entry('second', 'Second', 'Test', 'LATENT', 'STRING')
    const mask = { kind: 'input' as const, id: 'mask', type: { kind: 'concrete' as const, name: 'MASK' }, optional: false }
    const secondSchema = { ...second.schema!, body: [...second.schema!.body, mask] }
    const replacement = entry('replacement', 'Replacement', 'Test', 'IMAGE', 'STRING')
    const candidate = { ...replacement, schema: { ...replacement.schema!, body: [...replacement.schema!.body, mask] } }
    const source = entry('source', 'Source', 'Test', 'INT', 'IMAGE')
    const maskSource = entry('mask-source', 'Mask source', 'Test', 'INT', 'MASK')
    const sink = entry('sink', 'Sink', 'Test', 'STRING', 'FLOAT')
    const schemas = new Map([first.schema!, secondSchema, source.schema!, maskSource.schema!, sink.schema!].map((schema) => [schema.type, schema]))
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'replace', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Replacement', nextOrdinal: 6,
        nodes: Object.fromEntries([['a', 'first'], ['b', 'second'], ['image', 'source'], ['mask', 'mask-source'], ['sink', 'sink'], ['unwired', 'first']]
          .map(([id, type]) => [id, { id, type, values: {} }])),
        links: {
          incoming: { id: 'incoming', from: { node: 'image', port: 'result' }, to: { node: 'a', port: 'picture' } },
          internal: { id: 'internal', from: { node: 'a', port: 'result' }, to: { node: 'b', port: 'picture' } },
          maskLink: { id: 'maskLink', from: { node: 'mask', port: 'result' }, to: { node: 'b', port: 'mask' } },
          outgoing: { id: 'outgoing', from: { node: 'b', port: 'result' }, to: { node: 'sink', port: 'picture' } },
        }, nets: {}, reroutes: {} } }, view: { graphs: {} },
    })
    expect(loaded.diagnostics).toEqual([])
    const scene = buildScene({ document: loaded.document!, graphId: 'g0', resolve: (type) => schemas.get(type),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => undefined, { representations: builtInWidgetLooks }) })
    for (const [selection, expected, chips] of [
      [['a'], ['entry:first'], ['Input: IMAGE', 'Output: LATENT']],
      [['a', 'b'], ['entry:replacement'], ['Input: IMAGE', 'Input: MASK', 'Output: STRING']],
      [['unwired'], ['entry:first', 'entry:replacement'], []],
    ] as const) {
      const view = mount(() => [first, candidate], { anchor: {
        x: 10, y: 10, worldX: 0, worldY: 0, ...replacementSearchRequirements(scene, new Set(selection)),
      } })
      try {
        if (chips.length === 0) view.search('kind:node')
        expect(rows(view.root).map((row) => row.dataset.key)).toEqual(expected)
        expect([...view.root.querySelectorAll('.dinkster-search-chip')].map((chip) => chip.getAttribute('aria-label'))).toEqual(chips)
      } finally { view.dispose() }
    }
  })

  it('keeps any-type wire utilities but not portless utilities for typed and picked requirements', async () => {
    const reroute: PaletteEntry = {
      type: 'reroute', name: 'Reroute', category: 'Utility', kind: 'utility',
      acceptsAnyType: true, givesAnyType: true,
      fields: [{ text: 'Reroute', weight: 3 }],
    }
    const note: PaletteEntry = {
      type: 'note', name: 'Note', category: 'Utility', kind: 'utility',
      fields: [{ text: 'Note', weight: 3 }],
    }
    const inputOnly: PaletteEntry = { ...reroute, type: 'sink', name: 'Sink', givesAnyType: false }
    const view = mount(() => [reroute, note, inputOnly, entry('image', 'Image node', 'Image', 'IMAGE', 'IMAGE')])
    const results = () => rows(view.root).map((row) => row.dataset.key).sort()
    try {
      for (const [prefix, label, typedLabel, expected] of [
        ['in', 'Inputs', 'Input: IMAGE', ['entry:image', 'entry:reroute', 'entry:sink']],
        ['out', 'Outputs', 'Output: IMAGE', ['entry:image', 'entry:reroute']],
      ] as const) {
        view.search(`${prefix}:IMAGE`)
        expect(results()).toEqual(expected)
        view.search(`${prefix}:IMAGE `)
        expect(button(view.root, `Remove ${typedLabel}`)).toBeTruthy()
        expect(results()).toEqual(expected)
        button(view.root, `Remove ${typedLabel}`).click()
        button(view.root, label).click()
        await flush()
        button(view.root, typedLabel).click()
        expect(results()).toEqual(expected)
        button(view.root, `Remove ${typedLabel}`).click()
      }
    } finally { view.dispose() }
  })

  it('orders pack types by shown names and finds both the shown name and canonical id', async () => {
    const view = mount(() => [
      entry('a', 'Other segments', 'Naming', 'IMAGE', 'other-pack.SEGS'),
      entry('b', 'Mixed case', 'Naming', 'IMAGE', 'seg-pack.Mixed.Case'),
      entry('c', 'Segments', 'Naming', 'IMAGE', 'seg-pack.SEGS'),
    ], { typeDisplayNames: typeDisplayNamesForCatalog(new Map([
      ['other-pack.SEGS', 'other-pack'], ['seg-pack.SEGS', 'seg-pack'], ['seg-pack.Mixed.Case', 'seg-pack'],
    ]), new Set(['other-pack', 'seg-pack'])) })
    try {
      button(view.root, 'Outputs').click()
      await flush()
      const labels = () => [...view.root.querySelectorAll('[role="menuitemcheckbox"]')].map(row => row.textContent)
      expect(labels()).toEqual(['Mixed.Case', 'SEGSother-pack', 'SEGSseg-pack'])
      const field = view.root.querySelector<HTMLInputElement>('[placeholder="Find a type"]')!
      const filter = (query: string) => {
        field.value = query
        field.dispatchEvent(new InputEvent('input', { bubbles: true }))
      }
      filter('seg-pack')
      expect(labels()).toEqual(['Mixed.Case', 'SEGSseg-pack'])
      filter('Mixed.Case')
      expect(labels()).toEqual(['Mixed.Case'])
    } finally { view.dispose() }
  })

  it('opens on recent nodes then names, and filters categories without committing a node', async () => {
    const commit = vi.fn()
    const alpha = entry('alpha', 'Alpha', 'Image/Loaders')
    const beta = entry('beta', 'Beta', 'Image/Transforms')
    const gamma = entry('gamma', 'Gamma', 'Audio')
    const view = mount(() => [gamma, beta, alpha], { recent: ['missing', 'beta'], onCommit: commit })
    try {
      await flush()
      expect(document.activeElement).toBe(view.input)
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:beta', 'entry:alpha', 'entry:gamma'])
      expect(view.root.textContent).not.toContain('Node categories')
      button(view.root, 'Category').click()
      await flush()
      button(view.root, 'Image (2)').click()
      expect(commit).not.toHaveBeenCalled()
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:beta', 'entry:alpha'])
      key(view.input, 'ArrowDown')
      key(view.input, 'Enter')
      expect(commit).toHaveBeenCalledExactlyOnceWith(alpha)
      button(view.root, 'Remove category: Image').click()
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:beta', 'entry:alpha', 'entry:gamma'])
    } finally { view.dispose() }
  })

  it('puts a declared list unpacker before recent and alphabetical nodes without overriding a typed search', async () => {
    const alpha = entry('alpha', 'Alpha', 'Lists', 'list<IMAGE>')
    const recent = entry('recent', 'Recent', 'Lists', 'list<IMAGE>')
    const unpack: PaletteEntry = { ...entry('custom.unpack', 'Take apart'), schema: {
      type: 'custom.unpack', displayName: 'Take apart', category: 'Lists', source: 'v3', isOutputNode: false,
      editorRole: 'list-unpack', body: [
        { kind: 'input', id: 'items', type: { kind: 'list', element: { kind: 'wildcard' } }, optional: false },
      ],
    } }
    const commit = vi.fn()
    const [entries, setEntries] = createSignal([alpha, recent, unpack])
    const view = mount(entries, {
      recent: ['recent'], onCommit: commit,
      anchor: { x: 10, y: 10, worldX: 0, worldY: 0,
        linkDrop: { seeking: 'in', anchorType: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } } as PaletteAnchor['linkDrop'] & {},
      },
    })
    try {
      await flush()
      expect(rows(view.root).map(row => row.dataset.key)).toEqual(['entry:custom.unpack', 'entry:recent', 'entry:alpha'])
      key(view.input, 'Enter')
      expect(commit).toHaveBeenCalledExactlyOnceWith(unpack)
      view.search('Alpha')
      expect(rows(view.root).map(row => row.dataset.key)).toEqual(['entry:alpha'])
      view.search('')
      const { editorRole: _role, ...unmarked } = unpack.schema!
      setEntries([alpha, recent, { ...unpack, schema: unmarked }])
      await flush()
      expect(rows(view.root).map(row => row.dataset.key)).toEqual(['entry:recent', 'entry:alpha', 'entry:custom.unpack'])
      setEntries([alpha, recent, unpack, { ...unpack, type: 'other.unpack', name: 'Other unpacker',
        schema: { ...unpack.schema!, type: 'other.unpack' } }])
      await flush()
      expect(rows(view.root)[0]?.dataset.key).toBe('entry:recent')
    } finally { view.dispose() }
  })

  it('updates an empty query result from a live corpus and keeps input/listbox ownership', async () => {
    const [entries, setEntries] = createSignal([entry('alpha', 'Alpha')])
    const commit = vi.fn()
    const view = mount(entries, { onCommit: commit })
    try {
      view.search('Late arrival')
      const list = document.getElementById(view.input.getAttribute('aria-controls')!)!
      expect(rows(view.root)).toHaveLength(0)
      expect(view.input.hasAttribute('aria-activedescendant')).toBe(false)
      expect(view.root.textContent).toContain('No matching nodes')
      const late = entry('late', 'Late arrival')
      setEntries([late])
      await flush()
      const option = rows(view.root)[0]!
      expect(list.contains(option)).toBe(true)
      expect(view.input.getAttribute('aria-activedescendant')).toBe(option.id)
      expect(option.getAttribute('aria-selected')).toBe('true')
      key(view.input, 'Enter')
      expect(commit).toHaveBeenCalledExactlyOnceWith(late)
    } finally { view.dispose() }
  })

  it('offers catalog recovery without treating Enter as consent or losing the search query', async () => {
    const [enabled, setEnabled] = createSignal(false)
    const late = entry('late', 'Late arrival')
    const view = mount(() => enabled() ? [late] : [], {
      catalogRecovery: () => enabled() ? undefined : <ProductRecoveryNotice
        message="No packs are enabled in this project"
        action={{ label: 'Enable all installed packs', onSelect: () => setEnabled(true) }}
      />,
    })
    try {
      await flush()
      view.search('Late arrival')
      expect(view.root.textContent).toContain('No packs are enabled in this project')
      expect(view.root.textContent).not.toContain('No matching nodes')
      expect(view.root.querySelector('[role="status"]')?.textContent ?? '').not.toContain('No matches')
      key(view.input, 'Enter')
      expect(rows(view.root)).toHaveLength(0)
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      view.input.dispatchEvent(tab)
      expect(tab.defaultPrevented).toBe(false)
      button(view.root, 'Enable all installed packs').click()
      await flush()
      expect(view.input.isConnected).toBe(true)
      expect(view.input.value).toBe('Late arrival')
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:late'])
      expect(view.root.textContent).not.toContain('No packs are enabled in this project')
      view.search('Absent node')
      expect(view.root.textContent).toContain('No matching nodes')
    } finally { view.dispose() }
  })

  it('keeps ordered requirement chips, all-of matching and independent query/removal behavior', async () => {
    const both = entry('both', 'Both node')
    const multiInput = { ...both, schema: { ...both.schema!, body: [...both.schema!.body,
      { kind: 'input' as const, id: 'text', type: { kind: 'concrete' as const, name: 'STRING' }, optional: false },
    ] } }
    const view = mount(() => [entry('image', 'Image node'), entry('text', 'Text node', 'Text', 'STRING', 'STRING'), entry('mixed', 'Mixed node', 'Text', 'STRING', 'LATENT'), multiInput])
    try {
      const marked = () => [...rows(view.root)[0]!.querySelectorAll('.dinkster-search-row-title mark')].map((mark) => mark.textContent)
      view.search('iamge node')
      expect(marked()).toEqual(['Image', 'node'])
      view.search('im no')
      expect(marked()).toEqual(['Im', 'no'])
      view.search('node')
      button(view.root, 'Inputs').click()
      await flush()
      button(view.root, 'Input: IMAGE').click()
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:both', 'entry:image'])
      button(view.root, 'Outputs').click()
      await flush()
      button(view.root, 'Output: LATENT').click()
      button(view.root, 'Inputs').click()
      await flush()
      button(view.root, 'Input: STRING').click()
      const chips = () => [...view.root.querySelectorAll('.dinkster-search-chip')].map((chip) => chip.getAttribute('aria-label'))
      expect(chips()).toEqual(['Input: IMAGE', 'Output: LATENT', 'Input: STRING'])
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:both'])
      key(view.input, 'Backspace')
      expect(chips()).toHaveLength(3)
      view.search('')
      key(view.input, 'Backspace')
      expect(chips()).toEqual(['Input: IMAGE', 'Output: LATENT'])
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:both', 'entry:image'])
      view.search('in:STRING node')
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:both'])
      button(view.root, 'Remove Input: IMAGE').click()
      expect(chips()).toEqual(['Output: LATENT', 'Input: STRING'])
      expect(document.activeElement).toBe(view.input)
      expect(view.input.value).toBe('node')
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:both', 'entry:mixed'])
      const trigger = button(view.root, 'Outputs')
      expect(trigger.hasAttribute('title')).toBe(false)
      expect(trigger.textContent).toContain('Outputs')
    } finally { view.dispose() }
  })

  it('converts only whitespace-completed known requirements into picked chips without moving the remaining text or caret', async () => {
    const commit = vi.fn()
    const corpus: PaletteEntry[] = [entry('image', 'Image node'), entry('text', 'Text node', 'Text', 'STRING', 'STRING'),
      entry('mixed', 'Mixed node', 'Text', 'STRING', 'LATENT'),
      { type: 'reroute', name: 'Reroute', category: 'Utility', kind: 'utility', fields: [{ text: 'Reroute', weight: 3 }] }]
    const view = mount(() => corpus, { onCommit: commit })
    const chips = () => [...view.root.querySelectorAll('.dinkster-search-chip')].map((chip) => chip.getAttribute('aria-label'))
    const results = () => rows(view.root).map((row) => row.dataset.key)
    const edit = (text: string, start = text.length, end = start) => {
      view.input.value = text
      view.input.setSelectionRange(start, end)
      view.input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    }
    try {
      await flush()
      edit('node in:iMaGe')
      expect(chips()).toEqual([])
      expect(results()).toEqual(['entry:image'])
      key(view.input, 'ArrowDown')
      key(view.input, 'Tab')
      expect(chips()).toEqual([])
      button(view.root, 'All').click()
      key(view.input, 'Enter')
      expect(commit).toHaveBeenCalledExactlyOnceWith(corpus[0])
      expect(view.input.value).toBe('node in:iMaGe')
      edit('node in:iMaGe ')
      expect(chips()).toEqual(['Input: IMAGE'])
      expect(view.input.value).toBe('node ')
      expect(view.input.selectionStart).toBe(5)
      expect(results()).toEqual(['entry:image'])
      button(view.root, 'Remove Input: IMAGE').click()
      expect(results().sort()).toEqual(['entry:image', 'entry:mixed', 'entry:text'])
      button(view.root, 'Inputs').click()
      await flush()
      button(view.root, 'Input: IMAGE').click()
      expect(chips()).toEqual(['Input: IMAGE'])
      expect(results()).toEqual(['entry:image'])

      edit('in:image node out:latent  tail', 9, 28)
      expect(chips()).toEqual(['Input: IMAGE', 'Output: LATENT'])
      expect(view.input.value).toBe('node  tail')
      expect([view.input.selectionStart, view.input.selectionEnd]).toEqual([0, 8])
      edit('node in:IMAGE\tout:LATENT\t')
      expect(chips()).toEqual(['Input: IMAGE', 'Output: LATENT'])
      expect(view.input.value).toBe('node ')
      expect(results()).toEqual(['entry:image'])
      edit('in: in:IM in:unknown kind:node ordinary ')
      expect(view.input.value).toBe('in: in:IM in:unknown kind:node ordinary ')
      expect(chips()).toEqual(['Input: IMAGE', 'Output: LATENT'])
      edit('')
      key(view.input, 'ArrowLeft')
      key(view.input, 'ArrowRight')
      expect(chips()).toEqual(['Input: IMAGE', 'Output: LATENT'])
      key(view.input, 'Backspace')
      expect(chips()).toEqual(['Input: IMAGE'])
      expect(view.input.value).toBe('')
      key(view.input, 'Backspace')
      expect(chips()).toEqual([])
      edit('in:STRING out:LATENT ')
      expect(results()).toEqual(['entry:mixed'])
      button(view.root, 'Remove Input: STRING').click()
      expect(results()).toEqual(['entry:image', 'entry:mixed'])
      expect(document.activeElement).toBe(view.input)
    } finally { view.dispose() }
  })

  it('lists only compatible installed wire targets and removes the pending wire without placing anything', () => {
    const commit = vi.fn()
    const remove = vi.fn()
    const image = entry('image', 'Image node')
    const blueprint: PaletteEntry = { type: 'blueprint:p/b', name: 'Image blueprint', category: 'Blueprints', kind: 'blueprint',
      blueprint: { packId: 'p', descriptor: { id: 'b', name: 'Image blueprint', digest: `sha256:${'1'.repeat(64)}`, boundaryInputs: ['IMAGE'] } },
      fields: [{ text: 'Image blueprint', weight: 3 }] }
    const remote = { ...entry('remote', 'Remote node'), install: { kind: 'host', action: 'node.previewInstall', params: { type: 'remote', backendId: 'b', schemaKey: 'k' } } } as const satisfies PaletteEntry
    const view = mount(() => [image, entry('text', 'Text node', 'Text', 'STRING'), remote, blueprint], {
      recent: ['image'],
      anchor: { x: 10, y: 10, worldX: 0, worldY: 0, linkDrop: { seeking: 'in', anchorType: { kind: 'concrete', name: 'IMAGE' } } as PaletteAnchor['linkDrop'] & {} },
      onCommit: commit, onRemoveLinkDrop: remove,
    })
    try {
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:image', 'entry:blueprint:p/b'])
      expect(rows(view.root)[0]!.textContent).toContain('into picture')
      expect(view.root.querySelector('[aria-label="Input: image (IMAGE)"]')).toBeTruthy()
      const { counts } = countWork(() => view.search('Image node'))
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:image'])
      expect(counts.interfaceRequests).toBe(0)
      view.search('')
      button(view.root, 'Remove connection constraint').click()
      expect(remove).toHaveBeenCalledOnce()
      expect(commit).not.toHaveBeenCalled()
      key(view.input, 'Enter')
      expect(commit).toHaveBeenCalledExactlyOnceWith(image)
    } finally { view.dispose() }
  })

  it('reuses wire targets across openings without reusing the entries or reversing compatibility', () => {
    const catalog = Array.from({ length: 40 }, (_, i) => entry(`image${i}`, `Image ${i}`))
    const open = (seeking: 'in' | 'out', name: string) => mount(() => catalog, {
      anchor: { x: 10, y: 10, worldX: 0, worldY: 0, linkDrop: {
        seeking, anchorType: { kind: 'concrete', name },
      } as NonNullable<PaletteAnchor['linkDrop']> },
    })
    open('in', 'IMAGE').dispose()
    catalog.unshift(entry('added', 'Added'))
    const { result: warm, counts } = countWork(() => open('in', 'IMAGE'))
    try {
      expect(rows(warm.root).map(row => row.dataset.key)).toContain('entry:added')
      expect(counts.interfacesFromNothing).toBeLessThan(10)
    } finally { warm.dispose() }
    for (const [seeking, name] of [['out', 'IMAGE'], ['in', 'LATENT']] as const) {
      const view = open(seeking, name)
      try { expect(rows(view.root)).toHaveLength(0) } finally { view.dispose() }
    }
  })

  it('names compatible grouped pins by their displayed labels in both wire directions', () => {
    for (const seeking of ['in', 'out'] as const) {
      const grouped = entry('grouped', 'Grouped node')
      const candidate: PaletteEntry = { ...grouped, schema: { ...grouped.schema!, body: [{
        kind: 'group', id: 'internal', grows: 'link', minMembers: 1,
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
        memberLabel: 'Visible pin',
        value: seeking === 'in'
          ? { kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: false }
          : { kind: 'output', id: 'value', type: { kind: 'wildcard' } },
      }] } }
      const view = mount(() => [candidate], {
        anchor: { x: 10, y: 10, worldX: 0, worldY: 0,
          linkDrop: { seeking, anchorType: { kind: 'wildcard' } } as PaletteAnchor['linkDrop'] & {} },
      })
      try {
        expect(rows(view.root).map((row) => row.textContent)).toEqual([
          `Grouped node${seeking === 'in' ? 'into' : 'from'} Visible pin`,
        ])
      } finally { view.dispose() }
    }
  })

  it('keeps catalog-only activation distinct from ordinary placement', () => {
    const remote: PaletteEntry = { ...entry('remote', 'Remote node'), install: { kind: 'host', action: 'node.previewInstall', params: { type: 'remote', backendId: 'b', schemaKey: 'k' } } }
    const commit = vi.fn()
    const view = mount(() => [remote], { onCommit: commit })
    try {
      view.search('Remote')
      expect(rows(view.root)[0]!.textContent).toContain('Not installed')
      key(view.input, 'Enter')
      expect(commit).toHaveBeenCalledExactlyOnceWith(remote)
    } finally { view.dispose() }
  })

  it('switches kind tabs and updates open labels with the locale', () => {
    const node = entry('n', 'Node')
    const utility: PaletteEntry = { ...entry('u', 'Utility'), kind: 'utility' }
    const view = mount(() => [node, entry('n2', 'Another node'), utility])
    try {
      view.search('')
      key(view.input, 'Tab')
      view.search('kind:utility')
      expect(rows(view.root)).toHaveLength(0)
      button(view.root, 'All').click()
      expect(rows(view.root).map((row) => row.dataset.key)).toEqual(['entry:u'])
      registerCatalog('de-DE', {
        'palette.action.addNode': '[Add]', 'palette.filter.takes': '[Inputs]', 'palette.search.addNodePlaceholder': '[Search]',
        'palette.announcement.results': '[Results] {count} / {index}: {name}',
        'palette.announcement.noMatches': '[No matches] {query}',
      })
      setLocale('de-DE')
      expect(view.input.getAttribute('aria-label')).toBe('[Add]')
      expect(view.input.placeholder).toBe('[Search]')
      expect(button(view.root, '[Inputs]')).toBeTruthy()
      view.search('Node')
      const announcement = () => view.root.querySelector('.dinkster-search-status[role="status"]')?.textContent
      expect(announcement()).toBe('[Results] 2 / 1: Node')
      key(view.input, 'ArrowDown')
      expect(announcement()).toBe('[Results] 2 / 2: Another node')
      view.search('missing')
      expect(announcement()).toBe('[No matches] missing')
      setLocale('zh')
      expect(button(view.root, '\u8f93\u5165')).toBeTruthy()
      expect(button(view.root, '\u8f93\u51fa')).toBeTruthy()
      view.search('in:IMAGE out:LATENT ')
      expect([...view.root.querySelectorAll('.dinkster-search-chip')].map((chip) => chip.getAttribute('aria-label')))
        .toEqual(['\u8f93\u5165\uff1aIMAGE', '\u8f93\u51fa\uff1aLATENT'])
    } finally { view.dispose() }
  })

  it('offers help without placement and clamps the measured surface at canvas edges', async () => {
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 320 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 240 })
    const help = vi.fn()
    const commit = vi.fn()
    const documented = entry('docs', 'Documented')
    const view = mount(() => [{ ...documented, schema: { ...documented.schema!, hasDocs: true } }], {
      anchor: { x: 235, y: 175, worldX: 0, worldY: 0 }, bounds: { width: 240, height: 180 }, onCommit: commit, onHelp: help,
    })
    try {
      view.search('Documented')
      await flush()
      const dialog = view.root.querySelector<HTMLElement>('[data-testid="node-palette"]')!
      expect([dialog.style.left, dialog.style.top, dialog.style.maxWidth, dialog.style.maxHeight]).toEqual(['4px', '4px', '232px', '172px'])
      button(view.root, 'Help').click()
      expect(help).toHaveBeenCalledOnce()
      expect(commit).not.toHaveBeenCalled()
    } finally {
      view.dispose()
      if (width) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', width)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)['offsetWidth']
      if (height) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)['offsetHeight']
    }
  })
})
