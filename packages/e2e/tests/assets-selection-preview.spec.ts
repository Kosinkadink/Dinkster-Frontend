import { expect, test } from '../visual.js'
import { mockProjectPacks, waitForWorkspaceReady } from './fixtures.js'

test('selected media stays paused and releases playback when leaving the Assets summary', async ({ page }, testInfo) => {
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
  let unavailableAudio = false
  await page.route(/\/api\/assets\//, (route) => {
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
    if (original && audio) return route.fulfill({ contentType: 'audio/wav', body: tone })
    return route.fulfill({
      contentType: original && video ? 'video/mp4' : 'image/png',
      path: new URL(`../fixtures/media-overlay/${original && video ? 'supported-audio-video.mp4' : 'with_metadata.png'}`, import.meta.url).pathname,
    })
  })
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 0)
  await page.evaluate(() => {
    const connection = window.__dinksterTest!.app.backends.get()[0]!.connection
    const mounts = [{ id: 'input', name: 'Studio', mode: 'read', state: 'ready' },
      { id: 'output', name: 'Outputs', mode: 'readwrite', state: 'ready' }]
    Object.assign(connection, {
      fetchMountSettings: async () => ({ mounts, outputMount: 'output', mountChangesAllowed: false }),
      onLibraryChanged: (listener: (kinds: readonly string[]) => void) => {
        const refresh = () => listener(['observation'])
        document.addEventListener('preview-refresh', refresh)
        return () => document.removeEventListener('preview-refresh', refresh)
      },
      listMountEntries: async () => ({ entries: [
        { name: 'landscape.png', mediaType: 'image/png' },
        { name: 'motion.mp4', mediaType: 'video/mp4' },
        { name: 'sound.wav', mediaType: 'audio/wav' },
        { name: 'notes.txt', mediaType: 'text/plain' },
        { name: 'missing.png', mediaType: 'image/png' },
      ].map((item, index) => ({ ...item, virtualPath: `mounts/input/${item.name}`,
        digest: `blake3:${'abcde'[index]!.repeat(64)}`, size: 42000 })) }),
    })
  })
  await page.getByTestId('assets-toggle').click()
  const panel = page.getByTestId('assets-overlay')
  const summary = panel.getByTestId('asset-selection-summary')
  await panel.getByRole('option', { name: /motion\.mp4/ }).click()
  await expect(summary).toContainText('motion.mp4')
  await expect(summary.locator('.video-preview-picture canvas')).toBeVisible()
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
  await expect(summary).toContainText('frame 7 of 12')
  await expect(summary.locator('video')).toHaveCount(0)
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => !video.paused && video.currentTime > 0)).toBe(true)
  const oldVideo = await summary.locator('video').elementHandle()
  await panel.getByRole('option', { name: /sound\.wav/ }).click()
  await expect.poll(() => oldVideo!.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true)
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
  unavailableAudio = true
  await panel.getByRole('option', { name: /sound\.wav/ }).click()
  await expect(summary.getByText('Audio unavailable', { exact: true })).toBeVisible()
  await expect(summary.locator('audio')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('audio-unavailable-dark.png') })
})
