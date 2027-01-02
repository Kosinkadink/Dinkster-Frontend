import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { serveSavedVideo } from './saved-video.js'
import { expect, nativeTest as test, waitForWorkspaceReady, type Page, type Route } from './fixtures.js'

const proofDir = process.env.DINKSTER_MEDIA_PROOF_DIR ?? '/tmp/dinkster-media-proof'
const fixtureDir = resolve(import.meta.dirname, '../fixtures/media-overlay')
const mp4 = readFileSync(resolve(fixtureDir, 'supported-audio-video.mp4'))
const webm = readFileSync(resolve(fixtureDir, 'visible-2s.webm'))
const png = readFileSync(resolve(fixtureDir, 'with_metadata.png'))
const previewCaptionHeight = 22

function wav(): Buffer {
  const rate = 8000
  const samples = rate
  const body = Buffer.alloc(samples * 2)
  for (let index = 0; index < samples; index += 1) {
    body.writeInt16LE(Math.round(Math.sin(index * Math.PI * 2 * 440 / rate) * 12000), index * 2)
  }
  const out = Buffer.alloc(44 + body.length)
  out.write('RIFF', 0)
  out.writeUInt32LE(out.length - 8, 4)
  out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(rate, 24)
  out.writeUInt32LE(rate * 2, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(body.length, 40)
  body.copy(out, 44)
  return out
}

const audio = wav()
const outputs = [
  { id: 'image', type: 'IMAGE', kind: 'image', rendition: 'png', mime: 'image/png' },
  { id: 'mp4', type: 'VIDEO', kind: 'video', rendition: 'preview', mime: 'video/mp4' },
  { id: 'webm', type: 'VIDEO', kind: 'video', rendition: 'preview', mime: 'video/webm' },
  { id: 'audio', type: 'AUDIO', kind: 'audio', rendition: 'window', mime: 'audio/wav' },
  { id: 'list', type: 'list<VIDEO>', kind: 'video', rendition: 'preview', mime: 'video/mp4' },
  { id: 'saved', type: 'VIDEO', kind: 'video', rendition: 'preview', mime: 'video/mp4' },
] as const

async function mockBackend(page: Page): Promise<void> {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404, body: 'isolated proof' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'proof' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { uploadLimits: null, version: '31658bf8-proof', schemaWire: 2 },
    nodes: {},
  } }))
  await page.route('/api/assets/**', (route) => new URL(route.request().url()).pathname.endsWith('/thumbnail')
    ? route.fulfill({ contentType: 'image/png', body: png })
    : serveSavedVideo(route, 'video/mp4', mp4))
  await page.route(/\/view(?:\?|$)/, (route) => route.fulfill({
    status: 200,
    contentType: 'image/png',
    body: png,
  }))
  await page.route('**/api/values*', async (route) => serveValue(route))
}

async function serveValue(route: Route, sound?: { waveform?: Buffer; failure?: boolean; batch?: boolean; poster?: boolean }): Promise<void> {
  const url = new URL(route.request().url())
  const output = url.searchParams.get('outputId') ?? ''
  if (output === 'failed') {
    await route.fulfill({ status: 410, json: { available: false, reason: 'evicted', error: 'proof eviction' } })
    return
  }
  const spec = outputs.find((item) => item.id === output)
  if (spec === undefined) {
    await route.fulfill({ status: 404, json: { available: false, reason: 'unknown-output', error: output } })
    return
  }
  const rendition = url.searchParams.get('rendition')
  if (rendition !== null) {
    const waveform = output === 'audio' && rendition === 'waveform'
    const poster = sound?.poster && rendition === 'poster'
    const body = poster ? png : waveform ? sound?.waveform ?? png : output === 'image' ? png : output === 'webm' ? webm : output === 'audio' ? sound?.failure ? Buffer.from('unplayable sound') : audio : mp4
    await route.fulfill({
      status: 200,
      contentType: poster || waveform ? 'image/png' : spec.mime,
      headers: {
        'X-Dinkster-Fingerprint': `proof-${output}`,
        'X-Dinkster-Rendition': rendition,
        'X-Dinkster-Type-Id': spec.type,
        ...(waveform ? { 'X-Dinkster-Waveform': 'sampled-peak' } : {}),
      },
      body,
    })
    return
  }
  const element = url.searchParams.get('element')
  const descriptor = output === 'list' && element === null
    ? { typeId: spec.type, fingerprint: 'proof-list', length: 3 }
    : {
        typeId: output === 'list' ? 'VIDEO' : spec.type,
        fingerprint: `proof-${output}`,
        ...(output === 'audio' ? { meta: { duration: 1, sample_rate: 8000, channels: 1, ...(sound?.batch ? { batch: 4 } : {}) } } : {}),
        ...(output === 'list' ? { meta: { effective: { width: 96, height: 64 } } } : {}),
      }
  await route.fulfill({ json: {
    available: true,
    descriptor,
    renditions: element === null && output === 'list'
      ? []
      : output === 'audio'
        ? [...(sound?.waveform ? [{ kind: 'waveform', mime: 'image/png', version: 'waveform-v1', parameters: ['waveform'], limits: { width: 512, height: 128, pixels: 65536 } }] : []), {
            kind: 'window', mime: 'audio/wav', default: true, version: 'window-v1',
            parameters: sound?.batch ? ['window', 'batch'] : ['window'], defaults: sound?.batch ? { batch: '0' } : {},
            limits: { durationSeconds: 3, sampleValues: 24_000 },
          }]
        : [{ kind: spec.rendition, mime: spec.mime, default: true },
          ...(sound?.poster && spec.kind === 'video' ? [{ kind: 'poster', mime: 'image/png' }] : [])],
  } })
}

async function installGraph(page: Page, associatedImage = false, soundLayout?: 'before-run' | 'default', savedSound = false): Promise<void> {
  await page.evaluate(async ({ associatedImage, soundLayout, savedSound }) => {
    const concrete = (name: string) => ({ kind: 'concrete', name } as const)
    const schema = (type: string, output: string, valueType: ReturnType<typeof concrete>, preview = true) => ({
      type,
      displayName: type,
      category: 'proof',
      source: 'v3' as const,
      isOutputNode: true,
      body: [{ kind: 'output' as const, id: output, type: valueType, ...(preview ? { preview: true } : {}) }],
    })
    window.__dinksterTest!.app.registerSchemas([
      schema('ProofImage', 'image', concrete('IMAGE')),
      schema('ProofMp4', 'mp4', concrete('VIDEO')),
      schema('ProofWebm', 'webm', concrete('VIDEO')),
      schema('ProofAudio', 'audio', concrete('AUDIO')),
      schema('ProofSavedVideo', 'saved', concrete('VIDEO')),
      {
        ...schema('ProofList', 'list', concrete('VIDEO')),
        body: [{ kind: 'output' as const, id: 'list', type: { kind: 'list' as const, element: concrete('VIDEO') }, preview: true }],
      },
      schema('ProofFailed', 'failed', concrete('VIDEO')),
      schema('ProofUnmarked', 'unmarked', concrete('VIDEO'), false),
      schema('ProofText', 'text', concrete('STRING'), false),
    ])
    const nodes = {
      image: { id: 'image', type: 'ProofImage', values: {} },
      mp4: { id: 'mp4', type: 'ProofMp4', values: {} },
      webm: { id: 'webm', type: 'ProofWebm', values: {} },
      audio: { id: 'audio', type: 'ProofAudio', values: {} },
      saved: { id: 'saved', type: 'ProofSavedVideo', values: {} },
      list: { id: 'list', type: 'ProofList', values: {} },
      failed: { id: 'failed', type: 'ProofFailed', values: {} },
      unmarked: { id: 'unmarked', type: 'ProofUnmarked', values: {} },
      text: { id: 'text', type: 'ProofText', values: {} },
    }
    const positions = Object.fromEntries(Object.keys(nodes).map((id, index) => [id, {
      position: { x: 50 + index % 3 * 430, y: 60 + Math.floor(index / 3) * 390 },
      ...(soundLayout === undefined || id !== 'audio' ? { size: { width: 360, height: 320 } } : {}),
    }]))
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'media-proof', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 20 } },
      view: { graphs: { g0: { nodes: positions } } },
    } as never, 'Media Overlay Proof')
    if (soundLayout === 'before-run') return
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error(`compile failed: ${JSON.stringify(compiled?.diagnostics)}`)
    const ref = { connection: compiled.artifact.connection, prompt: 'media-proof-job' }
    const store = app.store as unknown as {
      register(execution: { connection: string; prompt: string }, artifact: unknown, now: number): void
      apply(event: unknown): void
      hydrateArtifacts(execution: { connection: string; prompt: string }, artifacts: readonly unknown[]): void
    }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    const descriptor = (typeId: string, fingerprint: string) => ({ typeId, fingerprint })
    store.apply({
      kind: 'nodeStates', execution: ref, timestamp: Date.now(),
      nodes: {
        image: { state: 'done', outputs: { image: descriptor('IMAGE', 'proof-image') } },
        mp4: { state: 'done', outputs: { mp4: descriptor('VIDEO', 'proof-mp4') } },
        webm: { state: 'done', outputs: { webm: descriptor('VIDEO', 'proof-webm') } },
        audio: { state: 'done', outputs: { audio: descriptor('AUDIO', 'proof-audio') } },
        saved: { state: 'done', outputs: { saved: descriptor('VIDEO', 'proof-saved') } },
        list: { state: 'done', outputs: { list: descriptor('list<VIDEO>', 'proof-list') } },
        failed: { state: 'done', outputs: { failed: descriptor('VIDEO', 'proof-failed') } },
        unmarked: { state: 'done', outputs: { unmarked: descriptor('VIDEO', 'proof-unmarked') } },
        text: { state: 'done', outputs: { text: { ...descriptor('STRING', 'proof-text'), value: 'Recorded text wins' } } },
      },
    })
    store.hydrateArtifacts(ref, associatedImage ? [{
      nodeId: 'saved', digest: `blake3:${'a'.repeat(64)}`, name: 'original.exr',
      size: 2 ** 30 + 1, mediaType: 'image/x-exr', virtualPath: 'output/original.exr',
      preview: { digest: `blake3:${'b'.repeat(64)}`, name: 'preview.png', size: 128,
        mediaType: 'image/png', virtualPath: `previews/${'b'.repeat(64)}/preview.png` },
    }] : [{
      nodeId: 'saved',
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'saved-result.mp4',
      size: 4043,
      mediaType: 'video/mp4',
      virtualPath: 'output/saved-result.mp4',
    }, {
      nodeId: 'saved',
      digest: `blake3:${'b'.repeat(64)}`,
      name: 'saved-result-2.mp4',
      size: 4043,
      mediaType: 'video/mp4',
      virtualPath: 'output/saved-result-2.mp4',
    }, ...savedSound ? [{
      nodeId: 'saved',
      digest: `blake3:${'c'.repeat(64)}`,
      name: 'saved-sound.wav',
      size: 16044,
      mediaType: 'audio/wav',
      virtualPath: 'output/saved-sound.wav',
    }] : []])
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, { associatedImage, soundLayout, savedSound })
}

test.beforeEach(async ({ page }) => {
  mkdirSync(proofDir, { recursive: true })
  await mockBackend(page)
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app !== undefined)).toBe(true)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest?.app.backends.get()[0]?.registry.get() !== undefined,
  )).toBe(true)
  await waitForWorkspaceReady(page)
})

async function installMediaProof(page: Page): Promise<void> {
  await installGraph(page)
  await expect(page.locator('.node-media-overlay[data-media-kind="video"]')).toHaveCount(4, { timeout: 15_000 })
  await expect(page.locator('.node-media-overlay[data-media-kind="audio"]')).toHaveCount(1)
}

test('minimized previews keep the existing media controls after opening and reopening', async ({ page }, info) => {
  const requests: string[] = []
  await page.route('**/api/values*', (route) => serveValue(route, { poster: true }))
  await page.route('**/api/assets/**', (route) => {
    const url = new URL(route.request().url())
    const digest = decodeURIComponent(url.pathname.split('/')[3]!)
    if (url.pathname.endsWith('/availability')) return route.fulfill({ json: { assets: url.searchParams.getAll('digest').map((digest) => ({ digest, status: 'available' })) } })
    if (url.pathname.endsWith('/metadata')) return route.fulfill({ json: { digest, metadata: { facts: { width: 96, height: 64, fps: 24, duration: 0.5 } } } })
    const frame = url.searchParams.get('frame')
    if (frame === null && !url.pathname.endsWith('/thumbnail')) return serveSavedVideo(route, 'video/mp4', mp4)
    const time = frame?.endsWith('s') ? Number(frame.slice(0, -1)) : Number(frame) / 24
    return route.fulfill({ contentType: 'image/png', body: png,
      headers: frame === null ? {} : { 'X-Dinkster-Frame-Index': String(Math.round(time * 24)), 'X-Dinkster-Frame-Time': String(time) },
    })
  })
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (/^\/api\/assets\/[^/]+$/.test(url.pathname)) {
      // The one-byte probe and the player read use the same URL. Neither should repeat.
      if (request.headers().range === 'bytes=0-0') url.hash = 'probe'
      requests.push(url.href)
    } else if (url.pathname === '/api/values' && ['preview', 'poster', 'window'].includes(url.searchParams.get('rendition') ?? '')) {
      requests.push(url.href)
    }
  })
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.videoAutoplay', false))
  await installMediaProof(page)
  for (const id of ['mp4', 'webm', 'audio', 'saved', 'list', 'input']) {
    if (id === 'input') {
      const digest = `blake3:${'c'.repeat(64)}`
      await page.evaluate(async ({ digest, size }) => {
        const app = window.__dinksterTest!.app
        app.registerSchemas([{
          type: 'ChosenVideo', displayName: 'Load video', category: 'proof', source: 'v3', isOutputNode: false,
          body: [
            { kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
              widget: { widgetType: 'ASSET', options: { accept: ['video/*'] } } },
            { kind: 'output', id: 'video', type: { kind: 'concrete', name: 'VIDEO' }, preview: true,
              represents: { input: 'file', rendition: 'video' } },
          ],
        }])
        await app.openDocument({
          format: 'dinkster-workflow', formatVersion: 1, lineage: 'minimized-file-video', root: 'g0',
          graphs: { g0: { id: 'g0', name: 'root', nodes: { input: { id: 'input', type: 'ChosenVideo', values: {
            file: { digest, name: 'chosen.mp4', size, mediaType: 'video/mp4', virtualPath: 'chosen.mp4' },
          } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
          view: { graphs: { g0: { nodes: { input: { position: { x: 80, y: 80 }, size: { width: 360, height: 320 } } } } } },
        }, 'Chosen video')
        window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
      }, { digest, size: mp4.length })
      await expect(page.locator('.node-media-overlay[data-node-id="input"]')).toBeVisible()
    }
    const kind = id === 'audio' ? 'audio' : 'video'
    const overlay = page.locator(`.node-media-overlay[data-node-id="${id}"]`)
    const media = overlay.locator(kind)
    const play = overlay.getByRole('button', { name: `Play ${kind}`, exact: true })
    const pause = overlay.getByRole('button', { name: `Pause ${kind}`, exact: true })
    const seek = overlay.getByRole('slider', { name: `${kind === 'audio' ? 'Audio' : 'Video'} position`, exact: true })
    await page.evaluate((id) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((node) => node.id === id)!
      renderer.setViewport({ x: 200 - node.x, y: 100 - node.y, scale: 1 })
    }, id)
    const transport = async () => {
      if (kind === 'video') await overlay.locator('.video-preview-picture').hover()
      const firstRequest = requests.length
      await play.click()
      await expect.poll(() => media.evaluate((node: HTMLMediaElement) => !node.paused && node.currentTime > 0)).toBe(true)
      await pause.click()
      await expect(media).toHaveJSProperty('paused', true)
      await seek.focus()
      await seek.press('Home')
      await seek.press('PageUp')
      await seek.press('PageUp')
      if (kind === 'audio') await expect.poll(async () => Number(await seek.getAttribute('aria-valuenow'))).toBeCloseTo(0.2, 2)
      else await expect.poll(() => media.evaluate((node: HTMLMediaElement) => node.currentTime)).toBeCloseTo(0.2, 2)
      await expect(overlay.getByText('Loading video...', { exact: true })).toHaveCount(0)
      const requested = requests.slice(firstRequest)
      expect(new Set(requested).size).toBe(requested.length)
    }
    await transport()
    const ordinaryHeight = (await overlay.boundingBox())!.height
    await page.screenshot({ path: info.outputPath(`${id}-ordinary.png`) })
    await page.evaluate((id) => window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'view.setNodeCollapsed', params: { graphId: 'g0', nodeIds: [id], collapsed: true },
    }), id)
    await expect(overlay).toHaveCount(0)
    for (const state of ['opened', 'reopened']) {
      const caption = await page.evaluate((id) => {
        const renderer = window.__dinksterTest!.renderer!
        const node = renderer.getScene().nodes.find((node) => node.id === id)!
        const preview = node.layout.preview!
        const viewport = renderer.getViewport()
        const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
        return { x: canvas.x + viewport.x + (node.x + preview.x + 10) * viewport.scale,
          y: canvas.y + viewport.y + (node.y + preview.y + 11) * viewport.scale }
      }, id)
      await page.mouse.click(caption.x, caption.y)
      await expect.poll(() => page.evaluate((id) => {
        const renderer = window.__dinksterTest!.renderer!
        const node = renderer.getScene().nodes.find((node) => node.id === id)!
        return node.minimizedPreviewOpen === true && renderer.nodeForPaint(node).layout.height === node.layout.height
      }, id)).toBe(true)
      await expect(play).toBeVisible()
      await transport()
      if (kind === 'audio') expect((await overlay.boundingBox())!.height).toBe(ordinaryHeight)
      await page.screenshot({ path: info.outputPath(`${id}-minimized-${state}.png`) })
      await page.mouse.click(caption.x, caption.y)
      await expect(overlay).toHaveCount(0)
    }
    await page.evaluate((id) => window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'view.setNodeCollapsed', params: { graphId: 'g0', nodeIds: [id], collapsed: false },
    }), id)
    await expect(play).toBeVisible()
    for (const folded of [true, false]) {
      await page.evaluate(({ id, folded }) => window.__dinksterTest!.app.activeTab()!.store.dispatch({
        command: 'view.setPreviewFolded', params: { graphId: 'g0', nodeId: id, folded },
      }), { id, folded })
      if (folded) await expect(overlay).toHaveCount(0)
      else await expect(play).toBeVisible()
    }
  }
  writeFileSync(info.outputPath('media-requests.json'), JSON.stringify(requests, null, 2))
  await info.attach('media-requests', { path: info.outputPath('media-requests.json'), contentType: 'application/json' })
  // Output renditions are shared across mounts. Saved originals and audio
  // windows are loaded on demand, once per playback/seek action above.
  const videos = requests.filter((value) => {
    const url = new URL(value)
    return url.pathname === '/api/values' && url.searchParams.get('rendition') !== 'window'
  })
  expect(videos.length).toBeGreaterThan(0)
  expect(new Set(videos).size).toBe(videos.length)
})

test('a selected trim editor releases wheel navigation on fold and allows placement', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const digest = `blake3:${'a'.repeat(64)}`
  await page.route('**/api/assets/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/availability')) return route.fulfill({ json: { assets: [{ digest, status: 'available' }] } })
    if (path.endsWith('/metadata')) return route.fulfill({ json: { digest, metadata: { facts: { width: 640, height: 360, duration: 2, frames: 48, fps: 24 } } } })
    if (path.endsWith('/thumbnail')) return route.fulfill({ contentType: 'image/png', body: png })
    return serveSavedVideo(route, 'video/webm', webm)
  })
  await page.evaluate(async ({ digest, size }) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'TrimProof', displayName: 'Trim', category: 'proof', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', options: { accept: ['video/*'] } } },
        { kind: 'editor', id: 'picture', widget: { widgetType: 'TRIM', options: { fromInputs: true, singleRange: true, unfolded: true },
          reads: { video: 'file' }, writes: { start_time: 'start', duration: 'duration', last_duration: 'last' } } },
        ...['start', 'duration', 'last'].map(id => ({ kind: 'input' as const, id, type: { kind: 'concrete' as const, name: 'FLOAT' }, optional: false,
          widget: { widgetType: 'NUMBER', options: {}, default: 0 } })),
      ],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'trim-editor-proof', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { clip: { id: 'clip', type: 'TrimProof', values: {
        last: 2, file: { digest, name: 'clip.webm', size, mediaType: 'video/webm', virtualPath: 'clip.webm' },
      } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { clip: { position: { x: 80, y: 80 } } } } } },
    } as never, 'Trim editor')
  }, { digest, size: webm.length })
  const strip = page.locator('.dinkster-trim-strip')
  await expect(strip).toBeVisible()
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['clip']))
  await expect(strip).toHaveAttribute('data-own-zoom', 'true')
  const [x, y] = await strip.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return [rect.x + rect.width / 2, rect.y + rect.height / 2] as const
  })
  await strip.hover()
  await page.mouse.wheel(0, -20)
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'view.setEditorUnfolded', params: { graphId: 'g0', nodeId: 'clip', valueKey: 'picture', unfolded: false },
  }))
  await expect(strip).toHaveCount(0)
  await page.mouse.dblclick(x, y)
  const input = page.locator('.node-palette input')
  await expect(input).toBeVisible()
  await input.fill('Trim')
  await expect(page.locator('.node-palette')).toContainText('Trim')
  await input.press('Enter')
  await expect(input).toBeHidden()
  await page.mouse.move(x, y)
  await page.mouse.click(x, y)
  await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes))).toHaveLength(2)
  expect(errors).toEqual([])
})

test('chosen video has no duplicate picture outside its fitted player at fractional zoom', async ({ page }, testInfo) => {
  // Asymmetric red/green/blue VP8 picture, 1444 x 1580, with no sound.
  const portrait = readFileSync(resolve(fixtureDir, 'portrait.webm'))
  await page.setViewportSize({ width: 1600, height: 1800 })
  const digest = `blake3:${'a'.repeat(64)}`
  await page.route('**/api/assets/**', async (route) => {
    if (route.request().url().includes('/availability?')) {
      await route.fulfill({ json: { assets: [{ digest, status: 'available' }] } })
    } else if (route.request().url().includes('/metadata?')) {
      await route.fulfill({ json: { digest, metadata: { facts: { width: 1444, height: 1580, fps: 4 } } } })
    } else if (new URL(route.request().url()).pathname.endsWith('/thumbnail')) {
      await route.fulfill({ contentType: 'image/png', body: png })
    } else await serveSavedVideo(route, 'video/webm', portrait)
  })
  await page.evaluate(async ({ digest, size }) => {
    const app = window.__dinksterTest!.app
    app.settings.set('execution.videoAutoplay', false)
    app.registerSchemas([{
      type: 'PortraitFile', displayName: 'Load Video', category: 'proof', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', options: { accept: ['video/*'] } } },
        { kind: 'output', id: 'video', type: { kind: 'concrete', name: 'VIDEO' }, preview: true,
          represents: { input: 'file', rendition: 'video' } },
      ],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'portrait-edge-proof', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { webm: { id: 'webm', type: 'PortraitFile', values: {
        file: { digest, name: 'portrait.webm', size, mediaType: 'video/webm', virtualPath: 'portrait.webm' },
      } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { webm: { position: { x: 50, y: 40 } } } } } },
    } as never, 'Portrait edge proof')
  }, { digest, size: portrait.length })
  const preview = page.locator('.node-media-overlay[data-node-id="webm"]')
  await preview.locator('.video-preview-picture').hover()
  await preview.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => preview.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(1444)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['webm']?.image !== undefined)).toBe(true)
  for (const width of [400, 320, 477]) for (const scale of [1.19, 0.5, 0.75, 1, 1.32, 1.5, 1.69, 2]) {
    await page.evaluate(({ width, scale }) => {
      const app = window.__dinksterTest!.app
      app.activeTab()!.store.dispatch({ command: 'view.setNodeSize', params: {
        graphId: 'g0', nodeId: 'webm', size: { width, height: 574 }, previewHeight: 454,
      } })
      app.settings.set('canvas.detailMode', 'fixed')
      app.settings.set('canvas.detailMinPercent', 30)
      window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 0, scale })
    }, { width, scale })
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'webm')!.layout.width)).toBe(width)
    await page.mouse.move(0, 0)
    const capture = await page.screenshot({ animations: 'disabled',
      ...(width === 400 && scale === 1.19 ? { path: testInfo.outputPath('portrait-full-app.png') } : {}),
    })
    const outside = await preview.evaluate(async (element, png) => {
      const video = element.querySelector('video')!
      const body = element.querySelector('.node-media-body')!.getBoundingClientRect()
      const box = video.getBoundingClientRect()
      const ratio = Math.min(box.width / video.videoWidth, box.height / video.videoHeight)
      const content = { x: box.x + (box.width - video.videoWidth * ratio) / 2,
        y: box.y + (box.height - video.videoHeight * ratio) / 2,
        width: video.videoWidth * ratio, height: video.videoHeight * ratio }
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob())
      const canvas = document.createElement('canvas')
      canvas.width = image.width; canvas.height = image.height
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0); image.close()
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
      let count = 0
      for (let y = Math.floor(body.y); y <= Math.ceil(body.bottom); y++) {
        for (let x = Math.floor(body.x); x <= Math.ceil(body.right); x++) {
          if (x >= content.x - 2 && x <= content.x + content.width + 2 && y >= content.y - 2 && y <= content.y + content.height + 2) continue
          const at = (y * canvas.width + x) * 4
          const r = pixels[at]!, g = pixels[at + 1]!, b = pixels[at + 2]!
          if ((r > 80 && g < 45 && b < 45) || (g > 80 && r < 45 && b < 45) || (b > 80 && r < 45 && g < 45)) count++
        }
      }
      return count
    }, capture.toString('base64'))
    expect(outside, `node width ${width} at ${scale * 100}%`).toBe(0)
  }
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const doc = structuredClone(app.activeTab()!.store.doc)
    const original = doc.graphs.g0!.nodes.webm!
    doc.graphs.g0!.nodes = Object.fromEntries(Array.from({ length: 30 }, (_, index) => {
      const id = `chosen-${index}`
      return [id, { ...original, id }]
    }))
    doc.view = { graphs: { g0: { nodes: Object.fromEntries(Array.from({ length: 30 }, (_, index) => [
      `chosen-${index}`, { position: { x: 10 + index % 6 * 405, y: Math.floor(index / 6) * 285 }, size: { width: 400, height: 280 } },
    ])) } } }
    await app.openDocument(doc, 'Chosen video cap preservation')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 20, scale: 0.5 })
  })
  await page.getByRole('button', { name: 'Hide minimap' }).click()
  const rail = page.getByRole('button', { name: 'Toggle right rail' })
  if (await rail.getAttribute('aria-pressed') === 'true') await rail.click()
  await expect(page.locator('.node-media-overlay')).toHaveCount(24)
  await expect(page.locator('.node-media-overlay[data-node-id="chosen-29"]')).toHaveCount(0)
  for (const overlay of await page.locator('.node-media-overlay').all()) {
    await overlay.locator('.video-preview-picture').hover()
    await overlay.getByRole('button', { name: 'Play video', exact: true }).click()
    await expect.poll(() => overlay.locator('video').evaluate((video: HTMLVideoElement) =>
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
    )).toBe(true)
    await overlay.getByRole('button', { name: 'Pause video', exact: true }).click()
  }
  await expect.poll(() => page.locator('.node-media-overlay video').evaluateAll((videos) =>
    videos.filter((element) => {
      const video = element as HTMLVideoElement
      return video.videoWidth === 1444 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    }).length,
  )).toBe(24)
  await page.locator('.node-media-overlay video').evaluateAll((videos) => Promise.all(videos.map((element) => {
    const video = element as HTMLVideoElement
    return new Promise<void>((resolve) => {
      video.requestVideoFrameCallback(() => resolve())
      video.currentTime = 0.25
    })
  })))
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['chosen-29']?.image !== undefined)).toBe(true)
  const capped = await page.screenshot({ path: testInfo.outputPath('chosen-capped-posters.png'), animations: 'disabled' })
  const colored = await page.evaluate(async ({ png, captionHeight }) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'chosen-29')!
    const preview = node.layout.preview!
    const viewport = renderer.getViewport()
    const bounds = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    const rect = { x: bounds.x + viewport.x + (node.x + preview.x) * viewport.scale,
      y: bounds.y + viewport.y + (node.y + preview.y + captionHeight) * viewport.scale,
      width: preview.width * viewport.scale, height: (preview.height - captionHeight) * viewport.scale }
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob())
    const canvas = document.createElement('canvas')
    canvas.width = image.width; canvas.height = image.height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0); image.close()
    const pixels = context.getImageData(Math.ceil(rect.x) + 2, Math.ceil(rect.y) + 2,
      Math.floor(rect.width) - 4, Math.floor(rect.height) - 4).data
    let count = 0
    for (let at = 0; at < pixels.length; at += 4) {
      const r = pixels[at]!, g = pixels[at + 1]!, b = pixels[at + 2]!
      if ((r > 80 && g < 45 && b < 45) || (g > 80 && r < 45 && b < 45) || (b > 80 && r < 45 && g < 45)) count++
    }
    return count
  }, { png: capped.toString('base64'), captionHeight: previewCaptionHeight })
  expect(colored, 'a visible video excluded by the player cap keeps its poster').toBeGreaterThan(200)
})

test('refused video renditions show plain wording with or without a poster while supported videos keep playing', async ({ page }, testInfo) => {
  const reason = 'video cannot be represented by the browser preview codec'
  const notice = 'The preview cannot play this video.'
  const stillFrame = 'Playback unavailable. Showing a still frame.'
  let posterAvailable = true
  const silent = readFileSync(resolve(fixtureDir, 'visible-2s.webm'))
  const supportedAv = readFileSync(resolve(fixtureDir, 'supported-audio-video.mp4'))
  await page.route('**/api/values*', async (route) => {
    const query = new URL(route.request().url()).searchParams
    const rendition = query.get('rendition')
    const output = query.get('outputId')
    const refused = output === 'mp4' || (output === 'list' && query.get('element') === '1')
    if (!refused) {
      if (rendition !== null && (output === 'webm' || output === 'list')) {
        return route.fulfill({ contentType: output === 'webm' ? 'video/webm' : 'video/mp4', body: output === 'webm' ? silent : supportedAv })
      }
      return serveValue(route)
    }
    if (rendition === 'preview') {
      await route.fulfill({ status: 406, json: { available: false, reason: 'rendition_unavailable', error: reason } })
    } else if (rendition === 'poster') {
      if (posterAvailable) await route.fulfill({ contentType: 'image/png', body: png })
      else await route.fulfill({ status: 404, json: { available: false, reason: 'rendition_unavailable', error: 'No still frame' } })
    } else {
      await route.fulfill({ json: {
        available: true, descriptor: { typeId: 'VIDEO', fingerprint: 'proof-mp4' },
        renditions: [{ kind: 'preview', mime: 'video/mp4', default: true }, { kind: 'poster', mime: 'image/png' }],
      } })
    }
  })
  await page.evaluate(() => {
    window.__dinksterTest!.app.settings.set('execution.videoAutoplay', false)
    window.__dinksterTest!.app.settings.set('features.appView.enabled', true)
  })
  await installMediaProof(page)
  const preview = page.locator('.node-media-overlay[data-node-id="mp4"]')
  await expect(preview).toBeVisible()
  await expect(preview.locator('img')).toBeVisible()
  const footer = preview.getByRole('status', { name: stillFrame })
  await expect(footer).toHaveCSS('height', '32px')
  await expect(footer).toHaveText(stillFrame, { useInnerText: true })
  expect((await footer.boundingBox())!.width).toEqual((await preview.locator('.video-preview-picture').boundingBox())!.width)
  await expect(preview).not.toContainText(reason)
  await expect(preview).not.toContainText('This video could not be played.')
  await expect(preview.locator('video')).toHaveCount(0)
  let savedPoster = png
  for (const [digit, playable, poster] of [['d', true, true], ['e', false, true], ['f', false, false]] as const) {
    const digest = `blake3:${digit.repeat(64)}`
    const name = `${playable ? 'playable' : 'unplayable'}-original-${poster ? 'poster' : 'no-poster'}.webm`
    const bytes = playable ? silent : Buffer.from('This original is not a video')
    // The original and its fallback have independent capabilities. No catch-all media response can make the fallback playable.
    await page.route(`**/api/assets/${encodeURIComponent(digest)}**`, (route) => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith('/video')) return route.fulfill({ status: 406, json: { error: 'rendition_unavailable', message: reason } })
      if (path.endsWith('/thumbnail')) return poster
        ? route.fulfill({ contentType: 'image/png', body: savedPoster })
        : route.fulfill({ status: 404, body: 'No poster' })
      return serveSavedVideo(route, 'video/webm', bytes)
    })
    await page.evaluate(({ digest, name, size }) => {
      const store = window.__dinksterTest!.app.store as unknown as Pick<import('@dinkster/client').ExecutionStore, 'executions' | 'hydrateArtifacts'>
      const execution = [...store.executions.get().values()][0]!
      store.hydrateArtifacts(execution.ref, [...execution.artifacts.filter((file) => file.nodeId !== 'mp4'), {
        nodeId: 'mp4', digest, name, size, mediaType: 'video/webm', virtualPath: `output/${name}`,
      }])
    }, { digest, name, size: bytes.length })
    const originalViewer = page.getByTestId('output-viewer')
    for (const surface of [preview, originalViewer]) {
      if (surface === originalViewer) {
        await preview.getByRole('button', { name: 'More', exact: true }).press('Enter')
        await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
      }
      await expect(surface.locator(`.video-preview[data-poster="${poster}"]`)).toBeVisible()
      await expect(surface.locator('video')).toHaveCount(0)
      await surface.locator('.video-preview-picture').hover()
      await surface.getByRole('button', { name: 'Play video', exact: true }).click()
      if (playable) {
        const video = surface.locator('video')
        await expect(video).toHaveJSProperty('videoWidth', 320)
        await expect(video).toHaveJSProperty('duration', 2)
        await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.1)
        await surface.getByRole('button', { name: 'Pause video', exact: true }).click()
        savedPoster = Buffer.from(await video.evaluate((element: HTMLVideoElement) => {
          const canvas = document.createElement('canvas')
          canvas.width = element.videoWidth; canvas.height = element.videoHeight
          canvas.getContext('2d')!.drawImage(element, 0, 0)
          return canvas.toDataURL('image/png').split(',')[1]!
        }), 'base64')
        await expect(surface).not.toContainText(notice)
      } else {
        await expect(surface).toContainText(poster ? stillFrame : notice)
        if (poster) await expect(surface.locator('.video-preview-picture img, .video-preview-picture canvas')).toBeVisible()
        else await expect(surface.locator('.video-preview-picture img, .video-preview-picture canvas')).toHaveCount(0)
        await expect(surface.locator('video')).toHaveCount(0)
        await expect(surface).not.toContainText('Browser preview only')
      }
      await surface.hover()
      const originalDownload = page.waitForEvent('download')
      await surface.getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Download video', exact: true }).click()
      const savedOriginal = await originalDownload
      expect(savedOriginal.suggestedFilename()).toBe(name)
      expect(readFileSync((await savedOriginal.path())!)).toEqual(bytes)
      await page.screenshot({ path: testInfo.outputPath(`${name}-${surface === preview ? 'node' : 'viewer'}-dark.png`), animations: 'disabled' })
    }
    await page.keyboard.press('Escape')
    await expect(originalViewer).toHaveCount(0)
  }
  await page.evaluate(() => {
    const store = window.__dinksterTest!.app.store as unknown as Pick<import('@dinkster/client').ExecutionStore, 'executions' | 'hydrateArtifacts'>
    const execution = [...store.executions.get().values()][0]!
    store.hydrateArtifacts(execution.ref, execution.artifacts.filter((file) => file.nodeId !== 'mp4'))
  })
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'previews.expose', params: { graphId: 'g0', nodeId: 'mp4' },
  }))
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -700, y: 0, scale: 1 }))
  const supported = page.locator('.node-media-overlay[data-node-id="webm"]')
  await expect.poll(() => supported.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await supported.locator('.video-preview-picture').hover()
  await supported.getByRole('button', { name: 'Loop video', exact: true }).click()
  await supported.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => supported.locator('video').evaluate((video: HTMLVideoElement) => video.ended)).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -700, y: -390, scale: 1 }))
  const list = page.locator('.node-media-overlay[data-node-id="list"]')
  await expect.poll(() => list.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await list.locator('.video-preview-picture').hover()
  await list.getByRole('button', { name: 'Loop video', exact: true }).click()
  await list.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => list.locator('video').evaluate((video: HTMLVideoElement) => video.ended)).toBe(true)
  await list.getByRole('button', { name: 'Next video', exact: true }).click()
  await expect(list.locator('img')).toBeVisible()
  await expect(list.getByRole('status', { name: stillFrame })).toBeVisible()
  await expect(list).not.toContainText(reason)
  await expect(list.locator('video')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('refused-video-list-dark.png'), animations: 'disabled' })
  await list.getByRole('button', { name: 'Next video', exact: true }).click()
  await expect.poll(() => list.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await expect(list.getByRole('status', { name: stillFrame })).toHaveCount(0)
  await expect(list).not.toContainText(reason)
  const navigation = list.getByRole('group', { name: 'Video outputs', exact: true })
  const goodNavigation = await navigation.boundingBox()
  expect(goodNavigation).not.toBeNull()
  await page.screenshot({ path: testInfo.outputPath('refused-video-list-good-dark.png'), animations: 'disabled' })
  posterAvailable = false
  await list.getByRole('button', { name: 'Previous video', exact: true }).click()
  await expect(list).toContainText(notice)
  await expect(list).not.toContainText('Showing a still frame.')
  await expect(list).not.toContainText(reason)
  await expect(list.locator('.video-preview-picture img')).toHaveCount(0)
  await expect(list.locator('video')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('refused-video-list-no-poster-dark.png'), animations: 'disabled' })
  await list.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  const viewer = page.getByRole('dialog')
  await expect(viewer).toBeVisible()
  await expect(viewer).toContainText(notice)
  await expect(viewer.getByRole('group', { name: 'Video outputs', exact: true })).toContainText(/2\s*\/\s*3/)
  await expect(viewer.locator('video, img')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('refused-video-viewer-dark.png'), animations: 'disabled' })
  await viewer.getByRole('button', { name: 'Close', exact: true }).click()
  await list.hover()
  await list.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  await expect(viewer).toContainText(notice)
  await viewer.getByRole('button', { name: 'Next video', exact: true }).click()
  await expect.poll(() => viewer.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await viewer.getByRole('button', { name: 'Close', exact: true }).click()
  const refusedNavigation = await navigation.boundingBox()
  expect(refusedNavigation).not.toBeNull()
  expect(refusedNavigation!.x).toBeCloseTo(goodNavigation!.x, 0)
  expect(refusedNavigation!.y).toBeCloseTo(goodNavigation!.y, 0)
  expect(refusedNavigation!.width).toBeCloseTo(goodNavigation!.width, 0)
  await expect(list.getByTestId('media-heading-facts')).toHaveCount(0)
  const emptyMessage = list.getByRole('status').filter({ hasText: notice })
  await expect(emptyMessage).toBeVisible()
  await list.getByRole('button', { name: 'Next video', exact: true }).click()
  await expect.poll(() => list.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await expect(list.locator('video')).toHaveJSProperty('videoWidth', 96)
  await expect(list.locator('video')).toHaveJSProperty('videoHeight', 64)
  await expect(list.getByTestId('media-heading-facts')).toContainText('96\u00d764')
  await expect(emptyMessage).toHaveCount(0)
  await list.hover()
  await list.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  await expect(viewer.getByRole('group', { name: 'Video outputs', exact: true })).toContainText(/3\s*\/\s*3/)
  await expect.poll(() => viewer.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await page.screenshot({ path: testInfo.outputPath('supported-video-viewer-dark.png'), animations: 'disabled' })
  await viewer.getByRole('button', { name: 'Previous video', exact: true }).click()
  await expect(viewer).toContainText(notice)
  await viewer.getByRole('button', { name: 'Close', exact: true }).click()
  await list.hover()
  await list.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  await expect(viewer.getByRole('group', { name: 'Video outputs', exact: true })).toContainText(/3\s*\/\s*3/)
  await expect.poll(() => viewer.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await viewer.getByRole('button', { name: 'Close', exact: true }).click()
  posterAvailable = true
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.setTabEditorKind(app.activeTab()!.id, 'app')
  })
  const appPoster = page.getByTestId('app-preview-surface').filter({ hasText: stillFrame })
  await expect(appPoster.locator('img')).toBeVisible()
  await expect(appPoster.locator('video')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('refused-video-app-dark.png'), animations: 'disabled' })
  posterAvailable = false
  await page.reload()
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.setTabEditorKind(app.activeTab()!.id, 'graph')
  })
  await installGraph(page)
  await expect(page.locator('.node-media-overlay[data-node-id="webm"] video')).toBeVisible()
  await expect(preview).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('refused-video-node-no-poster-dark.png'), animations: 'disabled' })
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.activeTab()!.store.dispatch({ command: 'previews.expose', params: { graphId: 'g0', nodeId: 'mp4' } })
    app.setTabEditorKind(app.activeTab()!.id, 'app')
  })
  const appRefusal = page.getByTestId('app-preview-surface').filter({ hasText: notice })
  await expect(appRefusal).toBeVisible()
  await expect(appRefusal).not.toContainText('Showing a still frame.')
  await expect(appRefusal).not.toContainText(reason)
  await expect(appRefusal.locator('img, video')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('refused-video-app-no-poster-dark.png'), animations: 'disabled' })
})

test('node playback survives a discarded preview cache when returning from App view', async ({ page }, testInfo) => {
  const clip = readFileSync(resolve(fixtureDir, 'visible-2s.webm'))
  await page.route('**/api/values*', async (route) => {
    const query = new URL(route.request().url()).searchParams
    if (query.get('outputId') === 'webm' && query.has('rendition')) {
      await route.fulfill({ contentType: 'video/webm', body: clip })
    } else await serveValue(route)
  })
  await page.evaluate(() => {
    window.__dinksterTest!.app.settings.set('execution.videoAutoplay', false)
    window.__dinksterTest!.app.settings.set('features.appView.enabled', true)
  })
  await installMediaProof(page)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -700, y: 0, scale: 1 }))
  const preview = page.locator('.node-media-overlay[data-node-id="webm"]')
  const video = preview.locator('video')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(0)
  const originalUrl = await video.getAttribute('src')
  const position = preview.getByRole('slider', { name: 'Video position', exact: true })
  await position.focus()
  await page.keyboard.press('Home')
  for (let index = 0; index < 73; index++) await page.keyboard.press('ArrowRight')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(0.73, 2)
  await preview.locator('.video-preview-picture').hover()
  await preview.getByRole('button', { name: 'Loop video', exact: true }).click()
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.setTabEditorKind(app.activeTab()!.id, 'app')
  })
  await expect(preview).toHaveCount(0)
  await expect(page.getByTestId('app-view')).toBeVisible()
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.setTabEditorKind(app.activeTab()!.id, 'graph')
  })
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -700, y: 0, scale: 1 }))
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(0)
  expect(await video.getAttribute('src')).not.toBe(originalUrl)
  await page.mouse.move(0, 0)
  await page.screenshot({ path: testInfo.outputPath('node-cache-return-dark.png'), animations: 'disabled' })
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(0.73, 2)
  await expect(video).toHaveJSProperty('paused', true)
  await expect(video).toHaveJSProperty('loop', false)
})

test('file drops over node players stay in the app and ignore nodes without file inputs', async ({ page }, testInfo) => {
  await installMediaProof(page)
  const before = await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc.graphs))
  for (const id of ['mp4', 'audio']) {
    const player = page.locator(`.node-media-overlay[data-node-id="${id}"]`).locator('video, audio')
    const accepted = await player.evaluate((element) => {
      const overlay = element.closest('.node-media-overlay')!
      const rect = overlay.getBoundingClientRect()
      const transfer = new DataTransfer()
      transfer.items.add(new File(['video'], 'dropped.mp4', { type: 'video/mp4' }))
      return ['dragenter', 'dragover', 'drop'].map((type) => {
        const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer,
          clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 })
        element.dispatchEvent(event)
        return event.defaultPrevented
      })
    })
    expect(accepted).toEqual([true, true, true])
  }
  expect(await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc.graphs))).toBe(before)
  await page.screenshot({ path: testInfo.outputPath('node-file-drop.png') })
})

test('sound controls fit the node and retain playback, seeking, looping and volume without diagnostic lines', async ({ page }, testInfo) => {
  const waveform = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 512; canvas.height = 128
    const context = canvas.getContext('2d')!
    context.fillStyle = 'white'
    for (let x = 0; x < 512; x += 4) {
      const peak = 8 + Math.abs(Math.sin(x * 0.07) * Math.cos(x * 0.019)) * 52
      context.fillRect(x, 64 - peak, 2, peak * 2)
    }
    return canvas.toDataURL('image/png').split(',')[1]!
  }), 'base64')
  for (const state of ['waveform', 'no-waveform', 'failure', 'batch'] as const) {
    if (state !== 'waveform') {
      await page.reload()
      await waitForWorkspaceReady(page)
    }
    await page.route('**/api/values*', (route) => serveValue(route, {
      ...(state === 'waveform' || state === 'batch' ? { waveform } : {}),
      failure: state === 'failure', batch: state === 'batch',
    }))
    await installGraph(page)
    await page.evaluate(() => {
      window.__dinksterTest!.renderer!.setViewport({ x: 200, y: -330, scale: 1 })
    })
    const preview = page.locator('.node-media-overlay[data-node-id="audio"]')
    const play = preview.getByRole('button', { name: 'Play audio' })
    const seek = preview.getByRole('slider', { name: 'Audio position' })
    const volume = preview.getByRole('slider', { name: 'Volume' })
    const loop = preview.getByRole('button', { name: 'Loop', exact: true })
    const element = preview.locator('audio')
    if (state === 'failure') {
      await expect(preview.getByRole('alert')).toHaveText('This sound cannot be played.')
      await expect(play).toHaveCount(0)
      await expect(seek).toHaveCount(0)
    } else {
      await expect(play).toBeEnabled()
      await expect.poll(() => element.evaluate((audio: HTMLAudioElement) => audio.readyState)).toBeGreaterThan(0)
      const loopFill = () => loop.evaluate((button) => getComputedStyle(button).backgroundColor)
      const restingFill = await loopFill()
      await loop.click()
      await expect(loop).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.move(0, 0)
      await expect.poll(loopFill).not.toBe(restingFill)
      expect(await loop.evaluate((button) => getComputedStyle(button).borderTopColor)).toBe('rgba(0, 0, 0, 0)')
      await loop.focus(); await page.keyboard.press('Space')
      await expect(loop).toHaveAttribute('aria-pressed', 'false')
      await preview.getByRole('button', { name: 'Volume', exact: true }).click()
      // The rail is visible; the upper hit padding is outside the compact preview.
      const volumeBounds = await volume.boundingBox()
      const gain = await element.evaluate((audio: HTMLAudioElement) => audio.volume)
      await volume.click({ position: { x: 2, y: volumeBounds!.height / 2 } })
      await expect(volume).toHaveAttribute('aria-valuenow', '0')
      await expect(element).toHaveJSProperty('muted', true)
      await expect(element).toHaveJSProperty('volume', gain)
      await page.screenshot({ path: testInfo.outputPath(`sound-volume-${state}.png`) })
      await volume.focus(); await page.keyboard.press('End'); await page.keyboard.press('ArrowLeft')
      await expect(element).toHaveJSProperty('muted', false)
      await expect(element).toHaveJSProperty('volume', 0.99)
      await seek.click({ position: { x: 10, y: 8 } })
      await expect.poll(() => seek.getAttribute('aria-valuenow')).not.toBe('0')
      await expect(play).toBeEnabled()
      await seek.focus(); await page.keyboard.press('Home')
      await expect(seek).toHaveAttribute('aria-valuenow', '0')
      await expect(play).toBeEnabled()
      for (const input of ['mouse', 'keyboard']) {
        await element.evaluate((audio: HTMLAudioElement) => {
          audio.addEventListener('playing', () => {
            audio.dataset['played'] = 'true'
            audio.closest('.audio-transport')!.querySelector<HTMLButtonElement>('[aria-label="Pause audio"]')!.click()
          }, { once: true })
          delete audio.dataset['played']
        })
        if (input === 'mouse') await play.click()
        else { await play.focus(); await page.keyboard.press('Enter') }
        await expect(element).toHaveAttribute('data-played', 'true')
        await expect(element).toHaveJSProperty('paused', true)
      }
      if (state === 'batch') {
        await preview.getByRole('button', { name: 'Next audio batch' }).click()
        await expect(preview).toContainText('2 of 4')
        await preview.getByRole('button', { name: 'Previous audio batch' }).focus()
        await page.keyboard.press('Enter')
        await expect(preview).toContainText('1 of 4')
      }
      await seek.focus(); await page.keyboard.press('Home')
      await expect(play).toBeEnabled()
    }
    await expect(preview).not.toContainText(/Not reported|Window preview|backend|Gain/)
    if (state === 'failure') await page.screenshot({ path: testInfo.outputPath('sound-failure-default.png') })
    await page.evaluate(() => {
      const layout = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'audio')!.layout
      window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'view.setNodeSize', params: {
        graphId: 'g0', nodeId: 'audio', size: { width: layout.minWidth, height: layout.minHeight },
      } })
    })
    await expect.poll(() => page.evaluate(() => {
      const layout = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'audio')!.layout
      return { width: layout.width - layout.minWidth, height: layout.height - layout.minHeight }
    })).toEqual({ width: 0, height: 0 })
    for (const scale of [1, 0.31]) {
      await page.evaluate((scale) => window.__dinksterTest!.renderer!.setViewport({ x: 250 - 50 * scale, y: 120 - 450 * scale, scale }), scale)
      if (state === 'failure') await expect(preview.getByRole('alert')).toBeVisible()
      else await expect(play).toBeVisible()
      const overflow = await preview.evaluate((overlay) => {
        const bounds = overlay.getBoundingClientRect()
        return Array.from(overlay.querySelectorAll('.audio-waveform, [role="alert"], .media-player-row, button, [role="slider"], .media-player-time')).filter((node) => {
          const rect = node.getBoundingClientRect()
          return rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5 || rect.bottom > bounds.bottom + 0.5
        }).map((node) => node.className)
      })
      expect(overflow).toEqual([])
      const clip = await page.evaluate(() => {
        const renderer = window.__dinksterTest!.renderer!
        const node = renderer.getScene().nodes.find((node) => node.id === 'audio')!
        const viewport = renderer.getViewport()
        const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
        return { x: canvas.left + node.x * viewport.scale + viewport.x - 12,
          y: canvas.top + node.y * viewport.scale + viewport.y - 12,
          width: node.layout.width * viewport.scale + 24, height: node.layout.height * viewport.scale + 24 }
      })
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.screenshot({ path: testInfo.outputPath(`sound-${state}-${scale}.png`), animations: 'disabled', clip })
      if (state === 'waveform' && scale === 1) {
        await element.evaluate((audio: HTMLAudioElement) => { audio.playbackRate = 0.0625; audio.currentTime = 0.4 })
        await play.click()
        const pause = preview.getByRole('button', { name: 'Pause audio' })
        await expect(pause).toBeVisible()
        await expect.poll(() => element.evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(false)
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await page.screenshot({ path: testInfo.outputPath('sound-playing-1.png'), animations: 'disabled', clip })
        await pause.click()
        await loop.click()
        await expect(loop).toHaveAttribute('aria-pressed', 'true')
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await page.screenshot({ path: testInfo.outputPath('sound-loop-on-1.png'), animations: 'disabled', clip })
        await loop.click()
        await seek.focus(); await page.keyboard.press('Home')
      }
    }
  }
})

for (const previewAvailable of [true, false]) {
test(`saved files retain original downloads with ${previewAvailable ? 'available' : 'failed'} associated images`, async ({ page }, testInfo) => {
  const originalRequests: string[] = []
  await page.route('**/api/assets/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/metadata')) {
      const digest = decodeURIComponent(url.pathname.split('/')[3]!)
      return route.fulfill({ json: { digest, metadata: { facts: { width: 1920, height: 1080 } } } })
    }
    if (route.request().url().includes('b'.repeat(64))) {
      await route.fulfill(previewAvailable
        ? { contentType: 'image/png', body: png }
        : { status: 410, body: 'Optional preview unavailable' })
    } else {
      originalRequests.push(route.request().url())
      await route.fulfill({ contentType: 'image/x-exr', body: 'original EXR bytes' })
    }
  })
  await installGraph(page, true)
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: -300, y: -300, scale: 1 })
  })
  await expect.poll(() => page.evaluate((available) => {
    const preview = window.__dinksterTest!.renderer!.getNodePreviews()['saved']
    return available
      ? preview?.image !== undefined && (preview.width ?? 0) > 0
      : preview?.status === 'failed' && preview.statusMessage === 'Preview unavailable'
  }, previewAvailable)).toBe(true)
  if (previewAvailable) {
    expect(await page.evaluate(() => {
      const preview = window.__dinksterTest!.renderer!.getNodePreviews()['saved']
      return { width: preview?.width, height: preview?.height }
    })).toEqual({ width: 1920, height: 1080 })
  }
  expect(originalRequests).toEqual([])
  const download = page.getByTestId('node-output-pager').getByRole('button', { name: 'More', exact: true })
  await expect(download).toHaveCount(1)
  const clip = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'saved')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + node.x * viewport.scale + viewport.x - 12,
      y: canvas.top + node.y * viewport.scale + viewport.y - 12,
      width: node.layout.width * viewport.scale + 24,
      height: node.layout.height * viewport.scale + 24,
    }
  })
  await page.screenshot({ path: testInfo.outputPath('saved-associated-preview.png'), animations: 'disabled', clip })
  // Download is drawn while the pointer is over the preview.
  const preview = (await download.locator('xpath=ancestor::*[@data-testid="node-output-pager"]').boundingBox())!
  const headingTop = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'saved')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return canvas.top + (node.y + node.layout.preview!.y) * viewport.scale + viewport.y
  })
  expect(preview.y).toBeCloseTo(headingTop, 1)
  await page.mouse.move(preview.x + preview.width / 2, preview.y + preview.height / 2)
  const downloaded = page.waitForEvent('download')
  await download.click()
  await page.getByRole('menuitem', { name: 'Download image' }).click()
  expect((await downloaded).suggestedFilename()).toBe('original.exr')
  expect(originalRequests).toHaveLength(1)
})
}

for (const source of ['node', 'Runs']) test(`${source} video keeps playing in its tab after canvas teardown`, async ({ page }, testInfo) => {
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.videoAutoplay', false))
  await page.route('**/api/assets/**', route => serveSavedVideo(route, 'video/webm', webm))
  await installGraph(page)
  const overlay = page.locator('.node-media-overlay[data-node-id="webm"]')
  if (source === 'node') {
    await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -700, y: 0, scale: 1 }))
    await overlay.hover()
    await overlay.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  } else await page.getByTestId('execution-row').first().locator('.output-file-tile').first().click()
  const modal = page.getByTestId('output-viewer')
  await expect.poll(() => modal.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1)
  const original = await modal.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc)
  await modal.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in Dinkster tab' }).click()
  await expect(modal).toHaveCount(0)
  await expect(overlay).toHaveCount(0)
  const player = page.locator('.viewer-stage .video-preview')
  await expect.poll(() => player.locator('video').evaluateAll(nodes => nodes.some(v => (v as HTMLVideoElement).readyState > 1))).toBe(true)
  await player.hover()
  await player.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => player.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.1)
  await page.screenshot({ path: testInfo.outputPath(`${source}-playing-tab.png`) })
  const tab = page.getByTestId('tab-bar').locator('.tab.active')
  await tab.hover()
  await tab.getByTestId('tab-close').click()
  await expect(player).toHaveCount(0)
  if (source === 'node') {
    expect(original).toMatch(/^blob:/)
    await expect.poll(() => page.evaluate(url => fetch(url).then(() => true, () => false), original)).toBe(false)
  }
})

test('Open on a node video or sound and a Runs press on a saved video or sound open the viewer', async ({ page }, testInfo) => {
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.videoAutoplay', false))
  // Saved files arrive untyped, as the engine serves them.
  await page.route('**/api/assets/**', (route) => route.request().url().includes('c'.repeat(64))
    ? route.fulfill({ contentType: 'application/octet-stream', body: audio })
    : serveSavedVideo(route, 'application/octet-stream', webm))
  const popups: string[] = []
  page.on('popup', (popup) => popups.push(popup.url()))
  await installGraph(page, false, undefined, true)
  await expect(page.locator('.node-media-overlay[data-node-id="audio"]')).toHaveCount(1, { timeout: 15_000 })
  const viewer = page.getByTestId('output-viewer')
  const stage = viewer.getByTestId('output-viewer-image')
  for (const kind of ['video', 'audio'] as const) {
    const overlay = page.locator(`.node-media-overlay[data-node-id="${kind === 'video' ? 'webm' : 'audio'}"]`)
    if (kind === 'video') await expect(overlay.locator('video')).toHaveJSProperty('videoWidth', 320)
    // Open stays keyboard reachable while it is not drawn at rest.
    await overlay.getByRole('button', { name: kind === 'video' ? 'More' : 'Open sound' }).focus()
    await page.keyboard.press('Enter')
    if (kind === 'video') {
      await expect(page.getByRole('menuitem', { name: 'Open in viewer' })).toBeVisible()
      await page.keyboard.press('Enter')
    }
    await expect(stage.locator(kind === 'video' ? 'video' : '.audio-transport')).toBeVisible()
    if (kind === 'video') await expect.poll(() => stage.locator('video').evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(1)
    await page.screenshot({ path: testInfo.outputPath(`viewer-node-${kind}.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)
  }
  const tiles = page.getByTestId('execution-row').first().locator('.output-file-tile')
  await expect(tiles).toHaveCount(3)
  await tiles.nth(2).click()
  await expect(stage.locator('.audio-transport')).toBeVisible()
  await expect(viewer.getByText('saved-sound.wav').first()).toBeVisible()
  // At the last item Next is drawn dimmed.
  await expect(viewer.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('viewer-runs-audio.png'), animations: 'disabled' })
  // Stepping back reaches the run's saved videos, as it reaches pictures.
  await viewer.getByRole('button', { name: 'Previous', exact: true }).click()
  await expect(stage.locator('video')).toBeVisible()
  await expect(viewer.getByText('saved-result-2.mp4').first()).toBeVisible()
  await expect.poll(() => stage.locator('video').evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(1)
  await page.screenshot({ path: testInfo.outputPath('viewer-runs-video.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await tiles.first().click()
  await expect(stage.locator('video')).toBeVisible()
  await expect(viewer.getByText('saved-result.mp4').first()).toBeVisible()
  await page.evaluate(() => {
    Object.assign(window, { dinksterDesktop: { saveFile: async () => { throw new Error('The download could not be completed.') } } })
  })
  const more = viewer.getByRole('button', { name: 'More', exact: true })
  await more.click()
  await page.getByRole('menuitem', { name: 'Download video', exact: true }).click()
  const refusal = viewer.getByRole('alert')
  await expect(refusal).toHaveText('The download could not be completed.')
  await expect(refusal).toBeVisible()
  await expect(more).toBeFocused()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await refusal.getByRole('button', { name: 'Dismiss refusal message' }).click()
  await expect(refusal).toHaveCount(0)
  await expect(stage.locator('video')).toBeVisible()
  expect(popups).toEqual([])
})

test('saved execution videos play their owning files with shared host controls', async ({ page }, testInfo) => {
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.videoAutoplay', false))
  await installMediaProof(page)
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'view.setNodeSize',
    params: { graphId: 'g0', nodeId: 'saved', size: { width: 420, height: 320 } },
  }))
  const savedOverlay = page.locator('.node-media-overlay[data-node-id="saved"]')
  const savedVideo = savedOverlay.locator('video')
  const savedControls = savedOverlay.getByRole('group', { name: 'Video preview controls' })
  await expect(savedControls.getByRole('button', { name: 'Play video' })).toBeVisible()
  await expect(savedVideo).toHaveCount(0)
  await savedControls.locator('.video-preview-picture').hover()
  await savedControls.getByRole('button', { name: 'Play video' }).click()
  await expect(savedVideo).toHaveCount(1)
  await expect(savedVideo).toHaveAttribute('src', /\/api\/assets\/[^/?#]+(?:[?#]|$)/)
  await expect(savedVideo).toHaveAttribute('preload', 'metadata')
  await expect(savedVideo).toHaveJSProperty('paused', false)
  await savedOverlay.hover()
  await savedOverlay.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Download video' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(savedControls.getByRole('button', { name: 'Next video' })).toHaveCount(0)
  await expect.poll(() => savedVideo.evaluate((node: HTMLVideoElement) => node.duration)).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Hide minimap' }).click()
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -300, y: -300, scale: 1 }))
  const box = await savedOverlay.boundingBox()
  if (box === null) throw new Error('saved video overlay has no bounds')
  await page.screenshot({
    path: testInfo.outputPath('saved-video-rendition.png'),
    animations: 'disabled',
    clip: {
      x: Math.max(0, box.x - 4),
      y: Math.max(0, box.y - 4),
      width: Math.min(1440 - Math.max(0, box.x - 4), box.width + 8),
      height: Math.min(900 - Math.max(0, box.y - 4), box.height + 8),
    },
  })
})

test('real media, controls, zoom transitions, forwarding, clipping, and cleanup', async ({ page }) => {
  await installMediaProof(page)
  await page.evaluate(() => {
    window.__dinksterTest!.app.settings.set('canvas.detailMode', 'fixed')
    window.__dinksterTest!.app.settings.set('canvas.detailMinPercent', 30)
  })
  const videos = page.locator('.node-media-overlay[data-media-kind="video"] video')
  const videoControls = page.locator('.node-media-overlay[data-media-kind="video"]').getByRole('group', { name: 'Video preview controls' })
  const audioElement = page.locator('.node-media-overlay[data-media-kind="audio"] audio')
  const saved = page.locator('.node-media-overlay[data-node-id="saved"]')
  await saved.locator('.video-preview-picture').hover()
  await saved.getByRole('button', { name: 'Play video' }).click()
  await expect(videos).toHaveCount(4)
  await expect(audioElement).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer as unknown as {
      getNodePreviews(): Record<string, { image?: unknown }>
    }
    return renderer.getNodePreviews()['image']?.image !== undefined
  })).toBe(true)
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer as unknown as {
      getNodeOutputTexts(): Record<string, { text: string }>
    }
    return renderer.getNodeOutputTexts()['text']?.text
  })).toBe('Recorded text wins')
  await expect.poll(() => audioElement.evaluate((node: HTMLAudioElement) => node.duration)).toBeGreaterThan(0)
  await expect(audioElement).toHaveJSProperty('paused', true)
  await expect(page.locator('.node-media-count')).toHaveCount(0)
  const captionBoundary = await page.evaluate((captionHeight) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'list')
    const preview = node?.layout.preview
    const overlay = document.querySelector<HTMLElement>('.node-media-overlay[data-node-id="list"]')
    if (node === undefined || preview === undefined || overlay === null) throw new Error('missing list preview geometry')
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      overlayTop: overlay.querySelector('.node-media-body')!.getBoundingClientRect().top,
      captionBottom: canvas.top + (node.y + preview.y + captionHeight) * viewport.scale + viewport.y,
    }
  }, previewCaptionHeight)
  expect(captionBoundary.overlayTop).toBeCloseTo(captionBoundary.captionBottom, 1)
  // Cold previews are read only when their row enters the canvas.
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: -390, scale: 1 }))
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getNodePreviews()['failed']?.status,
  )).toBe('unavailable')
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  await expect(page.locator('.node-media-overlay').filter({ has: page.locator('[src]') })).toHaveCount(5)
  await page.screenshot({ path: `${proofDir}/01-ready-mp4-webm-wav-list-failure.png`, animations: 'disabled' })

  // Observe playback and activate Pause in the same browser task so the
  // one-second fixture cannot end between the two transport assertions.
  const pauseOnPlayback = () => audioElement.evaluate((node: HTMLAudioElement) => {
    delete node.dataset['playingBeforePause']
    delete node.dataset['pausedByControl']
    node.addEventListener('playing', () => {
      node.dataset['playingBeforePause'] = String(!node.paused)
      const pause = node.closest('.audio-transport')?.querySelector<HTMLButtonElement>('button[aria-label="Pause audio"]')
      if (!pause?.checkVisibility()) throw new Error('playing audio has no visible Pause control')
      pause.click()
      node.dataset['pausedByControl'] = String(node.paused)
    }, { once: true })
  })
  const play = page.getByRole('button', { name: 'Play audio' })
  await pauseOnPlayback()
  await play.focus()
  await page.keyboard.press('Enter')
  await expect(audioElement).toHaveAttribute('data-playing-before-pause', 'true')
  await expect(audioElement).toHaveAttribute('data-paused-by-control', 'true')
  await expect(audioElement).toHaveJSProperty('paused', true)
  await audioElement.evaluate((node: HTMLAudioElement) => {
    node.currentTime = 0
    node.dispatchEvent(new Event('timeupdate'))
  })
  const seek = page.getByRole('slider', { name: 'Audio position' })
  let releaseWindow!: () => void
  let requestedWindow!: () => void
  const pendingWindow = new Promise<void>((resolve) => { releaseWindow = resolve })
  const windowRequested = new Promise<void>((resolve) => { requestedWindow = resolve })
  await page.route('**/api/values*', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('outputId') === 'audio' && Number(url.searchParams.get('window')?.split(',')[0]) > 0) {
      requestedWindow()
      await pendingWindow
    }
    await serveValue(route)
  })
  await seek.focus()
  await page.keyboard.press('ArrowRight')
  try {
    await windowRequested
    await audioElement.evaluate((node) => node.dispatchEvent(new Event('timeupdate')))
    await expect(seek).toHaveAttribute('aria-valuenow', '0.01')
    await page.screenshot({ path: `${proofDir}/02-pending-audio-seek.png`, animations: 'disabled' })
  } finally {
    releaseWindow()
  }
  await expect(page.getByRole('button', { name: 'Play audio' })).toBeEnabled()
  await expect(seek).toHaveAttribute('aria-valuenow', '0.01')
  await pauseOnPlayback()
  await page.getByRole('button', { name: 'Play audio' }).click()
  await expect(audioElement).toHaveAttribute('data-playing-before-pause', 'true')
  await expect(audioElement).toHaveAttribute('data-paused-by-control', 'true')
  await expect(audioElement).toHaveJSProperty('paused', true)
  await videoControls.first().focus()
  await expect(videoControls.first()).toBeFocused()
  await videos.first().evaluate((video: HTMLVideoElement) => video.pause())
  await videoControls.first().hover()
  await videoControls.first().getByRole('button', { name: 'Play video', exact: true }).click()
  await expect(videos.first()).toHaveJSProperty('paused', false)
  await page.screenshot({ path: `${proofDir}/02-keyboard-transport.png`, animations: 'disabled' })

  const beforeResize = await page.locator('.node-media-overlay[data-media-kind="video"]').first().boundingBox()
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'view.setNodeSize',
      params: { graphId: 'g0', nodeId: 'mp4', size: { width: 360, height: 240 } },
    })
  })
  await expect.poll(async () => (await page.locator('.node-media-overlay[data-media-kind="video"]').first().boundingBox())?.height)
    .toBeLessThan(beforeResize!.height)
  await page.screenshot({ path: `${proofDir}/03-resize-region.png`, animations: 'disabled' })

  const before = await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  await page.locator('.node-media-overlay').first().dispatchEvent('wheel', { deltaY: 120, clientX: 200, clientY: 200 })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getViewport().scale)).not.toBe(before.scale)

  for (const scale of [1.5, 1, 0.75, 0.6, 0.5, 0.3, 0.29]) {
    await page.evaluate((value) => window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 15, scale: value }), scale)
    if (scale >= 0.3) {
      await expect(videoControls.first().getByRole('button', { name: /^(Play|Pause) video$/ })).toBeVisible()
    } else {
      await expect(page.locator('.node-media-overlay')).toHaveCount(0)
    }
    await page.screenshot({ path: `${proofDir}/04-zoom-${String(scale).replace('.', '_')}.png`, animations: 'disabled' })
  }

  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -200, y: 0, scale: 1 }))
  await expect(page.locator('.node-media-overlay').first()).not.toHaveCSS('clip-path', 'inset(0px 0px 0px 0px)')
  await page.screenshot({ path: `${proofDir}/05-clipped-overlay.png`, animations: 'disabled' })
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -2000, y: -2000, scale: 1 }))
  await expect(page.locator('.node-media-overlay')).toHaveCount(0)
  await page.screenshot({ path: `${proofDir}/06-offscreen-cleanup.png`, animations: 'disabled' })
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  await expect(page.locator('.node-media-overlay')).toHaveCount(5)

  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.store.dispatch({ command: 'graph.deleteItems', params: { graphId: 'g0', nodeIds: ['list'], linkIds: [] } })
  })
  await expect.poll(() => page.evaluate(() =>
    Object.hasOwn(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes, 'list'),
  )).toBe(false)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'list'),
  )).toBe(false)
  await expect(page.locator('.node-media-overlay[data-node-id="list"]')).toHaveCount(0)
  await page.screenshot({ path: `${proofDir}/07-node-delete-cleanup.png`, animations: 'disabled' })

  await page.getByRole('button', { name: 'Play audio' }).click()
  await expect(audioElement).toHaveJSProperty('paused', false)
  await audioElement.evaluate((node: HTMLAudioElement) => {
    (window as unknown as { proofAudio: HTMLAudioElement }).proofAudio = node
  })
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'media-proof-empty', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: {} } } },
    }, 'Empty Proof Tab')
  })
  await expect(page.locator('.node-media-overlay')).toHaveCount(0)
  expect(await page.evaluate(() =>
    (window as unknown as { proofAudio: HTMLAudioElement }).proofAudio.paused,
  )).toBe(true)
  await page.screenshot({ path: `${proofDir}/08-tab-switch-cleanup.png`, animations: 'disabled' })
})

test('visible media DOM stays capped while focused, playing, and selected previews remain mounted', async ({ page }, testInfo) => {
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('execution.videoAutoplay', false))
  await page.evaluate(async () => {
    const count = 30
    window.__dinksterTest!.app.registerSchemas([{
      type: 'ProofMp4', displayName: 'ProofMp4', category: 'proof', source: 'v3', isOutputNode: true,
      body: [{ kind: 'output', id: 'mp4', type: { kind: 'concrete', name: 'VIDEO' }, preview: true }],
    }])
    const nodes = Object.fromEntries(Array.from({ length: count }, (_, index) => {
      const id = `media-${index}`
      return [id, { id, type: 'ProofMp4', values: {} }]
    }))
    const positions = Object.fromEntries(Object.keys(nodes).map((id, index) => [id, {
      position: { x: 10 + index % 6 * 405, y: Math.floor(index / 6) * 285 },
      size: { width: 400, height: 280 },
      video: { loop: true, muted: true, autoplay: false },
    }]))
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'dense-media-proof', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 40 } },
      view: { graphs: { g0: { nodes: positions } } },
    } as never, 'Dense Media Proof')
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error(`compile failed: ${JSON.stringify(compiled?.diagnostics)}`)
    const ref = { connection: compiled.artifact.connection, prompt: 'dense-media-proof-job' }
    const store = app.store as unknown as {
      register(execution: { connection: string; prompt: string }, artifact: unknown, now: number): void
      apply(event: unknown): void
      hydrateArtifacts(execution: { connection: string; prompt: string }, artifacts: readonly unknown[]): void
    }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({
      kind: 'nodeStates', execution: ref, timestamp: Date.now(),
      nodes: Object.fromEntries(Object.keys(nodes).map((id) => [id, {
        state: 'done',
        outputs: { mp4: { typeId: 'VIDEO', fingerprint: 'proof-mp4' } },
      }])),
    })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 20, scale: 0.5 })
  })

  const overlays = page.locator('.node-media-overlay')
  await expect.poll(() => page.evaluate(() => Object.keys(
    window.__dinksterTest!.renderer!.getNodePreviews(),
  ).filter((id) => id.startsWith('media-')).length)).toBe(30)
  await expect.poll(() => page.evaluate(() => Object.entries(
    window.__dinksterTest!.renderer!.getNodePreviews(),
  ).filter(([id, preview]) => id.startsWith('media-') && preview.src !== undefined).length)).toBe(30)
  await page.getByRole('button', { name: 'Hide minimap' }).click()
  const railToggle = page.getByRole('button', { name: 'Toggle right rail' })
  if (await railToggle.getAttribute('aria-pressed') === 'true') await railToggle.click()
  await expect(overlays).toHaveCount(24, { timeout: 15_000 })
  const retained = page.locator('.node-media-overlay[data-node-id="media-23"]')
  const retainedVideo = retained.locator('video')
  const retainedControls = retained.getByRole('group', { name: 'Video preview controls' })
  await retainedControls.focus()
  await expect(retainedControls).toBeFocused()
  await retainedVideo.evaluate((element) => {
    (window as unknown as { retainedMediaElement: Element }).retainedMediaElement = element
  })
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['media-29']))
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.controller!.getSelection().has('media-29'),
  )).toBe(true)
  await expect(overlays).toHaveCount(24)
  await expect(retained).toHaveCount(1)
  await expect(page.locator('.node-media-overlay[data-node-id="media-29"]')).toHaveCount(1)
  await expect(page.locator('.node-media-overlay[data-node-id="media-22"]')).toHaveCount(0)

  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'view.setNodeSize',
      params: { graphId: 'g0', nodeId: 'media-23', size: { width: 180, height: 176 } },
    })
  })
  expect(await page.evaluate(() =>
    (window as unknown as { retainedMediaElement: Element }).retainedMediaElement ===
      document.querySelector('.node-media-overlay[data-node-id="media-23"] video'),
  )).toBe(true)

  await retainedVideo.evaluate((video: HTMLVideoElement) => video.play())
  await expect(retainedVideo).toHaveJSProperty('paused', false)
  await page.getByTestId('graph-canvas').focus()
  await expect(retained).toHaveCount(1)
  await expect(retainedVideo).toHaveJSProperty('paused', false)
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection([]))
  await page.screenshot({ path: testInfo.outputPath('bounded-media-overlays.png'), animations: 'disabled' })

  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.store.dispatch({ command: 'graph.deleteItems', params: { graphId: 'g0', nodeIds: ['media-23'], linkIds: [] } })
  })
  await expect(retained).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  await expect(overlays).toHaveCount(24)
  await expect(retained).toHaveCount(0)
  await expect(page.locator('.node-media-overlay[data-node-id="media-22"]')).toHaveCount(1)
})

test('output pager cap retains focused, selected, and open-viewer roots without remounts or stale keys', async ({ page }) => {
  await page.route('**/api/assets/**', (route) => route.fulfill({ contentType: 'image/png', body: png }))
  await page.evaluate(async () => {
    const count = 30
    window.__dinksterTest!.app.registerSchemas([{
      type: 'ProofPagedImage', displayName: 'ProofPagedImage', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'output', id: 'images', type: { kind: 'list', element: { kind: 'asset', element: { kind: 'concrete', name: 'IMAGE' } } } }],
    }])
    const nodes = Object.fromEntries(Array.from({ length: count }, (_, index) => {
      const id = `pager-${index}`
      return [id, { id, type: 'ProofPagedImage', title: `Pager ${index}`, values: {} }]
    }))
    const positions = Object.fromEntries(Object.keys(nodes).map((id, index) => [id, {
      position: { x: 10 + index % 6 * 12, y: 30 + Math.floor(index / 6) * 12 },
      size: { width: 520, height: 420 },
      previewFolded: false,
    }]))
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'dense-pager-proof', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 40 } },
      view: { graphs: { g0: { nodes: positions } } },
    } as never, 'Dense Pager Proof')
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error(`compile failed: ${JSON.stringify(compiled?.diagnostics)}`)
    const ref = { connection: compiled.artifact.connection, prompt: 'dense-pager-proof-job' }
    const store = app.store as unknown as {
      register(execution: { connection: string; prompt: string }, artifact: unknown, now: number): void
      apply(event: unknown): void
    }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({
      kind: 'nodeStates', execution: ref, timestamp: Date.now(),
      nodes: Object.fromEntries(Object.keys(nodes).map((id) => [id, { state: 'done' }])),
    })
    for (const id of Object.keys(nodes)) {
      store.apply({
        kind: 'nodeOutput', execution: ref, runtimeNodeId: id, timestamp: Date.now(),
        output: { images: {
          typeId: 'list<asset<IMAGE>>',
          elements: [0, 1, 2].map((pageIndex) => ({
            typeId: 'asset<IMAGE>',
            meta: {
              digest: `blake3:${(Number(id.slice('pager-'.length)) * 3 + pageIndex).toString(16).padStart(64, '0')}`,
              mediaType: 'image/png', name: `${id}-${pageIndex}.png`,
            },
          })),
        } },
      })
    }
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.75 })
  })

  const pagers = page.locator('.node-output-pager')
  await page.getByRole('button', { name: 'Hide minimap' }).click()
  const railToggle = page.getByRole('button', { name: 'Toggle right rail' })
  if (await railToggle.getAttribute('aria-pressed') === 'true') await railToggle.click()
  await expect(pagers).toHaveCount(24, { timeout: 15_000 })
  const pagerFor = (index: number) => page.locator('.node-output-pager', {
    has: page.getByRole('group', { name: `Pager ${index} execution images` }),
  })
  const retained = pagerFor(23)
  await retained.getByRole('button', { name: 'Next image for Pager 23' }).focus()
  await retained.evaluate((element) => {
    (window as unknown as { retainedOutputPager: Element }).retainedOutputPager = element
  })
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['pager-29']))
  await expect(pagers).toHaveCount(24)
  await expect(retained).toHaveCount(1)
  await expect(pagerFor(29)).toHaveCount(1)
  await expect(pagerFor(22)).toHaveCount(0)

  await retained.getByRole('button', { name: 'Next image for Pager 23' }).press('Enter')
  await expect(retained.getByLabel('Image 2 of 3 for Pager 23')).toBeVisible()
  expect(await page.evaluate(() =>
    (window as unknown as { retainedOutputPager: Element }).retainedOutputPager ===
      Array.from(document.querySelectorAll('.node-output-pager')).find((element) =>
        element.querySelector('[aria-label="Pager 23 execution images"]') !== null),
  )).toBe(true)

  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.store.dispatch({ command: 'graph.deleteItems', params: { graphId: 'g0', nodeIds: ['pager-23'], linkIds: [] } })
  })
  await expect(retained).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  await expect(pagers).toHaveCount(24)
  await expect(retained).toHaveCount(0)
  await expect(pagerFor(22)).toHaveCount(1)

  await pagerFor(29).getByRole('button', { name: 'More', exact: true }).press('Enter')
  await page.getByRole('menuitem', { name: 'Open in viewer' }).press('Enter')
  await expect(page.getByTestId('output-viewer')).toBeVisible()
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection([]))
  await expect(pagerFor(29)).toHaveCount(1)
  await page.getByTestId('output-viewer').getByTestId('modal-close').click()
  await page.getByTestId('graph-canvas').focus()
  await expect(pagerFor(29)).toHaveCount(0)
  await expect(pagerFor(24)).toHaveCount(1)
})

test('editors and media stay usable until the configured node details cutoff', async ({ page }, info) => {
  await page.route('**/api/mounts', (route) => route.fulfill({ json: {
    mountChangesAllowed: false, activeOutputMount: 'output', mounts: [{ id: 'output', mode: 'readwrite', state: 'ready' }],
  } }))
  await page.route('**/api/models/settings?*', (route) => route.fulfill({ json: {
    settings: { version: 1, downloadLocation: null, locations: [] },
    locations: [], revision: 'zoom-proof', project: 'default', changesAllowed: true,
    restartRequired: false, pendingRemovals: [],
  } }))
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const concrete = (name: string) => ({ kind: 'concrete' as const, name })
    app.registerSchemas([
      { type: 'ZoomCurve', displayName: 'Curve editor', category: 'test', source: 'v3', isOutputNode: true, body: [
        { kind: 'input', id: 'curve', type: concrete('CURVE'), optional: false,
          widget: { widgetType: 'CURVE', options: { histogram: 'histogram' } } },
        { kind: 'input', id: 'histogram', type: concrete('HISTOGRAM'), optional: true },
      ] },
      { type: 'ZoomSave', displayName: 'Save target', category: 'test', source: 'v3', isOutputNode: true, body: [
        { kind: 'input', id: 'target', type: concrete('SAVE_TARGET'), optional: false,
          widget: { widgetType: 'SAVE_TARGET', options: {} } },
      ] },
    ])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'editor-zoom', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nodes: {
        curve0: { id: 'curve0', type: 'ZoomCurve', values: {
          curve: { interpolation: 'linear', points: [{ position: 0, value: 0.1 }, { position: 0.4, value: 0.6 }, { position: 1, value: 0.9 }] },
        } }, save: { id: 'save', type: 'ZoomSave', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: {
        curve0: { position: { x: 40, y: 60 }, editors: { curve: { unfolded: true } } },
        save: { position: { x: 400, y: 60 }, editors: { target: { unfolded: true } } },
      } } } },
    }, 'Editor zoom')
    app.settings.set('canvas.detailMode', 'fixed')
    app.settings.set('canvas.detailMinPercent', 30)
    window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 0.4 })
  })
  const curve = page.locator('.node-editor-space-overlay[data-node-id="curve0"]')
  const save = page.locator('.node-editor-space-overlay[data-node-id="save"]')
  for (const scale of [0.75, 0.71, 0.5, 0.31, 0.3]) {
    await page.evaluate((scale) => window.__dinksterTest!.renderer!.setViewport({ x: 60, y: 60, scale }), scale)
    await page.screenshot({ path: info.outputPath(`editors-${Math.round(scale * 100)}.png`) })
    await expect(curve.locator('circle.dinkster-canvas-curve-point')).toHaveCount(3)
    const point = curve.locator('circle.dinkster-canvas-curve-point').nth(1)
    const box = await point.boundingBox()
    if (!box) throw new Error('curve point is not drawn')
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.curve0!.values.curve)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 6, box.y + box.height / 2 - 4, { steps: 3 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.curve0!.values.curve)).not.toEqual(before)
    const prefix = save.getByRole('textbox')
    await prefix.fill(`zoom-${scale}`)
    await prefix.press('Enter')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.save!.values.target)).toMatchObject({ prefix: `zoom-${scale}` })
  }
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 60, y: 60, scale: 0.29 }))
  await expect(page.locator('.node-editor-space-overlay')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('editors-29.png') })
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('canvas.detailMinPercent', 20))
  await expect(curve).toBeVisible()
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('canvas.detailMinPercent', 50))
  await expect(curve).toHaveCount(0)
  await installMediaProof(page)
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('canvas.detailMinPercent', 30))
  const audio = page.locator('.node-media-overlay[data-media-kind="audio"]')
  for (const scale of [0.71, 0.5, 0.31]) {
    await page.evaluate((scale) => window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale }), scale)
    const seek = audio.getByRole('slider', { name: 'Audio position' })
    await expect(seek).toBeVisible()
    const before = await seek.getAttribute('aria-valuenow')
    await seek.focus()
    await seek.press('ArrowRight')
    await expect(seek).not.toHaveAttribute('aria-valuenow', before!)
    const video = page.locator('.node-media-overlay[data-node-id="mp4"]')
    await video.locator('.video-preview-picture').hover()
    await video.getByRole('button', { name: 'Volume', exact: true }).click()
    await video.getByRole('slider', { name: 'Volume', exact: true }).press('Home')
    await expect(video.locator('video')).toHaveJSProperty('muted', true)
    await page.keyboard.press('Escape')
    await audio.getByRole('button', { name: 'Play audio', exact: true }).click()
    await expect(audio.locator('audio')).toHaveJSProperty('paused', false)
    await audio.getByRole('button', { name: 'Pause audio', exact: true }).click()
    await expect(audio.locator('audio')).toHaveJSProperty('paused', true)
    await page.screenshot({ path: info.outputPath(`media-${Math.round(scale * 100)}.png`) })
  }
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 0.29 }))
  await expect(page.locator('.node-media-overlay')).toHaveCount(0)
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('canvas.detailMinPercent', 20))
  await expect(audio.getByRole('slider', { name: 'Audio position' })).toBeVisible()
})
