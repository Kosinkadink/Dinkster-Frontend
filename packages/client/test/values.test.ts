/**
 * DinksterValuesClient unit tests: /api/values query construction (runtime
 * region node ids, nested element descent, rendition negotiation),
 * recursive descriptor decode, structured refusal mapping (open reason
 * vocabulary), immutable rendition byte caching, and failure tolerance.
 */
import { describe, expect, it, vi } from 'vitest'
import { defaultRenditionOf, DinksterValuesClient, imageAssetRefsOf, type FetchLike } from '../src/index.js'

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function harness(respond: (url: string) => Response | undefined) {
  const urls: string[] = []
  const fetchFn: FetchLike = async (url) => {
    urls.push(url)
    const res = respond(url)
    if (!res) throw new Error(`unexpected fetch: ${url}`)
    return res
  }
  const client = new DinksterValuesClient({ baseUrl: 'http://test', clientId: 'client-1', fetchFn })
  return { client, urls }
}

const Q = { jobId: 'job-1', nodeId: 'n0', outputId: 'image' }

const OK_SCALAR = {
  available: true,
  descriptor: { typeId: 'INT', fingerprint: 'fp-int', meta: {}, value: 42 },
  renditions: [],
}

it('bounds edited video windows to their exact result and rejects obsolete or unauthorized bytes', async () => {
  const reads: URL[] = []
  let fingerprint = 'edited-video'
  let responseFingerprint = fingerprint
  let status = 200
  let oversized = false
  let cancelled = false
  let stream: ReadableStream<Uint8Array> | undefined
  const client = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'owner-client', fetchFn: async input => {
    const url = new URL(input)
    reads.push(url)
    if (!url.searchParams.has('rendition')) return jsonResponse(200, {
      available: true, descriptor: { typeId: 'VIDEO', fingerprint, meta: {} }, renditions: [],
    })
    if (status !== 200) return jsonResponse(status, { available: false, reason: 'capability-required', message: 'Access revoked' })
    return new Response(stream ?? (oversized ? new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(32 * 1024 * 1024)); controller.enqueue(new Uint8Array(1)) },
      cancel() { cancelled = true },
    }) : new Uint8Array([1, 2, 3])), { headers: { 'Content-Type': 'video/mp4',
      'X-Dinkster-Fingerprint': responseFingerprint, 'X-Dinkster-Type-Id': 'VIDEO', 'X-Dinkster-Rendition': 'preview-window',
      'X-Dinkster-Frame-Time': '121.2' } })
  } })
  const query = { ...Q, element: [2, 1] }
  const peek = await client.peek(query)
  if (!peek.available) throw new Error(peek.error)
  const window = { startMs: 121_250, durationMs: 8750 }
  expect(await client.playbackWindow(query, peek.descriptor, window)).toMatchObject({ available: true,
    fingerprint: 'edited-video', typeId: 'VIDEO', kind: 'preview-window', frameTime: 121.2, bytes: new Uint8Array([1, 2, 3]).buffer })
  expect(Object.fromEntries(reads.at(-1)!.searchParams)).toEqual({ clientId: 'owner-client', jobId: 'job-1',
    nodeId: 'n0', outputId: 'image', element: '2,1', rendition: 'preview-window/pts-v1', fingerprint: 'edited-video',
    start_ms: '121250', duration_ms: '8750' })
  const count = reads.length
  for (const bad of [{ startMs: -1, durationMs: 1 }, { startMs: 0.5, durationMs: 1 },
    { startMs: 0, durationMs: 0 }, { startMs: 0, durationMs: 120_001 }]) {
    expect(await client.playbackWindow(query, peek.descriptor, bad)).toMatchObject({ available: false, reason: 'invalid-rendition' })
  }
  expect(await client.playbackWindow(Q, peek.descriptor, window)).toMatchObject({ available: false, reason: 'stale-value' })
  expect(reads).toHaveLength(count)
  responseFingerprint = 'another-video'
  expect(await client.playbackWindow(query, peek.descriptor, window)).toMatchObject({ available: false, reason: 'malformed-response' })
  responseFingerprint = fingerprint
  status = 403
  expect(await client.playbackWindow(query, peek.descriptor, window)).toMatchObject({ available: false, status: 403, reason: 'capability-required' })
  status = 200; oversized = true
  expect(await client.playbackWindow(query, peek.descriptor, window)).toMatchObject({ available: false, reason: 'malformed-response' })
  expect(cancelled).toBe(true)
  oversized = false
  let finish: (() => void) | undefined
  stream = new ReadableStream({ start(controller) { finish = () => { controller.enqueue(new Uint8Array([4])); controller.close() } } })
  const pending = client.playbackWindow(query, peek.descriptor, window)
  fingerprint = 'replacement-video'
  await client.peek(query)
  finish!()
  expect(await pending).toMatchObject({ available: false, reason: 'stale-value' })
  expect(reads.every(url => url.pathname === '/api/values' && !url.searchParams.has('playback'))).toBe(true)
})

it('streams only the exact result through its own transport without buffering originals', async () => {
  vi.stubGlobal('location', new URL('http://test/'))
  const create = vi.spyOn(URL, 'createObjectURL')
  const lifetime = new AbortController()
  const reads: string[] = []
  let cancelled = 0
  let full = false
  let fingerprint = 'video-one'
  const fetchFn: FetchLike = async (url, init) => {
    const query = new URL(url).searchParams
    if (!query.has('rendition')) return jsonResponse(200, {
      available: true, descriptor: { typeId: 'VIDEO', fingerprint, meta: {} },
      renditions: [{ kind: 'preview', mime: 'video/mp4', version: 'pts-v1' }],
      playback: 'original-or-preview-v1',
    })
    reads.push(url)
    expect(query.get('fingerprint')).toBe('video-one')
    expect(query.get('element')).toBe('2,1')
    expect(new Headers(init?.headers).get('Range')).toBe('bytes=0-0')
    return new Response(new ReadableStream({ cancel() { cancelled++ } }), {
      status: full ? 200 : 206,
      headers: { 'Content-Type': 'video/webm', 'Content-Range': 'bytes 0-0/99000',
        'X-Dinkster-Type-Id': 'VIDEO', 'X-Dinkster-Fingerprint': fingerprint,
        'X-Dinkster-Rendition': 'original' },
    })
  }
  const query = { ...Q, element: [2, 1] }
  const client = new DinksterValuesClient({ baseUrl: 'http://test', clientId: 'client-1', fetchFn,
    sharedTransport: true, lifetime: lifetime.signal })
  try {
    const peek = await client.peek(query)
    if (!peek.available) throw new Error(peek.error)
    const source = await client.playback(query, peek.descriptor)
    expect(source?.mime).toBe('video/webm')
    expect(source?.src).toBe(reads[0])
    expect(source?.nativeSeek).toBe(true)
    source?.dispose()
    full = true
    expect(await client.playback(query, peek.descriptor)).toBeUndefined()
    expect(cancelled).toBe(2)
    expect(create).not.toHaveBeenCalled()
    const custom = new DinksterValuesClient({ baseUrl: 'http://test', clientId: 'client-1', fetchFn })
    const customPeek = await custom.peek(query)
    if (!customPeek.available) throw new Error(customPeek.error)
    expect(await custom.playback(query, customPeek.descriptor)).toBeUndefined()
    expect(reads).toHaveLength(2)
    fingerprint = 'video-two'
    await client.peek(query)
    expect(await client.playback(query, peek.descriptor)).toBeUndefined()
    expect(reads).toHaveLength(2)
    lifetime.abort()
    await expect(client.playback(query, peek.descriptor)).rejects.toThrow()
  } finally {
    lifetime.abort()
    create.mockRestore()
    vi.unstubAllGlobals()
  }
})

describe('peek: descriptor decode', () => {

  it('decodes declared renditions including pack-registered kinds', async () => {
    const body = {
      available: true,
      descriptor: { typeId: 'std.image', fingerprint: 'fp-img', meta: {} },
      renditions: [
        { kind: 'thumb', mime: 'image/webp' },
        { kind: 'png', mime: 'image/png', cacheKey: 'png/stored-v1', default: true },
      ],
    }
    const { client } = harness(() => jsonResponse(200, body))
    const res = await client.peek(Q)
    expect(res.available).toBe(true)
    if (res.available) {
      expect(res.renditions).toEqual([
        { kind: 'thumb', mime: 'image/webp' },
        { kind: 'png', mime: 'image/png', cacheKey: 'png/stored-v1', default: true },
      ])
      expect(defaultRenditionOf(res.renditions)?.kind).toBe('png')
    }
  })

  it('falls back to the first declared rendition when none is default', () => {
    expect(defaultRenditionOf([{ kind: 'a', mime: 'x' }, { kind: 'b', mime: 'y' }])?.kind).toBe('a')
    expect(defaultRenditionOf([])).toBeUndefined()
  })

})

describe('peek: refusals', () => {
  it.each([
    [404, 'unknown-job'],
    [404, 'unknown-output'],
    [404, 'not-retained'],
    [404, 'bad-element'],
    [409, 'not-complete'],
    [410, 'evicted'],
    [406, 'type-not-loadable'],
  ])('maps %i %s to structured data', async (status, reason) => {
    const { client } = harness(() => jsonResponse(status, { available: false, reason, error: reason, message: `msg ${reason}` }))
    const res = await client.peek(Q)
    expect(res).toEqual({ available: false, reason, status, error: `msg ${reason}` })
  })

  it('preserves authorization codes and messages when the server omits a value reason', async () => {
    const { client } = harness(() => jsonResponse(403, {
      error: 'capability-required',
      message: 'scope shared requires jobs:read',
    }))
    await expect(client.peek(Q)).resolves.toEqual({
      available: false,
      reason: 'capability-required',
      status: 403,
      error: 'scope shared requires jobs:read',
    })
  })

  it('maps a non-JSON error body to http-error with the status', async () => {
    const { client } = harness(() => new Response('nope', { status: 500 }))
    const res = await client.peek(Q)
    expect(res).toEqual({ available: false, reason: 'http-error', status: 500, error: 'The engine reported an error.' })
  })

  it('maps network failure to a status-0 http-error refusal', async () => {
    const client = new DinksterValuesClient({
      baseUrl: 'http://test',
      clientId: 'c',
      fetchFn: async () => {
        throw new Error('boom')
      },
    })
    const res = await client.peek(Q)
    expect(res).toEqual({ available: false, reason: 'http-error', status: 0, error: 'The engine did not answer.' })
  })

})

describe('rendition: bytes and immutable cache', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const renditionResponse = (fingerprint: string, kind: string): Response =>
    new Response(PNG.slice().buffer, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        ETag: `"${fingerprint}/${kind}"`,
        'X-Dinkster-Type-Id': 'std.image',
        'X-Dinkster-Fingerprint': fingerprint,
        'X-Dinkster-Rendition': kind,
      },
    })

  it('shares only the same batch and size without letting one tile cancel the other', async () => {
    const { client, urls } = harness(url => url.includes('rendition=')
      ? renditionResponse('batch', 'thumbnail')
      : jsonResponse(200, { available: true, descriptor: { typeId: 'IMAGE', fingerprint: 'batch' }, renditions: [{ kind: 'thumbnail', mime: 'image/png', parameters: ['batch', 'size'] }] }))
    expect((await client.peek(Q)).available).toBe(true)
    const controller = new AbortController()
    const first = client.rendition(Q, 'thumbnail', { signal: controller.signal, batch: 1, size: 128 })
    const second = client.rendition(Q, 'thumbnail', { batch: 1, size: 128 })
    const other = client.rendition(Q, 'thumbnail', { batch: 2, size: 128 })
    const large = client.rendition(Q, 'thumbnail', { batch: 1, size: 512 })
    controller.abort()
    expect(await first).toMatchObject({ available: false, reason: 'aborted' })
    expect((await second).available && (await other).available && (await large).available).toBe(true)
    expect(urls.slice(1).map(url => new URL(url).searchParams.get('size'))).toEqual(['128', '128', '512'])
  })

  it('fetches raw bytes with rendition metadata from headers', async () => {
    const { client, urls } = harness(() => renditionResponse('fp-1', 'png'))
    const res = await client.rendition(Q, 'default')
    expect(new URL(urls[0]!).searchParams.get('rendition')).toBe('default')
    expect(res.available).toBe(true)
    if (res.available) {
      expect(new Uint8Array(res.bytes)).toEqual(PNG)
      expect(res.mime).toBe('image/png')
      expect(res.kind).toBe('png') // the SERVED kind, not the requested 'default'
      expect(res.reportedKind).toBe('png')
      expect(res.fingerprint).toBe('fp-1')
      expect(res.typeId).toBe('std.image')
      expect(res.etag).toBe('"fp-1/png"')
    }
  })

  it.each(['png', 'default'])('requests and rotates the advertised cacheKey for %s callers', async (kind) => {
    let cacheKey = 'png/stored-v1'
    let reads = 0
    const { client, urls } = harness((url) => {
      const selector = new URL(url).searchParams.get('rendition')
      if (selector === null) return jsonResponse(200, {
        available: true,
        descriptor: { typeId: 'std.image', fingerprint: 'fp-1' },
        renditions: [{ kind: 'png', mime: 'image/png', default: true, cacheKey }],
      })
      return new Response(new Uint8Array([++reads]).buffer, { headers: {
        ETag: `"fp-1/${selector}"`,
        'X-Dinkster-Fingerprint': 'fp-1',
        'X-Dinkster-Rendition': 'png',
      } })
    })
    await client.peek(Q)
    const first = await client.rendition(Q, kind)
    expect(await client.rendition(Q, kind)).toEqual(first)
    cacheKey = 'png/stored-v2'
    await client.peek(Q)
    const second = await client.rendition(Q, kind)
    expect(await client.rendition(Q, kind)).toEqual(second)
    expect(urls.filter((url) => new URL(url).searchParams.has('rendition')).map((url) =>
      new URL(url).searchParams.get('rendition'))).toEqual(['png/stored-v1', 'png/stored-v2'])
    expect(reads).toBe(2)
    if (!first.available || !second.available) expect.unreachable('both renditions should succeed')
    else {
      expect(first.kind).toBe('png')
      expect(new Uint8Array(first.bytes)).toEqual(new Uint8Array([1]))
      expect(new Uint8Array(second.bytes)).toEqual(new Uint8Array([2]))
    }
  })

  it.each(['png', 'default'])('registers peek identity changes for existing %s callers', async (kind) => {
    let version: string | undefined = 'v1'
    let fingerprint = 'fp-1'
    let reads = 0
    const { client } = harness((url) => new URL(url).searchParams.has('rendition')
      ? new Response(new Uint8Array([++reads]).buffer, { headers: { ETag: '"opaque"' } })
      : jsonResponse(200, {
        available: true, descriptor: { typeId: 'comfy.IMAGE', fingerprint },
        renditions: [{ kind: 'png', mime: 'image/png', default: true, version }],
      }))
    await client.rendition(Q, kind)
    await client.peek(Q)
    const old = await client.rendition(Q, kind)
    await client.peek(Q)
    expect(await client.rendition(Q, kind)).toEqual(old)
    expect(reads).toBe(2)
    version = 'v2'
    await client.peek(Q)
    const updated = await client.rendition(Q, kind)
    expect(await client.rendition(Q, kind)).toEqual(updated)
    expect(reads).toBe(3)
    fingerprint = 'fp-2'
    await client.peek(Q)
    await client.rendition(Q, kind)
    expect(reads).toBe(4)
    version = undefined
    await client.peek(Q)
    await client.rendition(Q, kind)
    expect(reads).toBe(5)
  })

  it('does not revive cached v1 bytes when an older peek finishes after a successful v2 peek', async () => {
    let version = 'v1'
    let peeks = 0
    let reads = 0
    let finishPeek!: () => void
    let beginPeek!: () => void
    const peekStarted = new Promise<void>((resolve) => { beginPeek = resolve })
    const { client } = harness((url) => {
      if (new URL(url).searchParams.has('rendition')) {
        reads++
        return new Response(version, { headers: { ETag: `"${version}"` } })
      }
      const response = jsonResponse(200, {
        ...OK_SCALAR, renditions: [{ kind: 'png', mime: 'image/png', version }],
      })
      if (++peeks === 2) {
        const readText = response.text.bind(response)
        response.text = async () => {
          const text = await readText()
          beginPeek()
          return new Promise((resolve) => { finishPeek = () => resolve(text) })
        }
      }
      return response
    })
    await client.peek(Q)
    expect(await client.rendition(Q, 'png')).toMatchObject({ available: true, etag: '"v1"' })
    const older = client.peek(Q)
    await peekStarted
    version = 'v2'
    await client.peek(Q)
    const current = await client.rendition(Q, 'png')
    expect(current).toMatchObject({ available: true, etag: '"v2"' })
    finishPeek()
    expect(await older).toMatchObject({ available: true, renditions: [{ version: 'v1' }] })
    expect(await client.rendition(Q, 'png')).toEqual(current)
    expect(reads).toBe(2)
  })

  it('isolates element, frame, and window bytes with the same fingerprint and kind', async () => {
    let nextByte = 1
    const { client, urls } = harness(() => new Response(new Uint8Array([nextByte++]).buffer, {
      headers: {
        ETag: '"shared-etag"',
        'X-Dinkster-Fingerprint': 'same-fp',
        'X-Dinkster-Rendition': 'preview',
      },
    }))
    const element = await client.rendition({ ...Q, element: [1] }, 'preview')
    const frame = await client.rendition(Q, 'preview', { frame: 1 })
    const window = await client.rendition(Q, 'preview', { window: { start: 1, duration: 2 } })
    const shifted = await client.rendition(Q, 'preview', { frame: 1, offset: -1 })
    const elementAgain = await client.rendition({ ...Q, element: [1] }, 'preview')
    const frameAgain = await client.rendition(Q, 'preview', { frame: 1, offset: 0 })
    const windowAgain = await client.rendition(Q, 'preview', { window: { start: 1, duration: 2 } })
    const shiftedAgain = await client.rendition(Q, 'preview', { frame: 1, offset: -1 })

    expect(urls).toHaveLength(4)
    const byte = (result: Awaited<ReturnType<DinksterValuesClient['rendition']>>): number | undefined =>
      result.available ? new Uint8Array(result.bytes)[0] : undefined
    expect([element, frame, window, shifted].map(byte)).toEqual([1, 2, 3, 4])
    expect([elementAgain, frameAgain, windowAgain, shiftedAgain].map(byte)).toEqual([1, 2, 3, 4])
    expect(await client.rendition(Q, 'frame', { offset: 1 })).toMatchObject({ available: false, reason: 'invalid-rendition' })
    expect(await client.rendition(Q, 'frame', { frame: 1, offset: 0.5 })).toMatchObject({ available: false, reason: 'invalid-rendition' })
  })

  it('does not alias distinct jobs or outputs', async () => {
    const { client, urls } = harness((url) => {
      const u = new URL(url)
      return renditionResponse(`fp-${u.searchParams.get('jobId')}-${u.searchParams.get('outputId')}`, 'png')
    })
    const a = await client.rendition({ ...Q, jobId: 'job-a' }, 'png')
    const b = await client.rendition({ ...Q, jobId: 'job-b' }, 'png')
    const c = await client.rendition({ ...Q, jobId: 'job-a', outputId: 'mask' }, 'png')
    expect(urls).toHaveLength(3)
    if (a.available && b.available && c.available) {
      expect(a.fingerprint).toBe('fp-job-a-image')
      expect(b.fingerprint).toBe('fp-job-b-image')
      expect(c.fingerprint).toBe('fp-job-a-mask')
    } else {
      expect.unreachable('all three renditions should be available')
    }
  })

  it.each([
    [400, 'invalid-rendition'],
    [406, 'unavailable-rendition'],
    [404, 'bad-element'],
  ])('preserves published rendition refusal %i %s', async (status, reason) => {
    const { client } = harness(() => jsonResponse(status, { available: false, reason, error: reason, message: `msg ${reason}` }))
    expect(await client.rendition(Q, 'pack-kind')).toEqual({ available: false, reason, status, error: `msg ${reason}` })
  })

  it('passes signals to fetch and structures fetch aborts and failures', async () => {
    const controller = new AbortController()
    let receivedSignal: AbortSignal | null | undefined
    const aborting = new DinksterValuesClient({
      baseUrl: 'http://test',
      clientId: 'c',
      fetchFn: async (_url, init) => {
        receivedSignal = init?.signal
        controller.abort()
        throw new DOMException('stopped', 'AbortError')
      },
    })
    expect(await aborting.rendition(Q, 'png', { signal: controller.signal }))
      .toMatchObject({ available: false, reason: 'aborted', status: 0 })
    expect(receivedSignal).toBe(controller.signal)

    const failing = new DinksterValuesClient({
      baseUrl: 'http://test',
      clientId: 'c',
      fetchFn: async () => { throw new Error('offline') },
    })
    expect(await failing.rendition(Q, 'png'))
      .toEqual({ available: false, reason: 'http-error', status: 0, error: 'The engine did not answer.' })
  })

  it('structures response body aborts and failures and never caches them', async () => {
    const controller = new AbortController()
    let calls = 0
    const client = new DinksterValuesClient({
      baseUrl: 'http://test',
      clientId: 'c',
      fetchFn: async () => {
        calls++
        const response = renditionResponse('fp-1', 'png')
        if (calls === 1) {
          Object.defineProperty(response, 'arrayBuffer', { value: async () => {
            controller.abort()
            throw new DOMException('stopped', 'AbortError')
          } })
        }
        return response
      },
    })
    expect(await client.rendition(Q, 'png', { signal: controller.signal }))
      .toMatchObject({ available: false, reason: 'aborted', status: 0 })
    expect(await client.rendition(Q, 'png')).toMatchObject({ available: true })
    expect(calls).toBe(2)

    const failing = new DinksterValuesClient({
      baseUrl: 'http://test',
      clientId: 'c',
      fetchFn: async () => {
        const response = renditionResponse('fp-1', 'png')
        Object.defineProperty(response, 'arrayBuffer', { value: async () => { throw new Error('stream reset') } })
        return response
      },
    })
    expect(await failing.rendition(Q, 'png'))
      .toEqual({ available: false, reason: 'http-error', status: 0, error: 'The engine did not answer.' })
  })
})

describe('imageAssetRefsOf', () => {
  const digest = `blake3:${'d'.repeat(64)}`
  const asset = (over?: Record<string, unknown>) => ({
    typeId: 'ASSET',
    fingerprint: digest,
    meta: { digest, mediaType: 'image/png', name: 'out.png', ...over },
  })

  it('extracts a single image asset with its name', () => {
    expect(imageAssetRefsOf(asset())).toEqual([{ digest, mediaType: 'image/png', name: 'out.png' }])
  })

  it('recognizes typed-asset stamps (asset<comfy.IMAGE>), incl. inside a typed list', () => {
    // Since the backend's declaration migration (72c0719), save_image
    // outputs stamp asset<comfy.IMAGE> instead of the bare atom - the
    // exact live job-result shape the outputs panel renders.
    expect(imageAssetRefsOf({ ...asset(), typeId: 'asset<comfy.IMAGE>' }))
      .toEqual([{ digest, mediaType: 'image/png', name: 'out.png' }])
    const list = {
      typeId: 'list<asset<comfy.IMAGE>>',
      fingerprint: 'fp-list',
      length: 1,
      elements: [{ ...asset(), typeId: 'asset<comfy.IMAGE>' }],
    }
    expect(imageAssetRefsOf(list).map((r) => r.digest)).toEqual([digest])
    // Malformed near-misses stay rejected: the atom grammar owns the check.
    expect(imageAssetRefsOf({ ...asset(), typeId: 'asset<comfy.IMAGE' })).toEqual([])
  })

  it('recurses into list elements and dedupes by digest', () => {
    const list = {
      typeId: 'list<ASSET>',
      fingerprint: 'fp-list',
      length: 3,
      elements: [asset(), asset(), asset({ digest: `blake3:${'e'.repeat(64)}` })],
    }
    expect(imageAssetRefsOf(list).map((r) => r.digest)).toEqual([digest, `blake3:${'e'.repeat(64)}`])
  })

  it('skips non-image media types, missing digests, and non-asset types', () => {
    expect(imageAssetRefsOf(asset({ mediaType: 'application/json' }))).toEqual([])
    expect(imageAssetRefsOf({ typeId: 'ASSET', fingerprint: 'x', meta: { mediaType: 'image/png' } })).toEqual([])
    expect(imageAssetRefsOf({ typeId: 'comfy.IMAGE', fingerprint: 'x', meta: { digest, mediaType: 'image/png' } })).toEqual([])
  })

})
