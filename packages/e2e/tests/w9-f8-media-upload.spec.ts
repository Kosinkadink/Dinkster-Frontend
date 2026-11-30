import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

const PROOF = '/tmp/asset-widget-presentation-proof'
const digest = `blake3:${'a'.repeat(64)}`
const videoDigest = `blake3:${'d'.repeat(64)}`
const videoBytes = readFileSync(resolve(import.meta.dirname, '../fixtures/media-overlay/visible-2s.webm'))
const canonicalA = {
  digest,
  name: 'canonical-a.png',
  size: 999,
  mediaType: 'image/png',
  virtualPath: '',
}
const canonicalB = {
  ...canonicalA,
  digest: `blake3:${'b'.repeat(64)}`,
  name: 'canonical-b.png',
}
const canonicalC = {
  ...canonicalA,
  digest: `blake3:${'c'.repeat(64)}`,
  name: 'canonical-c.png',
  virtualPath: 'mounts/plates/scene-17/canonical-c.png',
}
const canonicalVideo = {
  digest: videoDigest,
  name: 'canonical-video.webm',
  size: videoBytes.byteLength,
  mediaType: 'video/webm',
  virtualPath: '',
}

async function openAsset(page: Page, nodeId = 'source', inputId = 'files'): Promise<void> {
  const point = await page.evaluate(({ nodeId, inputId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + row.y + row.height / 2 }
  }, { nodeId, inputId })
  await page.mouse.click(point.x, point.y)
  await expect(page.getByTestId('asset-editor')).toBeVisible()
}

test('source media upload adopts canonical refs and preserves list and cancel semantics', async ({ page }, testInfo) => {
  await mkdir(PROOF, { recursive: true })
  await page.setViewportSize({ width: 1600, height: 950 })
  const uploads: { url: string; bytes: Buffer; contentType: string | undefined }[] = []
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'none' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    dinkster: { version: 'wire22-proof', schemaWire: 2 },
    nodes: { SourceUpload: {
      schemaVersion: 2,
      nodeType: 'SourceUpload',
      displayName: 'Source Upload',
      body: [{
        kind: 'input',
        id: 'files',
        required: true,
        type: { kind: 'list', element: { kind: 'concrete', types: ['ASSET'] } },
        widget: { type: 'ASSET', accept: ['image/*'], kind: 'media/image', allowUpload: true },
        sourceFilename: { kind: 'media/image', category: 'input' },
      }],
    }, SourceScalar: {
      schemaVersion: 2,
      nodeType: 'SourceScalar',
      displayName: 'Source Scalar',
      body: [{
        kind: 'input', id: 'file', required: true,
        type: { kind: 'concrete', types: ['ASSET'] },
        widget: { type: 'ASSET', accept: ['image/*'], kind: 'media/image', allowUpload: true },
        sourceFilename: { kind: 'media/image', category: 'input' },
      }],
    }, SourceVideo: {
      schemaVersion: 2,
      nodeType: 'SourceVideo',
      displayName: 'Source Video',
      body: [{
        kind: 'input', id: 'video', required: true,
        type: { kind: 'concrete', types: ['ASSET'] },
        widget: { type: 'ASSET', accept: ['video/*'], kind: 'media/video', allowUpload: true },
        sourceFilename: { kind: 'media/video', category: 'input' },
      }],
    } },
  } }))
  await page.route('/api/diagnostics', (route) => route.fulfill({ json: {} }))
  const plates = { id: 'plates', mode: 'readwrite', state: 'ready', path: '/studio/plates' }
  await page.route('/api/mounts*', (route) => route.fulfill({ json: { mounts: [plates], mountChangesAllowed: false } }))
  await page.route('/api/mounts/locations', (route) => route.fulfill({ json: { mounts: [plates], activeMounts: [plates] } }))
  await page.route('/api/mounts/locations?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    expect(query.get('scope')).toBe('local')
    expect(query.get('project')).toBe('default')
    const path = query.get('digest') === canonicalC.digest ? '/studio/plates/scene-17/canonical-c.png' : '/studio/vault/verified-file'
    return route.fulfill({ json: { locations: [{ path }] } })
  })
  await page.route('/api/assets/media*', async (route) => {
    uploads.push({
      url: route.request().url(),
      bytes: route.request().postDataBuffer() ?? Buffer.alloc(0),
      contentType: route.request().headers()['content-type'],
    })
    const name = new URL(route.request().url()).searchParams.get('name')
    if (name === 'slow.png') await new Promise((resolve) => setTimeout(resolve, 1_000))
    const kind = new URL(route.request().url()).searchParams.get('kind')
    await route.fulfill({ status: 201, json: kind === 'media/video'
      ? { asset: canonicalVideo, kind }
      : {
          asset: name === 'b.png' ? canonicalB : name === 'c.png' ? canonicalC : canonicalA,
          kind: 'media/image',
        } })
  })
  await page.route('/api/assets/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/assets/media') {
      await route.fallback()
      return
    }
    if (route.request().method() === 'GET' && path.includes(encodeURIComponent(videoDigest))) {
      await route.fulfill({ status: 200, contentType: 'video/webm', body: videoBytes })
      return
    }
    if (route.request().method() === 'GET' && path.includes(encodeURIComponent(canonicalC.digest))) {
      await route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from([0, 1, 2, 3]) })
      return
    }
    await route.fulfill({ status: 404 })
  })

  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size)).toBe(3)
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'wire22-source', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        source: { id: 'source', type: 'SourceUpload', values: { files: [] } },
        scalar: { id: 'scalar', type: 'SourceScalar', values: {} },
        video: { id: 'video', type: 'SourceVideo', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 120, y: 100 } },
        scalar: { position: { x: 500, y: 100 } },
        video: { position: { x: 800, y: 100 } },
      } } } },
    }, 'Source Upload')
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.renderer !== undefined)).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  await page.evaluate(() => {
    let calls = 0
    const desktopWindow = window as unknown as { dinksterDesktop: unknown }
    desktopWindow.dinksterDesktop = {
      fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: true }),
      revealFile: async (url: string, identity: unknown) => {
        localStorage.setItem('reveal-request', JSON.stringify({ url, identity }))
        if (++calls > 1) throw new Error('Exact asset authorization changed')
        return { mode: 'selected' }
      },
    }
  })
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await openAsset(page)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)

  const trigger = page.getByTestId('asset-upload-trigger')
  await page.getByTestId('asset-editor').getByRole('button', { name: 'cancel' }).focus()
  for (let press = 0; press < 30 && !(await trigger.evaluate((element) => element === document.activeElement)); press++) {
    await page.keyboard.press('Tab')
  }
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS('outline-style', 'solid')
  const bytesA = Buffer.from([137, 80, 78, 71])
  const bytesB = Buffer.from([137, 80, 78, 72])
  await page.getByTestId('asset-editor').locator('input[type=file]').setInputFiles([
    { name: '../unsafe/a.png', mimeType: 'image/png', buffer: bytesA },
    { name: '../unsafe/b.png', mimeType: 'image/png', buffer: bytesB },
    { name: '../unsafe/a.png', mimeType: 'image/png', buffer: bytesA },
  ])
  await expect.poll(() => uploads.length).toBe(3)
  expect(uploads.map((item) => [...item.bytes])).toEqual([
    [137, 80, 78, 71], [137, 80, 78, 72], [137, 80, 78, 71],
  ])
  expect(uploads.map((item) => item.contentType)).toEqual(['image/png', 'image/png', 'image/png'])
  for (const [index, upload] of uploads.entries()) {
    const url = new URL(upload.url)
    expect(url.pathname).toBe('/api/assets/media')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      scope: 'local', project: 'default', kind: 'media/image', name: index === 1 ? 'b.png' : 'a.png',
    })
  }
  await expect(page.getByTestId('asset-chip')).toHaveCount(3)
  await page.getByTestId('asset-chip').nth(1).getByRole('button').click()
  await expect(page.getByTestId('asset-chip')).toHaveCount(2)
  await page.screenshot({ path: `${PROOF}/multi-selection-1600x950.png`, fullPage: true })
  await page.getByTestId('asset-apply').click()
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.source!.values.files)).toEqual([canonicalA, canonicalA])

  const committedRevision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await openAsset(page)
  await page.getByTestId('asset-editor').getByTestId('asset-selection-remove').click()
  await page.getByTestId('asset-editor').getByRole('button', { name: 'cancel' }).click()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(committedRevision)
  expect(await page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.source!.values.files)).toEqual([canonicalA, canonicalA])

  await openAsset(page, 'scalar', 'file')
  await page.getByTestId('upload-destination-mount').click()
  await page.getByRole('option').filter({ hasText: 'plates - /studio/plates' }).click()
  await page.getByTestId('upload-destination-folder').fill('scene-17')
  await page.getByTestId('upload-destination-remember').click()
  await page.getByTestId('asset-editor').locator('input[type=file]').setInputFiles({
    name: 'c.png', mimeType: 'image/png', buffer: bytesA,
  })
  // The finished upload stages the canonical ref; Apply commits it.
  await expect(page.getByTestId('asset-selection-summary')).toContainText('c.png')
  expect(Object.fromEntries(new URL(uploads.at(-1)!.url).searchParams)).toEqual({
    scope: 'local', project: 'default', kind: 'media/image', name: 'c.png', mount: 'plates', folder: 'scene-17',
  })
  await expect(page.getByText('mounts/plates/scene-17/canonical-c.png', { exact: false })).toBeVisible()
  const location = page.getByTestId('asset-file-location')
  await expect(location.getByText('/studio/plates/scene-17/canonical-c.png', { exact: true })).toBeVisible()
  await location.getByRole('button', { name: 'Show file on this computer' }).click()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('reveal-request')!))).toEqual({
    url: new URL('/', page.url()).href, identity: { digest: canonicalC.digest, scope: 'local', project: 'default' },
  })
  await page.getByTestId('asset-editor').screenshot({ path: testInfo.outputPath('exact-reveal-ready.png') })
  await location.getByRole('button', { name: 'Show file on this computer' }).click()
  await expect(location).toContainText('Exact asset authorization changed')
  await expect(location.getByRole('button', { name: 'Copy server path' })).toBeEnabled()
  await page.getByTestId('asset-editor').screenshot({ path: testInfo.outputPath('exact-reveal-error.png') })
  await page.getByTestId('asset-apply').click()
  await expect(page.getByTestId('asset-editor')).toBeHidden()
  expect(await page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.scalar!.values.file)).toEqual(canonicalC)

  const scalarRevision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await page.evaluate(() => {
    const desktopWindow = window as unknown as { dinksterDesktop: unknown }
    desktopWindow.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: false }) }
  })
  await openAsset(page, 'scalar', 'file')
  await expect(page.getByTestId('asset-file-location').getByRole('button', { name: 'Copy server path' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show file on this computer' })).toHaveCount(0)
  await page.getByTestId('asset-editor').screenshot({ path: testInfo.outputPath('exact-reveal-fallback.png') })
  await expect(page.getByTestId('upload-destination-folder')).toHaveValue('scene-17')
  await page.getByTestId('upload-destination-folder').fill('cancelled-draft')
  await page.getByTestId('asset-editor').locator('input[type=file]').setInputFiles({
    name: 'slow.png', mimeType: 'image/png', buffer: bytesA,
  })
  await expect.poll(() => uploads.some((upload) => new URL(upload.url).searchParams.get('name') === 'slow.png')).toBe(true)
  const uploadingEditor = page.getByTestId('asset-editor')
  await expect(uploadingEditor.getByText('Uploading files...', { exact: true })).toBeVisible()
  await expect(uploadingEditor.getByTestId('asset-upload-trigger')).toBeDisabled()
  await expect(uploadingEditor.getByTestId('asset-selection-remove')).toBeDisabled()
  await expect(uploadingEditor.getByRole('button', { name: 'Cancel' })).toBeEnabled()
  await page.screenshot({ path: `${PROOF}/uploading-1600x950.png`, fullPage: true })
  await page.getByTestId('asset-editor').getByRole('button', { name: 'cancel' }).click()
  await expect(page.getByTestId('asset-editor')).toBeHidden()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(scalarRevision)
  expect(await page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.scalar!.values.file)).toEqual(canonicalC)

  await openAsset(page, 'video', 'video')
  await expect(page.getByTestId('upload-destination-folder')).toHaveValue('scene-17')
  const uploadCount = uploads.length
  const videoInput = page.getByTestId('asset-editor').locator('input[type=file]')
  await videoInput.setInputFiles({ name: 'wrong.png', mimeType: 'image/png', buffer: bytesA })
  await expect(page.getByTestId('asset-editor').getByTestId('asset-error')).toContainText('Unsupported file type: image/png')
  expect(uploads).toHaveLength(uploadCount)
  await page.screenshot({ path: `${PROOF}/validation-error-1600x950.png`, fullPage: true })

  await videoInput.setInputFiles(resolve(import.meta.dirname, '../fixtures/media-overlay/visible-2s.webm'))
  // The finished upload stages the canonical ref returned by the backend, not the local file name.
  await expect(page.getByTestId('asset-selection-summary')).toContainText('canonical-video.webm')
  await page.getByTestId('asset-apply').click()
  await expect(page.getByTestId('asset-editor')).toBeHidden()
  expect(uploads).toHaveLength(uploadCount + 1)
  const videoUpload = uploads.at(-1)!
  expect(videoUpload.bytes.equals(videoBytes)).toBe(true)
  expect(videoUpload.contentType).toBe('video/webm')
  expect(Object.fromEntries(new URL(videoUpload.url).searchParams)).toEqual({
    scope: 'local', project: 'default', kind: 'media/video', name: 'visible-2s.webm', mount: 'plates', folder: 'scene-17',
  })
  expect(await page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.video!.values.video)).toEqual(canonicalVideo)

  await openAsset(page, 'video', 'video')
  const preview = page.getByTestId('asset-video-preview')
  const video = preview.locator('video')
  await expect(video).toBeVisible()
  await expect(video).toHaveAttribute('preload', 'metadata')
  expect(await video.evaluate((element: HTMLVideoElement) => element.controls)).toBe(false)
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.duration)).toBeGreaterThan(0)
  await preview.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect(preview.getByRole('button', { name: 'Pause video', exact: true })).toBeVisible()
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0)
  await preview.getByRole('button', { name: 'Pause video', exact: true }).click()
  expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true)
  const controlsProof = testInfo.outputPath('selected-video-controls.png')
  await page.getByTestId('asset-editor').screenshot({ path: controlsProof, animations: 'disabled' })
  await testInfo.attach('selected video controls', { path: controlsProof, contentType: 'image/png' })
  await video.dispatchEvent('error')
  const fallback = page.getByTestId('asset-video-fallback')
  await expect(fallback).toContainText('Video preview unavailable.')
  const videoDownload = fallback.getByRole('link', { name: 'Download video' })
  await expect(videoDownload).toHaveAttribute('href', /^blob:/)
  await expect(videoDownload).toHaveAttribute('download', canonicalVideo.name)
  expect(await videoDownload.evaluate(async (element: HTMLAnchorElement) =>
    Array.from(new Uint8Array(await (await fetch(element.href)).arrayBuffer())))).toEqual(Array.from(videoBytes))
  await page.screenshot({ path: `${PROOF}/video-fallback-1600x950.png`, fullPage: true })

  await page.getByTestId('asset-editor').getByRole('button', { name: 'cancel' }).click()
  await openAsset(page, 'scalar', 'file')
  const imageFallback = page.getByTestId('asset-image-fallback')
  await expect(imageFallback).toContainText('Image preview unavailable.')
  const imageDownload = imageFallback.getByRole('link', { name: 'Download image' })
  await expect(imageDownload).toHaveAttribute('href', /^blob:/)
  await expect(imageDownload).toHaveAttribute('download', canonicalC.name)
  await page.screenshot({ path: `${PROOF}/image-fallback-1600x950.png`, fullPage: true })
})
