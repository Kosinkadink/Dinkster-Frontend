import { expect, test, type Locator, type Page, type TestInfo, type WebSocketRoute } from '../visual.js'
import { mockProjectPacks, waitForWorkspaceReady } from './fixtures.js'
import { serveSavedVideo } from './saved-video.js'
import { readFile } from 'node:fs/promises'

async function mockPreviewAssets(page: Page, browserName: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const portrait = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1090; canvas.height = 1938
    const context = canvas.getContext('2d')!
    context.fillStyle = '#32e6c5'; context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = '#ff7468'; context.fillRect(0, 0, canvas.width / 2, canvas.height / 3)
    const image = canvas.toDataURL().split(',')[1]!
    canvas.width = 1444; canvas.height = 1580
    context.fillStyle = '#32e6c5'; context.fillRect(0, 0, canvas.width, canvas.height)
    return { image, poster: canvas.toDataURL().split(',')[1]! }
  })
  const tone = Buffer.alloc(44 + 8000 * 3 * 2)
  tone.write('RIFF'); tone.writeUInt32LE(tone.length - 8, 4); tone.write('WAVEfmt ', 8)
  tone.writeUInt32LE(16, 16); tone.writeUInt16LE(1, 20); tone.writeUInt16LE(1, 22)
  tone.writeUInt32LE(8000, 24); tone.writeUInt32LE(16000, 28); tone.writeUInt16LE(2, 32); tone.writeUInt16LE(16, 34)
  tone.write('data', 36); tone.writeUInt32LE(tone.length - 44, 40)
  for (let offset = 44; offset < tone.length; offset += 2) tone.writeInt16LE(Math.round(Math.sin(offset / 7) * 10000), offset)
  let events: WebSocketRoute | undefined
  await page.routeWebSocket('**/api/events?*', (socket) => { events = socket })
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502 }))
  await page.route('/api/**', (route) => route.fulfill({ status: 503 }))
  await mockProjectPacks(page)
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'assets-preview', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/mounts/locations*', (route) => route.fulfill({ json: { locations: [] } }))
  await page.route(/\/api\/mounts(?:\?|$)/, (route) => route.fulfill({ json: {
    mounts: [{ id: 'input', name: 'Studio', mode: 'read', state: 'ready' },
      { id: 'output', name: 'Outputs', mode: 'readwrite', state: 'ready' }],
    outputMount: 'output', mountChangesAllowed: false,
  } }))
  let notesName = 'notes.txt'
  let videoDigest = 'b'.repeat(64)
  await page.route(/\/api\/mounts\/(?:[^/]+\/)?entries(?:\?|$)/, (route) => route.fulfill({ json: { entries: [
    { name: 'landscape.png', mediaType: 'image/png' },
    { name: 'motion.mp4', mediaType: 'video/mp4', digest: videoDigest },
    { name: 'sound.wav', mediaType: 'audio/wav' },
    { name: notesName, mediaType: 'text/plain' },
    { name: 'missing.png', mediaType: 'image/png' },
    { name: 'portrait.png', mediaType: 'image/png' },
    { name: 'portrait.webm', mediaType: 'video/webm' },
    { name: 'moving.gif', mediaType: 'image/gif', digest: '2'.repeat(64) },
    { name: 'still.gif', mediaType: 'image/gif', digest: '3'.repeat(64) },
  ].map((item, index) => ({ ...item, virtualPath: `mounts/input/${item.name}`,
    digest: `blake3:${item.digest ?? 'abcdef0'[index]!.repeat(64)}`, size: 42000 })) } }))
  const audioResponse = { unavailable: false, hold: false }
  let releaseAudio!: () => void
  let requestedAudio!: () => void
  const audioRequested = new Promise<void>((resolve) => { requestedAudio = resolve })
  const audioGate = new Promise<void>((resolve) => { releaseAudio = resolve })
  await page.route(/\/api\/assets\//, async (route) => {
    const url = new URL(route.request().url())
    const gif = url.pathname.match(/(2{64}|3{64})/u)?.[0]
    if (gif) {
      if (url.pathname.endsWith('/metadata')) return route.fulfill({ json: {
        digest: `blake3:${gif}`, metadata: { facts: { frames: gif.startsWith('2') ? 12 : 1, width: 480, height: 270, fps: 10, duration: 1.2 } },
      } })
      if (url.pathname.endsWith('/thumbnail')) return route.fulfill({ contentType: 'image/png', path: new URL('../fixtures/media-overlay/gif-poster.png', import.meta.url).pathname })
      if (url.pathname.endsWith('/video')) return route.fulfill({ contentType: 'video/mp4', path: new URL('../fixtures/media-overlay/gif-rendition.mp4', import.meta.url).pathname })
      return route.fulfill({ status: 403 })
    }
    if (url.pathname.includes('f'.repeat(64))) return route.fulfill({ contentType: 'image/png', body: Buffer.from(portrait.image, 'base64') })
    if (url.pathname.includes('0'.repeat(64))) {
      if (url.pathname.endsWith('/metadata')) return route.fulfill({ json: {
        digest: `blake3:${'0'.repeat(64)}`, metadata: { facts: { duration: 1, fps: 4, frames: 4, width: 1444, height: 1580 } },
      } })
      if (url.pathname.endsWith('/thumbnail')) return route.fulfill({ contentType: 'image/png', body: Buffer.from(portrait.poster, 'base64') })
      return serveSavedVideo(route, 'video/webm', await readFile(new URL('../fixtures/media-overlay/portrait.webm', import.meta.url)))
    }
    if (url.pathname.includes('e'.repeat(64))) return route.fulfill({ status: 404 })
    if (audioResponse.unavailable && url.pathname.includes('c'.repeat(64))) return route.fulfill({ status: 404 })
    if (url.pathname.endsWith('/metadata')) return route.fulfill({ json: {
      digest: `blake3:${videoDigest}`, metadata: { facts: { duration: 0.5, fps: 24, frames: 12, width: 96, height: 64 } },
    } })
    if (url.pathname.endsWith('/video') && url.searchParams.has('frame')) return route.fulfill({
      contentType: 'image/png', headers: { 'X-Dinkster-Frame-Index': '6', 'X-Dinkster-Frame-Time': '0.25' },
      path: new URL('../fixtures/media-overlay/with_metadata.png', import.meta.url).pathname,
    })
    const original = !url.pathname.endsWith('/thumbnail') && !url.pathname.endsWith('/video')
    const video = url.pathname.includes(videoDigest)
    const audio = url.pathname.includes('c'.repeat(64))
    if (original && audio) {
      if (audioResponse.hold) { requestedAudio(); await audioGate }
      return route.fulfill({ contentType: 'audio/wav', body: tone })
    }
    if (original && url.pathname.includes('d'.repeat(64))) return route.fulfill({ contentType: 'text/plain', body: 'Studio notes\nA second line\n' })
    if (original && video) {
      const file = browserName === 'firefox' ? 'visible-2s.webm' : 'supported-audio-video.mp4'
      return serveSavedVideo(route, browserName === 'firefox' ? 'video/webm' : 'video/mp4',
        await readFile(new URL(`../fixtures/media-overlay/${file}`, import.meta.url)))
    }
    return route.fulfill({ contentType: 'image/png', path: new URL('../fixtures/media-overlay/visible-2s.png', import.meta.url).pathname })
  })
  const refreshLibrary = async (change: 'notes' | 'video') => {
    await expect.poll(() => events !== undefined).toBe(true)
    if (change === 'notes') notesName = 'updated.txt'
    else videoDigest = '1'.repeat(64)
    events!.send(JSON.stringify({ type: 'library_changed', kinds: ['observation'] }))
  }
  return { audioResponse, audioRequested, releaseAudio, refreshLibrary,
    recheckAccess: () => events!.send(JSON.stringify({ type: 'mounts_changed' })) }
}

async function openResizedPreview(page: Page, browserName: string, testInfo: TestInfo) {
  const assets = await mockPreviewAssets(page, browserName)
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 0)
  await page.getByTestId('assets-toggle').click()
  const panel = page.getByTestId('assets-overlay')
  const summary = panel.getByTestId('asset-selection-summary')
  const area = panel.locator('.asset-selection-area')
  const splitter = panel.getByTestId('asset-selection-resize')
  const checkMediaBounds = async (name: string, capture: string) => {
    await panel.getByRole('option', { name, exact: true }).click()
    const media = summary.locator(name.endsWith('.png') ? 'img.asset-preview' : '.video-preview-picture canvas').first()
    await expect(media).toBeVisible()
    await expect.poll(() => media.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const well = element.closest('.video-preview-picture, .asset-selection-media')!.getBoundingClientRect()
      return Math.max(Math.abs(box.width - well.width), Math.abs(box.height - well.height))
    })).toBeLessThan(1)
    const bounds = await media.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const width = element instanceof HTMLImageElement ? element.naturalWidth : (element as HTMLCanvasElement).width
      const height = element instanceof HTMLImageElement ? element.naturalHeight : (element as HTMLCanvasElement).height
      const scale = Math.min(box.width / width, box.height / height)
      return { well: { width: box.width, height: box.height }, natural: { width, height },
        fitted: { width: width * scale, height: height * scale }, fit: getComputedStyle(element).objectFit }
    })
    expect(bounds.natural.width).toBeGreaterThan(0)
    expect(bounds.fit).toBe('contain')
    expect(bounds.fitted.width).toBeLessThanOrEqual(bounds.well.width + 1)
    expect(bounds.fitted.height).toBeLessThanOrEqual(bounds.well.height + 1)
    expect(Math.min(Math.abs(bounds.fitted.width - bounds.well.width), Math.abs(bounds.fitted.height - bounds.well.height))).toBeLessThan(1)
    if (name.startsWith('portrait')) expect(bounds.natural.height).toBeGreaterThan(bounds.natural.width)
    else expect(bounds.natural.width).toBeGreaterThan(bounds.natural.height)
    if (!name.endsWith('.png')) {
      await expect(summary.locator('.asset-video-preview')).toHaveCSS('border-top-width', '0px')
      await expect(summary.locator('.asset-video-preview')).toHaveCSS('border-radius', '0px')
      const available = await summary.locator('.asset-selection-media').boundingBox()
      const controls = await summary.locator('.video-preview-controls').boundingBox()
      expect(Math.abs(bounds.well.height - available!.height)).toBeLessThan(1)
      expect(Math.abs(controls!.y + controls!.height - available!.y - available!.height)).toBeLessThan(1)
      await expect(summary.locator('video')).toHaveCount(0)
    }
    await testInfo.attach(`${capture}-bounds`, { body: JSON.stringify(bounds), contentType: 'application/json' })
    await page.screenshot({ path: testInfo.outputPath(`${capture}-dark.png`) })
    if (!name.endsWith('.png')) {
      await summary.locator('.video-preview-picture').hover()
      await summary.getByRole('button', { name: 'Play video', exact: true }).click()
      const video = summary.locator('video')
      await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth > 0 && !element.paused && element.currentTime > 0)).toBe(true)
      const playing = await video.evaluate((element: HTMLVideoElement) => {
        const box = element.getBoundingClientRect()
        const well = element.closest('.video-preview-picture')!.getBoundingClientRect()
        return { width: box.width, height: box.height, well: { width: well.width, height: well.height },
          natural: { width: element.videoWidth, height: element.videoHeight }, fit: getComputedStyle(element).objectFit }
      })
      expect(Math.abs(playing.width - playing.well.width)).toBeLessThan(1)
      expect(Math.abs(playing.height - playing.well.height)).toBeLessThan(1)
      expect(playing.fit).toBe('contain')
      expect(playing.natural.height > playing.natural.width).toBe(name.startsWith('portrait'))
      await testInfo.attach(`${capture}-playing-bounds`, { body: JSON.stringify(playing), contentType: 'application/json' })
      await page.screenshot({ path: testInfo.outputPath(`${capture}-playing-dark.png`) })
      await summary.getByRole('button', { name: 'Pause video', exact: true }).click()
    }
  }
  await panel.getByRole('option', { name: /motion\.mp4/ }).click()
  await expect(summary).toContainText('motion.mp4')
  await expect(summary.locator('.video-preview-picture canvas')).toBeVisible()
  await expect(splitter).toBeVisible()
  const initialHeight = (await area.boundingBox())!.height
  await page.screenshot({ path: testInfo.outputPath('default-dark.png') })
  const grip = (await splitter.boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 177, { steps: 5 })
  await page.mouse.up()
  const chosenHeight = initialHeight + 177
  const expectHeight = () => expect.poll(async () => (await area.boundingBox())!.height).toBe(chosenHeight)
  await expectHeight()
  return { panel, summary, area, splitter, chosenHeight, expectHeight, checkMediaBounds, ...assets }
}

test('A viewer split takes body drops, survives reload and stays closed on the next blank workflow', async ({ page, browserName }) => {
  await mockPreviewAssets(page, browserName)
  await page.route('/api/library?*', route => route.fulfill({ json: { records: [] } }))
  await page.route('/api/assets/access', route => route.fulfill({ json: {
    assets: (route.request().postDataJSON().digests as string[]).map(digest => ({ digest, status: 'available' })),
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page, 0)
  await page.getByTestId('assets-toggle').click()
  const asset = (name: string) => page.getByTestId('assets-overlay').getByRole('option', { name, exact: true })
  const groups = page.getByTestId('editor-group')
  const left = groups.first()
  const right = groups.nth(1)
  await asset('landscape.png').dragTo(left.locator('.tab-strip'))
  const stage = left.getByRole('tabpanel')
  const box = (await stage.boundingBox())!
  await left.getByRole('tab', { name: 'landscape.png' }).dragTo(stage, {
    targetPosition: { x: box.width - 12, y: box.height / 2 },
  })
  await expect(right.locator('.viewer-name')).toHaveText('landscape.png')
  await left.getByRole('tab').click()
  await asset('portrait.png').dragTo(right.locator('.viewer-stage'))
  await expect(right.locator('.viewer-name')).toHaveText('portrait.png')
  await expect(right).toHaveAttribute('data-focused', 'true')

  await page.reload()
  await expect(right.locator('.tab-select')).toHaveText(['landscape.png', 'portrait.png'])
  await expect(right.locator('.viewer-name')).toHaveText('portrait.png')
  await expect(left).toHaveAttribute('data-focused', 'true')
  await right.getByRole('tab', { name: 'portrait.png' }).click({ button: 'middle' })
  await right.getByRole('tab', { name: 'landscape.png' }).click({ button: 'middle' })
  await expect(groups).toHaveCount(1)
  await left.getByTestId('new-tab').click()
  await page.getByRole('menuitem', { name: 'Blank workflow', exact: true }).click()
  await expect(left.locator('.tab-select')).toHaveText(['Untitled', 'Untitled 2'])
  await expect(groups).toHaveCount(1)

  await left.getByRole('tab', { name: 'Untitled 2' }).click({ button: 'right' })
  await page.locator('[data-item-id="workflow.splitRight"]').click()
  await expect(groups).toHaveCount(2)
  if (!await page.getByTestId('assets-overlay').isVisible()) await page.getByTestId('assets-toggle').click()
  await asset('landscape.png').dragTo(left.locator('.tab-strip'))
  await expect(left.locator('.viewer-name')).toHaveText('landscape.png')
  await page.reload()
  await expect(left.locator('.tab-select')).toHaveText(['Untitled', 'landscape.png'])
  await expect(left.locator('.viewer-name')).toHaveText('landscape.png')
  await expect(right.locator('.tab-select')).toHaveText(['Untitled 2'])
})

test('Asset menus and strip drops open the targeted original and reuse its viewer tab', async ({ page, browserName }, testInfo) => {
  const { panel, summary } = await openResizedPreview(page, browserName, testInfo)
  await page.route('/api/history*', route => route.fulfill({ json: { records: [] } }))
  const uploads: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && /\/assets(?:\?|$|\/media|\/upload)/.test(request.url())) uploads.push(request.url())
  })
  const image = panel.getByRole('option', { name: /landscape\.png/ })
  const video = panel.getByRole('option', { name: /motion\.mp4/ })
  const item = (name: string) => page.getByRole('menuitem', { name, exact: true })
  const modal = page.getByTestId('output-viewer')
  const strip = page.locator('.editor-group > .tab-strip').first()
  await image.click({ button: 'right' })
  await expect(item('Open in viewer')).toBeVisible()
  await page.locator('.editor-group > .tab-strip').first().click({ position: { x: 2, y: 2 } })
  await expect(item('Open in viewer')).toHaveCount(0)
  await image.click({ button: 'right' })
  await expect(item('Open in viewer')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('grid-menu.png') })
  await item('Open in viewer').click()
  await expect(modal.locator('.viewer-name')).toHaveText('landscape.png')
  await modal.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in Dinkster tab' }).click()
  await expect(modal).toHaveCount(0)
  await expect(strip.getByRole('tab', { name: /landscape.png/ })).toHaveCount(1)
  await panel.getByRole('radio', { name: 'List', exact: true }).press('Space')
  const sound = panel.getByRole('option', { name: /sound.wav/ })
  await sound.press('Shift+F10')
  await expect(item('Download')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('list-menu.png') })
  await page.keyboard.press('Escape')
  await expect(sound).toBeFocused()
  await sound.press('ContextMenu')
  const download = page.waitForEvent('download')
  await item('Download').click()
  expect((await download).suggestedFilename()).toBe('sound.wav')
  await video.dragTo(strip)
  await expect(page.locator('.viewer-name')).toHaveText('motion.mp4')
  const player = page.getByTestId('viewer')
  await player.locator('.video-preview-picture').hover()
  await player.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => player.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime > 0)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('video-tab.png') })
  await image.dragTo(strip)
  await expect(page.locator('.viewer-name')).toHaveText('landscape.png')
  await expect(strip.getByRole('tab', { name: /landscape.png/ })).toHaveCount(1)
  await video.click({ button: 'right' })
  await item('Open in Dinkster tab').click()
  await expect(strip.getByRole('tab', { name: /motion.mp4/ })).toHaveCount(1)
  await expect(page.locator('.viewer-name')).toHaveText('motion.mp4')
  await expect(summary).toContainText('motion.mp4')
  expect(uploads).toEqual([])
})

test('GIFs play bounded motion only on demand and report the original resolution across surfaces', async ({ page, browserName }, testInfo) => {
  const reads: string[] = []
  page.on('request', request => { if (/(2{64}|3{64})/.test(request.url())) reads.push(new URL(request.url()).pathname) })
  const { panel, summary } = await openResizedPreview(page, browserName, testInfo)
  await panel.getByRole('option', { name: 'moving.gif' }).click()
  const info = summary.getByRole('button', { name: 'Info', exact: true })
  const more = summary.getByRole('button', { name: 'More', exact: true })
  await expect(summary.locator('.asset-selection-actions button')).toHaveCount(2)
  await expect(summary.getByRole('button', { name: 'Play video' })).toBeVisible()
  expect(reads.every(path => /\/(thumbnail|metadata|locations)$/.test(path)), reads.join(",")).toBe(true)
  await info.click()
  const popup = summary.getByRole('dialog', { name: 'Info' })
  await expect(popup).toContainText('480\u00d7270')
  await expect(popup).toContainText('41 KB')
  await page.screenshot({ path: testInfo.outputPath('gif-info.png') })
  await page.keyboard.press('Escape')
  await expect(info).toBeFocused()
  const previous = reads.slice()
  await info.click()
  await expect(popup).toBeInViewport({ ratio: 1 })
  await summary.locator('h3').click()
  await expect(popup).toHaveCount(0)
  expect(reads).toEqual(previous)
  await summary.locator('.video-preview-picture').hover()
  await summary.getByRole('button', { name: 'Play video' }).click()
  const player = summary.locator('video')
  await expect(player).toBeVisible()
  const frame = () => player.evaluate((video: HTMLVideoElement) => {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')!
    context.drawImage(video, 0, 0, 300, 150)
    return canvas.toDataURL()
  })
  await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
  const first = await frame()
  await expect.poll(frame).not.toBe(first)
  await page.screenshot({ path: testInfo.outputPath('gif-playing.png') })
  await more.click()
  await page.screenshot({ path: testInfo.outputPath('gif-more.png') })
  await page.getByRole('menuitem', { name: 'Open in viewer', exact: true }).click()
  const viewer = page.getByTestId('output-viewer')
  await expect(viewer.getByRole('button', { name: 'Play video' })).toBeVisible()
  await viewer.getByRole('button', { name: 'Info', exact: true }).click()
  await expect(viewer.locator('.asset-rail-details')).toContainText('480\u00d7270')
  await page.screenshot({ path: testInfo.outputPath('gif-viewer.png') })
  await viewer.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in Dinkster tab' }).click()
  await expect(page.locator('.viewer-name')).toHaveText('moving.gif')
  await panel.getByRole('option', { name: 'still.gif' }).click()
  await expect(summary.locator('canvas')).toBeVisible()
  await expect(summary.locator('video, .video-preview-controls')).toHaveCount(0)
  await expect(summary.locator('.asset-selection-quiet-facts')).toContainText('480\u00d7270')
  const checkStill = async (selector: string, capture: string) => {
    const well = page.locator(selector)
    const still = well.locator('canvas')
    await expect(still).toBeVisible()
    const bounds = (await well.boundingBox())!
    const picture = (await still.boundingBox())!
    await page.screenshot({ path: testInfo.outputPath(`still-${capture}.png`), animations: 'disabled' })
    expect(picture.x + picture.width / 2).toBeCloseTo(bounds.x + bounds.width / 2, 0)
    expect(picture.y + picture.height / 2).toBeCloseTo(bounds.y + bounds.height / 2, 0)
    expect(picture.width).toBeGreaterThan(bounds.width / 2)
    await expect(still).toHaveCSS('object-fit', 'contain')
  }
  await checkStill('.asset-selection-media .asset-video-preview', 'sidebar')
  await more.click()
  await page.getByRole('menuitem', { name: 'Open in viewer', exact: true }).click()
  await checkStill('[data-testid="output-viewer"] .viewer-stage', 'modal')
  await viewer.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in Dinkster tab' }).click()
  await expect(page.locator('.viewer-name')).toHaveText('still.gif')
  await checkStill('.viewer-stage', 'tab')
  expect(reads.filter(path => !/\/(thumbnail|metadata|video|locations)$/.test(path))).toEqual([])
  expect(reads.some(path => path.includes('3'.repeat(64)) && path.endsWith('/video'))).toBe(false)
})

test('Open video keeps playback controls inside the enlarged viewport at app zoom', async ({ page, browserName }, testInfo) => {
  const { summary } = await openResizedPreview(page, browserName, testInfo)
  const viewer = page.getByTestId('output-viewer')
  for (const [width, height, zoom] of [[2560, 1080, 1], [390, 844, 1], [1366, 768, 2]] as const) {
    await page.evaluate(z => { document.documentElement.style.zoom = String(z) }, zoom)
    await summary.getByRole('button', { name: 'Info', exact: true }).click()
    await expect(summary.getByRole('dialog')).toBeInViewport({ ratio: 1 })
    if (zoom === 2) await page.screenshot({ path: testInfo.outputPath('info-zoom.png') })
    await page.keyboard.press('Escape')
    await summary.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Open in viewer', exact: true }).click()
    await page.setViewportSize({ width, height })
    await expect(viewer.getByRole('slider', { name: 'Video position', exact: true })).toBeVisible()
    await viewer.locator('.video-preview-picture').hover()
    await expect(viewer.locator('.video-preview-controls')).toHaveCSS('opacity', '1')
    const box = (await viewer.boundingBox())!
    expect(box.width).toBeCloseTo(width * 0.9, 0)
    expect(box.height).toBeCloseTo(height * 0.9, 0)
    for (const control of await viewer.locator('.video-preview-controls button:visible, [role=slider]:visible').all()) {
      await expect(control).toBeInViewport({ ratio: 1 })
    }
    await page.screenshot({ path: testInfo.outputPath(`video-${width}.png`) })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1440, height: 900 })
  }
})

test('asset viewing keeps explicit audio choices across items and reopened surfaces', async ({ page, browserName }, testInfo) => {
  test.setTimeout(120_000)
  const { panel, summary, refreshLibrary } = await openResizedPreview(page, browserName, testInfo)
  await page.route(/\/api\/assets\//, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname)
    if (!['b', '0'].some((digit) => path.includes(digit.repeat(64)))) return route.fallback()
    if (path.endsWith('/metadata')) return route.fulfill({ json: {
      metadata: { facts: { duration: 2, fps: 24, frames: 48, width: 96, height: 64 } },
    } })
    if (!path.endsWith('/thumbnail') && !path.endsWith('/video')) return serveSavedVideo(route, 'video/mp4',
      await readFile(new URL('../fixtures/media-overlay/audible-tone.mp4', import.meta.url)))
    return route.fallback()
  })
  await page.route('/api/history*', (route) => route.fulfill({ json: { records: [] } }))
  page.setDefaultTimeout(10_000)
  const play = async (surface: Locator) => {
    await surface.locator('.video-preview-picture').hover()
    const start = surface.getByRole('button', { name: 'Play video', exact: true })
    if (await start.count()) await start.click()
    await expect.poll(() => surface.locator('video').evaluate((video: HTMLVideoElement) => !video.paused && video.currentTime > 0)).toBe(true)
  }
  const audioState = async (surface: Locator, muted: boolean) => {
    await expect.poll(() => surface.locator('video, audio').evaluate((media: HTMLMediaElement) => ({ muted: media.muted, level: media.volume }))).toEqual({ muted, level: 0.37 })
  }
  const openVolume = async (surface: Locator) => {
    if (await surface.locator('.video-preview-picture').count()) await surface.locator('.video-preview-picture').hover()
    await surface.getByRole('button', { name: 'Volume', exact: true }).click()
  }
  await play(summary)
  await summary.getByRole('button', { name: 'Volume', exact: true }).click()
  const volume = summary.getByRole('slider', { name: 'Volume', exact: true })
  await volume.focus()
  await page.keyboard.press('Home')
  for (let index = 0; index < 37; index++) await page.keyboard.press('ArrowRight')
  await audioState(summary, false)
  await panel.getByRole('option', { name: 'portrait.webm', exact: true }).click()
  await play(summary)
  await audioState(summary, false)
  await openVolume(summary)
  await summary.getByRole('button', { name: 'Mute', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('session-audio-selected-dark.png') })
  for (const name of ['landscape.png', 'motion.mp4']) {
    await panel.getByRole('option', { name, exact: true }).click()
    if (name.endsWith('.png')) continue
    await play(summary)
    await audioState(summary, true)
  }
  await openVolume(summary)
  await expect(summary.getByRole('slider', { name: 'Volume', exact: true })).toHaveAttribute('aria-valuenow', '0')
  await page.screenshot({ path: testInfo.outputPath('session-audio-sidebar-dark.png') })
  await summary.locator('h3').click()
  await summary.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer', exact: true }).click()
  const modal = page.getByTestId('output-viewer')
  await play(modal)
  await audioState(modal, true)
  await openVolume(modal)
  await modal.getByRole('button', { name: 'Unmute', exact: true }).click()
  await audioState(modal, false)
  await page.screenshot({ path: testInfo.outputPath('session-audio-modal-dark.png') })
  await audioState(summary, true)
  await modal.getByRole('button', { name: 'Close', exact: true }).click()
  await refreshLibrary('notes')
  await expect(panel.getByRole('option', { name: /^updated\.txt/ })).toBeVisible()
  await play(summary)
  await audioState(summary, true)
  await summary.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer', exact: true }).click()
  await play(modal)
  await audioState(modal, false)
  await modal.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in Dinkster tab' }).click()
  const tab = page.getByTestId('viewer')
  await expect(tab).toBeVisible()
  await audioState(tab, false)
  await openVolume(tab)
  await tab.getByRole('button', { name: 'Mute', exact: true }).click()
  await audioState(tab, true)
  await page.screenshot({ path: testInfo.outputPath('session-audio-tab-dark.png') })
  await page.getByRole('button', { name: 'Close motion.mp4', exact: true }).click()
  await panel.getByRole('option', { name: 'sound.wav', exact: true }).click()
  await expect.poll(() => summary.locator('audio').evaluate((media: HTMLAudioElement) => media.readyState >= 1)).toBe(true)
  await audioState(summary, true)
  await openVolume(summary)
  await summary.getByRole('button', { name: 'Unmute', exact: true }).click()
  await audioState(summary, false)
  await panel.getByRole('option', { name: 'motion.mp4', exact: true }).click()
  await play(summary)
  await audioState(summary, false)
  await page.getByTestId('assets-toggle').click()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'AssetAudioTest', displayName: 'Asset audio', category: 'test', source: 'v3',
      body: [{ kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' },
        widget: { widgetType: 'ASSET', options: { accept: ['video/*', 'image/*', 'audio/*'] }, default: null } }] }])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'asset-audio', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Audio viewing', nodes: { file: { id: 'file', type: 'AssetAudioTest', values: { file: null } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { file: { position: { x: 100, y: 100 } } } } } },
    }, 'Audio viewing')
    app.dock.setOpen('right', false)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const openPicker = async () => {
    const point = await page.waitForFunction(() => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'file')
      const row = node?.layout.rows.find((row) => row.kind === 'widget')
      if (!node || !row) return undefined
      const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + row.y + row.height / 2 }
    })
    const { x, y } = (await point.jsonValue())!
    await page.mouse.click(x, y)
    const browse = page.getByRole('button', { name: 'Browse', exact: true })
    if (await browse.isVisible()) await browse.click()
    await expect(page.getByTestId('asset-editor')).toBeVisible()
  }
  await openPicker()
  const picker = page.getByTestId('asset-editor')
  for (const name of ['motion.mp4', 'portrait.webm', 'landscape.png', 'motion.mp4']) {
    await picker.getByRole('option', { name, exact: true }).click()
    if (name.endsWith('.png')) continue
    await play(picker)
    await audioState(picker, false)
  }
  await openVolume(picker)
  await picker.getByRole('button', { name: 'Mute', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('session-audio-picker-dark.png') })
  await page.getByTestId('asset-cancel').click()
  await openPicker()
  await picker.getByRole('option', { name: 'motion.mp4', exact: true }).click()
  await play(picker)
  await audioState(picker, true)
  await openVolume(picker)
  await picker.getByRole('button', { name: 'Unmute', exact: true }).click()
  await audioState(picker, false)
  await page.getByTestId('asset-cancel').click()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.file!.values.file)).toBeNull()
})

test('Assets video heading actions use the selected original, including after a frame seek and a selection change', async ({ page, browserName }, testInfo) => {
  const { panel, summary, refreshLibrary, recheckAccess } = await openResizedPreview(page, browserName, testInfo)
  const actions = summary.locator('.asset-selection-actions')
  const viewer = page.getByTestId('output-viewer')
  const original = (name: string) => readFile(new URL(`../fixtures/media-overlay/${name}`, import.meta.url))
  for (const [name, file] of [
    ['motion.mp4', browserName === 'firefox' ? 'visible-2s.webm' : 'supported-audio-video.mp4'],
    ['portrait.webm', 'portrait.webm'],
  ] as const) {
    const option = panel.getByRole('option', { name, exact: true })
    if (await option.getAttribute('aria-selected') !== 'true') await option.click()
    await expect(summary.locator('.video-preview-picture canvas')).toBeVisible()
    if (name === 'motion.mp4') {
      const position = summary.getByRole('slider', { name: 'Video position', exact: true })
      await position.focus()
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')
      await expect(summary).toContainText('Frame 7 / 12')
    }
    const expected = await original(file)
    const downloading = page.waitForEvent('download')
    await actions.getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: 'Download video', exact: true }).click()
    const download = await downloading
    expect(download.suggestedFilename()).toBe(name)
    expect(await readFile((await download.path())!)).toEqual(expected)
    await actions.getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: 'Open in viewer', exact: true }).click()
    await expect(viewer).toBeVisible()
    await expect(viewer.locator('.viewer-name')).toHaveText(name)
    await expect.poll(() => viewer.locator('video').evaluate((video: HTMLVideoElement) => video.readyState >= 1)).toBe(true)
    const bytes = await viewer.locator('video').evaluate(async (video: HTMLVideoElement) =>
      Array.from(new Uint8Array(await (await fetch(video.currentSrc)).arrayBuffer())))
    expect(Buffer.from(bytes)).toEqual(expected)
    await page.screenshot({ path: testInfo.outputPath(`${name}-viewer-dark.png`) })
    await page.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)
    await expect(actions.getByRole('button', { name: 'More', exact: true })).toBeFocused()
  }
  await page.setViewportSize({ width: 900, height: 650 })
  const grip = (await page.getByTestId('dock-resize').boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2 - 120, grip.y + grip.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeLessThan(320)
  await expect(actions).toBeVisible()
  const heading = summary.locator('.asset-section-heading')
  const bounds = await heading.boundingBox()
  const nameBox = (await heading.getByRole('heading').boundingBox())!
  expect(nameBox.x + nameBox.width).toBeLessThanOrEqual((await actions.boundingBox())!.x)
  for (const action of await actions.locator('a, button').all()) {
    const box = (await action.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(bounds!.x)
    expect(box.x + box.width).toBeLessThanOrEqual(bounds!.x + bounds!.width)
    expect(box.y).toBe(bounds!.y + (bounds!.height - box.height) / 2)
  }
  await page.screenshot({ path: testInfo.outputPath('actions-narrow-dark.png') })
  // A slow original read must not finish a download after its selection retires.
  let started!: () => void
  let release!: () => void
  const requested = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/api\/assets\/blake3(?:%3A|:)1{64}$/, async route => {
    started()
    await gate
    await route.fulfill({ contentType: 'video/mp4', body: await original('supported-audio-video.mp4') }).catch(() => {})
  })
  await refreshLibrary('video')
  await panel.getByRole('option', { name: 'motion.mp4', exact: true }).click()
  await expect(summary.getByRole('heading')).toHaveText('motion.mp4')
  const downloads: string[] = []
  page.on('download', download => downloads.push(download.suggestedFilename()))
  await actions.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Download video', exact: true }).click()
  await requested
  const canceled = page.waitForEvent('requestfailed', request => /1{64}$/.test(request.url()))
  await panel.getByRole('option', { name: 'landscape.png', exact: true }).click()
  await expect(summary.getByRole('heading')).toHaveText('landscape.png')
  await canceled
  release()
  await expect(summary.locator('img.asset-preview')).toBeVisible()
  expect(downloads).toEqual([])
  await panel.getByRole('option', { name: 'portrait.webm', exact: true }).click()
  await actions.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer', exact: true }).click()
  await expect(viewer).toBeVisible()
  await page.route('**/api/assets/access', route => route.fulfill({ json: {
    assets: (route.request().postDataJSON().digests as string[]).map(digest => ({ digest, status: 'denied' })),
  } }))
  recheckAccess()
  await expect(actions.getByRole('button', { name: 'More' })).toHaveCount(0)
  await expect(viewer).toHaveCount(0)
})

test('Assets preview shows only shared original dimensions before Play without waiting for facts to show its poster', async ({ page, browserName }, testInfo) => {
  const { panel, summary, refreshLibrary } = await openResizedPreview(page, browserName, testInfo)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const metadataRequests: string[] = []
  await page.route(/\/api\/assets\/.*\/metadata/, async route => {
    metadataRequests.push(route.request().headers()['prefer'] ?? '')
    await gate
    await route.fulfill({ json: { digest: `blake3:${'1'.repeat(64)}`, metadata: {
      previewOnly: true, facts: { width: 1920, height: 1080 },
    } } })
  })
  await refreshLibrary('video')
  await expect.poll(() => metadataRequests.length).toBe(1)
  expect(metadataRequests).toEqual(['video-preview'])
  await expect(summary.getByRole('button', { name: 'Play video', exact: true })).toBeVisible()
  await expect(summary.locator('video')).toHaveCount(0)
  await expect(summary.locator('.asset-selection-quiet-facts')).toHaveText('41 KB')
  release()
  await expect(summary.locator('.asset-selection-quiet-facts')).toHaveText('1920\u00d71080, 41 KB')
  await summary.locator('.video-preview-picture').hover()
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(96)
  await expect(summary.locator('.asset-selection-quiet-facts')).toHaveText('1920\u00d71080, 41 KB')
  // Missing original height must never use the portrait poster or decoded video dimensions.
  await page.route(/\/api\/assets\/.*\/metadata/, route => route.fulfill({ json: {
    digest: `blake3:${'0'.repeat(64)}`, metadata: { previewOnly: true, facts: { width: 1444 } },
  } }))
  await panel.getByRole('option', { name: 'portrait.webm', exact: true }).click()
  await expect(summary.getByRole('button', { name: 'Play video', exact: true })).toBeVisible()
  await expect(summary.locator('.asset-selection-quiet-facts')).toHaveText('41 KB')
  await summary.locator('.video-preview-picture').hover()
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await expect(summary.locator('.asset-selection-quiet-facts')).toHaveText('41 KB')
})

test('Assets preview keeps its resized height across media, pending requests and failures without autoplay', async ({ page, browserName }, testInfo) => {
  const { panel, summary, area, chosenHeight, expectHeight, checkMediaBounds,
    audioResponse, audioRequested, releaseAudio, refreshLibrary } = await openResizedPreview(page, browserName, testInfo)
  for (const name of ['portrait.png', 'landscape.png', 'portrait.webm', 'motion.mp4']) await checkMediaBounds(name, `resized-${name}`)
  await panel.getByRole('option', { name: 'portrait.png', exact: true }).click()
  await panel.getByRole('option', { name: 'motion.mp4', exact: true }).click()
  // Observe every layout change, including those between two awaited states.
  await area.evaluate((element) => {
    const heights: number[] = []
    const observer = new ResizeObserver(() => heights.push(element.getBoundingClientRect().height))
    observer.observe(element)
    Object.assign(window, { previewHeights: heights, previewObserver: observer })
  })
  await expect(summary.getByRole('button', { name: 'Play video', exact: true })).toBeVisible()
  await expect(summary.locator('video')).toHaveCount(0)
  const position = summary.getByRole('slider', { name: 'Video position', exact: true })
  await expect(position).toHaveAttribute('aria-valuemax', '0.5')
  await expect(position).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('video-dark.png') })
  await position.focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await expect(position).toHaveAttribute('aria-valuenow', '0.25')
  await expect(summary).toContainText('Frame 7 / 12')
  await expect(summary.locator('video')).toHaveJSProperty('currentTime', 0.25)
  await expect(summary.locator('video')).toHaveJSProperty('paused', true)
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => !video.paused && video.currentTime > 0)).toBe(true)
  const oldVideo = await summary.locator('video').elementHandle()
  audioResponse.hold = true
  await panel.getByRole('option', { name: /sound\.wav/ }).click()
  await audioRequested
  await expect.poll(() => oldVideo!.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true)
  await expect(summary).toContainText('Loading audio')
  await expectHeight()
  await page.screenshot({ path: testInfo.outputPath('loading-dark.png') })
  for (const name of [/motion\.mp4/, /landscape\.png/, /sound\.wav/, /landscape\.png/]) {
    await panel.getByRole('option', { name }).click()
    await expectHeight()
  }
  audioResponse.hold = false
  releaseAudio()
  await expect(summary.locator('img.asset-preview')).toBeVisible()
  await expect(summary.locator('audio, video')).toHaveCount(0)
  await panel.getByRole('option', { name: /sound\.wav/ }).click()
  const audio = summary.locator('audio')
  await expect.poll(() => audio.evaluate((audio: HTMLAudioElement) => audio.readyState >= 1 && audio.paused && audio.currentTime === 0)).toBe(true)
  await expect(summary.locator('.dinkster-audio-waveform')).not.toHaveAttribute('data-empty')
  await page.screenshot({ path: testInfo.outputPath('audio-dark.png') })
  await summary.getByRole('button', { name: 'Play audio', exact: true }).click()
  await expect.poll(() => audio.evaluate((audio: HTMLAudioElement) => !audio.paused && audio.currentTime > 0)).toBe(true)
  const oldAudio = await audio.elementHandle()
  await panel.getByRole('option', { name: /landscape\.png/ }).click()
  await expect.poll(() => oldAudio!.evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(true)
  await expect(summary.locator('img.asset-preview')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('image-dark.png') })
  await panel.getByRole('option', { name: /missing\.png/ }).click()
  await expect(summary.getByTestId('asset-image-fallback')).toBeVisible()
  await expect(summary.getByText('missing.png', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('unavailable-dark.png') })
  await panel.getByRole('option', { name: /notes\.txt/ }).click()
  await expect(summary.locator('img, video, audio')).toHaveCount(0)
  await expect(summary.getByText('notes.txt', { exact: true })).toBeVisible()
  await expectHeight()
  await page.screenshot({ path: testInfo.outputPath('non-media-dark.png') })
  const heights = await page.evaluate(() => {
    const state = window as unknown as { previewHeights: number[]; previewObserver: ResizeObserver }
    state.previewObserver.disconnect()
    return state.previewHeights
  })
  expect([...new Set(heights)]).toEqual([chosenHeight])
  await panel.getByRole('option', { name: /motion\.mp4/ }).click()
  await summary.locator('.video-preview-picture').hover()
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => !video.paused)).toBe(true)
  const closingVideo = await summary.locator('video').elementHandle()
  await refreshLibrary('notes')
  await expect(panel.getByRole('option', { name: /updated\.txt/ })).toBeVisible()
  expect(await closingVideo!.evaluate((video: HTMLVideoElement) => video.isConnected && !video.paused)).toBe(true)
  await refreshLibrary('video')
  await expect.poll(() => closingVideo!.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true)
  await expect(summary.locator('video')).toHaveCount(0)
  await expect(summary.locator('.video-preview-picture canvas')).toBeVisible()
  await summary.locator('.video-preview-picture').hover()
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => !video.paused)).toBe(true)
  const departingVideo = await summary.locator('video').elementHandle()
  await page.getByTestId('assets-toggle').click()
  await expect.poll(() => departingVideo!.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true)
  await page.getByTestId('assets-toggle').click()
  for (const place of ['Studio', 'Outputs']) {
    await panel.locator('.asset-place .dinkster-menu-trigger').click()
    await page.getByRole('menuitemradio', { name: place, exact: true }).click()
    await panel.getByRole('option', { name: /motion\.mp4/ }).click()
    await expect(summary.locator('.video-preview-picture canvas')).toBeVisible()
    await expect(summary.locator('video')).toHaveCount(0)
  }
})

test('Assets preview fits short panels and restores resized and minimum heights on reload', async ({ page, browserName }, testInfo) => {
  const { panel, summary, area, splitter, chosenHeight, expectHeight, checkMediaBounds, audioResponse } =
    await openResizedPreview(page, browserName, testInfo)
  await page.setViewportSize({ width: 900, height: 650 })
  await expect.poll(async () => (await area.boundingBox())!.height).toBeLessThan(chosenHeight)
  for (const name of ['portrait.png', 'landscape.png', 'portrait.webm', 'motion.mp4']) await checkMediaBounds(name, `short-${name}`)
  await page.screenshot({ path: testInfo.outputPath('video-narrow-dark.png') })
  await expect(panel.getByRole('listbox')).toBeVisible()
  const bounds = await panel.boundingBox()
  const summaryBounds = await summary.boundingBox()
  const controls = await summary.locator('.media-player-row').boundingBox()
  expect(controls!.x + controls!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width)
  expect(controls!.y + controls!.height).toBeLessThanOrEqual(summaryBounds!.y + summaryBounds!.height)
  await expect(summary.getByRole('heading', { name: 'motion.mp4', exact: true })).toBeVisible()
  await summary.getByRole('button', { name: 'Info', exact: true }).click()
  await expect(summary.getByRole('dialog')).toBeVisible()
  await expect(summary.getByRole('dialog')).toContainText('MP4 video')
  await expect(summary.getByRole('dialog')).toContainText('mounts/input/motion.mp4')
  await page.screenshot({ path: testInfo.outputPath('details-dark.png') })
  await page.keyboard.press('Escape')
  audioResponse.unavailable = true
  await panel.getByRole('option', { name: /sound\.wav/ }).click()
  await expect(summary.getByText('Audio unavailable', { exact: true })).toBeVisible()
  await expect(summary.locator('audio')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('audio-unavailable-dark.png') })
  await page.setViewportSize({ width: 1440, height: 900 })
  await expectHeight()
  await page.reload()
  await waitForWorkspaceReady(page, 0)
  if (!await panel.isVisible()) await page.getByTestId('assets-toggle').click()
  await panel.getByRole('option', { name: /landscape\.png/ }).click()
  await expect(summary.locator('img.asset-preview')).toBeVisible()
  await expectHeight()
  await page.screenshot({ path: testInfo.outputPath('reloaded-dark.png') })
  await splitter.focus()
  await page.keyboard.press('ArrowDown')
  await expect.poll(async () => (await area.boundingBox())!.height).toBe(chosenHeight - 16)
  await page.setViewportSize({ width: 900, height: 400 })
  await expect.poll(async () => (await area.boundingBox())!.height).toBeLessThan(180)
  await splitter.focus()
  await page.keyboard.press('Home')
  await page.screenshot({ path: testInfo.outputPath('cramped-dark.png') })
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(async () => (await area.boundingBox())!.height).toBe(chosenHeight - 16)
  const dockGrip = (await page.getByTestId('dock-resize').boundingBox())!
  const areaWidth = (await area.boundingBox())!.width
  await page.mouse.move(dockGrip.x + dockGrip.width / 2, dockGrip.y + dockGrip.height / 2)
  await page.mouse.down()
  await page.mouse.move(dockGrip.x + dockGrip.width / 2 + 746 - areaWidth, dockGrip.y + dockGrip.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await area.boundingBox())!.width).toBe(746)
  const minimumGrip = (await splitter.boundingBox())!
  const shrink = (await area.boundingBox())!.height - 180
  await page.mouse.move(minimumGrip.x + minimumGrip.width / 2, minimumGrip.y + minimumGrip.height / 2)
  await page.mouse.down()
  await page.mouse.move(minimumGrip.x + minimumGrip.width / 2, minimumGrip.y + minimumGrip.height / 2 + shrink, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await area.boundingBox())!.height).toBe(180)
  const checkDetailsFits = async (name: string, capture: string) => {
    await checkMediaBounds(name, capture)
    const details = summary.getByRole('button', { name: 'Info', exact: true })
    await expect.poll(() => details.evaluate((element) => {
      const parent = element.closest('.asset-selection-summary')!
      return element.getBoundingClientRect().bottom - (parent.getBoundingClientRect().bottom - parseFloat(getComputedStyle(parent).paddingBottom))
    })).toBeLessThanOrEqual(0)
    expect(await summary.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0)
    await page.screenshot({ path: testInfo.outputPath(`${capture}-dark.png`) })
    await details.click()
    const lastFact = summary.locator('[role=dialog] dd').last()
    await lastFact.scrollIntoViewIfNeeded()
    const fact = (await lastFact.boundingBox())!
    expect(fact.y + fact.height).toBeLessThanOrEqual(page.viewportSize()!.height)
    await details.scrollIntoViewIfNeeded()
    await details.click()
    await expect(summary.getByRole('dialog')).toHaveCount(0)
  }
  for (const name of ['portrait.png', 'landscape.png', 'portrait.webm', 'motion.mp4']) await checkDetailsFits(name, `minimum-${name}`)
  await page.reload()
  await waitForWorkspaceReady(page, 0)
  if (!await panel.isVisible()) await page.getByTestId('assets-toggle').click()
  await checkDetailsFits('portrait.png', 'minimum-reloaded')
  await expect.poll(async () => (await area.boundingBox())!.height).toBe(180)
})
