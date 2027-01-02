// @vitest-environment happy-dom

import { createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { admitUpload, buildDinksterRegistry, DinksterConnection, RequestFailure, uploadAdmission, type UploadLimits } from '@dinkster/client'
import { asConnectionId, createSignal as createCoreSignal, DINKSTER_SCHEMA_WIRE_VERSION, setLocale, type NodeSchema, type Signal } from '@dinkster/core'
import type { AppState, Tab } from '../src/app-state.js'
import { AppProductStringsProvider } from '../src/product-strings.js'
import { focusOnArrival, ProductModalSurface as ModalSurface } from '@dinkster/ui'
import { WidgetEditor, type WidgetEditorState } from '../src/WidgetEditor.js'
import { createAssetFieldImports } from '../src/asset-field-imports.js'
import { createWorkflowApp, shortcutApp } from './fixtures/workflow-app.js'
import { assetAccess } from './fixtures/asset-access.js'
import { importLitegraph } from '@dinkster/core'

/** No model downloads, for the fake apps below. */
const noDownloads = () => ({ get: () => [], subscribe: () => () => {} })

const assetLocationMethods = {
  get assetAuthority() { return assetAccess().assetAuthority },
  principalGeneration: createCoreSignal(0),
  uploadLimits: createCoreSignal<UploadLimits>(undefined),
  assetUrl: (digest: string) => `/api/assets/${encodeURIComponent(digest)}`,
  fetchAssetLocations: async () => [],
  fetchAssetLocationDetails: async () => [],
  fetchMountSettings: async () => ({ mounts: [], mountChangesAllowed: false }),
  fetchMountLocations: async () => ({ mounts: [], activeMounts: [], importMount: null }),
  onMountsChanged: () => () => {},
  onLibraryChanged: () => () => {},
}

/** Model settings with one enabled model folder per mount, named as the mount. */
const modelSettings = (mounts: readonly string[]) => async () => ({
  locations: mounts.map((id) => ({ id, path: `/models/${id}`, mode: 'read', visibility: 'always-on', enabled: true, active: true, mounts: [id] })),
  settings: { version: 1, downloadLocation: null, locations: [] }, revision: '1', project: 'default',
  changesAllowed: false, restartRequired: false, pendingRemovals: [],
})

/** Opens the chooser's Options menu and returns its item with this label. */
function optionItem(root: Element, label: string): HTMLButtonElement {
  root.querySelector<HTMLButtonElement>('button[aria-label="Sort and options"]')!.click()
  return [...document.querySelectorAll<HTMLButtonElement>('.dinkster-menu-item')].find((item) => item.textContent?.trim() === label)!
}
const chooserPlaces = (root: Element) => [...root.querySelectorAll<HTMLButtonElement>('[data-testid="asset-chooser-place"]')]
const chooserPlace = (root: Element, label: string) => chooserPlaces(root).find((place) => place.textContent?.trim() === label)
const chooserFolder = (root: Element, label: string) => [...root.querySelectorAll<HTMLButtonElement>('[data-testid="asset-folder"]')]
  .find((row) => row.querySelector('.asset-folder-name')?.textContent === label)

async function modelChoices(root: HTMLElement, count: number) {
  // A reload can turn one version's row into a folded model row, so fold rows open on each try.
  await vi.waitFor(() => {
    for (const group of root.querySelectorAll<HTMLButtonElement>('.dinkster-models button[aria-expanded="false"]')) group.click()
    expect(root.querySelectorAll('.dinkster-models button[aria-pressed]')).toHaveLength(count)
  })
  return root.querySelectorAll<HTMLButtonElement>('.dinkster-models button[aria-pressed]')
}

beforeEach(() => {
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) {
    this.removeAttribute('open')
  })
})

afterEach(() => {
  delete window.dinksterDesktop
  document.body.replaceChildren()
  setLocale('en')
  vi.restoreAllMocks()
})

function mount(blocked = false, onBackdropPointerDown?: (event: PointerEvent) => void) {
  const root = document.createElement('div')
  document.body.append(root)
  const close = vi.fn()
  const [open, setOpen] = createSignal(true)
  const unmount = render(() => (
    <Show when={open()}>
      <ModalSurface
        title="Asset picker"
        ariaLabel="Edit image asset"
        describedBy="asset-help"
        modalId="widget-asset"
        dismissBlocked={blocked}
        onRequestClose={() => { close(); setOpen(false) }}
        {...(onBackdropPointerDown !== undefined ? { onBackdropPointerDown } : {})}
      >
        <p id="asset-help">Browse compatible images.</p>
        <button type="button">Choose</button>
      </ModalSurface>
    </Show>
  ), root)
  return { root, close, unmount }
}

function widgetState(
  type: string,
  options: Record<string, unknown>,
  initial: WidgetEditorState['initial'],
  multiline = false,
  overrides: { valueKey?: string; label?: string; nodeType?: string } = {},
): WidgetEditorState {
  const valueKey = overrides.valueKey ?? type.toLowerCase()
  return {
    tab: {
      store: {
        doc: {
          graphs: {
            g0: {
              nodes: { n0: { type: overrides.nodeType, values: { [valueKey]: initial } } },
              links: {},
              nets: {},
            },
          },
        },
      },
    } as unknown as Tab,
    graphId: 'g0',
    target: { kind: 'input', nodeId: 'n0', valueKey },
    label: overrides.label ?? `${type} value`,
    spec: { widgetType: type, options },
    multiline,
    rect: { x: 20, y: 20, width: 180, height: 24 },
    initial,
  }
}

function prepareAssetEditorApp(app: AppState, ed: WidgetEditorState): AppState {
  if (ed.tab.store === undefined) Object.assign(ed.tab, { store: { doc: {}, revision: 0 } })
  const backend = app.backendForTab(ed.tab)
  const context = app as unknown as {
    registryForTab?: AppState['registryForTab']
    tabs?: AppState['tabs']
  }
  if (backend.connection.status === undefined) Object.assign(backend.connection, { status: createCoreSignal('connected' as const) })
  context.registryForTab ??= () => typeof backend.registry?.get === 'function' ? backend.registry.get() : undefined
  context.tabs ??= createCoreSignal([ed.tab])
  return app
}

function mountWidget(ed: WidgetEditorState) {
  const root = document.createElement('div')
  document.body.append(root)
  const close = vi.fn()
  const dispatchTo = vi.fn().mockReturnValue({ ok: true, diagnostics: [] })
  const queue = { run: vi.fn() }
  let clickAway: (() => void) | undefined
  const [open, setOpen] = createSignal(true)
  const [viewport, setViewport] = createSignal({ x: 0, y: 0, scale: 1 })
  const app = {
    backendsTick: createCoreSignal(0),
    ...shortcutApp(queue.run),
    modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => ({
      protocol: 'v1',
      scopedClient: {
        query: vi.fn().mockResolvedValue({
          mounts: [{ id: 'output', mode: 'readwrite', state: 'ready' }],
        }),
      },
    }),
    dispatchEditTo: dispatchTo,
    executionForTab: () => undefined,
    widgetRegistry: { kind: () => undefined },
    widgetRegistryForTab: () => app.widgetRegistry,
  } as unknown as AppState
  const unmount = render(() => (
    <AppProductStringsProvider><Show when={open()}>
      <WidgetEditor
        app={app}
        ed={ed}
        viewport={viewport}
        bindClickAway={(handler) => { clickAway = handler }}
        onClose={() => { close(); setOpen(false) }}
      />
    </Show></AppProductStringsProvider>
  ), root)
  return { root, close, dispatchTo, queue, setViewport, clickAway: () => clickAway?.(), unmount }
}

describe('ModalSurface', () => {
  it.each([false, true])(
    'aborts the pending Painter source body on close, local=%s', async (local) => {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        fillRect() {},
      } as unknown as CanvasRenderingContext2D)
      const metadata = { name: 'source', size: 3, mediaType: 'application/octet-stream', virtualPath: 'source' }
      const source = local ? { ...metadata, verification: 'unverified', localBinding: 'source-grant' }
        : { ...metadata, digest: `blake3:${'a'.repeat(64)}` }
      const valueKey = 'mask'
      const ed = { ...widgetState('PAINTER', {}, source,
        false, { valueKey, nodeType: 'Painter' }), target: { kind: 'input', nodeId: 'n0', valueKey,
        parts: { writes: { mask: 'mask' }, reads: {} } } } satisfies WidgetEditorState
      Object.assign(ed.tab.store.doc.graphs.g0!.nodes.n0!.values, { model_file: source })
      let started = false
      let aborted = false
      let finish!: () => void
      const requests: string[] = []
      const connection = new DinksterConnection({ id: asConnectionId('editor-source'), baseUrl: 'http://editor-source', clientId: 'test',
        fetchFn: async (url, init) => {
          requests.push(String(url))
          return new Response(new ReadableStream({
            start(controller) {
              started = true
              finish = () => { if (!aborted) { controller.enqueue(new Uint8Array(3)); controller.close() } }
              init?.signal?.addEventListener('abort', () => { aborted = true; controller.error(init.signal!.reason) }, { once: true })
            },
          }))
        },
      })
      Object.assign(connection, { ...assetLocationMethods, uploadLimits: connection.uploadLimits })
      const dispatchTo = vi.fn()
      const app = { modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => ({ protocol: 'dinkster', connection }), registryForTab: () => undefined,
        backends: createCoreSignal([{ protocol: 'dinkster', connection }]),
        workflowAssetReader: () => ({ key: 'fixture', current: () => true, read: async <T,>(consume: () => Promise<T>) => consume() }),
        dispatchEditTo: dispatchTo } as unknown as AppState
      const root = document.createElement('div'); document.body.append(root)
      const [open, setOpen] = createSignal(true)
      const unmount = render(() => <Show when={open()}><WidgetEditor app={app} ed={ed}
        viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={() => setOpen(false)} /></Show>, root)
      try {
        await vi.waitFor(() => expect(started).toBe(true))
        expect(aborted).toBe(false)
        Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'Cancel')!.click()
        expect(aborted).toBe(true)
        expect(root.querySelector('dialog')).toBeNull()
        expect(requests).toEqual([local ? 'http://editor-source/api/assets/local/source-grant'
          : `http://editor-source/api/assets/blake3%3A${'a'.repeat(64)}`])
        expect(dispatchTo).not.toHaveBeenCalled()
      } finally { finish?.(); unmount(); connection.disconnect() }
    },
  )

  it('opens a named, described native modal with explicit close chrome', () => {
    const mounted = mount()
    const dialog = mounted.root.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-label')).toBe('Edit image asset')
    expect(dialog.getAttribute('aria-describedby')).toBe('asset-help')
    expect(dialog.getAttribute('data-modal')).toBe('widget-asset')

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="modal-close"]')!.click()
    expect(mounted.close).toHaveBeenCalledOnce()
    expect(HTMLDialogElement.prototype.close).toHaveBeenCalled()
    mounted.unmount()
  })

  it('does not let a retiring dialog close its immediate successor', () => {
    vi.mocked(HTMLDialogElement.prototype.close).mockImplementation(function (this: HTMLDialogElement) {
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    })
    const root = document.createElement('div')
    document.body.append(root)
    const staleClose = vi.fn()
    const [instance, setInstance] = createSignal<'first' | 'second' | undefined>('first')
    const unmount = render(() => (
      <Show when={instance()} keyed>
        {(id) => (
          <ModalSurface
            title={id}
            modalId={id}
            onRequestClose={() => { staleClose(id); setInstance(undefined) }}
          >
            <button type="button">Choose</button>
          </ModalSurface>
        )}
      </Show>
    ), root)

    setInstance('second')

    expect(staleClose).not.toHaveBeenCalled()
    expect(root.querySelector('dialog')?.dataset['modal']).toBe('second')
    unmount()
    expect(staleClose).not.toHaveBeenCalled()
  })

  it('maps Escape cancellation to native close and can block it during an owned operation', () => {
    const open = mount()
    const dialog = open.root.querySelector('dialog')!
    const cancel = new Event('cancel', { bubbles: false, cancelable: true })
    expect(dialog.dispatchEvent(cancel)).toBe(true)
    expect(cancel.defaultPrevented).toBe(false)
    dialog.dispatchEvent(new Event('close'))
    expect(open.close).toHaveBeenCalledOnce()

    const blocked = mount(true)
    const blockedCancel = new Event('cancel', { bubbles: false, cancelable: true })
    expect(blocked.root.querySelector('dialog')!.dispatchEvent(blockedCancel)).toBe(false)
    expect(blockedCancel.defaultPrevented).toBe(true)
    expect(blocked.close).not.toHaveBeenCalled()
    const blockedClose = blocked.root.querySelector<HTMLButtonElement>('[data-testid="modal-close"]')!
    expect(blockedClose.disabled).toBe(true)
    blockedClose.click()
    expect(blocked.close).not.toHaveBeenCalled()
    blocked.unmount()
  })

  it('closes from a synthetic backdrop pointer without handing it to the canvas', () => {
    const handoff = vi.fn()
    const mounted = mount(false, handoff)
    const dialog = mounted.root.querySelector('dialog')!
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      x: 100, y: 100, left: 100, top: 100, right: 500, bottom: 400,
      width: 400, height: 300, toJSON: () => ({}),
    })
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200 }))
    expect(mounted.close).not.toHaveBeenCalled()
    const menuAction = document.createElement('button')
    dialog.append(menuAction)
    menuAction.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }))
    expect(mounted.close).not.toHaveBeenCalled()
    const backdrop = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })
    expect(dialog.dispatchEvent(backdrop)).toBe(false)
    expect(backdrop.defaultPrevented).toBe(true)
    expect(mounted.close).toHaveBeenCalledOnce()
    expect(backdrop.isTrusted).toBeFalsy()
    expect(handoff).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it.each([false, true])('focuses an action that arrives after opening unless focus moved first, moved=%s', async (moved) => {
    const root = document.createElement('div')
    document.body.append(root)
    const [ready, setReady] = createSignal(false)
    const unmount = render(() => (
      <ModalSurface title="Import image" modalId="canvas-import" focusArrives onRequestClose={() => {}}>
        <Show when={ready()}><button type="button" data-testid="arrived" ref={focusOnArrival}>Import image</button></Show>
      </ModalSurface>
    ), root)
    const close = root.querySelector<HTMLButtonElement>('[data-testid="modal-close"]')!
    try {
      expect(document.activeElement).toBe(root.querySelector('dialog'))
      if (moved) close.focus()
      setReady(true)
      await Promise.resolve()
      expect(document.activeElement).toBe(moved ? close : root.querySelector('[data-testid="arrived"]'))
    } finally { unmount(); root.remove() }
  })

})

describe('ASSET widget modal integration', () => {
  it.each([1, 2])('browses scoped files, subfolders and scroll pages before committing with %s mounts', async (count) => {
    localStorage.clear()
    const ref = (name: string) => ({ digest: `blake3:${'b'.repeat(64)}`, name, size: 12,
      mediaType: 'image/png', kind: 'media/image', virtualPath: `mounts/pictures/${name}` })
    const requests: URL[] = []
    const connection = new DinksterConnection({ id: asConnectionId('native'), baseUrl: 'http://native', clientId: 'picker-test',
      fetchFn: async (url) => {
        const request = new URL(url); requests.push(request)
        if (request.pathname === '/api/mounts') return new Response(JSON.stringify({ mounts: [
          { id: 'pictures', mode: 'read', state: 'ready', kind: 'media/image' },
          ...(count === 2 ? [{ id: 'archive', mode: 'read', state: 'ready', kind: 'media/image' }] : []),
          { id: 'absent', mode: 'read', state: 'failed', kind: 'media/image' },
          { id: 'models', mode: 'read', state: 'ready', kind: 'model/checkpoint' },
        ], mountChangesAllowed: false }))
        if (request.pathname === '/api/mounts/entries') return new Response(JSON.stringify(request.searchParams.has('cursor')
          ? { entries: [ref('older.png')], total: 61 }
          : { entries: Array.from({ length: 60 }, (_, index) => ref(`recent-${index}.png`)), cursor: 'more', total: 61 }))
        if (request.pathname === '/api/mounts/pictures/entries') {
          const deep = request.searchParams.get('recursive') === 'true'
          const path = request.searchParams.get('path')
          const search = request.searchParams.has('q')
          return new Response(JSON.stringify({
            entries: search ? deep ? [ref('portraits/nested/final.png')] : [] : [ref(path ? 'portraits/direct.png' : 'root.png')],
            folders: !deep && !search ? [path ? 'nested' : 'portraits'] : [],
          }))
        }
        return new Response(JSON.stringify({ entries: [], assets: [], locations: [] }))
      },
    })
    Object.assign(connection, { status: createCoreSignal('connected' as const) })
    const dispatchTo = vi.fn()
    const backend = { protocol: 'dinkster', id: 'native', connection }
    const app = { modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => backend, retainPickerAssets: vi.fn().mockResolvedValue(undefined), dispatchEditTo: dispatchTo, widgetRegistry: { kind: () => undefined } } as unknown as AppState
    const ed: WidgetEditorState = {
      ...widgetState('ASSET', { accept: ['image/png'] }, null),
      spec: { widgetType: 'ASSET', kind: 'media/image', options: { accept: ['image/png'] } },
    }
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={() => {}} />, root)
    try {
      await vi.waitFor(() => expect(root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(60))
      expect(root.querySelector('[data-testid="collection-search"]')?.getAttribute('aria-label')).toBe('Search images')
      expect(root.querySelector('[data-testid="asset-apply"]')).toBeNull()
      const first = requests.find((request) => request.pathname === '/api/mounts/entries')!
      expect(first.searchParams.getAll('mount')).toEqual(count === 1 ? ['pictures'] : ['pictures', 'archive'])
      expect(first.searchParams.get('sort')).toBe('newest')
      const viewport = root.querySelector<HTMLElement>('[data-testid="collection-items"]')!
      expect(viewport.dataset.mode).toBe('grid')
      expect(root.querySelector('[data-testid="collection-more"]')).toBeNull()
      Object.defineProperties(viewport, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } })
      viewport.scrollTop = 800; viewport.dispatchEvent(new Event('scroll'))
      await vi.waitFor(() => expect(root.textContent).toContain('older.png'))
      expect(chooserPlaces(root).map((place) => place.textContent?.trim())).toEqual(count === 1 ? ['All', 'pictures'] : ['All', 'pictures', 'archive'])
      chooserPlace(root, 'pictures')!.click()
      optionItem(root, 'Include subfolders').click()
      await vi.waitFor(() => expect(chooserFolder(root, 'portraits')).toBeDefined())
      chooserFolder(root, 'portraits')!.click()
      await vi.waitFor(() => expect(root.textContent).toContain('portraits/direct.png'))
      const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
      search.value = 'final'; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(root.textContent).toContain('No matching images'))
      optionItem(root, 'Include subfolders').click()
      await vi.waitFor(() => expect(root.textContent).toContain('portraits/nested/final.png'))
      expect(search.value).toBe('final')
      const names = root.querySelector<HTMLInputElement>('[aria-label="File view"] input[value="list"]')!
      names.checked = true; names.dispatchEvent(new Event('change', { bubbles: true }))
      expect(root.querySelector<HTMLElement>('[data-testid="collection-items"]')?.dataset.mode).toBe('list')
      optionItem(root, 'Name').click()
      await vi.waitFor(() => expect(requests.at(-1)?.searchParams.get('sort')).toBe('name'))
      await vi.waitFor(() => expect(root.querySelector('[data-testid="collection-entry"]')).not.toBeNull())
      root.querySelector<HTMLElement>('[data-testid="collection-entry"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-selection-summary"]')?.textContent).toContain('final.png'))
      expect(dispatchTo).not.toHaveBeenCalled()
      root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
      expect(dispatchTo).toHaveBeenLastCalledWith(ed.tab, {
        command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'asset', value: expect.objectContaining({ name: 'portraits/nested/final.png', virtualPath: 'mounts/pictures/portraits/nested/final.png' }) },
      })
    } finally { dispose(); connection.disconnect(); localStorage.clear() }
  })

  const catalogAssetEditor = (
    kind: string,
    declaredType: WidgetEditorState['declaredType'] = { kind: 'concrete', name: 'ASSET' },
    initial: WidgetEditorState['initial'] = null,
    mountEditor = true,
    inRow = false,
  ) => {
    const root = document.createElement('div')
    document.body.append(root)
    const close = vi.fn()
    const dispatchTo = vi.fn().mockReturnValue({ ok: true, diagnostics: [] })
    const digestA = `blake3:${'a'.repeat(64)}`
    const digestB = `blake3:${'b'.repeat(64)}`
    const connection = {
      ...assetLocationMethods,
      listLocalAssets: vi.fn().mockResolvedValue({ assets: [] }),
      checkAssetAvailability: vi.fn().mockResolvedValue([]),
      listMounts: vi.fn().mockResolvedValue([
        { id: 'left', mode: 'read', state: 'ready', kind },
        { id: 'right', mode: 'read', state: 'ready', kind },
      ]),
      listMountEntries: vi.fn(async (mountId: string | undefined, request?: { q?: string; cursor?: string; mountIds?: readonly string[] }) => {
        if (mountId === undefined && kind?.startsWith('model/') === true) {
          const all = [
            { digest: digestA, name: 'shared.safetensors', size: 100, mediaType: 'application/x-safetensors', kind, virtualPath: 'mounts/left/a/shared.safetensors' },
            { digest: digestB, name: 'shared.safetensors', size: 200, mediaType: 'application/x-safetensors', kind, virtualPath: 'mounts/right/b/shared.safetensors' },
          ]
          const wanted = new Set(request?.mountIds ?? ['left', 'right'])
          return { entries: all.filter((entry) => wanted.has(entry.virtualPath.split('/')[1]!)) }
        }
        return {
          entries: mountId === 'left'
            ? [{ digest: digestA, name: 'shared.safetensors', size: 100, mediaType: 'application/x-safetensors', kind, virtualPath: 'a/shared.safetensors' }]
            : [{ digest: digestB, name: 'shared.safetensors', size: 200, mediaType: 'application/x-safetensors', kind, virtualPath: 'b/shared.safetensors' }],
        }
      }),
      assetUrl: vi.fn((digest: string) => `/api/assets/${digest}`),
      fetchModelSettings: vi.fn(modelSettings(['left', 'right'])),
      principalGeneration: createCoreSignal(0),
    }
    const ed: WidgetEditorState = {
      tab: {} as Tab,
      graphId: 'g0',
      target: { kind: 'input', nodeId: 'n0', valueKey: 'asset' },
      label: 'Asset',
      spec: { widgetType: 'ASSET', kind, options: { accept: ['application/x-safetensors'] } },
      declaredType,
      multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      initial,
      ...(inRow ? { inRow: { look: 'original' as const, nodeTop: 0, nodeBottom: 100, storedAtOpen: initial } } : {}),
    }
    const backend = { protocol: 'dinkster', id: 'native', connection }
    const retainPickerAssets = vi.fn().mockResolvedValue(undefined)
    const app = {
      modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => backend,
      retainPickerAssets,
      dispatchEditTo: dispatchTo,
      widgetRegistry: { kind: () => undefined },
    } as unknown as AppState
    const unmount = mountEditor
      ? render(() => <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={close} />, root)
      : () => {}
    return { root, close, dispatchTo, connection, ed, digestA, digestB, unmount, app, retainPickerAssets }
  }

  it('recovers mount discovery in the file picker without claiming an empty folder', async () => {
    const mounted = catalogAssetEditor('file/binary', undefined, null, false)
    mounted.connection.listMounts.mockRejectedValueOnce(new RequestFailure('GET', '/api/mounts', 503, 'catalog unavailable'))
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    try {
      await vi.waitFor(() => expect(mounted.root.textContent).toContain('Could not load files'))
      expect(mounted.root.textContent).not.toContain('No folders to browse')
      expect(mounted.root.textContent).not.toContain('No files found')
      const retry = [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Retry')!
      expect(retry).toBeDefined()
      retry.click()
      await vi.waitFor(() => expect(mounted.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(1))
      expect(mounted.root.textContent).not.toContain('Could not load files')
      expect(mounted.root.textContent).toContain('shared.safetensors')
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
    } finally { dispose() }
  })

  it('picks a scalar file directly from the row and refuses a pick after its document changes', async () => {
    const mounted = catalogAssetEditor('file/binary', undefined, null, true, true)
    try {
      await vi.waitFor(() => expect(mounted.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(1))
      expect(mounted.root.querySelector('[data-editor-surface="asset-quick-list"]')).not.toBeNull()
      expect(mounted.root.querySelector('dialog')).toBeNull()
      const input = mounted.root.querySelector<HTMLInputElement>('input[role="combobox"]')!
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await vi.waitFor(() => expect(mounted.close).toHaveBeenCalledOnce())
      expect(mounted.dispatchTo).toHaveBeenCalledWith(mounted.ed.tab, {
        command: 'node.setValue', params: {
          graphId: 'g0', nodeId: 'n0', inputId: 'asset', value: {
            digest: mounted.digestB, name: 'shared.safetensors', size: 200,
            mediaType: 'application/x-safetensors', virtualPath: 'b/shared.safetensors',
          },
        },
      })
    } finally { mounted.unmount() }

    const changed = catalogAssetEditor('file/binary', undefined, null, true, true)
    try {
      await vi.waitFor(() => expect(changed.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(1))
      Object.assign(changed.ed.tab.store, { revision: 1 })
      changed.root.querySelector<HTMLElement>('[data-testid="collection-entry"]')!.click()
      expect(changed.dispatchTo).not.toHaveBeenCalled()
      expect(changed.close).not.toHaveBeenCalled()
      expect(changed.root.textContent).toContain('The field changed.')
    } finally { changed.unmount() }
  })

  it('opens the system chooser and leaves cancellation unchanged', async () => {
    const mounted = catalogAssetEditor('file/binary', undefined, null, true, true)
    try {
      const chooser = mounted.root.querySelector<HTMLInputElement>('input[type="file"]')!
      const clicked = vi.spyOn(chooser, 'click').mockImplementation(() => {})
      const add = [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Upload')!
      add.click()
      expect(clicked).toHaveBeenCalledOnce()
      expect(mounted.root.querySelector('dialog')).toBeNull()
      chooser.dispatchEvent(new Event('change', { bubbles: true }))
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
      expect(mounted.close).not.toHaveBeenCalled()
      expect(mounted.root.querySelector('dialog')).toBeNull()
    } finally { mounted.unmount() }
  })

  it('says no upload limit in the list, and Upload in the chooser, for every transfer', async () => {
    for (const capabilities of [
      { importFile: true, importProgress: true },
      { importFile: false, importProgress: true },
      { importFile: true, importProgress: false },
    ]) {
      window.dinksterDesktop = {
        fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: false, ...capabilities }),
        chooseDirectory: async () => undefined,
        importFile: async () => { throw new Error('The caption must not import a file') },
        cancelFileImport: async () => {},
      }
      const mounted = catalogAssetEditor('file/binary', undefined, null, false, true)
      const imports = { id: 'imports', path: '/studio/imports', mode: 'readwrite', state: 'ready' }
      Object.assign(mounted.connection, {
        fetchMountSettings: async () => ({ mounts: [imports], mountChangesAllowed: false }),
        fetchMountLocations: async () => ({ mounts: [imports], activeMounts: [imports], importMount: 'imports' }),
        uploadLimits: createCoreSignal<UploadLimits>({
          generic: 7 * 1024 * 1024, 'media/image': 9 * 1024 * 1024, 'media/audio': 12 * 1024 * 1024,
          'media/video': 18 * 1024 * 1024, 'media/model3d': 5 * 1024 * 1024, 'data/latent': 15 * 1024 * 1024,
        }),
      })
      const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
        viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
      try {
        const native = capabilities.importFile && capabilities.importProgress
        const browse = await vi.waitFor(() => [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Browse')!)
        expect(mounted.root.textContent).not.toContain('up to')
        browse.click()
        expect(mounted.root.textContent).not.toMatch(/uploads up to/i)
        await vi.waitFor(() => expect(mounted.root.querySelector('[data-testid="asset-editor"]')).not.toBeNull())
        await vi.waitFor(() => expect(mounted.root.querySelector('[data-testid="asset-upload-trigger"]')?.textContent).toBe('Upload'))
        expect(mounted.dispatchTo).not.toHaveBeenCalled()
      } finally { dispose(); delete window.dinksterDesktop }
    }
  })

  it('follows the live catalog while the chooser is open', async () => {
    const mounted = catalogAssetEditor('file/binary', undefined, null, false)
    const limits = createCoreSignal<UploadLimits>(undefined)
    Object.assign(mounted.connection, { uploadLimits: limits })
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    const trigger = () => mounted.root.querySelector('[data-testid="asset-upload-trigger"]')
    const input = () => mounted.root.querySelector<HTMLInputElement>('input[type="file"]')!
    try {
      await vi.waitFor(() => expect(trigger()?.textContent).toBe('Upload'))
      expect(input().disabled).toBe(false)
      limits.set(false)
      await vi.waitFor(() => expect(trigger()).toBeNull())
      expect(input().disabled).toBe(true)
      limits.set({ generic: 1024 })
      await vi.waitFor(() => expect(trigger()?.textContent).toBe('Upload'))
      expect(input().disabled).toBe(false)
    } finally { dispose() }
  })

  it('names the held file under the grid before its page has loaded', async () => {
    const viewKey = 'dinkster.asset-quick-view:file/binary'
    localStorage.setItem(viewKey, 'grid')
    const initial = { digest: `blake3:${'b'.repeat(64)}`, name: 'saved.safetensors', size: 20,
      mediaType: 'application/x-safetensors', virtualPath: 'mounts/left/saved.safetensors' }
    const mounted = catalogAssetEditor('file/binary', undefined, initial, false, true)
    mounted.connection.listMountEntries.mockImplementation(async (_mountId, request) => ({
      entries: [request?.q === 'saved.safetensors'
        ? { ...initial, kind: 'file/binary' }
        : { ...initial, digest: mounted.digestA, name: 'newer.safetensors', kind: 'file/binary', virtualPath: 'mounts/left/newer.safetensors' }],
      ...(request?.q ? {} : { cursor: 'next' }),
    }))
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    try {
      await vi.waitFor(() => expect(mounted.root.querySelector('[data-testid="asset-quick-caption"]')?.textContent).toContain('saved.safetensors'))
      expect(mounted.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(1)
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
    } finally { dispose(); localStorage.removeItem(viewKey) }
  })

  it('opens the quick list for a VAE that may also hold a file', async () => {
    const mounted = catalogAssetEditor('model/vae', { kind: 'union', names: ['COMBO', 'ASSET'] }, 'pixel_space', false, true)
    const ed: WidgetEditorState = { ...mounted.ed, spec: { ...mounted.ed.spec!, selection: true } }
    const app = { ...mounted.app, backendsTick: createCoreSignal(0) } as unknown as AppState
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    try {
      await vi.waitFor(() => expect(mounted.root.querySelector('[data-editor-surface="asset-quick-list"]')).not.toBeNull())
      expect(mounted.root.querySelector('[data-testid="asset-selection-editor"]')).toBeNull()
    } finally { dispose() }
  })

  it('marks the file in use and picks only the focused file on Enter', async () => {
    const initial = { digest: `blake3:${'b'.repeat(64)}`, name: 'saved.safetensors', size: 20,
      mediaType: 'application/x-safetensors', virtualPath: 'mounts/left/saved.safetensors' }
    const mounted = catalogAssetEditor('file/binary', undefined, initial, false, true)
    mounted.connection.listMountEntries.mockResolvedValue({ entries: [
      { ...initial, kind: 'file/binary' },
      { ...initial, digest: mounted.digestA, name: 'other.safetensors', kind: 'file/binary', virtualPath: 'mounts/right/other.safetensors' },
    ] })
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    try {
      await vi.waitFor(() => expect(mounted.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(2))
      const rows = mounted.root.querySelectorAll<HTMLElement>('[data-testid="collection-entry"]')
      expect(rows[0]!.querySelector('.asset-quick-check')).not.toBeNull()
      expect(rows[1]!.querySelector('.asset-quick-check')).toBeNull()
      rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      expect(rows[0]!.getAttribute('aria-selected')).toBe('true')
      expect(rows[1]!.getAttribute('aria-selected')).toBe('false')
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
      rows[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await vi.waitFor(() => expect(mounted.close).toHaveBeenCalledOnce())
      expect(mounted.dispatchTo).toHaveBeenCalledWith(mounted.ed.tab, {
        command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'asset', value: {
          ...initial, digest: mounted.digestA, name: 'other.safetensors', virtualPath: 'mounts/right/other.safetensors',
        } },
      })
    } finally { dispose() }
  })

  it.each([false, true])('keeps a host-owned copy alive after its chooser closes, stopped=%s', async (stopped) => {
    const spec = { widgetType: 'ASSET', kind: 'file/binary', options: { accept: ['application/x-safetensors'] } }
    const schema: NodeSchema = { type: 'CopyFixture', displayName: 'Copy', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'asset', optional: false, type: { kind: 'concrete', name: 'ASSET' }, widget: spec }],
    }
    const doc = importLitegraph({ nodes: [{ id: 1, type: schema.type, widgets_values: [null] }], links: [] }, () => schema).document!
    const app = createWorkflowApp([schema])
    await app.openDocument(doc, 'Copy')
    const tab = app.activeTab()!
    const initial = { digest: `blake3:${'b'.repeat(64)}`, name: 'saved.safetensors', size: 20,
      mediaType: 'application/x-safetensors', virtualPath: 'mounts/input/saved.safetensors' }
    const imported = { ...initial, digest: `blake3:${'a'.repeat(64)}`, name: 'chosen.safetensors', size: 3,
      virtualPath: 'mounts/input/chosen.safetensors' }
    expect((await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'n1', inputId: 'asset', value: initial,
    } })).ok).toBe(true)
    vi.spyOn(app.connection, 'listMounts').mockResolvedValue([])
    vi.spyOn(app.connection, 'fetchMountSettings').mockResolvedValue({ mounts: [], mountChangesAllowed: false })
    let finish!: (asset: typeof imported) => void
    let signal!: AbortSignal
    vi.spyOn(app.connection, 'uploadNamedAsset').mockImplementation((_file, options) => {
      signal = options!.signal!
      return new Promise((resolve) => { finish = resolve })
    })
    const ed: WidgetEditorState = { tab, graphId: 'g0', target: { kind: 'input', nodeId: 'n1', valueKey: 'asset' },
      label: 'File', spec, declaredType: { kind: 'concrete', name: 'ASSET' }, initial, multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      inRow: { look: 'original', nodeTop: 0, nodeBottom: 100, storedAtOpen: initial },
    }
    const imports = createAssetFieldImports(app, () => true)
    const [open, setOpen] = createSignal(true)
    const root = document.createElement('div'); document.body.append(root)
    let pending: Promise<void> | undefined
    const dispose = render(() => <Show when={open()}><WidgetEditor app={app} ed={ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })}
      onAssetFileImport={(file) => { pending = imports.start(ed, file) }} onClose={() => setOpen(false)} /></Show>, root)
    const stored = () => tab.store.doc.graphs['g0']!.nodes['n1']!.values['asset']
    try {
      const chooser = root.querySelector<HTMLInputElement>('input[type="file"]')!
      Object.defineProperty(chooser, 'files', { value: [new File(['abc'], 'chosen.safetensors', { type: 'application/x-safetensors' })] })
      chooser.dispatchEvent(new Event('change', { bubbles: true }))
      expect(open()).toBe(false)
      expect(root.querySelector('[data-testid="widget-editor"]')).toBeNull()
      expect(root.querySelector('dialog')).toBeNull()
      await vi.waitFor(() => expect(finish).toBeDefined())
      expect(signal.aborted).toBe(false)
      expect(stored()).toEqual(initial)
      expect([...imports.states().values()][0]?.phase).toBe('copying')
      if (stopped) {
        imports.stop(ed)
        expect(signal.aborted).toBe(true)
      }
      finish(imported)
      await pending
      expect(stored()).toEqual(stopped ? initial : imported)
      expect(imports.states().size).toBe(0)
    } finally { imports.dispose(); dispose(); app.dispose(); vi.unstubAllGlobals() }
  })

  it.each([true, false])('commits an imported quick-list file without a host only after successful import: %s', async (accepted) => {
    const initial = { digest: `blake3:${'b'.repeat(64)}`, name: 'saved.safetensors', size: 20,
      mediaType: 'application/x-safetensors', virtualPath: 'mounts/left/saved.safetensors' }
    const mounted = catalogAssetEditor('file/binary', undefined, initial, false, true)
    const imported = { digest: mounted.digestA, name: 'chosen.safetensors', size: 3,
      mediaType: 'application/x-safetensors', virtualPath: 'mounts/left/chosen.safetensors' }
    const upload = vi.fn().mockResolvedValue(imported)
    Object.assign(mounted.connection, {
      uploadNamedAsset: upload, listLocalAssets: async () => ({ assets: [] }), checkAssetAvailability: async () => [],
    })
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    try {
      const chooser = mounted.root.querySelector<HTMLInputElement>('input[type="file"]')!
      Object.defineProperty(chooser, 'files', { value: [new File(['abc'], accepted ? 'chosen.safetensors' : 'wrong.txt', {
        type: accepted ? 'application/x-safetensors' : 'text/plain',
      })] })
      chooser.dispatchEvent(new Event('change', { bubbles: true }))
      expect(mounted.root.querySelector('dialog')).not.toBeNull()
      if (accepted) {
        await vi.waitFor(() => expect(mounted.close).toHaveBeenCalledOnce())
        expect(upload).toHaveBeenCalledOnce()
        expect(mounted.dispatchTo).toHaveBeenCalledWith(mounted.ed.tab, {
          command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'asset', value: imported },
        })
      } else {
        await vi.waitFor(() => expect(mounted.root.textContent).toContain('Unsupported file type: text/plain'))
        expect(upload).not.toHaveBeenCalled()
        expect(mounted.dispatchTo).not.toHaveBeenCalled()
        expect(mounted.close).not.toHaveBeenCalled()
      }
      expect(mounted.ed.initial).toEqual(initial)
    } finally { dispose() }
  })

  it.each([1, 2])('opens the quick list at All and keeps a chosen place through filtering, views and scroll pages with %s mounts', async (count) => {
    const viewKey = 'dinkster.asset-quick-view:file/binary'
    localStorage.removeItem(viewKey)
    const mounted = catalogAssetEditor('file/binary', undefined, null, false, true)
    mounted.connection.listMounts.mockResolvedValue([
      { id: 'left', mode: 'read', state: 'ready', kind: 'file/binary' },
      ...(count === 2 ? [{ id: 'right', mode: 'read', state: 'ready', kind: 'file/binary' }] : []),
      { id: 'absent', mode: 'read', state: 'missing', kind: 'file/binary' },
    ])
    mounted.connection.listMountEntries.mockImplementation(async (_mountId, request) => ({
      entries: [{ digest: mounted.digestA, name: request?.cursor ? 'older.safetensors' : 'newer.safetensors', size: 10,
        mediaType: 'application/x-safetensors', kind: 'file/binary', virtualPath: `mounts/left/${request?.cursor ? 'older' : 'newer'}.safetensors` }],
      ...(request?.cursor ? {} : { cursor: 'next' }),
    }))
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    try {
      await vi.waitFor(() => expect(mounted.root.textContent).toContain('newer.safetensors'))
      expect(mounted.connection.listMountEntries).toHaveBeenLastCalledWith(undefined, expect.objectContaining({
        mountIds: count === 1 ? ['left'] : ['left', 'right'], recursive: true, sort: 'newest',
      }))
      if (count === 2) {
        mounted.root.querySelector<HTMLButtonElement>('.asset-place .dinkster-menu-trigger')!.click()
        const places = [...document.querySelectorAll<HTMLButtonElement>('.dinkster-menu-item')]
        expect(places.map((item) => item.textContent?.trim())).toEqual(['All', 'left', 'right'])
        places[2]!.click()
        await vi.waitFor(() => expect(mounted.connection.listMountEntries).toHaveBeenLastCalledWith('right', expect.anything()))
      }
      const field = mounted.root.querySelector<HTMLInputElement>('input[role="combobox"]')!
      field.value = 'newer'; field.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(mounted.connection.listMountEntries).toHaveBeenLastCalledWith(count === 1 ? undefined : 'right', expect.objectContaining({ q: 'newer', recursive: true, sort: 'newest' })))
      const pictures = mounted.root.querySelector<HTMLInputElement>('input[type="radio"][value="grid"]')!
      pictures.click()
      expect(mounted.root.querySelector('.collection-items.grid')).not.toBeNull()
      expect(localStorage.getItem(viewKey)).toBe('grid')
      const viewport = mounted.root.querySelector<HTMLElement>('[data-testid="collection-items"]')!
      Object.defineProperties(viewport, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } })
      viewport.scrollTop = 800; viewport.dispatchEvent(new Event('scroll'))
      await vi.waitFor(() => expect(mounted.root.textContent).toContain('older.safetensors'))
      expect(mounted.connection.listMountEntries).toHaveBeenLastCalledWith(count === 1 ? undefined : 'right', expect.objectContaining({ q: 'newer', cursor: 'next', recursive: true, sort: 'newest' }))
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
      dispose()
      const reopened = render(() => <WidgetEditor app={mounted.app} ed={mounted.ed}
        viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
      try {
        await vi.waitFor(() => expect(mounted.root.textContent).toContain('newer.safetensors'))
        expect(mounted.connection.listMountEntries).toHaveBeenLastCalledWith(undefined, expect.not.objectContaining({ q: 'newer' }))
        expect(mounted.root.querySelector('.collection-items.grid')).not.toBeNull()
      } finally { reopened() }
    } finally { dispose(); localStorage.removeItem(viewKey) }
  })

  it('uses grouped model variants with kind-scoped scans and commits an exact variant ref', async () => {
    const mounted = catalogAssetEditor('model/checkpoint', undefined, null, false)
    const readEntries = mounted.connection.listMountEntries.getMockImplementation()!
    mounted.connection.listMountEntries.mockImplementation(async (mountId, request) => {
      const page = await readEntries(mountId, request)
      return mountId === 'left' ? { entries: [...page.entries, { digest: `blake3:${'e'.repeat(64)}`, name: 'detail-lora.safetensors', size: 50,
        mediaType: 'application/x-safetensors', kind: 'model/lora', virtualPath: 'a/detail-lora.safetensors' }] } : page
    })
    const dispose = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    const choices = await modelChoices(mounted.root, 2)

    // Model kinds show no upload-limit copy: the generic 16 MiB enforcement
    // bound is not an authoritative model limit.
    expect(mounted.root.textContent).not.toContain('per file')
    expect(mounted.root.textContent).not.toContain('detail-lora.safetensors')
    expect(mounted.root.querySelectorAll('[data-testid="logical-model-conflict"]')).toHaveLength(0)
    expect(mounted.root.querySelector('input[aria-label="Search checkpoints"]')).not.toBeNull()
    expect(mounted.root.querySelector('[data-testid="asset-upload-trigger"]')).toBeNull()
    expect(mounted.connection.listMountEntries).toHaveBeenCalledTimes(1)
    expect(mounted.connection.listMountEntries).toHaveBeenCalledWith(undefined, expect.objectContaining({
      mountIds: ['left', 'right'], kind: 'model/checkpoint', recursive: true,
    }))
    choices[1]!.click()
    await vi.waitFor(() => expect(choices[1]!.getAttribute('aria-pressed')).toBe('true'))
    expect(mounted.root.querySelectorAll('[data-testid="logical-model-conflict"]')).toHaveLength(0)
    choices[0]!.focus()
    expect(choices[1]!.getAttribute('aria-pressed')).toBe('true')
    expect(choices[0]!.getAttribute('aria-pressed')).toBe('false')
    expect(mounted.root.querySelector('[data-testid="asset-picked-model"]')?.textContent).toContain('a/shared.safetensors')
    const search = mounted.root.querySelector<HTMLInputElement>('input[aria-label="Search checkpoints"]')!
    search.value = 'absent-model'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    expect(mounted.root.textContent).toContain('No matching models')
    expect(mounted.root.querySelector('.dinkster-models button')).toBeNull()
    search.value = 'shared'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await modelChoices(mounted.root, 2)
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    expect(mounted.dispatchTo).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo).toHaveBeenCalledWith(mounted.ed.tab, {
      command: 'node.setValue',
      params: {
        graphId: 'g0', nodeId: 'n0', inputId: 'asset',
        value: {
          digest: mounted.digestB,
          name: 'shared.safetensors',
          size: 200,
          mediaType: 'application/x-safetensors',
          virtualPath: 'mounts/right/b/shared.safetensors',
        },
      },
    })
    dispose()
  })

  it('scopes model grouping to the chosen folder without changing the staged file', async () => {
    const mounted = catalogAssetEditor('model/checkpoint', undefined, null, false)
    const right = { digest: mounted.digestA, name: 'shared.safetensors', size: 100,
      mediaType: 'application/x-safetensors', kind: 'model/checkpoint', virtualPath: 'mounts/right/z/shared.safetensors' }
    mounted.connection.listMountEntries.mockImplementation(async (mount) => ({
      entries: mount === undefined
        ? [{ ...right, virtualPath: 'mounts/left/a/shared.safetensors' }, right]
        : [mount === 'right' ? right : { ...right, virtualPath: 'mounts/left/a/shared.safetensors' }],
    }))
    const unmount = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    try {
      await modelChoices(mounted.root, 1)
      expect(mounted.root.querySelector('[data-testid="asset-chooser-place"][aria-current="location"]')?.textContent?.trim()).toBe('All')
      chooserPlace(mounted.root, 'right')!.click()
      const choices = await modelChoices(mounted.root, 1)
      choices[0]!.click()
      await vi.waitFor(() => expect(choices[0]!.getAttribute('aria-pressed')).toBe('true'))
      expect(mounted.root.querySelector('[data-testid="asset-picked-model"]')?.textContent).toContain('z/shared.safetensors')
      chooserPlace(mounted.root, 'left')!.click()
      await modelChoices(mounted.root, 1)
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
      mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
      expect(mounted.dispatchTo).toHaveBeenCalledWith(mounted.ed.tab, {
        command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'asset',
          value: { digest: mounted.digestA, name: right.name, size: right.size,
            mediaType: right.mediaType, virtualPath: right.virtualPath } },
      })
    } finally { unmount() }
  })

  it('does not commit a pending pick after cancellation', async () => {
    const mounted = catalogAssetEditor('model/checkpoint')
    let complete!: () => void
    mounted.connection.listMountEntries.mockImplementationOnce(() => new Promise((resolve) => { complete = () => resolve({ entries: [] }) }))
    mounted.unmount()
    const unmount = render(() => <WidgetEditor app={prepareAssetEditorApp(mounted.app, mounted.ed)} ed={mounted.ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    await vi.waitFor(() => expect(complete).toBeTypeOf('function'))
    const cancel = [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.toLowerCase() === 'cancel')!
    cancel.click()
    expect(mounted.close).toHaveBeenCalledOnce()
    complete()
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    unmount()
  })

  it.each(['live', 'edited', 'closed', 'disconnected', 'registry', 'disposed'].flatMap((scenario) =>
    [false, true].map((stored) => ({ scenario, stored }))))(
    'applies picks only while their captured context is current: $scenario stored=$stored', async ({ scenario, stored }) => {
      const schema: NodeSchema = { type: 'PickerFixture', displayName: 'Picker', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'asset', optional: false, type: { kind: 'concrete', name: 'ASSET' },
          widget: { widgetType: 'ASSET', kind: 'model/checkpoint', options: { accept: ['application/x-safetensors'] } } }],
      }
      const doc = importLitegraph({ nodes: [{ id: 1, type: schema.type, widgets_values: [null] }], links: [] }, () => schema).document!
      const app = createWorkflowApp([schema])
      const status = app.connection.status as Signal<ReturnType<typeof app.connection.status.get>>
      status.set('connected')
      expect((await app.openDocument(doc, 'Picker'))).toEqual([])
      const tab = app.activeTab()!
      const ref = { digest: `blake3:${'c'.repeat(64)}`, name: 'chosen.safetensors', size: 12,
        mediaType: 'application/x-safetensors', virtualPath: 'models/chosen.safetensors' }
      vi.spyOn(app.connection, 'listMounts').mockResolvedValue([{ id: 'models', mode: 'read', state: 'ready', kind: 'model/checkpoint' }])
      vi.spyOn(app.connection, 'listMountEntries').mockResolvedValue({ entries: [{ ...ref, kind: 'model/checkpoint' }] })
      vi.spyOn(app.connection, 'listLocalAssets').mockResolvedValue({ assets: [] })
      vi.spyOn(app.connection, 'checkAssetAvailability').mockResolvedValue([])
      vi.spyOn(app.connection, 'fetchAssetLocations').mockResolvedValue([])
      vi.spyOn(app.connection, 'fetchAssetLocationDetails').mockResolvedValue([])
      vi.spyOn(app.connection, 'fetchModelSettings').mockImplementation(modelSettings(['models']) as unknown as typeof app.connection.fetchModelSettings)
      const dispatch = vi.spyOn(app, 'dispatchEditTo')
      const root = document.createElement('div'); document.body.append(root)
      const mountPicker = () => render(() => <WidgetEditor app={app} ed={{ tab, graphId: 'g0',
        target: { kind: 'input', nodeId: 'n1', valueKey: 'asset' }, label: 'Model',
        spec: { widgetType: 'ASSET', kind: 'model/checkpoint', options: { accept: ['application/x-safetensors'] } },
        declaredType: { kind: 'concrete', name: 'ASSET' }, initial: stored ? ref : null,
        multiline: false, rect: { x: 0, y: 0, width: 180, height: 24 },
      }} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={() => {}} />, root)
      let unmount = mountPicker()
      try {
        const choices = await modelChoices(root, 1)
        if (!stored) choices[0]!.click()
        await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-selection-summary"]')?.textContent).toContain(ref.name))
        await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.disabled).toBe(false))
        if (scenario === 'edited') expect((await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
          graphId: 'g0', nodeId: 'n1', inputId: 'asset',
          value: { ...ref, digest: `blake3:${'d'.repeat(64)}`, name: 'edited.safetensors' },
        } })).ok).toBe(true)
        if (scenario === 'closed') app.closeTab(tab.id)
        if (scenario === 'disconnected') {
          vi.stubGlobal('WebSocket', class { close() {} })
          app.connection.connect(); app.connection.disconnect()
        }
        if (scenario === 'registry') app.registry.set({ ...app.registry.get()!, hash: 'replacement' })
        if (scenario === 'disposed') {
          vi.stubGlobal('WebSocket', class { close() {} })
          app.connection.connect()
          app.dispose()
        }
        dispatch.mockClear()
        root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
        if (scenario === 'live') {
          await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(tab, expect.objectContaining({
            command: 'node.setValue', params: expect.objectContaining({ value: ref }),
          })))
        } else {
          if (scenario === 'disconnected' || scenario === 'disposed')
            await vi.waitFor(() => expect(root.querySelector('.asset-chooser-files')?.textContent).toBe('The engine is not connected.'))
          else expect(root.querySelector('[data-testid="asset-error"]')?.textContent)
              .toContain('The edit was not accepted. Retry or cancel to keep the stored value.')
          expect(dispatch).not.toHaveBeenCalled()
        }
      } finally { unmount(); app.dispose(); vi.unstubAllGlobals() }
    },
  )

  it.each([false, true])('offers Clear only for a stored value with nothing picked, stored=%s', async (stored) => {
    const initial = stored ? { digest: `blake3:${'c'.repeat(64)}`, name: 'previous.safetensors', size: 300,
      mediaType: 'application/x-safetensors', virtualPath: '' } : null
    const mounted = catalogAssetEditor('model/checkpoint', undefined, initial)
    const choices = await modelChoices(mounted.root, 2)

    expect(mounted.root.querySelector('[data-testid="asset-apply"]') !== null).toBe(stored)
    expect(mounted.root.querySelector('[data-testid="asset-clear"]')).toBeNull()
    choices[0]!.click()
    await vi.waitFor(() => expect(mounted.root.querySelector('[data-testid="asset-apply"]')?.textContent).toContain('Use checkpoint'))
    choices[0]!.click()
    await vi.waitFor(() => expect(mounted.root.querySelector('[data-testid="asset-selection-summary"]')?.textContent).toContain('Nothing selected'))
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    expect(mounted.root.querySelector('[data-testid="asset-apply"]')).toBeNull()
    const clear = mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-clear"]')
    if (stored) {
      expect(clear?.textContent?.trim()).toBe('Clear')
      clear!.click()
      expect(mounted.dispatchTo).toHaveBeenCalledWith(mounted.ed.tab, {
        command: 'node.setValue',
        params: { graphId: 'g0', nodeId: 'n0', inputId: 'asset', value: null },
      })
    } else {
      expect(clear).toBeNull()
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
      expect(mounted.root.textContent).toContain('Cancel')
    }
    mounted.unmount()
  })

  it('stages exact grouped variant refs for one multi-select Apply command', async () => {
    const mounted = catalogAssetEditor('model/checkpoint', {
      kind: 'list', element: { kind: 'asset', element: { kind: 'concrete', name: 'comfy.MODEL' } },
    })
    const choices = await modelChoices(mounted.root, 2)
    choices[1]!.click()
    await vi.waitFor(() => expect(choices[1]!.getAttribute('aria-pressed')).toBe('true'))
    expect(mounted.root.querySelector('[data-testid="asset-picked-model"]')?.textContent).toContain('b/shared.safetensors')
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    expect(mounted.dispatchTo).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo.mock.calls[0]?.[1]).toMatchObject({
      command: 'node.setValue',
      params: { value: [{
        digest: mounted.digestB,
        name: 'shared.safetensors',
        size: 200,
        mediaType: 'application/x-safetensors',
        virtualPath: 'mounts/right/b/shared.safetensors',
      }] },
    })
    mounted.unmount()
  })

  it('uses digest identity when a grouped multi-selection starts on a non-primary alias', async () => {
    const aliasRef = {
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'renamed-shared.safetensors',
      size: 100,
      mediaType: 'application/x-safetensors',
      virtualPath: 'legacy/renamed-shared.safetensors',
    }
    const mounted = catalogAssetEditor('model/checkpoint', {
      kind: 'list', element: { kind: 'asset', element: { kind: 'concrete', name: 'comfy.MODEL' } },
    }, [aliasRef])
    const canonical = (await modelChoices(mounted.root, 2))[0]!

    expect(canonical.getAttribute('aria-pressed')).toBe('true')
    expect(mounted.root.querySelector('[data-testid="asset-picked-model"]')?.textContent).toContain('a/shared.safetensors')
    canonical.click()
    await vi.waitFor(() => expect(canonical.getAttribute('aria-pressed')).toBe('false'))
    expect(mounted.root.querySelector('[data-testid="asset-clear"]')?.textContent?.trim()).toBe('Clear')
    canonical.click()
    await vi.waitFor(() => expect(canonical.getAttribute('aria-pressed')).toBe('true'))
    expect(mounted.root.querySelector('[data-testid="asset-apply"]')?.textContent?.trim()).toBe('Use checkpoint')
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    const value = (mounted.dispatchTo.mock.calls[0]?.[1] as { params: { value: readonly typeof aliasRef[] } }).params.value
    expect(value).toHaveLength(1)
    expect(value[0]).toEqual({
      digest: aliasRef.digest,
      name: 'shared.safetensors',
      size: 100,
      mediaType: 'application/x-safetensors',
      virtualPath: 'mounts/left/a/shared.safetensors',
    })
    expect(new Set(value.map((ref) => ref.digest)).size).toBe(value.length)
    mounted.unmount()
  })

  it('deduplicates same-digest aliases on grouped Apply without requiring a toggle', async () => {
    const first = {
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'first-alias.safetensors',
      size: 100,
      mediaType: 'application/x-safetensors',
      virtualPath: 'legacy/first-alias.safetensors',
    }
    const second = { ...first, name: 'second-alias.safetensors', virtualPath: 'legacy/second-alias.safetensors' }
    const mounted = catalogAssetEditor('model/checkpoint', {
      kind: 'list', element: { kind: 'asset', element: { kind: 'concrete', name: 'comfy.MODEL' } },
    }, [first, second])
    await modelChoices(mounted.root, 2)

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    const value = (mounted.dispatchTo.mock.calls[0]?.[1] as { params: { value: readonly typeof first[] } }).params.value
    expect(value).toEqual([first])
    mounted.unmount()
  })

  it('distinguishes failed model reads from empty results and lets Refresh recover', async () => {
    const mounted = catalogAssetEditor('model/checkpoint')
    const readEntries = mounted.connection.listMountEntries.getMockImplementation()!
    mounted.connection.listMountEntries.mockRejectedValue(new RequestFailure('GET', '/api/mounts/left/entries', 503, 'catalog unavailable'))
    await vi.waitFor(() => expect(mounted.root.querySelector('[role="alert"]')?.textContent).toBe('Could not read models. Retry'))
    expect(mounted.root.textContent).not.toContain('The engine reported an error')

    const refresh = () => optionItem(mounted.root, 'Refresh')
    expect(refresh().disabled).toBe(false)
    mounted.root.querySelector<HTMLButtonElement>('button[aria-label="Sort and options"]')!.click()
    expect(document.querySelector('.dinkster-menu-item')).toBeNull()
    expect(mounted.root.textContent).not.toContain('No model folders')
    const search = mounted.root.querySelector<HTMLInputElement>('input[type="search"]')!
    search.value = 'missing'; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(mounted.root.textContent).not.toContain('No matching models')
    search.value = ''; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    mounted.connection.listMountEntries.mockImplementation(async (...args) => {
      if (args[0] === undefined || args[0] === 'left') throw new RequestFailure('GET', '/api/mounts/left/entries', 503, 'catalog unavailable')
      return readEntries(...args)
    })
    mounted.root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
    await modelChoices(mounted.root, 1)
    expect(mounted.root.querySelector('[role="alert"]')?.textContent).toBe('Could not load models from left. Retry')
    expect(mounted.root.textContent).toContain('shared.safetensors')
    mounted.connection.listMountEntries.mockImplementation(readEntries)
    mounted.root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
    await modelChoices(mounted.root, 2)
    expect(mounted.root.querySelector('[role="alert"]')).toBeNull()
    mounted.connection.listMountEntries.mockResolvedValue({ entries: [] })
    refresh().click()
    await vi.waitFor(() => expect(mounted.root.textContent).toContain('No model folders'))
    mounted.unmount()
  })

  const unresolvedAssetEditor = (
    overrides: Partial<AppState> = {},
    initial: WidgetEditorState['initial'] = 'models/checkpoints/missing-model.safetensors',
    declaredType: WidgetEditorState['declaredType'] = { kind: 'concrete', name: 'ASSET' },
    spec?: WidgetEditorState['spec'],
  ) => {
    const root = document.createElement('div')
    document.body.append(root)
    const close = vi.fn()
    const dispatchTo = vi.fn().mockReturnValue({ ok: true, diagnostics: [] })
    const connection = {
      ...assetLocationMethods,
      listMounts: vi.fn().mockResolvedValue([]),
      guessAssets: vi.fn().mockResolvedValue([]),
      listAssetSelections: vi.fn().mockResolvedValue([{ name: 'pixel_space', shape: 'literal' }, { name: 'taesd', shape: 'pair' }]),
      fetchModelSettings: modelSettings([]),
      principalGeneration: createCoreSignal(0),
    }
    const ed: WidgetEditorState = {
      tab: {} as Tab,
      graphId: 'g0',
      target: { kind: 'input', nodeId: 'n0', valueKey: 'ckpt_name' },
      label: 'Checkpoint',
      spec: spec ?? {
        widgetType: 'ASSET',
        kind: 'model/checkpoint',
        options: { accept: ['application/x-safetensors', 'application/octet-stream'] },
      },
      declaredType,
      multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      initial,
    }
    const backend = { protocol: 'dinkster', id: 'native', connection, scopedClient: { remoteChoiceAuthority: () => 0 } }
    const app = {
      backendsTick: createCoreSignal(0),
      modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => backend,
      retainPickerAssets: vi.fn().mockResolvedValue(undefined),
      dispatchEditTo: dispatchTo,
      widgetRegistry: { kind: () => undefined },
      widgetRegistryForTab: () => app.widgetRegistry,
      ...overrides,
    } as unknown as AppState
    const unmount = render(() => (
      <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={close} />
    ), root)
    return { root, close, dispatchTo, connection, ed, unmount }
  }

  it('commits one source name from the native selection dialog without guessing a file', async () => {
    const mounted = unresolvedAssetEditor({}, 'pixel_space', undefined, {
      widgetType: 'ASSET', kind: 'model/vae', selection: true, options: {},
    })
    await vi.waitFor(() => expect(mounted.root.querySelector('[data-entry="taesd"]')).not.toBeNull())
    mounted.root.querySelector<HTMLElement>('[data-entry="taesd"]')!.click()
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    const apply = [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === 'Use selection')!
    apply.click()
    expect(mounted.dispatchTo).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo.mock.calls[0]?.[1]).toMatchObject({
      command: 'node.setValue', params: { value: 'taesd' },
    })
    await vi.waitFor(() => expect(mounted.close).toHaveBeenCalledOnce())
    expect(mounted.connection.guessAssets).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('keeps a staged source name across file browsing and restricts files to the VAE union', async () => {
    const selection = { widgetType: 'ASSET', kind: 'model/vae', selection: true, options: {} } as const
    const scalar = unresolvedAssetEditor({}, 'pixel_space', { kind: 'concrete', name: 'COMBO' }, selection)
    await vi.waitFor(() => expect(scalar.root.querySelector('[data-entry="taesd"]')).not.toBeNull())
    expect(scalar.root.textContent).not.toContain('Browse files')
    scalar.unmount()
    const mounted = unresolvedAssetEditor({}, 'pixel_space', { kind: 'union', names: ['COMBO', 'ASSET'] }, selection)
    await vi.waitFor(() => expect(mounted.root.querySelector('[data-entry="taesd"]')).not.toBeNull())
    mounted.root.querySelector<HTMLElement>('[data-entry="taesd"]')!.click()
    const button = (text: string) => [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === text)!
    button('Browse files').click()
    button('Back to source options').click()
    button('Use selection').click()
    expect(mounted.dispatchTo).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo.mock.calls[0]?.[1]).toMatchObject({ command: 'node.setValue', params: { value: 'taesd' } })
    mounted.unmount()
  })

  it('keeps an exact staged file descriptor across source-option browsing without committing navigation', async () => {
    const mounted = catalogAssetEditor('model/vae', { kind: 'union', names: ['COMBO', 'ASSET'] }, 'pixel_space', false)
    const connection = { ...mounted.connection, listAssetSelections: vi.fn().mockResolvedValue([{ name: 'pixel_space', shape: 'literal' }]) }
    const backend = { protocol: 'dinkster', id: 'native', connection, scopedClient: { remoteChoiceAuthority: () => 0 } }
    const app = {
      backendsTick: createCoreSignal(0),
      modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => backend,
      retainPickerAssets: mounted.retainPickerAssets,
      dispatchEditTo: mounted.dispatchTo, widgetRegistry: { kind: () => undefined },
    } as unknown as AppState
    const ed: WidgetEditorState = { ...mounted.ed, spec: { ...mounted.ed.spec!, selection: true } }
    const unmount = render(() => <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={mounted.close} />, mounted.root)
    const button = (text: string) => [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === text)!
    await vi.waitFor(() => expect(mounted.root.querySelector('[data-entry="pixel_space"]')).not.toBeNull())
    button('Browse files').click()
    const files = await modelChoices(mounted.root, 2)
    files[1]!.click()
    await vi.waitFor(() => expect(mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.disabled).toBe(false))
    button('Back to source options').click()
    button('Browse files').click()
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    expect(mounted.dispatchTo).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo.mock.calls[0]?.[1]).toMatchObject({
      command: 'node.setValue', params: { value: { digest: mounted.digestB, virtualPath: 'mounts/right/b/shared.safetensors' } },
    })
    unmount()
  })

  it('reopens an existing selection file descriptor through the ordinary file picker and leaves it unchanged on cancel', async () => {
    const initial = {
      digest: `blake3:${'d'.repeat(64)}`, name: 'vae.safetensors', size: 32,
      mediaType: 'application/x-safetensors', virtualPath: 'vae/vae.safetensors',
    }
    const mounted = unresolvedAssetEditor({}, initial, { kind: 'union', names: ['COMBO', 'ASSET'] }, {
      widgetType: 'ASSET', kind: 'model/vae', selection: true, options: {},
    })
    await vi.waitFor(() => expect(mounted.root.querySelector('[data-testid="asset-apply"]')).not.toBeNull())
    expect(mounted.root.querySelector('[data-testid="asset-selection-editor"]')).toBeNull()
    expect(mounted.root.textContent).toContain('vae.safetensors')
    expect(mounted.connection.listAssetSelections).not.toHaveBeenCalled()
    mounted.root.querySelector<HTMLButtonElement>('[aria-label="Close Choose VAE"]')!.click()
    expect(mounted.close).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    expect(initial.virtualPath).toBe('vae/vae.safetensors')
    mounted.unmount()
  })

  it.each([false, true])('keeps complete match facts and commits only Apply with multiple selection %s', async (multi) => {
    const mounted = unresolvedAssetEditor({}, undefined, multi ? { kind: 'list', element: { kind: 'concrete', name: 'ASSET' } } : undefined)
    const candidate = {
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'held-model.safetensors',
      confidence: 'stem' as const,
      held: true,
      virtualPath: 'checkpoints/held-model.safetensors',
      size: 123456,
      mediaType: 'application/x-safetensors',
    }
    const second = { ...candidate, digest: `blake3:${'b'.repeat(64)}`, name: 'other-copy.safetensors', virtualPath: 'archive/other-copy.safetensors', size: 456789 }
    mounted.connection.guessAssets.mockResolvedValue([{ query: mounted.ed.initial as string, candidates: [
      { digest: candidate.digest, name: 'incomplete.safetensors', confidence: 'name', held: true },
      candidate,
      ...(multi ? [second] : []),
    ] }])
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-retry-match"]')!.click()
    await new Promise<void>((resolve) => queueMicrotask(resolve))

    const chooser = mounted.root.querySelector<HTMLButtonElement>('[aria-label="Exact local matches"]')!
    expect(mounted.connection.guessAssets).toHaveBeenCalledWith([mounted.ed.initial])
    chooser.click()
    const row = document.querySelector<HTMLDivElement>('[role="option"]')!
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(multi ? 2 : 1)
    expect(row.textContent).toContain(candidate.name)
    expect(row.textContent).toContain(candidate.virtualPath)
    expect(row.textContent).not.toContain(candidate.digest)
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    row.click()
    await vi.waitFor(() => expect(mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.disabled).toBe(false))
    const selected = mounted.root.querySelector('[data-testid="asset-match-selected"]')!
    expect(selected.textContent).toContain(candidate.virtualPath)
    expect(selected.textContent).toContain('121 KB')
    expect(selected.textContent).toContain(candidate.digest)
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    if (multi) {
      document.querySelectorAll<HTMLDivElement>('[role="option"]')[1]!.click()
      const selections = mounted.root.querySelectorAll('[data-testid="asset-match-selected"]')
      expect(selections).toHaveLength(2)
      expect(selections[0]!.textContent).toContain(candidate.virtualPath)
      expect(selections[0]!.textContent).toContain('121 KB')
      expect(selections[1]!.textContent).toContain(second.virtualPath)
      expect(selections[1]!.textContent).toContain('446 KB')
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
    }
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    expect(mounted.dispatchTo).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo).toHaveBeenCalledWith(mounted.ed.tab, {
      command: 'node.setValue',
      params: {
        graphId: 'g0', nodeId: 'n0', inputId: 'ckpt_name',
        value: multi ? [candidate, second].map(({ confidence: _confidence, held: _held, ...ref }) => ref) : {
          digest: candidate.digest,
          name: candidate.name,
          size: candidate.size,
          mediaType: candidate.mediaType,
          virtualPath: candidate.virtualPath,
        },
      },
    })
    mounted.unmount()
  })

  it('keeps the unresolved string untouched on cancel and reports retry transport failures inline', async () => {
    const mounted = unresolvedAssetEditor()
    mounted.connection.guessAssets.mockRejectedValue(new RequestFailure('POST', '/api/assets/guess', 503, 'backend unavailable'))
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-retry-match"]')!.click()
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(mounted.root.querySelector('[data-testid="asset-match-error"]')!.textContent).toBe('The engine reported an error.')
    const dialog = mounted.root.querySelector<HTMLDialogElement>('[data-modal="widget-asset"]')!
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    dialog.dispatchEvent(new Event('close'))
    expect(mounted.close).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('keeps an opaque asset upload on the generic route and 16 MiB limit', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const clickInput = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    const canonical = { digest: `blake3:${'d'.repeat(64)}`, name: 'byte-proof.bin', size: 7, mediaType: 'application/octet-stream', virtualPath: 'mounts/capture/byte-proof.bin' }
    let resolveUpload!: (asset: typeof canonical) => void
    const pendingUpload = new Promise<typeof canonical>((resolve) => { resolveUpload = resolve })
    const uploadNamedAsset = vi.fn((_body: File, _options: unknown) => pendingUpload)
    const dispatchTo = vi.fn().mockReturnValue({ ok: true, diagnostics: [] })
    const close = vi.fn()
    const ed: WidgetEditorState = {
      tab: {} as Tab,
      graphId: 'g0',
      target: { kind: 'input', nodeId: 'n0', valueKey: 'file' },
      label: 'Reference file',
      spec: { widgetType: 'ASSET', options: { accept: ['application/octet-stream'] } },
      declaredType: { kind: 'concrete', name: 'ASSET' },
      multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      initial: null,
    }
    const backend = { protocol: 'dinkster', baseUrl: '', connection: {
      ...assetLocationMethods,
      listMounts: async () => [{ id: 'capture', mode: 'readwrite', state: 'ready' }],
      listMountEntries: async (mountId: string | undefined, request?: { path?: string }) => ({ entries: [],
        ...(mountId === 'capture' ? { folders: request?.path === '' ? ['scene'] : request?.path === 'scene' ? ['reference'] : [] } : {}) }),
      assetUrl: (digest: string) => `/api/assets/${digest}`,
      fetchMountSettings: async () => ({ mounts: [{ id: 'capture', mode: 'readwrite' }], mountChangesAllowed: false, importMount: 'capture' }),
      fetchMountLocations: async () => ({ mounts: [], activeMounts: [{ id: 'capture', mode: 'readwrite', state: 'ready', path: '/imports' }], importMount: 'capture' }),
      uploadNamedAsset,
    }, registry: { listCollections: () => [] } }
    const app = {
      modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => backend,
      retainPickerAssets: vi.fn().mockResolvedValue(undefined),
      dispatchEditTo: dispatchTo,
      widgetRegistry: { kind: () => undefined },
    } as unknown as AppState
    const unmount = render(() => (
      <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={close} />
    ), root)
    await vi.waitFor(() => expect(chooserPlace(root, 'capture')).toBeDefined())

    const bytes = new Uint8Array([0, 1, 2, 3, 0, 255, 17])
    const file = new File([bytes], 'byte-proof.bin', { type: 'application/octet-stream' })
    const input = root.querySelector<HTMLInputElement>('input[type="file"]')!
    const trigger = root.querySelector<HTMLButtonElement>('[data-testid="asset-upload-trigger"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.type).toBe('button')
    expect(trigger.textContent).toBe('Upload')
    expect(trigger.disabled).toBe(false)
    expect(input.hidden).toBe(true)
    expect(input.accept).toBe('application/octet-stream')
    expect(input.multiple).toBe(false)

    trigger.click()
    expect(clickInput).toHaveBeenCalledOnce()
    trigger.blur()
    input.dispatchEvent(new Event('cancel'))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(document.activeElement).toBe(trigger)

    // An upload goes to the open place and folder.
    chooserPlace(root, 'capture')!.click()
    await vi.waitFor(() => expect(chooserFolder(root, 'scene')).toBeDefined())
    chooserFolder(root, 'scene')!.click()
    await vi.waitFor(() => expect(chooserFolder(root, 'reference')).toBeDefined())
    chooserFolder(root, 'reference')!.click()
    await vi.waitFor(() => expect([...root.querySelectorAll('[data-testid="asset-chooser-folder"]')].map((row) => row.textContent?.trim())).toEqual(['scene', 'reference']))
    expect(close).not.toHaveBeenCalled()

    trigger.blur()
    Object.defineProperty(input, 'value', { configurable: true, writable: true, value: 'C:\\fakepath\\byte-proof.bin' })
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise<void>((resolve) => queueMicrotask(resolve))

    expect(input.value).toBe('')
    expect(trigger.disabled).toBe(true)
    await vi.waitFor(() => expect(uploadNamedAsset).toHaveBeenCalledOnce())
    expect(uploadNamedAsset.mock.calls[0]?.[0]).toBe(file)
    expect(uploadNamedAsset.mock.calls[0]?.[1]).toMatchObject({ scope: 'local', name: 'byte-proof.bin', mount: 'capture', folder: 'scene/reference' })
    expect(new Uint8Array(await (uploadNamedAsset.mock.calls[0]?.[0] as File).arrayBuffer())).toEqual(bytes)
    expect(dispatchTo).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()

    resolveUpload(canonical)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    // The upload stages into the selection panel; Apply commits.
    expect(close).not.toHaveBeenCalled()
    expect(dispatchTo).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-selection-summary"]')?.textContent).toContain('byte-proof.bin'))
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.disabled).toBe(false))
    root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(dispatchTo).toHaveBeenCalledOnce()
    expect(dispatchTo).toHaveBeenCalledWith(ed.tab, {
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'n0', inputId: 'file', value: {
        digest: canonical.digest,
        name: 'byte-proof.bin',
        size: bytes.length,
        mediaType: 'application/octet-stream',
        virtualPath: 'mounts/capture/byte-proof.bin',
      } },
    })
    expect(dispatchTo.mock.invocationCallOrder[0]).toBeGreaterThan(uploadNamedAsset.mock.invocationCallOrder[0]!)
    unmount()
  })

  it('presents latent-specific states and commits the exact classified upload response', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const canonical = {
      digest: `blake3:${'f'.repeat(64)}`,
      name: 'canonical.latent',
      size: 4096,
      mediaType: 'application/x-comfy-latent',
      virtualPath: '',
    }
    const uploadLatentAsset = vi.fn(async () => canonical)
    const uploadAsset = vi.fn()
    const dispatchTo = vi.fn().mockReturnValue({ ok: true, diagnostics: [] })
    const close = vi.fn()
    const ed: WidgetEditorState = {
      tab: {} as Tab,
      graphId: 'g0',
      target: { kind: 'input', nodeId: 'latent', valueKey: 'samples' },
      label: 'Samples',
      spec: {
        widgetType: 'ASSET',
        kind: 'data/latent',
        options: { accept: ['application/x-comfy-latent'] },
      },
      declaredType: { kind: 'asset', element: { kind: 'concrete', name: 'comfy.LATENT' } },
      multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      initial: null,
    }
    const app = {
      retainPickerAssets: vi.fn().mockResolvedValue(undefined),
      modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: vi.fn().mockReturnValue({
        protocol: 'dinkster',
        id: 'native',
        connection: {
          ...assetLocationMethods,
          listMounts: vi.fn().mockResolvedValue([{ id: 'latents', mode: 'read', state: 'ready', kind: 'data/latent' }]),
          listMountEntries: vi.fn().mockResolvedValue({ entries: [] }),
          uploadAsset,
          uploadLatentAsset,
        },
      }),
      dispatchEditTo: dispatchTo,
      widgetRegistry: { kind: () => undefined },
    } as unknown as AppState
    const unmount = render(() => (
      <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={close} />
    ), root)
    await vi.waitFor(() => expect(root.querySelector('[data-testid="collection-search"]')).not.toBeNull())

    const dialog = root.querySelector<HTMLDialogElement>('[data-modal="widget-asset"]')!
    expect(dialog.getAttribute('aria-label')).toBe('Choose latent')
    expect(root.querySelector('.widget-modal-help')).toBeNull()
    expect(root.querySelector('.asset-section-eyebrow')).toBeNull()
    await vi.waitFor(() => expect(root.textContent).toContain('No latents found'))
    expect(root.querySelector('[data-testid="asset-selection-summary"]')?.textContent).toBe('Nothing selected')
    expect(root.querySelector('.asset-chooser-files')?.getAttribute('aria-label')).toBe('Latents')
    expect(root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')?.getAttribute('aria-label')).toBe('Search latents')
    expect(root.querySelector<HTMLButtonElement>('[data-testid="asset-upload-trigger"]')?.textContent).toBe('Upload')

    const input = root.querySelector<HTMLInputElement>('input[type="file"]')!
    const incompatible = new File([new Uint8Array([1, 2, 3])], 'wrong.png', { type: 'image/png' })
    Object.defineProperty(input, 'files', { configurable: true, value: [incompatible] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-error"]')?.textContent).toContain('Unsupported file type: image/png'))
    expect(uploadLatentAsset).not.toHaveBeenCalled()
    expect(dispatchTo).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()

    const file = new File([new Uint8Array([1, 2, 3])], 'chosen.safetensors')
    Object.defineProperty(input, 'value', { configurable: true, writable: true, value: 'C:\\fakepath\\chosen.safetensors' })
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    input.dispatchEvent(new Event('change', { bubbles: true }))

    await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-selection-summary"]')?.textContent).toContain('canonical.latent'))
    expect(uploadAsset).not.toHaveBeenCalled()
    expect(uploadLatentAsset).toHaveBeenCalledWith(file, {
      scope: 'local',
      name: 'chosen.safetensors',
      signal: expect.any(AbortSignal),
    })
    expect(dispatchTo).not.toHaveBeenCalled()
    root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(dispatchTo).toHaveBeenCalledWith(ed.tab, {
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'latent', inputId: 'samples', value: canonical },
    })
    unmount()
  })

  it('plays selected video bytes directly or through the source rendition without losing the scrubber', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { configurable: true, value: false })
      this.dispatchEvent(new Event('play'))
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { configurable: true, value: true })
      this.dispatchEvent(new Event('pause'))
    })
    const digest = `blake3:${'e'.repeat(64)}`
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:video-rendition')
    const fetch = globalThis.fetch
    const original = vi.fn(() => new Response(new Uint8Array([0]), { status: 206, headers: { 'Content-Range': 'bytes 0-0/4043' } }))
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname === assetLocationMethods.assetUrl(digest)) return Promise.resolve(original())
      if (url.pathname.endsWith('/thumbnail')) return Promise.resolve(new Response(null, { status: 404 }))
      if (!url.pathname.endsWith('/video')) return fetch(input, init)
      const selector = url.searchParams.get('frame')
      const offset = Number(url.searchParams.get('offset') ?? 0)
      if (selector === '0' && offset === 0) return Promise.resolve(new Response(null, { status: 404 }))
      if (selector !== null) {
        const base = selector.endsWith('s') ? Math.floor(Number(selector.slice(0, -1)) * 24) : Number(selector)
        const index = Math.max(0, Math.min(47, base + offset))
        return Promise.resolve(new Response(new Uint8Array([4, 5, 6]), { headers: {
          'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': String(index), 'X-Dinkster-Frame-Time': String(index / 24),
        } }))
      }
      return Promise.resolve(new Response(new Blob([new Uint8Array([4, 5, 6])], { type: 'video/mp4' })))
    })
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const ed: WidgetEditorState = {
      tab: {} as Tab,
      graphId: 'g0',
      target: { kind: 'input', nodeId: 'video', valueKey: 'video' },
      label: 'Source video',
      spec: { widgetType: 'ASSET', kind: 'media/video', options: { accept: ['video/*'] } },
      declaredType: { kind: 'asset', element: { kind: 'concrete', name: 'VIDEO' } },
      multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      initial: { digest, name: 'clip.webm', size: 4043, mediaType: 'video/webm', virtualPath: 'clip.webm' },
    }
    const backend = { protocol: 'dinkster', id: 'native', connection: {
        ...assetLocationMethods,
        fetchAssetBlob: vi.fn().mockResolvedValue(new Blob([new Uint8Array([0, 1, 2, 3])])),
        listMounts: vi.fn().mockResolvedValue([]),
      }, fileFacts: { videoPreview: async () => ({ fps: 24, frames: 48, duration: 2 }) } }
    const app = {
      modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => backend,
      retainPickerAssets: vi.fn().mockResolvedValue({ key: 'fixture', current: () => true, read: async <T,>(consume: () => Promise<T>) => consume() }),
      dispatchEditTo: vi.fn(),
      widgetRegistry: { kind: () => undefined },
    } as unknown as AppState
    const unmount = render(() => <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={() => {}} />, root)
    await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-video-preview"]')).not.toBeNull())

    expect(backend.connection.fetchAssetBlob).not.toHaveBeenCalled()
    expect(original).not.toHaveBeenCalled()
    root.querySelector<HTMLButtonElement>('[aria-label="Play video"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-video-preview"] video')).not.toBeNull())
    expect(original).toHaveBeenCalledOnce()
    const video = root.querySelector<HTMLVideoElement>('[data-testid="asset-video-preview"] video')!
    expect(video).not.toBeNull()
    expect(video.controls).toBe(false)
    expect(video.preload).toBe('metadata')
    expect(video.getAttribute('src')?.split('#')[0]).toBe(assetLocationMethods.assetUrl(digest))
    expect(createObjectUrl).not.toHaveBeenCalled()
    expect(video.autoplay).toBe(false)
    expect(play).not.toHaveBeenCalled()
    Object.defineProperties(video, { videoWidth: { configurable: true, value: 317 }, videoHeight: { configurable: true, value: 181 } })
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(play).toHaveBeenCalledOnce()
    expect(root.querySelector('[data-testid="asset-picked-fact"]')?.textContent).toContain('317')
    expect(root.querySelector('[data-testid="asset-picked-fact"]')?.textContent).toContain('181')
    Object.defineProperty(video, 'duration', { configurable: true, value: Infinity })
    const position = root.querySelector<HTMLElement>('[role="slider"][aria-label="Video position"]')!
    position.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    expect(video.currentTime).toBeCloseTo(0.1)
    expect(play).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(root.querySelector('[aria-label="Pause video"]')).not.toBeNull())
    expect(root.querySelector('video')).toBe(video)
    expect(video.currentTime).toBeCloseTo(0.1)
    expect(video.paused).toBe(false)
    root.querySelector<HTMLButtonElement>('[aria-label="Pause video"]')!.click()
    expect(video.paused).toBe(true)
    root.querySelector<HTMLButtonElement>('[aria-label="Loop video"]')!.click()
    expect(video.loop).toBe(true)
    position.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('Frame 1 / 48'))
    root.querySelector<HTMLButtonElement>('[aria-label="Next frame"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('Frame 2 / 48'))
    root.querySelector<HTMLButtonElement>('button[aria-label="Volume"]')!.click()
    root.querySelector<HTMLElement>('[role="slider"][aria-label="Volume"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    expect(video.muted).toBe(true)

    position.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    for (let index = 0; index < 7; index++) position.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    Object.defineProperties(video, { videoWidth: { configurable: true, value: 0 }, videoHeight: { configurable: true, value: 0 } })
    video.dispatchEvent(new Event('loadedmetadata'))
    await vi.waitFor(() => expect(video.getAttribute('src')).toBe('blob:video-rendition'))
    Object.defineProperties(video, { videoWidth: { value: 96 }, videoHeight: { value: 64 } })
    video.currentTime = 0
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(root.querySelector('[data-testid="asset-picked-fact"]')?.textContent).toContain('317')
    expect(video.currentTime).toBeCloseTo(0.7)
    root.querySelector<HTMLButtonElement>('[aria-label="Play video"]')!.click()
    expect(video.currentTime).toBeCloseTo(0.7)
    root.querySelector<HTMLButtonElement>('[aria-label="Pause video"]')!.click()
    video.dispatchEvent(new Event('error'))
    expect(root.querySelector('[data-testid="asset-video-preview"]')?.textContent).toContain('The preview cannot play this video.')
    expect(root.querySelector('.video-preview-controls, video')).toBeNull()
    unmount()
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:video-rendition')
  })

  it('replaces an undecodable selected image with a semantic download fallback', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const digest = `blake3:${'f'.repeat(64)}`
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:image-preview')
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const ed: WidgetEditorState = {
      tab: {} as Tab,
      graphId: 'g0',
      target: { kind: 'input', nodeId: 'image', valueKey: 'image' },
      label: 'Source image',
      spec: { widgetType: 'ASSET', kind: 'media/image', options: { accept: ['image/*'] } },
      declaredType: { kind: 'asset', element: { kind: 'concrete', name: 'comfy.IMAGE' } },
      multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      initial: { digest, name: 'broken.png', size: 4, mediaType: 'image/png', virtualPath: 'broken.png' },
    }
    const backend = { protocol: 'dinkster', id: 'native', connection: {
        ...assetLocationMethods,
        fetchAssetBlob: vi.fn().mockResolvedValue(new Blob([new Uint8Array([0, 1, 2, 3])])),
        listMounts: vi.fn().mockResolvedValue([]),
      } }
    const app = {
      modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => backend,
      retainPickerAssets: vi.fn().mockResolvedValue({ key: 'fixture', current: () => true, read: async <T,>(consume: () => Promise<T>) => consume() }),
      dispatchEditTo: vi.fn(),
      widgetRegistry: { kind: () => undefined },
    } as unknown as AppState
    const unmount = render(() => <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={() => {}} />, root)
    await vi.waitFor(() => expect(root.querySelector<HTMLImageElement>('img[alt="Preview of broken.png"]')).not.toBeNull())

    root.querySelector<HTMLImageElement>('img[alt="Preview of broken.png"]')!.dispatchEvent(new Event('error'))
    const fallback = root.querySelector<HTMLElement>('[data-testid="asset-image-fallback"]')!
    expect(fallback.textContent).toContain('Image preview unavailable.')
    const download = fallback.querySelector<HTMLAnchorElement>('a')!
    expect(download.getAttribute('href')).toBe('blob:image-preview')
    expect(download.download).toBe('broken.png')
    unmount()
    expect(createObjectUrl).toHaveBeenCalledOnce()
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:image-preview')
  })

  it.each([
    { transport: 'stream', policy: null, label: undefined, maximum: undefined, multi: true },
    { transport: 'stream', policy: null, label: undefined, maximum: undefined },
    { transport: 'stream', policy: { generic: 1024, 'media/image': 2048, 'media/audio': 4096, 'media/video': 32 * 1024 * 1024, 'media/model3d': 8192, 'data/latent': 16384 }, label: '32 MB per file', maximum: 32 * 1024 * 1024 },
    { transport: 'native', policy: null, label: undefined, maximum: undefined },
    { transport: 'native', policy: { generic: 1024, 'media/image': 2048, 'media/audio': 4096, 'media/video': 32 * 1024 * 1024, 'media/model3d': 8192, 'data/latent': 16384 }, label: '32 MB per file', maximum: 32 * 1024 * 1024 },
    { transport: 'refused', policy: null, label: undefined, maximum: undefined },
    { transport: 'refused', policy: { generic: 1024, 'media/image': 2048, 'media/audio': 4096, 'media/video': 32 * 1024 * 1024, 'media/model3d': 8192, 'data/latent': 16384 }, label: '32 MB per file', maximum: 32 * 1024 * 1024 },
    { transport: 'error', policy: null, label: undefined, maximum: undefined },
  ])('routes a typed video widget by $transport using engine upload policy $label (multi: $multi)', async (testCase) => {
    const { transport, policy, label, maximum } = testCase
    const multi = 'multi' in testCase
    const root = document.createElement('div')
    document.body.append(root)
    const digest = `blake3:${'f'.repeat(64)}`
    const canonical = {
      digest,
      name: 'large.webm',
      size: maximum === undefined ? 1024 * 1024 * 1024 + 1 : transport === 'native' ? maximum + 1 : 17 * 1024 * 1024,
      mediaType: 'video/webm',
      virtualPath: '',
    }
    let resolveUpload!: (value: typeof canonical) => void
    // Like the connection, refuse what the live limits do not admit before sending.
    const uploadMediaAsset = vi.fn<(file: File, options: unknown) => Promise<typeof canonical>>((file) => {
      admitUpload(uploadAdmission(policy, 'media/video'), 'media/video', file.size)
      return new Promise<typeof canonical>((resolve) => { resolveUpload = resolve })
    })
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) =>
      blob instanceof File ? 'blob:video-upload' : 'blob:downloaded-preview')
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const dispatchTo = vi.fn().mockReturnValue({ ok: true, diagnostics: [] })
    const close = vi.fn()
    const ed: WidgetEditorState = {
      tab: {} as Tab,
      graphId: 'g0',
      target: { kind: 'input', nodeId: 'video', valueKey: 'video' },
      label: 'Source video',
      spec: { widgetType: 'ASSET', kind: 'media/video', options: { accept: ['video/*'] } },
      declaredType: multi
        ? { kind: 'list', element: { kind: 'asset', element: { kind: 'concrete', name: 'VIDEO' } } }
        : { kind: 'asset', element: { kind: 'concrete', name: 'VIDEO' } },
      multiline: false,
      rect: { x: 20, y: 20, width: 180, height: 24 },
      initial: null,
    }
    const registry = buildDinksterRegistry(asConnectionId('native'), {
      nodes: {},
      dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
    })
    const importFile = vi.fn(async () => {
      if (transport === 'error') throw new Error('/private/source.webm')
      return transport === 'refused'
        ? { status: 'refused' as const, reason: 'not-native-file' as const }
        : { status: 'imported' as const, asset: canonical }
    })
    if (transport !== 'stream') window.dinksterDesktop = {
      fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: false }),
      chooseDirectory: async () => undefined,
      importFile,
    }
    const imports = { id: 'imports', path: '/studio/imports', mode: 'readwrite', state: 'ready' }
    const app = {
      retainPickerAssets: vi.fn().mockResolvedValue(undefined),
      modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: vi.fn().mockReturnValue({ protocol: 'dinkster', id: 'native', connection: {
        ...assetLocationMethods,
        fetchMountSettings: async () => ({ mounts: [imports], mountChangesAllowed: false }),
        fetchMountLocations: async () => ({ mounts: [imports], activeMounts: [imports], importMount: 'imports' }),
        uploadLimits: createCoreSignal<UploadLimits>(policy),
        uploadMediaAsset,
        fetchAssetBlob: async () => new Blob([new Uint8Array([1, 2, 3])]),
        listMounts: vi.fn().mockResolvedValue([]),
      } }),
      dispatchEditTo: dispatchTo,
      widgetRegistry: { kind: () => undefined },
      registryForTab: () => registry,
    } as unknown as AppState
    const unmount = render(() => <WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={close} />, root)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const input = root.querySelector<HTMLInputElement>('input[type="file"]')!
    expect(input.accept).toBe('video/*,.ts,.mts,.m2ts')

    const image = new File(['image'], 'wrong.png', { type: 'image/png' })
    Object.defineProperty(input, 'files', { configurable: true, value: [image] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-error"]')?.textContent).toContain('Unsupported file type: image/png'))
    expect(uploadMediaAsset).not.toHaveBeenCalled()

    if (maximum !== undefined && transport !== 'native') {
      for (const [size, sizeLabel] of [[maximum + 1, '32 MB'], [Math.ceil(3.2 * 1024 ** 3), '3.2 GB']] as const) {
        const oversized = new File(['video'], 'too-large.webm', { type: 'video/webm' })
        Object.defineProperty(oversized, 'size', { configurable: true, value: size })
        Object.defineProperty(input, 'files', { configurable: true, value: [oversized] })
        input.dispatchEvent(new Event('change', { bubbles: true }))
        await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-error"]')?.textContent).toContain(`too-large.webm is ${sizeLabel}. This engine takes videos up to ${label!.replace(' per file', '')}. Its owner can turn on No upload size limit.`))
      }
      uploadMediaAsset.mockClear()
    }

    const file = new File(['webm bytes'], 'large.webm', { type: 'video/webm' })
    Object.defineProperty(file, 'size', { configurable: true, value: canonical.size })
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    if (transport === 'error') {
      await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-error"]')?.textContent).toContain('Could not import the native file. No byte upload was attempted.'))
      expect(root.textContent).not.toContain('/private/source.webm')
      expect(uploadMediaAsset).not.toHaveBeenCalled()
      expect(dispatchTo).not.toHaveBeenCalled()
      unmount()
      return
    }
    if (transport !== 'native') {
      await vi.waitFor(() => expect(uploadMediaAsset).toHaveBeenCalledOnce())
      expect(uploadMediaAsset.mock.calls[0]?.[0]).toBe(file)
      expect(uploadMediaAsset.mock.calls[0]?.[1]).toMatchObject({ scope: 'local', kind: 'media/video', name: 'large.webm' })
    }
    const video = root.querySelector<HTMLVideoElement>('[data-testid="asset-video-preview"] video')!
    expect(video.getAttribute('src')).toBe('blob:video-upload')
    expect(video.controls).toBe(false)

    if (transport !== 'native') resolveUpload(canonical)
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')?.disabled).toBe(false))
    expect(root.querySelector('[data-testid="asset-selection-summary"]')?.textContent).toContain('large.webm')
    expect(root.querySelector<HTMLVideoElement>('[data-testid="asset-video-preview"] video')?.getAttribute('src')).toBe('blob:video-upload')
    if (transport !== 'stream') expect(importFile).toHaveBeenCalledWith(`${window.location.origin}/`, file, {
      name: 'large.webm', mediaType: 'video/webm', kind: 'media/video',
    })
    if (transport === 'native') expect(uploadMediaAsset).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(dispatchTo).not.toHaveBeenCalled()
    root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(dispatchTo).toHaveBeenCalledWith(ed.tab, expect.objectContaining({
      command: 'node.setValue', params: expect.objectContaining({ value: multi ? [canonical] : canonical }),
    }))
    unmount()
    expect(createObjectUrl).toHaveBeenCalledWith(file)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:video-upload')
  })
})

describe('registered interactive widget expanded-editor integration', () => {

  it.each(['remove', 'close', 'replace'] as const)('cancels a pending ASSET preview read on %s without publishing late bytes', async (action) => {
    const root = document.createElement('div')
    document.body.append(root)
    const ref = { digest: `blake3:${'a'.repeat(64)}`, name: 'preview', size: 4,
      mediaType: 'image/png', virtualPath: '' }
    let signal: AbortSignal | undefined
    let finish!: (blob: Blob) => void
    const fetchAssetBlob = (_digest: string, pending?: AbortSignal): Promise<Blob> => {
      signal = pending
      return new Promise((resolve) => { finish = resolve })
    }
    const backend = { protocol: 'dinkster', id: 'native', connection: {
      ...assetLocationMethods, fetchAssetBlob,
      listMountEntries: async () => ({ entries: [action === 'remove' ? { ...ref, kind: 'media/image' } : {
        ...ref, digest: `blake3:${'b'.repeat(64)}`, name: 'replacement.png', virtualPath: 'mounts/input/replacement.png', kind: 'media/image',
      }] }),
      fetchAssetMetadata: async () => undefined,
      assetUrl: (digest: string) => `/api/assets/${encodeURIComponent(digest)}`,
      listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready', kind: 'media/image' }],
    } }
    const app = { modelDownloads: { modelDownloadJobsFor: noDownloads }, backendForTab: () => backend, dispatchEditTo: vi.fn(),
      workflowAssetReader: () => ({ key: 'fixture', current: () => true, read: async <T,>(consume: () => Promise<T>) => consume() }),
      retainPickerAssets: vi.fn().mockResolvedValue({ key: 'fixture', current: () => true, read: async <T,>(consume: () => Promise<T>) => consume() }),
      widgetRegistry: { kind: () => undefined } } as unknown as AppState
    const ed: WidgetEditorState = { ...widgetState('ASSET', {}, ref),
      spec: { widgetType: 'ASSET', kind: 'media/image', options: { accept: ['image/png'] } },
    }
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:late-preview')
    const [open, setOpen] = createSignal(true)
    const unmount = render(() => <Show when={open()}><WidgetEditor app={prepareAssetEditorApp(app, ed)} ed={ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={() => setOpen(false)} /></Show>, root)
    try {
      await vi.waitFor(() => expect(signal).toBeDefined())
      expect(signal!.aborted).toBe(false)
      const original = signal!
      const finishOriginal = finish
      if (action === 'close') [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Cancel')!.click()
      else if (action === 'replace') {
        await vi.waitFor(() => expect(root.querySelector('[data-testid="collection-entry"]'), root.textContent ?? '').not.toBeNull())
        root.querySelector<HTMLElement>('[data-testid="collection-entry"]')!.click()
        await vi.waitFor(() => expect(signal).not.toBe(original))
        expect(signal!.aborted).toBe(false)
      }
      else {
        await vi.waitFor(() => expect(root.querySelector('[data-testid="collection-entry"]')).not.toBeNull())
        root.querySelector<HTMLElement>('[data-testid="collection-entry"]')!.click()
      }
      await vi.waitFor(() => expect(original.aborted).toBe(true))
      finishOriginal(new Blob([new Uint8Array(4)]))
      await new Promise<void>((resolve) => queueMicrotask(resolve))
      expect(createObjectUrl).not.toHaveBeenCalled()
      expect(root.querySelector('img.asset-preview, audio')).toBeNull()
      if (action === 'replace') {
        finish(new Blob([new Uint8Array(8)]))
        await vi.waitFor(() => expect(root.querySelector('img.asset-preview')?.getAttribute('src')).toBe('blob:late-preview'))
        expect(createObjectUrl).toHaveBeenCalledOnce()
      }
      expect(app.dispatchEditTo).not.toHaveBeenCalled()
    } finally { unmount() }
  })

  it('edits MARKDOWN source through the registered editor and discards outside drafts', async () => {
    const mounted = mountWidget(widgetState('MARKDOWN', {}, '## Notes\n\n**original**'))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(mounted.root.querySelector('h2')?.textContent).toBe('Notes')
    const edit = Array.from(mounted.root.querySelectorAll('button')).find((button) => button.textContent === 'Edit source')!
    edit.click()
    const field = mounted.root.querySelector('textarea')!
    expect(field.value).toBe('## Notes\n\n**original**')
    field.value = '# Draft'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.clickAway()
    expect(mounted.close).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('keeps read-only MARKDOWN formatted without an editable source or commit action', () => {
    const mounted = mountWidget(widgetState('MARKDOWN', { read_only: true }, '## Read only'))
    mounted.root.querySelector('[role="region"]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(mounted.root.querySelector('h2')?.textContent).toBe('Read only')
    expect(mounted.root.querySelector('textarea')).toBeNull()
    expect(Array.from(mounted.root.querySelectorAll('button')).map((button) => button.textContent)).toEqual(['Cancel'])
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it.each([
    ['INT', 314],
    ['FLOAT', 3.14],
  ] as const)('focuses and selects the complete %s value when the editor opens', async (type, initial) => {
    const mounted = mountWidget(widgetState(type, {}, initial))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const field = mounted.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!
    expect(document.activeElement).toBe(field)
    expect(field.selectionStart).toBe(0)
    expect(field.selectionEnd).toBe(field.value.length)
    mounted.unmount()
  })

  it('focuses a STRING editor without selecting the complete value', async () => {
    const mounted = mountWidget(widgetState('STRING', {}, 'hello'))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const field = mounted.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!
    expect(document.activeElement).toBe(field)
    expect(field.selectionStart).toBe(field.selectionEnd)
    expect([field.selectionStart, field.selectionEnd]).not.toEqual([0, field.value.length])
    mounted.unmount()
  })

  it('leaves ArrowRight unprevented for native caret handling', async () => {
    const mounted = mountWidget(widgetState('INT', {}, 314))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const field = mounted.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length])
    const arrow = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    expect(field.dispatchEvent(arrow)).toBe(true)
    expect(arrow.defaultPrevented).toBe(false)
    mounted.unmount()
  })

  it('commits multiline node input on blur, commits on Ctrl+Enter, and never mutates on cancel', async () => {
    const unchanged = mountWidget(widgetState('STRING', { multiline: true }, 'old', true))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    unchanged.root.querySelector<HTMLTextAreaElement>('textarea')!.dispatchEvent(new FocusEvent('blur'))
    expect(unchanged.close).toHaveBeenCalledOnce()
    expect(unchanged.dispatchTo).not.toHaveBeenCalled()

    const blurred = mountWidget(widgetState('STRING', { multiline: true }, 'old', true))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const blurField = blurred.root.querySelector<HTMLTextAreaElement>('textarea')!
    blurField.value = 'blurred\nvalue'
    blurField.dispatchEvent(new FocusEvent('blur'))
    expect(blurred.dispatchTo).toHaveBeenCalledWith(expect.anything(), {
      command: 'text.splice',
      params: { graphId: 'g0', nodeId: 'n0', inputId: 'string', offset: 0, deleteCount: 3, insert: 'blurred\nvalue' },
    })

    const entered = mountWidget(widgetState('STRING', { multiline: true }, 'old', true))
    const enterField = entered.root.querySelector<HTMLTextAreaElement>('textarea')!
    enterField.value = 'entered\nvalue'
    enterField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
    expect(entered.dispatchTo).toHaveBeenCalledWith(expect.anything(), {
      command: 'text.splice',
      params: { graphId: 'g0', nodeId: 'n0', inputId: 'string', offset: 0, deleteCount: 3, insert: 'entered\nvalue' },
    })
    // Ctrl+Enter stores, then runs the workflow once.
    await vi.waitFor(() => expect(entered.queue.run).toHaveBeenCalledOnce())

    const cancelled = mountWidget(widgetState('STRING', { multiline: true }, 'old', true))
    const cancelField = cancelled.root.querySelector<HTMLTextAreaElement>('textarea')!
    cancelField.value = 'discard me'
    cancelled.unmount()
    expect(cancelled.dispatchTo).not.toHaveBeenCalled()
  })

  it('rebases a multiline STRING commit over a stored remote edit', async () => {
    const ed = widgetState('STRING', { multiline: true }, 'hello world', true)
    const mounted = mountWidget(ed)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const values = ed.tab.store.doc.graphs['g0']!.nodes['n0']!.values as Record<string, unknown>
    values['string'] = 'remote hello world'
    const field = mounted.root.querySelector<HTMLTextAreaElement>('textarea')!
    field.value = 'hello brave world'
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
    expect(mounted.dispatchTo).toHaveBeenCalledWith(ed.tab, {
      command: 'text.splice',
      params: {
        graphId: 'g0',
        nodeId: 'n0',
        inputId: 'string',
        offset: 13,
        deleteCount: 0,
        insert: 'brave ',
      },
    })
  })

  it('falls back to node.setValue when a multiline STRING stored value is no longer text', async () => {
    const ed = widgetState('STRING', { multiline: true }, 'hello world', true)
    const mounted = mountWidget(ed)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const values = ed.tab.store.doc.graphs['g0']!.nodes['n0']!.values as Record<string, unknown>
    values['string'] = null
    const field = mounted.root.querySelector<HTMLTextAreaElement>('textarea')!
    field.value = 'hello brave world'
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
    expect(mounted.dispatchTo).toHaveBeenCalledWith(ed.tab, {
      command: 'node.setValue',
      params: {
        graphId: 'g0',
        nodeId: 'n0',
        inputId: 'string',
        value: 'hello brave world',
      },
    })
  })

  it('picks RGB into the expanded COLOR draft without replacing its opacity', async () => {
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('EyeDropper', class { async open() { return { sRGBHex: '#db7831' } } })
    const mounted = mountWidget(widgetState('COLOR', { alpha: true }, '#12345689'))
    try {
      const pick = Array.from(mounted.root.querySelectorAll('button')).find(button => button.textContent === 'Pick from screen')!
      pick.click()
      await Promise.resolve()
      expect(mounted.root.querySelector<HTMLInputElement>('[data-testid="color-text"]')!.value).toBe('#db783189')
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
    } finally {
      mounted.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('moves focus from the COLOR field to Cancel and discards the draft on click', async () => {
    const mounted = mountWidget(widgetState('COLOR', {}, '#123456'))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const field = mounted.root.querySelector<HTMLInputElement>('[data-testid="color-text"]')!
    field.value = '#abcdef'
    field.dispatchEvent(new InputEvent('input', { bubbles: true }))
    field.focus()
    const cancelButton = mounted.root.querySelector<HTMLButtonElement>('.product-action-footer button')!
    cancelButton.focus()
    expect(document.activeElement).toBe(cancelButton)
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    cancelButton.click()
    expect(mounted.close).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
  })

  it('does not commit numeric edits on blur or Cancel, but Enter still validates and commits', async () => {
    const cancelled = mountWidget(widgetState('INT', { min: 0, max: 10, step: 1 }, 3))
    expect(cancelled.root.querySelector('[data-testid="widget-editor-meta"]')?.textContent).toContain('Minimum0')
    expect(cancelled.root.querySelector('[data-testid="widget-editor-meta"]')?.textContent).toContain('Maximum10')
    expect(cancelled.root.querySelector('[data-testid="widget-editor-meta"]')?.textContent).toContain('Step1')
    const field = cancelled.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!
    field.value = '7'
    field.dispatchEvent(new InputEvent('input', { bubbles: true }))
    field.blur()
    expect(cancelled.dispatchTo).not.toHaveBeenCalled()
    cancelled.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-cancel"]')!.click()
    expect(cancelled.dispatchTo).not.toHaveBeenCalled()

    const committed = mountWidget(widgetState('INT', { min: 0, max: 10, step: 1 }, 3))
    const commitField = committed.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!
    commitField.value = '8'
    commitField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(committed.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      command: 'node.setValue',
      params: expect.objectContaining({ value: 8 }),
    }))
  })

  it('commits a valid changed popover value on click-away exactly once', async () => {
    const mounted = mountWidget(widgetState('INT', { min: 0, max: 10, step: 1 }, 3))
    const field = mounted.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!
    field.value = '7'
    mounted.clickAway()

    await vi.waitFor(() => expect(mounted.close).toHaveBeenCalledOnce())
    expect(mounted.dispatchTo).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      command: 'node.setValue',
      params: expect.objectContaining({ value: 7 }),
    }))

    field.dispatchEvent(new FocusEvent('blur'))
    mounted.clickAway()
    expect(mounted.dispatchTo).toHaveBeenCalledOnce()
  })

  it.each([
    ['unchanged', '3'],
    ['invalid', 'not-a-number'],
    ['rounded to the stored value', '3.4'],
  ] as const)('closes %s popover text on click-away without a write', (_case, draft) => {
    const mounted = mountWidget(widgetState('INT', { min: 0, max: 10, step: 1 }, 3))
    mounted.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!.value = draft
    mounted.clickAway()

    expect(mounted.close).toHaveBeenCalledOnce()
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
  })

  it('applies click-away commit-or-drop semantics to COLOR and raw JSON', async () => {
    const color = mountWidget(widgetState('COLOR', {}, '#123456'))
    const colorField = color.root.querySelector<HTMLInputElement>('[data-testid="color-text"]')!
    colorField.value = '#abcdef'
    colorField.dispatchEvent(new InputEvent('input', { bubbles: true }))
    color.clickAway()
    expect(color.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: '#abcdef' }),
    }))

    const invalidColor = mountWidget(widgetState('COLOR', {}, '#123456'))
    const invalidColorField = invalidColor.root.querySelector<HTMLInputElement>('[data-testid="color-text"]')!
    invalidColorField.value = 'invalid'
    invalidColorField.dispatchEvent(new InputEvent('input', { bubbles: true }))
    invalidColor.clickAway()
    await vi.waitFor(() => expect(invalidColor.close).toHaveBeenCalledOnce())
    expect(invalidColor.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: 'invalid' }),
    }))

    const rawState = { ...widgetState('JSON', {}, '{"stored":true}', true), spec: undefined }
    const raw = mountWidget(rawState)
    const rawField = raw.root.querySelector<HTMLTextAreaElement>('textarea')!
    rawField.value = '{"stored":false}'
    raw.clickAway()
    expect(raw.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: { stored: false } }),
    }))
  })

  it('keeps a composing Escape inside the editor without closing or committing', () => {
    const mounted = mountWidget(widgetState('STRING', {}, 'old'))
    const field = mounted.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!
    field.value = 'composing draft'
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
    expect(mounted.close).not.toHaveBeenCalled()
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
  })

  it('edits primitive arrays as JSON and rejects scalar or nested drafts before writing', () => {
    const ed = widgetState('LIST', {}, ['red', 'blue'])
    const mounted = mountWidget({ ...ed, spec: { ...ed.spec!, element: { widgetType: 'STRING', options: {} } } })
    const field = mounted.root.querySelector<HTMLTextAreaElement>('[data-testid="widget-editor"] textarea')!
    expect(field.value).toBe('["red","blue"]')
    for (const invalid of ['"red"', '[["red"]]', '[7]']) {
      field.value = invalid
      mounted.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-commit"]')!.click()
      expect(mounted.dispatchTo).not.toHaveBeenCalled()
      expect(field.getAttribute('aria-invalid')).toBe('true')
    }
    field.value = '["blue,green","line\\nnext",""]'
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
    expect(mounted.dispatchTo).toHaveBeenCalledWith(expect.anything(), {
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'n0', inputId: 'list', value: ['blue,green', 'line\nnext', ''] },
    })
  })

  it.each([
    ['INT', { min: 0, max: 4, step: 3 }, 2, '4', 4],
    ['FLOAT', { min: 0, max: 0.3, step: 0.1 }, 0.2, '0.27', 0.27],
    ['FLOAT', { min: 0, max: 2, step: 0.1 }, 0.2, '1.2346', 1.2346],
    ['FLOAT', { min: 0, max: 2, step: 0.1, precision: 3 }, 0.2, '1.2346', 1.235],
  ] as const)('keeps compact stepping out of the optional %s popover and commits exact text explicitly', (type, options, initial, draft, committedValue) => {
    const mounted = mountWidget(widgetState(type, options, initial))
    const field = mounted.root.querySelector<HTMLInputElement>('[data-testid="widget-editor"] input')!
    expect(mounted.root.querySelector('[data-testid="widget-editor-step-controls"]')).toBeNull()
    expect(mounted.root.querySelector('[data-testid="widget-editor-decrease"]')).toBeNull()
    expect(mounted.root.querySelector('[data-testid="widget-editor-increase"]')).toBeNull()
    field.value = draft
    field.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-commit"]')!.click()
    expect(mounted.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      command: 'node.setValue',
      params: expect.objectContaining({ value: committedValue }),
    }))
  })

  it('previews the same rounded FLOAT slider value that Commit stores', () => {
    const mounted = mountWidget(widgetState('FLOAT', { display: 'slider', min: 0, max: 1, step: 0.1, multiple: 0.25, precision: 2 }, 0.2))
    const slider = mounted.root.querySelector<HTMLElement>('[role="slider"]')!
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(mounted.root.querySelector<HTMLInputElement>('#widget-editor-value')!.value).toBe('0.25')
    expect(slider.getAttribute('aria-valuenow')).toBe('0.25')
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-commit"]')!.click()
    expect(mounted.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ params: expect.objectContaining({ value: 0.25 }) }))
    mounted.unmount()
  })

  it('keeps FLOAT slider drafts local until Commit and discards them on Cancel', () => {
    const state = widgetState('FLOAT', { display: 'slider', min: -0.5, max: 2.5, step: 0.25, precision: 2 }, 0.5)
    const mounted = mountWidget(state)
    const slider = mounted.root.querySelector<HTMLElement>('[role="slider"]')!
    const field = mounted.root.querySelector<HTMLInputElement>('#widget-editor-value')!
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(field.value).toBe('0.75')
    expect(mounted.dispatchTo).not.toHaveBeenCalled()
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    expect(field.value).toBe('2.5')
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-commit"]')!.click()
    expect(mounted.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ params: expect.objectContaining({ value: 2.5 }) }))
    mounted.unmount()

    const cancelled = mountWidget(state)
    cancelled.root.querySelector<HTMLElement>('[role="slider"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    cancelled.root.querySelector<HTMLButtonElement>('[data-testid="widget-editor-cancel"]')!.click()
    expect(cancelled.dispatchTo).not.toHaveBeenCalled()
    expect(cancelled.close).toHaveBeenCalledOnce()
    cancelled.unmount()

    for (const ed of [{ ...state, viewId: 'core.number' }, widgetState('FLOAT', { display: 'slider', min: 1 }, 2)]) {
      const numeric = mountWidget(ed)
      expect(numeric.root.querySelector('[role="slider"]')).toBeNull()
      expect(numeric.root.querySelector('#widget-editor-value')).not.toBeNull()
      numeric.unmount()
    }
  })

  it('keeps STRING Ctrl+Enter, exact COLOR strings, and COMBO keyboard selection semantics', () => {
    const string = mountWidget(widgetState('STRING', { multiline: true }, 'old', true))
    expect(string.root.querySelector('[data-testid="widget-editor"]')?.getAttribute('data-editor-surface')).toBe('in-node')
    const textarea = string.root.querySelector<HTMLTextAreaElement>('textarea')!
    textarea.value = 'new\nvalue'
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
    expect(string.dispatchTo).toHaveBeenCalledWith(expect.anything(), {
      command: 'text.splice',
      params: { graphId: 'g0', nodeId: 'n0', inputId: 'string', offset: 0, deleteCount: 3, insert: 'new\nvalue' },
    })

    const color = mountWidget(widgetState('COLOR', {}, '#123456'))
    const colorField = color.root.querySelector<HTMLInputElement>('[data-testid="color-text"]')!
    colorField.value = 'not-a-color'
    colorField.dispatchEvent(new InputEvent('input', { bubbles: true }))
    colorField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(color.root.querySelector('[data-testid="color-error"]')).toBeNull()
    expect(color.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: 'not-a-color' }),
    }))

    const combo = mountWidget(widgetState('COMBO', { options: ['one', 'two'] }, 'one'))
    expect([...combo.root.querySelectorAll('[role="option"]')].map((row) => row.textContent)).toEqual(['one', 'two'])
    const search = combo.root.querySelector<HTMLInputElement>('[role="combobox"]')!
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(combo.dispatchTo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      params: expect.objectContaining({ value: 'two' }),
    }))
  })

})
