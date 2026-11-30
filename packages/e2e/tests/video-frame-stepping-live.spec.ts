import { readFileSync } from 'node:fs'
import { expect, nativeAppViewTest as test, waitForWorkspaceReady } from './fixtures.js'

test.use({ video: { mode: 'on', size: { width: 1440, height: 900 } } })

test('real video frame stepping follows playback and seeking and synchronizes the slider', async ({ page }, info) => {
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
  await expect(video).toHaveJSProperty('videoWidth', 320)
  await controls.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => video.evaluate((v) => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(0.3)
  await controls.getByRole('button', { name: 'Pause video', exact: true }).click()
  await next.click()
  await expect(readout).toContainText(/Frame \d+/)
  await controls.screenshot({ path: info.outputPath('after-playback-selection.png') })
  const first = Number((await readout.innerText()).match(/Frame (\d+)/)![1])
  expect.soft(first).toBeGreaterThan(0)
  await next.click()
  await expect(readout).toContainText(`Frame ${first + 1} `)
  await previous.click()
  await expect(readout).toContainText(`Frame ${first} `)

  // This fixture has 60 frames at 30 fps, with millisecond container PTS.
  const box = (await slider.boundingBox())!
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect.soft(readout).toContainText('Frame 30 ')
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
  await expect(readout).toContainText('Frame 31 ')
  await expect(slider).toHaveAttribute('aria-valuenow', '1.033')
  expect(await video.evaluate((v) => (v as HTMLVideoElement).currentTime)).toBeCloseTo(1.033, 5)
  await expect(controls.locator('.video-preview-frame')).toBeVisible()
  await controls.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect(controls.locator('.video-preview-frame')).toHaveCount(0)
  await expect.poll(async () => Number(await video.getAttribute('data-presented-time'))).toBeGreaterThanOrEqual(1.033)
  await controls.getByRole('button', { name: 'Pause video', exact: true }).click()

  await slider.focus()
  await page.keyboard.press('Home')
  await expect(readout).toContainText('Frame 0 ')
  await previous.click()
  await expect(readout).toContainText('Frame 0 ')
  await expect(previous).toBeEnabled()
  await slider.focus()
  await page.keyboard.press('End')
  await expect(readout).toContainText('Frame 59 ')
  await next.click()
  await expect(readout).toContainText('Frame 59 ')
  await expect(next).toBeEnabled()
  await controls.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect(controls.locator('.video-preview-frame')).toHaveCount(0)
})
