import { readFileSync } from 'node:fs'
import { expect, nativeAppViewTest as test, waitForWorkspaceReady } from './fixtures.js'

test.use({ video: { mode: 'on', size: { width: 1440, height: 900 } } })

test('a dropped video shows its poster before facts and a second drop repairs a transient warning', async ({ page }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const reads: (string | undefined)[] = []
  await page.route('**/api/assets/*/metadata', async route => {
    reads.push(route.request().headers()['prefer'])
    if (reads.length > 1) return route.continue()
    await pending
    await route.fulfill({ status: 503, body: 'Unavailable' })
  })
  const canvas = page.getByTestId('graph-canvas')
  const clip = readFileSync(new URL('../fixtures/media-overlay/portrait.webm', import.meta.url))
  const upload = page.waitForResponse('**/assets/media?*')
  const grant = await canvas.evaluateHandle((element, bytes) => {
    const change = { seen: false }
    const stop = window.__dinksterTest!.app.connection.onLibraryChanged(kinds => {
      if (!kinds?.includes('grant')) return
      change.seen = true
      stop()
    })
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(bytes)], 'drop-recovery.webm', { type: 'video/webm' }))
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: 350, clientY: 230, dataTransfer: transfer }))
    return change
  }, [...clip])
  const warnings = () => page.evaluate(() => window.__dinksterTest!.app.problems.get().filter(p => p.code === 'asset.facts.failed').length)
  try {
    await expect(page.locator('.video-preview[data-poster=true]')).toBeVisible()
    // A new upload triggers an availability retry. Consume it while facts are
    // pending; a reused upload (200) publishes no new grant.
    if ((await upload).status() === 201) {
      await expect.poll(() => grant.evaluate(change => change.seen)).toBe(true)
    }
    await expect.poll(() => reads).toEqual(['video-preview'])
    expect(await warnings()).toBe(0)
  } finally { release() }
  await expect.poll(warnings).toBe(1)
  await page.getByTestId('assets-toggle').click()
  const item = page.getByTestId('assets-overlay').getByRole('option').filter({ hasText: 'drop-recovery.webm' })
  await item.dragTo(canvas, { targetPosition: { x: 470, y: 160 } })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  await expect.poll(warnings).toBe(0)
  expect(reads).toEqual(['video-preview', 'video-preview'])
  // Restored Auto needs one decoded count even without a downstream editor.
  await page.getByTestId('assets-toggle').click()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const doc = app.activeTab()!.store.doc
    const graph = doc.graphs[doc.root]!
    const nodes = Object.fromEntries(Object.entries(graph.nodes).map(([id, node]) =>
      [id, { ...node, dynamic: { frames: { selected: 'on' } } }]))
    await app.openDocument({ ...doc, lineage: 'restored-video-auto', graphs: { [doc.root]: { ...graph, nodes } } }, 'Auto')
  })
  await expect.poll(() => reads).toEqual(['video-preview', 'video-preview', undefined])
})

test('multiple real videos stay still across refresh and reopen until Play or explicit autoplay opt-in', async ({ page }, info) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      document.documentElement.dataset['played'] = 'true'
      this.dataset['playCalls'] = String(Number(this.dataset['playCalls'] ?? 0) + 1)
      return play.call(this)
    }
  })
  await page.goto('/')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected')
  await waitForWorkspaceReady(page)
  const uploaded = await page.request.post('/api/assets/media?scope=local&kind=media%2Fvideo&mount=output&name=paused-videos.webm', {
    headers: { 'Content-Type': 'video/webm' },
    data: readFileSync(new URL('../fixtures/media-overlay/frame-stepping.webm', import.meta.url)),
  })
  expect(uploaded.ok(), await uploaded.text()).toBe(true)
  const { asset } = await uploaded.json()
  await page.evaluate(async (asset) => {
    const app = window.__dinksterTest!.app
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'paused-videos', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Paused videos', nodes: {
        first: { id: 'first', type: 'dinkster.video.load_video', values: { file: asset } },
        second: { id: 'second', type: 'dinkster.video.load_video', values: { file: asset } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        first: { position: { x: 20, y: 40 }, size: { width: 420, height: 440 } },
        second: { position: { x: 460, y: 40 }, size: { width: 420, height: 440 } },
      } } } },
      ext: { 'dinkster.exposedPreviews': [{ graphId: 'g0', nodeId: 'first' }, { graphId: 'g0', nodeId: 'second' }] },
    }, 'Paused videos')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.8 })
    await app.queueSelection(app.activeTab()!, ['first', 'second'])
  }, asset)
  await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  const controls = page.getByRole('group', { name: 'Video preview controls', exact: true })
  const expectStill = async (control: typeof controls, wasPoster?: boolean) => {
    await expect(control.getByRole('button', { name: 'Play video', exact: true })).toBeEnabled()
    // A retained canvas can overlap a mounting player. Inspect both in one DOM snapshot.
    const posterOnly = control.filter({ hasNot: page.locator('video') }).locator('.video-preview-picture canvas')
    if (wasPoster === true) return expect(posterOnly).toBeVisible()
    if (wasPoster === undefined && await posterOnly.isVisible()) return
    await expect(control.locator('video')).toHaveJSProperty('videoWidth', 320)
    await expect(control.locator('video')).toHaveJSProperty('paused', true)
    await expect(control.locator('video')).not.toHaveAttribute('data-play-calls', /.+/)
  }
  const still = async (wasPoster?: boolean) => {
    await expect(controls).toHaveCount(2)
    for (const control of await controls.all()) await expectStill(control, wasPoster)
  }
  // Wait for both executed videos to replace the temporary input posters.
  await still(false)
  await expect(page.locator('html')).not.toHaveAttribute('data-played', 'true')
  await page.reload()
  await waitForWorkspaceReady(page)
  await still()
  await page.screenshot({ path: info.outputPath('paused-multiple-canvas.png') })
  // A remounted player can paint its retained frame on a canvas before metadata arrives.
  const posters = await controls.evaluateAll((nodes) => nodes.map((node) => !node.querySelector('video')))
  expect(posters).toHaveLength(2)
  // Crossing the edge and immediately reversing must not restart the player.
  expect(await controls.first().evaluate(player => {
    const renderer = window.__dinksterTest!.renderer!
    const viewport = renderer.getViewport()
    renderer.setViewport({ x: -400, y: 0, scale: 0.8 })
    const inactive = player.isConnected && player.closest('[inert]') !== null
    renderer.setViewport(viewport)
    return inactive && player.isConnected && player.closest('[inert]') === null
  })).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -10000, y: -10000, scale: 0.8 }))
  await expect(controls).toHaveCount(0)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.8 }))
  await expect(controls).toHaveCount(2)
  for (const [index, wasPoster] of posters.entries()) await expectStill(controls.nth(index), wasPoster)
  const saved = await page.evaluate(() => {
    const app = window.__dinksterTest!.app, tab = app.activeTab()!
    const doc = JSON.stringify(tab.store.doc)
    app.closeTab(tab.id)
    return doc
  })
  await expect(controls).toHaveCount(0)
  await page.evaluate(async (saved) => { await window.__dinksterTest!.app.openDocument(JSON.parse(saved), 'Reopened videos') }, saved)
  await still()
  for (const view of ['Graph', 'App']) {
    await page.getByTestId('views-switcher').click()
    await page.getByRole('menuitemradio', { name: view, exact: true }).click()
    if (view === 'App') await page.setViewportSize({ width: 1440, height: 1400 })
    await still()
    if (view === 'App') await page.screenshot({ path: info.outputPath('paused-multiple-app.png') })
    if (view === 'Graph') await expect(page.locator('html')).not.toHaveAttribute('data-played', 'true')
    await controls.first().hover()
    await controls.first().getByRole('button', { name: 'Play video', exact: true }).click()
    await expect.poll(() => controls.first().locator('video').evaluate((v) => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(0.1)
    await expectStill(controls.nth(1))
    await controls.first().getByRole('button', { name: 'Pause video', exact: true }).click()
    await expect(controls.first().locator('video')).toHaveJSProperty('paused', true)
    await expect(controls.first().getByRole('button', { name: 'Play video', exact: true })).toBeEnabled()
    // A new document has no remembered manual playback in the other editor.
    if (view === 'Graph') await page.evaluate(async (saved) => {
      const doc = JSON.parse(saved)
      doc.lineage = 'paused-videos-app'
      await window.__dinksterTest!.app.openDocument(doc, 'App videos')
    }, saved)
  }
  await page.getByTestId('settings-button').click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('combobox', { name: 'Search settings', exact: true }).fill('Play videos by themselves')
  const autoplay = settings.getByRole('switch', { name: 'Play videos by themselves', exact: true })
  await expect(autoplay).toHaveAttribute('aria-checked', 'false')
  await autoplay.click()
  await page.keyboard.press('Control+Comma')
  await expect(controls.locator('video')).toHaveCount(2)
  for (const video of await controls.locator('video').all()) await expect(video).toHaveJSProperty('paused', false)
  await page.reload()
  await waitForWorkspaceReady(page)
  await expect(controls).toHaveCount(2)
  await expect(controls.locator('video')).toHaveCount(2)
  for (const video of await controls.locator('video').all()) await expect(video).toHaveJSProperty('paused', false)
  expect(await page.evaluate(() => window.__dinksterTest!.app.settings.get('execution.videoAutoplay'))).toBe(true)
  await page.screenshot({ path: info.outputPath('opted-in-multiple-app.png') })
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.videoAutoplay', false))
  await page.reload()
  await waitForWorkspaceReady(page)
  await still()
})

test('real video frame stepping follows playback, seeking and editor switches and synchronizes the slider', async ({ page }, info) => {
  const clip = readFileSync(new URL('../fixtures/media-overlay/frame-stepping.webm', import.meta.url))
  await page.addInitScript(() => {
    const stored = JSON.parse(localStorage.getItem('dinkster.settings') ?? 'null')
    localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: {
      ...stored?.values, 'dinkster.theme': 'dark', 'features.appView.enabled': true,
    } }))
  })
  await page.goto('/')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected')
  await waitForWorkspaceReady(page)
  const uploaded = await page.request.post('/api/assets/media?scope=local&kind=media%2Fvideo&mount=output&name=frame-stepping.webm', {
    headers: { 'Content-Type': 'video/webm' }, data: clip,
  })
  expect(uploaded.ok(), await uploaded.text()).toBe(true)
  const { asset } = await uploaded.json()
  await page.evaluate(async (asset) => {
    const app = window.__dinksterTest!.app
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'real-video-frame-stepping', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Video', nodes: {
        video: { id: 'video', type: 'dinkster.video.load_video', values: { file: asset } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { video: {
        position: { x: 80, y: 80 }, size: { width: 640, height: 440 },
        video: { autoplay: false, muted: true, loop: false },
      } } } } },
      ext: { 'dinkster.exposedPreviews': [{ graphId: 'g0', nodeId: 'video' }] },
    }, 'Video frame stepping')
    await app.queueSelection(app.activeTab()!, ['video'])
  }, asset)
  await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
  const controls = page.getByRole('group', { name: 'Video preview controls', exact: true })
  await expect(controls).toBeVisible()
  const video = controls.locator('video')
  const slider = controls.getByRole('slider', { name: 'Video position' })
  const readout = controls.getByTestId('video-timing')
  const next = controls.getByRole('button', { name: 'Next frame', exact: true })
  const previous = controls.getByRole('button', { name: 'Previous frame', exact: true })
  await controls.hover()
  await controls.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect(video).toHaveJSProperty('videoWidth', 320)
  await expect.poll(() => video.evaluate((v) => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(0.3)
  await controls.getByRole('button', { name: 'Pause video', exact: true }).click()
  await next.click()
  await expect(readout).toContainText(/Frame \d+/)
  await controls.screenshot({ path: info.outputPath('after-playback-selection.png') })
  const first = Number((await readout.innerText()).match(/Frame (\d+)/)![1])
  expect.soft(first).toBeGreaterThan(1)
  await next.click()
  await expect(readout).toContainText(`Frame ${first + 1} /`)
  await previous.click()
  await expect(readout).toContainText(`Frame ${first} /`)

  // This fixture has 60 frames at 30 fps, with millisecond container PTS.
  const box = (await slider.boundingBox())!
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect.soft(readout).toContainText('Frame 31 /')
  await expect(slider).toHaveAttribute('aria-valuenow', '1')
  await video.evaluate((element) => {
    const observe: VideoFrameRequestCallback = (_now, metadata) => {
      (element as HTMLVideoElement).dataset['presentedTime'] = String(metadata.mediaTime)
      ;(element as HTMLVideoElement).requestVideoFrameCallback(observe)
    }
    (element as HTMLVideoElement).requestVideoFrameCallback(observe)
  })
  await next.click()
  await controls.screenshot({ path: info.outputPath('real-video-selected-frame.png') })
  await expect(readout).toContainText('Frame 32 /')
  await expect(slider).toHaveAttribute('aria-valuenow', '1.033')
  expect(await video.evaluate((v) => (v as HTMLVideoElement).currentTime)).toBeCloseTo(1.033, 5)
  await expect(controls.locator('.video-preview-frame')).toBeVisible()
  await controls.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect(controls.locator('.video-preview-frame')).toHaveCount(0)
  await expect.poll(async () => Number(await video.getAttribute('data-presented-time'))).toBeGreaterThanOrEqual(1.033)
  await controls.getByRole('button', { name: 'Pause video', exact: true }).click()

  await slider.focus()
  await page.keyboard.press('Home')
  await expect(readout).toContainText('Frame 1 /')
  await expect(previous).toBeDisabled()
  await controls.focus()
  await page.keyboard.press(',')
  await expect(readout).toContainText('Frame 1 /')
  await expect(slider).toHaveAttribute('aria-valuenow', '0')
  await controls.screenshot({ path: info.outputPath('real-video-first-frame.png') })
  await slider.focus()
  await page.keyboard.press('End')
  // A timestamp seek confirms the last PTS without proving its absolute ordinal.
  await expect(readout).toHaveText('0:01.967 / 0:02.0')
  await expect(slider).toHaveAttribute('aria-valuenow', '1.967')
  // The estimated count is not a bound; a relative step clamps at the decoded end.
  const [lastFrame] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.pathname === '/api/values' && url.searchParams.get('offset') === '1'
    }),
    next.click(),
  ])
  expect(lastFrame.ok()).toBe(true)
  await expect(readout).toHaveText('0:01.967 / 0:02.0')
  await expect(slider).toHaveAttribute('aria-valuenow', '1.967')
  await expect(next).toBeEnabled()
  await controls.screenshot({ path: info.outputPath('real-video-last-frame.png') })
  await controls.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect(controls.locator('.video-preview-frame')).toHaveCount(0)

  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: 'Graph', exact: true }).click()
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  await expect(page.getByTestId('app-view')).toHaveCount(0)
  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
  await expect(controls).toBeVisible()

  const vfr = await page.request.post('/api/assets/media?scope=local&kind=media%2Fvideo&mount=output&name=vfr-frame-stepping.webm', {
    headers: { 'Content-Type': 'video/webm' },
    data: readFileSync(new URL('../fixtures/media-overlay/vfr-frame-stepping.webm', import.meta.url)),
  })
  expect(vfr.ok(), await vfr.text()).toBe(true)
  const diagnostics = await page.evaluate(async (asset) => {
    const app = window.__dinksterTest!.app
    app.settings.set('execution.videoAutoplay', false)
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'trimmed-video-frame-stepping', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Trimmed video', nodes: {
        source: { id: 'source', type: 'dinkster.video.load_video', values: { file: asset } },
        video: { id: 'video', type: 'dinkster.video.trim_video', values: { 'unit.start_time': 0.15, 'unit.duration': 0.5 }, dynamic: { unit: { selected: 'time' } } },
      }, links: { l0: { id: 'l0', from: { node: 'source', port: 'video' }, to: { node: 'video', port: 'video' } } },
      nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: { video: {
        position: { x: 80, y: 80 }, size: { width: 640, height: 440 },
        video: { autoplay: false, muted: true, loop: false },
      } } } } },
      ext: { 'dinkster.exposedPreviews': [{ graphId: 'g0', nodeId: 'video' }] },
    }, 'Trimmed video frame stepping')
    if (diagnostics.length) return diagnostics
    await app.queueSelection(app.activeTab()!, ['video'])
    return diagnostics
  }, (await vfr.json()).asset)
  expect(diagnostics).toEqual([])
  await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
  await expect(video).toHaveJSProperty('duration', 0.5)
  // Source PTS are 0, .11, .27, .61, .94; trimming .15 leaves blue at .12 and yellow at .46.
  for (const [time, color] of [[0.4, [18, 39, 244]], [0.46, [224, 193, 13]]] as const) {
    const picture = await video.evaluate(async (element, time) => {
      const native = element as HTMLVideoElement
      await new Promise<void>((resolve) => { native.onseeked = () => resolve(); native.currentTime = time })
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const canvas = document.createElement('canvas')
      canvas.width = native.videoWidth; canvas.height = native.videoHeight
      const context = canvas.getContext('2d')!
      context.drawImage(native, 0, 0)
      return { time: native.currentTime, pixel: [...context.getImageData(100, 15, 1, 1).data].slice(0, 3) }
    }, time)
    expect(picture.time).toBeCloseTo(time, 5)
    expect(Math.max(...picture.pixel.map((value, index) => Math.abs(value - color[index]!)))).toBeLessThanOrEqual(10)
  }
  await controls.hover()
  await previous.click()
  await expect(readout).toContainText('Frame 1 /')
  await expect(slider).toHaveAttribute('aria-valuenow', '0.12')
  await next.click()
  await expect(readout).toContainText('Frame 2 /')
  await expect(slider).toHaveAttribute('aria-valuenow', '0.46')
  await expect(video).toHaveJSProperty('currentTime', 0.46)
  await controls.screenshot({ path: info.outputPath('trimmed-video-selected-frame.png') })
  for (let round = 0; round < 2; round++) {
    await page.getByTestId('views-switcher').click()
    await page.getByRole('menuitemradio', { name: 'Graph', exact: true }).click()
    await expect(page.getByTestId('graph-canvas')).toBeVisible()
    await expect(page.getByTestId('app-view')).toHaveCount(0)
    await page.getByTestId('views-switcher').click()
    await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
    await expect(controls).toBeVisible()
  }
})
