import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { createSignal, emptyBoard, exposedKey, SharedBoardSession, type BoardCardItem, type CollabConnection, type CollabConnectionEvent, type CollabSessionDescriptor, type Json, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import { BoardCard } from '../src/BoardCard.js'
import { AppView } from '../src/AppView.js'
import { applyCardInputs } from '../src/board-workspace.js'
import { WORKFLOW_MEDIA_TYPE } from '../src/app-state.js'
import { activeProjectId } from '../src/projects.js'
import { useSignal } from '../src/solid-adapter.js'
import { PresenceChannel, PRESENCE_VERSION } from '../src/collab-presence.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('runs exposed buttons through their canvas command and compares inputs without storing divider changes', async () => {
  const schema: NodeSchema = { type: 'Compare', displayName: 'Compare', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'action', optional: false, type: { kind: 'wildcard' },
      widget: { widgetType: 'BUTTON', options: { display_name: 'Inspect images', command: 'fixture.inspect' }, default: null } },
    ...['left', 'right'].map((id) => ({ kind: 'input' as const, id, optional: false, type: { kind: 'wildcard' as const },
      widget: { widgetType: 'ASSET', options: {}, default: null } })),
    { kind: 'editor', id: 'comparison', widget: { widgetType: 'IMAGECOMPARE', options: { fromInputs: true }, reads: { image_a: 'left', image_b: 'right' } } }],
  }
  const app = createWorkflowApp([schema])
  app.settings.set('features.appView.enabled', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('createImageBitmap', async () => ({ width: 300, height: 150, close() {} }))
  const invoked: (Json | undefined)[] = []
  app.commands.register({ id: 'fixture.inspect', label: 'Inspect images', run: (payload) => { invoked.push(payload) } })
  const backend = app.backends.get()[0]!
  vi.spyOn(backend.connection, 'fetchAssetBytes').mockResolvedValue(new Uint8Array([1, 2, 3]).buffer)
  const entry = (inputId: string) => ({ graphId: 'g0', nodeId: 'n0', inputId })
  const asset = (letter: string) => ({ digest: `blake3:${letter.repeat(64)}`, mediaType: 'image/png', name: `${letter}.png`, size: 3, virtualPath: `${letter}.png` })
  await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'compare', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Compare', nodes: { n0: { id: 'n0', type: schema.type,
      values: { left: asset('a'), right: asset('b') } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
    view: { graphs: {} }, ext: { 'dinkster.exposed': ['action', 'comparison'].map(entry) } }, 'Compare')
  const tab = app.activeTab()!
  const before = JSON.stringify(tab.store.doc)
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'compare', scope: 'local', name: 'Compare',
    digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(before)
  const card: BoardCardItem = { id: 'compare', kind: 'workflow', name: 'Compare', source: { kind: 'library', recordId: 'compare' },
    rect: { x: 0, y: 0, width: 340, height: 400 }, values: {} }
  const board = app.boards.open({ ...emptyBoard(), items: { compare: card }, order: [card.id] }, 'Compare', backend.baseUrl)
  const root = document.createElement('div')
  document.body.append(root)
  let dispose = render(() => <BoardCard app={app} entry={board} card={card} onRemove={() => undefined} />, root)
  try {
    for (const surface of ['board', 'app']) {
      if (surface === 'app') { dispose(); dispose = render(() => <AppView app={app} />, root) }
      await vi.waitFor(() => expect(root.querySelector('.node-image-compare')?.getAttribute('data-images')).toBe('2'))
      expect(root.querySelector('.app-view-readonly')).toBeNull()
      const button = [...root.querySelectorAll('button')].find((element) => element.textContent === 'Inspect images')!
      button.click()
      expect(invoked.at(-1)).toEqual({ value: null, target: { kind: 'input', ...entry('action') } })
      const dividerRow = [...root.querySelectorAll<HTMLElement>('.dinkster-canvas-editor-field-slot')].find((element) => element.textContent?.includes('wipe divider (%)'))!
      dividerRow.querySelector<HTMLButtonElement>('.dinkster-canvas-closed-row-open')!.click()
      const divider = root.querySelector<HTMLInputElement>('input[aria-label="wipe divider (%)"]')!
      expect(divider).not.toBeNull()
      divider.value = '27'
      divider.dispatchEvent(new Event('input', { bubbles: true }))
      divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      expect(dividerRow.textContent).toContain('27')
      expect(JSON.stringify(tab.store.doc)).toBe(before)
      expect((board.session.doc.items[card.id] as BoardCardItem).values).toEqual({})
    }
  } finally { dispose(); app.dispose() }
})

it('records into the exposed node value on both surfaces and retires pending recordings after an external change', async () => {
  const schema: NodeSchema = { type: 'Capture', displayName: 'Capture', category: 'test', source: 'v3', isOutputNode: false,
    body: ['AUDIO_RECORD', 'WEBCAM'].map((widgetType) => ({ kind: 'input', id: widgetType, optional: false,
      type: { kind: 'wildcard' }, widget: { widgetType, options: {}, default: null } })) }
  const app = createWorkflowApp([schema])
  app.settings.set('features.appView.enabled', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const stop = vi.fn()
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }),
    addEventListener() {}, removeEventListener() {} } })
  vi.stubGlobal('MediaRecorder', class {
    state = 'inactive'
    mimeType = 'audio/webm'
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['recorded audio'], { type: this.mimeType }) })
      this.onstop?.()
    }
  })
  const backend = app.backends.get()[0]!
  const clip = { digest: `blake3:${'d'.repeat(64)}`, mediaType: 'audio/webm', name: 'recording.webm', size: 14, virtualPath: 'recording.webm' }
  const upload = vi.spyOn(backend.connection, 'uploadMediaAsset').mockResolvedValue(clip)
  const entry = (inputId: string) => ({ graphId: 'g0', nodeId: 'n0', inputId })
  const source = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'capture', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Capture', nodes: { n0: { id: 'n0', type: schema.type, values: {} } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} },
    ext: { 'dinkster.exposed': ['AUDIO_RECORD', 'WEBCAM'].map(entry) } }
  await app.openDocument(source, 'Capture')
  const tab = app.activeTab()!
  const before = JSON.stringify(tab.store.doc)
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'capture', scope: 'local', name: 'Capture',
    digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(before)
  const card: BoardCardItem = { id: 'capture', kind: 'workflow', name: 'Capture', source: { kind: 'library', recordId: 'capture' },
    rect: { x: 0, y: 0, width: 340, height: 700 }, values: {} }
  const board = app.boards.open({ ...emptyBoard(), items: { capture: card }, order: [card.id] }, 'Capture', backend.baseUrl)
  const root = document.createElement('div')
  document.body.append(root)
  const onOpen = vi.fn()
  let dispose = render(() => {
    const doc = useSignal(board.session.document)
    return <BoardCard app={app} entry={board} card={doc().items[card.id] as BoardCardItem} onOpen={onOpen} onRemove={() => undefined} />
  }, root)
  try {
    for (const surface of ['board', 'app']) {
      if (surface === 'app') { dispose(); dispose = render(() => <AppView app={app} />, root) }
      const values = () => surface === 'app' ? tab.store.doc.graphs['g0']!.nodes['n0']!.values
        : applyCardInputs(tab.store.doc, (board.session.doc.items[card.id] as BoardCardItem).values, app.registryForTab(tab)!.resolve).graphs['g0']!.nodes['n0']!.values
      await vi.waitFor(() => expect(root.querySelector('button[aria-label="Record"]')).not.toBeNull())
      expect(root.querySelector('.app-view-readonly')).toBeNull()
      root.querySelector('.dinkster-canvas-editor')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      expect(onOpen).not.toHaveBeenCalled()
      root.querySelector<HTMLButtonElement>('button[aria-label="Record"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('button[aria-label="Stop"]')).not.toBeNull())
      root.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click()
      await vi.waitFor(() => expect(values()['AUDIO_RECORD']).toEqual(clip))
      expect(values()['WEBCAM']).toBeUndefined()
      if (surface === 'board') { expect(JSON.stringify(tab.store.doc)).toBe(before); board.session.undo() }
      else tab.store.undo()
      await vi.waitFor(() => expect(values()['AUDIO_RECORD']).toBeUndefined())
      let finish!: (value: typeof clip) => void
      upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      root.querySelector<HTMLButtonElement>('button[aria-label="Record"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('button[aria-label="Stop"]')).not.toBeNull())
      root.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click()
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      const external = { ...clip, digest: `blake3:${'e'.repeat(64)}`, name: 'external.webm' }
      if (surface === 'board') board.session.dispatch({ command: 'board.card.input', params: { id: card.id, input: entry('AUDIO_RECORD'), value: external } })
      else app.dispatchEditTo(tab, { command: 'node.setValue', params: { ...entry('AUDIO_RECORD'), value: external } })
      finish(clip)
      await vi.waitFor(() => expect(root.textContent).toContain('external.webm'))
      expect(values()['AUDIO_RECORD']).toEqual(external)
      if (surface === 'board') { expect(JSON.stringify(tab.store.doc)).toBe(before); board.session.undo() }
      else tab.store.undo()
    }
    expect(stop).toHaveBeenCalled()
  } finally { dispose(); app.dispose() }
})

it('edits exposed save destinations through the canvas choosers and keeps summary-only fields quiet', async () => {
  const input = (id: string, widgetType: string, value: Json) => ({ kind: 'input' as const, id, optional: false,
    type: { kind: 'concrete' as const, name: widgetType }, widget: { widgetType, options: {}, default: value } })
  const schema: NodeSchema = { type: 'Destinations', displayName: 'Destinations', category: 'test', source: 'v3', isOutputNode: false,
    body: [input('mount', 'MOUNT', 'output'), input('name', 'STRING', 'first'),
      { kind: 'editor', id: 'destination', widget: { widgetType: 'SAVE_TARGET', options: {}, writes: { mount: 'mount', name: 'name' } } },
      input('notes', 'MARKDOWN', '# Notes\nDetails'), input('layers', 'COMPOSITOR', {}), input('custom', 'PACK_FIELD', 'not a usable field')],
  }
  const app = createWorkflowApp([schema])
  app.settings.set('features.appView.enabled', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const backend = app.backends.get()[0]!
  vi.spyOn(backend.connection, 'fetchModelSettings').mockResolvedValue({ locations: [] } as never)
  vi.spyOn(backend.connection, 'fetchMountSettings').mockResolvedValue({ activeOutputMount: 'output', mountChangesAllowed: false,
    mounts: [{ id: 'output', mode: 'readwrite', state: 'ready' }, { id: 'alternate', mode: 'readwrite', state: 'ready' }] })
  const entry = (inputId: string) => ({ graphId: 'g0', nodeId: 'n0', inputId, ...(inputId === 'layers' ? { label: 'Compositor' } : {}) })
  const source = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'destinations', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Destinations', nodes: { n0: { id: 'n0', type: schema.type, values: { mount: null, name: 'first' } } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} },
    ext: { 'dinkster.exposed': ['destination', 'mount', 'notes', 'layers', 'custom'].map(entry) } }
  await app.openDocument(source, 'Destinations')
  const tab = app.activeTab()!
  const before = JSON.stringify(tab.store.doc)
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'destinations', scope: 'local', name: 'Destinations',
    digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(before)
  const card: BoardCardItem = { id: 'destinations', kind: 'workflow', name: 'Destinations', source: { kind: 'library', recordId: 'destinations' },
    rect: { x: 0, y: 0, width: 340, height: 350 }, values: {} }
  const board = app.boards.open({ ...emptyBoard(), items: { destinations: card }, order: [card.id] }, 'Destinations', backend.baseUrl)
  const root = document.createElement('div')
  document.body.append(root)
  let dispose = render(() => {
    const doc = useSignal(board.session.document)
    return <BoardCard app={app} entry={board} card={doc().items[card.id] as BoardCardItem} onRemove={() => undefined} />
  }, root)
  try {
    for (const surface of ['board', 'app']) {
      if (surface === 'app') { dispose(); dispose = render(() => <AppView app={app} />, root) }
      await vi.waitFor(() => expect(root.querySelector('[aria-label="Edit destination"]')).not.toBeNull())
      for (const kind of ['core.markdown', 'core.compositor']) {
        const row = root.querySelector(`[data-widget-view="${kind}"]`)!.closest('.app-view-row')!
        expect(row.querySelector('button, input, .app-view-hint, [data-tooltip-label]')).toBeNull()
      }
      const notes = root.querySelector('[data-widget-view="core.markdown"]')!
      expect(notes.querySelector('h1')?.textContent).toBe('Notes')
      expect(notes.querySelector('p')?.textContent).toBe('Details')
      expect(root.querySelector('[data-widget-view="core.compositor"]')?.textContent).toBe('Run to load layers')
      expect(root.textContent).toContain('Edit on the canvas')
      expect(root.textContent).not.toContain('PACK_FIELD')
      expect(root.textContent).not.toContain('not a usable field')
      root.querySelector<HTMLButtonElement>('[aria-label="Edit destination"]')!.click()
      const dialog = () => document.querySelector('[data-testid="exposed-editor-space"]')!
      await vi.waitFor(() => expect(dialog()?.querySelector('input')).not.toBeNull())
      const mount = await vi.waitFor(() => {
        const button = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent?.includes('Outputs'))
        expect(button).toBeDefined()
        return button!
      })
      mount.click()
      await vi.waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull())
      ;[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((button) => button.textContent === 'alternate')!.click()
      const prefix = dialog().querySelector<HTMLInputElement>('input')!
      prefix.value = 'renders/asymmetric'
      prefix.dispatchEvent(new Event('input', { bubbles: true }))
      prefix.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      const values = () => surface === 'app' ? tab.store.doc.graphs['g0']!.nodes['n0']!.values
        : applyCardInputs(tab.store.doc, (board.session.doc.items[card.id] as BoardCardItem).values, app.registryForTab(tab)!.resolve).graphs['g0']!.nodes['n0']!.values
      await vi.waitFor(() => expect(values()).toMatchObject({ mount: 'alternate', name: 'renders/asymmetric' }))
      expect(values()['destination']).toBeUndefined()
      dialog().querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click()
      if (surface === 'board') { expect(JSON.stringify(tab.store.doc)).toBe(before); board.session.undo() }
      else tab.store.undo()
      expect(values()).toMatchObject({ mount: null, name: 'first' })
      root.querySelector<HTMLButtonElement>('[aria-label="Edit mount"]')!.click()
      await vi.waitFor(() => expect(document.querySelector('[data-editor-surface="in-row-list"]')).not.toBeNull())
      await vi.waitFor(() => expect([...document.querySelectorAll('[role="option"]')].some((button) => button.textContent?.includes('alternate'))).toBe(true))
      expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Default output folder')
      ;[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((button) => button.textContent?.includes('alternate'))!.click()
      await vi.waitFor(() => expect(values()['mount']).toBe('alternate'))
      if (surface === 'board') { expect(JSON.stringify(tab.store.doc)).toBe(before); board.session.undo() }
      else tab.store.undo()
    }
  } finally { dispose(); app.dispose() }
})

it('chooses secrets on cards and in App View without storing credentials or accepting stale chooser writes', async () => {
  const schema: NodeSchema = { type: 'SecretCard', displayName: 'Secrets', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'credential', displayName: 'Credential', optional: false, secret: true,
      type: { kind: 'concrete', name: 'STRING' }, widget: { widgetType: 'SECRET', options: {}, default: 'original' } }],
  }
  const app = createWorkflowApp([schema])
  app.settings.set('features.appView.enabled', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const backend = app.backends.get()[0]!
  const principal = createSignal(0)
  Object.defineProperty(backend.connection, 'principalGeneration', { value: principal })
  const presence = { name: 'original', set: true, source: 'account' as const, fallback: false, canManageDeployment: false }
  const names = vi.spyOn(backend.connection, 'fetchSecretNames').mockResolvedValue({ names: ['original', 'saved'], canManageDeployment: false })
  vi.spyOn(backend.connection, 'fetchSecretPresence').mockResolvedValue(presence)
  const save = vi.spyOn(backend.connection, 'saveSecret').mockRejectedValue(new Error('Never display this server detail'))
  const input = { graphId: 'g0', nodeId: 'n0', inputId: 'credential' }
  const source = { format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'secret-source', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Secrets', nodes: { n0: { id: 'n0', type: schema.type, values: {} } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} }, ext: { 'dinkster.exposed': [input] } }
  await app.openDocument(source, 'Secrets')
  const tab = app.activeTab()!
  const before = JSON.stringify(tab.store.doc)
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'secret-source', scope: 'local', name: 'Secrets',
    digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(before)
  const card: BoardCardItem = { id: 'secrets', kind: 'workflow', name: 'Secrets', source: { kind: 'library', recordId: 'secret-source' },
    rect: { x: 0, y: 0, width: 340, height: 188 }, values: {} }
  const board = app.boards.open({ ...emptyBoard(), items: { secrets: card }, order: ['secrets'] }, 'Secrets', backend.baseUrl)
  const root = document.createElement('div')
  document.body.append(root)
  let dispose = render(() => {
    const doc = useSignal(board.session.document)
    return <BoardCard app={app} entry={board} card={doc().items[card.id] as BoardCardItem} onRemove={() => undefined} />
  }, root)
  const dialog = () => document.querySelector<HTMLDialogElement>('dialog')!
  const button = (label: string) => [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === label)!
  const open = async () => {
    await vi.waitFor(() => expect(root.querySelector('[data-testid="exposed-widget-editor"]')).not.toBeNull())
    root.querySelector<HTMLButtonElement>('[data-testid="exposed-widget-editor"]')!.click()
    await vi.waitFor(() => expect(dialog()?.querySelector('input[type="password"]')).not.toBeNull())
  }
  try {
    for (const surface of ['board', 'app']) {
      if (surface === 'app') { dispose(); dispose = render(() => <AppView app={app} />, root) }
      await open()
      const password = dialog().querySelector<HTMLInputElement>('input[type="password"]')!
      expect(password.value).toBe('')
      password.value = 'typed-credential'
      password.dispatchEvent(new Event('input', { bubbles: true }))
      button('Save secret').click()
      await vi.waitFor(() => expect(dialog().textContent).toContain('Could not save this secret.'))
      expect(dialog().textContent).not.toContain('Never display this server detail')
      expect(dialog().textContent).not.toContain('typed-credential')
      expect(password.value).toBe('typed-credential')
      button('Cancel').click()
      await Promise.resolve()
      let finishNames!: (value: { names: readonly string[]; canManageDeployment: boolean }) => void
      names.mockImplementationOnce(() => new Promise((resolve) => { finishNames = resolve }))
      root.querySelector<HTMLButtonElement>('[data-testid="exposed-widget-editor"]')!.click()
      expect(dialog().querySelector('input[type="password"]')).not.toBeNull()
      expect(dialog().querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe('')
      const name = dialog().querySelector<HTMLInputElement>('input[role="combobox"]')!
      name.click()
      const savedOption = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === 'saved')!
      const keptOption = savedOption()
      expect(keptOption).toBeDefined()
      finishNames({ names: ['added', 'original', 'saved'], canManageDeployment: false })
      await vi.waitFor(() => expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toContain('added'))
      expect(savedOption()).toBe(keptOption)
      savedOption().click()
      await vi.waitFor(() => expect(button('Use secret')?.disabled).toBe(false))
      expect(dialog().querySelector('input[role="combobox"]')).toBe(name)
      expect(dialog().textContent).not.toContain('Loading')
      button('Use secret').click()
      await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
      if (surface === 'board') {
        const values = (board.session.doc.items[card.id] as BoardCardItem).values
        expect(values[exposedKey(input)]).toBe('saved')
        expect(JSON.stringify(tab.store.doc)).toBe(before)
        expect(applyCardInputs(tab.store.doc, values, app.registryForTab(tab)!.resolve).graphs['g0']!.nodes['n0']!.values['credential']).toBe('saved')
        board.session.undo()
        expect((board.session.doc.items[card.id] as BoardCardItem).values).toEqual({})
      } else {
        expect(tab.store.doc.graphs['g0']!.nodes['n0']!.values['credential']).toBe('saved')
        tab.store.undo()
        expect(JSON.stringify(tab.store.doc)).toBe(before)
      }
      await open()
      let release!: (value: typeof presence) => void
      save.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      const stalePassword = dialog().querySelector<HTMLInputElement>('input[type="password"]')!
      const staleName = dialog().querySelector<HTMLInputElement>('input[role="combobox"]')!
      staleName.value = 'must-not-commit'
      staleName.dispatchEvent(new Event('input', { bubbles: true }))
      stalePassword.value = 'stale-credential'
      stalePassword.dispatchEvent(new Event('input', { bubbles: true }))
      button('Save secret').click()
      principal.update((generation) => generation + 1)
      await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
      release(presence)
      await Promise.resolve(); await Promise.resolve()
      expect(JSON.stringify(tab.store.doc)).toBe(before)
      expect((board.session.doc.items[card.id] as BoardCardItem).values).toEqual({})
      expect(stalePassword.value).toBe('')
    }
  } finally { dispose(); app.dispose() }
})

it('commits an exposed editor and its writable companions atomically without changing the saved source', async () => {
  const boolean = (id: string, readOnly = false) => ({ kind: 'input' as const, id, optional: false, readOnly,
    type: { kind: 'concrete' as const, name: 'BOOLEAN' }, widget: { widgetType: 'BOOLEAN', options: {}, default: false } })
  const schema: NodeSchema = { type: 'EditorCard', displayName: 'Editor', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'group', id: 'curves', keys: { kind: 'numbered', prefix: 'curve', start: 0, pad: 0 },
      grows: 'link', minMembers: 1, maxMembers: 2, member: [
        { kind: 'input', id: 'state', optional: false, type: { kind: 'concrete', name: 'CURVE' },
          widget: { widgetType: 'CURVE', options: {}, default: { interpolation: 'linear', points: [{ position: 0, value: 0.2 }, { position: 1, value: 0.7 }] } } },
        { kind: 'editor', id: 'edit', widget: { widgetType: 'CURVE', options: {}, writes: { state: 'state' } } },
      ] },
    boolean('strict'), boolean('locked', true), boolean('wired'), boolean('unrelated')],
  }
  const producer: NodeSchema = { type: 'FlagSource', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'flag', type: { kind: 'concrete', name: 'BOOLEAN' } }],
  }
  const app = createWorkflowApp([schema, producer])
  app.settings.set('features.appView.enabled', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const input = (inputId: string) => ({ graphId: 'g0', nodeId: 'n0', inputId })
  const source = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'editor-source', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Editor', nodes: {
      n0: { id: 'n0', type: schema.type, values: { strict: false, locked: false, wired: false, unrelated: false } },
      producer: { id: 'producer', type: producer.type, values: {} },
    }, links: { wire: { id: 'wire', from: { node: 'producer', port: 'flag' }, to: { node: 'n0', port: 'wired' } } },
    nets: {}, reroutes: {}, nextOrdinal: 2 } }, view: { graphs: {} }, ext: {
      'dinkster.exposed': [input('strict'), { ...input('curves.curve0.edit'), label: 'Curve' }],
    },
  }
  try {
    await app.openDocument(source, 'Saved source')
    const saved = app.activeTab()!
    const before = JSON.stringify(saved.store.doc)
    const backend = app.backendForTab(saved)
    const card: BoardCardItem = { id: 'editor', kind: 'workflow', name: 'Editor', source: { kind: 'library', recordId: 'source' },
      rect: { x: 0, y: 0, width: 340, height: 188 }, values: {} }
    const board = app.boards.open({ ...emptyBoard(), items: { editor: card }, order: ['editor'] }, 'Editors', backend.baseUrl)
    const snapshot = applyCardInputs(saved.store.doc, Object.fromEntries(['strict', 'locked', 'wired', 'unrelated']
      .map((key) => [exposedKey(input(key)), true])), app.registryForTab(saved)!.resolve)
    expect(snapshot.graphs['g0']!.nodes['n0']!.values).toMatchObject({ strict: true, locked: false, wired: false, unrelated: false })
    const editor = app.createBoardCardEditorTab(board, card.id, snapshot)
    expect(app.tabs.get()).not.toContain(editor)
    expect(app.backendForTab(editor)).toBe(backend)
    expect(app.registryForTab(editor)).toBe(app.registryForTab(saved))
    expect(app.executionForTab(editor)).toBeUndefined()
    expect((await app.dispatchEditTo(editor, { command: 'node.setValue', params: { ...input('strict'), value: false } })).ok).toBe(true)
    expect(editor.store.doc.graphs['g0']!.nodes['n0']!.values['strict']).toBe(false)
    expect(snapshot.graphs['g0']!.nodes['n0']!.values['strict']).toBe(true)
    expect(JSON.stringify(saved.store.doc)).toBe(before)
    expect((board.session.doc.items[card.id] as BoardCardItem).values).toEqual({})
    vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'source', scope: 'local', name: 'Editor',
      digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
    vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(before)
    const root = document.createElement('div')
    document.body.append(root)
    const openWorkflow = vi.fn()
    let dispose = render(() => {
      const doc = useSignal(board.session.document)
      return <BoardCard app={app} entry={board} card={doc().items[card.id] as BoardCardItem} onOpen={openWorkflow} onRemove={() => undefined} />
    }, root)
    const editCurve = async () => {
      await vi.waitFor(() => expect(root.querySelector('[aria-label="Edit Curve"]')).not.toBeNull())
      root.querySelector<HTMLButtonElement>('[aria-label="Edit Curve"]')!.click()
      const dialog = () => document.querySelector('[data-testid="exposed-editor-space"]')!
      await vi.waitFor(() => expect(dialog()).not.toBeNull())
      dialog().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      expect(openWorkflow).not.toHaveBeenCalled()
      for (const chosen of ['Step', 'Linear']) {
        const trigger = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('interpolation'))!
        trigger.click()
        await vi.waitFor(() => expect(document.querySelector('.dinkster-canvas-editor-choice-list')).not.toBeNull())
        const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((button) => button.textContent?.trim() === chosen)!
        option.click()
        await vi.waitFor(() => expect(dialog()).not.toBeNull())
      }
      dialog().querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click()
    }
    try {
      await editCurve()
      const curveValues = (board.session.doc.items[card.id] as BoardCardItem).values
      expect(curveValues[exposedKey(input('curves.curve0.state'))]).toEqual({
        interpolation: 'linear', points: [{ position: 0, value: 0.2 }, { position: 1, value: 0.7 }],
      })
      const projected = applyCardInputs(saved.store.doc, curveValues, app.registryForTab(saved)!.resolve).graphs['g0']!.nodes['n0']!
      expect(projected.dynamic?.['curves']?.members).toEqual(['curve0'])
      expect(projected.values['curves.curve0.state']).toEqual(curveValues[exposedKey(input('curves.curve0.state'))])
      expect(projected.values['curves.curve0.edit']).toBeUndefined()
      board.session.undo()
      expect((board.session.doc.items[card.id] as BoardCardItem).values[exposedKey(input('curves.curve0.state'))]).toMatchObject({ interpolation: 'step' })
      expect(JSON.stringify(saved.store.doc)).toBe(before)
      dispose()
      dispose = render(() => <AppView app={app} />, root)
      await editCurve()
      expect(saved.store.doc.graphs['g0']!.nodes['n0']!.values['curves.curve0.state']).toMatchObject({ interpolation: 'linear' })
      expect(saved.store.doc.graphs['g0']!.nodes['n0']!.dynamic?.['curves']?.members).toEqual(['curve0'])
      expect(saved.store.doc.graphs['g0']!.nodes['n0']!.values['curves.curve0.edit']).toBeUndefined()
      saved.store.undo()
      expect(saved.store.doc.graphs['g0']!.nodes['n0']!.values['curves.curve0.state']).toMatchObject({ interpolation: 'step' })
    } finally { dispose() }
  } finally { app.dispose() }
})

it('shows only other humans in this source, keeps arrival order and follows the selected visitor without editing the Board', async () => {
  const app = createWorkflowApp()
  const backend = app.backends.get()[0]!
  const source = { format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'visited-workflow', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Scene', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 } }, view: { graphs: {} } }
  const record = vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'scene', scope: 'local', name: 'Scene',
    digest: `blake3:${'a'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(JSON.stringify(source))
  const local = app.boards.open(emptyBoard(), 'Visitors', backend.baseUrl)
  const id = await app.boards.placeCard(local.id, { project: activeProjectId(), baseUrl: backend.baseUrl,
    kind: 'workflow', source: { kind: 'library', recordId: 'scene' }, name: 'Scene' }, { x: 0, y: 0 })
  const descriptor: CollabSessionDescriptor = { protocolVersion: 1, sessionId: 'visitors', scope: 'local',
    documentKind: 'board', documentId: local.id, revision: 0, snapshotRevision: 0 }
  let receive: (event: CollabConnectionEvent) => void = () => undefined
  const connection: CollabConnection = {
    sessionId: descriptor.sessionId, postOp: async () => { throw new Error('Presence must not edit the Board') },
    fetchSnapshot: async () => ({ document: local.session.doc, revision: 0 }),
    fetchOps: async () => ({ kind: 'ops', ops: [] }), putSnapshot: async () => ({ kind: 'ok' }),
    sendPresence: () => undefined, onEvent: (listener) => { receive = listener; return () => { receive = () => undefined } }, close: () => undefined,
  }
  const session = new SharedBoardSession(connection, local.session.doc, 0, descriptor, { actorId: app.collabActorId })
  let now = 0
  const presence = new PresenceChannel(session, app.collabActorId, { now: () => ++now })
  const entry = { ...local, session, shared: { descriptor, session, presence } }
  app.boards.entries.set([entry])
  const before = JSON.stringify(session.doc)
  const announce = (actorId: string, name: string, overrides: Record<string, Json> = {}) => receive({ kind: 'presence', actorId,
    payload: { v: PRESENCE_VERSION, graph: 'g0', selection: [], identity: { kind: 'human', displayName: name },
      workflow: { source: { kind: 'library', recordId: 'scene' }, documentId: source.lineage, graphStack: ['g0'], instancePath: [] },
      view: { x: 37, y: -21, w: 640, h: 380 }, ...overrides } })
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <BoardCard app={app} entry={entry} card={session.doc.items[id] as BoardCardItem} onRemove={() => undefined} />, root)
  const summary = () => root.querySelector('.dinkster-board-presence-summary')?.textContent
  const follow = () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Follow')
  try {
    announce(app.collabActorId, 'Me')
    announce('agent', 'Agent', { identity: { kind: 'agent', displayName: 'Agent' } })
    announce('other', 'Elsewhere', { workflow: { source: { kind: 'library', recordId: 'other' }, documentId: 'other', graphStack: ['g0'], instancePath: [] } })
    expect(summary()).toBeUndefined()
    announce('z-first', 'Sam')
    await vi.waitFor(() => expect(follow()).toBeDefined())
    expect(summary()).toBe('Sam is inside')
    follow()!.click()
    await vi.waitFor(() => expect(app.activeTab()?.store.doc.lineage).toBe(source.lineage))
    expect(document.querySelector('[role="menu"]')).toBeNull()
    const tab = app.activeTab()!
    announce('a-second', 'Ana')
    await vi.waitFor(() => expect(summary()).toBe('Sam and Ana are inside'))
    announce('m-third', 'Lee')
    announce('z-first', 'Sam', { view: { x: 99, y: 12, w: 420, h: 300 } })
    await vi.waitFor(() => expect(summary()).toBe('Sam and 2 others are inside'))
    follow()!.click()
    await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(3))
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(items.map((item) => item.textContent)).toEqual(['Sam', 'Ana', 'Lee'])
    items[1]!.click()
    await vi.waitFor(() => expect(app.boardWorkflowJump.get()?.view.view).toEqual({ x: 37, y: -21, width: 640, height: 380 }))
    expect(app.activeTab()).toBe(tab)
    expect(app.tabs.get().filter((candidate) => candidate.store.doc.lineage === source.lineage)).toHaveLength(1)
    expect(document.querySelector('[role="menu"]')).toBeNull()
    receive({ kind: 'presence', actorId: 'z-first', payload: { v: PRESENCE_VERSION, gone: true } })
    await vi.waitFor(() => expect(summary()).toBe('Ana and Lee are inside'))
    record.mockRejectedValue(new Error('Not allowed to open this source'))
    app.backendsTick.update((value) => value + 1)
    await vi.waitFor(() => expect(follow()).toBeUndefined())
    expect(summary()).toBe('Ana and Lee are inside')
    expect(JSON.stringify(session.doc)).toBe(before)
    expect(session.revision).toBe(0)
    expect(session.canUndo).toBe(false)
  } finally { dispose(); presence.dispose(); app.dispose() }
})

it('edits a node choice and follows its branch on cards and in App View without changing the saved source', async () => {
  const amount = (id: string) => ({ kind: 'input' as const, id, optional: false,
    type: { kind: 'concrete' as const, name: 'INT' }, widget: { widgetType: 'INT', options: {}, default: 5 } })
  const schema: NodeSchema = { type: 'ChoiceCard', displayName: 'Choice', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'choice', id: 'mode', displayName: 'Shape', required: true, default: 'wide', shared: [],
      options: [{ key: 'wide', label: 'Wide', rows: [amount('width')] },
        { key: 'tall', label: 'Tall', rows: [amount('height'),
          { kind: 'editor', id: 'camera', widget: { widgetType: 'CAMERA_ANGLE_VIEW', options: {}, writes: { vertical_angle: 'height' } } },
        ] }] }],
  }
  const app = createWorkflowApp([schema])
  app.settings.set('features.appView.enabled', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const backend = app.backends.get()[0]!
  const input = (inputId: string) => ({ graphId: 'g0', nodeId: 'n0', inputId })
  const source = { format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'choice-source', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Choice', nodes: { n0: { id: 'n0', type: schema.type, values: {}, dynamic: { mode: { selected: 'wide' } } } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} },
    ext: { 'dinkster.exposed': [input('mode.height'), input('mode'), input('mode.width'), input('mode.camera')] },
  }
  const before = JSON.stringify(source)
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'choice', scope: 'local', name: 'Choice',
    digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(before)
  const board = app.boards.open(emptyBoard(), 'Choices', backend.baseUrl)
  const id = await app.boards.placeCard(board.id, { project: activeProjectId(), baseUrl: backend.baseUrl,
    kind: 'workflow', source: { kind: 'library', recordId: 'choice' }, name: 'Choice' }, { x: 0, y: 0 })
  const root = document.createElement('div')
  document.body.append(root)
  let dispose = render(() => {
    const doc = useSignal(board.session.document)
    return <BoardCard app={app} entry={board} card={doc().items[id] as BoardCardItem} onRemove={() => undefined} />
  }, root)
  const choose = async (label: string) => {
    root.querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).not.toBeNull())
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) => element.textContent === label)!
    expect(option).toBeDefined()
    option.click()
  }
  try {
    await vi.waitFor(() => expect(root.querySelector('[role="combobox"]')?.textContent).toContain('Wide'))
    expect(root.textContent).not.toContain('height')
    expect(root.textContent).not.toContain('camera')
    expect(root.querySelector('[data-testid="exposed-widget-editor"]')).toBeNull()
    await choose('Tall')
    await vi.waitFor(() => expect(root.textContent).toContain('height'))
    expect(root.textContent).not.toContain('width')
    expect(root.querySelector('[data-testid="exposed-widget-editor"]')).not.toBeNull()
    const field = root.querySelector<HTMLInputElement>('[role="spinbutton"]')!
    field.value = '37'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect((board.session.doc.items[id] as BoardCardItem).values[exposedKey(input('mode.height'))]).toBe(37))
    await choose('Wide')
    await vi.waitFor(() => expect(root.textContent).toContain('width'))
    await choose('Tall')
    await vi.waitFor(() => expect(root.querySelector<HTMLInputElement>('[role="spinbutton"]')?.value).toBe('37'))
    const card = board.session.doc.items[id] as BoardCardItem
    // Deliberately put a branch override before the selector in stored order.
    const snapshot = applyCardInputs(source as unknown as WorkflowDocument, { [exposedKey(input('mode.height'))]: 37, ...card.values }, () => schema)
    expect(snapshot.graphs['g0']!.nodes['n0']!.dynamic?.['mode']?.selected).toBe('tall')
    expect(snapshot.graphs['g0']!.nodes['n0']!.values['mode']).toBeUndefined()
    expect(snapshot.graphs['g0']!.nodes['n0']!.values['mode.height']).toBe(37)
    expect(JSON.stringify(source)).toBe(before)
    dispose()
    await app.openDocument(snapshot, 'Choice')
    dispose = render(() => <AppView app={app} />, root)
    await choose('Wide')
    await vi.waitFor(() => expect(app.activeTab()!.store.doc.graphs['g0']!.nodes['n0']!.dynamic?.['mode']?.selected).toBe('wide'))
    expect(root.textContent).not.toContain('height')
    expect(root.querySelector('[data-testid="exposed-widget-editor"]')).toBeNull()
    await app.dispatchTo(app.activeTab()!, { command: 'dynamic.selectOption', params: { graphId: 'g0', nodeId: 'n0', construct: 'mode', option: 'tall' } })
    await vi.waitFor(() => expect(root.querySelector('[role="combobox"]')?.textContent).toContain('Tall'))
    expect(root.querySelector<HTMLInputElement>('[role="spinbutton"]')?.value).toBe('37')
    expect(root.querySelector('[data-testid="exposed-widget-editor"]')).not.toBeNull()
    app.activeTab()!.store.undo()
    await vi.waitFor(() => expect(root.querySelector('[role="combobox"]')?.textContent).toContain('Wide'))
  } finally { dispose(); app.dispose() }
})

it.each(['board', 'app'])('refreshes single choices without losing retained options or replacing newer edits (%s)', async (surface) => {
  const schema: NodeSchema = { type: 'Material', displayName: 'Material', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'material', optional: false, type: { kind: 'concrete', name: 'STRING' },
      widget: { widgetType: 'COMBO', options: { options: ['Wood', 'Glass', 'Metal'] },
        remote: { route: '/api/choices/material', refreshButton: true, controlAfterRefresh: 'first' } } }],
  }
  const app = createWorkflowApp([schema])
  app.settings.set('features.appView.enabled', true)
  const backend = app.backends.get()[0]!
  const choices = vi.spyOn(backend.scopedClient, 'remoteChoices').mockResolvedValue(['Wood', 'Glass', 'Metal'])
  const input = { graphId: 'g0', nodeId: 'n0', inputId: 'material' }
  const source = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'single-material', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Material', nodes: { n0: { id: 'n0', type: schema.type, values: { material: 'Metal' } } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} }, ext: { 'dinkster.exposed': [input] } } as unknown as WorkflowDocument
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'material', scope: 'local', name: 'Material',
    digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(JSON.stringify(source))
  const board = app.boards.open(emptyBoard(), 'Material', backend.baseUrl)
  const id = await app.boards.placeCard(board.id, { project: activeProjectId(), baseUrl: backend.baseUrl,
    kind: 'workflow', source: { kind: 'library', recordId: 'material' }, name: 'Material' }, { x: 0, y: 0 })
  await app.openDocument(source, 'Material')
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => {
    const doc = useSignal(board.session.document)
    return surface === 'app' ? <AppView app={app} />
      : <BoardCard app={app} entry={board} card={doc().items[id] as BoardCardItem} onRemove={() => undefined} />
  }, root)
  const trigger = () => root.querySelector<HTMLButtonElement>('[role="combobox"]')!
  const refresh = () => document.querySelector<HTMLButtonElement>('.dinkster-select-refresh button')!
  const value = () => surface === 'app' ? app.activeTab()!.store.doc.graphs['g0']!.nodes['n0']!.values['material']
    : (board.session.doc.items[id] as BoardCardItem).values[exposedKey(input)]
  try {
    await vi.waitFor(() => expect(trigger()?.textContent).toContain('Metal'))
    trigger().click()
    await vi.waitFor(() => expect(refresh()?.disabled).toBe(false))
    choices.mockRejectedValueOnce(new Error('Offline'))
    refresh().click()
    await vi.waitFor(() => expect(document.querySelector('.dinkster-select-refresh-status')?.textContent).toBe('Could not refresh'))
    const glass = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === 'Glass')!
    glass.click()
    await vi.waitFor(() => expect(value()).toBe('Glass'))
    await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull())
    trigger().click()
    await vi.waitFor(() => expect(document.querySelector('.dinkster-select-refresh-status')?.textContent).toBe(''))
    let resolve!: (values: readonly string[]) => void
    choices.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    refresh().click()
    expect(document.querySelector('.dinkster-select-refresh-status')?.textContent).toBe('Refreshing...')
    expect(document.querySelector('[role="option"]')?.getAttribute('aria-disabled')).toBe('true')
    await vi.waitFor(() => expect(typeof resolve).toBe('function'))
    if (surface === 'app') await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { ...input, value: 'Metal' } })
    else board.session.dispatch({ command: 'board.card.inputs', params: { id, values: { [exposedKey(input)]: 'Metal' } } })
    resolve(['Wood', 'Glass', 'Metal'])
    await vi.waitFor(() => expect(document.querySelector('.dinkster-select-refresh-status')?.textContent).toBe(''))
    expect(value()).toBe('Metal')
    refresh().click()
    await vi.waitFor(() => expect(value()).toBe('Wood'))
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(source.graphs['g0']!.nodes['n0']!.values['material']).toBe('Metal')
  } finally { dispose(); app.dispose() }
})

it.each([false, true])('saves each multi-choice tick on cards and App View without changing the saved source (remote=%s)', async (remote) => {
  const schema: NodeSchema = { type: 'Materials', displayName: 'Materials', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'materials', optional: false, type: { kind: 'list', element: { kind: 'concrete', name: 'STRING' } },
      widget: { widgetType: 'MULTI_COMBO', options: { options: ['Wood', 'Glass', 'Metal'], chip: true },
        ...(remote ? { remote: { route: '/api/choices/materials', refreshButton: true, controlAfterRefresh: 'first' as const } } : {}) } }],
  }
  const app = createWorkflowApp([schema])
  app.settings.set('features.appView.enabled', true)
  const backend = app.backends.get()[0]!
  const remoteChoices = vi.spyOn(backend.scopedClient, 'remoteChoices').mockResolvedValue(['Wood', 'Glass', 'Metal'])
  const input = { graphId: 'g0', nodeId: 'n0', inputId: 'materials' }
  const source = { format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'materials-source', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Materials', nodes: { n0: { id: 'n0', type: schema.type, values: { materials: ['Wood', 'Glass', 'Wood'] } } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} }, ext: { 'dinkster.exposed': [input] },
  }
  const before = JSON.stringify(source)
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'materials', scope: 'local', name: 'Materials',
    digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(before)
  const board = app.boards.open(emptyBoard(), 'Materials', backend.baseUrl)
  const id = await app.boards.placeCard(board.id, { project: activeProjectId(), baseUrl: backend.baseUrl,
    kind: 'workflow', source: { kind: 'library', recordId: 'materials' }, name: 'Materials' }, { x: 0, y: 0 })
  const root = document.createElement('div')
  document.body.append(root)
  let dispose = render(() => {
    const doc = useSignal(board.session.document)
    return <BoardCard app={app} entry={board} card={doc().items[id] as BoardCardItem} onRemove={() => undefined} />
  }, root)
  const open = async () => {
    root.querySelector<HTMLButtonElement>('[data-testid="exposed-multi-choice"]')!.click()
    await vi.waitFor(() => expect([...document.querySelectorAll('[role="option"]')].some((option) => option.textContent?.trim() === 'Metal')).toBe(true))
  }
  const choose = async (name: string) => {
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((element) => element.textContent?.trim() === name)!
    option.click()
    await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())
    expect(root.querySelector('[data-testid="exposed-multi-choice"]')?.getAttribute('aria-expanded')).toBe('true')
  }
  try {
    await vi.waitFor(() => expect(root.querySelector('[data-testid="exposed-multi-choice"]')?.textContent).toContain('Wood, Glass, Wood'))
    await open()
    await choose('Metal')
    await vi.waitFor(() => expect((board.session.doc.items[id] as BoardCardItem).values[exposedKey(input)]).toEqual(['Wood', 'Glass', 'Wood', 'Metal']))
    await choose('Wood')
    await vi.waitFor(() => expect((board.session.doc.items[id] as BoardCardItem).values[exposedKey(input)]).toEqual(['Glass', 'Metal']))
    await choose('Wood')
    await vi.waitFor(() => expect((board.session.doc.items[id] as BoardCardItem).values[exposedKey(input)]).toEqual(['Glass', 'Metal', 'Wood']))
    expect(JSON.stringify(source)).toBe(before)
    const card = board.session.doc.items[id] as BoardCardItem
    const snapshot = applyCardInputs(source as unknown as WorkflowDocument, card.values, () => schema)
    dispose()
    await app.openDocument(snapshot, 'Materials')
    dispose = render(() => <AppView app={app} />, root)
    await open()
    await choose('Metal')
    await vi.waitFor(() => expect(app.activeTab()!.store.doc.graphs['g0']!.nodes['n0']!.values['materials']).toEqual(['Glass', 'Wood']))
    app.activeTab()!.store.undo()
    await vi.waitFor(() => expect(root.querySelector('[data-testid="exposed-multi-choice"]')?.textContent).toContain('Glass, Metal, Wood'))
    expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Wood')
    await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'materials', value: ['Metal', 'Wood'] } })
    await vi.waitFor(() => expect(root.querySelector('[data-testid="exposed-multi-choice"]')?.textContent).toContain('Metal, Wood'))
    app.activeTab()!.store.undo()
    await vi.waitFor(() => expect(root.querySelector('[data-testid="exposed-multi-choice"]')?.textContent).toContain('Glass, Metal, Wood'))
    await choose('Glass')
    await choose('Metal')
    await choose('Wood')
    await vi.waitFor(() => expect(app.activeTab()!.store.doc.graphs['g0']!.nodes['n0']!.values['materials']).toEqual([]))
    if (remote) {
      const refresh = () => document.querySelector<HTMLButtonElement>('.dinkster-select-refresh button')!
      remoteChoices.mockRejectedValueOnce(new Error('Offline'))
      refresh().click()
      await vi.waitFor(() => expect(document.querySelector('.dinkster-select-refresh-status')?.textContent).toBe('Could not refresh'))
      await choose('Glass')
      let resolve!: (values: readonly string[]) => void
      remoteChoices.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
      refresh().click()
      expect(document.querySelector('.dinkster-select-refresh-status')?.textContent).toBe('Could not refresh')
      expect(refresh().getAttribute('aria-busy')).toBe('true')
      await vi.waitFor(() => expect(typeof resolve).toBe('function'))
      await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'materials', value: ['Glass', 'Metal'] } })
      resolve(['Wood', 'Glass', 'Metal'])
      await vi.waitFor(() => expect(document.querySelector('.dinkster-select-refresh-status')?.textContent).toBe(''))
      expect(app.activeTab()!.store.doc.graphs['g0']!.nodes['n0']!.values['materials']).toEqual(['Glass', 'Metal'])
      refresh().click()
      await vi.waitFor(() => expect(app.activeTab()!.store.doc.graphs['g0']!.nodes['n0']!.values['materials']).toEqual(['Wood']))
      expect(root.querySelector('[data-testid="exposed-multi-choice"]')?.getAttribute('aria-expanded')).toBe('true')
    }
  } finally { dispose(); app.dispose() }
})

it('keeps pack field values private and shows only the canvas hint beneath their headings', async () => {
  const values = { object: { width: 17 }, array: [3, 8], nil: null, boolean: false, text: 'Landscape', zero: 0 }
  const schema: NodeSchema = { type: 'CanvasControls', displayName: 'Canvas controls', category: 'test', source: 'v3', isOutputNode: false,
    body: Object.keys(values).map((id) => ({ kind: 'input', id, optional: false, type: { kind: 'concrete', name: 'PACK_CONTROL' },
      widget: { widgetType: 'PACK_CONTROL', options: {} } })),
  }
  const app = createWorkflowApp([schema])
  const backend = app.backends.get()[0]!
  const source = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'canvas-controls', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Controls', nodes: { n0: { id: 'n0', type: schema.type, values } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} },
    ext: { 'dinkster.exposed': Object.keys(values).map((inputId) => ({ graphId: 'g0', nodeId: 'n0', inputId })) },
  }
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'controls', scope: 'local', name: 'Controls',
    digest: `blake3:${'a'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(JSON.stringify(source))
  const board = app.boards.open(emptyBoard(), 'Controls', backend.baseUrl)
  const id = await app.boards.placeCard(board.id, { project: activeProjectId(), baseUrl: backend.baseUrl,
    kind: 'workflow', source: { kind: 'library', recordId: 'controls' }, name: 'Controls' }, { x: 0, y: 0 })
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <BoardCard app={app} entry={board} card={board.session.doc.items[id] as BoardCardItem} onRemove={() => undefined} />, root)
  try {
    await vi.waitFor(() => expect(root.querySelectorAll('.app-view-readonly')).toHaveLength(6))
    const rows = [...root.querySelectorAll('.app-view-readonly')]
    expect(rows.map((row) => row.textContent)).toEqual(Array(6).fill('Edit on the canvas'))
    expect(rows.every((row) => !row.hasAttribute('data-tooltip-label'))).toBe(true)
  } finally { dispose(); app.dispose() }
})

it('chooses an exposed picture through the canvas quick list without changing the saved workflow', async () => {
  const schema: NodeSchema = { type: 'PictureCard', displayName: 'Picture card', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'picture', optional: false, type: { kind: 'concrete', name: 'ASSET' },
      widget: { widgetType: 'ASSET', kind: 'media/image', options: { accept: ['image/*'] } } }],
  }
  const app = createWorkflowApp([schema])
  const backend = app.backends.get()[0]!
  const input = { graphId: 'g0', nodeId: 'n0', inputId: 'picture' }
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true })
  const original = { digest: `blake3:${'a'.repeat(64)}`, name: 'original.png', size: 37,
    mediaType: 'image/png', virtualPath: 'mounts/pictures/original.png' }
  const selected = { ...original, digest: `blake3:${'b'.repeat(64)}`, name: 'selected.png', virtualPath: 'mounts/pictures/selected.png' }
  const source = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'picture-source', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Picture', nodes: { n0: { id: 'n0', type: schema.type, values: { picture: original } } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} }, ext: { 'dinkster.exposed': [input] },
  }
  const before = JSON.stringify(source)
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'picture', scope: 'local', name: 'Picture',
    digest: `blake3:${'c'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(before)
  vi.spyOn(backend.connection, 'checkAssetAvailability').mockResolvedValue([{ digest: original.digest, status: 'missing' }])
  vi.spyOn(backend.connection, 'listMounts').mockResolvedValue([{ id: 'pictures', mode: 'read', state: 'ready', kind: 'media/image' }])
  vi.spyOn(backend.connection, 'listMountEntries').mockResolvedValue({ entries: [selected] })
  vi.spyOn(backend.connection, 'fetchMountSettings').mockImplementation(async () => {
    app.backendsTick.update((value) => value + 1)
    throw new Error('Mount settings unavailable')
  })
  const board = app.boards.open(emptyBoard(), 'Pictures', backend.baseUrl)
  const id = await app.boards.placeCard(board.id, { project: activeProjectId(), baseUrl: backend.baseUrl,
    kind: 'workflow', source: { kind: 'library', recordId: 'picture' }, name: 'Picture' }, { x: 0, y: 0 })
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => {
    const doc = useSignal(board.session.document)
    return <BoardCard app={app} entry={board} card={doc().items[id] as BoardCardItem} onRemove={() => undefined} />
  }, root)
  try {
    const field = () => root.querySelector<HTMLButtonElement>('.dinkster-asset-field')!
    await vi.waitFor(() => expect(field()?.textContent).toContain('original.png'))
    await vi.waitFor(() => expect(root.textContent).toContain(`original.png is missing on ${backend.label}.`))
    expect(root.textContent).not.toContain(original.digest)
    field().click()
    await vi.waitFor(() => expect(document.querySelector('[data-editor-surface="asset-quick-list"]')?.textContent).toContain('selected.png'))
    expect(document.querySelector('.dinkster-canvas-field-label')?.textContent).toBe('')
    expect(document.querySelector('.dinkster-canvas-field-input')?.getAttribute('aria-label')).toBe('picture')
    expect(document.querySelector('.dinkster-canvas-field-input')?.getAttribute('placeholder')).toBe('Type a name')
    const entry = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) => element.textContent?.includes('selected.png'))!
    entry.click()
    await vi.waitFor(() => expect(field().textContent).toContain('selected.png'))
    expect(document.querySelector('[data-editor-surface="asset-quick-list"]')).toBeNull()
    expect((board.session.doc.items[id] as BoardCardItem).values[exposedKey(input)]).toEqual(selected)
    expect(JSON.stringify(source)).toBe(before)
    field().click()
    await vi.waitFor(() => expect(document.querySelector('[data-editor-surface="asset-quick-list"]')).not.toBeNull())
    document.querySelector<HTMLInputElement>('[data-editor-surface="asset-quick-list"] input')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await vi.waitFor(() => expect(document.activeElement).toBe(field()))
    field().click()
    await vi.waitFor(() => expect(document.querySelector('[data-editor-surface="asset-quick-list"]')).not.toBeNull())
    const browse = [...document.querySelectorAll<HTMLButtonElement>('[data-editor-surface="asset-quick-list"] button')]
      .find((button) => button.textContent === 'Browse')!
    browse.click()
    await vi.waitFor(() => expect(document.querySelector<HTMLDialogElement>('[data-modal="widget-asset"]')?.open).toBe(true))
    await vi.waitFor(() => expect(document.querySelector('[data-modal="widget-asset"]')?.textContent).toContain('The backend is not connected.'))
  } finally { dispose(); app.dispose() }
})

it('refreshes saved-source controls, drops hidden values made fixed, and ignores superseded source replies', async () => {
  const schema: NodeSchema = { type: 'CardControls', displayName: 'Controls', category: 'test', source: 'v3', isOutputNode: true,
    body: ['seed', 'amount'].map((id) => ({ kind: 'input', id, optional: false, type: { kind: 'concrete', name: 'INT' },
      widget: { widgetType: 'INT', options: { min: 0, max: 100, step: 1 }, controller: 'after_generate' } })),
  }
  const app = createWorkflowApp([schema])
  const backend = app.backends.get()[0]!
  const input = (inputId: string) => ({ graphId: 'g0', nodeId: 'n0', inputId })
  let source = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'source', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Controls', nodes: { n0: { id: 'n0', type: schema.type,
      values: { seed: 7, amount: 5 }, controllers: { seed: 'increment', amount: 'fixed' },
    } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
    view: { graphs: { g0: { nodes: {} } } }, ext: { 'dinkster.exposed': [input('amount')] },
  }
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({ id: 'controls', scope: 'local', name: 'Controls',
    digest: `blake3:${'a'.repeat(64)}`, mediaType: WORKFLOW_MEDIA_TYPE, labels: ['workflow'], created: 1, modified: 1, revision: 1 })
  const fetch = vi.spyOn(backend.connection, 'fetchAssetText').mockImplementation(async () => JSON.stringify(source))
  const board = app.boards.open(emptyBoard(), 'Controls', backend.baseUrl)
  const id = await app.boards.placeCard(board.id, { project: activeProjectId(), baseUrl: backend.baseUrl,
    kind: 'workflow', source: { kind: 'library', recordId: 'controls' }, name: 'Controls' }, { x: 0, y: 0 })
  board.session.dispatch({ command: 'board.card.inputs', params: { id, values: {
    [exposedKey(input('seed'))]: 13, [exposedKey(input('amount'))]: 17,
  } } })
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => {
    const doc = useSignal(board.session.document)
    return <BoardCard app={app} entry={board} card={doc().items[id] as BoardCardItem}
      onOpen={() => undefined} onChooseInputs={() => undefined} onRemove={() => undefined} />
  }, root)
  const values = () => [...root.querySelectorAll<HTMLInputElement>('[role="spinbutton"]')].map((input) => input.value)
  try {
    await vi.waitFor(() => expect(values()).toEqual(['17']))
    const modeButton = () => root.querySelector<HTMLButtonElement>('[aria-label="After run for amount"]')!
    modeButton().click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="seed-controller-fixed"]')?.getAttribute('aria-checked')).toBe('true'))
    document.querySelector<HTMLButtonElement>('[data-testid="seed-controller-increment"]')!.click()
    expect(document.querySelector('[data-testid="seed-controller-menu"]')).toBeNull()
    expect(document.activeElement).toBe(modeButton())
    expect((board.session.doc.items[id] as BoardCardItem).controllers).toEqual({ [exposedKey(input('amount'))]: 'increment' })
    expect(source.graphs.g0.nodes.n0.controllers.amount).toBe('fixed')
    source = { ...source, graphs: { g0: { ...source.graphs.g0, nodes: { n0: { ...source.graphs.g0.nodes.n0,
      values: { seed: 41, amount: 23 }, controllers: { seed: 'fixed', amount: 'fixed' },
    } } } } }
    app.backendsTick.update((value) => value + 1)
    await vi.waitFor(() => expect((board.session.doc.items[id] as BoardCardItem).values[exposedKey(input('seed'))]).toBeUndefined())
    expect(values()).toEqual(['17'])
    source = { ...source, ext: { 'dinkster.exposed': [input('seed'), input('amount')] } }
    app.backendsTick.update((value) => value + 1)
    await vi.waitFor(() => expect(values()).toEqual(['41', '17']))
    let release!: (text: string) => void
    let entered!: () => void
    const loading = new Promise<void>((resolve) => { entered = resolve })
    fetch.mockImplementationOnce(() => { entered(); return new Promise((resolve) => { release = resolve }) })
    app.backendsTick.update((value) => value + 1)
    await loading
    const stale = JSON.stringify(source)
    source = { ...source, graphs: { g0: { ...source.graphs.g0, nodes: { n0: { ...source.graphs.g0.nodes.n0,
      values: { seed: 91, amount: 29 },
    } } } } }
    app.backendsTick.update((value) => value + 1)
    await vi.waitFor(() => expect(values()).toEqual(['91', '17']))
    release(stale)
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    expect(values()).toEqual(['91', '17'])
    expect(source.graphs.g0.nodes.n0.values).toEqual({ seed: 91, amount: 29 })
    modeButton().click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="seed-controller-increment"]')?.getAttribute('aria-checked')).toBe('true'))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('[data-testid="seed-controller-menu"]')).toBeNull()
    board.session.dispatch({ command: 'board.card.input', params: { id, input: input('amount') } })
    await vi.waitFor(() => expect(values()).toEqual(['91', '29']))
    modeButton().click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="seed-controller-fixed"]')?.getAttribute('aria-checked')).toBe('true'))
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(document.querySelector('[data-testid="seed-controller-menu"]')).toBeNull()
    modeButton().click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="seed-controller-fixed"]')).not.toBeNull())
    document.querySelector<HTMLButtonElement>('[data-testid="seed-controller-fixed"]')!.click()
    source = { ...source, graphs: { g0: { ...source.graphs.g0, nodes: { n0: { ...source.graphs.g0.nodes.n0,
      controllers: { seed: 'fixed', amount: 'decrement' },
    } } } } }
    app.backendsTick.update((value) => value + 1)
    await vi.waitFor(() => expect(values()).toEqual(['91', '29']))
    modeButton().click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="seed-controller-decrement"]')?.getAttribute('aria-checked')).toBe('true'))
  } finally { dispose(); app.dispose() }
})

it('reads recorded card status without browser execution memory and leaves unreadable history blank', async () => {
  const app = createWorkflowApp([])
  const backend = app.backends.get()[0]!
  const card: BoardCardItem = { id: 'card', kind: 'workflow', name: 'Saved card',
    rect: { x: 0, y: 0, width: 340, height: 188 }, source: { kind: 'library', recordId: 'source' }, values: {} }
  const entry = app.boards.open({ ...emptyBoard(), items: { card }, order: ['card'], runs: {
    newer: { card: 'card', items: [] }, older: { card: 'card', items: [] },
  } }, 'Saved Board', backend.baseUrl)
  let release!: () => void
  const waiting = new Promise<void>((resolve) => { release = resolve })
  const history = vi.spyOn(backend.connection, 'getHistoryRun').mockImplementation(async (id) => {
    await waiting
    return { runId: id, jobRef: id, scope: 'local', clientId: 'another-browser', jobId: id,
      state: id === 'newer' ? 'completed' : 'failed', priority: 0,
      submittedAt: id === 'newer' ? 20 : 10, finishedAt: id === 'newer' ? 21 : 11,
      executed: 1, cached: 0, skipped: 0 }
  })
  vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue(undefined)
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <BoardCard app={app} entry={entry} card={card} onRemove={() => undefined} />, root)
  const status = () => root.querySelector('.dinkster-board-card-footer [role="status"]')?.textContent?.trim()
  try {
    expect(status()).toBe('')
    expect(root.textContent).not.toContain('Not run')
    release()
    await vi.waitFor(() => expect(status()).toBe('Completed'))
    history.mockResolvedValue(undefined)
    app.backendsTick.update((value) => value + 1)
    expect(status()).toBe('')
    await Promise.resolve(); await Promise.resolve()
    expect(status()).toBe('')
    expect(root.textContent).not.toContain('Not run')
  } finally { dispose(); app.dispose() }
})
