import { expect, test } from '../visual.js'
import { mockProjectPacks, waitForWorkspaceReady } from './fixtures.js'

test('selected media stays paused and releases playback when leaving the Assets summary', async ({ page }, testInfo) => {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502 }))
  await page.route('/api/**', (route) => route.fulfill({ status: 503 }))
  await mockProjectPacks(page)
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'assets-preview', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/mounts/locations*', (route) => route.fulfill({ json: { locations: [] } }))
  await page.route(/\/api\/assets\//, (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.includes('e'.repeat(64))) return route.fulfill({ status: 404 })
    const original = !url.pathname.endsWith('/thumbnail') && !url.pathname.endsWith('/video')
    const video = url.pathname.includes('b'.repeat(64))
    const audio = url.pathname.includes('c'.repeat(64))
    return route.fulfill({
      contentType: original && (video || audio) ? (audio ? 'audio/mp4' : 'video/mp4') : 'image/png',
      path: new URL(`../fixtures/media-overlay/${original && (video || audio) ? 'supported-audio-video.mp4' : 'with_metadata.png'}`, import.meta.url).pathname,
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
        { name: 'sound.m4a', mediaType: 'audio/mp4' },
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
  await page.screenshot({ path: testInfo.outputPath('video-dark.png') })
  await summary.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => summary.locator('video').evaluate((video: HTMLVideoElement) => !video.paused && video.currentTime > 0)).toBe(true)
  const oldVideo = await summary.locator('video').elementHandle()
  await panel.getByRole('option', { name: /sound\.m4a/ }).click()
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
  const controls = await summary.locator('.media-player-row').boundingBox()
  expect(controls!.x + controls!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width)
})
