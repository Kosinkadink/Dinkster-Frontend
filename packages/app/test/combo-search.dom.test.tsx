// @vitest-environment happy-dom

import { createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppState, Tab } from '../src/app-state.js'
import { COMBO_RENDER_CAP, comboMenuEntries, filterComboOptions } from '../src/combo-search.js'
import { WidgetEditor, type WidgetEditorState } from '../src/WidgetEditor.js'
import { provideRowListLookups, type RowListLookupState } from '../src/editors/InRowListEditor.js'
import { createWidgetRegistry, registerCoreWidgets, widgetRegistrationDoors } from '@dinkster/widgets'
import { coreCommandRegistry, DocumentStore, elabInputsOf, elaborateInterface, loadDocument, type NodeSchema } from '@dinkster/core'

const options = [
  { value: 'dinkster.alpha', label: 'Alpha Model', info: 'Fast baseline', folder: 'Models/Fast' },
  { value: 'dinkster.beta', label: 'BETA Decoder', info: 'Detailed decoder', folder: 'Models/Quality' },
  { value: 'dinkster.gamma', label: 'Gamma Model' },
]

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const scrollSpy = () => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: () => {},
  })
  return vi.spyOn(Element.prototype, 'scrollIntoView')
}

const flushMicrotasks = async (): Promise<void> => {
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  await new Promise<void>((resolve) => queueMicrotask(resolve))
}

const mountEditor = (ed: WidgetEditorState, appOverrides: Partial<AppState> = {}) => {
  const root = document.createElement('div')
  const outside = document.createElement('button')
  document.body.append(root)
  document.body.append(outside)
  const dispatchEditTo = vi.fn().mockReturnValue({ ok: true, diagnostics: [] })
  const onClose = vi.fn()
  const [open, setOpen] = createSignal(true)
  let clickAway: (() => void) | undefined
  const app = {
    backendForTab: () => ({ protocol: 'v1', scopedClient: { remoteChoiceAuthority: () => 0 } }),
    backendsTick: { get: () => 0, subscribe: () => () => {} },
    dispatchEditTo,
    widgetValueMutationGeneration: () => 0,
    widgetRegistry: { kind: () => undefined },
    widgetRegistryForTab: () => app.widgetRegistry,
    engineOffReason: () => undefined,
    ...appOverrides,
  } as unknown as AppState
  const unmount = render(() => (
    <Show when={open()}>
      <WidgetEditor
        app={app}
        ed={ed}
        viewport={() => ({ x: 0, y: 0, scale: 1 })}
        bindClickAway={(handler) => { clickAway = handler }}
        onClose={() => { onClose(); setOpen(false) }}
      />
    </Show>
  ), root)
  return { root, outside, dispatchEditTo, onClose, unmount, clickAway: () => clickAway?.() }
}

const optionLabels = (root: ParentNode): string[] =>
  [...root.querySelectorAll<HTMLElement>('.combo-option')].map((row) => row.textContent ?? '')

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const editorState = (spec: WidgetEditorState['spec'], initial: WidgetEditorState['initial']): WidgetEditorState => ({
  tab: {} as Tab,
  graphId: 'g0',
  target: { kind: 'input', nodeId: 'n0', valueKey: 'choice' },
  label: 'Choice',
  spec,
  multiline: false,
  rect: { x: 20, y: 20, width: 180, height: 24 },
  initial,
})

describe('combo search', () => {
  it.each([true, false])('stores each multi-choice click, follows undo and refuses a late refresh replacement with in-row placement=%s', async (inRow) => {
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'checked-choices', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Choices', nodes: { n0: { id: 'n0', type: 'Choices', values: { choice: ['Wood', 'Glass', 'Wood'] } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} } })
    const store = new DocumentStore(loaded.document!, coreCommandRegistry())
    const refresh = deferred<readonly string[]>()
    const remoteChoices = vi.fn().mockResolvedValueOnce(['Wood', 'Glass', 'Metal']).mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(['Metal', 'Glass', 'Wood'])
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const mounted = mountEditor({ ...editorState({ widgetType: 'MULTI_COMBO', options: {},
      remote: { route: '/api/choices/materials', refreshButton: true, controlAfterRefresh: 'first' } }, ['Wood', 'Glass', 'Wood']),
      tab: { store } as unknown as Tab,
      ...(inRow ? { inRow: { look: 'flat-title' as const, nodeTop: 0, nodeBottom: 100, storedAtOpen: ['Wood', 'Glass', 'Wood'] } } : {}),
    }, { backendForTab: () => ({ scopedClient }), dispatchEditTo: (_tab: Tab, command: Parameters<DocumentStore['dispatch']>[0]) => store.dispatch(command) } as unknown as Partial<AppState>)
    const values = () => store.doc.graphs['g0']!.nodes['n0']!.values['choice']
    const pick = async (name: string) => {
      const option = [...mounted.root.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === name)!
      option.click()
      await flushMicrotasks()
    }
    try {
      await flushMicrotasks()
      expect(mounted.root.querySelector('[role="listbox"]')?.getAttribute('aria-multiselectable')).toBe('true')
      await pick('Wood')
      expect(values()).toEqual(['Glass'])
      expect(mounted.root.querySelector('[data-editor-surface="in-row-list"]')).not.toBeNull()
      await pick('Metal')
      expect(values()).toEqual(['Glass', 'Metal'])
      store.undo()
      expect(values()).toEqual(['Glass'])
      expect([...mounted.root.querySelectorAll('[role="option"][aria-selected="true"]')].map((option) => option.textContent)).toEqual(['Glass'])
      mounted.root.querySelector<HTMLButtonElement>('[data-action="refresh"]')!.click()
      await pick('Wood')
      expect(values()).toEqual(['Glass', 'Wood'])
      refresh.resolve(['Metal', 'Glass', 'Wood'])
      await flushMicrotasks()
      expect(values()).toEqual(['Glass', 'Wood'])
      mounted.root.querySelector<HTMLButtonElement>('[data-action="refresh"]')!.click()
      await flushMicrotasks()
      expect(values()).toEqual(['Metal'])
      expect(mounted.root.querySelector('[data-editor-surface="in-row-list"]')).not.toBeNull()
      mounted.clickAway()
      expect(values()).toEqual(['Metal'])
      expect(mounted.root.querySelector('[data-editor-surface="in-row-list"]')).toBeNull()
    } finally { mounted.unmount() }
  })

  it('keeps an open list on its row when the node moves', async () => {
    vi.useFakeTimers()
    const [rect, setRect] = createSignal({ x: 20, y: 20, width: 180, height: 24 })
    const mounted = mountEditor({
      ...editorState({ widgetType: 'COMBO', options: { options: ['one', 'two'] } }, 'one'),
      get rect() { return rect() },
      inRow: { look: 'flat-title', nodeTop: 0, nodeBottom: 100, storedAtOpen: 'one' },
    })
    await vi.advanceTimersByTimeAsync(100)
    const field = mounted.root.querySelector<HTMLElement>('[data-testid="widget-editor"]')!
    expect([field.style.left, field.style.top]).toEqual(['19px', '19px'])
    setRect({ x: 80, y: 50, width: 180, height: 24 })
    await flushMicrotasks()
    expect(mounted.root.querySelector('[data-testid="widget-editor"]')).toBe(field)
    expect([field.style.left, field.style.top]).toEqual(['79px', '49px'])
    expect([...field.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(['one', 'two'])
    mounted.unmount()
  })

  it('opens Repeat choices without a field or header and stores a keyboard pick as one undo', async () => {
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-menu', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'Root', nodes: { n0: { id: 'n0', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
        body: { id: 'body', name: 'Body', nodes: { source: { id: 'source', type: 'Source', values: {} } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
          boundary: { body: [{ kind: 'output', id: 'result', binds: { kind: 'port', node: 'source', port: 'result' } }] } },
      }, view: { graphs: {} },
    })
    const store = new DocumentStore(loaded.document!, coreCommandRegistry())
    const before = store.doc
    const mounted = mountEditor({ ...editorState({ widgetType: 'COMBO', options: { options: [
      { value: 'gather', label: 'collect into a list' }, { value: 'last', label: 'last value' },
    ] } }, 'gather'), tab: { store } as unknown as Tab,
      target: { kind: 'input', nodeId: 'n0', valueKey: 'choice', repeatPin: { side: 'out', port: 'result' } },
    }, { dispatchEditTo: (_tab, command) => store.dispatch(command) })
    await flushMicrotasks()
    expect(mounted.root.querySelector('input')).toBeNull()
    expect(mounted.root.querySelector('header')).toBeNull()
    expect([...mounted.root.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(['collect into a list', 'last value'])
    const picker = mounted.root.querySelector<HTMLElement>('[role="combobox"]')!
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushMicrotasks()
    expect(store.doc.graphs.g0!.nodes.n0!.region?.outputRoles).toEqual({ result: { kind: 'last' } })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
    mounted.unmount()
  })

  it('edits ordered text choices as one undo without changing the saved value, and discards cancelled drafts', async () => {
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'authored-menu', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Menu', nodes: { n0: { id: 'n0', type: 'Menu', values: { choice: 'outside', index: 7 },
        dynamic: { extra: { members: ['option9'] } },
      } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} },
    })
    const store = new DocumentStore(loaded.document!, coreCommandRegistry())
    const schema: NodeSchema = { type: 'Menu', displayName: 'Menu', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'choice', type: { kind: 'concrete', name: 'COMBO' }, optional: false,
        widget: { widgetType: 'COMBO', editableOptions: true, options: { options: ['schema'] } },
      }],
    }
    const open = () => {
      const spec = elabInputsOf(elaborateInterface(schema, store.doc.graphs.g0!.nodes.n0!))[0]!.spec.widget!
      return mountEditor({ ...editorState(spec, 'outside'), tab: { store } as unknown as Tab,
        target: { kind: 'input', nodeId: 'n0', valueKey: 'choice', optionsTarget: { construct: 'choice' } },
      }, { dispatchEditTo: (_tab, command) => { const outcome = store.dispatch(command); expect(outcome.ok).toBe(true); return outcome } })
    }
    const edit = async (mounted: ReturnType<typeof mountEditor>) => {
      await flushMicrotasks()
      ;[...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Edit options')!.click()
      await flushMicrotasks()
    }
    const fields = (mounted: ReturnType<typeof mountEditor>) => [...mounted.root.querySelectorAll<HTMLInputElement>('.dinkster-text-list-row input')]
    const change = (input: HTMLInputElement, value: string) => {
      input.value = value
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    }
    for (const dismissal of ['cancel', 'outside', 'escape']) {
      const draft = open()
      await edit(draft)
      const before = structuredClone(store.doc)
      change(fields(draft)[0]!, 'Unapplied')
      if (dismissal === 'cancel') draft.root.querySelector<HTMLButtonElement>('[data-testid="combo-menu-cancel"]')!.click()
      else if (dismissal === 'escape') fields(draft)[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      else draft.clickAway()
      await flushMicrotasks()
      expect(optionLabels(draft.root)).toEqual(['schema'])
      expect(store.doc).toEqual(before)
      draft.unmount()
    }
    const mounted = open()
    await edit(mounted)
    change(fields(mounted)[0]!, 'Landscape')
    for (const value of ['Portrait', 'Landscape', '', '8']) {
      const last = fields(mounted).at(-1)!
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flushMicrotasks()
      expect(document.activeElement).toBe(fields(mounted).at(-1))
      change(fields(mounted).at(-1)!, value)
    }
    const handle = mounted.root.querySelector<HTMLButtonElement>('[aria-label="Move Portrait"]')!
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(fields(mounted).map((field) => field.value)).toEqual(['Portrait', 'Landscape', 'Landscape', '', '8'])
    expect(mounted.root.querySelector<HTMLButtonElement>('[data-testid="combo-menu-apply"]')!.disabled).toBe(false)
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="combo-menu-apply"]')!.click()
    await flushMicrotasks()
    expect(store.doc.graphs.g0!.nodes.n0!.dynamic?.choice?.options).toEqual(['Portrait', 'Landscape', '8'])
    expect(optionLabels(mounted.root)).toEqual(['Portrait', 'Landscape', '8'])
    expect(store.doc.graphs.g0!.nodes.n0!.values).toEqual({ choice: 'outside', index: 7 })
    expect(store.doc.graphs.g0!.nodes.n0!.dynamic?.extra?.members).toEqual(['option9'])
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0!.nodes.n0!.dynamic?.choice).toBeUndefined()
    expect(store.redo()).toBe(true)
    mounted.unmount()
    const reopened = open()
    await edit(reopened)
    expect(fields(reopened).map((field) => field.value)).toEqual(['Portrait', 'Landscape', '8'])
    for (const button of [...reopened.root.querySelectorAll<HTMLButtonElement>('[aria-label^="Remove "]')]) button.click()
    expect(reopened.root.querySelector<HTMLButtonElement>('[data-testid="combo-menu-apply"]')!.disabled).toBe(false)
    reopened.root.querySelector<HTMLButtonElement>('[data-testid="combo-menu-apply"]')!.click()
    await flushMicrotasks()
    expect(store.doc.graphs.g0!.nodes.n0!.dynamic?.choice?.options).toEqual([])
    expect(store.doc.graphs.g0!.nodes.n0!.values.choice).toBe('outside')
    reopened.unmount()
  })

  it.each(['ordinary', 'remote', 'multi', 'no-owner'])('does not expose authored-menu controls for %s combos', async (kind) => {
    const spec = {
      widgetType: kind === 'multi' ? 'MULTI_COMBO' : 'COMBO',
      ...(kind === 'ordinary' ? {} : { editableOptions: true as const }),
      options: { options: ['schema'] },
      ...(kind === 'remote' ? { remote: { route: '/choices' } } : {}),
    }
    const ed = editorState(spec, kind === 'multi' ? ['schema'] : 'schema')
    const mounted = mountEditor({ ...ed, target: { kind: 'input', nodeId: 'n0', valueKey: 'choice',
      ...(kind === 'no-owner' ? {} : { optionsTarget: { construct: 'choice' } }),
    } }, { backendForTab: () => ({ scopedClient: { remoteChoiceAuthority: () => 0, remoteChoices: async () => ['schema'] } }) } as unknown as Partial<AppState>)
    await flushMicrotasks()
    expect(mounted.root.querySelector('[data-testid="combo-authoring"]')).toBeNull()
    expect(optionLabels(mounted.root)).toEqual(['schema'])
    mounted.unmount()
  })

  it('commits mixed scalar options without string or boolean coercion', async () => {
    const choices = ['auto', 8, 10, '8', true, 1, false]
    const widgetRegistry = createWidgetRegistry()
    registerCoreWidgets(widgetRegistrationDoors(widgetRegistry))
    for (const [index, value] of choices.entries()) {
      const mounted = mountEditor(editorState({ widgetType: 'COMBO', options: { options: choices } }, value), { widgetRegistry } as Partial<AppState>)
      await flushMicrotasks()
      expect(mounted.root.querySelectorAll('.combo-option')[index]?.getAttribute('aria-selected')).toBe('true')
      mounted.root.querySelectorAll<HTMLElement>('.combo-option')[index]!.click()
      expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        command: 'node.setValue', params: expect.objectContaining({ value }),
      }))
      mounted.unmount()
    }
  })

  it('MULTI_COMBO preserves order and duplicate multiplicity and commits empty arrays', async () => {
    const mounted = mountEditor(editorState({
      widgetType: 'MULTI_COMBO',
      options: { options: ['alpha', 'beta'], chip: true },
    }, ['beta', 'alpha', 'beta']))
    await flushMicrotasks()

    expect([...mounted.root.querySelectorAll<HTMLElement>('[data-testid="multi-combo-value"]')].map((row) => row.textContent)).toEqual(['beta', 'alpha', 'beta'])
    expect(mounted.root.querySelector('[data-testid="multi-combo-dropdown"]')?.getAttribute('data-chip')).toBe('true')
    mounted.root.querySelectorAll<HTMLElement>('[data-testid="multi-combo-option"]')[1]!.click()
    expect([...mounted.root.querySelectorAll<HTMLElement>('[data-testid="multi-combo-value"]')].map((row) => row.textContent)).toEqual(['beta', 'alpha', 'beta', 'beta'])
    mounted.root.querySelector<HTMLElement>('[data-testid="multi-combo-clear"]')!.click()
    mounted.root.querySelector<HTMLElement>('[data-testid="multi-combo-apply"]')!.click()
    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      command: 'node.setValue', params: expect.objectContaining({ value: [] }),
    }))
    mounted.unmount()
  })

  it('MULTI_COMBO keeps static OOV values visible and marks remote snapshot misses as warnings', async () => {
    const staticMounted = mountEditor(editorState({
      widgetType: 'MULTI_COMBO', options: { options: ['alpha'] },
    }, ['outside']))
    await flushMicrotasks()
    expect(staticMounted.root.querySelector('[data-testid="multi-combo-value"]')?.getAttribute('data-oov')).toBe('error')
    staticMounted.unmount()

    const request = deferred<readonly string[]>()
    const remoteChoices = vi.fn(() => request.promise)
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const remoteMounted = mountEditor(editorState({
      widgetType: 'MULTI_COMBO', options: {}, remote: { route: '/api/choices/providers' },
    }, ['outside']), {
      backendForTab: () => ({ scopedClient }),
    } as unknown as Partial<AppState>)
    request.resolve(['remote-a'])
    await flushMicrotasks()
    await flushMicrotasks()
    expect(remoteMounted.root.querySelector('[data-testid="multi-combo-dropdown"]')?.getAttribute('data-remote')).toBe('ready')
    expect(remoteMounted.root.querySelector('[data-testid="multi-combo-value"]')?.getAttribute('data-oov')).toBe('warning')
    expect(remoteChoices).toHaveBeenCalledWith('/api/choices/providers', expect.objectContaining({ refresh: false }))
    remoteMounted.unmount()
  })

  it('MULTI_COMBO commits edits while retaining an authoritative static OOV value', async () => {
    const widgetRegistry = createWidgetRegistry()
    registerCoreWidgets(widgetRegistrationDoors(widgetRegistry))
    const mounted = mountEditor(editorState({
      widgetType: 'MULTI_COMBO', options: { options: ['alpha'] },
    }, ['outside']), { widgetRegistry } as Partial<AppState>)
    await flushMicrotasks()
    mounted.root.querySelector<HTMLElement>('[data-testid="multi-combo-option"]')!.click()
    mounted.root.querySelector<HTMLElement>('[data-testid="multi-combo-apply"]')!.click()
    await flushMicrotasks()
    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      command: 'node.setValue', params: expect.objectContaining({ value: ['outside', 'alpha'] }),
    }))
    expect(mounted.onClose).toHaveBeenCalledOnce()
    mounted.unmount()
  })

  it('keeps the editor and prior options when delayed refresh advancement rejects', async () => {
    const initial = deferred<readonly string[]>()
    const refresh = deferred<readonly string[]>()
    const completion = deferred<never>()
    const remoteChoices = vi.fn().mockReturnValueOnce(initial.promise).mockReturnValueOnce(refresh.promise)
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const mounted = mountEditor(editorState({
      widgetType: 'MULTI_COMBO', options: {},
      remote: { route: '/api/choices/models', refreshButton: true },
    }, ['old-a']), {
      backendForTab: () => ({ scopedClient }),
      prepareComboRefresh: () => undefined,
      completeComboRefresh: () => completion.promise,
    } as unknown as Partial<AppState>)
    try {
      initial.resolve(['old-a', 'old-b'])
      await vi.waitFor(() => expect(optionLabels(mounted.root)).toEqual(['old-a', 'old-b']))
      mounted.root.querySelector<HTMLButtonElement>('[data-testid="multi-combo-refresh"]')!.click()
      refresh.resolve(['new-a'])
      await vi.waitFor(() => expect(optionLabels(mounted.root)).toEqual(['new-a']))
      expect(mounted.onClose).not.toHaveBeenCalled()
      completion.reject(new Error('Command transport unavailable'))
      await vi.waitFor(() => expect(mounted.root.textContent).toContain('Could not refresh'))
      expect(optionLabels(mounted.root)).toEqual(['old-a', 'old-b'])
      expect(mounted.onClose).not.toHaveBeenCalled()
      expect(mounted.root.querySelector('[data-testid="multi-combo-value"]')?.textContent).toBe('old-a')
    } finally { mounted.unmount() }
  })

  it('MULTI_COMBO refresh policy commits one list and closes the synchronized editor', async () => {
    const initial = deferred<readonly string[]>()
    const refresh = deferred<readonly string[]>()
    const remoteChoices = vi.fn().mockReturnValueOnce(initial.promise).mockReturnValueOnce(refresh.promise)
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const tab = {
      store: { doc: { graphs: { g0: { nodes: { n0: { values: { choice: ['old'] } } } } } } },
    } as unknown as Tab
    const mounted = mountEditor({ ...editorState({
      widgetType: 'MULTI_COMBO', options: {},
      remote: { route: '/api/choices/models', refreshButton: true, controlAfterRefresh: 'last' },
    }, ['old']), tab }, { backendForTab: () => ({ scopedClient }) } as unknown as Partial<AppState>)
    initial.resolve(['old'])
    await flushMicrotasks()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="multi-combo-refresh"]')!.click()
    refresh.resolve(['new-a', 'new-b'])
    await flushMicrotasks()
    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(tab, {
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'n0', inputId: 'choice', value: ['new-b'] },
    })
    expect(mounted.onClose).toHaveBeenCalledOnce()
    mounted.unmount()
  })

  it('MULTI_COMBO refresh policy preserves an intervening local draft edit', async () => {
    const initial = deferred<readonly string[]>()
    const refresh = deferred<readonly string[]>()
    const remoteChoices = vi.fn().mockReturnValueOnce(initial.promise).mockReturnValueOnce(refresh.promise)
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const tab = {
      store: { doc: { graphs: { g0: { nodes: { n0: { values: { choice: ['old'] } } } } } } },
    } as unknown as Tab
    const mounted = mountEditor({ ...editorState({
      widgetType: 'MULTI_COMBO', options: {},
      remote: { route: '/api/choices/models', refreshButton: true, controlAfterRefresh: 'first' },
    }, ['old']), tab }, { backendForTab: () => ({ scopedClient }) } as unknown as Partial<AppState>)
    initial.resolve(['old', 'draft'])
    await flushMicrotasks()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="multi-combo-refresh"]')!.click()
    mounted.root.querySelectorAll<HTMLButtonElement>('[data-testid="multi-combo-option"]')[1]!.click()
    refresh.resolve(['new-a'])
    await flushMicrotasks()
    expect(mounted.dispatchEditTo).not.toHaveBeenCalled()
    expect(mounted.onClose).not.toHaveBeenCalled()
    expect([...mounted.root.querySelectorAll<HTMLElement>('[data-testid="multi-combo-value"]')].map((row) => row.textContent))
      .toEqual(['old', 'draft'])
    mounted.unmount()
  })

  it('filters searchable text by a case-insensitive substring', () => {
    expect(filterComboOptions(options, ' MODEL ')).toEqual(options)
    expect(filterComboOptions(options, 'beta')).toEqual([options[1]])
  })

  it('filters presentation metadata and canonical values without changing results', () => {
    expect(filterComboOptions(options, 'baseline')).toEqual([options[0]])
    expect(filterComboOptions(options, 'quality')).toEqual([options[1]])
    expect(filterComboOptions(options, 'dinkster.gamma')).toEqual([options[2]])
  })

  it('exposes direct folder children and global leaf matches while searching', () => {
    expect(comboMenuEntries(options, [], '')).toEqual([
      { kind: 'folder', label: 'Models', path: ['Models'] },
      { kind: 'option', option: options[2] },
    ])
    expect(comboMenuEntries(options, ['Models'], '')).toEqual([
      { kind: 'folder', label: 'Fast', path: ['Models', 'Fast'] },
      { kind: 'folder', label: 'Quality', path: ['Models', 'Quality'] },
    ])
    expect(comboMenuEntries(options, ['Models', 'Fast'], '')).toEqual([
      { kind: 'option', option: options[0] },
    ])
    expect(comboMenuEntries(options, ['Models'], 'gamma')).toEqual([
      { kind: 'option', option: options[2] },
    ])
  })

  it('renders source-gated scrolling through WidgetEditor interactions', async () => {
    const scrollIntoView = scrollSpy()
    const values = Array.from({ length: 30 }, (_, index) => `option-${index}`)
    const ed: WidgetEditorState = {
      tab: {} as Tab,
      graphId: 'g0',
      target: { kind: 'input', nodeId: 'n0', valueKey: 'choice' },
      label: 'Choice',
      spec: { widgetType: 'COMBO', options: { options: values } },
      multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      initial: values[20],
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => (
      <WidgetEditor
        app={{
          backendForTab: () => ({ protocol: 'v1', scopedClient: { remoteChoiceAuthority: () => 0 } }),
          backendsTick: { get: () => 0, subscribe: () => () => {} },
        } as unknown as AppState}
        ed={ed}
        viewport={() => ({ x: 0, y: 0, scale: 1 })}
        onClose={() => {}}
      />
    ), root)

    await flushMicrotasks()
    expect(root.querySelector('.combo-option.active')?.textContent).toBe(values[20])
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })

    scrollIntoView.mockClear()
    const option = root.querySelectorAll<HTMLElement>('.combo-option')[2]!
    option.dispatchEvent(new MouseEvent('mouseenter'))
    await flushMicrotasks()
    expect(option.classList.contains('active')).toBe(true)
    expect(scrollIntoView).not.toHaveBeenCalled()

    const search = root.querySelector<HTMLInputElement>('[data-testid="combo-search"]')!
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    await flushMicrotasks()
    expect(root.querySelector('.combo-option.active')?.textContent).toBe(values.at(-1))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })

    unmount()
  })

  it('commits a static option selected in the DOM and preserves a numeric value', async () => {
    const mounted = mountEditor(editorState(
      { widgetType: 'COMBO', options: { options: ['alpha', [7, 'Seven']] } },
      'alpha',
    ))
    await flushMicrotasks()

    const rows = mounted.root.querySelectorAll<HTMLElement>('.combo-option')
    expect([...rows].map((row) => row.textContent)).toEqual(['alpha', 'Seven'])
    rows[1]!.click()

    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      command: 'node.setValue',
      params: expect.objectContaining({ value: 7 }),
    }))
    expect(typeof mounted.dispatchEditTo.mock.calls[0]![1].params.value).toBe('number')
    mounted.unmount()
  })

  it('selects a DynamicCombo option on its direct owner', async () => {
    const mounted = mountEditor({
      ...editorState({ widgetType: 'COMBO', options: { options: ['fit', 'crop'] } }, 'fit'),
      target: {
        kind: 'input',
        nodeId: 'resize',
        valueKey: 'choice',
        selector: { construct: 'choice' },
      },
    })
    await flushMicrotasks()

    mounted.root.querySelectorAll<HTMLButtonElement>('[data-testid="combo-option"]')[1]!.click()

    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), {
      command: 'dynamic.selectOption',
      params: { graphId: 'g0', nodeId: 'resize', construct: 'choice', option: 'crop' },
    })
    mounted.unmount()
  })

  it('renders labels and info, navigates folders, and commits the canonical value', async () => {
    const mounted = mountEditor(editorState({
      widgetType: 'COMBO',
      options: { options: [
        { value: 'dinkster.plain', label: 'plain', info: 'Root option' },
        { value: 'dinkster.euler', label: 'euler', info: 'Euler sampler', folder: 'Solvers/Basic' },
      ] },
    }, 'dinkster.plain'))
    await flushMicrotasks()

    expect(optionLabels(mounted.root)).toEqual(['plainRoot option'])
    expect(mounted.root.querySelector('.combo-option-info')?.textContent).toBe('Root option')
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="combo-folder"]')!.click()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="combo-folder"]')!.click()
    expect(optionLabels(mounted.root)).toEqual(['eulerEuler sampler'])
    expect(mounted.root.querySelector('.combo-option-info')?.textContent).toBe('Euler sampler')
    expect(mounted.root.querySelector('[data-testid="combo-folder-navigation"]')?.textContent).toContain('Solvers / Basic')
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="combo-option"]')!.click()

    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: 'dinkster.euler' }),
    }))
    mounted.unmount()
  })

  it('opens and backs out of folders from the search keyboard', async () => {
    const mounted = mountEditor(editorState({
      widgetType: 'COMBO',
      options: { options: [{ value: 'dinkster.euler', label: 'euler', folder: 'Solvers' }] },
    }, 'dinkster.euler'))
    await flushMicrotasks()
    const search = mounted.root.querySelector<HTMLInputElement>('[data-testid="combo-search"]')!
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(optionLabels(mounted.root)).toEqual(['euler'])
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))
    expect(mounted.root.querySelector('[data-testid="combo-folder"]')?.textContent).toContain('Solvers')
    expect(mounted.dispatchEditTo).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('MULTI_COMBO displays labels while committing canonical values', async () => {
    const mounted = mountEditor(editorState({
      widgetType: 'MULTI_COMBO',
      options: { options: [{ value: 'dinkster.euler', label: 'euler' }] },
    }, ['dinkster.euler']))
    await flushMicrotasks()
    expect(mounted.root.querySelector('[data-testid="multi-combo-value"]')?.textContent).toBe('euler')
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="multi-combo-option"]')!.click()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="multi-combo-apply"]')!.click()
    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: ['dinkster.euler', 'dinkster.euler'] }),
    }))
    mounted.unmount()
  })

  it('remote COMBO transitions loading static fallback to ready remote replacement', async () => {
    vi.useFakeTimers()
    const request = deferred<readonly string[]>()
    const revisit = deferred<readonly string[]>()
    const remoteChoices = vi.fn().mockReturnValueOnce(request.promise).mockReturnValueOnce(revisit.promise)
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const state = editorState({
      widgetType: 'COMBO',
      options: { options: ['static-fallback'] },
      remote: { route: '/api/choices/models', refreshButton: true, refreshMs: 1 },
    }, 'selected-oov')
    const app = {
      backendForTab: () => ({ scopedClient }),
      completeComboRefresh: () => {},
    } as unknown as Partial<AppState>
    const mounted = mountEditor(state, app)

    expect(optionLabels(mounted.root)).toEqual(['selected-oov', 'static-fallback'])
    expect(mounted.root.textContent).not.toContain('Loading options')
    await vi.advanceTimersByTimeAsync(199)
    expect(mounted.root.textContent).not.toContain('Loading options')
    await vi.advanceTimersByTimeAsync(1)
    expect(mounted.root.querySelector('.combo-status')?.textContent).toBe('Loading options...')
    request.resolve(['remote-b', 'remote-a'])
    await vi.advanceTimersByTimeAsync(300)
    await flushMicrotasks()
    expect(optionLabels(mounted.root)).toEqual(['selected-oov', 'remote-b', 'remote-a'])
    expect(remoteChoices).toHaveBeenCalledWith('/api/choices/models', expect.objectContaining({ refresh: false }))
    mounted.unmount()

    const reopened = mountEditor(state, app)
    expect(optionLabels(reopened.root)).toEqual(['selected-oov', 'remote-b', 'remote-a'])
    const kept = reopened.root.querySelectorAll('.combo-option')[2]
    await vi.advanceTimersByTimeAsync(700)
    expect(reopened.root.textContent).not.toContain('Loading options')
    expect(reopened.root.textContent).not.toContain('Refreshing options')
    revisit.resolve(['new', 'remote-b', 'remote-a'])
    await flushMicrotasks()
    expect(optionLabels(reopened.root)).toEqual(['selected-oov', 'new', 'remote-b', 'remote-a'])
    expect(reopened.root.querySelectorAll('.combo-option')[3]).toBe(kept)
    expect(reopened.dispatchEditTo).not.toHaveBeenCalled()
    reopened.unmount()
  })

  it.each([
    ['COMBO', 'filtered', 'combo-search', 'remote-refresh', 'match'],
    ['COMBO', 'unfiltered', 'combo-search', 'remote-refresh', ''],
    ['MULTI_COMBO', 'filtered', 'multi-combo-search', 'multi-combo-refresh', 'match'],
    ['MULTI_COMBO', 'unfiltered', 'multi-combo-search', 'multi-combo-refresh', ''],
  ] as const)('remote %s keeps a valid highlight when %s refresh results shrink', async (widgetType, _kind, searchId, refreshId, query) => {
    const initial = deferred<readonly string[]>()
    const refresh = deferred<readonly string[]>()
    const remoteChoices = vi.fn()
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(refresh.promise)
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const mounted = mountEditor(editorState({
      widgetType,
      options: {},
      remote: { route: '/api/choices/models', refreshButton: true },
    }, widgetType === 'COMBO' ? 'match-a' : []), {
      backendForTab: () => ({ scopedClient }),
      prepareComboRefresh: () => undefined,
      completeComboRefresh: () => {},
    } as unknown as Partial<AppState>)

    initial.resolve(['match-a', 'match-b', 'match-c', 'match-d'])
    await flushMicrotasks()
    const search = mounted.root.querySelector<HTMLInputElement>(`[data-testid="${searchId}"]`)!
    if (query !== '') {
      search.value = query
      search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    }
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    expect(mounted.root.querySelector('.combo-option.active')?.textContent).toBe('match-d')

    mounted.root.querySelector<HTMLButtonElement>(`[data-testid="${refreshId}"]`)!.click()
    refresh.resolve(['match-a', 'match-b'])
    await flushMicrotasks()

    const active = mounted.root.querySelector<HTMLElement>('.combo-option.active')
    expect(active?.textContent).toBe('match-b')
    expect(active?.getAttribute('aria-selected')).toBe('true')
    mounted.unmount()
  })

  it('declared choices offer Refresh only after an answer and retain Default through empty and failed answers', async () => {
    const [state, setState] = createSignal<RowListLookupState>({ kind: 'loading' })
    provideRowListLookups(() => ({ state, refresh: () => setState({ kind: 'loading' }) }))
    const mounted = mountEditor({ ...editorState({ widgetType: 'COMBO', options: {}, default: 'fallback' }, 'saved'),
      inRow: { look: 'flat-title', nodeTop: 0, nodeBottom: 100, storedAtOpen: 'saved' },
    })
    try {
      await flushMicrotasks()
      const filter = mounted.root.querySelector('input')
      expect(mounted.root.textContent).toContain('Loading options')
      expect(mounted.root.querySelector('[data-action="refresh"]')).toBeNull()
      setState({ kind: 'ready', options: [{ value: 'saved', label: 'Saved option' }], refreshing: false })
      await flushMicrotasks()
      expect(mounted.root.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe('Saved option')
      expect(mounted.root.querySelector('[data-action="refresh"]')?.textContent).toBe('Refresh')
      setState({ kind: 'ready', options: [], refreshing: false })
      await flushMicrotasks()
      expect(mounted.root.textContent).toContain('No options available')
      expect(mounted.root.querySelector('.dinkster-canvas-side-controls')?.textContent).toBe('Defaultfallback')
      expect(mounted.root.querySelector('.dinkster-canvas-side-messages')?.textContent).toContain('Savedsaved')
      mounted.root.querySelector<HTMLButtonElement>('[data-action="refresh"]')!.click()
      expect(mounted.root.querySelector('[data-action="refresh"]')).toBeNull()
      setState({ kind: 'unavailable', reason: 'failed', refreshing: false })
      await flushMicrotasks()
      expect(mounted.root.querySelector('[data-action="retry"]')?.textContent).toBe('Try again')
      expect(mounted.root.querySelector('.dinkster-canvas-side-controls')?.textContent).toBe('Defaultfallback')
      expect(mounted.root.querySelector('input')).toBe(filter)
      expect(mounted.dispatchEditTo).not.toHaveBeenCalled()
      mounted.root.querySelector<HTMLButtonElement>('.dinkster-canvas-side-link')!.click()
      await flushMicrotasks()
      expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), {
        command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'choice', value: 'fallback' },
      })
    } finally {
      mounted.unmount()
      provideRowListLookups(undefined)
    }
  })

  it('remote choices use the in-row loading, refresh and retry path without changing the saved value', async () => {
    vi.useFakeTimers()
    const first = deferred<readonly string[]>()
    const refresh = deferred<readonly string[]>()
    const remoteChoices = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(refresh.promise)
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const mounted = mountEditor({ ...editorState({
      widgetType: 'COMBO',
      options: { options: ['static-fallback'] },
      remote: { route: '/api/choices/models', refreshButton: true },
    }, 'remote-a'), inRow: { look: 'flat-title', nodeTop: 0, nodeBottom: 100, storedAtOpen: 'remote-a' } }, {
      backendForTab: () => ({ scopedClient }),
      prepareComboRefresh: () => undefined,
      completeComboRefresh: () => {},
    } as unknown as Partial<AppState>)
    expect(mounted.root.textContent).not.toContain('Loading options')
    await vi.advanceTimersByTimeAsync(200)
    expect(mounted.root.textContent).toContain('Loading options')
    expect(mounted.root.querySelector('[role="option"]')).toBeNull()
    expect(mounted.root.querySelector('[data-editor-surface="popover"]')).toBeNull()
    first.resolve(['remote-a', 'remote-b'])
    await vi.advanceTimersByTimeAsync(300)
    await flushMicrotasks()

    mounted.root.querySelector<HTMLButtonElement>('[data-action="refresh"]')!.click()
    expect(mounted.root.textContent).toContain('Refreshing options')
    refresh.reject(new Error('offline'))
    await flushMicrotasks()
    expect([...mounted.root.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(['remote-a', 'remote-b'])
    expect(mounted.root.textContent).toContain('Could not refresh')
    expect(mounted.root.querySelector('[data-action="retry"]')?.textContent).toBe('Try again')
    expect(mounted.dispatchEditTo).not.toHaveBeenCalled()
    const filter = mounted.root.querySelector<HTMLInputElement>('input')!
    filter.value = 'remote-b'
    filter.dispatchEvent(new InputEvent('input', { bubbles: true }))
    filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushMicrotasks()
    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), {
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'choice', value: 'remote-b' },
    })
    mounted.unmount()
  })

  it.each([
    ['first', 'new-a'],
    ['last', 'new-c'],
  ] as const)('manual refresh policy %s publishes then applies one CAS value write', async (controlAfterRefresh, expected) => {
    const initial = deferred<readonly string[]>()
    const refresh = deferred<readonly string[]>()
    const remoteChoices = vi.fn()
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(refresh.promise)
    const completeComboRefresh = vi.fn()
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const tab = {
      store: { doc: { graphs: { g0: { nodes: { n0: { values: { choice: 'old' } } } } } } },
    } as unknown as Tab
    const ed = { ...editorState({
      widgetType: 'COMBO', options: {},
      remote: {
        route: '/api/choices/models', refreshButton: true, controlAfterRefresh,
        timeoutMs: 3210, maxRetries: 1, refreshMs: 99,
      },
    }, 'old'), tab }
    const mounted = mountEditor(ed, {
      backendForTab: () => ({ scopedClient }),
      prepareComboRefresh: vi.fn(), completeComboRefresh,
    } as unknown as Partial<AppState>)
    initial.resolve(['old'])
    await flushMicrotasks()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="remote-refresh"]')!.click()
    refresh.resolve(['new-a', 'new-b', 'new-c'])
    await flushMicrotasks()

    expect(optionLabels(mounted.root)).toEqual(['old', 'new-a', 'new-b', 'new-c'])
    expect(remoteChoices).toHaveBeenLastCalledWith('/api/choices/models', expect.objectContaining({
      refresh: true, timeoutMs: 3210, maxRetries: 1, refreshMs: 99,
    }))
    expect(mounted.dispatchEditTo).toHaveBeenCalledTimes(1)
    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(tab, {
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'n0', inputId: 'choice', value: expected },
    })
    expect(completeComboRefresh).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it.each([false, true])('manual refresh retains refusal and closes only accepted multi=%s', async (multi) => {
    const outcome = deferred<ReturnType<DocumentStore['dispatch']>>()
    const dispatchEditTo = vi.fn().mockReturnValueOnce(outcome.promise).mockReturnValue({ ok: true, diagnostics: [] })
    const remoteChoices = vi.fn().mockResolvedValue(['first', 'last'])
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const tab = { store: { doc: { graphs: { g0: { nodes: { n0: { values: { choice: 'old' } } } } } } } } as unknown as Tab
    const mounted = mountEditor({ ...editorState({
      widgetType: multi ? 'MULTI_COMBO' : 'COMBO', options: {},
      remote: { route: '/api/choices/models', refreshButton: true, controlAfterRefresh: 'last' },
    }, multi ? ['old'] : 'old'), tab }, { backendForTab: () => ({ scopedClient }), dispatchEditTo } as unknown as Partial<AppState>)
    await flushMicrotasks()
    const refreshId = multi ? 'multi-combo-refresh' : 'remote-refresh'
    mounted.root.querySelector<HTMLButtonElement>(`[data-testid="${refreshId}"]`)!.click()
    await flushMicrotasks()
    expect(mounted.root.querySelector('[inert]')).not.toBeNull()
    expect(mounted.onClose).not.toHaveBeenCalled()
    outcome.resolve({ ok: false, diagnostics: [{ severity: 'error', origin: 'command', code: 'refused', message: 'Refresh refused' }] })
    await flushMicrotasks()
    expect(mounted.root.querySelector('[data-testid="widget-commit-error"]')?.textContent).toBe('Refresh refused')
    if (multi) expect(mounted.root.querySelector('[data-testid="multi-combo-values"]')?.textContent).toBe('old')
    mounted.root.querySelector<HTMLButtonElement>(`[data-testid="${refreshId}"]`)!.click()
    await flushMicrotasks()
    expect(mounted.onClose).toHaveBeenCalledTimes(multi ? 1 : 0)
    if (!multi) {
      expect(mounted.root.querySelector('[inert]')).toBeNull()
      expect(mounted.root.querySelector('[data-testid="widget-commit-error"]')).toBeNull()
    }
    mounted.unmount()
  })

  it('manual refresh policy preserves an intervening user edit and automatic demand never advances', async () => {
    const initial = deferred<readonly string[]>()
    const refresh = deferred<readonly string[]>()
    const remoteChoices = vi.fn()
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(refresh.promise)
    const values = { choice: 'old' }
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const tab = {
      store: { doc: { graphs: { g0: { nodes: { n0: { values } } } } } },
    } as unknown as Tab
    const mounted = mountEditor({ ...editorState({
      widgetType: 'COMBO', options: {},
      remote: { route: '/api/choices/models', refreshButton: true, controlAfterRefresh: 'first' },
    }, 'old'), tab }, {
      backendForTab: () => ({ scopedClient }),
      prepareComboRefresh: vi.fn(), completeComboRefresh: vi.fn(),
    } as unknown as Partial<AppState>)
    initial.resolve(['automatic-a', 'automatic-b'])
    await flushMicrotasks()
    expect(mounted.dispatchEditTo).not.toHaveBeenCalled()

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="remote-refresh"]')!.click()
    values.choice = 'user-edit'
    refresh.resolve(['new-a', 'new-b'])
    await flushMicrotasks()
    expect(mounted.dispatchEditTo).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('remote COMBO permanent initial failure is unavailable with fallback and authoritative OOV value', async () => {
    const remoteChoices = vi.fn(async () => { throw new Error('remote choices shape: duplicate string') })
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const mounted = mountEditor(editorState({
      widgetType: 'COMBO',
      options: { options: ['static-fallback'] },
      remote: { route: '/api/choices/models', refreshButton: true },
    }, 'selected-oov'), {
      backendForTab: () => ({ scopedClient }),
    } as unknown as Partial<AppState>)
    await flushMicrotasks()

    expect(optionLabels(mounted.root)).toEqual(['selected-oov', 'static-fallback'])
    expect(mounted.root.querySelector('.combo-status')?.textContent).toBe('Could not load options')
    const selected = mounted.root.querySelector<HTMLElement>('.combo-option')!
    selected.click()
    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: 'selected-oov' }),
    }))
    mounted.unmount()
  })

  it.each(['initial', 'refresh'])('remote COMBO publishes pending %s options after an equivalent session rebind', async (phase) => {
    const pending = deferred<readonly string[]>()
    const remoteChoices = phase === 'initial'
      ? vi.fn(() => pending.promise)
      : vi.fn().mockResolvedValueOnce(['previous']).mockReturnValueOnce(pending.promise)
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const state = editorState({
      widgetType: 'COMBO', options: { options: ['fallback'] },
      remote: { route: '/api/choices/models', refreshButton: true },
    }, 'selected')
    const doc = { graphs: { g0: { nodes: { n0: { values: { choice: 'selected' } } } } } }
    state.tab = { store: { doc } } as unknown as Tab
    const mounted = mountEditor(state, {
      backendForTab: () => ({ scopedClient }),
      prepareComboRefresh: () => undefined,
      completeComboRefresh: () => undefined,
    } as unknown as Partial<AppState>)
    try {
      if (phase === 'refresh') {
        await vi.waitFor(() => expect(optionLabels(mounted.root)).toEqual(['selected', 'previous']))
        mounted.root.querySelector<HTMLButtonElement>('[data-testid="remote-refresh"]')!.click()
      }
      state.tab = { ...state.tab, store: { doc } } as unknown as Tab
      pending.resolve(['fresh-b', 'fresh-a'])
      await vi.waitFor(() => expect(optionLabels(mounted.root)).toEqual(['selected', 'fresh-b', 'fresh-a']))
      expect(mounted.root.querySelector('[data-testid="combo-dropdown"]')?.getAttribute('data-remote')).toBe('ready')
    } finally { mounted.unmount() }
  })

  it('remote COMBO leaves loading after current authority abort and can demand again', async () => {
    const first = deferred<readonly string[]>()
    const remoteChoices = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(['remote-after-invalidation'])
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => 0 }
    const mounted = mountEditor(editorState({
      widgetType: 'COMBO',
      options: { options: ['static-fallback'] },
      remote: { route: '/api/choices/models', refreshButton: true },
    }, 'selected-oov'), {
      backendForTab: () => ({ scopedClient }),
      completeComboRefresh: () => {},
    } as unknown as Partial<AppState>)
    first.reject(new DOMException('schema generation changed', 'AbortError'))
    await flushMicrotasks()
    expect(mounted.root.querySelector('.combo-status')?.textContent).toBe('Could not load options')

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="remote-refresh"]')!.click()
    await flushMicrotasks()
    await flushMicrotasks()
    expect(optionLabels(mounted.root)).toEqual(['selected-oov', 'remote-after-invalidation'])
    expect(remoteChoices).toHaveBeenCalledTimes(2)
    mounted.unmount()
  })

  it('remote COMBO retires ready options when backend choice authority changes', async () => {
    let authority = 0
    let notify = (_value: number): void => {}
    const remoteChoices = vi.fn()
      .mockResolvedValueOnce(['retired-remote'])
      .mockRejectedValueOnce(new Error('schema refetch failed'))
    const scopedClient = { remoteChoices, remoteChoiceAuthority: () => authority }
    const mounted = mountEditor(editorState({
      widgetType: 'COMBO',
      options: { options: ['static-fallback'] },
      remote: { route: '/api/choices/models', refreshButton: true },
    }, 'selected-oov'), {
      backendForTab: () => ({ scopedClient }),
      backendsTick: {
        get: () => authority,
        subscribe: (listener: (value: number) => void) => {
          notify = listener
          return () => {}
        },
      },
      completeComboRefresh: () => {},
    } as unknown as Partial<AppState>)
    await flushMicrotasks()
    expect(optionLabels(mounted.root)).toEqual(['selected-oov', 'retired-remote'])

    authority += 1
    notify(authority)
    await flushMicrotasks()
    expect(mounted.root.querySelector('[data-testid="combo-dropdown"]')?.getAttribute('data-remote')).toBe('static')
    expect(optionLabels(mounted.root)).toEqual(['selected-oov', 'static-fallback'])

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="remote-refresh"]')!.click()
    await flushMicrotasks()
    expect(mounted.root.querySelector('.combo-status')?.textContent).toBe('Could not load options')
    expect(optionLabels(mounted.root)).toEqual(['selected-oov', 'static-fallback'])
    mounted.unmount()
  })

  it('moves the static highlight with ArrowDown and ArrowUp and commits it with Enter', async () => {
    const mounted = mountEditor(editorState(
      { widgetType: 'COMBO', options: { options: ['alpha', [7, 'Seven'], 'gamma'] } },
      'alpha',
    ))
    await flushMicrotasks()
    const search = mounted.root.querySelector<HTMLInputElement>('[data-testid="combo-search"]')!

    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(mounted.root.querySelector('.combo-option.active')?.textContent).toBe('Seven')
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: 7 }),
    }))
    expect(typeof mounted.dispatchEditTo.mock.calls[0]![1].params.value).toBe('number')
    mounted.unmount()
  })

  it('renders an empty static COMBO and Enter cannot commit a value', async () => {
    const mounted = mountEditor(editorState({ widgetType: 'COMBO', options: { options: [] } }, undefined))
    await flushMicrotasks()
    expect(mounted.root.querySelector('.combo-status')?.textContent).toBe('No options available')

    mounted.root.querySelector<HTMLInputElement>('[data-testid="combo-search"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    expect(mounted.dispatchEditTo).not.toHaveBeenCalled()
    expect(mounted.onClose).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('clamps FLOAT editor commits to min and max without quantizing to step', async () => {
    for (const [raw, expected] of [['-20', -2], ['20', 3], ['1.25', 1.25]] as const) {
      const mounted = mountEditor(editorState(
        { widgetType: 'FLOAT', options: { min: -2, max: 3, step: 1 } },
        0,
      ))
      await flushMicrotasks()
      const input = mounted.root.querySelector<HTMLInputElement>('.widget-editor input')!
      input.value = raw
      mounted.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-commit"]')!.click()
      expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        params: expect.objectContaining({ value: expected }),
      }))
      mounted.unmount()
    }
  })

  it('commits an unbounded FLOAT as-is and still refuses non-finite input', async () => {
    const mounted = mountEditor(editorState({ widgetType: 'FLOAT', options: { step: 1 } }, 0))
    await flushMicrotasks()
    const input = mounted.root.querySelector<HTMLInputElement>('.widget-editor input')!
    const commit = mounted.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-commit"]')!
    input.value = 'Infinity'
    commit.click()
    expect(mounted.dispatchEditTo).not.toHaveBeenCalled()
    expect(mounted.root.querySelector('[data-testid="widget-editor-error"]')?.textContent).toBe('Enter a number.')

    input.value = '20.25'
    commit.click()
    expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: 20.25 }),
    }))
    mounted.unmount()
  })

  it('commits nested object and array values through the raw JSON fallback', async () => {
    for (const [raw, expected] of [
      ['{"nested":{"enabled":true,"items":[1,2]}}', { nested: { enabled: true, items: [1, 2] } }],
      ['[1,{"name":"two"},[3]]', [1, { name: 'two' }, [3]]],
    ] as const) {
      const state = { ...editorState(undefined, null), multiline: true }
      const mounted = mountEditor(state)
      await flushMicrotasks()
      const textarea = mounted.root.querySelector<HTMLTextAreaElement>('.widget-editor textarea')!
      textarea.value = raw
      mounted.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-commit"]')!.click()
      expect(mounted.dispatchEditTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        params: expect.objectContaining({ value: expected }),
      }))
      mounted.unmount()
    }
  })

})

describe('combo render window', () => {
  const step = Math.floor(COMBO_RENDER_CAP / 2)

  it('caps rendered rows for a huge COMBO and keeps a deep initial value visible with paging rows', async () => {
    const values = Array.from({ length: 1000 }, (_, index) => `option-${index}`)
    const mounted = mountEditor(editorState({ widgetType: 'COMBO', options: { options: values } }, 'option-500'))
    await flushMicrotasks()

    expect(mounted.root.querySelectorAll('.combo-option')).toHaveLength(COMBO_RENDER_CAP)
    expect(mounted.root.querySelector('.combo-option.active')?.textContent).toBe('option-500')
    expect(mounted.root.querySelector('[data-testid="combo-earlier"]')?.textContent).toBe('300 earlier options')
    expect(mounted.root.querySelector('[data-testid="combo-more"]')?.textContent).toBe('400 more options - type to narrow')
    mounted.unmount()
  })

  it('paging rows jump the highlight across the window boundary', async () => {
    const values = Array.from({ length: 1000 }, (_, index) => `option-${index}`)
    const mounted = mountEditor(editorState({ widgetType: 'COMBO', options: { options: values } }, 'option-500'))
    await flushMicrotasks()

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="combo-more"]')!.click()
    await flushMicrotasks()
    expect(mounted.root.querySelector('.combo-option.active')?.textContent).toBe('option-600')
    expect(optionLabels(mounted.root)[0]).toBe('option-450')

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="combo-earlier"]')!.click()
    await flushMicrotasks()
    expect(mounted.root.querySelector('.combo-option.active')?.textContent).toBe('option-449')
    expect(optionLabels(mounted.root)[0]).toBe('option-150')
    mounted.unmount()
  })

  it('pointer hover over a rendered row never shifts the window', async () => {
    const values = Array.from({ length: 1000 }, (_, index) => `option-${index}`)
    const mounted = mountEditor(editorState({ widgetType: 'COMBO', options: { options: values } }, 'option-500'))
    await flushMicrotasks()
    const firstRow = mounted.root.querySelector<HTMLElement>('.combo-option')!
    expect(firstRow.textContent).toBe('option-300')

    // Re-anchoring on hover would rebuild the rows starting at option-150,
    // moving the list under the stationary pointer.
    firstRow.dispatchEvent(new MouseEvent('mouseenter'))
    await flushMicrotasks()
    expect(mounted.root.querySelector('.combo-option.active')?.textContent).toBe('option-300')
    expect(mounted.root.querySelector<HTMLElement>('.combo-option')).toBe(firstRow)
    expect(mounted.root.querySelector('[data-testid="combo-earlier"]')?.textContent).toBe('300 earlier options')
    mounted.unmount()
  })

  it('narrowing the query below the cap renders every match without paging rows', async () => {
    const values = Array.from({ length: 1000 }, (_, index) => `option-${index}`)
    const mounted = mountEditor(editorState({ widgetType: 'COMBO', options: { options: values } }, 'option-500'))
    await flushMicrotasks()
    const search = mounted.root.querySelector<HTMLInputElement>('[data-testid="combo-search"]')!

    search.value = 'option-99'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()
    // option-99 plus option-990 through option-999
    expect(mounted.root.querySelectorAll('.combo-option')).toHaveLength(11)
    expect(mounted.root.querySelector('[data-testid="combo-earlier"]')).toBeNull()
    expect(mounted.root.querySelector('[data-testid="combo-more"]')).toBeNull()
    mounted.unmount()
  })

})
