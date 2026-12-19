import { chooseRunScope, expect, nativeTest as test, openRailPanel, waitForWorkspaceReady, type Page } from './fixtures.js'
import type { AssetLocation } from '@dinkster/client'

const emptyWorkflow = (lineage: string) => ({
  format: 'dinkster-workflow', formatVersion: 1, lineage, root: 'g0',
  graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 } },
  view: { graphs: { g0: { nodes: {} } } },
})

const STARTUP_CATALOG = {
  schemaVersion: 1,
  epoch: 1,
  dinkster: { uploadLimits: null, version: 'latent-file-drop-proof', schemaWire: 2 },
  packs: {},
  nodes: {
    'proof.text': {
      schemaVersion: 2, nodeType: 'proof.text', displayName: 'Text', category: 'text',
      body: [{ kind: 'input', id: 'text', required: true, type: { kind: 'concrete', types: ['STRING'] }, default: '', widget: { type: 'STRING', multiline: false } }],
    },
    'dinkster.image.load_image': {
      schemaVersion: 2, nodeType: 'dinkster.image.load_image', displayName: 'Load Image', category: 'image',
      body: [
        { kind: 'input', id: 'image', required: true, type: { kind: 'asset', element: { kind: 'concrete', types: ['comfy.IMAGE'] } }, widget: { type: 'ASSET', accept: ['image/*'], kind: 'media/image' } },
        { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['comfy.IMAGE'] } },
      ],
    },
    'dinkster.video.load_video': {
      schemaVersion: 2, nodeType: 'dinkster.video.load_video', displayName: 'Load Video', category: 'video',
      body: [
        { kind: 'input', id: 'video', required: true, type: { kind: 'asset', element: { kind: 'concrete', types: ['comfy.VIDEO'] } }, widget: { type: 'ASSET', accept: ['video/*'], kind: 'media/video' } },
        { kind: 'output', id: 'video', type: { kind: 'concrete', types: ['comfy.VIDEO'] } },
      ],
    },
    'dinkster.latent.load_latent': {
      schemaVersion: 2, nodeType: 'dinkster.latent.load_latent', displayName: 'Load Latent', category: 'latent',
      body: [
        { kind: 'input', id: 'latent', required: true, type: { kind: 'asset', element: { kind: 'concrete', types: ['comfy.LATENT'] } }, widget: { type: 'ASSET', accept: ['application/x-comfy-latent'], kind: 'data/latent' } },
        { kind: 'output', id: 'samples', type: { kind: 'concrete', types: ['comfy.LATENT'] } },
        { kind: 'output', id: 'vae_hint', type: { kind: 'concrete', types: ['STRING'] } },
      ],
    },
  },
}

async function dropBytes(page: Page, bytes: number[], name: string, type: string, at = { x: 420, y: 320 }): Promise<void> {
  await page.getByTestId('graph-canvas').evaluate((canvas, payload) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(payload.bytes)], payload.name, { type: payload.type }))
    for (const type of ['dragenter', 'dragover', 'drop']) {
      canvas.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: payload.at.x, clientY: payload.at.y, dataTransfer: transfer }))
    }
  }, { bytes, name, type, at })
}

const pngChunk = (kind: string, data: Uint8Array): number[] => {
  const out = new Uint8Array(12 + data.length)
  new DataView(out.buffer).setUint32(0, data.length)
  out.set([...kind].map((value) => value.charCodeAt(0)), 4)
  out.set(data, 8)
  let crc = 0xffffffff
  for (const byte of out.subarray(4, 8 + data.length)) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0) }
  new DataView(out.buffer).setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0)
  return [...out]
}

const pngBytes = (): number[] => {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  const header = new Uint8Array(13); new DataView(header.buffer).setUint32(0, 1); new DataView(header.buffer).setUint32(4, 1); header[8] = 8; header[9] = 6
  return [
    ...signature,
    ...pngChunk('IHDR', header),
    ...pngChunk('IDAT', Uint8Array.from([0])),
    ...pngChunk('IEND', new Uint8Array()),
  ]
}

const latentBytes = (metadata: Record<string, string> = {}): number[] => {
  const body = [0, 0, 0, 0]
  const raw = new TextEncoder().encode(JSON.stringify({
    __metadata__: metadata,
    latent_tensor: { dtype: 'F32', shape: [1], data_offsets: [0, body.length] },
  }))
  const header = new Uint8Array(raw.length + (-raw.length & 7)); header.set(raw); header.fill(0x20, raw.length)
  const prefix = new Uint8Array(8)
  new DataView(prefix.buffer).setBigUint64(0, BigInt(header.length), true)
  return [...prefix, ...header, ...body]
}

async function installImageDropBackend(page: Page, uploadDigest: string): Promise<void> {
  await page.evaluate((digest) => {
    const app = window.__dinksterTest!.app
    const backend = (app as unknown as {
      backendForTab: (tab: unknown) => { protocol: string; connection: {
        uploadMediaAsset?: (body: File, options: { name: string; kind: string; scope: string }) => Promise<unknown>
        fetchMountSettings?: () => Promise<unknown>
        fetchMountLocations?: () => Promise<unknown>
        fetchAssetLocationDetails?: () => Promise<readonly AssetLocation[]>
        onMountsChanged?: () => () => void
      } }
    }).backendForTab(app.activeTab()!)
    backend.protocol = 'dinkster'
    const imports = { id: 'camera-imports', path: '/studio/incoming', mode: 'readwrite', state: 'ready' }
    backend.connection.fetchMountSettings = async () => ({ mounts: [imports], outputMount: 'camera-imports', importMount: 'camera-imports', mountChangesAllowed: false })
    backend.connection.fetchMountLocations = async () => ({ mounts: [imports], activeMounts: [imports], importMount: 'camera-imports' })
    backend.connection.fetchAssetLocationDetails = async () => [{
      storage: 'mount', path: '/studio/incoming/canonical-image-2.png', mount: 'camera-imports', virtualPath: 'mounts/camera-imports/canonical-image-2.png',
    }]
    backend.connection.onMountsChanged = () => () => {}
    backend.connection.uploadMediaAsset = async (body, options) => {
      if (options.kind !== 'media/image' || options.scope !== 'local' || options.name !== body.name) throw new Error('Incorrect classified media upload')
      return { digest, name: 'canonical-image-2.png', size: body.size, mediaType: body.type, virtualPath: 'mounts/camera-imports/canonical-image-2.png' }
    }
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, uploadDigest)
}

async function installLatentDropBackend(page: Page): Promise<void> {
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const backend = (app as unknown as {
      backendForTab: (tab: unknown) => { protocol: string; connection: { uploadLatentAsset?: (body: File, options: unknown) => Promise<unknown> } }
    }).backendForTab(app.activeTab()!)
    backend.protocol = 'dinkster'
    const state = window as unknown as { __latentUploads?: number }
    state.__latentUploads = 0
    backend.connection.uploadLatentAsset = async () => {
      state.__latentUploads! += 1
      return { digest: `blake3:${'e'.repeat(64)}`, name: 'canonical.latent', size: 128, mediaType: 'application/x-comfy-latent', virtualPath: '' }
    }
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

test.beforeEach(async ({ page }) => {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'none' }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: STARTUP_CATALOG }))
  await page.goto('/')
  await waitForWorkspaceReady(page, 4)
  await expect.poll(() => page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const registry = (app as unknown as {
      registryForTab: (tab: unknown) => { resolve: (type: string) => { body: readonly {
        kind: string; widget?: { widgetType: string; kind?: string }
      }[] } | undefined } | undefined
    }).registryForTab(app.activeTab()!)
    const loadImage = registry?.resolve('dinkster.image.load_image')
    const loadLatent = registry?.resolve('dinkster.latent.load_latent')
    return (loadImage?.body.some((item) => item.kind === 'input' && item.widget?.widgetType === 'ASSET') ?? false) &&
      (loadLatent?.body.some((item) => item.kind === 'input' && item.widget?.kind === 'data/latent') ?? false)
  })).toBe(true)
})

test('an API drop follows wiring; Organize changes an authored layout only on request and undoes in one step', async ({ page }) => {
  const prompt = {
    '1': { class_type: 'proof.text', inputs: { text: ['source.1', 1] } },
    'source.1': { class_type: 'dinkster.latent.load_latent', inputs: {}, _meta: { title: 'First latent' } },
  }
  await dropBytes(page, [...new TextEncoder().encode(JSON.stringify(prompt))], 'API.json', 'application/json')
  const positions = () => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.fromEntries(Object.entries(doc.view.graphs.g0!.nodes).map(([id, node]) => [id, node.position]))
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()?.store.doc.graphs.g0?.nodes.n2?.title)).toBe('First latent')
  const organized = await positions()
  expect(organized.n1!.x).toBeGreaterThan(organized.n2!.x)
  const authored = { n1: { x: -152, y: 97 }, n2: { x: 410, y: 32 } }
  await page.evaluate(async (positions) => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ nodes: [
      { id: 1, type: 'proof.text', pos: [positions.n1.x, positions.n1.y], inputs: [{ name: 'text', link: 1 }] },
      { id: 2, type: 'dinkster.latent.load_latent', pos: [positions.n2.x, positions.n2.y], outputs: [{ name: 'samples' }, { name: 'vae_hint' }] },
    ], links: [[1, 2, 1, 1, 0, 'STRING']] }, 'Authored')
    await app.settleWorkflow(app.activeTab()!)
  }, authored)
  expect(await positions()).toEqual(authored)
  const organize = async (mode: 'clear' | 'compact') => {
    await page.getByTestId('dinkster-menu-button').click()
    await page.locator('[data-item-id="appMenu.edit"]').hover()
    await page.locator('[data-item-id="command.edit.organize"]').hover()
    await page.locator(`[data-item-id="edit.organize.${mode}"]`).click()
  }
  await organize('clear')
  await expect.poll(positions).toEqual(organized)
  await organize('compact')
  await expect.poll(async () => (await positions()).n1!.x).toBeLessThan(organized.n1!.x)
  await page.keyboard.press('Control+z')
  await expect.poll(positions).toEqual(organized)
  await page.keyboard.press('Control+z')
  await expect.poll(positions).toEqual(authored)
})

test('arrange keeps imported pins fixed and previews spacing without editing until Apply', async ({ page }) => {
  await page.evaluate(async () => {
    const { app, renderer, controller } = window.__dinksterTest!
    await app.openDocument({ nodes: [
      { id: 1, type: 'proof.text', pos: [120, 190], title: 'Start' },
      { id: 2, type: 'proof.text', pos: [540, 320], title: 'Finish' },
      { id: 3, type: 'proof.text', pos: [870, 150], title: 'Outside', flags: { pinned: true } },
    ], links: [] }, 'Arrange')
    await app.settleWorkflow(app.activeTab()!)
    renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    controller!.setSelection(['n1', 'n2', 'n3'])
  })
  const positions = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes)
  const before = await positions()
  const item = (id: string) => page.locator(`[data-item-id="core.arrange${id}"]`)
  const canvas = page.getByTestId('graph-canvas')
  await canvas.click({ position: { x: 180, y: 204 }, button: 'right' })
  await item('').hover()
  await expect(item('.distribute')).toHaveAttribute('aria-disabled', 'true')
  await item('.align').hover()
  await item('.top').click()
  await expect.poll(async () => (await positions()).n2!.position!.y).toBe(190)
  expect((await positions()).n3).toEqual(before.n3)
  await page.keyboard.press('Control+z')
  await expect.poll(positions).toEqual(before)
  const preview = async () => {
    const point = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const b = renderer.getToolboxLayout()!.buttons.find(({ button }) => button.id === 'core.arrange')!
      const vp = renderer.getViewport()
      return { x: (b.x + b.size / 2) * vp.scale + vp.x, y: (b.y + b.size / 2) * vp.scale + vp.y }
    })
    await canvas.click({ position: point })
    await expect(item('.distribute')).toHaveAttribute('data-tooltip-label', 'Select at least 3 movable items.')
    await item('.tidy').click()
    await page.getByRole('slider', { name: 'Spacing' }).press('Home')
    expect(await positions()).toEqual(before)
  }
  await preview()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  expect(await positions()).toEqual(before)
  await preview()
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect.poll(async () => (await positions()).n2!.position!.x).toBeLessThan(540)
  expect((await positions()).n3).toEqual(before.n3)
  await page.keyboard.press('Control+z')
  await expect.poll(positions).toEqual(before)
})

test('closing the last workflow releases its editor and a workflow drop restores its Runs scope', async ({ page }) => {
  await openRailPanel(page, 'Runs')
  await chooseRunScope(page, 'workflow')
  await expect(page.getByTestId('runs-panel')).toContainText('No runs for this workflow')
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    for (const tab of app.tabs.get()) app.closeTab(tab.id)
  })
  await expect(page.getByTestId('graph-canvas')).toHaveCount(0)
  await expect(page.getByTestId('no-document')).toBeVisible()
  await expect(page.locator('.canvas-stage-toolbar')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Recent', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('runs-scope')).toHaveCount(0)
  await expect(page.getByTestId('runs-panel')).toContainText('No runs yet')
  await expect(page.getByTestId('runs-panel')).not.toContainText('No runs for this workflow')
  await page.locator('.canvas-stage').evaluate((stage, workflow) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([JSON.stringify(workflow)], 'Open from no tab.json', { type: 'application/json' }))
    stage.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, emptyWorkflow('no-tab-drop'))
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()?.id)).toBe('no-tab-drop')
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  await expect(page.getByTestId('no-document')).toHaveCount(0)
  await expect(page.getByTestId('runs-scope')).toHaveAttribute('data-selected-id', 'workflow')
  await expect(page.getByTestId('runs-panel')).toContainText('No runs for this workflow')
})

test('stored asset drops beat browser thumbnail files and fill a matching field without adding a node', async ({ page }, testInfo) => {
  await installImageDropBackend(page, `blake3:${'a'.repeat(64)}`)
  const drop = async (digit: string, at: { x: number; y: number }) => page.getByTestId('graph-canvas').evaluate((canvas, { digit, at }) => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get()[0]!
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from([1, 2, 3])], 'browser-thumbnail.webp', { type: 'image/webp' }))
    transfer.setData('application/x-dinkster-media-asset+json', JSON.stringify({
      project: 'default', baseUrl: backend.baseUrl,
      asset: { digest: `blake3:${digit.repeat(64)}`, name: `original-${digit}.png`, mediaType: 'image/png', size: 456, virtualPath: `mounts/imports/original-${digit}.png` },
    }))
    canvas.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, dataTransfer: transfer }))
  }, { digit, at })
  await drop('b', { x: 420, y: 320 })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
  const values = () => page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc))
  await expect.poll(values).toContain('original-b.png')
  const field = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes[0]!
    const row = node.layout.rows.find((item) => item.kind === 'widget')!
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + row.y + row.height / 2 }
  })
  await drop('c', field)
  await expect.poll(values).toContain('original-c.png')
  expect(await values()).not.toContain('original-b.png')
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)

  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'overlapping-file-drop', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        text: { id: 'text', type: 'proof.text', values: { text: 'Keep this exact editor text while a file node overlaps' } },
        image: { id: 'image', type: 'dinkster.image.load_image', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: {
        text: { position: { x: 100, y: 180 }, size: { width: 500, height: 160 } },
        image: { position: { x: 400, y: 180 }, size: { width: 300, height: 160 } },
      } } } },
    } as never, 'Overlapping file drop')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'text' && node.layout.rows.some((row) => row.kind === 'widget')))).toBe(true)
  const textRow = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'text')!
    const row = node.layout.rows.find((row) => row.kind === 'widget')!
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + 150, y: canvas.top + node.y + row.y + row.height / 2 }
  })
  await page.mouse.click(textRow.x, textRow.y)
  const input = page.locator('[data-testid="widget-editor"] input')
  await expect(input).toBeVisible()
  const before = await values()
  const prevented = await input.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    const world = { x: (rect.right - 5 - canvas.left - viewport.x) / viewport.scale,
      y: (rect.y + rect.height / 2 - canvas.top - viewport.y) / viewport.scale }
    const image = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'image')!
    if (world.x < image.x || world.x > image.x + image.layout.width || world.y < image.y || world.y > image.y + image.layout.height) throw new Error('The editor drop must overlap the image node')
    if (document.elementFromPoint(rect.right - 5, rect.y + rect.height / 2) !== element) throw new Error('The real pointer must reach the editor input')
    const transfer = new DataTransfer()
    transfer.setData('application/x-dinkster-media-asset+json', JSON.stringify({
      project: 'default', baseUrl: window.__dinksterTest!.app.backends.get()[0]!.baseUrl,
      asset: { digest: `blake3:${'d'.repeat(64)}`, name: 'ignored.png', mediaType: 'image/png', size: 456, virtualPath: 'mounts/imports/ignored.png' },
    }))
    const file = new DataTransfer()
    file.items.add(new File(['image'], 'ignored.png', { type: 'image/png' }))
    return [transfer, file].map((dataTransfer) => {
      const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer,
        clientX: rect.right - 5, clientY: rect.y + rect.height / 2 })
      element.dispatchEvent(event)
      return event.defaultPrevented
    })
  })
  expect(prevented).toEqual([true, true])
  await page.screenshot({ path: testInfo.outputPath('overlapping-editor-drop.png') })
  await page.keyboard.press('Escape')
  expect(await values()).toBe(before)
})

test('a file that cannot be added, dropped onto a node, leaves its field and history unchanged', async ({ page }) => {
  await installImageDropBackend(page, `blake3:${'a'.repeat(64)}`)
  await dropBytes(page, pngBytes(), 'held.png', 'image/png')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
  const snapshot = () => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return { document: JSON.stringify(tab.store.doc), revision: tab.store.revision }
  })
  const before = await snapshot()
  expect(before.document).toContain('canonical-image-2.png')
  const field = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes[0]!
    const row = node.layout.rows.find((item) => item.kind === 'widget')!
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + row.y + row.height / 2 }
  })
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const backend = (app as unknown as {
      backendForTab: (tab: unknown) => { connection: { uploadMediaAsset?: () => Promise<unknown> } }
    }).backendForTab(app.activeTab()!)
    const state = window as unknown as { __refusedUploads: number }
    state.__refusedUploads = 0
    backend.connection.uploadMediaAsset = async () => {
      state.__refusedUploads += 1
      throw new Error('The disk that holds the imports folder is full.')
    }
  })
  await dropBytes(page, pngBytes(), 'refused.png', 'image/png', field)
  await expect(page.getByRole('alert').filter({ hasText: 'refused.png could not be added' })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { __refusedUploads: number }).__refusedUploads)).toBe(1)
  expect(await snapshot()).toEqual(before)
})

test('a file still uploading when its tab is replaced keeps its placeholder and selects its new node', async ({ page }) => {
  await installImageDropBackend(page, `blake3:${'a'.repeat(64)}`)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const connection = (app as unknown as {
      backendForTab: (tab: unknown) => { connection: { uploadMediaAsset: (...args: unknown[]) => Promise<unknown> } }
    }).backendForTab(app.activeTab()!).connection
    const upload = connection.uploadMediaAsset
    const state = window as unknown as { __releaseUpload?: () => void }
    connection.uploadMediaAsset = (...args) => new Promise((resolve) => {
      state.__releaseUpload = () => resolve(upload(...args))
    })
  })
  await dropBytes(page, pngBytes(), 'held.png', 'image/png')
  const placeholder = page.getByTestId('canvas-pending-drop')
  await expect(placeholder).toBeVisible()
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __releaseUpload?: () => void }).__releaseUpload)).toBe('function')
  // Renaming replaces the Tab object while its document and store stay the same.
  const replaced = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const before = app.activeTab()!
    await app.renameTab(before.id, 'Renamed during upload')
    const after = app.activeTab()!
    return after !== before && after.store === before.store && after.title === 'Renamed during upload'
  })
  expect(replaced).toBe(true)
  await expect(placeholder).toBeVisible()
  await page.evaluate(() => (window as unknown as { __releaseUpload: () => void }).__releaseUpload())
  await expect(placeholder).toBeHidden()
  await expect.poll(() => page.evaluate(() => {
    const nodes = window.__dinksterTest!.renderer!.getScene().nodes
    return nodes.length === 1 && JSON.stringify([...window.__dinksterTest!.controller!.getSelection()]) === JSON.stringify([nodes[0]!.id])
  })).toBe(true)
})

test('latent workflow metadata uses normal workflow recovery without upload or execution', async ({ page }) => {
  await installLatentDropBackend(page)
  const workflow = emptyWorkflow('latent-recovered-workflow')
  await dropBytes(page, latentBytes({ workflow: JSON.stringify(workflow) }), 'recovery.latent', 'application/octet-stream')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()?.id)).toBe('latent-recovered-workflow')
  expect(await page.evaluate(() => (window as unknown as { __latentUploads: number }).__latentUploads)).toBe(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    for (const tab of app.tabs.get()) app.closeTab(tab.id)
  })
  await expect(page.getByTestId('no-document')).toBeVisible()
  await page.locator('.canvas-stage').evaluate((stage, bytes) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(bytes)], 'recovery.latent', { type: 'application/octet-stream' }))
    stage.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, latentBytes({ workflow: JSON.stringify({ ...workflow, lineage: 'latent-no-tab' }) }))
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()?.id)).toBe('latent-no-tab')
  expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
})

test('a clipboard image read that resolves after a tab switch does not paste', async ({ page }) => {
  const digest = `blake3:${'d'.repeat(64)}`
  await installImageDropBackend(page, digest)
  await page.evaluate(() => {
    const w = window as unknown as { __resolveClipboardRead?: (items: unknown[]) => void }
    const deferred = new Promise<unknown[]>((resolve) => { w.__resolveClipboardRead = resolve })
    Object.defineProperty(navigator.clipboard, 'read', { configurable: true, value: () => deferred })
  })
  await page.mouse.move(420, 320)
  await page.keyboard.press('Control+v')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      createWorkflow(): Promise<{ id: string }>
      activeTabId: { set(id: string): void }
    }
    app.activeTabId.set((await app.createWorkflow()).id)
  })
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 1; canvas.height = 1
    canvas.getContext('2d')!.fillRect(0, 0, 1, 1)
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
    })
    const w = window as unknown as { __resolveClipboardRead?: (items: unknown[]) => void }
    w.__resolveClipboardRead!([{ types: ['image/png'], getType: async () => blob }])
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(await page.evaluate(() =>
    window.__dinksterTest!.app.tabs.get().reduce((total, tab) => {
      const document = tab.store.doc
      return total + Object.values(document.graphs).reduce((count, graph) => count + Object.keys(graph!.nodes).length, 0)
    }, 0),
  )).toBe(0)
})
