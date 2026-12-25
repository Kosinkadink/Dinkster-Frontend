import { readFileSync } from 'node:fs'
import { expect, test } from '../visual.js'

test('timeline seeks retain play or pause intent through dragging and delayed video loading', async ({ page, request }, info) => {
  await page.route('**/api/**', route => route.fulfill({ status: 404 }))
  await page.route('**/supervisor/status', route => route.fulfill({ status: 502 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/seek-fixture.webm', route => route.fulfill({ contentType: 'video/webm',
    body: readFileSync(new URL('../fixtures/media-overlay/visible-2s.webm', import.meta.url)) }))
  await page.goto('/')
  const main = await (await request.get('/src/main.tsx')).text()
  const renderModule = main.match(/from "([^"]*solid-js_web[^"]*)"/)?.[1]
  expect(renderModule).toBeDefined()
  await page.addStyleTag({ content: '#seek-proof { position:fixed;inset:40px;z-index:1000;width:640px;height:460px;background:var(--dinkster-surface) }' })
  await page.evaluate(async (renderModule) => {
    const { render } = await import(renderModule)
    const playerModule = '/src/VideoPreview.tsx'
    const stringsModule = '/src/product-strings.tsx'
    const { VideoPreview } = await import(playerModule)
    const { AppProductStringsProvider } = await import(stringsModule)
    const src = URL.createObjectURL(await (await fetch('/seek-fixture.webm')).blob())
    const host = document.createElement('section')
    host.id = 'seek-proof'
    host.className = 'dinkster-root'
    document.body.append(host)
    let dispose: (() => void) | undefined
    host.addEventListener('mount-player', () => {
      dispose?.()
      renderPlayer(true)
    })
    const renderPlayer = (deferred: boolean) => {
      const media = { kind: 'video', src, mime: 'video/webm',
        videoInspection: { index: 0, count: 1, duration: 2, fps: 24, frameCount: 48, frameCountKind: 'exact', canSelectFrame: false },
        ...(deferred ? { videoSource: { deferred: true,
          load: () => new Promise(resolve => host.addEventListener('release-video', () => resolve({
            src, mime: 'video/webm', nativeSeek: true, dispose() {},
          }), { once: true })),
        } } : {}),
      }
      dispose = render(() => AppProductStringsProvider({ get children() { return VideoPreview({ media,
        preferences: { autoplay: false, muted: true, loop: false } }) } }), host)
    }
    renderPlayer(false)
  }, new URL(renderModule!, page.url()).href)
  const host = page.locator('#seek-proof')
  const slider = host.getByRole('slider', { name: 'Video position' })
  const video = host.locator('video')
  const play = host.getByRole('button', { name: 'Play video', exact: true })
  const pause = host.getByRole('button', { name: 'Pause video', exact: true })
  const time = () => video.evaluate(v => (v as HTMLVideoElement).currentTime)
  const clickAt = async (fraction: number) => {
    const rail = (await slider.locator('.product-slider-rail').boundingBox())!
    await page.mouse.click(rail.x + rail.width * fraction, rail.y + rail.height / 2)
  }
  const advancing = async () => {
    await expect(video).toHaveJSProperty('paused', false)
    const from = await time()
    await expect.poll(time).toBeGreaterThan(from + 0.04)
    await expect(pause).toBeVisible()
  }
  await expect(video).toHaveJSProperty('readyState', 4)
  await host.hover()
  await play.click()
  await advancing()
  await clickAt(0.5)
  await advancing()
  await expect.poll(time).toBeGreaterThanOrEqual(0.95)
  await host.screenshot({ path: info.outputPath('timeline-playing.png') })
  await pause.click()
  await clickAt(0.25)
  await expect(video).toHaveJSProperty('paused', true)
  await expect.poll(time).toBeCloseTo(0.5, 1)
  await expect(play).toBeVisible()
  await host.screenshot({ path: info.outputPath('timeline-paused.png') })
  await play.click()
  await advancing()
  const rail = (await slider.locator('.product-slider-rail').boundingBox())!
  await page.mouse.move(rail.x + rail.width * 0.1, rail.y + rail.height / 2)
  await page.mouse.down()
  await page.mouse.move(rail.x + rail.width * 0.6, rail.y + rail.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect.poll(time).toBeGreaterThanOrEqual(1.15)
  await advancing()
  for (const fraction of [0.65, 0.15, 0.4]) await clickAt(fraction)
  await expect.poll(time).toBeGreaterThanOrEqual(0.75)
  await advancing()
  await host.getByRole('button', { name: 'Next frame', exact: true }).click()
  await expect(video).toHaveJSProperty('paused', true)
  await expect(host.getByTestId('video-timing')).toHaveText(/^Frame \u2248\d+ \/ 48$/)
  const clock = host.getByText(/^0:0\d\.\d{3} \/ 0:02\.0$/)
  for (const width of [210, 380]) {
    await host.evaluate((element, width) => { element.style.width = `${width}px` }, width)
    await expect.poll(async () => {
      const [button, time, frame] = await Promise.all([play.boundingBox(), clock.boundingBox(), host.getByTestId('video-timing').boundingBox()])
      if (!button || !time || !frame) return
      return [time, frame].map(label => label.y + label.height <= button.y ? 'above' : 'inline')
    }).toEqual(width === 210 ? ['above', 'above'] : ['inline', 'inline'])
  }
  await host.evaluate(element => element.style.removeProperty('width'))
  for (const explicitPause of [false, true]) {
    await host.dispatchEvent('mount-player')
    await host.hover()
    await play.click()
    await expect(host.getByRole('status')).toBeVisible()
    await clickAt(0.15)
    await clickAt(0.65)
    await expect(slider).toHaveAttribute('aria-valuenow', '1.3')
    if (explicitPause) await pause.click()
    await host.dispatchEvent('release-video')
    await expect(video).toHaveJSProperty('readyState', 4)
    if (explicitPause) {
      await expect(video).toHaveJSProperty('paused', true)
      await expect.poll(time).toBeCloseTo(1.3, 1)
      await expect(play).toBeVisible()
    } else {
      await expect.poll(time).toBeGreaterThanOrEqual(1.25)
      await advancing()
    }
  }
})
