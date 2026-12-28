import { readFileSync } from 'node:fs'
import { expect, test, waitForProductFonts } from '../visual.js'

test('shared video buttons stay fixed through playback and time and frame digit changes', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ status: 404 }))
  await page.route('**/supervisor/status', route => route.fulfill({ status: 502 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  const main = await (await page.request.get('/src/main.tsx')).text()
  const renderModule = main.match(/from "([^"]*solid-js_web[^"]*)"/)?.[1]
  const solidModule = main.match(/from "([^"]*\/solid-js\.js[^"]*)"/)?.[1]
  expect(renderModule).toBeDefined()
  expect(solidModule).toBeDefined()
  await page.addStyleTag({ content: '#controls-proof { position:fixed;inset:40px;z-index:1000 }' })
  await page.evaluate(async ({ renderModule, solidModule }) => {
    const { render } = await import(renderModule)
    const playerModule = '/src/VideoControls.tsx'
    const { VideoControls } = await import(playerModule)
    const stringsModule = '/src/product-strings.tsx'
    const { AppProductStringsProvider } = await import(stringsModule)
    const { createSignal } = await import(solidModule)
    const host = document.createElement('section')
    host.id = 'controls-proof'
    host.className = 'dinkster-root video-preview video-preview-controls'
    document.body.append(host)
    const [playing, setPlaying] = createSignal(false)
    const [position, setPosition] = createSignal(9.9)
    const [frame, setFrame] = createSignal(undefined as number | undefined)
    host.addEventListener('position', (event) => setPosition((event as CustomEvent<number>).detail))
    render(() => AppProductStringsProvider({ get children() { return VideoControls({
      get playing() { return playing() }, get precise() { return !playing() },
      get position() { return position() }, get frame() { return frame() },
      duration: 1493.9, inspection: { index: 0, count: 1, fps: 30, frameCount: 44817, frameCountKind: 'header', canSelectFrame: false },
      disabled: false, target: undefined, loop: false, unmutedVolume: 1,
      onPlayPause() { setPlaying(!playing()); setFrame(undefined) }, onLoop() {},
      step: { timingKnown: true, previousDisabled: false, nextDisabled: false,
        onStep() { setFrame(Math.floor(position() * 30)) } },
    }) } }), host)
  }, { renderModule: new URL(renderModule!, page.url()).href, solidModule: new URL(solidModule!, page.url()).href })
  const host = page.locator('#controls-proof')
  const buttons = () => host.locator('button').evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect()
    return { x: box.x, y: box.y, width: box.width, height: box.height }
  }))
  await waitForProductFonts(page)
  for (const width of [260, 340, 390, 640]) {
    await host.evaluate(async (element, width) => {
      element.style.width = `${width}px`
      // ResizeObserver schedules the shared measurement into the next frame.
      await new Promise<void>(resolve => {
        const observer = new ResizeObserver(() => {
          observer.disconnect()
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        })
        observer.observe(element)
      })
    }, width)
    if (width === 260 || width === 640)
      await expect(host.locator('.media-player-row')).toHaveAttribute('data-stacked', String(width === 260))
    const before = await buttons()
    for (const position of [9.9, 59.99, 600.02, 1493.8]) {
      await host.evaluate((element, position) => element.dispatchEvent(new CustomEvent('position', { detail: position })), position)
      await host.getByRole('button', { name: 'Play video', exact: true }).click()
      await expect.poll(buttons).toEqual(before)
      await host.getByRole('button', { name: 'Pause video', exact: true }).click()
      await expect.poll(buttons).toEqual(before)
      await host.getByRole('button', { name: 'Next frame', exact: true }).click()
      await expect(host.getByTestId('video-timing')).toContainText('Frame')
      await expect.poll(buttons).toEqual(before)
    }
  }
})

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
