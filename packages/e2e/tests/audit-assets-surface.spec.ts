import { expect, test } from '../visual.js'
import { focusByTab } from './fixtures.js'
import type { CollectionEntry } from '@dinkster/core'

test('pending pictures keep a neutral place through rendition and byte loading without moving tiles', async ({ page, request }) => {
  await page.route('/api/assets/access', route => route.fulfill({ json: {
    assets: (route.request().postDataJSON().digests as string[]).map(digest => ({ digest, status: 'available' })),
  } }))
  await page.goto('/')
  const mainModule = await (await request.get('/src/main.tsx')).text()
  const renderModule = mainModule.match(/from "([^"]*solid-js_web[^"]*)"/)?.[1]
  expect(renderModule).toBeDefined()
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="teal"/></svg>')
  let releaseBytes!: () => void
  const byteGate = new Promise<void>((resolve) => { releaseBytes = resolve })
  await page.route(/\/(pending-picture\.svg|api\/assets\/blake3%3A[0-9a-f]{64})$/, async (route) => {
    await byteGate
    await route.fulfill({ contentType: 'image/svg+xml', body: bytes })
  })
  await page.addStyleTag({ content: '#picture-proof { position:fixed;inset:80px 24px;width:600px;z-index:1000;overflow:auto } #picture-proof > section { height:340px;display:flex;flex-direction:column;flex:none } #picture-proof .collection-items { height:220px;overflow:auto }' })
  await page.evaluate(async (renderModule) => {
    const { render } = await import(renderModule)
    const collectionModule = '/src/CollectionPanel.tsx'
    const presentationModule = '/src/asset-browser/presentation.tsx'
    const viewerModule = '/src/ExecutedImageViewer.tsx'
    const stringsModule = '/src/product-strings.tsx'
    const { CollectionPanel } = await import(collectionModule)
    const { AssetEntryContent } = await import(presentationModule)
    const contentModule = '/src/asset-content.ts'
    const { assetView } = await import(contentModule)
    const connection = window.__dinksterTest!.app.backends.get()[0]!.connection
    const { ViewerImage } = await import(viewerModule)
    const { AppProductStringsProvider } = await import(stringsModule)
    const host = document.createElement('section')
    host.id = 'picture-proof'
    host.className = 'dinkster-root assets-panel'
    document.body.append(host)
    const entries = Array.from({ length: 12 }, (_, index) => ({
      id: String(index), title: `Picture ${index}.svg`, badges: ['4 KB'],
      ...(index === 2 ? {} : { ref: {
        id: String(index), name: `Picture ${index}.svg`, source: 'mount', mediaType: 'image/svg+xml',
        digest: `blake3:${index.toString(16).repeat(64)}`,
      } }),
    }))
    for (const mode of ['grid', 'list'] as const) {
      const section = document.createElement('section')
      section.dataset.mode = mode
      host.append(section)
      render(() => AppProductStringsProvider({ get children() { return CollectionPanel({ sources: [{ id: mode, label: mode, page: async () => ({ items: entries }) }],
        defaultMode: mode, entryContent: (entry: () => CollectionEntry) => AssetEntryContent({
          get entry() { return entry() }, assetAccess: (digest: string) => assetView(connection, digest),
        }),
      }) } }), section)
    }
    const runs = document.createElement('div')
    runs.className = 'outputs runs-output-thumbnails'
    runs.innerHTML = '<div role="listitem"></div>'
    host.append(runs)
    const controlsModule = '/src/ProductControls.tsx'
    const { ProductButton } = await import(controlsModule)
    render(() => AppProductStringsProvider({ get children() { return ProductButton({ class: 'output-thumbnail', 'aria-label': 'Open picture', get children() {
      const preview = document.createElement('span')
      preview.className = 'output-thumbnail-preview'
      render(() => AppProductStringsProvider({ get children() { return ViewerImage({ image: { key: 'run', runtimeId: 'node', outputId: 'image', descriptorIndex: 0,
        url: '', kind: 'rendition', mediaType: 'image/svg+xml',
        load: () => new Promise((resolve) => host.addEventListener('release-pictures', async () => resolve({
          available: true, bytes: await (await fetch('/pending-picture.svg')).arrayBuffer(), mime: 'image/svg+xml',
        }), { once: true })),
      }, alt: '', onError: () => {} }) } }), preview)
      return preview
    } }) } }), runs.querySelector('[role="listitem"]')!)
  }, new URL(renderModule!, page.url()).href)
  const host = page.locator('#picture-proof')
  const targets = host.locator('[data-entry="0"], [data-entry="1"], .output-thumbnail-preview')
  await expect(targets).toHaveCount(5)
  const geometry = () => targets.evaluateAll((elements) => elements.map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    const parent = element.closest('.collection-items, .runs-output-thumbnails')!.getBoundingClientRect()
    return { x: x - parent.x, y: y - parent.y, width, height }
  }))
  const before = await geometry()
  expect(before.every(({ width, height }) => width > 0 && height > 0)).toBe(true)
  for (const mode of ['grid', 'list']) {
    const section = host.locator(`[data-mode="${mode}"]`)
    for (const index of [0, 1]) {
      const picture = section.locator(`[data-entry="${index}"] .collection-thumb`)
      await expect(picture).toBeVisible()
      const look = await picture.evaluate((element) => {
        const style = getComputedStyle(element)
        const reference = document.createElement('span')
        reference.style.background = 'var(--dinkster-surface-raised)'
        element.parentElement!.append(reference)
        const expected = getComputedStyle(reference).backgroundColor
        reference.remove()
        return { fill: style.backgroundColor, expected, border: style.borderWidth, icons: element.querySelectorAll('svg').length }
      })
      expect(look.fill).toBe(look.expected)
      expect(look.border).toBe('0px')
      expect(look.icons).toBe(0)
    }
    await expect(section.locator('[data-entry="2"] .asset-entry-fallback svg')).toHaveCount(1)
    await section.locator('[data-entry="11"]').scrollIntoViewIfNeeded()
    await section.locator('[data-entry="1"]').scrollIntoViewIfNeeded()
    await section.locator('.collection-items').evaluate((element) => { element.scrollTop = 0 })
  }
  await expect(host).not.toContainText('Loading image')
  await expect(host.locator('.output-image-pending')).toBeVisible()
  releaseBytes()
  await host.dispatchEvent('release-pictures')
  await expect(targets.locator('img')).toHaveCount(5)
  for (const image of await targets.locator('img').all()) {
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth)).toBe(120)
  }
  await expect(host.locator('.output-image-pending')).toHaveCount(0)
  expect(await geometry()).toEqual(before)
})

test('collection thumbnails retain appended rows and cancel previews outside the viewport', async ({ page, request }) => {
  await page.goto('/')
  const mainModule = await (await request.get('/src/main.tsx')).text()
  const renderModule = mainModule.match(/from "([^"]*solid-js_web[^"]*)"/)?.[1]
  expect(renderModule).toBeDefined()
  await page.addStyleTag({ content: '#thumbnail-proof .collection-items { height:160px;flex:none;overflow:auto } #thumbnail-proof .collection-entry { min-height:100px }' })
  await page.evaluate(async (renderModule) => {
    const { render } = await import(renderModule)
    const module = '/src/CollectionPanel.tsx'
    const { CollectionPanel } = await import(module)
    const imageModule = '/src/CollectionImage.tsx'
    const stringsModule = '/src/product-strings.tsx'
    const { CollectionImage } = await import(imageModule)
    const { AppProductStringsProvider } = await import(stringsModule)
    const host = document.createElement('section')
    host.id = 'thumbnail-proof'
    host.className = 'dinkster-root'
    host.style.cssText = 'position:fixed;inset:80px 24px auto;width:492px;height:400px;z-index:1000'
    host.dataset.started = ''
    host.dataset.cancelled = ''
    document.body.append(host)
    const entries = Array.from({ length: 20 }, (_, index) => ({
      id: String(index), title: `Picture ${index}`,
      thumbRender: (signal: AbortSignal) => new Promise<string>((resolve) => {
        host.dataset.started += `${index},`
        signal.addEventListener('abort', () => { host.dataset.cancelled += `${index},` }, { once: true })
        host.addEventListener('resolve-preview', () => resolve(`data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')}`), { once: true })
      }),
    }))
    const dispose = render(() => AppProductStringsProvider({ get children() { return CollectionPanel({
      sources: [{ id: 'pictures', label: 'Pictures', page: async (req: { cursor?: string }) => req.cursor
        ? { items: entries.slice(10) } : { items: entries.slice(0, 10), cursor: 'more' } }],
      defaultMode: 'list',
    }) } }), host)
    host.addEventListener('dispose-preview', dispose, { once: true })
    host.addEventListener('show-eager-preview', () => {
      const detail = document.createElement('div')
      detail.style.cssText = 'position:fixed;bottom:24px;left:24px;width:100px;height:100px'
      host.append(detail)
      const disposeDetail = render(() => AppProductStringsProvider({ get children() { return CollectionImage({
        entry: { thumbRender: (signal: AbortSignal) => {
          host.dataset.started += 'detail,'
          signal.addEventListener('abort', () => { host.dataset.cancelled += 'detail,' }, { once: true })
          return new Promise(() => {})
        } },
        class: 'detail-preview', alt: 'Selected picture', fallback: 'Preview', loading: 'eager',
      }) } }), detail)
      host.addEventListener('dispose-preview', disposeDetail, { once: true })
    }, { once: true })
  }, new URL(renderModule!, page.url()).href)
  const host = page.locator('#thumbnail-proof')
  const first = host.locator('[data-entry="0"]')
  await expect(host).toHaveAttribute('data-started', /(^|,)0,/)
  await expect(host).not.toHaveAttribute('data-started', /(^|,)9,/)
  await host.getByTestId('collection-more').click()
  await expect(host.locator('[data-entry]')).toHaveCount(20)
  expect((await host.getAttribute('data-started'))!.split(',').filter((id) => id === '0')).toHaveLength(1)
  const last = host.locator('[data-entry="19"]')
  await last.scrollIntoViewIfNeeded()
  await expect(host).toHaveAttribute('data-cancelled', /(^|,)0,/)
  await expect(host).toHaveAttribute('data-started', /(^|,)19,/)
  await host.dispatchEvent('resolve-preview')
  await expect(last.locator('img')).toBeVisible()
  await expect(first.locator('img')).toHaveCount(0)
  await first.scrollIntoViewIfNeeded()
  await expect.poll(async () => (await host.getAttribute('data-started'))!.split(',').filter((id) => id === '0').length).toBe(2)
  await host.dispatchEvent('show-eager-preview')
  await expect(host).toHaveAttribute('data-started', /(^|,)detail,/)
  await host.evaluate((element) => { element.style.display = 'none' })
  await expect(host).toHaveAttribute('data-cancelled', /(^|,)detail,/)
  await host.dispatchEvent('dispose-preview')
  expect((await host.getAttribute('data-cancelled'))!.split(',').filter((id) => id === '0')).toHaveLength(2)
})

test('asset folder paths keep trailing whole folders and disclose the full path at desktop and phone widths', async ({ page, request }, testInfo) => {
  await page.goto('/')
  const mainModule = await (await request.get('/src/main.tsx')).text()
  const renderModule = mainModule.match(/from "([^"]*solid-js_web[^"]*)"/)?.[1]
  expect(renderModule).toBeDefined()
  const paths = [
    '/mnt/renders/campaigns/evening-portraits-from-the-mountain-cabin/portrait.png',
    'C:\\renders\\campaigns\\evening-portraits-from-the-mountain-cabin\\portrait.png',
  ]
  await page.evaluate(async ({ renderModule, paths }) => {
    const { render } = await import(renderModule)
    const module = '/src/FolderPath.tsx'
    const stringsModule = '/src/product-strings.tsx'
    const { FolderPath } = await import(module)
    const { AppProductStringsProvider } = await import(stringsModule)
    const host = document.createElement('section')
    host.id = 'asset-path-proof'
    host.className = 'dinkster-root'
    host.style.cssText = 'position:fixed;top:80px;left:24px;width:min(calc(100% - 48px),492px);z-index:1000'
    document.body.append(host)
    render(() => AppProductStringsProvider({ get children() {
      return paths.map((value) => FolderPath({ value }))
    } }), host)
  }, { renderModule: new URL(renderModule!, page.url()).href, paths })
  await page.evaluate(() => document.fonts.ready)
  const codes = page.locator('#asset-path-proof code')
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const expected = width === 1280 ? [
      '.../campaigns/evening-portraits-from-the-mountain-cabin/portrait.png',
      '...\\campaigns\\evening-portraits-from-the-mountain-cabin\\portrait.png',
    ] : [
      '/mnt/renders/campaigns/.../portrait.png',
      'C:\\renders\\campaigns\\...\\portrait.png',
    ]
    for (const [index, label] of expected.entries()) {
      const code = codes.nth(index)
      await expect(code.locator(':scope > span').last(), `${paths[index]} at ${width}px`).toHaveText(label)
      const trigger = page.locator('#asset-path-proof button[aria-haspopup="dialog"]').nth(index)
      await trigger.click()
      const dialog = page.getByRole('dialog', { name: paths[index]!, exact: true })
      await expect(dialog.locator('code')).toHaveText(paths[index]!)
      await expect(dialog.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
      await dialog.screenshot({ path: testInfo.outputPath(`path-disclosure-${width}-${index}-dark.png`) })
      await page.keyboard.press('Escape')
      await expect(dialog).not.toBeVisible()
      await expect(trigger).toBeFocused()
    }
  }
})

test('navigation help follows keyboard activation and dock switching', async ({ page }) => {
  await page.goto('/')
  const assetsToggle = page.getByTestId('assets-toggle')
  const tooltip = page.getByTestId('app-tooltip')
  await focusByTab(page, assetsToggle)
  await expect(tooltip).toHaveText('Assets\nBrowse assets across mounted sources')
  await page.keyboard.press('Enter')
  await expect(tooltip).toBeHidden()
  await expect(assetsToggle).toHaveAttribute('aria-pressed', 'true')

  await assetsToggle.hover()
  await expect(tooltip).toHaveText('Assets\nBrowse assets across mounted sources')
  await page.getByTestId('library-toggle').click()
  await expect(tooltip).toBeHidden()
  await page.getByTestId('graph-canvas').hover({ position: { x: 8, y: 8 } })
  await page.getByTestId('library-toggle').hover()
  const libraryHelp = 'Library\nBrowse packs, templates, and saved workflows'
  await expect(page.getByTestId('library-toggle')).toHaveAttribute('aria-pressed', 'true')
  await expect(tooltip).toHaveText(libraryHelp)
  await page.getByTestId('library-toggle').click()
  await page.getByTestId('graph-canvas').hover({ position: { x: 8, y: 8 } })
  await page.getByTestId('library-toggle').hover()
  await expect(page.getByTestId('library-toggle')).toHaveAttribute('aria-pressed', 'false')
  await expect(tooltip).toHaveText(libraryHelp)
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()
})
