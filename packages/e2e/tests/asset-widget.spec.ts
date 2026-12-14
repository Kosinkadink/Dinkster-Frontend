import { expect, nativeTest as test, selectProductOption, waitForWorkspaceReady, type Page } from './fixtures.js'
import type { DinksterConnection } from '@dinkster/client'

test.use({ hasTouch: true })

interface AssetValue {
  digest: string
  name: string
  size: number
  mediaType: string
  virtualPath: string
}

const validPng = (): Buffer => Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

const value = (page: Page): Promise<AssetValue | null> => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.asset!.values.image as AssetValue | null)

/**
 * Asset routes exist only on a NATIVE Dinkster backend, not on the ComfyUI
 * backend the rest of the suite requires. The suite must stay runnable
 * without one, so upload tests skip loudly when no native server answers.
 */
const NATIVE_BACKEND = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'

const widgetRowPoint = async (page: Page): Promise<{ x: number; y: number }> => {
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) =>
    node.id === 'asset' && node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'image'),
  ), undefined, { timeout: 5000 })
  return page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'asset')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'image')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + row.y + row.height / 2 }
  })
}

async function openAsset(page: Page): Promise<void> {
  // A native dialog restores focus on a browser task after teardown. Wait for
  // that lifecycle and reset the canvas opener before another row gesture.
  await expect(page.getByTestId('widget-modal-surface')).toHaveCount(0)
  await page.getByTestId('graph-canvas').focus()
  const point = await widgetRowPoint(page)
  await page.mouse.click(point.x, point.y)
  const editor = page.getByTestId('asset-editor')
  const browse = page.getByRole('button', { name: 'Browse', exact: true })
  await expect(editor.or(browse)).toBeVisible()
  if (await browse.isVisible()) await browse.click()
  await expect(editor).toBeVisible()
}

async function targetNativeBackend(page: Page): Promise<void> {
  const alreadyNative = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()
    return tab !== undefined &&
      (app as unknown as { backendForTab(tab: unknown): { protocol: string } }).backendForTab(tab).protocol === 'dinkster'
  })
  if (!alreadyNative) {
    await page.getByTestId('status-connection').click()
    await page.getByRole('button', { name: 'Add machine', exact: true }).click()
    await page.getByTestId('backend-url-input').fill(NATIVE_BACKEND)
    await page.getByTestId('backend-add').click()
    await expect(page.getByTestId('tab-target')).toBeVisible()
    await selectProductOption(page, page.getByTestId('tab-target'), NATIVE_BACKEND)
  }
  // The native-only harness already targets its sole same-origin backend, so
  // multi-backend target chrome is intentionally absent in that environment.
  await expect.poll(() => page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()
    return tab === undefined
      ? undefined
      : (app as unknown as { backendForTab(tab: unknown): { protocol: string } }).backendForTab(tab).protocol
  })).toBe('dinkster')
  // Protocol changes replace backend-discovered schemas. Restore this
  // synthetic fixture only after the native connection has finished syncing.
  await page.evaluate(() => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'AssetWidgetTest', displayName: 'Asset Widget', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
        widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } }],
    }])
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'asset')?.layout.rows.some((item) => item.kind === 'widget' && item.inputId === 'image'))).toBe(true)
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const opened = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'AssetWidgetTest', displayName: 'Asset Widget', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
        widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } }],
    }])
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'asset-widget', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { asset: { id: 'asset', type: 'AssetWidgetTest', values: { image: { digest: `blake3:${'b'.repeat(64)}`, name: 'old.png', size: 3, mediaType: 'image/png', virtualPath: '' } } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { asset: { position: { x: 100, y: 100 } } } } } },
    }, 'Asset Widget', app.backends.get()[0]!)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    return diagnostics.length === 0
  })
  expect(opened).toBe(true)
})

test('asset editing uses the product modal with focus, close, touchscreen, and narrow viewport containment', async ({ page }) => {
  const railToggle = page.getByTestId('rail-toggle')
  if (await railToggle.getAttribute('aria-pressed') === 'true') await railToggle.click()
  await openAsset(page)
  const dialog = page.getByRole('dialog', { name: 'Choose image', exact: true })
  const editor = page.getByTestId('asset-editor')
  await expect(dialog).toBeVisible()
  await expect(editor.getByTestId('widget-editor-resize-handle')).toHaveCount(0)

  await expect.poll(() => page.evaluate(() => {
    const modal = document.querySelector('dialog[data-modal="widget-asset"]')
    return modal !== null && modal.contains(document.activeElement)
  })).toBe(true)
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-testid="rail-toggle"]')?.focus())
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).not.toBe('rail-toggle')

  // Source discovery and the first collection page resize the centered dialog.
  // Finish both before measuring header movement, not the loading transition.
  await expect(editor.locator('[data-search-state="loading"], [data-collection-state="loading"], [aria-busy="true"]')).toHaveCount(0)
  // Header pointer movement cannot drag a modal. The inner surface has no
  // drag handlers and the native dialog remains in the same top-layer box.
  const header = dialog.locator('.dock-header')
  const headerBox = await header.boundingBox()
  const wideBounds = await dialog.boundingBox()
  await page.mouse.move(headerBox!.x + 10, headerBox!.y + 10)
  await page.mouse.down()
  await page.mouse.move(headerBox!.x + 80, headerBox!.y + 40)
  await page.mouse.up()
  expect(await dialog.boundingBox()).toEqual(wideBounds)

  await page.setViewportSize({ width: 360, height: 300 })
  const bounds = await dialog.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(300)
  const scroll = editor.getByTestId('asset-selection-summary')
  await scroll.hover({ position: { x: 5, y: 5 } })
  await page.mouse.wheel(0, 2400)
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await editor.getByRole('button', { name: 'Cancel', exact: true }).scrollIntoViewIfNeeded()
  await expect(editor.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(editor.getByTestId('asset-apply')).toBeInViewport({ ratio: 1 })

  // A real touch-capable Playwright context reaches the ordinary close control.
  const close = page.getByRole('button', { name: 'Close Choose image', exact: true })
  const closeBounds = await close.boundingBox()
  await page.touchscreen.tap(
    closeBounds!.x + closeBounds!.width / 2,
    closeBounds!.y + closeBounds!.height / 2,
  )
  await expect(dialog).not.toBeVisible()
  await expect(page.getByTestId('graph-canvas')).toBeFocused()

  // Restore enough canvas room to reach the row, then return to the narrow
  // viewport to prove native Escape follows the same constrained layout.
  await page.setViewportSize({ width: 1440, height: 900 })
  await openAsset(page)
  await page.setViewportSize({ width: 360, height: 300 })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('widget-modal-surface')).not.toBeVisible()
  await expect(page.getByTestId('graph-canvas')).toBeFocused()
})

test('choosing the stored row again stages an empty selection and Clear commits null', async ({ page }) => {
  const stored = { ...(await value(page))!, virtualPath: 'mounts/plates/old.png' }
  await page.evaluate(async (ref) => {
    const app = window.__dinksterTest!.app
    const document = structuredClone(app.activeTab()!.store.doc)
    document.graphs.g0!.nodes.asset!.values.image = ref
    await app.openDocument(document, 'Asset Widget')
  }, stored)
  const folder = { id: 'plates', path: '/studio/plates', mode: 'readwrite', state: 'ready', kind: 'media/image' }
  await page.route('**/api/mounts', (route) => route.fulfill({ json: { mounts: [folder] } }))
  await page.route(/\/api\/mounts(?:\/plates)?\/entries/, (route) => route.fulfill({ json: { entries: [{ ...stored, virtualPath: 'mounts/plates/old.png', kind: 'media/image' }] } }))
  await page.evaluate(() => (window.__dinksterTest!.app.backends.get()[0]!.connection as DinksterConnection).invalidateMountSettings())
  await openAsset(page)
  const name = (await value(page))!.name
  await page.getByTestId('asset-editor').getByRole('option').filter({ hasText: name }).click()
  // Deselecting only stages: the editor stays open until Apply commits.
  await expect(page.getByTestId('asset-editor')).toBeVisible()
  await page.getByTestId('asset-clear').click()
  await expect(page.getByTestId('asset-editor')).not.toBeVisible()
  expect(await value(page)).toBeNull()
})

test.describe('native asset uploads', () => {
  test.beforeEach(async () => {
    try {
      const probe = await fetch(`${NATIVE_BACKEND}/api/library?scope=local`, { signal: AbortSignal.timeout(2000) })
      test.skip(!probe.ok, `native Dinkster backend at ${NATIVE_BACKEND} did not serve /api/library`)
    } catch {
      test.skip(true, `no native Dinkster backend reachable at ${NATIVE_BACKEND} (set DINKSTER_NATIVE_BACKEND)`)
    }
  })

  test('upload commits the stored asset and its bytes are retrievable', async ({ page, request }) => {
    await targetNativeBackend(page)
    await openAsset(page)
    const png = validPng()
    const name = `tiny-${crypto.randomUUID()}.png`
    const uploaded = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/assets/media')
    const choosing = page.waitForEvent('filechooser')
    await page.getByTestId('asset-editor').getByTestId('asset-upload-trigger').click()
    await (await choosing).setFiles({
      name,
      mimeType: 'image/png',
      buffer: png,
    })
    const response = await uploaded
    expect(response.ok()).toBe(true)
    const { asset } = await response.json() as { asset: AssetValue }

    const editor = page.getByTestId('asset-editor')
    await expect(editor).toBeVisible()
    await expect(editor.getByTestId('asset-upload-trigger')).toBeFocused()
    await editor.getByTestId('asset-apply').click()
    await expect(editor).not.toBeVisible()
    const stored = await value(page)
    expect(stored).not.toBeNull()
    if (stored === null) throw new Error('asset upload committed null')
    expect(stored).toMatchObject({ ...asset, size: png.length, mediaType: 'image/png' })
    expect(stored.digest).toMatch(/^blake3:[0-9a-f]{64}$/)
    const fetched = await request.get(`${NATIVE_BACKEND}/api/assets/${encodeURIComponent(stored.digest)}`)
    expect(fetched.ok()).toBe(true)
    expect(await fetched.body()).toEqual(png)
  })

  test('a schema-declared kind fixes picker scope with no All kinds escape', async ({ page, request }) => {
    await targetNativeBackend(page)
    const uploaded = await request.post(`${NATIVE_BACKEND}/api/assets/media?scope=local&kind=media%2Fimage&mount=output&name=kind-scope.png`, {
      data: validPng(), headers: { 'Content-Type': 'image/png' },
    })
    expect(uploaded.ok(), await uploaded.text()).toBe(true)
    const otherKind = await request.post(`${NATIVE_BACKEND}/api/assets?scope=local&mount=output&name=kind-scope.txt`, {
      data: 'Not an image', headers: { 'Content-Type': 'text/plain' },
    })
    expect(otherKind.ok(), await otherKind.text()).toBe(true)
    // These HTTP fixture uploads bypass the browser client's cache invalidation.
    await page.evaluate(async () => {
      const connection = window.__dinksterTest!.app.backends.get()[0]!.connection as DinksterConnection
      connection.invalidateMountSettings()
      await connection.fetchMountSettings({ fresh: true })
    })
    // Re-register with a declared semantic kind, as the wire decoder emits it:
    // no MIME restriction that could otherwise supply the same scope.
    await page.evaluate(() => {
      window.__dinksterTest!.app.registerSchemas([{
        type: 'AssetWidgetTest', displayName: 'Asset Widget', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', options: {}, default: null, kind: 'media/image' } }],
      }])
    })
    await page.waitForFunction(() => {
      const row = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'asset')?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'image')
      return row?.kind === 'widget' && 'spec' in row && typeof row.spec === 'object' && row.spec !== null &&
        'kind' in row.spec && row.spec.kind === 'media/image'
    }, undefined, { timeout: 5000 })
    await openAsset(page)
    const editor = page.getByTestId('asset-editor')
    await expect(editor.getByRole('option', { name: /kind-scope\.png/ })).toBeVisible()
    await expect(editor.getByRole('option', { name: /kind-scope\.txt/ })).toHaveCount(0)
    await expect(editor.getByTestId('collection-filter-kind')).toHaveCount(0)
    // Narrowing to a mount must not broaden the declared kind.
    await editor.getByTestId('asset-chooser-place').filter({ hasText: /^Outputs$/ }).click()
    await expect(editor.getByRole('option', { name: /kind-scope\.png/ })).toBeVisible()
    await expect(editor.getByRole('option', { name: /kind-scope\.txt/ })).toHaveCount(0)
    await expect(editor.getByTestId('collection-filter-kind')).toHaveCount(0)
  })

  test('failed upload surfaces the error and preserves the old asset', async ({ page }) => {
    await targetNativeBackend(page)
    const before = await value(page)
    await openAsset(page)
    await page.setViewportSize({ width: 390, height: 500 })
    const editor = page.getByTestId('asset-editor')
    await expect(editor.locator('[data-search-state="loading"], [data-collection-state="loading"], [aria-busy="true"]')).toHaveCount(0)
    const scroll = editor.getByTestId('asset-selection-summary')
    await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await page.route('**/api/assets/media*', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({ status: 500, body: 'injected asset failure' })
      } else {
        await route.continue()
      }
    })
    await page.getByTestId('asset-editor').locator('input[type=file]').setInputFiles({
      name: 'tiny.png',
      mimeType: 'image/png',
      buffer: validPng(),
    })

    const refusal = editor.getByTestId('asset-error')
    await expect(refusal).toHaveText('The engine reported an error.')
    await expect(refusal).toBeInViewport({ ratio: 1 })
    const refusalBounds = await refusal.boundingBox()
    const scrollBounds = await editor.boundingBox()
    expect(refusalBounds!.y).toBeGreaterThanOrEqual(scrollBounds!.y)
    expect(refusalBounds!.y + refusalBounds!.height).toBeLessThanOrEqual(scrollBounds!.y + scrollBounds!.height)
    expect(await value(page)).toEqual(before)
  })

  test('a failed upload stops a multi-file batch: later files never upload, the error stays', async ({ page }) => {
    await targetNativeBackend(page)
    // Multi-select declaration so the file input accepts a batch.
    const seeded = await page.evaluate(async () => {
      window.__dinksterTest!.app.registerSchemas([{
        type: 'AssetWidgetTest', displayName: 'Asset Widget', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'image',
          type: { kind: 'list', element: { kind: 'asset', element: { kind: 'concrete', name: 'comfy.IMAGE' } } },
          optional: false,
          widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } }],
      }])
      // Open a list-valued document without scalar history under the list schema.
      const app = window.__dinksterTest!.app
      const document = structuredClone(app.activeTab()!.store.doc)
      document.graphs.g0!.nodes.asset!.values.image = [{ digest: `blake3:${'b'.repeat(64)}`, name: 'old.png', size: 3, mediaType: 'image/png', virtualPath: '' }]
      await app.openDocument(document, 'Asset Widget')
      return Array.isArray(app.activeTab()?.store.doc.graphs.g0?.nodes.asset?.values.image)
    })
    expect(seeded).toBe(true)
    // The worker scene must replace the previous scalar row before opening it.
    await page.waitForFunction(() => {
      const row = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'asset')?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'image')
      return row?.kind === 'widget' && 'type' in row && typeof row.type === 'object' && row.type !== null &&
        'kind' in row.type && row.type.kind === 'list'
    }, undefined, { timeout: 5000 })
    await openAsset(page)
    const editor = page.getByTestId('asset-editor')
    await expect(editor.getByTestId('asset-picked-file')).toContainText('old.png')
    let posts = 0
    await page.route('**/api/assets/media*', async (route) => {
      if (route.request().method() === 'POST') {
        posts++
        await route.fulfill({ status: 500, body: 'injected asset failure' })
      } else {
        await route.continue()
      }
    })
    const png = { mimeType: 'image/png', buffer: validPng() }
    await editor.locator('input[type=file]').setInputFiles([
      { ...png, name: 'first.png' },
      { ...png, name: 'second.png' },
    ])
    await expect(editor.getByTestId('asset-error')).toHaveText('The engine reported an error.')
    // Wait for the whole batch to SETTLE (the upload trigger re-enables) before
    // counting POSTs: a regressed loop could start the second request just
    // after the error renders.
    await expect(editor.getByTestId('asset-upload-trigger')).toBeEnabled()
    // The batch stopped at the first failure: the second file was never
    // POSTed and nothing joined the staged selection.
    expect(posts).toBe(1)
    await expect(editor.getByTestId('asset-picked-file')).toContainText('old.png')
    // The batch settled, so Cancel (and Escape) work again.
    await editor.getByRole('button', { name: 'cancel' }).click()
    await expect(editor).not.toBeVisible()
  })

  test('a pending upload blocks dismissal: Escape and outside clicks refuse until the batch settles', async ({ page }) => {
    await targetNativeBackend(page)
    await openAsset(page)
    const editor = page.getByTestId('asset-editor')
    let posts = 0
    let releaseFirst: (() => void) | undefined
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve })
    await page.route('**/api/assets/media*', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      posts++
      // Hold the first POST open so the editor is observably mid-batch.
      if (posts === 1) await firstHeld
      await route.fulfill({ status: 500, body: 'injected asset failure' })
    })
    await editor.locator('input[type=file]').setInputFiles({
      name: 'held.png',
      mimeType: 'image/png',
      buffer: validPng(),
    })
    // Mid-batch: the busy label shows and the upload trigger is disabled
    // (Cancel stays ENABLED as the abort escape hatch - proven separately).
    await expect(editor).toContainText('Uploading')
    await expect(editor.getByTestId('asset-upload-trigger')).toBeDisabled()
    // The host's window-capture Escape must refuse the close (the guard
    // lives in CanvasHost, which sees the key BEFORE any editor handler).
    await page.keyboard.press('Escape')
    await expect(editor).toBeVisible()
    // An outside click must refuse too (no dismiss gesture starts).
    const canvas = await page.getByTestId('graph-canvas').boundingBox()
    if (canvas === null) throw new Error('graph canvas has no bounding box')
    await page.mouse.click(canvas.x + canvas.width - 10, canvas.y + canvas.height - 10)
    await expect(editor).toBeVisible()
    // An outside target with its OWN activation must be swallowed as well:
    // clicking the widget row would normally REPLACE the editor with a
    // fresh mount, whose reset busy state would let the orphaned batch
    // keep uploading. The lock keeps the ORIGINAL mount (still uploading).
    const row = await widgetRowPoint(page)
    await page.mouse.click(row.x, row.y)
    await expect(editor).toBeVisible()
    await expect(editor).toContainText('Uploading')
    await expect(editor.getByTestId('asset-upload-trigger')).toBeDisabled()
    // Outside-focused KEYBOARD shortcuts must be swallowed too: with focus
    // on the body, plain 'd' toggles the data lens, which rebuilds the
    // scene and would close the blocked mount from behind.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('d')
    await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-lens', 'standard')
    await expect(editor).toBeVisible()
    // Tab is not just eaten: a keyboard-only user whose focus dropped to the
    // body (the upload trigger disables when the batch starts) is pulled back
    // INTO the blocked editor, where the enabled Cancel control lives.
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() =>
      document.activeElement?.closest('[data-testid=asset-editor]') !== null,
    )).toBe(true)
    // Middle-click activation (auxclick) is swallowed as well: middle-
    // clicking the workflow tab would otherwise CLOSE the tab under the
    // uploading editor.
    const tabCount = await page.getByTestId('tab-bar').locator('.tab').count()
    const tab = await page.getByTestId('tab-bar').locator('.tab').first().boundingBox()
    if (tab === null) throw new Error('tab strip has no tab')
    await page.mouse.click(tab.x + tab.width / 2, tab.y + tab.height / 2, { button: 'middle' })
    await expect(page.getByTestId('tab-bar').locator('.tab')).toHaveCount(tabCount)
    await expect(editor).toBeVisible()
    // Release the held POST as a failure and let the batch settle.
    releaseFirst!()
    await expect(editor.getByTestId('asset-error')).toHaveText('The engine reported an error.')
    await expect(editor.getByTestId('asset-upload-trigger')).toBeEnabled()
    expect(posts).toBe(1)
    // The block lifted: Escape closes the editor again.
    await page.keyboard.press('Escape')
    await expect(editor).not.toBeVisible()
  })

  test('Cancel during a pending upload aborts the batch and closes without committing', async ({ page }) => {
    await targetNativeBackend(page)
    const before = await value(page)
    await openAsset(page)
    const editor = page.getByTestId('asset-editor')
    // Hold the POST open FOREVER: a server that never answers must not
    // leave the dismissal-locked editor without a recovery path.
    await page.route('**/api/assets/media*', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      // Never fulfilled: the abort on the page side settles the fetch.
      await new Promise(() => undefined)
    })
    const started = page.waitForRequest((request) =>
      new URL(request.url()).pathname === '/api/assets/media' && request.method() === 'POST')
    await editor.locator('input[type=file]').setInputFiles({
      name: 'stalled.png',
      mimeType: 'image/png',
      buffer: validPng(),
    })
    await started
    await expect(editor).toContainText('Uploading')
    // Cancel is the lock's escape hatch: enabled mid-batch, aborts, closes.
    // Prove the fetch is genuinely ABORTED (not merely ignored): the held
    // request must fail page-side when Cancel fires.
    const aborted = page.waitForEvent('requestfailed', (request) =>
      new URL(request.url()).pathname === '/api/assets/media' && request.method() === 'POST')
    // Keyboard-only route: focus dropped to the body when the upload trigger
    // disabled; the firewall's Tab pull-in reaches Cancel without a pointer.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Tab')
    let reachedCancel = false
    for (let presses = 0; presses < 30; presses++) {
      const onCancel = await page.evaluate(() => {
        const active = document.activeElement
        return active?.closest('[data-testid=asset-editor]') !== null &&
          active instanceof HTMLButtonElement && active.textContent?.trim().toLowerCase() === 'cancel'
      })
      if (onCancel) {
        reachedCancel = true
        break
      }
      await page.keyboard.press('Tab')
    }
    expect(reachedCancel).toBe(true)
    await page.keyboard.press('Enter')
    await expect(editor).not.toBeVisible()
    await aborted
    // Nothing committed: the stored value survives the aborted upload.
    expect(await value(page)).toEqual(before)
  })

  test('a pending upload refuses staging and disables Apply', async ({ page, request }) => {
    // A real browse row remains pickable after the held upload settles.
    const uploaded = await request.post(`${NATIVE_BACKEND}/api/assets/media?scope=local&kind=media%2Fimage&mount=output&name=sunset.png`, {
      data: validPng(), headers: { 'Content-Type': 'image/png' },
    })
    expect(uploaded.ok(), await uploaded.text()).toBe(true)
    const { asset } = await uploaded.json() as { asset: AssetValue }
    await targetNativeBackend(page)
    const before = await value(page)
    await openAsset(page)
    const editor = page.getByTestId('asset-editor')
    const row = editor.getByRole('option', { name: asset.name })
    await expect(row).toBeVisible()
    let releaseHeld: (() => void) | undefined
    const held = new Promise<void>((resolve) => { releaseHeld = resolve })
    await page.route('**/api/assets/media*', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      await held
      await route.fulfill({ status: 500, body: 'injected asset failure' })
    })
    await editor.locator('input[type=file]').setInputFiles({
      name: 'held.png',
      mimeType: 'image/png',
      buffer: validPng(),
    })
    await expect(editor).toContainText('Uploading')
    // Clicking a pickable row mid-batch must NOT stage, and Apply is
    // disabled, so nothing can commit while the POST is held.
    await row.click()
    await expect(editor).toBeVisible()
    await expect(editor).toContainText('Uploading')
    await expect(editor.getByTestId('asset-selection-summary')).not.toContainText(asset.name)
    await expect(editor.getByTestId('asset-apply')).toBeDisabled()
    expect(await value(page)).toEqual(before)
    // Settle the batch; picking works again and commits normally.
    releaseHeld!()
    await expect(editor.getByTestId('asset-error')).toHaveText('The engine reported an error.')
    await expect(editor.getByTestId('asset-upload-trigger')).toBeEnabled()
    await row.click()
    await editor.getByTestId('asset-apply').click()
    await expect(editor).not.toBeVisible()
    expect(await value(page)).toEqual(asset)
  })
})

// Multi-select (typed-assets joint pin (5)): a list-of-asset declaration
// (list<asset<T>> / list<ASSET>) stages N picks and commits ONE array;
// every other declaration keeps the single-pick commit-and-close flow (the
// scalar-merge arm stays deferred until the wire exposes merge providers).
test.describe('multi-select on list-of-asset declarations', () => {
  const ref = (n: number) => ({
    digest: `blake3:${String(n).repeat(64)}`, name: `img${n}.png`, size: 3, mediaType: 'image/png', virtualPath: `mounts/plates/img${n}.png`,
  })

  test.beforeEach(async ({ page }) => {
    const folder = { id: 'plates', path: '/studio/plates', mode: 'readwrite', state: 'ready' }
    await page.route('**/api/mounts', (route) => route.fulfill({ json: { mounts: [folder] } }))
    await page.route(/\/api\/mounts(?:\/plates)?\/entries/, (route) => route.fulfill({ json: { entries: [ref(1), ref(2)] } }))
    await page.evaluate(() => {
      window.__dinksterTest!.app.registerSchemas([{
        type: 'AssetWidgetTest', displayName: 'Asset Widget', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'image',
          type: { kind: 'list', element: { kind: 'asset', element: { kind: 'concrete', name: 'comfy.IMAGE' } } },
          optional: false,
          widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } }],
      }])
    })
    await page.evaluate(async ([a, b]) => {
      const app = window.__dinksterTest!.app
      const document = structuredClone(app.activeTab()!.store.doc)
      document.graphs.g0!.nodes.asset!.values.image = [a, b]
      await app.openDocument(document, 'Asset Widget')
    }, [ref(1), ref(2)] as const)
    await page.evaluate(async () => {
      const connection = window.__dinksterTest!.app.backends.get()[0]!.connection as DinksterConnection
      connection.invalidateMountSettings()
      await connection.fetchMountSettings({ fresh: true })
    })
  })

  test('shows staged chips, deselects via chip remove, and Apply commits one array', async ({ page }) => {
    const folder = { id: 'plates', path: '/studio/plates', mode: 'readwrite', state: 'ready' }
    await page.route('**/api/mounts', (route) => route.fulfill({ json: { mounts: [folder] } }))
    await page.route('**/api/mounts/locations', (route) => route.fulfill({ json: { mounts: [folder], activeMounts: [folder], importMount: null } }))
    await openAsset(page)
    const editor = page.getByTestId('asset-editor')
    await editor.getByTestId('asset-chooser-place').filter({ hasText: /^plates$/ }).click()
    await expect(editor.getByTestId('asset-upload-trigger')).toBeEnabled()
    await expect(editor.locator('input[type="file"]')).toBeEnabled()
    await expect(editor.getByTestId('asset-chip')).toHaveCount(2)
    await expect(editor.getByTestId('asset-chip').nth(0)).toContainText('img1.png')
    // Deselect the first via its labeled remove control.
    await editor.getByRole('button', { name: 'Remove img1.png' }).click()
    await expect(editor.getByTestId('asset-picked-file')).toContainText('img2.png')
    // Staging is not a commit: the stored value is untouched until Apply.
    expect(await value(page)).toEqual([ref(1), ref(2)])
    await editor.getByTestId('asset-apply').click()
    await expect(editor).not.toBeVisible()
    expect(await value(page)).toEqual([ref(2)])
  })

  test('empty selection preserves Cancel and Clear commits []', async ({ page }) => {
    await openAsset(page)
    const editor = page.getByTestId('asset-editor')
    await expect(editor.getByTestId('asset-chip')).toHaveCount(2)
    // Removing chips leaves the stored array untouched until Apply.
    await editor.getByRole('button', { name: 'Remove img1.png' }).click()
    await editor.getByTestId('collection-entry').filter({ hasText: 'img2.png' }).click()
    await expect(editor.getByTestId('asset-chip')).toHaveCount(0)
    await expect(editor).toBeVisible()
    expect(await value(page)).toEqual([ref(1), ref(2)])
    await editor.getByRole('button', { name: 'cancel' }).click()
    await expect(editor).not.toBeVisible()
    expect(await value(page)).toEqual([ref(1), ref(2)])
    // Clear commits the empty array after every pick is removed.
    await openAsset(page)
    await editor.getByRole('button', { name: 'Remove img1.png' }).click()
    await editor.getByTestId('collection-entry').filter({ hasText: 'img2.png' }).click()
    await editor.getByTestId('asset-clear').click()
    await expect(editor).not.toBeVisible()
    expect(await value(page)).toEqual([])
  })

  test('reopening restores the committed file selection', async ({ page }) => {
    await openAsset(page)
    const editor = page.getByTestId('asset-editor')
    await editor.getByRole('button', { name: 'Remove img1.png' }).click()
    await editor.getByTestId('asset-apply').click()
    await expect(editor).not.toBeVisible()
    await openAsset(page)
    await expect(editor.getByTestId('asset-picked-file')).toHaveCount(1)
    await expect(editor.getByTestId('asset-picked-file')).toContainText('img2.png')
  })

  // The SCALAR MERGE arm (typed-assets pin (5) + mergeableTypes adoption): a
  // scalar concrete T whose atom is a mergeableTypes member multi-selects,
  // and an EMPTY staged selection commits null (unset) - never `[]`, which
  // on a scalar-T declaration would compile to raw junk the merge provider
  // rejects (zero batches). List-outer declarations keep the pinned `[]`
  // commit (covered above). Fixture-only today: no live backend binds an
  // ASSET widget to scalar plain T (backend binding policy, 72c0719).
  test.describe('scalar merge arm (mergeableTypes membership)', () => {
    test.beforeEach(async ({ page }) => {
      const seeded = await page.evaluate(async ([a, b]) => {
        // The tab targets the first backend; graft mergeableTypes onto its
        // live registry (the wire would deliver this on a real v12+ server).
        const backend = window.__dinksterTest!.app.backends.get()[0]! as unknown as {
          registry: { get(): object | undefined; set(r: object): void }
        }
        const reg = backend.registry.get()
        if (!reg) throw new Error('no registry on the default backend')
        backend.registry.set({ ...reg, mergeableTypes: ['comfy.IMAGE'] })
        window.__dinksterTest!.app.registerSchemas([{
          type: 'AssetWidgetTest', displayName: 'Asset Widget', category: 'test', source: 'v3', isOutputNode: false,
          body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'comfy.IMAGE' }, optional: false,
            widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } }],
        }])
        const tab = window.__dinksterTest!.app.activeTab()!
        return (await window.__dinksterTest!.app.dispatchTo(tab, {
          command: 'node.setValue',
          params: { graphId: 'g0', nodeId: 'asset', inputId: 'image', value: [a, b] },
        })).ok
      }, [ref(1), ref(2)] as const)
      expect(seeded).toBe(true)
      await expect.poll(() => page.evaluate(() => {
        const row = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'asset')
          ?.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'image')
        return row !== undefined && 'type' in row ? row.type : undefined
      })).toEqual({ kind: 'concrete', name: 'comfy.IMAGE' })
    })

    test('a merger-member scalar T gets the multi-select UI and Apply commits the array', async ({ page }) => {
      await openAsset(page)
      const editor = page.getByTestId('asset-editor')
      await expect(editor.getByTestId('asset-chip')).toHaveCount(2)
      await editor.getByRole('button', { name: 'Remove img1.png' }).click()
      await editor.getByTestId('asset-apply').click()
      await expect(editor).not.toBeVisible()
      expect(await value(page)).toEqual([ref(2)])
    })

    test('Clear commits null (unset), not []', async ({ page }) => {
      await openAsset(page)
      const editor = page.getByTestId('asset-editor')
      await expect(editor.getByTestId('asset-chip')).toHaveCount(2)
      await editor.getByRole('button', { name: 'Remove img1.png' }).click()
      await editor.getByTestId('collection-entry').filter({ hasText: 'img2.png' }).click()
      await expect(editor.getByTestId('asset-chip')).toHaveCount(0)
      await editor.getByTestId('asset-clear').click()
      await expect(editor).not.toBeVisible()
      expect(await value(page)).toBeNull()
    })
  })

})
