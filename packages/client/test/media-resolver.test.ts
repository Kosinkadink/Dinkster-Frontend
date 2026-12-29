import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createMediaPreviewStore,
  fetchAssetTextPreview,
  fetchVideoFrameRendition,
  resolveFragmentedVideoSource,
  resolveVideoSource,
  videoWindows,
} from '../src/media-resolver.js'
import { assetRenditionUrl, bindAsset } from '../src/routes/assets.js'

function granted(canonical: string, query = '') {
  const grant = new AbortController()
  onTestFinished(() => grant.abort())
  return bindAsset(canonical, 'asset:test', grant.signal).url.replace('#', `${query}#`)
}

describe('MediaResolver', () => {
  it('reads only the requested source interval on a late seek and releases abandoned reads', () => {
    vi.stubGlobal('MediaSource', class {})
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:window')
    const reads: { start: number; duration: number; signal: AbortSignal }[] = []
    const owner = new AbortController()
    try {
      const playback = videoWindows(granted('/api/assets/saved'), (url, init) => {
        const query = new URL(String(url), 'https://example.test').searchParams
        const [{ trim }] = JSON.parse(query.get('edits')!)
        reads.push({ start: trim.start_time, duration: trim.duration, signal: init!.signal! })
        return new Promise(() => {})
      }, owner.signal, 130, vi.fn(), vi.fn())
      playback.update(0, false)
      expect(reads).toHaveLength(0)
      playback.update(125.4, true)
      playback.update(125.5, true)
      expect(reads).toHaveLength(1)
      const first = reads[0]!
      expect(first.start).toBeGreaterThan(120)
      expect(first.start).toBeLessThanOrEqual(125.4)
      expect(first.start + first.duration).toBeGreaterThan(125.5)
      playback.update(2, true)
      expect(first.signal.aborted).toBe(true)
      expect(reads[1]!.signal.aborted).toBe(false)
      playback.update(2, false)
      expect(reads[1]!.signal.aborted).toBe(true)
    } finally { owner.abort(); vi.unstubAllGlobals(); vi.restoreAllMocks() }
  })

  it('accepts a scoped smaller-file offer even when the browser exposes an empty stream on a 204', async () => {
    const grant = new AbortController()
    const playback = `preview-${'a'.repeat(64)}`
    const canonical = `https://engine/api/assets/blake3%3A${'b'.repeat(64)}`
    const { url } = bindAsset(canonical, 'asset:test', grant.signal)
    const offer = new Response(null, { status: 204, headers: { 'X-Dinkster-Playback': playback } })
    Object.defineProperty(offer, 'body', { value: new ReadableStream({ start(controller) { controller.close() } }) })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(offer).mockResolvedValueOnce(
      new Response('x', { status: 206, headers: { 'Content-Range': 'bytes 0-0/99' } }))
    try {
      const source = await resolveVideoSource(url, 'video/mp4', { smallPreview: true })
      expect(source.src).toBe(`${canonical}/video?playback=${playback}#asset:test`)
      expect(fetch.mock.calls.map(([target]) => target)).toEqual([
        `${canonical}/video?playback=smaller`, `${canonical}/video?playback=${playback}`,
      ])
      source.dispose()
      grant.abort()
      await expect(resolveVideoSource(url, 'video/mp4', { smallPreview: true })).rejects.toThrow()
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { grant.abort(); fetch.mockRestore() }
  })

  it('streams saved originals only with authorized ranges and buffers only the preview without a bridge', async () => {
    const url = granted('https://engine/api/assets/saved', '?scope=local')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:video')
    const nativeFetch = vi.spyOn(globalThis, 'fetch')
    try {
      let cancelled = false
      nativeFetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel() { cancelled = true } }), {
        status: 206, headers: { 'Content-Range': 'bytes 0-0/12345' },
      }))
      const streamed = await resolveVideoSource(url, 'video/webm')
      expect(streamed.src).toBe(url)
      expect(new Headers(nativeFetch.mock.calls[0]?.[1]?.headers).get('Range')).toBe('bytes=0-0')
      expect(cancelled).toBe(true)
      expect(create).not.toHaveBeenCalled()
      streamed.dispose()
      expect(revoke).not.toHaveBeenCalled()
      await expect(resolveVideoSource(url, 'video/webm', { native: false })).rejects.toThrow(/streaming/)
      const cancel = vi.fn()
      nativeFetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
      await expect(resolveVideoSource(url, 'video/webm')).rejects.toThrow(/byte-range/)
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
      const grant = new AbortController()
      const credentialed = vi.fn(async (_url: string) => new Response(null, { status: 403 }))
      const canonical = 'https://engine/api/assets/private'
      const asset = bindAsset(canonical, 'asset:private', grant.signal, credentialed)
      const preview = assetRenditionUrl(asset.url, 'video')
      await expect(resolveVideoSource(asset.url, 'video/webm', { fetchFn: asset.transport })).rejects.toThrow(/streaming/)
      await expect(resolveVideoSource(asset.url, 'video/webm')).rejects.toThrow(/streaming/)
      await expect(resolveVideoSource(asset.url, 'video/webm', { native: true, streamOnly: false })).rejects.toThrow(/streaming/)
      expect(credentialed).not.toHaveBeenCalled()
      await expect(resolveVideoSource(preview, 'video/mp4')).rejects.toThrow(/403/)
      expect(create).not.toHaveBeenCalled()
      credentialed.mockResolvedValueOnce(new Response('preview'))
      const resolved = await resolveVideoSource(preview, 'video/mp4')
      expect(await (create.mock.calls[0]![0] as Blob).text()).toBe('preview')
      resolved.dispose()
      expect(revoke).toHaveBeenCalledWith('blob:video')
      grant.abort()
      await expect(resolveVideoSource(asset.url, 'video/webm', { smallPreview: true })).rejects.toThrow()
      await expect(resolveVideoSource(preview, 'video/mp4')).rejects.toThrow()
      expect(credentialed.mock.calls.map(([target]) => target)).toEqual([`${canonical}/video`, `${canonical}/video`])
      expect(nativeFetch).toHaveBeenCalledTimes(2)
    } finally { vi.restoreAllMocks() }
  })

  it('authorizes each native seek and retires the handle when access is revoked', async () => {
    const origin = 'https://editor.test'
    const url = assetRenditionUrl(granted('https://engine.test/api/assets/movie', '?scope=local'), 'video')
    const controller = { scriptURL: `${origin}/video-worker.js` }
    const workers = Object.assign(new EventTarget(), { controller })
    vi.stubGlobal('location', { origin })
    vi.stubGlobal('navigator', { serviceWorker: workers })
    const abort = new AbortController()
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 403 }))
    fetchFn.mockResolvedValueOnce(new Response('xyz', { status: 206, headers: { 'Content-Range': 'bytes 7-9/10' } }))
    try {
      const source = await resolveVideoSource(url, 'video/mp4', { fetchFn, signal: abort.signal })
      expect(new URL(source.src).origin).toBe(origin)
      expect(source.src).not.toContain('movie')
      expect(fetchFn).not.toHaveBeenCalled()
      const seek = () => new Promise<Response | null>((resolve) => {
        const { port1, port2 } = new MessageChannel()
        port1.onmessage = ({ data }) => {
          port1.close()
          resolve(data && new Response(data.body, data))
        }
        workers.dispatchEvent(Object.assign(new Event('message'), {
          source: controller, data: { video: source.src, range: 'bytes=7-' }, ports: [port2],
        }))
      })
      const partial = await seek()
      expect(partial?.status).toBe(206)
      expect(partial?.headers.get('Content-Range')).toBe('bytes 7-9/10')
      expect(await partial?.text()).toBe('xyz')
      expect(fetchFn).toHaveBeenCalledWith('https://engine.test/api/assets/movie/video?scope=local', expect.objectContaining({
        redirect: 'error', cache: 'no-store', headers: { range: 'bytes=7-' },
      }))
      expect(await seek()).toBeNull()
      expect(fetchFn.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
      expect(await seek()).toBeNull()
      expect(fetchFn).toHaveBeenCalledTimes(2)
    } finally { abort.abort(); vi.unstubAllGlobals() }
  })

  it('keeps the edit and authorization scope when switching to native playback', async () => {
    vi.stubGlobal('MediaSource', class {})
    const playback = `indexed-${'a'.repeat(64)}`
    const url = assetRenditionUrl(granted('https://engine/api/assets/movie', '?scope=mine'), 'video', { edits: 'x' })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, {
      status: 204, headers: { 'X-Dinkster-Playback': playback },
    }))
    try {
      const source = await resolveFragmentedVideoSource(url)
      expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Prefer')).toBe('indexed-video')
      expect(source.nativeSeek).toBe(true)
      expect(source.src).toBe(`https://engine/api/assets/movie/video?scope=mine&edits=x&playback=${playback}#asset:test`)
      source.dispose()
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks() }
  })

  it('plays a completed fragmented MP4 incrementally', async () => {
    let ended!: (reason?: EndOfStreamError) => void
    let sourceBufferCodec: string | undefined
    const completed = new Promise<EndOfStreamError | undefined>((resolve) => { ended = resolve })
    class SourceBuffer extends EventTarget {
      appendBuffer(_chunk: BufferSource): void { queueMicrotask(() => this.dispatchEvent(new Event('updateend'))) }
    }
    class FragmentedMediaSource extends EventTarget {
      static isTypeSupported(type: string): boolean { return type === 'video/mp4; codecs="avc1.640028, mp4a.40.2"' }
      readyState: 'open' | 'ended' = 'open'
      constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event('sourceopen'))) }
      addSourceBuffer(type: string): SourceBuffer { sourceBufferCodec = type; return new SourceBuffer() }
      endOfStream(reason?: EndOfStreamError): void { this.readyState = 'ended'; ended(reason) }
    }
    vi.stubGlobal('MediaSource', FragmentedMediaSource)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fragmented')
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('Accept')).toBe('video/mp4;profile=fragmented')
      expect(new Headers(init?.headers).get('Range')).toBe('bytes=0-')
      return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]))
        controller.enqueue(new Uint8Array([0, 0, 0, 0x14, 0x6d, 0x6f, 0x6f, 0x76, 0x61, 0x76, 0x63, 0x43, 1, 0x64, 0, 0x28, 0x6d, 0x70, 0x34, 0x61, 0x00]))
        controller.enqueue(new Uint8Array([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65])); controller.close()
      } }), { status: 206, headers: { 'Content-Type': 'video/mp4;profile=fragmented', 'Content-Range': 'bytes 0-36/37' } })
    })
    try {
      const progress = vi.fn()
      const source = await resolveFragmentedVideoSource(assetRenditionUrl(granted('/api/assets/edited'), 'video', { edits: 'x' }), { fetchFn, onProgress: progress })
      expect(source).toMatchObject({ src: 'blob:fragmented', mime: 'video/mp4' })
      expect(await completed).toBeUndefined()
      expect(sourceBufferCodec).toBe('video/mp4; codecs="avc1.640028, mp4a.40.2"')
      expect(progress).toHaveBeenCalledTimes(4)
      source.dispose()
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks() }
  })

  it('omits AAC for a silent fragmented MP4 initialization segment', async () => {
    let sourceBufferCodec: string | undefined
    class SourceBuffer extends EventTarget {
      appendBuffer(_chunk: BufferSource): void { queueMicrotask(() => this.dispatchEvent(new Event('updateend'))) }
    }
    class FragmentedMediaSource extends EventTarget {
      static isTypeSupported(type: string): boolean { return type === 'video/mp4; codecs="avc1.640028"' }
      readyState: 'open' | 'ended' = 'open'
      constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event('sourceopen'))) }
      addSourceBuffer(type: string): SourceBuffer { sourceBufferCodec = type; return new SourceBuffer() }
      endOfStream(): void { this.readyState = 'ended' }
    }
    vi.stubGlobal('MediaSource', FragmentedMediaSource)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:silent')
    const fetchFn = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new Uint8Array([0, 0, 0, 0x14, 0x6d, 0x6f, 0x6f, 0x76, 0x61, 0x76, 0x63, 0x43, 1, 0x64, 0, 0x28, 0, 0, 0, 0]))
      controller.enqueue(new Uint8Array([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65])); controller.close()
    } }), { headers: { 'Content-Type': 'video/mp4;profile=fragmented' } }))
    try {
      const source = await resolveFragmentedVideoSource(assetRenditionUrl(granted('/api/assets/edited'), 'video', { edits: 'x' }), { fetchFn })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(sourceBufferCodec).toBe('video/mp4; codecs="avc1.640028"')
      source.dispose()
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks() }
  })

  it('reuses a complete MP4 response without another request', async () => {
    class FragmentedMediaSource {
      static isTypeSupported(): boolean { return true }
    }
    vi.stubGlobal('MediaSource', FragmentedMediaSource)
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:plain')
    const fetchFn = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'video/mp4' } }))
    const controller = new AbortController()
    try {
      const source = await resolveFragmentedVideoSource(assetRenditionUrl(granted('/api/assets/edited'), 'video', { edits: 'x' }), { fetchFn, signal: controller.signal })
      expect(source).toMatchObject({ src: 'blob:plain', mime: 'video/mp4' })
      expect(fetchFn).toHaveBeenCalledOnce()
      expect(await (create.mock.calls[0]![0] as Blob).arrayBuffer()).toEqual(new Uint8Array([1, 2, 3]).buffer)
      source.dispose()
      controller.abort()
      expect(fetchFn).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks() }
  })

  it('sends bounded Range header and truncates multi-megabyte text previews cleanly', async () => {
    let seenRange: string | null = null
    let cancelled = false
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode('line1\nline2\n' + 'x'.repeat(2048)))
      },
      cancel() {
        cancelled = true
      },
    })
    const fetchFn = async (url: string, init?: RequestInit) => {
      expect(
        new URL(url, 'http://engine').searchParams.getAll('scope'),
      ).toEqual(['shared:a?b', 'local'])
      expect(new URL(url, 'http://engine').hash).toBe('')
      const headers = new Headers(init?.headers)
      seenRange = headers.get('Range')
      return new Response(stream, {
        status: 206,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }

    const preview = await fetchAssetTextPreview(
      granted('/nested/api/assets/test', '?scope=shared%3Aa?b&scope=local'),
      {
        maxBytes: 1024,
        maxLines: 2,
        fetchFn,
      },
    )
    expect(seenRange).toBe('bytes=0-1023')
    expect(preview).toEqual({
      lines: ['line1', 'line2'],
      truncated: true,
    })
    expect(cancelled).toBe(true)
  })

  it.each([true, false])('decodes PNG with confirmed time and optional proven ordinal (%s)', async (ordinal) => {
    const okFetch = async (url: string) => {
      expect(url).toContain('frame=2.5s')
      expect(url).toContain('offset=-1')
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          ...(ordinal ? { 'X-Dinkster-Frame-Index': '60' } : {}),
          'X-Dinkster-Frame-Time': '2.5',
        },
      })
    }
    const result = await fetchVideoFrameRendition(assetRenditionUrl(granted('/api/assets/test'), 'video'), '2.5s', {
      fetchFn: okFetch,
      offset: -1,
    })
    expect(result.available).toBe(true)
    if (result.available) {
      expect(result.frameIndex).toBe(ordinal ? 60 : undefined)
      expect(result.frameTime).toBe(2.5)
      expect(result.bytes.byteLength).toBe(4)
    }
  })

  it('bounds failed preview retries while cancellation, explicit clear, and expiry allow recovery', async () => {
    vi.useFakeTimers()
    const store = createMediaPreviewStore<{ picture?: string }>()
    let repaired = false
    const load = vi.fn(async () => {
      if (!repaired) throw new Error('Thumbnail unavailable')
      return { picture: 'repaired' }
    })
    try {
      const first = store.acquire('broken', load)
      await expect(first.promise).rejects.toThrow('Thumbnail unavailable')
      first.release()
      await vi.advanceTimersByTimeAsync(29_999)
      repaired = true
      await expect(store.acquire('broken', load).promise).rejects.toThrow('Thumbnail unavailable')
      expect(load).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      await expect(store.acquire('broken', load).promise).resolves.toEqual({ picture: 'repaired' })
      expect(load).toHaveBeenCalledTimes(2)
      repaired = false
      await expect(store.acquire('other', load).promise).rejects.toThrow()
      repaired = true
      store.clear((key) => key === 'other')
      await expect(store.acquire('other', load).promise).resolves.toEqual({ picture: 'repaired' })
      const cancelled = store.acquire('cancelled', (signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }))
      cancelled.release()
      await expect(cancelled.promise).rejects.toThrow()
      await expect(store.acquire('cancelled', load).promise).resolves.toEqual({ picture: 'repaired' })
    } finally { store.clear(); vi.useRealTimers() }
  })

  it('evicts only released URLs and waits for the last lease after clear', async () => {
    const revokeSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {})
    try {
      const store = createMediaPreviewStore<{ picture?: string }>(2)
      let nextUrl = 0
      const loader = vi.fn(async () => ({ picture: `blob:test/${++nextUrl}` }))

      const first = store.acquire('a', loader)
      const second = store.acquire('a', loader)
      expect(await first.promise).toBe(await second.promise)
      expect(loader).toHaveBeenCalledTimes(1)

      const b = store.acquire('b', loader)
      const grant = new AbortController()
      const c = store.acquire('c', loader, grant.signal)
      await Promise.all([b.promise, c.promise])
      expect(revokeSpy).not.toHaveBeenCalled()
      b.release()
      await Promise.resolve()
      expect(revokeSpy).toHaveBeenCalledWith('blob:test/2')
      c.release()
      grant.abort()
      await Promise.resolve()
      expect(revokeSpy).toHaveBeenCalledWith('blob:test/3')

      store.clear()
      first.release()
      first.release()
      await Promise.resolve()
      expect(revokeSpy).toHaveBeenCalledWith('blob:test/3')
      expect(revokeSpy).not.toHaveBeenCalledWith('blob:test/1')
      second.release()
      await Promise.resolve()
      expect(revokeSpy).toHaveBeenCalledWith('blob:test/1')
      expect(revokeSpy).toHaveBeenCalledTimes(3)
    } finally {
      revokeSpy.mockRestore()
    }
  })
})
