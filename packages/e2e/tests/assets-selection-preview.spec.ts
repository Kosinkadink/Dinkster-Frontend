import { expect, test } from '../visual.js'
import { mockProjectPacks, waitForWorkspaceReady } from './fixtures.js'

test('Assets preview keeps its resized height across media, pending requests, failures and reload without autoplay', async ({ page }, testInfo) => {
  const tone = Buffer.alloc(44 + 8000 * 3 * 2)
  tone.write('RIFF'); tone.writeUInt32LE(tone.length - 8, 4); tone.write('WAVEfmt ', 8)
  tone.writeUInt32LE(16, 16); tone.writeUInt16LE(1, 20); tone.writeUInt16LE(1, 22)
  tone.writeUInt32LE(8000, 24); tone.writeUInt32LE(16000, 28); tone.writeUInt16LE(2, 32); tone.writeUInt16LE(16, 34)
  tone.write('data', 36); tone.writeUInt32LE(tone.length - 44, 40)
  for (let offset = 44; offset < tone.length; offset += 2) tone.writeInt16LE(Math.round(Math.sin(offset / 7) * 10000), offset)
  await page.routeWebSocket('**/api/events?*', () => {})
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
  await page.route(/\/api\/mounts\/(?:[^/]+\/)?entries(?:\?|$)/, (route) => route.fulfill({ json: { entries: [
    { name: 'landscape.png', mediaType: 'image/png' },
    { name: 'motion.mp4', mediaType: 'video/mp4' },
    { name: 'sound.wav', mediaType: 'audio/wav' },
    { name: 'notes.txt', mediaType: 'text/plain' },
    { name: 'missing.png', mediaType: 'image/png' },
  ].map((item, index) => ({ ...item, virtualPath: `mounts/input/${item.name}`,
    digest: `blake3:${'abcde'[index]!.repeat(64)}`, size: 42000 })) } }))
  let unavailableAudio = false
  let holdAudio = false
  let releaseAudio!: () => void
  let requestedAudio!: () => void
  const audioRequested = new Promise<void>((resolve) => { requestedAudio = resolve })
  const audioGate = new Promise<void>((resolve) => { releaseAudio = resolve })
  let mediaRequests = 0
  await page.route(/\/api\/assets\//, async (route) => {
    mediaRequests++
    const url = new URL(route.request().url())
    if (url.pathname.includes('e'.repeat(64))) return route.fulfill({ status: 404 })
    if (unavailableAudio && url.pathname.includes('c'.repeat(64))) return route.fulfill({ status: 404 })
    if (url.pathname.endsWith('/metadata')) return route.fulfill({ json: {
      digest: `blake3:${'b'.repeat(64)}`, metadata: { facts: { duration: 0.5, fps: 24, frames: 12, width: 96, height: 64 } },
    } })
    if (url.pathname.endsWith('/video') && url.searchParams.has('frame')) return route.fulfill({
      contentType: 'image/png', headers: { 'X-Dinkster-Frame-Index': '6', 'X-Dinkster-Frame-Time': '0.25' },
      path: new URL('../fixtures/media-overlay/with_metadata.png', import.meta.url).pathname,
    })
    const original = !url.pathname.endsWith('/thumbnail') && !url.pathname.endsWith('/video')
    const video = url.pathname.includes('b'.repeat(64))
    const audio = url.pathname.includes('c'.repeat(64))
    if (original && audio) {
      if (holdAudio) { requestedAudio(); await audioGate }
      return route.fulfill({ contentType: 'audio/wav', body: tone })
    }
    if (original && url.pathname.includes('d'.repeat(64))) return route.fulfill({ contentType: 'text/plain', body: 'Studio notes\nA second line\n' })
    return route.fulfill({
      contentType: original && video ? 'video/mp4' : 'image/png',
      path: new URL(`../fixtures/media-overlay/${original && video ? 'supported-audio-video.mp4' : 'visible-2s.png'}`, import.meta.url).pathname,
    })
  })
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 0)
  await page.evaluate(() => {
    const connection = window.__dinksterTest!.app.backends.get()[0]!.connection
    Object.assign(connection, {
      onLibraryChanged: (listener: (kinds: readonly string[]) => void) => {
        const refresh = () => listener(['observation'])
        document.addEventListener('preview-refresh', refresh)
        return () => document.removeEventListener('preview-refresh', refresh)
      },
    })
  })
  await page.getByTestId('assets-toggle').click()
  const panel = page.getByTestId('assets-overlay')
  const summary = panel.getByTestId('asset-selection-summary')
  const area = panel.locator('.asset-selection-area')
  const splitter = panel.getByTestId('asset-selection-resize')
  await panel.getByRole('option', { name: /motion\.mp4/ }).click()
  await expect(summary).toContainText('motion.mp4')
  await expect(summary.locator('.video-preview-picture canvas')).toBeVisible()
  await expect(splitter).toBeVisible()
  const initialHeight = (await area.boundingBox())!.height
  await page.screenshot({ path: testInfo.outputPath('default-dark.png') })
  const grip = (await splitter.boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 90, { steps: 5 })
  await page.mouse.up()
  const chosenHeight = initialHeight + 90
  const expectHeight = () => expect.poll(async () => (await area.boundingBox())!.height).toBe(chosenHeight)
  await expectHeight()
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
  const settledRequests = mediaRequests
  const selectedVideo = await summary.locator('.video-preview-picture canvas').elementHandle()
  for (const view of ['List', 'Grid', 'List']) {
    await panel.getByRole('radio', { name: view, exact: true }).press('Space')
    await expect(panel.getByRole('option', { name: /motion\.mp4/ })).toHaveAttribute('aria-selected', 'true')
    await expectHeight()
    await expect(summary.locator('video')).toHaveCount(0)
    expect(await selectedVideo!.evaluate((canvas) => canvas.isConnected)).toBe(true)
    expect(mediaRequests).toBe(settledRequests)
    await summary.locator('summary').click()
    await expect(summary.locator('details')).toHaveAttribute('open', '')
    await expect(summary.locator('details')).toContainText('mounts/input/motion.mp4')
    await page.screenshot({ path: testInfo.outputPath(`selected-${view.toLowerCase()}-dark.png`) })
    await summary.locator('summary').click()
  }
  await panel.getByRole('radio', { name: 'Grid', exact: true }).press('Space')
  await position.focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await expect(position).toHaveAttribute('aria-valuenow', '0.25')
  await expect(summary).toContainText('frame 7 of 12')
  await expect(summary.locator('video')).toHaveCount(0)
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => !video.paused && video.currentTime > 0)).toBe(true)
  const oldVideo = await summary.locator('video').elementHandle()
  holdAudio = true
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
  holdAudio = false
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
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => !video.paused)).toBe(true)
  const closingVideo = await summary.locator('video').elementHandle()
  await page.evaluate(() => document.dispatchEvent(new Event('preview-refresh')))
  await expect.poll(() => closingVideo!.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true)
  await expect(summary.locator('video')).toHaveCount(0)
  await expect(summary.locator('.video-preview-picture canvas')).toBeVisible()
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
  await page.setViewportSize({ width: 900, height: 650 })
  await expect.poll(async () => (await area.boundingBox())!.height).toBeLessThan(chosenHeight)
  await page.screenshot({ path: testInfo.outputPath('video-narrow-dark.png') })
  await expect(panel.getByRole('listbox')).toBeVisible()
  const bounds = await panel.boundingBox()
  const summaryBounds = await summary.boundingBox()
  const controls = await summary.locator('.media-player-row').boundingBox()
  expect(controls!.x + controls!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width)
  expect(controls!.y + controls!.height).toBeLessThanOrEqual(summaryBounds!.y + summaryBounds!.height)
  await expect(summary.getByRole('heading', { name: 'motion.mp4', exact: true })).toBeVisible()
  await summary.locator('summary').scrollIntoViewIfNeeded()
  await summary.locator('summary').click()
  await expect(summary.locator('details')).toHaveAttribute('open', '')
  await expect(summary.locator('details')).toContainText('MP4 video')
  await expect(summary.locator('details')).toContainText('mounts/input/motion.mp4')
  await page.screenshot({ path: testInfo.outputPath('details-dark.png') })
  unavailableAudio = true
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
})
