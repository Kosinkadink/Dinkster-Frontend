/**
 * createPreviewLoader unit tests: source selection (running frame vs output
 * thumbnail precedence, occurrence filtering, latest-frame-wins), resolve's
 * decode-once cache + in-flight dedupe + bounded eviction (ImageBitmap
 * close), and the peek negative cache (definitive misses remembered,
 * transient failures retryable, key changes retry naturally).
 */
import { describe, expect, it, vi } from 'vitest'
import type { NodePreview } from '@dinkster/canvas'
import { assetRenditionUrl, fetchMediaBlob, DinksterConnection, DinksterValuesClient, type ExecutionState, type FetchLike } from '@dinkster/client'
import { assetView } from '../src/asset-content.js'
import { asConnectionId, asPromptId, elaborateInterface, hasPreviewSurface, type NodeSchema } from '@dinkster/core'
import { createPreviewLoader, deriveNodePreviewSurface, type PreviewLoader, type PreviewSource } from '../src/node-previews.js'
import '../src/locale.js'

const exec = (over: {
  /** Flat one-frame-per-node shorthand, stored under the frame's stream key. */
  previews?: Record<string, { payload: unknown; timestamp: number; channel?: string; stream?: string }>
  /** Full per-stream shape for multi-stream nodes. */
  previewsByStream?: ExecutionState['previews']
  outputs?: Record<string, Record<string, unknown>>
  artifacts?: ExecutionState['artifacts']
}): ExecutionState =>
  ({
    ref: { connection: 'c1', prompt: 'p1' },
    key: 'k1',
    previews:
      over.previewsByStream ??
      Object.fromEntries(
        Object.entries(over.previews ?? {}).map(([id, f]) => [
          id,
          { [f.stream ?? '']: { channel: 'comfy/preview-image', ...f } },
        ]),
      ),
    outputs: over.outputs ?? {},
    artifacts: over.artifacts ?? [],
  }) as unknown as ExecutionState

function engine(baseUrl: string) {
  return new DinksterConnection({ id: asConnectionId(baseUrl), baseUrl, clientId: 'test' })
}
const backend = engine('http://backend')
const mediaUrl = (digest: string) => assetView(backend, digest)!.url

it('binds generic rendition reads through body completion to just their issuing connection', async () => {
  const digest = `blake3:${'b'.repeat(64)}`
  const first = engine('http://backend')
  const url = assetView(first, digest)!.url
  const stream = new TransformStream<Uint8Array, Uint8Array>()
  const writer = stream.writable.getWriter()
  const read = fetchMediaBlob(assetRenditionUrl(url, 'thumbnail'), { fetchFn: async () => new Response(stream.readable) })
  await writer.write(new Uint8Array([1]))
  first.assetAuthority.reset()
  await expect(read).rejects.toMatchObject({ name: 'AbortError' })
  const fetchFn = vi.fn(async () => new Response('ok'))
  await expect(fetchMediaBlob(url, { fetchFn })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(fetchMediaBlob(first.assetUrl(digest), { fetchFn })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(fetchMediaBlob(assetRenditionUrl(first.assetUrl('clip'), 'thumbnail'), { fetchFn })).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetchFn).not.toHaveBeenCalled()
  expect(await (await fetchMediaBlob(mediaUrl(digest), { fetchFn })).blob.text()).toBe('ok')
})

const loader = (over?: { onDecoded?: () => void; renderModel3dPoster?: (src: string) => Promise<{ image: CanvasImageSource; width: number; height: number }> }) =>
  createPreviewLoader({
    assetUrlForExecution: (_ref, digest) => mediaUrl(digest),
    assetUrlForInput: mediaUrl,
    fetchRecordedOutput: async () => new Response(new Uint8Array([1, 2, 3])),
    onDecoded: over?.onDecoded ?? (() => {}),
    ...(over?.renderModel3dPoster !== undefined ? { renderModel3dPoster: over.renderModel3dPoster } : {}),
  })

const preview = (): NodePreview => ({ image: {} as CanvasImageSource, width: 1, height: 1 })

const flush = () => new Promise((r) => setTimeout(r, 0))

it.each([[64, 1024], [65, 1024], [160, 512], [161, 512]] as const)(
  'settles %i pictures of width %i and admits deferred pictures when demand shrinks', async (count, side) => {
    let closed = 0
    class Bitmap {
      width = side
      height = side
      close() { closed++ }
    }
    vi.stubGlobal('ImageBitmap', Bitmap)
    const l = loader()
    const load = vi.fn(async () => ({ image: new Bitmap() as ImageBitmap, width: side, height: side }))
    const sources = Array.from({ length: count }, (_, i) => ({ key: String(i), load }))
    const pass = () => sources.filter(source => {
      l.resolve(source)
      return !l.resolve(source)
    })
    try {
      pass()
      await flush()
      const missing = pass()
      for (let i = 0; i < 8; i++) {
        await flush()
        expect(pass()).toEqual(missing)
      }
      expect(load).toHaveBeenCalledTimes(count)
      expect(missing).toHaveLength(count - (side === 1024 ? 64 : 160))
      expect(closed).toBe(missing.length)
      if (missing.length) {
        await flush()
        l.resolve(missing[0]!)
        await flush()
        l.resolve(missing[0]!)
        await flush()
        expect(l.resolve(missing[0]!)?.image).toBeDefined()
      }
    } finally { l.dispose(); vi.unstubAllGlobals() }
    expect(closed).toBe(load.mock.calls.length)
  },
)

const outputImage = (name: string) => ({
  typeId: 'ASSET', fingerprint: `blake3:${'d'.repeat(64)}`,
  meta: { digest: `blake3:${'d'.repeat(64)}`, mediaType: 'image/png', name },
})

describe('input preview recovery', () => {
  it.each(['audio', 'video'] as const)('isolates same-URL %s and rejects obsolete completions', async (kind) => {
    let principalRevision = 'alice'
    let access = 'available'
    const checks: string[][] = []
    const connect = (id: string, project: string) => new DinksterConnection({
      id: asConnectionId(id), baseUrl: 'http://backend', clientId: 'test', project,
      fetchFn: async (url, init) => {
        if (url.endsWith('/assets/access')) {
          const digests: string[] = JSON.parse(String(init?.body)).digests
          checks.push(digests)
          return Response.json({ assets: digests.map(d => ({ digest: d, status: d === digest ? access : 'available' })) })
        }
        return Response.json({ principalRevision, available: true, canStartSignIn: true,
          signInUnavailableReason: null, signedIn: true, profile: null, signIn: { state: 'idle' } })
      },
    })
    let connection = connect('first', 'one')
    await connection.api.identity.account()
    const digest = `blake3:${'a'.repeat(64)}`
    const mime = kind === 'audio' ? 'audio/wav' : 'video/mp4'
    const saved = exec({ artifacts: [{ nodeId: 'save', digest, mediaType: mime, name: 'same', size: 1, virtualPath: 'same' }] })
    const onDecoded = vi.fn()
    const view = () => assetView(connection, digest)
    const l = createPreviewLoader({
      assetUrlForInput: () => view()?.url, assetUrlForExecution: () => view()?.url ?? '',
      executionConnection: () => connection,
      inputImage: () => ({ scope: view()!.key, authority: view()!.signal, load: async () => new Blob([view()!.key]) }),
      inputVideoAvailable: async () => true, fetchRecordedOutput: async () => new Response(view()!.key), onDecoded,
    })
    const source = () => l.inputAssetSource!(digest, mime, kind)!
    try {
      for (const change of ['user', 'project', 'backend', 'permission', 'dispose']) {
        const before = source()
        const recorded = l.sourceFor(saved, ['save'], false)!
        l.resolve(before)
        await flush()
        const ready = l.resolve(before)
        expect(ready?.kind).toBe(kind)
        if (kind === 'audio') expect(await (await fetch(ready!.src!)).text()).toBe(view()!.key)
        let finish!: (preview: NodePreview) => void
        l.resolve({ ...before, key: before.key + ':late', load: () => new Promise(resolve => { finish = resolve }) })
        onDecoded.mockClear()
        if (change === 'permission') {
          const other = `blake3:${'b'.repeat(64)}`
          const retained = assetView(connection, other)!
          for (let i = 0; i < 160; i++) connection.ingest({ type: 'mounts_changed', catalogOnly: true })
          await flush()
          expect(checks).toHaveLength(0)
          for (access of ['pending', 'scanning', 'unavailable', 'available']) {
            connection.ingest({ type: 'mounts_changed' })
            await flush()
            expect(checks.at(-1)).toEqual([digest, other])
            expect(l.resolve(source())).toBe(ready)
            expect(l.sourceFor(saved, ['save'], false)!.key).toBe(recorded.key)
          }
          access = 'denied'
          connection.ingest({ type: 'library_changed', kinds: ['revoke'] })
          await flush()
          expect(view()).toBeUndefined()
          expect(retained.current()).toBe(true)
        }
        if (change === 'user') { principalRevision = 'bob'; await connection.api.identity.account() }
        if (change === 'project') connection = connect('first', 'two')
        if (change === 'backend') connection = connect('second', 'two')
        if (change === 'dispose') l.dispose()
        const src = URL.createObjectURL(new Blob(['obsolete']))
        finish({ src, kind, mime })
        await flush()
        expect(onDecoded, change).not.toHaveBeenCalled()
        await expect(fetch(src)).rejects.toThrow()
        expect(l.resolve(before), change).toBeUndefined()
        await expect(recorded.download!.load!(new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' })
        if (change === 'dispose') break
        if (change === 'permission') {
          access = 'available'
          connection.ingest({ type: 'mounts_changed' })
          await flush()
        }
        expect(source().key, change).not.toBe(before.key)
        expect(l.sourceFor(saved, ['save'], false)!.key, change).not.toBe(recorded.key)
        expect(l.resolve(source()), change).toBeUndefined()
      }
    } finally { l.dispose() }
  })

  function stubPngCanvas() {
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return { drawImage() {} } }
      async convertToBlob() { return new Blob([], { type: 'image/png' }) }
    })
  }

  it.each([
    ['network', false], ['server', false], ['network', true], ['server', true],
  ])('retries a temporary %s failure on the next availability event (edited: %s)', async (failure, edited) => {
    let reads = 0
    if (edited) stubPngCanvas()
    if (edited) vi.stubGlobal('createImageBitmap', async () => ({ width: 8, height: 6, close() {} }))
    const l = createPreviewLoader({
      assetUrlForExecution: () => '', assetUrlForInput: () => 'http://backend/temporary', onDecoded: () => {},
      fileFacts: async () => ({ width: 8, height: 6 }),
      fetchRecordedOutput: async () => {
        reads += 1
        if (reads < 3) {
          if (failure === 'network') throw new TypeError('Failed to fetch')
          return new Response('', { status: 503 })
        }
        return new Response(new Uint8Array([1]))
      },
    })
    const source = edited
      ? l.inputAssetSource!('temporary', 'image/png', 'image', [{ kind: 'trim', unit: 'time', start: 0, length: 0 }])!
      : l.inputAssetSource!('temporary', 'audio/wav', 'audio')!
    const signal = new AbortController().signal
    try {
      l.resolve(source)
      await flush()
      await l.retryAvailableInputs(async () => ['temporary'], signal)
      l.resolve(source)
      await flush()
      expect(reads).toBe(2)
      await l.retryAvailableInputs(async () => ['temporary'], signal)
      l.resolve(source)
      await flush()
      expect(edited ? l.resolve(source)?.image : l.resolve(source)?.src).toBeDefined()
      expect(reads).toBe(3)
    } finally { l.dispose(); vi.unstubAllGlobals() }
  })

  it('does not cache an edited preview failure while picture facts are unanswered', async () => {
    let facts: { width: number; height: number } | undefined
    stubPngCanvas()
    vi.stubGlobal('createImageBitmap', async () => ({ width: 8, height: 6, close() {} }))
    const l = createPreviewLoader({
      assetUrlForExecution: () => '', assetUrlForInput: () => 'http://backend/edited', onDecoded: () => {},
      fileFacts: async () => facts,
      fetchRecordedOutput: async () => new Response(new Uint8Array([1])),
    })
    const source = l.inputAssetSource!('edited', 'image/png', 'image', [{ kind: 'trim', unit: 'time', start: 0, length: 0 }])!
    try {
      l.resolve(source)
      await flush()
      facts = { width: 8, height: 6 }
      await vi.waitFor(() => expect(l.resolve(source)?.image).toBeDefined())
    } finally { l.dispose(); vi.unstubAllGlobals() }
  })

  it('retries confirmed available failures without rereading decoded or still-missing inputs', async () => {
    const held = new Set(['ready'])
    let broken = true
    const reads: string[] = []
    const l = createPreviewLoader({
      assetUrlForExecution: () => '',
      assetUrlForInput: (digest) => `http://backend/${digest}`,
      fetchRecordedOutput: async (url) => {
        const digest = url.split('/').at(-1)!
        reads.push(digest)
        return held.has(digest) && !(digest === 'broken' && broken)
          ? new Response(new Uint8Array([1])) : new Response('', { status: 404 })
      },
      onDecoded: () => {},
    })
    const sources = ['ready', 'later', 'missing', 'broken'].map((digest) => l.inputAssetSource!(digest, 'audio/wav', 'audio')!)
    try {
      sources.forEach((source) => l.resolve(source))
      await flush()
      const ready = l.resolve(sources[0]!)
      expect(ready?.src).toBeDefined()
      const signal = new AbortController().signal
      await l.retryAvailableInputs(async () => { throw new Error('Engine restarting') }, signal)
      sources.forEach((source) => l.resolve(source))
      expect(reads).toEqual(['ready', 'later', 'missing', 'broken'])
      held.add('later')
      held.add('broken')
      let answer!: (digests: string[]) => void
      const check = vi.fn(async (digests: readonly string[]) => digests.filter((digest) => held.has(digest)))
        .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      const pending = l.retryAvailableInputs(check, signal)
      await flush()
      await l.retryAvailableInputs(check, signal)
      answer([])
      await pending
      await vi.waitFor(() => expect(l.unavailable!(sources[1]!)).toBe(false))
      expect(check.mock.calls[0]?.[0]).toEqual(['later', 'missing', 'broken'])
      sources.forEach((source) => l.resolve(source))
      await flush()
      expect(l.resolve(sources[0]!)).toBe(ready)
      expect(l.resolve(sources[1]!)?.src).toBeDefined()
      expect(l.unavailable!(sources[2]!)).toBe(true)
      expect(l.unavailable!(sources[3]!)).toBe(true)
      check.mockClear()
      await l.retryAvailableInputs(check, signal)
      expect(check.mock.calls.map(([digests]) => digests)).toEqual([['missing']])
      sources.forEach((source) => l.resolve(source))
      await flush()
      expect(reads).toEqual(['ready', 'later', 'missing', 'broken', 'later', 'broken'])
      broken = false
      await l.retryAvailableInputs(check, new AbortController().signal)
      sources.forEach((source) => l.resolve(source))
      await flush()
      expect(l.resolve(sources[3]!)?.src).toBeDefined()
      expect(l.resolve(sources[0]!)).toBe(ready)
      expect(reads).toEqual(['ready', 'later', 'missing', 'broken', 'later', 'broken', 'broken'])
    } finally { l.dispose() }
  })

  it('recovers when the final scan event arrives before an earlier missing-byte response', async () => {
    let answer!: (response: Response) => void
    let reads = 0
    const l = createPreviewLoader({
      assetUrlForExecution: () => '',
      assetUrlForInput: (digest) => `http://backend/${digest}`,
      fetchRecordedOutput: async () => {
        reads += 1
        if (reads === 1) return new Promise((resolve) => { answer = resolve })
        return new Response(new Uint8Array([1]))
      },
      onDecoded: () => {},
    })
    const source = l.inputAssetSource!('late', 'audio/wav', 'audio')!
    try {
      l.resolve(source)
      await flush()
      await l.retryAvailableInputs(async () => ['late'], new AbortController().signal)
      answer(new Response('', { status: 404 }))
      await vi.waitFor(() => expect(l.resolve(source)?.src).toBeDefined())
      expect(reads).toBe(2)
    } finally { l.dispose() }
  })

  it('retires a cached unavailable video only after a current availability answer', async () => {
    let available = false
    const presence = vi.fn(async () => available)
    const bytes = vi.fn(async () => new Response('', { status: 404 }))
    const l = createPreviewLoader({
      assetUrlForExecution: () => '',
      assetUrlForInput: (digest) => `http://backend/${digest}`,
      inputVideoAvailable: presence,
      fetchRecordedOutput: bytes,
      onDecoded: () => {},
    })
    const source = l.inputAssetSource!('video', 'video/mp4', 'video')!
    try {
      l.resolve(source)
      await flush()
      const unavailable = l.resolve(source)
      expect(unavailable).toMatchObject({ status: 'unavailable' })
      let answer!: (digests: readonly string[]) => void
      const controller = new AbortController()
      const pending = l.retryAvailableInputs(() => new Promise((resolve) => { answer = resolve }), controller.signal)
      await flush()
      controller.abort()
      answer(['video'])
      await pending
      expect(l.resolve(source)).toBe(unavailable)
      expect(presence).toHaveBeenCalledTimes(1)
      available = true
      await l.retryAvailableInputs(async () => ['video'], new AbortController().signal)
      l.resolve(source)
      await flush()
      expect(presence).toHaveBeenCalledTimes(2)
      expect(bytes).toHaveBeenCalledTimes(2)
      available = false
      const trimmed = l.inputAssetSource!('missing', 'video/mp4', 'video', [
        { kind: 'trim', unit: 'time', start: 1, length: 0 },
      ], 'video', true)!
      await expect(trimmed.load()).resolves.toMatchObject({ status: 'unavailable' })
      expect(bytes).toHaveBeenCalledTimes(2)
    } finally { l.dispose() }
  })
})

it('omits poster dimensions and refreshes folded video captions when file facts arrive', async () => {
  let finish!: (size: { width: number; height: number }) => void
  const facts = new Promise<{ width: number; height: number }>(resolve => { finish = resolve })
  let folded: NodePreview | undefined
  const poster = { width: 256, height: 144 }
  vi.stubGlobal('createImageBitmap', async () => poster)
  const loader = createPreviewLoader({
    assetUrlForExecution: () => '', assetUrlForInput: mediaUrl, inputVideoAvailable: async () => true,
    inputImage: () => ({ scope: 'clip', load: async () => new Blob(), thumbnail: async () => new Blob() }),
    fileFacts: () => facts, onDecoded: () => { folded = loader.resolve(source, 'load', true) },
  })
  const source = loader.inputAssetSource!('clip', 'video/mp4', 'video')!
  try {
    loader.resolve(source)
    await vi.waitFor(() => expect(folded?.image).toBe(poster))
    expect(folded?.width).toBeUndefined()
    expect(folded?.height).toBeUndefined()
    finish({ width: 3840, height: 2160 })
    await vi.waitFor(() => expect(folded).toMatchObject({ width: 3840, height: 2160, image: poster }))
  } finally { loader.dispose(); vi.unstubAllGlobals() }
})

it('defers the original when Frames keeps the whole clip and keeps a changed window sequential', async () => {
  const requests: URL[] = []
  const picture = { width: 160, height: 90 }
  vi.stubGlobal('createImageBitmap', async () => picture)
  const l = createPreviewLoader({
    assetUrlForExecution: () => '', assetUrlForInput: mediaUrl,
    inputVideoAvailable: async () => true,
    fileFacts: async (digest) => digest === 'still'
      ? { width: 320, height: 180, frames: 1 }
      : { width: 320, height: 180, frames: 48, fps: 24, duration: 2 },
    fetchRecordedOutput: async (url) => {
      requests.push(new URL(String(url)))
      if (requests.at(-1)!.searchParams.has('edits')) return new Response('frame', { headers: {
        'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': '0', 'X-Dinkster-Frame-Time': '0',
      } })
      return new Response('', { status: 404 })
    },
    onDecoded: () => {},
  })
  try {
    for (const start of [0, 1]) {
      const source = l.inputAssetSource!('clip', 'video/mp4', 'video', [
        { kind: 'frames', start, count: 48, fps: 24, pick: { kind: 'every-nth', nth: 1 }, width: 0, height: 0 },
      ])!
      if (start === 0) await expect(source.load()).resolves.toMatchObject({ kind: 'video', src: mediaUrl('clip') })
      else expect(await source.load()).toMatchObject({ kind: 'video', mime: 'video/mp4', width: 320, height: 180, videoSource: expect.anything() })
    }
    expect(requests.map((url) => url.pathname)).toEqual(['/api/assets/clip/thumbnail', '/api/assets/clip/video'])
    expect(requests[1]!.searchParams.get('frame')).toBe('0s')
    const changed = await l.inputAssetSource!('clip', 'video/mp4', 'video', [
      { kind: 'frames', start: 1, count: 48, fps: 24, pick: { kind: 'every-nth', nth: 1 }, width: 0, height: 0 },
    ])!.load()
    expect(JSON.parse(new URL(changed.src!, 'http://backend').searchParams.get('edits')!)).toMatchObject([{ frames: { start_frame: 1 } }])
    const resized = await l.inputAssetSource!('clip', 'video/mp4', 'video', [
      { kind: 'frames', start: 1, count: 48, fps: 24, pick: { kind: 'every-nth', nth: 1 }, width: 128, height: 96 },
    ])!.load()
    expect(resized).toMatchObject({ width: 128, height: 96 })
    const folded = await l.inputAssetSource!('clip', 'video/mp4', 'video', [
      { kind: 'trim', unit: 'time', start: 1, length: 0 },
    ], 'video', true)!.load()
    expect(folded).toMatchObject({ image: picture, width: 320, height: 180 })
    expect(requests).toHaveLength(3)
    expect(requests[2]!.searchParams.get('frame')).toBe('0')
    expect(JSON.parse(requests[2]!.searchParams.get('edits')!)).toMatchObject([{ trim: { start_time: 1 } }])
    const gif = l.inputAssetSource!('clip', 'image/gif', 'video')!
    expect(gif.inputAsset?.url).toBe(mediaUrl('clip'))
    expect(await gif.load()).toMatchObject({ kind: 'video', mime: 'video/mp4', src: assetRenditionUrl(mediaUrl('clip'), 'video') })
    requests.length = 0
    const imageGif = await l.inputAssetSource!('clip', 'image/gif', 'image')!.load()
    expect(imageGif).toMatchObject({ kind: 'video', mime: 'video/mp4', src: assetRenditionUrl(mediaUrl('clip'), 'video') })
    const still = await l.inputAssetSource!('still', 'image/gif', 'image')!.load()
    expect(still).toMatchObject({ kind: 'image', src: assetRenditionUrl(mediaUrl('still'), 'thumbnail') })
    expect(still).not.toHaveProperty('videoSource')
    expect(requests.every(url => url.pathname.endsWith('/thumbnail') || url.pathname.endsWith('/video'))).toBe(true)
  } finally { l.dispose(); vi.unstubAllGlobals() }
})

it('plays a long Trim on the original clock past the encoded preview limit', async () => {
  const loader = createPreviewLoader({
    assetUrlForExecution: () => '', assetUrlForInput: mediaUrl,
    inputVideoAvailable: async () => true,
    fileFacts: async () => ({ width: 1920, height: 1080, frames: 44817, fps: 30, duration: 1493.9, nativeClock: 1 }),
    onDecoded: () => {},
  })
  try {
    const output = loader.inputAssetSource!('clip', 'video/mp4', 'video', [
      { kind: 'trim', unit: 'time', start: 417.87, length: 272.23 },
    ])!
    await expect(output.load()).resolves.toMatchObject({
      videoSource: { local: { window: { offset: 417.87, duration: 272.23, firstPicture: expect.closeTo(0.03) } } },
      videoInspection: { duration: 272.23, frameCount: 8166 },
    })
  } finally { loader.dispose() }
})

it('leaves an uncomputable before-run trim empty instead of marking its source unavailable', async () => {
  const l = createPreviewLoader({
    assetUrlForExecution: () => '/asset',
    assetUrlForInput: () => '/asset',
    fileFacts: async () => ({ width: 320, height: 180, frames: 12, fps: 40 / 7, duration: 2.1, unevenFrames: 11 }),
    onDecoded: () => {},
  })
  try {
    const source = l.inputAssetSource!('video', 'video/mp4', 'video', [
      { kind: 'trim', unit: 'time', start: 0.35, length: 0.74 },
    ])!
    l.resolve(source)
    await flush()
    expect(l.resolve(source)).toEqual({ kind: 'video' })
    expect(l.unavailable!(source)).toBe(false)
  } finally { l.dispose() }
})

describe('sourceFor', () => {

  it('latest frame wins among matching occurrences; non-binary payloads are skipped', () => {
    const e = exec({
      previews: {
        a: { payload: new Blob(['old']), timestamp: 1 },
        b: { payload: new Blob(['new']), timestamp: 2 },
        c: { payload: { notBinary: true }, timestamp: 3 },
      },
    })
    const s = loader().sourceFor(e, ['a', 'b', 'c'], true)
    expect(s?.key).toMatch(/^frame:k1:b:2:\d+$/)
    expect(s?.runtimeId).toBe('b')
  })

  it('a multi-stream node shows its non-audio still even when audio is fresher', () => {
    const e = exec({
      previewsByStream: {
        n1: {
          video: { channel: 'image/jpeg', payload: new Blob(['v']), timestamp: 1, stream: 'video' },
          audio: { channel: 'image/jpeg', payload: new Blob(['a']), timestamp: 9, stream: 'audio' },
        },
      },
    })
    expect(loader().sourceFor(e, ['n1'], true)?.key).toMatch(/^frame:k1:n1:1:\d+$/)
    const audioOnly = exec({
      previewsByStream: {
        n1: { audio: { channel: 'image/jpeg', payload: new Blob(['a']), timestamp: 9, stream: 'audio' } },
      },
    })
    expect(loader().sourceFor(audioOnly, ['n1'], true)?.key).toMatch(/^frame:k1:n1:9:\d+$/)
  })

  it('a stream with a live frame ring outranks a fresher still on another stream', () => {
    const e = {
      ...exec({
        previewsByStream: {
          n1: {
            video: { channel: 'image/jpeg', payload: new Blob(['v']), timestamp: 1, stream: 'video', frameIndex: 0, frameCount: 4, fps: 16 },
            audio: { channel: 'image/jpeg', payload: new Blob(['a']), timestamp: 9, stream: 'audio' },
          },
        },
      }),
      previewRings: { n1: { video: { frameCount: 4, fps: 16, frames: {} } } },
    } as unknown as ExecutionState
    expect(loader().sourceFor(e, ['n1'], true)?.key).toMatch(/^frame:k1:n1:1:\d+$/)
  })

  it('a live animated image/webp frame decodes into cycling animation frames', async () => {
    const videoFrames = [500_000, 500_000, 500_000].map((duration) => ({ duration, close: vi.fn() }))
    class FakeImageDecoder {
      static isTypeSupported = vi.fn(async () => true)
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 3 } }
      close = vi.fn()
      decode = async ({ frameIndex }: { frameIndex: number }) => ({ image: videoFrames[frameIndex]! })
    }
    const bitmap = { width: 8, height: 6 }
    const decode = vi.fn(async () => bitmap)
    vi.stubGlobal('ImageDecoder', FakeImageDecoder)
    vi.stubGlobal('createImageBitmap', decode)
    try {
      const e = exec({ previews: { n1: { payload: new Blob(['w']), timestamp: 5, channel: 'image/webp' } } })
      const s = loader().sourceFor(e, ['n1'], true)!
      const loaded = await s.load()
      expect(loaded).toMatchObject({ image: bitmap, width: 8, height: 6 })
      expect(loaded.animation?.frames).toEqual([bitmap, bitmap, bitmap])
      expect(loaded.animation?.fps).toBe(2) // 3 frames over 1.5s of container timing
      for (const frame of videoFrames) expect(frame.close).toHaveBeenCalledTimes(1)
      expect(decode).toHaveBeenCalledTimes(3)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a missing ImageDecoder degrades an animated mime to a plain still', async () => {
    const bitmap = { width: 4, height: 4 }
    const decode = vi.fn(async () => bitmap)
    vi.stubGlobal('createImageBitmap', decode)
    try {
      // jsdom has no ImageDecoder; the webp payload decodes as a first-frame still.
      const e = exec({ previews: { n1: { payload: new Blob(['w']), timestamp: 5, channel: 'image/webp' } } })
      const loaded = await loader().sourceFor(e, ['n1'], true)!.load()
      expect(loaded).toEqual({ image: bitmap, width: 4, height: 4 })
      expect(decode).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a live video/* frame loads through the DOM media path', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:live-video')
    try {
      const e = exec({ previews: { n1: { payload: new Blob(['m']), timestamp: 5, channel: 'video/mp4' } } })
      const s = loader().sourceFor(e, ['n1'], true)
      expect(s?.mediaKind).toBe('video')
      const loaded = await s!.load()
      expect(loaded).toEqual({ kind: 'video', mime: 'video/mp4', src: 'blob:live-video' })
    } finally {
      create.mockRestore()
    }
  })

  it('a RUNNING node prefers its live frame over an output image', () => {
    const e = exec({
      previews: { n1: { payload: new Blob(['f']), timestamp: 5 } },
      outputs: { n1: { images: outputImage('out.png') } },
    })
    expect(loader().sourceFor(e, ['n1'], true)?.key).toMatch(/^frame:k1:n1:5:\d+$/)
  })

  it('a finished node prefers the output image, routed through the execution backend', () => {
    const e = exec({
      previews: { n1: { payload: new Blob(['f']), timestamp: 5 } },
      outputs: { n1: { images: outputImage('out.png') } },
    })
    expect(loader().sourceFor(e, ['n1'], false)?.key).toContain(mediaUrl(`blake3:${'d'.repeat(64)}`))
  })

  it('selects any finished output page and carries its real index/count', () => {
    const e = exec({
      outputs: { n1: { images: { typeId: 'list<ASSET>', elements: ['first.png', 'second.png', 'third.png'].map(outputImage) } } },
    })
    const source = loader().sourceFor(e, ['n1'], false, 1)
    expect(source?.download?.name).toBe('second.png')
    expect(source?.key).toBe(loader().sourceFor(e, ['n1'], false, 0)?.key)
    expect(source?.output).toEqual({ index: 1, count: 3 })
  })

  it('clamps a stale finished output page when the inventory shrinks', () => {
    const e = exec({ outputs: { n1: { images: outputImage('only.png') } } })
    const source = loader().sourceFor(e, ['n1'], false, 7)
    expect(source?.download?.name).toBe('only.png')
    expect(source?.output).toEqual({ index: 0, count: 1 })
  })

  it('falls back to the last frame when no output image exists', () => {
    const e = exec({ previews: { n1: { payload: new Blob(['f']), timestamp: 5 } } })
    expect(loader().sourceFor(e, ['n1'], false)?.key).toMatch(/^frame:k1:n1:5:\d+$/)
  })

  it('routes saved media without live output values and keeps each video attached to its original', async () => {
    const artifact = (nodeId: string, digit: string, mediaType: string, name: string) => ({
      nodeId,
      digest: `blake3:${digit.repeat(64)}`,
      name,
      size: 4043,
      mediaType,
      virtualPath: `output/${name}`,
    })
    const l = loader()
    const image = l.sourceFor(exec({ artifacts: [artifact('image', 'd', 'image/png', 'result.png')] }), ['image'], false)!
    expect(image).toMatchObject({
      download: { name: 'result.png' },
      runtimeId: 'image',
      mediaKind: 'image',
    })

    const video = l.sourceFor(exec({ artifacts: [
      artifact('other', 'e', 'audio/wav', 'other.wav'),
      artifact('video', 'f', 'video/mp4', 'first.mp4'),
      artifact('video', 'c', 'video/webm', 'second.webm'),
    ] }), ['video'], false, 1)!
    expect(video).toMatchObject({ mediaKind: 'video', output: { index: 1, count: 2 } })
    const loadedVideo = await video.load()
    expect(loadedVideo).toMatchObject({ kind: 'video', mime: 'video/webm',
      src: mediaUrl(`blake3:${'c'.repeat(64)}`),
      download: { src: mediaUrl(`blake3:${'c'.repeat(64)}`), name: 'second.webm' },
      videoSource: { load: expect.any(Function), fallback: expect.any(Function) } })
    const firstVideo = l.sourceFor(exec({ artifacts: [
      artifact('video', 'f', 'video/mp4', 'first.mp4'),
      artifact('video', 'c', 'video/webm', 'second.webm'),
    ] }), ['video'], false, 0)!
    expect(firstVideo.key).not.toBe(video.key)

    const audio = l.sourceFor(exec({ artifacts: [artifact('audio', 'a', 'audio/wav', 'result.wav')] }), ['audio'], false)!
    expect(audio).toMatchObject({
      download: { name: 'result.wav' },
      mediaKind: 'audio',
    })
    const loadedAudio = await audio.load()
    expect(loadedAudio).toMatchObject({ kind: 'audio', mime: 'audio/wav' })
    expect(loadedAudio.src).toBe('')
    expect(loadedAudio.download).toEqual({ src: mediaUrl(`blake3:${'a'.repeat(64)}`), name: 'result.wav', load: expect.any(Function) })
    expect(l.sourceFor(exec({ artifacts: [artifact('data', 'b', 'application/json', 'result.json')] }), ['data'], false)).toBeUndefined()
  })

  it('displays the saved JPEG within budget and keeps large JPEG and EXR downloads separate from display', async () => {
    const originalDigest = `blake3:${'5'.repeat(64)}`
    const previewDigest = `blake3:${'6'.repeat(64)}`
    const fetchRecordedOutput = vi.fn<FetchLike>(async () => new Response(new Uint8Array([7, 8, 9])))
    class FakeImage {
      src = ''
      naturalWidth = 12
      naturalHeight = 8
      decode = async () => {}
    }
    vi.stubGlobal('Image', FakeImage)
    try {
      const l = createPreviewLoader({
        assetUrlForInput: () => '', onDecoded: () => {},
        assetUrlForExecution: (_ref, digest) => mediaUrl(digest),
        fetchRecordedOutput,
      })
      const artifacts = Array.from({ length: 65 }, (_, index) => ({
        nodeId: 'save', digest: originalDigest, name: `frame-${index}.exr`, size: 2048,
        mediaType: 'image/x-exr', virtualPath: `mounts/output/frame-${index}.exr`,
        preview: { digest: previewDigest, name: 'preview.webp', size: 32, mediaType: 'image/webp', virtualPath: `previews/${'6'.repeat(64)}/preview.webp` },
      }))
      for (const size of [16 * 1024 * 1024, 16 * 1024 * 1024 + 1]) {
        const jpeg = { ...artifacts[0]!, name: 'saved.jpeg', mediaType: 'image/jpeg', size }
        const picture = await l.sourceFor(exec({ artifacts: [jpeg] }), ['save'], false)!.load()
        expect(picture.download).toMatchObject({ name: jpeg.name, digest: originalDigest })
        const expected = size === 16777216 ? originalDigest : previewDigest
        expect(fetchRecordedOutput.mock.calls.map(([url]) => decodeURIComponent(url))).toEqual([`http://backend/api/assets/${expected}`])
        URL.revokeObjectURL(picture.src!)
        fetchRecordedOutput.mockClear()
      }
      const source = l.sourceFor(exec({ artifacts }), ['save'], false, 64)!
      expect(source.output).toEqual({ index: 64, count: 65 })
      l.resolve(source)
      await vi.waitFor(() => expect(l.resolve(source)?.image).toBeInstanceOf(FakeImage))
      const loaded = l.resolve(source)!
      expect(loaded.image).toBeInstanceOf(FakeImage)
      expect(loaded.width).toBeUndefined()
      expect(loaded.height).toBeUndefined()
      expect(fetchRecordedOutput).toHaveBeenCalledExactlyOnceWith(`http://backend/api/assets/${encodeURIComponent(previewDigest)}`, { method: 'GET', expectedStatuses: [], signal: expect.any(AbortSignal) })
      expect(loaded.download).toMatchObject({ src: mediaUrl(originalDigest), name: 'frame-64.exr' })
      expect(loaded.download?.previewOnly).toBeUndefined()
      const reader = new AbortController()
      const blob = await loaded.download!.load!(reader.signal)
      expect(fetchRecordedOutput).toHaveBeenLastCalledWith(`http://backend/api/assets/${encodeURIComponent(originalDigest)}`, { method: 'GET', signal: expect.any(AbortSignal), expectedStatuses: [] })
      reader.abort()
      expect(fetchRecordedOutput.mock.calls.at(-1)![1]?.signal?.aborted).toBe(true)
      expect(blob.type).toBe('image/x-exr')
      const alias = l.resolve(l.sourceFor(exec({ artifacts }), ['save'], false, 63)!)
      expect(alias?.image).toBe(loaded.image)
      expect(alias?.download?.name).toBe('frame-63.exr')
      expect(fetchRecordedOutput).toHaveBeenCalledTimes(2)
      l.dispose()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves the original download when an optional associated preview fails', async () => {
    const fetchRecordedOutput = vi.fn(async () => new Response('', { status: 404 }))
    const l = createPreviewLoader({
      assetUrlForInput: () => '', onDecoded: () => {},
      assetUrlForExecution: (_ref, digest) => mediaUrl(digest),
      fetchRecordedOutput,
    })
    const loaded = await l.sourceFor(exec({ artifacts: [{
      nodeId: 'save', digest: `blake3:${'7'.repeat(64)}`, name: 'original.exr', size: 123,
      mediaType: 'image/x-exr', virtualPath: 'mounts/output/original.exr',
      preview: { digest: `blake3:${'8'.repeat(64)}`, name: 'preview.jpg', size: 24, mediaType: 'image/jpeg', virtualPath: `previews/${'8'.repeat(64)}/preview.jpg` },
    }] }), ['save'], false)!.load()
    expect(loaded).toMatchObject({ status: 'failed', statusMessage: 'Preview unavailable', download: { src: mediaUrl(`blake3:${'7'.repeat(64)}`), name: 'original.exr' } })
    expect(fetchRecordedOutput).toHaveBeenCalledExactlyOnceWith(`http://backend/api/assets/blake3%3A${'8'.repeat(64)}`, { method: 'GET', expectedStatuses: [], signal: expect.any(AbortSignal) })
  })

  it('fetches cross-origin recorded audio only for an explicit download and sanitizes the filename', async () => {
    const digest = `blake3:${'4'.repeat(64)}`
    const url = assetView(engine('https://outputs.example'), digest)!.url
    const fetchRecordedOutput = vi.fn<FetchLike>(async () => new Response(new Uint8Array([7, 8, 9])))
    const l = createPreviewLoader({
      assetUrlForExecution: () => url,
      assetUrlForInput: () => undefined,
      fetchRecordedOutput,
      onDecoded: () => {},
    })
    const source = l.sourceFor(exec({ artifacts: [{
      nodeId: 'save',
      digest,
      name: '../unsafe\\name\n\t\u007f.webm',
      size: 3,
      mediaType: 'audio/wav',
      virtualPath: 'output/unsafe.webm',
    }] }), ['save'], false)!
    const loaded = await source.load()
    expect(fetchRecordedOutput).not.toHaveBeenCalled()
    expect(loaded.src).toBe('')
    expect(loaded.download).toMatchObject({ src: url, name: '_unsafe_name_.webm' })
    const reader = new AbortController()
    const blob = await loaded.download!.load!(reader.signal)
    expect(fetchRecordedOutput).toHaveBeenCalledWith(`https://outputs.example/api/assets/${encodeURIComponent(digest)}`, { method: 'GET', signal: expect.any(AbortSignal), expectedStatuses: [] })
    reader.abort()
    expect(fetchRecordedOutput.mock.calls[0]![1]?.signal?.aborted).toBe(true)
    expect(blob.type).toBe('audio/wav')
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([7, 8, 9]))
  })

  it('loads selected models from their backend URL and disposes their blob URLs', async () => {
    const digest = `blake3:${'2'.repeat(64)}`
    const bytes = new Uint8Array([19, 0, 241]).buffer
    const objects = vi.spyOn(URL, 'createObjectURL')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const fetchRecordedOutput = vi.fn(async () => new Response(bytes))
    const selected = engine('http://selected')
    const l = createPreviewLoader({
      assetUrlForExecution: () => '',
      assetUrlForInput: () => assetView(selected, digest)!.url,
      fetchRecordedOutput,
      renderModel3dPoster: async () => ({ image: {} as CanvasImageSource, width: 12, height: 8 }),
      onDecoded: () => {},
    })
    try {
      const source = l.inputAssetSource!(digest, 'model/gltf-binary', 'model3d')!
      l.resolve(source)
      await vi.waitFor(() => expect(l.resolve(source)?.src).toMatch(/^blob:/))
      const loaded = l.resolve(source)
      expect(fetchRecordedOutput).toHaveBeenCalledWith(`http://selected/api/assets/${encodeURIComponent(digest)}`, expect.objectContaining({ signal: expect.any(AbortSignal) }))
      const blob = objects.mock.calls.at(-1)![0] as Blob
      expect(blob.type).toBe('model/gltf-binary')
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([19, 0, 241]))
      l.dispose()
      expect(revoke).toHaveBeenCalledWith(loaded!.src)
    } finally {
      l.dispose()
      objects.mockRestore()
      revoke.mockRestore()
    }
  })

  it('keeps selected-input and recorded-output cache identities separate', async () => {
    const digest = `blake3:${'3'.repeat(64)}`
    const poster = { image: {} as CanvasImageSource, width: 512, height: 384 }
    const l = loader({ renderModel3dPoster: () => Promise.resolve(poster) })
    const input = l.inputAssetSource!(digest, 'model/gltf-binary', 'model3d')!
    const output = l.sourceFor(exec({ artifacts: [{
      nodeId: 'save',
      digest,
      name: 'mesh.glb',
      size: 128,
      mediaType: 'model/gltf-binary',
      virtualPath: 'output/mesh.glb',
    }] }), ['save'], false)!
    expect(input.key).not.toBe(output.key)
    expect(await input.load()).not.toHaveProperty('download')
    expect(await output.load()).toHaveProperty('download.name', 'mesh.glb')
  })

  it('routes a saved GLB artifact through a poster-rendering model3d preview', async () => {
    const digest = `blake3:${'9'.repeat(64)}`
    const url = mediaUrl(digest)
    const poster = { image: {} as CanvasImageSource, width: 512, height: 384 }
    const render = vi.fn(() => Promise.resolve(poster))
    const l = loader({ renderModel3dPoster: render })
    const s = l.sourceFor(exec({ artifacts: [{
      nodeId: 'save',
      digest,
      name: 'mesh.glb',
      size: 128,
      mediaType: 'model/gltf-binary',
      virtualPath: 'output/mesh.glb',
    }] }), ['save'], false)!
    expect(s).toMatchObject({
      download: { name: 'mesh.glb' },
      failureKey: `asset-url:${url}`,
      runtimeId: 'save',
      mediaKind: 'model3d',
    })
    const loaded = await s.load()
    expect(loaded).toMatchObject({
      kind: 'model3d', mime: 'model/gltf-binary',
      image: poster.image, width: 512, height: 384,
    })
    expect(loaded.src).toMatch(/^blob:/)
    expect(loaded.download).toEqual({ src: loaded.src, name: 'mesh.glb' })
    expect(render).toHaveBeenCalledWith(loaded.src, 'model/gltf-binary')
  })

  it('routes a saved splat PLY artifact through a poster-rendering model3d preview', async () => {
    const digest = `blake3:${'5'.repeat(64)}`
    const url = mediaUrl(digest)
    const poster = { image: {} as CanvasImageSource, width: 512, height: 384 }
    const render = vi.fn(() => Promise.resolve(poster))
    const l = loader({ renderModel3dPoster: render })
    const s = l.sourceFor(exec({ artifacts: [{
      nodeId: 'save',
      digest,
      name: 'splat.ply',
      size: 256,
      mediaType: 'model/ply',
      virtualPath: 'output/splat.ply',
    }] }), ['save'], false)!
    expect(s).toMatchObject({
      download: { name: 'splat.ply' },
      failureKey: `asset-url:${url}`,
      runtimeId: 'save',
      mediaKind: 'model3d',
    })
    const loaded = await s.load()
    expect(loaded).toMatchObject({
      kind: 'model3d', mime: 'model/ply',
      image: poster.image, width: 512, height: 384,
    })
    expect(loaded.src).toMatch(/^blob:/)
    expect(loaded.download).toEqual({ src: loaded.src, name: 'splat.ply' })
    expect(render).toHaveBeenCalledWith(loaded.src, 'model/ply')
  })

  it('a model3d preview whose poster render fails carries a failed status', async () => {
    const digest = `blake3:${'7'.repeat(64)}`
    const l = loader({ renderModel3dPoster: () => Promise.reject(new Error('no webgl')) })
    const s = l.inputAssetSource!(digest, 'model/gltf-binary', 'model3d')!
    await expect(s.load()).resolves.toEqual({
      kind: 'model3d', mime: 'model/gltf-binary', src: expect.stringMatching(/^blob:/), status: 'failed',
    })
  })

  it('retains download metadata when a recorded model3d poster render fails', async () => {
    const digest = `blake3:${'7'.repeat(64)}`
    const l = loader({ renderModel3dPoster: () => Promise.reject(new Error('no webgl')) })
    const source = l.sourceFor(exec({ artifacts: [{
      nodeId: 'save',
      digest,
      name: 'mesh.glb',
      size: 128,
      mediaType: 'model/gltf-binary',
      virtualPath: 'output/mesh.glb',
    }] }), ['save'], false)!
    const loaded = await source.load()
    expect(loaded).toMatchObject({ kind: 'model3d', status: 'failed' })
    expect(loaded.download).toEqual({ src: loaded.src, name: 'mesh.glb' })
  })

  it('scopes saved media URLs to the execution backend', async () => {
    const digest = `blake3:${'8'.repeat(64)}`
    const artifact = {
      nodeId: 'save',
      digest,
      name: 'saved.webm',
      size: 4043,
      mediaType: 'audio/wav',
      virtualPath: 'output/saved.webm',
    }
    const execution = (connection: string): ExecutionState => ({
      ...exec({ artifacts: [artifact] }),
      ref: { connection: asConnectionId(connection), prompt: asPromptId('p1') },
      key: `${connection}:p1`,
    })
    const l = createPreviewLoader({
      assetUrlForExecution: (ref, value) => `http://${ref.connection}/api/assets/${value}`,
      assetUrlForInput: () => undefined,
      fetchRecordedOutput: async () => new Response(new Uint8Array([1, 2, 3])),
      onDecoded: () => {},
    })
    const backendA = l.sourceFor(execution('backend-a'), ['save'], false)!
    const backendB = l.sourceFor(execution('backend-b'), ['save'], false)!
    expect(backendA.key).not.toBe(backendB.key)
    expect(backendA.failureKey).toBe(`asset-url:http://backend-a/api/assets/${digest}`)
    expect(backendB.failureKey).toBe(`asset-url:http://backend-b/api/assets/${digest}`)

    expect(l.resolve(backendA)).toBeUndefined()
    await flush()
    expect(l.resolve(backendA)?.download?.src).toBe(`http://backend-a/api/assets/${digest}`)
    expect(l.resolve(backendB)).toBeUndefined()
    await flush()
    expect(l.resolve(backendB)?.download?.src).toBe(`http://backend-b/api/assets/${digest}`)

    expect(l.resolve(backendB)?.download?.src).toBe(`http://backend-b/api/assets/${digest}`)
    expect(l.sourceFor(execution('backend-b'), ['save'], false)?.key).toBe(backendB.key)
  })

  it('opens the saved WebM on demand instead of the pass-through image', async () => {
    const digest = `blake3:${'9'.repeat(64)}`
    const execution = exec({
      outputs: { save: { images: outputImage('pass-through.png') } },
      artifacts: [{
        nodeId: 'save',
        digest,
        name: 'saved.webm',
        size: 4043,
        mediaType: 'video/webm',
        virtualPath: 'output/saved.webm',
      }],
    })
    const fetchRecordedOutput = vi.fn<FetchLike>(async () => new Response('', { status: 404 }))
    const fileFacts = vi.fn(async () => ({ width: 1280, height: 720, frames: 48, fps: 24, duration: 2 }))
    const l = createPreviewLoader({ assetUrlForInput: () => '', onDecoded: () => {}, fileFacts, fetchRecordedOutput,
      assetUrlForExecution: (_ref, value) => mediaUrl(value) })
    const source = l.sourceFor(execution, ['save'], false)!
    expect(await source.load()).toMatchObject({ kind: 'video', src: mediaUrl(digest),
      videoSource: { deferred: true }, videoInspection: { frameCount: 48, duration: 2 }, download: { name: 'saved.webm', digest } })
    expect(fileFacts).toHaveBeenCalledWith(digest, execution.ref, 'preview')
    expect(fetchRecordedOutput.mock.calls.map(([url]) => decodeURIComponent(url))).toEqual([
      `http://backend/api/assets/${digest}/thumbnail`, `http://backend/api/assets/${digest}/video?frame=0s`,
    ])
    l.dispose()
  })

  it('FR12 a same-timestamp replacement frame gets a new cache identity', () => {
    const l = loader()
    const first = new Blob(['first'])
    const second = new Blob(['second'])
    const firstKey = l.sourceFor(exec({ previews: { n1: { payload: first, timestamp: 5 } } }), ['n1'], true)?.key
    const secondKey = l.sourceFor(exec({ previews: { n1: { payload: second, timestamp: 5 } } }), ['n1'], true)?.key
    const repeatedKey = l.sourceFor(exec({ previews: { n1: { payload: first, timestamp: 5 } } }), ['n1'], true)?.key
    expect(secondKey).not.toBe(firstKey)
    expect(repeatedKey).toBe(firstKey)
  })
})

describe('peekSource negative cache', () => {
  const values = {} as DinksterValuesClient
  const candidates = [{ node: 'n1', output: 'image' }]

  it('keeps cached pictures available and reloads an evicted picture only when its node returns', async () => {
    let visible = 'left'
    const l = createPreviewLoader({
      assetUrlForExecution: () => '', assetUrlForInput: () => undefined, onDecoded: () => {},
      deferPeek: id => id !== visible,
    })
    const load = vi.fn(async () => ({ ...preview(), width: 8192, height: 8192 }))
    const picture = (id: string) => ({ ...l.peekSource(values, exec({}), candidates, id)!, load })
    try {
      const left = picture('left')
      const right = picture('right')
      l.resolve(left)
      await vi.waitFor(() => expect(l.resolve(left)?.image).toBeDefined())
      visible = 'right'
      expect(l.resolve(left)?.image).toBeDefined()
      l.resolve(right)
      await vi.waitFor(() => expect(l.resolve(right)?.image).toBeDefined())
      expect(l.resolve(left)).toBeUndefined()
      expect(load).toHaveBeenCalledTimes(2)
      visible = 'left'
      l.resolve(left)
      await vi.waitFor(() => expect(l.resolve(left)?.image).toBeDefined())
      expect(load).toHaveBeenCalledTimes(3)
    } finally { l.dispose() }
  })

  it('keeps the displayed kind on empty media without requesting a rendition', async () => {
    for (const descriptor of [
      { typeId: 'IMAGE', fingerprint: 'image', meta: { shape: [0, 64, 96, 3] } },
      { typeId: 'MASK', fingerprint: 'mask', meta: { shape: [0, 64, 96] } },
      { typeId: 'VIDEO', fingerprint: 'video', meta: { effective: { frame_count: 0 } } },
      { typeId: 'list<IMAGE>', fingerprint: 'list', length: 0 },
    ]) {
      const client = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (url) => {
        if (new URL(url).searchParams.has('rendition')) throw new Error('An empty value has no picture')
        return Response.json({ available: true, descriptor, renditions: [] })
      } })
      const l = loader()
      try {
        const preview = await l.peekSource(client, exec({}), candidates, 'scene')!.load()
        expect(preview).toMatchObject({ kind: 'value', typeId: descriptor.typeId,
          value: { kind: 'message', message: 'Nothing to show.', empty: true } })
      } finally { l.dispose() }
    }
  })

  it('pages every image of a list in item-then-batch order with its own dimensions', async () => {
    const shapes = [[2, 32, 48, 3], [1, 64, 96, 3], [3, 80, 120, 3]]
    const client = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (url) => {
      const query = new URL(url)
      const element = query.searchParams.get('element')
      if (element === null) return Response.json({ available: true,
        descriptor: { typeId: 'list<comfy.IMAGE>', fingerprint: 'list', length: 3 }, renditions: [],
      })
      const item = Number(element)
      if (!query.searchParams.has('rendition')) return Response.json({ available: true,
        descriptor: { typeId: 'comfy.IMAGE', fingerprint: `item-${item}`, meta: { shape: shapes[item] } },
        renditions: [{ kind: 'png', mime: 'image/png', default: true, parameters: ['batch'] }],
      })
      return new Response(new Uint8Array([item, Number(query.searchParams.get('batch'))]), {
        headers: { 'Content-Type': 'image/png', 'X-Dinkster-Fingerprint': `item-${item}`, 'X-Dinkster-Rendition': 'png' },
      })
    } })
    vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => {
      const [item, batch] = new Uint8Array(await blob.arrayBuffer())
      return { width: shapes[item!]![2], height: shapes[item!]![1], item, batch }
    }))
    const l = loader()
    try {
      const expected = [[0, 0], [0, 1], [1, 0], [2, 0], [2, 1], [2, 2]]
      for (const [index, [item, batch]] of expected.entries()) {
        const source = l.peekSource(client, exec({}), candidates, 'scene', index)!
        const preview = await source.load()
        expect(preview).toMatchObject({ count: 6, width: shapes[item!]![2], height: shapes[item!]![1], image: { item, batch } })
        expect(source.imageBatch?.count).toBe(6)
        expect(source.imageBatch?.imageAt(index)).toMatchObject({ listPath: [item], batchIndex: batch })
      }
    } finally { l.dispose(); vi.unstubAllGlobals() }
  })

  it('loads bounded canvas and strip pictures but opens and saves the selected original', async () => {
    const reads: string[] = []
    const client = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (url) => {
      const params = new URL(url).searchParams
      const kind = params.get('rendition')
      if (!kind) return Response.json({ available: true,
        descriptor: { typeId: 'IMAGE', fingerprint: 'fp', meta: { shape: [3, 1080, 1920, 3] } },
        renditions: [{ kind: 'png', mime: 'image/png', default: true, parameters: ['batch'] },
          { kind: 'thumbnail', mime: 'image/png', parameters: ['batch', 'size'] }],
      })
      reads.push([kind, params.get('batch'), params.get('size')].join(':'))
      return new Response(kind, { headers: { 'Content-Type': 'image/png', 'X-Dinkster-Fingerprint': 'fp', 'X-Dinkster-Rendition': kind } })
    } })
    const l = loader()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 512, height: 288 })))
    try {
      const signal = new AbortController().signal
      const first = l.peekSource(client, exec({}), candidates, 'scene', 2)!
      l.resolve(first); await flush(); await flush()
      const image = first.imageBatch!.imageAt(1)
      await image.load!(signal, 128)
      const second = l.peekSource(client, exec({}), candidates, 'scene', 1)!
      l.resolve(second); await flush(); await flush()
      expect(l.resolve(first)).toMatchObject({ width: 1920, height: 1080 })
      expect(reads).toEqual(['thumbnail:2:512', 'thumbnail:1:128', 'thumbnail:1:512'])
      expect(await (await l.resolve(first)!.download!.load!(signal)).text()).toBe('png')
      await image.load!(signal)
      expect(reads.slice(3)).toEqual(['png:2:', 'png:1:'])
    } finally { l.dispose(); vi.unstubAllGlobals() }
  })

  it('keeps a refused batch page on the selected output and allows paging back', async () => {
    const requests: URL[] = []
    const client = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (url) => {
      const query = new URL(url); requests.push(query)
      if (!query.searchParams.has('rendition')) return new Response(JSON.stringify({ available: true,
        descriptor: { typeId: 'comfy.IMAGE', fingerprint: 'fp', meta: { shape: [9, 32, 48, 3] } },
        renditions: [{ kind: 'png', mime: 'image/png', default: true, version: 'png-test-v1', parameters: ['batch'], defaults: { batch: '0' }, limits: { maxEdge: 1024 } }],
      }))
      if (query.searchParams.get('batch') === '3') return new Response(JSON.stringify({ available: false, reason: 'bad-element', error: 'Element unavailable' }), { status: 404 })
      return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png', 'X-Dinkster-Fingerprint': 'fp', 'X-Dinkster-Rendition': 'png' } })
    } })
    const rendition = vi.spyOn(client, 'rendition')
    const l = loader()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 48, height: 32 })))
    try {
      const sequence = [...candidates, { node: 'wrong-node', output: 'wrong-output' }]
      const first = l.peekSource(client, exec({}), sequence, 'scene')!
      l.resolve(first); await flush(); await flush()
      expect(first.imageBatch?.count).toBe(9)
      expect(first.imageBatch?.imageAt(0).key).toContain('"png-test-v1"')
      const refused = l.peekSource(client, exec({}), sequence, 'scene', 3)!
      l.resolve(refused); await flush(); await flush()
      expect(l.unavailable!(refused)).toBe(true)
      expect(l.peekSource(client, exec({}), sequence, 'scene', 3)?.imageBatch?.count).toBe(9)
      expect(l.resolve(first)?.width).toBe(48)
      expect(requests.every((query) => query.searchParams.get('nodeId') === 'n1' && query.searchParams.get('outputId') === 'image')).toBe(true)
      expect(requests.every((query) => !query.searchParams.has('element'))).toBe(true)
      expect(requests.every((query) => !query.searchParams.has('rendererVersion'))).toBe(true)
      expect(requests.filter((query) => query.searchParams.has('rendition')).map((query) => query.searchParams.get('batch'))).toEqual(['0', '3'])
      expect(rendition.mock.calls.map((call) => call[2]?.rendererVersion)).toEqual(['png-test-v1', 'png-test-v1'])
    } finally { l.dispose(); vi.unstubAllGlobals() }
  })

  it.each(['publication', 'held value', 'held asset'])('settles %s preparation without losing retry and recovery', async (mode) => {
    vi.useFakeTimers()
    let published = false
    let shown: NodePreview | undefined
    const fetchFn: FetchLike = async (url, options) => {
      if (!published) {
        if (mode !== 'publication') return new Promise<Response>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
        })
        return new Response(JSON.stringify({ available: false, reason: 'not-complete', error: 'running' }),
          { status: 409, headers: { 'Content-Type': 'application/json' } })
      }
      if (mode === 'held asset') return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } })
      if (!new URL(url).searchParams.has('rendition')) return new Response(JSON.stringify({ available: true,
        descriptor: { typeId: 'IMAGE', fingerprint: 'published' },
        renditions: [{ kind: 'png', mime: 'image/png', default: true }],
      }), { headers: { 'Content-Type': 'application/json' } })
      return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } })
    }
    const client = new DinksterValuesClient({ baseUrl: 'http://backend', clientId: 'client', fetchFn })
    const schema: NodeSchema = { type: 'image', displayName: 'Image', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, preview: true }] }
    const execution = { ...exec(mode === 'held asset' ? { outputs: { image: { image: outputImage('result.png') } } } : {}), status: 'completed',
      nodes: { image: { state: 'done', outputs: { image: { typeId: 'IMAGE' } } } },
    } as unknown as ExecutionState
    const l = createPreviewLoader({ assetUrlForExecution: (_ref, digest) => mediaUrl(digest),
      assetUrlForInput: mediaUrl,
      fetchRecordedOutput: fetchFn, onDecoded: () => { shown = derive().preview } })
    const derive = () => deriveNodePreviewSurface({ nodeId: 'image', isSubgraph: false, schema, exec: execution,
      runtimeIds: ['image'], runtimeIdsOf: () => ['image'], running: false, frozen: false, exactProducer: () => true,
      companionSources: new Map(), values: client, selectedAsset: undefined, loader: l, outputKey: 'image' })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:published')
    vi.stubGlobal('createImageBitmap', async () => ({ width: 48, height: 32 }))
    vi.stubGlobal('Image', class {
      src = ''
      naturalWidth = 48
      naturalHeight = 32
      decode = async () => {}
    })
    try {
      shown = derive().preview
      expect(shown).toMatchObject({ status: 'loading' })
      await vi.advanceTimersByTimeAsync(120_000)
      expect(shown).toMatchObject({ status: 'failed' })
      expect(derive().preview).toMatchObject({ status: 'failed' })
      published = true
      await vi.advanceTimersByTimeAsync(60_001)
      l.resolve(derive().source!)
      await vi.advanceTimersByTimeAsync(100)
      expect(shown).toMatchObject({ width: 48, height: 32, src: 'blob:published' })
      expect(derive().preview?.status).toBeUndefined()
    } finally { l.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() }
  })

  it('explains missing iteration results without calling transport failures evictions or sharing another iteration\'s refusal', async () => {
    const client = new DinksterValuesClient({ baseUrl: 'http://backend', clientId: 'client', fetchFn: async (url) => {
      const node = new URL(url).searchParams.get('nodeId')
      const unavailable = node === 'repeat[0]/image'
      return new Response(JSON.stringify({ available: false,
        reason: unavailable ? 'evicted' : 'http-error', error: 'unavailable',
      }), { status: unavailable ? 410 : 503, headers: { 'Content-Type': 'application/json' } })
    } })
    const l = loader()
    try {
      const missing = l.peekSource(client, exec({}), [{ node: 'repeat[0]/image', output: 'IMAGE', declaredIntent: true }], 'image')!
      l.resolve(missing)
      await vi.waitFor(() => expect(missing.refusal).toBe("This iteration's result was not kept. Run again to see it."))
      const transport = l.peekSource(client, exec({}), [{ node: 'repeat[1]/image', output: 'IMAGE', declaredIntent: true }], 'image')!
      l.resolve(transport)
      await flush()
      expect(transport.refusal).toBeUndefined()
      expect(l.unavailable!(transport)).toBe(false)
    } finally { l.dispose() }
  })

  it.each([409, 404] as const)('retries a temporarily unavailable preferred output but keeps a permanent fallback: %s', async (status) => {
    let published = false
    const requests: string[] = []
    const values = new DinksterValuesClient({ baseUrl: 'http://backend', clientId: 'client', fetchFn: async (url) => {
      const query = new URL(url).searchParams
      const output = query.get('outputId')!
      requests.push(output)
      if (output === 'IMAGE' && !published) return new Response(JSON.stringify({
        available: false, reason: status === 409 ? 'not-complete' : 'not-retained', error: 'unavailable',
      }), { status, headers: { 'Content-Type': 'application/json' } })
      if (!query.has('rendition')) return new Response(JSON.stringify({
        available: true, descriptor: { typeId: output, fingerprint: output },
        renditions: [{ kind: 'png', mime: 'image/png', default: true }],
      }), { headers: { 'Content-Type': 'application/json' } })
      return new Response(new Uint8Array([output === 'IMAGE' ? 48 : 64]), { headers: {
        'Content-Type': 'image/png', 'X-Dinkster-Fingerprint': output, 'X-Dinkster-Rendition': 'png',
      } })
    } })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preferred')
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => ({ width: 64, height: new Uint8Array(await blob.arrayBuffer())[0] }))
    const l = loader()
    const source = l.peekSource(values, exec({}), [
      { node: 'producer', output: 'IMAGE' }, { node: 'producer', output: 'MASK' },
    ], 'scene')!
    try {
      l.resolve(source)
      await vi.waitFor(() => expect(requests).toContain('IMAGE'))
      await flush()
      published = true
      await vi.waitFor(() => expect(l.resolve(source)).toMatchObject({ width: 64, height: status === 409 ? 48 : 64 }))
      expect(requests.every((output) => output === 'IMAGE' || output === 'MASK')).toBe(true)
    } finally { l.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals() }
  })

  it.each([undefined, 'PQ to sRGB'])('fetches and decodes a declared PNG with server color conversion %s', async (colorTransform) => {
    const urls: string[] = []
    const fetchFn: FetchLike = async (url) => {
      urls.push(url)
      const rendition = new URL(url).searchParams.get('rendition')
      if (rendition === null) {
        return new Response(JSON.stringify({
          available: true,
          descriptor: { typeId: 'comfy.IMAGE', fingerprint: 'fp-image' },
          renditions: [{ kind: 'png', mime: 'image/png', default: true }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'X-Dinkster-Type-Id': 'comfy.IMAGE',
          'X-Dinkster-Fingerprint': 'fp-image',
          'X-Dinkster-Rendition': 'png',
          ...(colorTransform === undefined ? {} : { 'X-Dinkster-Color-Transform': colorTransform }),
        },
      })
    }
    const valuesClient = new DinksterValuesClient({ baseUrl: 'http://backend', clientId: 'client-1', fetchFn })
    const bitmap = { width: 64, height: 48 }
    const decode = vi.fn(async () => bitmap)
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:image')
    vi.stubGlobal('createImageBitmap', decode)
    try {
      const source = loader().peekSource(valuesClient, exec({}), candidates, 'scene1')
      expect(source).toBeDefined()
      await expect(source!.load()).resolves.toEqual({
        image: bitmap,
        typeId: 'comfy.IMAGE',
        mime: 'image/png',
        src: 'blob:image',
        download: { src: 'blob:image', name: 'image.png' },
        width: 64,
        height: 48,
        ...(colorTransform === undefined ? {} : { colorTransform }),
      })
      expect(urls.map((url) => new URL(url).searchParams.get('rendition'))).toEqual([null, 'png'])
      expect(new URL(urls[0]!).searchParams.get('jobId')).toBe('p1')
      expect(new URL(urls[0]!).searchParams.get('nodeId')).toBe('n1')
      expect(new URL(urls[0]!).searchParams.get('outputId')).toBe('image')
      expect(decode).toHaveBeenCalledTimes(1)
    } finally {
      create.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('waits for execution to finish before inspecting a folded video and settles genuine poster failures', async () => {
    const l = loader()
    const bitmap = { width: 128, height: 72 }
    vi.stubGlobal('createImageBitmap', async () => bitmap)
    const requests: string[] = []
    const client = new DinksterValuesClient({ baseUrl: 'http://backend', clientId: 'client', fetchFn: async url => {
      const query = new URL(url).searchParams
      if (!query.has('rendition')) return Response.json({ available: true, descriptor: { typeId: 'VIDEO', fingerprint: 'fp' },
        renditions: [{ kind: 'poster', mime: 'image/png' }] })
      requests.push(query.get('nodeId')!)
      if (query.get('nodeId') === 'broken') return Response.json({ reason: 'rendition_unavailable' }, { status: 404 })
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        headers: { 'Content-Type': 'image/png', 'X-Dinkster-Fingerprint': 'fp', 'X-Dinkster-Rendition': 'poster' },
      })
    } })
    const read = (node: string, status: 'running' | 'completed') => {
      const source = l.peekSource(client, { ...exec({}), status }, [{ node, output: 'video', mediaKind: 'video' }], node, 0, true)
      return source && l.resolve(source)
    }
    try {
      const mixed = { ...exec({ outputs: { make: { video: { typeId: 'VIDEO' }, still: { typeId: 'IMAGE' } } } }), status: 'running' as const }
      expect(l.peekSource(client, mixed, [{ node: 'make', output: 'video' }, { node: 'make', output: 'still' }], 'make', 0, true)?.typeId).toBe('IMAGE')
      read('make', 'running')
      await flush()
      expect(requests).toEqual([])
      read('make', 'completed')
      read('broken', 'completed')
      await flush()
      expect(read('make', 'completed')?.image).toBe(bitmap)
      expect(read('broken', 'completed')?.status).toBe('unavailable')
      await flush()
      expect(requests.sort()).toEqual(['broken', 'make'])
    } finally { l.dispose(); vi.unstubAllGlobals() }
  })

  it('keeps audio and video reads settled when a large video comparison enters view', async () => {
    const reads: string[] = []
    const client = new DinksterValuesClient({ baseUrl: 'http://backend', clientId: 'client', fetchFn: async url => {
      const query = new URL(url).searchParams
      const output = query.get('outputId')!
      reads.push(output)
      if (query.has('rendition')) return new Response(bytesOfMedia('video/mp4').buffer as ArrayBuffer, {
        headers: { 'Content-Type': 'video/mp4', 'X-Dinkster-Fingerprint': output, 'X-Dinkster-Rendition': 'preview' },
      })
      return Response.json(output === 'sound'
        ? { available: true, descriptor: { typeId: 'AUDIO', fingerprint: output }, renditions: [{ kind: 'wav', mime: 'audio/wav' }] }
        : { available: true, descriptor: { typeId: 'VIDEO', fingerprint: output,
            meta: { effective: { width: 7680, height: 4320, frame_count: 24 } } },
          renditions: [{ kind: 'preview', mime: 'video/mp4', default: true }] })
    } })
    let visible = false
    const l = createPreviewLoader({
      assetUrlForExecution: () => '', assetUrlForInput: () => undefined, onDecoded: () => {},
      deferPeek: id => id === 'compare' && !visible,
    })
    try {
      const sources = ['sound', 'video', 'result', 'image_a'].map(output =>
        l.peekSource(client, exec({}), [{ node: 'n1', output }], output === 'image_a' ? 'compare' : output)!)
      const refresh = () => sources.map(source => l.resolve(source)?.kind)
      refresh()
      await flush()
      expect(reads).not.toContain('image_a')
      visible = true
      refresh()
      await flush()
      const settled = reads.length
      for (let pass = 0; pass < 3; pass++) {
        expect(refresh()).toEqual(['audio', 'video', 'video', 'video'])
        await flush()
      }
      expect(reads.filter(output => output === 'sound')).toHaveLength(1)
      expect(reads).toHaveLength(settled)
    } finally { l.dispose() }
  })

  it.each([
    ['video/mp4', 'video'],
    ['video/webm', 'video'],
    ['audio/wav', 'audio'],
  ] as const)('discriminates %s bytes without feeding them to image decode', async (mime, kind) => {
    const renditionKind = kind === 'video' ? 'preview' : kind
    const valuesClient = new DinksterValuesClient({
      baseUrl: 'http://backend', clientId: 'client-1', fetchFn: async (url) =>
        new URL(url).searchParams.has('rendition')
          ? new Response(bytesOfMedia(mime).buffer as ArrayBuffer, { status: 200, headers: { 'Content-Type': mime, 'X-Dinkster-Fingerprint': 'fp', 'X-Dinkster-Rendition': renditionKind } })
          : new Response(JSON.stringify({ available: true, descriptor: { typeId: kind.toUpperCase(), fingerprint: 'fp',
            ...(kind === 'video' ? { meta: { effective: { width: 320, height: 180, frame_count: 24 } } } : {}),
          }, renditions: [{ kind: renditionKind, mime, default: true }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    })
    const decode = vi.fn()
    vi.stubGlobal('createImageBitmap', decode)
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue(`blob:${kind}`)
    try {
      const source = loader().peekSource(valuesClient, exec({}), candidates, 'scene1')!
      const loaded = await source.load()
      if (kind === 'audio') {
        expect(loaded).toMatchObject({ kind: 'audio', src: '', audio: { meta: {} } })
        expect(loaded.audio?.load).toBeTypeOf('function')
      } else expect(loaded).toMatchObject({ kind, src: `blob:${kind}`, mime, width: 320, height: 180 })
      expect(loaded.download?.previewOnly).toBe(kind === 'video' ? true : undefined)
      expect(decode).not.toHaveBeenCalled()
      expect(create).toHaveBeenCalledTimes(kind === 'audio' ? 0 : 1)
    } finally {
      create.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('offers a sound output for download as one WAV fetched only when pressed', async () => {
    const requests: string[] = []
    const valuesClient = new DinksterValuesClient({
      baseUrl: 'http://backend', clientId: 'client-1', fetchFn: async (url) => {
        const rendition = new URL(url).searchParams.get('rendition')
        if (rendition !== null) requests.push(rendition)
        return rendition !== null
          ? new Response(bytesOfMedia('audio/wav').buffer as ArrayBuffer, { status: 200, headers: { 'Content-Type': 'audio/wav', 'X-Dinkster-Fingerprint': 'fp', 'X-Dinkster-Rendition': rendition } })
          : new Response(JSON.stringify({ available: true, descriptor: { typeId: 'AUDIO', fingerprint: 'fp', meta: { duration: 2 } }, renditions: [{ kind: 'wav', mime: 'audio/wav' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      },
    })
    const loaded = await loader().peekSource(valuesClient, exec({}), [{ node: 'n1', output: 'sound' }], 'scene1')!.load()
    expect(loaded).toMatchObject({ kind: 'audio', download: { name: 'sound.wav' } })
    expect(requests).toEqual([])
    const blob = await loaded.download!.load!(new AbortController().signal)
    expect(requests).toEqual(['wav'])
    expect(blob.type).toBe('audio/wav')
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytesOfMedia('audio/wav'))
  })

  it('a comfy.IMAGE with no declared rendition shows a retryable failure', async () => {
    const fetchFn = vi.fn<FetchLike>(async () => new Response(JSON.stringify({
      available: true,
      descriptor: { typeId: 'comfy.IMAGE', fingerprint: 'fp-image' },
      renditions: [],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const valuesClient = new DinksterValuesClient({ baseUrl: 'http://backend', clientId: 'client-1', fetchFn })
    const l = loader()
    const source = l.peekSource(valuesClient, exec({}), candidates, 'scene1')!
    l.resolve(source)
    await flush()
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const retry = l.peekSource(valuesClient, exec({}), candidates, 'scene1')!
    expect(l.unavailable!(retry)).toBe(false)
    expect(l.resolve(retry)).toMatchObject({ kind: 'image', status: 'failed' })
    await flush()
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })
})

describe('deriveNodePreviewSurface frame-ring animation', () => {
  const surfaceArgs = (e: ExecutionState, l: ReturnType<typeof loader>, running = true) => ({
    nodeId: 'n1',
    isSubgraph: false,
    schema: undefined,
    exec: e,
    runtimeIds: ['n1'],
    runtimeIdsOf: undefined,
    running,
    frozen: false,
    exactProducer: undefined,
    companionSources: new Map(),
    values: undefined,
    selectedAsset: undefined,
    loader: l,
    outputKey: 'n1',
  })

  it.each(['TRIM', 'CROP'].flatMap(widgetType => [false, true].map(file => [widgetType, file] as const)))(
    'loads %s output only when open and reuses only its current still (file: %s)', async (widgetType, file) => {
      const l = loader()
      const schema: NodeSchema = { type: 'test.edit', displayName: 'Edit', category: 'test', source: 'v3', isOutputNode: false, body: [
        { kind: 'editor', id: 'edit', widget: { widgetType, options: {} } },
        { kind: 'output', id: 'video', type: { kind: 'concrete', name: 'VIDEO' }, preview: true },
      ] }
      let revision = 0
      let allowed = true
      const load = vi.fn(async () => ({ kind: 'video' as const, image: {} as CanvasImageSource, width: 17, height: 29 }))
      l.sourceFor = () => file ? undefined : { key: `output:${revision}`, current: () => allowed, load }
      l.inputAssetSource = (_digest, _type, _kind, _edits, _rendition, folded) => ({
        key: `file:${revision}:${folded}`, current: () => allowed, load,
      })
      const args = { ...surfaceArgs(exec({}), l, false), schema, folded: true,
        ...(file && { selectedAsset: { digest: 'clip', mediaType: 'video/mp4', mediaKind: 'video' as const,
          name: 'clip.mp4', count: 1, outputId: 'video' } }),
      }
      try {
        const cold = deriveNodePreviewSurface(args)
        await flush()
        expect(load).not.toHaveBeenCalled()
        expect(cold.preview).toEqual({ statusCaption: '' })
        deriveNodePreviewSurface({ ...args, folded: false })
        await vi.waitFor(() => expect(deriveNodePreviewSurface(args).preview?.width).toBe(17))
        expect(load).toHaveBeenCalledTimes(1)
        revision++
        expect(deriveNodePreviewSurface(args).preview).toEqual({ statusCaption: '' })
        await flush()
        expect(load).toHaveBeenCalledTimes(1)
        // Another open consumer still prepares the new output independently.
        deriveNodePreviewSurface({ ...args, folded: false, nodeId: 'consumer', schema: undefined })
        await vi.waitFor(() => expect(deriveNodePreviewSurface(args).preview?.height).toBe(29))
        expect(load).toHaveBeenCalledTimes(2)
        allowed = false
        expect(deriveNodePreviewSurface(args).preview).toEqual({ statusCaption: '' })
        l.sourceFor = () => undefined
        l.inputAssetSource = () => undefined
        expect(deriveNodePreviewSurface(args).preview).toEqual({ statusCaption: '' })
        expect(load).toHaveBeenCalledTimes(2)
      } finally { l.dispose() }
    },
  )

  it('keeps only the current warm video input while its own result loads', async () => {
    let offscreen = true
    const l = createPreviewLoader({
      assetUrlForExecution: () => '', assetUrlForInput: digest => `http://backend/${digest}`,
      deferPeek: () => offscreen,
      inputVideoAvailable: async () => true, onDecoded: () => {},
    })
    const selectedAsset = { digest: 'clip', name: 'clip.webm', mediaKind: 'video' as const, mediaType: 'video/webm', count: 1 }
    const e = { ...exec({}), nodes: { n1: { state: 'done' as const, outputs: { video: { typeId: 'VIDEO' } } } } }
    const args = { ...surfaceArgs(e, l, false), selectedAsset, exactProducer: () => true, runtimeIdsOf: () => ['n1'], values: {} as DinksterValuesClient }
    let finish!: (result: NodePreview) => void
    const load = vi.fn(() => new Promise<NodePreview>(resolve => { finish = resolve }))
    l.peekSource = () => ({ key: 'result', peekNodeId: 'n1', mediaKind: 'video', load })
    try {
      const input = { ...args, values: undefined }
      await vi.waitFor(() => expect(deriveNodePreviewSurface(input).preview?.src).toBe('http://backend/clip'))
      expect(deriveNodePreviewSurface(args).preview?.status).toBe('loading')
      expect(load).not.toHaveBeenCalled()
      offscreen = false
      expect(deriveNodePreviewSurface(args)).toMatchObject({
        preview: { state: 'estimate', src: 'http://backend/clip' }, source: { inputAsset: { digest: 'clip' } },
      })
      for (const change of [{ frozen: true }, { exactProducer: () => false }, { selectedAsset: { ...selectedAsset, digest: 'other' } }]) {
        expect(deriveNodePreviewSurface({ ...args, ...change }).preview?.status).toBe('loading')
      }
      finish({ kind: 'video', src: 'blob:result' })
      await vi.waitFor(() => expect(deriveNodePreviewSurface(args).preview).toEqual({
        kind: 'video', src: 'blob:result', sourceLease: expect.objectContaining({ retain: expect.any(Function), release: expect.any(Function) }),
      }))
      expect(load).toHaveBeenCalledTimes(1)
    } finally { l.dispose() }
  })

  it('keeps the selected output kind while its picture loads after another output is unavailable', async () => {
    let start!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => { start = resolve })
    const held = new Promise<void>((resolve) => { release = resolve })
    const descriptor = { typeId: 'MASK', fingerprint: 'mask', meta: { shape: [1, 29, 17] } }
    const values = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (url) => {
      const query = new URL(url)
      if (query.searchParams.get('outputId') === 'video') return Response.json({ available: false, reason: 'not-retained', error: 'Not retained' }, { status: 404 })
      if (!query.searchParams.has('rendition')) return Response.json({ available: true, descriptor,
        renditions: [{ kind: 'png', mime: 'image/png', default: true }] })
      start()
      await held
      return new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/png' } })
    } })
    const schema: NodeSchema = { type: 'test.media', displayName: 'Media', category: 'test', source: 'v3', isOutputNode: false, body: [
      { kind: 'output', id: 'video', type: { kind: 'concrete', name: 'VIDEO' }, preview: true },
      { kind: 'output', id: 'mask', type: { kind: 'concrete', name: 'MASK' }, preview: true },
    ] }
    const e = { ...exec({}), nodes: { n1: { state: 'done' as const, outputs: {
      video: { typeId: 'VIDEO' }, mask: { typeId: 'MASK' },
    } } } }
    const l = loader()
    const args = { ...surfaceArgs(e, l, false), schema, values, runtimeIdsOf: () => ['n1'], frozen: true }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 17, height: 29 })))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mask')
    try {
      deriveNodePreviewSurface(args)
      await started
      expect(deriveNodePreviewSurface(args).preview).toMatchObject({ status: 'loading', typeId: 'MASK', kind: 'image' })
      release()
      await vi.waitFor(() => expect(deriveNodePreviewSurface(args).preview).toMatchObject({ typeId: 'MASK', width: 17, height: 29 }))
    } finally {
      release()
      l.dispose()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('shows only the selected scoped output text, including stored group members', () => {
    const schema: NodeSchema = { type: 'test.scoped-preview', displayName: 'Scoped preview', category: 'test', source: 'v3', isOutputNode: false, body: [{
      kind: 'choice', id: 'result_kind', required: true, default: 'plain', shared: [], options: [
        { key: 'plain', rows: [{ kind: 'output', id: 'result', type: { kind: 'concrete', name: 'STRING' }, preview: true }] },
        { key: 'grouped', rows: [{ kind: 'group', id: 'results', grows: 'button', minMembers: 0,
          keys: { kind: 'named', names: ['first', 'second'] },
          value: { kind: 'output', id: 'value', type: { kind: 'concrete', name: 'STRING' }, preview: true } }] },
      ],
    }] }
    const e = { ...exec({}), nodes: { n1: { state: 'done' as const, outputs: {
      'result_kind.result': { typeId: 'STRING', value: 'Plain result' },
      'result_kind.results.second': { typeId: 'STRING', value: 'Second member result' },
      unrelated: { typeId: 'STRING', value: 'Not the preview' },
    } } } }
    const l = loader()
    const args = { ...surfaceArgs(e, l, false), schema, frozen: true, runtimeIdsOf: () => ['n1'] }
    try {
      expect(hasPreviewSurface(schema)).toBe(true)
      expect(deriveNodePreviewSurface({ ...args, elaborated: elaborateInterface(schema, {
        values: {}, dynamic: { result_kind: { selected: 'plain' } },
      }) }).text).toEqual({ text: 'Plain result' })
      expect(deriveNodePreviewSurface({ ...args, elaborated: elaborateInterface(schema, {
        values: {}, dynamic: { result_kind: { selected: 'grouped' }, 'result_kind.results': { members: ['second'] } },
      }) }).text).toEqual({ text: 'Second member result' })
      expect(deriveNodePreviewSurface({ ...args, elaborated: elaborateInterface(schema, {
        values: {}, dynamic: { result_kind: { selected: 'grouped' }, 'result_kind.results': { members: [] } },
      }) }).text).toBeUndefined()
    } finally {
      l.dispose()
    }
  })

  it('keeps completed native imagery authoritative over a late frame, but shows running and frame-only previews', async () => {
    const frame = new Blob(['late-frame'])
    const frameBitmap = { width: 3, height: 2 }
    const outputBitmap = { width: 64, height: 48 }
    vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => blob === frame ? frameBitmap : outputBitmap))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:native-output')
    const values = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (url) =>
      new URL(url).searchParams.has('rendition')
        ? new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/png' } })
        : Response.json({ available: true, descriptor: { typeId: 'IMAGE', fingerprint: 'native-image' }, renditions: [{ kind: 'png', mime: 'image/png', default: true }] }),
    })
    const l = loader()
    const e = { ...exec({ previews: { n1: { payload: frame, timestamp: 5 } }, outputs: { n1: { IMAGE: { typeId: 'IMAGE', fingerprint: 'native-image' } } } }), nodes: {} }
    const args = { ...surfaceArgs(e, l, false), values, runtimeIdsOf: () => ['n1'] }
    try {
      deriveNodePreviewSurface(args)
      await flush(); await flush()
      expect(deriveNodePreviewSurface(args).preview).toMatchObject(outputBitmap)
      expect(deriveNodePreviewSurface(args).source).toMatchObject({ runtimeId: 'n1', outputId: 'IMAGE' })
      expect(deriveNodePreviewSurface(args).preview).toMatchObject({ ...outputBitmap, state: 'cached' })
      const edited = { ...args, exactProducer: () => false }
      expect(deriveNodePreviewSurface(edited).preview).toMatchObject({ ...outputBitmap, state: 'cached' })
      expect(deriveNodePreviewSurface({ ...edited, frozen: true }).preview).not.toHaveProperty('state')
      expect(deriveNodePreviewSurface({ ...args, frozen: true }).preview).not.toHaveProperty('state')
      expect(deriveNodePreviewSurface({ ...args, exactProducer: () => true }).preview).not.toHaveProperty('state')
      deriveNodePreviewSurface({ ...args, running: true })
      await flush()
      expect(deriveNodePreviewSurface({ ...args, running: true }).preview).toMatchObject(frameBitmap)
      expect(deriveNodePreviewSurface({ ...args, running: true }).preview).not.toHaveProperty('state')
      expect(deriveNodePreviewSurface({ ...args, exec: { ...e, outputs: {} } }).preview).toMatchObject(frameBitmap)
      const partial = {
        ...args, retainedRuntimeIds: new Set(['n1']),
        exec: { ...e, key: 'partial-run', ref: { ...e.ref, prompt: asPromptId('partial-job') } },
      }
      deriveNodePreviewSurface(partial)
      await flush(); await flush()
      expect(deriveNodePreviewSurface(partial).preview).toMatchObject({ ...frameBitmap, state: 'cached' })
    } finally {
      l.dispose()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  const ringExec = (rings: Record<string, unknown> | undefined, latest: Blob): ExecutionState =>
    ({
      ...exec({ previews: { n1: { payload: latest, timestamp: 5 } } }),
      ...(rings === undefined
        ? {}
        : {
            previewRings: Object.fromEntries(
              Object.entries(rings).map(([id, ring]) => [id, { '': ring }]),
            ),
          }),
    }) as unknown as ExecutionState

  it('attaches the decoded ring as animation on a running node', async () => {
    const bitmap = { width: 8, height: 6 }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    try {
      const blob0 = new Blob(['f0'])
      const blob2 = new Blob(['f2'])
      const e = ringExec({
        n1: {
          frameCount: 3,
          fps: 16,
          frames: {
            0: { payload: blob0, timestamp: 4, frameIndex: 0, frameCount: 3 },
            2: { payload: blob2, timestamp: 5, frameIndex: 2, frameCount: 3 },
          },
        },
      }, blob2)
      const l = loader()
      const first = deriveNodePreviewSurface(surfaceArgs(e, l))
      // First pass kicks the slot decodes; the ring shape is already there.
      expect(first.preview?.animation?.frames).toEqual([undefined, undefined, undefined])
      await flush()
      const second = deriveNodePreviewSurface(surfaceArgs(e, l))
      expect(second.preview?.animation?.fps).toBe(16)
      expect(second.preview?.animation?.frames).toEqual([bitmap, undefined, bitmap])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('an absurd frameCount never allocates a frames array', () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1 })))
    try {
      const l = loader()
      const huge = ringExec({
        n1: {
          frameCount: Number.MAX_SAFE_INTEGER,
          fps: 16,
          frames: { 0: { payload: new Blob(['s']), timestamp: 5 } },
        },
      }, new Blob(['s']))
      expect(deriveNodePreviewSurface(surfaceArgs(huge, l)).preview?.animation).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

const bytesOfMedia = (mime = 'video/mp4'): Uint8Array => mime === 'video/mp4'
  ? new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70])
  : mime === 'video/webm'
    ? new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])
    : new TextEncoder().encode('RIFF0000WAVE')

describe('represented asset source precedence', () => {
  const representedAsset = {
    digest: `blake3:${'a'.repeat(64)}`,
    name: 'image.png',
    count: 1,
    mediaType: 'image/png',
    mediaKind: 'image' as const,
    outputId: 'image',
  }
  const selectedSource: PreviewSource = {
    key: `asset:${representedAsset.digest}`,
    load: () => Promise.reject(new Error('unused')),
  }
  const currentSource: PreviewSource = {
    key: 'execution:current',
    runtimeId: 'current',
    outputId: 'image',
    load: () => Promise.reject(new Error('unused')),
  }
  const retainedSource: PreviewSource = {
    key: 'execution:retained',
    runtimeId: 'retained',
    outputId: 'image',
    load: () => Promise.reject(new Error('unused')),
  }
  const decoded = { image: {} as CanvasImageSource, width: 4, height: 3 }
  const previewLoader = (): PreviewLoader => ({
    sourceFor: (_exec, runtimeIds) =>
      runtimeIds.includes('current')
        ? currentSource
        : runtimeIds.includes('retained')
          ? retainedSource
          : undefined,
    inputAssetSource: () => selectedSource,
    peekSource: () => undefined,
    resolve: () => decoded,
  })
  const args = (runtimeIds: readonly string[], retainedRuntimeIds?: ReadonlySet<string>) => ({
    nodeId: 'loader',
    isSubgraph: false,
    schema: undefined,
    exec: exec({}),
    runtimeIds,
    runtimeIdsOf: undefined,
    running: false,
    frozen: false,
    exactProducer: () => true,
    ...(retainedRuntimeIds === undefined ? {} : { retainedRuntimeIds }),
    companionSources: new Map(),
    values: undefined,
    selectedAsset: representedAsset,
    loader: previewLoader(),
    outputKey: 'loader',
  })

  it('authoritative current execution imagery wins over the representation', () => {
    const surface = deriveNodePreviewSurface(args(['current']))
    expect(surface.preview).toEqual(decoded)
    expect(surface.source).toBe(currentSource)
  })

  it('recovers selected videos from a failed recorded preview without retrying that output', async () => {
    const l = createPreviewLoader({
      assetUrlForExecution: () => '', assetUrlForInput: (digest) => `http://backend/${digest}`,
      inputVideoAvailable: async () => true,
      onDecoded: () => {},
    })
    const failed = vi.fn(async (): Promise<NodePreview> => ({ kind: 'video', status: 'unavailable' }))
    const source = { ...currentSource, key: 'peek:failed-video', load: failed }
    l.sourceFor = () => source
    const { outputId: _, ...asset } = representedAsset
    const selectedAsset = { ...asset, digest: 'video-a', mediaType: 'video/webm', mediaKind: 'video' as const }
    const surface = (digest = 'video-a', frozen = false, running = false) => deriveNodePreviewSurface({
      ...args(['current']), loader: l, frozen, running, selectedAsset: { ...selectedAsset, digest },
    })
    try {
      surface()
      await flush()
      for (const digest of ['video-a', 'video-b', 'video-a', 'video-b', 'video-a']) {
        await vi.waitFor(() => expect(surface(digest).preview).toMatchObject({ kind: 'video', src: `http://backend/${digest}` }))
      }
      expect(surface('video-a', true).preview).toMatchObject({ kind: 'video', status: 'unavailable' })
      expect(surface('video-a', false, true).preview).toMatchObject({ kind: 'video', status: 'unavailable' })
      expect(failed).toHaveBeenCalledTimes(1)
    } finally { l.dispose() }
  })

  it('the current representation replaces retained cached imagery', () => {
    const surface = deriveNodePreviewSurface(args(['retained'], new Set(['retained'])))
    expect(surface.preview).toEqual({ ...decoded, count: 1, state: 'estimate' })
    expect(surface.source).toMatchObject({ key: selectedSource.key, outputId: 'image' })
    expect(surface.executedOutput).toBeUndefined()
    const changed = deriveNodePreviewSurface({ ...args(['current']), exactProducer: () => false })
    expect(changed.source).toMatchObject({ key: selectedSource.key, outputId: 'image' })
    expect(changed.preview).toEqual({ ...decoded, count: 1, state: 'estimate' })
  })

  it('marks downstream edited pictures before running while leaving the chosen file unmarked', () => {
    const { outputId: _, ...asset } = representedAsset
    const direct = deriveNodePreviewSurface({ ...args([]), selectedAsset: asset })
    expect(direct.preview).toEqual({ ...decoded, count: 1 })
    const edited = deriveNodePreviewSurface({ ...args([]), selectedAsset: {
      ...asset, edits: [{ kind: 'trim', unit: 'time', start: 2, length: 0 }],
    } })
    expect(edited.preview).toEqual({ ...decoded, count: 1, state: 'estimate' })
  })
})

describe('non-inline STRING text preview loading', () => {
  it('loads a completed non-inline STRING preview output via GET /api/values text rendition and abstains on multi-occurrence disagreement', async () => {
    const longText = `tensor(${'x'.repeat(300)})`
    const schema: NodeSchema = {
      type: 'dinkster.utilities.preview_any',
      displayName: 'Preview as Text',
      category: 'utilities',
      source: 'v3',
      isOutputNode: true,
      body: [
        { kind: 'output', id: 'STRING', type: { kind: 'concrete', name: 'STRING' }, preview: true },
        { kind: 'input', id: 'source', type: { kind: 'variable', templateId: 'T' }, optional: false },
        { kind: 'output', id: 'source', type: { kind: 'variable', templateId: 'T' } },
      ],
    }
    const values = new DinksterValuesClient({
      baseUrl: 'http://backend',
      clientId: 'c1',
      fetchFn: async (input) => {
        const url = new URL(input)
        const nodeId = url.searchParams.get('nodeId')
        const rendition = url.searchParams.get('rendition')
        if (rendition === null) {
          return Response.json({
            available: true,
            descriptor: { typeId: 'STRING', fingerprint: `fp-${nodeId}` },
            renditions: [{ kind: 'text', mime: 'text/plain', version: 'v1' }],
          })
        }
        const body = nodeId === 'r[1]/p1' ? `different(${'y'.repeat(300)})` : longText
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Dinkster-Fingerprint': `fp-${nodeId}`, 'X-Dinkster-Rendition': 'text' },
        })
      },
    })
    let decodedTicks = 0
    const l = loader({ onDecoded: () => { decodedTicks += 1 } })
    const completedExec = {
      ...exec({}),
      status: 'completed',
      nodes: {
        p1: { state: 'cached', outputs: { STRING: { typeId: 'STRING' }, source: { typeId: 'list<IMAGE>', length: 1 } } },
        'r[0]/p1': { state: 'done', outputs: { STRING: { typeId: 'STRING' } } },
        'r[1]/p1': { state: 'done', outputs: { STRING: { typeId: 'STRING' } } },
      },
    } as unknown as ExecutionState

    const singleArgs = {
      nodeId: 'p1',
      isSubgraph: false,
      schema,
      exec: completedExec,
      runtimeIds: ['p1'],
      runtimeIdsOf: () => ['p1'],
      running: false,
      frozen: false,
      exactProducer: () => true,
      companionSources: new Map(),
      values,
      selectedAsset: undefined,
      loader: l,
      outputKey: 'p1',
    }
    expect(deriveNodePreviewSurface(singleArgs)).toEqual({})
    await vi.waitFor(() => expect(decodedTicks).toBe(1))
    expect(deriveNodePreviewSurface(singleArgs)).toEqual({ text: { text: longText } })
    expect(deriveNodePreviewSurface({ ...singleArgs, exactProducer: () => false })).toEqual({ text: { text: longText, stale: true } })

    const disagreeArgs = {
      ...singleArgs,
      nodeId: 'pMulti',
      runtimeIds: ['r[0]/p1', 'r[1]/p1'],
      runtimeIdsOf: () => ['r[0]/p1', 'r[1]/p1'],
      outputKey: 'pMulti',
    }
    expect(deriveNodePreviewSurface(disagreeArgs)).toEqual({})
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(deriveNodePreviewSurface(disagreeArgs)).toEqual({})
    l.dispose()
  })
})
