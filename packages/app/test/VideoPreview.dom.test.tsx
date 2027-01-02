import { Show, createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { assetRenditionUrl, DinksterValuesClient, type ConnectionStatus, type RenditionResult } from '@dinkster/client'
import { createSignal as createCoreSignal } from '@dinkster/core'
import { assetAccess } from './fixtures/asset-access.js'
import { VideoPreview } from '../src/VideoPreview.js'
import { PreviewDownload } from '../src/PreviewDownload.js'
import { AppPreviewSurface } from '../src/AppPreviewSurface.js'
import { createPreviewLoader } from '../src/node-previews.js'
import { VideoPlaybackMemory, createVideoTransport, fileVideoInspection, videoInspectionFor, type VideoInspection, type VideoNodePreview, type VideoTransport } from '../src/video-preview.js'
import { fetchPeekRendition } from '../src/peek-preview.js'
import { applyMediaEdits, videoSampleKey, type MediaEdit } from '../src/media-before-run.js'

const disposers: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function mount(inspection: VideoInspection) {
  const root = document.createElement('div')
  document.body.append(root)
  const [media, setMedia] = createSignal<VideoNodePreview>({ kind: 'video', src: 'blob:initial', mime: 'video/mp4', videoInspection: inspection })
  const dispose = render(() => <VideoPreview media={media()} preferences={{ autoplay: false, muted: true, loop: true }} />, root)
  disposers.push(dispose)
  return { root, dispose, setMedia }
}

it('retries only busy pictures that still have a reader, including shared views', async () => {
  vi.useFakeTimers()
  try {
    const reads: string[] = []
    const inspection = fileVideoInspection(undefined, { url: '/video', signal: new AbortController().signal,
      fetch: async url => {
        const frame = new URL(url, 'http://localhost').searchParams.get('frame')!
        reads.push(frame)
        if (frame === '3') return new Response(null, { status: 422 })
        if (frame !== '2' || reads.filter(value => value === frame).length === 1)
          return Response.json({ error: 'frame-inspection-busy' }, { status: 503, headers: { 'Retry-After': '1' } })
        return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png', 'X-Dinkster-Frame-Time': '0.1' } })
      } })!
    const obsolete = new AbortController()
    const read = (frame: number, signal?: AbortSignal) => inspection.request('frame', { frame, ...(signal && { signal }) })
    const abandoned = Promise.allSettled([read(1, obsolete.signal), read(2, obsolete.signal)])
    const kept = read(2), failed = read(3), busy = read(4)
    await vi.advanceTimersByTimeAsync(999)
    expect(reads).toEqual(['1', '2', '3', '4'])
    obsolete.abort()
    await vi.runAllTimersAsync()
    expect((await abandoned).map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(await kept).toMatchObject({ available: true, frameTime: 0.1 })
    expect(await failed).toMatchObject({ available: false, status: 422 })
    expect(await busy).toMatchObject({ available: false, status: 503 })
    expect(reads.sort()).toEqual(['1', '2', '2', '3', '4', '4', '4', '4'])
  } finally { vi.useRealTimers() }
})

it('shares opening reads and kept count-edit samples without sharing changed targets or revoked access', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(async function (this: HTMLImageElement) {
    Object.defineProperties(this, { naturalWidth: { value: 60 }, naturalHeight: { value: 40 } })
  })
  const grant = new AbortController(), reply = deferred<void>()
  const facts = { width: 60, height: 40, frames: 120, frameCount: 120, fps: 12, duration: 10, unevenFrames: 0 }
  const request = vi.fn(async (url: string) => {
    await reply.promise
    const index = Number(new URL(url, 'http://test').searchParams.get('frame'))
    return new Response(new Uint8Array([1]), { headers: {
      'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': String(index), 'X-Dinkster-Frame-Time': String(index / 12),
    } })
  })
  const [clip, setClip] = createSignal({ start: 24, count: 84 })
  const inspection = () => {
    const edits: MediaEdit[] = [{ kind: 'trim', unit: 'frames', start: clip().start, length: clip().count }]
    const media = applyMediaEdits(facts, edits, true)
    if (typeof media === 'string') throw new Error(media)
    return fileVideoInspection({ ...facts, frames: clip().count, duration: clip().count / 12 }, {
      url: `/video-${clip().start}-${clip().count}`, fetch: request, signal: grant.signal,
      sampleKey: videoSampleKey('/immutable', facts, media, edits),
    })!
  }
  const memory = new VideoPlaybackMemory(), viewers: VideoTransport[] = []
  const View = (props: { id: string }) => {
    viewers.push(createVideoTransport({
      source: () => ({ src: `/video-${clip().start}-${clip().count}`, sourceFps: 12, fps: 12,
        sourceBox: { x: 0, y: 0, width: 60, height: 40 }, inspection: inspection() }),
      playback: () => memory.for(`${props.id}-${clip().start}-${clip().count}`, props.id), inspectAt: () => 0,
    }))
    return null
  }
  disposers.push(render(() => <><View id="output" /><View id="editor" /></>, document.createElement('div')))
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  reply.resolve()
  await vi.waitFor(() => expect(viewers.map(view => view.confirmedFrame())).toEqual([0, 0]))
  viewers[0]!.seek(8)
  await vi.waitFor(() => expect(viewers.map(view => view.confirmedFrame())).toEqual([8, 0]))
  expect(request).toHaveBeenCalledTimes(2)
  setClip({ start: 24, count: 41 })
  await vi.waitFor(() => expect(viewers.map(view => view.confirmedFrame())).toEqual([8, 0]))
  expect(request).toHaveBeenCalledTimes(2)
  expect(viewers.map(view => view.picture()?.sourceBox.width)).toEqual([60, 60])
  setClip({ start: 25, count: 41 })
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3))
  await vi.waitFor(() => expect(viewers.map(view => view.confirmedFrame())).toEqual([0, 0]))
  grant.abort()
  setClip({ start: 24, count: 40 })
  await vi.waitFor(() => expect(viewers.every(view => view.error() !== undefined)).toBe(true))
  expect(viewers.every(view => view.picture() === undefined)).toBe(true)
  expect(request).toHaveBeenCalledTimes(3)
})

it('restores the last paused picture before a returning editor reloads, without reusing it after an edit', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(async function (this: HTMLImageElement) {
    Object.defineProperties(this, { naturalWidth: { value: 60 }, naturalHeight: { value: 40 } })
  })
  let native!: HTMLVideoElement
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) { native = this })
  const inspection = fileVideoInspection({ fps: 25, frames: 5, duration: 0.2 }, { url: '/edited.mp4', fetch: async () =>
    new Response(new Uint8Array([1]), { headers: {
      'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': '0', 'X-Dinkster-Frame-Time': '0',
    } }),
  })!
  const memory = new VideoPlaybackMemory(), state = memory.for('editor/source')
  const [visible, setVisible] = createSignal(true), [url, setUrl] = createSignal('/original.mp4')
  let transport!: VideoTransport
  const Picture = () => {
    transport = createVideoTransport({ source: () => ({ src: url(), sourceFps: 25, fps: 25, inspection,
      sourceBox: { x: 20, y: 10, width: 60, height: 40 } }), playback: () => state })
    return null
  }
  disposers.push(render(() => <Show when={visible()}><Picture /></Show>, document.createElement('div')))
  await vi.waitFor(() => expect(transport.picture()?.image).toBeInstanceOf(HTMLImageElement))
  const old = native
  setVisible(false)
  expect(old.getAttribute('src')).toBeNull()
  setVisible(true)
  expect(transport.picture()?.image).toBeInstanceOf(HTMLCanvasElement)
  expect(transport.picture()?.sourceBox).toEqual({ x: 0, y: 0, width: 60, height: 40 })
  expect(transport.pending()).toBe(true)
  expect(transport.playing()).toBe(false)
  setVisible(false)
  setVisible(true)
  expect(transport.picture()?.image).toBeInstanceOf(HTMLCanvasElement)
  setVisible(false)
  setUrl('/replacement.mp4')
  setVisible(true)
  expect(transport.picture()).toBeUndefined()
})

it.each(['exact', 'header', undefined] as const)('shows the Crop picture and decoded boundaries with %s frame counts', async (frameCountKind) => {
  const last = deferred<void>(), selectors: string[] = []
  const inspection: VideoInspection = { ...fileVideoInspection({ fps: 25, duration: 0.2 }, {
    url: '/edited.mp4',
    fetch: async (url) => {
      const selector = new URL(url, 'http://engine').searchParams.get('frame')!
      selectors.push(selector)
      const index = selector.endsWith('s') ? Math.min(4, Math.floor(Number(selector.slice(0, -1)) * 25)) : Number(selector)
      if (index === 4) await last.promise
      return new Response(new Uint8Array([1]), { headers: {
        'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': String(index), 'X-Dinkster-Frame-Time': String(index / 25),
      } })
    },
  })!, frameCount: frameCountKind === 'exact' ? 5 : 2, ...(frameCountKind === undefined ? {} : { frameCountKind }) }
  let native!: HTMLVideoElement
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) { native = this })
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
  let transport!: VideoTransport
  disposers.push(render(() => {
    transport = createVideoTransport({ source: () => ({ src: '/original.mp4', sourceFps: 25, fps: 25, inspection,
      sourceBox: { x: 20, y: 10, width: 60, height: 40 } }), playback: () => undefined })
    return null
  }, document.createElement('div')))
  if (frameCountKind === 'exact') await vi.waitFor(() => expect(transport.picture()?.image).toBeInstanceOf(HTMLImageElement))
  else native.dispatchEvent(new Event('loadedmetadata'))
  expect(transport.pending()).toBe(true)
  expect(transport.playing()).toBe(false)
  last.resolve()
  await vi.waitFor(() => expect(transport.rangeFrameCount()).toBe(5))
  await vi.waitFor(() => expect(transport.picture()?.image).toBeInstanceOf(HTMLImageElement))
  if (frameCountKind === 'exact') {
    expect(transport.pending()).toBe(false)
    expect(transport.ready()).toBe(false)
    native.dispatchEvent(new Event('loadedmetadata'))
  }
  expect(transport.pending()).toBe(false)
  expect(selectors).toEqual(frameCountKind === 'exact' ? ['0', '4'] : ['0', '0.199999s', '0s'])
})

it('plays a contiguous crop without boundary pictures and inspects in the edited clock', async () => {
  let native!: HTMLVideoElement, presented!: VideoFrameRequestCallback
  vi.spyOn(HTMLVideoElement.prototype, 'requestVideoFrameCallback').mockImplementation(callback => { presented = callback; return 0 })
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) {
    if (!this.getAttribute('src')) return
    native = this
    Object.defineProperties(this, { duration: { value: 10 }, readyState: { value: 2 },
      videoWidth: { value: 1280 }, videoHeight: { value: 720 } })
    this.dispatchEvent(new Event('loadedmetadata'))
    this.dispatchEvent(new Event('loadeddata'))
  })
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
  const request = vi.fn(async () => new Response(new Uint8Array([32]), { headers: {
    'Content-Type': 'image/png', 'X-Dinkster-Frame-Time': '1.28',
  } }))
  const inspection = fileVideoInspection({ frames: 100, fps: 25, duration: 4 }, { url: '/edited.mp4', fetch: request })!
  const box = { x: 100, y: 0, width: 1080, height: 720 }
  const source = { src: '/source.mp4', sourceBox: box, fps: 25, sourceFps: 25, inspection,
    frames: Array.from({ length: 100 }, (_, i) => 50 + i),
    local: { offset: 2, duration: 4, sourceDuration: 10, width: 1280, height: 720, box } }
  let transport!: VideoTransport
  disposers.push(render(() => {
    transport = createVideoTransport({ source: () => source, playback: () => undefined, range: () => ({ start: 25, end: 50 }) })
    return null
  }, document.createElement('div')))
  expect(native.currentTime).toBe(3)
  expect(transport.rangeFrameCount()).toBe(25)
  expect(transport.picture()?.sourceBox).toEqual(box)
  await transport.play()
  const initial = transport.picture()
  presented(0, { mediaTime: 0 } as VideoFrameCallbackMetadata)
  expect(transport.picture()).toBe(initial)
  native.currentTime = 4
  presented(0, { mediaTime: 4 } as VideoFrameCallbackMetadata)
  expect(native.currentTime).toBe(3)
  expect(request).not.toHaveBeenCalled()
  native.currentTime = 3.25
  transport.step(1)
  await vi.waitFor(() => expect(transport.position()).toBe(1.28))
  expect(transport.frame()).toBe(32)
  expect(request).toHaveBeenCalledWith(expect.stringContaining('frame=1.25s'), expect.anything())
})

it('opens the first kept picture when the native file has only a playable audio track', async () => {
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) {
    if (this.getAttribute('src')) this.dispatchEvent(new Event('loadedmetadata'))
  })
  const box = { x: 0, y: 0, width: 320, height: 180 }
  const inspection = fileVideoInspection({ frames: 45000, fps: 30, duration: 1500 }, {
    url: '/source.mp4', fetch: async url => {
      const frame = Math.floor(Number.parseFloat(new URL(url, 'http://localhost').searchParams.get('frame')!) * 30)
      return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png',
        'X-Dinkster-Frame-Index': String(frame), 'X-Dinkster-Frame-Time': String(frame / 30) } })
    },
  })!
  const load = async () => ({ src: '/original.mp4', mime: 'video/mp4', dispose() {} })
  let transport!: VideoTransport
  disposers.push(render(() => {
    transport = createVideoTransport({ playback: () => undefined, range: () => ({ unit: 'seconds', start: 750.015, end: 895.015 }),
      source: () => ({ src: '/source.mp4', sourceBox: box, fps: 30, sourceFps: 30, inspection,
        local: { offset: 0, duration: 1500, sourceDuration: 1500, width: 320, height: 180, box },
        file: { load, fallback: load, windows: () => { throw new Error('Unexpected playback') } } }) })
    return null
  }, document.createElement('div')))
  await vi.waitFor(() => expect(transport.picture()).toBeDefined())
  expect(transport.confirmedFrame()).toBe(22501)
})

it.each(['audio-only', 'mapped'])('plays beyond the whole preview limit on the %s timeline', async mode => {
  const load = async () => { throw new Error('Unexpected whole file') }
  let native!: HTMLVideoElement, lifetime!: AbortSignal
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) {
    if (!this.getAttribute('src')) return
    native = this
    const proxy = this.src.endsWith('window.mp4')
    const visible = proxy || mode === 'mapped'
    Object.defineProperties(this, {
      duration: { configurable: true, value: proxy ? 145 : 1500 }, readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: visible ? 320 : 0 }, videoHeight: { configurable: true, value: visible ? 180 : 0 },
    })
    this.dispatchEvent(new Event('loadedmetadata'))
    this.dispatchEvent(new Event('loadeddata'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const sourceBox = { x: 0, y: 0, width: 320, height: 180 }
  let transport!: VideoTransport
  const dispose = render(() => {
    transport = createVideoTransport({ playback: () => undefined, source: () => ({
      src: '/original.mp4', sourceBox, sourceFps: 1, fps: 1,
      ...(mode === 'mapped' && { frames: Array.from({ length: 145 }, (_, i) => 750 + i) }),
      inspection: { index: 0, count: 1, duration: 145, canSelectFrame: false, request: load, select: load },
      file: { load, fallback: load, windows(signal, duration, ready) {
        lifetime = signal
        return { require() {}, dispose() {}, update(time, active) {
          if (active && duration === 145 && time === 132) ready('/window.mp4')
        } }
      } },
    }) })
    return null
  }, document.createElement('div'))
  disposers.push(dispose)
  transport.scrubTime(132)
  transport.setMuted(false)
  await transport.play()
  expect(native.src).toContain('/window.mp4')
  expect(native.currentTime).toBe(132)
  expect(native.muted).toBe(false)
  expect(transport.picture()?.image).toBe(native)
  expect(transport.pending()).toBe(false)
  dispose()
  expect(lifetime.aborted).toBe(true)
})

it.each(['editor', 'preview'])('recovers a broken moving window only within the full %s timeline limit', async surface => {
  let video!: HTMLVideoElement
  let duration = 120
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) {
    if (!this.getAttribute('src')) return
    video = this
    const original = this.src.endsWith('source.mp4'), edited = this.src.endsWith('edited.mp4')
    Object.defineProperties(this, {
      duration: { configurable: true, value: edited ? duration : 600 }, readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: original ? 0 : edited ? 60 : 320 },
      videoHeight: { configurable: true, value: original ? 0 : edited ? 40 : 180 },
    })
    this.dispatchEvent(new Event('loadedmetadata'))
    this.dispatchEvent(new Event('loadeddata'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false })
    this.dispatchEvent(new Event('play'))
  })
  const load = async () => ({ src: '/source.mp4', mime: 'video/mp4', dispose() {} })
  const fallback = vi.fn(async () => ({ src: '/edited.mp4', mime: 'video/mp4', dispose() {} }))
  const box = { x: 14, y: 8, width: 60, height: 40 }
  for (duration of [120, 120.1]) {
    const inspection = fileVideoInspection({ duration, fps: 10, frames: duration * 10 })!
    const local = { offset: 12, duration, sourceDuration: 600, width: 320, height: 180, box }
    const file: NonNullable<VideoNodePreview['videoSource']> = { load, fallback, windows: (_, __, ready) => {
      let sent = false
      return { require() {}, dispose() {}, update(_, playing) {
        if (playing && !sent) { sent = true; ready('/window.mp4') }
      } }
    } }
    let transport: VideoTransport | undefined
    const { root, setMedia } = mount(inspection)
    if (surface === 'preview') {
      setMedia({ kind: 'video', src: 'edited', videoInspection: inspection, videoSource: {
        edited: true, load, fallback, local: { window: local, original: { ...file, fallback: load } },
      } })
      root.querySelector<HTMLButtonElement>('[aria-label="Play video"]')!.click()
    } else {
      disposers.push(render(() => {
        transport = createVideoTransport({ playback: () => undefined, range: () => ({ unit: 'seconds', start: 2, end: 9 }),
          source: () => ({ src: '/source.mp4', file, local, inspection, sourceBox: box, fps: 10, sourceFps: 10 }) })
        return null
      }, document.createElement('div')))
      await transport!.play()
    }
    await vi.waitFor(() => expect(video.src).toContain('/window.mp4'))
    video.currentTime = 17.25
    video.dispatchEvent(new Event('timeupdate'))
    video.dispatchEvent(new Event('error'))
    if (duration === 120) {
      await vi.waitFor(() => expect(video.src).toContain('/edited.mp4'))
      expect(video.currentTime).toBeCloseTo(5.25)
      expect(video.paused).toBe(false)
      if (transport) expect(transport.picture()?.sourceBox).toEqual({ ...box, x: 0, y: 0 })
    } else if (transport) expect(transport.error()).toBeDefined()
    else expect(root.textContent).toContain('The preview cannot play this video.')
    expect(fallback).toHaveBeenCalledTimes(1)
  }
})

it('maps original frame inspection to one native playable timeline and retains sound and position across remounts', async () => {
  let presented!: VideoFrameRequestCallback
  vi.spyOn(HTMLVideoElement.prototype, 'requestVideoFrameCallback').mockImplementation((callback) => { presented = callback; return 0 })
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (!this.getAttribute('src')) return
    Object.defineProperties(this, {
      duration: { configurable: true, value: this.src.endsWith('mapped.mp4') ? 1.024 : 2 },
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 60 }, videoHeight: { configurable: true, value: 40 },
    })
    this.dispatchEvent(new Event('loadedmetadata'))
    this.dispatchEvent(new Event('loadeddata'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false })
    this.dispatchEvent(new Event('play'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: true })
    this.dispatchEvent(new Event('pause'))
  })
  const memory = new VideoPlaybackMemory(), state = memory.for('editor/source')
  state.current = { index: 3, position: 0.5, playing: false, level: 0.37,
    preferences: { muted: false, loop: false, autoplay: false } }
  const source = { src: '/original.mp4', sourceBox: { x: 20, y: 10, width: 60, height: 40 },
    sourceFps: 10, fps: 4, frames: [4, 6, 9, 13] }
  const outputBox = { x: 0, y: 0, width: 60, height: 40 }
  const [visible, setVisible] = createSignal(true)
  let transport!: VideoTransport
  let unavailable = true
  const Picture = () => {
    transport = createVideoTransport({ source: () => source, playback: () => state,
      range: () => ({ start: 1, end: 3 }), resolvePlayback: async () => {
        if (unavailable) throw new Error('Edited video unavailable')
        return { src: '/mapped.mp4', sourceBox: outputBox }
      } })
    return null
  }
  const root = document.createElement('div')
  document.body.append(root)
  disposers.push(render(() => <Show when={visible()}><Picture /></Show>, root))
  const original = transport.picture()!.image as HTMLVideoElement
  expect(transport.frame()).toBe(2)
  expect(original.currentTime).toBeGreaterThan(0.9)
  expect(original.currentTime).toBeLessThan(1)
  expect(transport.ready()).toBe(false)
  await expect(transport.play()).rejects.toThrow('Edited video unavailable')
  expect(transport.playing()).toBe(false)
  expect(transport.error()).toBeUndefined()
  expect(transport.picture()?.image).toBe(original)
  expect(original.src).toContain('/original.mp4')
  unavailable = false
  await transport.play()
  expect(transport.picture()!.image).toBe(original)
  expect(transport.picture()!.sourceBox).toEqual(outputBox)
  expect(original.currentTime).toBeGreaterThan(0.5)
  expect(original.currentTime).toBeLessThan(0.75)
  expect(original.volume).toBeCloseTo(0.37)
  expect(original.muted).toBe(false)
  expect(transport.playing()).toBe(true)
  // The decoder can deliver the first excluded frame before the playback clock reaches it.
  transport.setLoop(true)
  original.currentTime = 0.71
  const picture = transport.picture()
  presented(0, { mediaTime: 0.75 } as VideoFrameCallbackMetadata)
  expect(original.currentTime).toBe(0.71)
  expect(transport.picture()).toBe(picture)
  transport.setLoop(false)
  original.currentTime = 0.749
  presented(0, { mediaTime: 0.75 } as VideoFrameCallbackMetadata)
  expect(transport.frame()).toBe(2)
  expect(original.currentTime).toBeGreaterThan(0.5)
  expect(original.currentTime).toBeLessThan(0.75)
  expect(transport.playing()).toBe(false)
  setVisible(false)
  expect(original.getAttribute('src')).toBeNull()
  expect(state.current).toMatchObject({ index: 3, position: 0.5, playing: false, level: 0.37 })
  setVisible(true)
  expect(transport.frame()).toBe(2)
  expect((transport.picture()!.image as HTMLVideoElement).currentTime).toBeGreaterThan(0.9)
  expect((transport.picture()!.image as HTMLVideoElement).currentTime).toBeLessThan(1)
  expect(transport.volume()).toBeCloseTo(0.37)
  expect(transport.muted()).toBe(false)
  expect(transport.loop()).toBe(false)
  transport.setVolume(0)
  expect(transport.muted()).toBe(true)
  expect(transport.volume()).toBeCloseTo(0.37)
  expect((transport.picture()!.image as HTMLVideoElement).muted).toBe(true)
  transport.setMuted(false)
  transport.setLoop(true)
  expect(transport.loop()).toBe(true)
  expect(transport.muted()).toBe(false)
  expect((transport.picture()!.image as HTMLVideoElement).volume).toBeCloseTo(0.37)
  setVisible(false)
  setVisible(true)
  expect(transport.loop()).toBe(true)
  expect(transport.muted()).toBe(false)
  expect(transport.volume()).toBeCloseTo(0.37)
  transport.setLoop(false)
  await transport.play()
  expect((transport.picture()!.image as HTMLVideoElement).currentTime).toBeGreaterThan(0.5)
  expect((transport.picture()!.image as HTMLVideoElement).currentTime).toBeLessThan(0.75)
  expect((transport.picture()!.image as HTMLVideoElement).muted).toBe(false)
  transport.seek(1)
  const restored = transport.picture()!.image as HTMLVideoElement
  restored.currentTime = 0.249999
  restored.dispatchEvent(new Event('timeupdate'))
  expect(transport.frame()).toBe(1)
  expect(restored.currentTime).toBe(0.249999)
})

it.each([
  { duration: 0.75, width: 60, height: 40, reason: 'incoming timeline' },
  { duration: 1, width: 48, height: 40, reason: 'returned pixels' },
])('refuses an edited rendition that loses the $reason', async ({ duration, width, height, reason }) => {
  let video!: HTMLVideoElement
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) { video = this })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const source = { src: '/original.mp4', sourceBox: { x: 20, y: 10, width: 60, height: 40 },
    sourceFps: 10, fps: 4, frames: [4, 6, 9, 13] }
  let transport!: VideoTransport
  const root = document.createElement('div')
  document.body.append(root)
  disposers.push(render(() => {
    transport = createVideoTransport({ source: () => source, playback: () => undefined,
      resolvePlayback: async () => ({ src: '/mapped.mp4', sourceBox: { x: 0, y: 0, width: 60, height: 40 } }) })
    return null
  }, root))
  Object.defineProperties(video, {
    duration: { configurable: true, value: duration }, readyState: { configurable: true, value: 2 },
    videoWidth: { configurable: true, value: width }, videoHeight: { configurable: true, value: height },
  })
  await transport.play()
  video.dispatchEvent(new Event('loadedmetadata'))
  video.dispatchEvent(new Event('loadeddata'))
  expect(transport.error()).toBeInstanceOf(Error)
  expect((transport.error() as Error).message).toContain(reason)
  expect(transport.ready()).toBe(false)
  expect(transport.playing()).toBe(false)
  expect(transport.picture()).toBeUndefined()
  await expect(transport.play()).rejects.toThrow(reason)
})

it.each(['Pause video', 'native step', 'indexed step'])('keeps each clip time, playback and sound settings when its player is recreated (%s)', async (action) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false })
    this.dispatchEvent(new Event('play'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: true })
    this.dispatchEvent(new Event('pause'))
  })
  const memory = new VideoPlaybackMemory()
  const [visible, setVisible] = createSignal(true)
  const [clip, setClip] = createSignal('first')
  const [projection, setProjection] = createSignal(0)
  const root = document.createElement('div')
  document.body.append(root)
  const inspection: VideoInspection = {
    fps: 4, duration: 40, frameCount: 160, frameCountKind: 'exact', index: 0, count: 1,
    canSelectFrame: action === 'indexed step',
    request: async (_kind, options) => {
      const index = (typeof options?.frame === 'number' ? options.frame : 5) + (options.offset ?? 0)
      return { available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'frame', kind: 'frame',
        frameIndex: index, frameTime: index / 4 }
    },
    select: async () => { throw new Error('No second video') },
  }
  disposers.push(render(() => <Show when={visible()}>
    <VideoPreview media={{ kind: 'video', src: `blob:${clip()}`, mime: 'video/mp4',
      videoInspection: clip() === 'interim-asset' ? inspection : undefined } as VideoNodePreview}
      playback={(projection(), memory.for(clip(), 'preview'))} />
  </Show>, root))
  const loaded = () => {
    const video = root.querySelector('video')!
    Object.defineProperties(video, {
      duration: { configurable: true, value: 40 }, videoWidth: { configurable: true, value: 640 },
      videoHeight: { configurable: true, value: 360 },
    })
    video.dispatchEvent(new Event('loadedmetadata'))
    return video
  }
  const click = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click()
  let video = loaded()
  expect(video.paused).toBe(true)
  const clickPicture = () => {
    video.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    video.click()
  }
  clickPicture()
  expect(video.paused).toBe(false)
  setProjection(1)
  // The last fraction of a loop and the wrap can both fall between timeupdate events.
  video.dispatchEvent(new Event('playing'))
  const fill = root.querySelector<HTMLElement>('[aria-label="Video position"] .product-slider-fill')!
  for (const time of [39.8, 39.96, 0.04]) {
    video.currentTime = time
    await new Promise(requestAnimationFrame)
    expect(parseFloat(fill.style.width)).toBeCloseTo(time / 40 * 100)
  }
  video.currentTime = 18.5
  video.dispatchEvent(new Event('timeupdate'))
  clickPicture()
  expect(video.paused).toBe(true)
  click('Loop video')
  click('Volume')
  const volume = root.querySelector<HTMLElement>('[role="slider"][aria-label="Volume"]')!
  volume.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
  for (let index = 0; index < 37; index++) volume.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  click('Mute')
  setVisible(false)
  setVisible(true)
  video = loaded()
  expect(video.currentTime).toBe(18.5)
  expect(video.paused).toBe(true)
  expect(video.muted).toBe(true)
  expect(video.loop).toBe(false)
  click('Volume')
  click('Unmute')
  expect(video.volume).toBeCloseTo(0.37)
  expect(video.muted).toBe(false)
  click('Play video')
  video.currentTime = 23.75
  video.dispatchEvent(new Event('timeupdate'))
  setVisible(false)
  setVisible(true)
  video = loaded()
  expect(video.currentTime).toBe(23.75)
  expect(video.paused).toBe(false)
  expect(video.volume).toBeCloseTo(0.37)
  setVisible(false)
  setClip('interim-asset')
  setVisible(true)
  video = loaded()
  expect(video.paused).toBe(true)
  click('Play video')
  video.currentTime = 1.25
  video.dispatchEvent(new Event('timeupdate'))
  click(action === 'Pause video' ? action : 'Next frame')
  if (action !== 'Pause video') await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent)
    .toBe(action === 'indexed step' ? 'Frame 7 / 160' : 'Frame \u22487 / 160'))
  expect(video.paused).toBe(true)
  setVisible(false)
  setClip('first')
  setVisible(true)
  video = loaded()
  expect(video.currentTime).toBe(23.75)
  expect(video.paused).toBe(true)
  click('Play video')
  expect(video.paused).toBe(false)
  setVisible(false)
  setClip('second')
  setVisible(true)
  click('Play video')
  video = loaded()
  expect(video.paused).toBe(false)
  expect(video.currentTime).toBe(0)
  expect(video.volume).toBe(1)
  expect(video.loop).toBe(true)
})

it('keeps frame-step controls visible but disabled without frame timing or selection', () => {
  const inspection: VideoInspection = {
    index: 0, count: 1, canSelectFrame: false,
    request: async () => ({ available: false, status: 406, reason: 'unavailable-rendition', error: 'No frames' }),
    select: async () => { throw new Error('No second video') },
  }
  const { root, setMedia } = mount(inspection)
  const steps = () => root.querySelectorAll('[aria-label="Previous frame"], [aria-label="Next frame"]')
  expect([...steps()].map((step) => (step as HTMLButtonElement).disabled)).toEqual([true, true])
  expect([...steps()].map((step) => step.getAttribute('data-tooltip-label'))).toEqual(['Previous frame', 'Next frame'])
  const video = root.querySelector('video')!
  video.dispatchEvent(new Event('loadedmetadata'))
  expect([...steps()].map((step) => step.getAttribute('data-tooltip-label'))).toEqual([
    'No frame steps: this video does not give its frame rate.',
    'No frame steps: this video does not give its frame rate.',
  ])
  video.currentTime = 1.25
  video.dispatchEvent(new Event('timeupdate'))
  setMedia({ kind: 'video', src: 'blob:initial', mime: 'video/mp4', videoInspection: { ...inspection, fps: 24, frameCount: 48, frameCountKind: 'exact' } })
  expect([...steps()].map((step) => (step as HTMLButtonElement).disabled)).toEqual([false, false])
  expect([...steps()].map((step) => step.getAttribute('data-tooltip-label'))).toEqual(['Previous frame', 'Next frame'])
  expect(root.querySelector('video')).toBe(video)
  expect(video.currentTime).toBe(1.25)
  setMedia({ kind: 'video', src: 'blob:initial', mime: 'video/mp4', videoInspection: inspection })
  expect([...steps()].map((step) => (step as HTMLButtonElement).disabled)).toEqual([true, true])
  setMedia({ kind: 'video', src: 'blob:with-frames', mime: 'video/mp4', videoInspection: { ...inspection, canSelectFrame: true } })
  // At the first frame Previous is drawn dimmed: it leads nowhere yet.
  expect([...steps()].map((step) => [step.getAttribute('aria-label'), (step as HTMLButtonElement).disabled])).toEqual([['Previous frame', true], ['Next frame', false]])
  setMedia({ kind: 'video', src: 'blob:without-frames', mime: 'video/mp4', videoInspection: inspection })
  expect([...steps()].map((step) => (step as HTMLButtonElement).disabled)).toEqual([true, true])
})

it('opens resolved native results without generating windows and leaves window-only results deferred', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  const descriptor = { typeId: 'VIDEO', fingerprint: 'result', meta: { effective: { duration: [121, 1] } } }
  const renditions = [{ kind: 'preview-window', version: 'pts-v1', mime: 'video/mp4', parameters: ['start_ms', 'duration_ms'] }]
  for (const native of [false, true]) {
    const generated: string[] = []
    const values = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async input => {
      const url = new URL(input)
      if (!url.searchParams.has('rendition')) return Response.json({ available: true, descriptor, renditions })
      generated.push(url.searchParams.get('rendition')!)
      throw new Error('No window generation before motion')
    } })
    const playback = { src: '/native.mp4', mime: 'video/mp4', nativeSeek: true, dispose() {} }
    vi.spyOn(values, 'playback').mockResolvedValue(playback)
    const query = { jobId: 'job', nodeId: 'video', outputId: 'out' }
    const inspection = await videoInspectionFor({ bytes: new ArrayBuffer(0), mime: 'video/mp4', node: 'video', output: 'out',
      ...(native && { playback }), video: { query, descriptor, renditions } }, values,
    [{ node: 'video', output: 'out', mediaKind: 'video' }])
    expect(inspection?.playback?.deferred).toBe(!native)
    const { root, dispose } = mount(inspection!)
    if (native) await vi.waitFor(() => expect(root.querySelector('video')?.getAttribute('src')).toBe('/native.mp4'))
    else expect(root.querySelector('video')).toBeNull()
    expect(generated).toEqual([])
    dispose()
  }
})

it('reopens only partial HTTP streams on reconnect and restores their clock and play intent', () => {
  const status = createCoreSignal<ConnectionStatus>('connected')
  const root = document.createElement('div')
  document.body.append(root)
  const playback = new VideoPlaybackMemory().for('stream')
  const url = 'http://localhost/video.webm'
  disposers.push(render(() => <VideoPreview media={{ kind: 'video', src: url, mime: 'video/webm' }}
    connection={{ status }} playback={playback} />, root))
  const video = root.querySelector('video')!
  let end = 40, currentSrc = url, paused = false
  Object.defineProperties(video, {
    duration: { value: 60 }, videoWidth: { value: 320 }, paused: { get: () => paused },
    currentSrc: { get: () => currentSrc }, buffered: { value: { length: 1, start: () => 0, end: () => end } },
  })
  vi.spyOn(video, 'load').mockImplementation(() => { video.currentTime = 0; paused = true })
  vi.spyOn(video, 'play').mockImplementation(async () => { paused = false })
  for (const playing of [true, false]) {
    paused = !playing
    video.currentTime = 12.5
    video.dispatchEvent(new Event('timeupdate'))
    status.set('reconnecting')
    expect(video.currentTime).toBe(12.5)
    status.set('connected')
    expect(video.currentTime).toBe(0)
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(video.currentTime).toBe(12.5)
    expect(paused).toBe(!playing)
  }
  end = 60
  status.set('reconnecting'); status.set('connected')
  expect(video.currentTime).toBe(12.5)
  end = 40; currentSrc = 'blob:preview'
  status.set('reconnecting'); status.set('connected')
  expect(video.currentTime).toBe(12.5)
})

it('defers poster-backed saved video until Play or seek while retaining autoplay and restored playback', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const preferences = { autoplay: false, muted: true, loop: false }
  for (const mode of ['paused', 'seek', 'cancelled', 'autoplay', 'restored', 'posterless'] as const) {
    const root = document.createElement('div')
    document.body.append(root)
    const pending = deferred<{ src: string; mime: string; dispose(): void }>()
    const load = vi.fn(async () => pending.promise)
    const image = document.createElement('canvas')
    const media: VideoNodePreview = { kind: 'video', src: '/saved.mp4', mime: 'video/mp4',
      ...(mode === 'posterless' ? {} : { image }), videoSource: { load, fallback: load },
      ...(mode === 'seek' ? { videoInspection: fileVideoInspection({ duration: 3 }, {
        url: '/frames', fetch: async () => new Response('', { status: 404 }),
      })! } : {}) }
    const playback = new VideoPlaybackMemory().for(mode)
    if (mode === 'restored') playback.current = { index: 0, position: 1.25, playing: true, level: 0.4, preferences }
    const dispose = render(() => <VideoPreview media={media} preferences={preferences} playback={playback}
      autoplay={mode === 'autoplay'} />, root)
    disposers.push(dispose)
    if (mode === 'paused' || mode === 'seek' || mode === 'cancelled') {
      expect(root.querySelector('canvas')).not.toBeNull()
      expect(root.querySelector('video')).toBeNull()
      expect(load).not.toHaveBeenCalled()
      if (mode === 'seek') root.querySelector('[aria-label="Video position"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      else root.querySelector<HTMLButtonElement>('[aria-label="Play video"]')!.click()
      if (mode === 'cancelled') root.querySelector<HTMLButtonElement>('[aria-label="Pause video"]')!.click()
    }
    expect(load).toHaveBeenCalledTimes(1)
    pending.resolve({ src: '/saved.mp4', mime: 'video/mp4', dispose() {} })
    await vi.waitFor(() => expect(root.querySelector('video')?.getAttribute('src')).toBe('/saved.mp4'))
    const video = root.querySelector('video')!
    Object.defineProperties(video, { duration: { value: 3 }, videoWidth: { value: 640 } })
    play.mockClear()
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(play).toHaveBeenCalledTimes(mode === 'posterless' || mode === 'cancelled' || mode === 'seek' ? 0 : 1)
    expect(video.currentTime).toBe(mode === 'restored' ? 1.25 : mode === 'seek' ? 3 : 0)
    dispose()
  }
})

it.each([true, false, 'partial'])('keeps the original download and requires a complete decoded fallback (playable: %s)', async (playable) => {
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  const root = document.createElement('div')
  document.body.append(root)
  let download: VideoNodePreview['download']
  const original = { src: '/saved.mkv', name: 'saved.mkv' }
  let rejectWindow!: () => void
  const media: VideoNodePreview = { kind: 'video', src: original.src, mime: 'video/x-matroska', download: original,
    videoInspection: fileVideoInspection({ duration: playable === 'partial' ? 130 : 120, fps: 1 })!,
    videoSource: {
      ...(playable === true && { windows: (_, __, ready, fail) => {
        rejectWindow = fail
        return { require() { ready('blob:window') }, update() {}, dispose() {} }
      } }),
      load: async () => ({ src: '/saved.mkv', mime: 'video/x-matroska', dispose() {} }),
      fallback: async () => ({ src: 'blob:short-preview', mime: 'video/mp4', dispose() {} }),
    } }
  disposers.push(render(() => <VideoPreview media={media} preferences={{ autoplay: false, muted: true, loop: false }}
    onDownload={(next) => { download = next }} />, root))
  await vi.waitFor(() => expect(root.querySelector('video')?.getAttribute('src')).toBe('/saved.mkv'))
  root.querySelector('video')!.dispatchEvent(new Event('error'))
  if (playable === true) {
    const window = root.querySelector('video')!
    Object.defineProperties(window, { duration: { configurable: true, value: 120 }, videoWidth: { configurable: true, value: 320 } })
    window.dispatchEvent(new Event('loadedmetadata'))
    await window.play()
    window.currentTime = 4.25
    window.dispatchEvent(new Event('timeupdate'))
    rejectWindow()
    window.pause()
  }
  if (playable === 'partial') {
    await vi.waitFor(() => expect(root.textContent).toContain('The preview cannot play this video.'))
    expect(root.querySelector('video, [aria-label="Video position"]')).toBeNull()
    expect(download).toBe(original)
    return
  }
  await vi.waitFor(() => expect(root.querySelector('video')?.getAttribute('src')).toBe('blob:short-preview'))
  const video = root.querySelector('video')!
  Object.defineProperties(video, {
    duration: { configurable: true, value: playable ? 120 : 0 },
    videoWidth: { configurable: true, value: playable ? 320 : 0 },
  })
  video.dispatchEvent(new Event('loadedmetadata'))
  if (playable) {
    expect(video.currentTime).toBe(4.25)
    expect(video.paused).toBe(false)
    expect(root.querySelector('[aria-label="Video position"]')?.getAttribute('aria-valuemax')).toBe('120')
    expect(root.textContent).toContain('Browser preview only; playback may be shorter than the saved video.')
  } else {
    expect(root.querySelector('video, [aria-label="Video position"]')).toBeNull()
    expect(root.textContent).toContain('The preview cannot play this video.')
    expect(root.textContent).not.toContain('Browser preview only')
  }
  expect(download).toBe(original)
})

it('steps saved files with decoded positions instead of their average frame rate and resumes there', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: true })
    this.dispatchEvent(new Event('pause'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false })
    this.dispatchEvent(new Event('play'))
  })
  const times = [0, 0.08, 0.31, 0.36, 0.92]
  const selectors: string[] = []
  let lastFrame: Promise<void> | undefined
  let delayedTime: string | undefined, timeResponse: Promise<void> | undefined, otherTimeResponse: Promise<void> | undefined
  let timeSignal: AbortSignal | null | undefined
  const connection = assetAccess()
  disposers.push(() => connection.assetAuthority.reset())
  const source = connection.assetAuthority.observe('source').get()!.bind(connection.assetUrl('source'))
  const inspection = fileVideoInspection({ fps: 25, frames: 5, duration: 0.96 }, {
    url: assetRenditionUrl(source.url, 'video', { edits: '[]' }),
    fetch: async (url, options) => {
      const params = new URL(url, 'http://engine').searchParams
      const selector = params.get('frame')!
      const base = selector.endsWith('s') ? times.filter((time) => time <= Number(selector.slice(0, -1))).length - 1 : Number(selector)
      const index = Math.max(0, Math.min(times.length - 1, base + Number(params.get('offset') ?? 0)))
      selectors.push(params.has('offset') ? String(index) : selector)
      if (selector === delayedTime) { timeSignal = options?.signal; await timeResponse }
      else if (selector.endsWith('s')) await otherTimeResponse
      if (index === 4) await lastFrame
      return new Response(new Uint8Array([index]), { headers: {
        'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': String(index), 'X-Dinkster-Frame-Time': String(times[index]),
      } })
    },
  })!
  const { root } = mount(inspection)
  const video = root.querySelector('video')!
  Object.defineProperty(video, 'duration', { configurable: true, value: 0.96 })
  video.dispatchEvent(new Event('loadedmetadata'))
  video.currentTime = 0.30
  video.dispatchEvent(new Event('timeupdate'))
  const click = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click()
  click('Next frame')
  await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')!.textContent).toBe('Frame 3 / 5'))
  expect(video.currentTime).toBe(0.31)
  expect(video.paused).toBe(true)
  click('Next frame')
  await vi.waitFor(() => expect(video.currentTime).toBe(0.36))
  click('Previous frame')
  await vi.waitFor(() => expect(video.currentTime).toBe(0.31))
  click('Play video')
  expect(video.currentTime).toBe(0.31)
  expect(video.paused).toBe(false)
  let native!: HTMLVideoElement
  let presented!: VideoFrameRequestCallback
  vi.spyOn(HTMLVideoElement.prototype, 'requestVideoFrameCallback').mockImplementation(callback => { presented = callback; return 0 })
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) {
    native = this
    Object.defineProperties(this, {
      duration: { configurable: true, value: 0.96 }, readyState: { configurable: true, value: 2 },
    })
    this.dispatchEvent(new Event('loadedmetadata'))
    this.dispatchEvent(new Event('loadeddata'))
  })
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(async function (this: HTMLImageElement) {
    Object.defineProperties(this, {
      naturalWidth: { configurable: true, value: 96 }, naturalHeight: { configurable: true, value: 64 },
    })
  })
  let transport!: VideoTransport
  const [range, setRange] = createSignal<{ start: number; end: number; unit?: 'frames' | 'seconds' } | undefined>({ start: 0, end: 5, unit: 'frames' })
  const [incomingInspection, setIncomingInspection] = createSignal(inspection)
  disposers.push(render(() => {
    transport = createVideoTransport({ source: () => ({ src: '/incoming.mp4', sourceFps: 25, fps: 25,
      sourceBox: { x: 0, y: 0, width: 96, height: 64 }, inspection: incomingInspection() }), playback: () => undefined, range })
    return null
  }, root))
  native.currentTime = 0.30
  transport.step(1)
  await vi.waitFor(() => expect(transport.frame()).toBe(2))
  expect(transport.picture()!.image).toBeInstanceOf(HTMLImageElement)
  expect(transport.position()).toBe(0.31)
  expect(native.currentTime).toBe(0.31)
  expect(native.paused).toBe(true)
  transport.step(1)
  await vi.waitFor(() => expect(transport.position()).toBe(0.36))
  const obsolete = deferred<void>()
  lastFrame = obsolete.promise
  const beforeStep = selectors.length
  transport.step(1)
  await vi.waitFor(() => expect(selectors.slice(beforeStep)).toEqual(['4']))
  expect(transport.atLast()).toBe(true)
  transport.step(1)
  transport.step(-1)
  expect(transport.atLast()).toBe(false)
  transport.step(-1)
  await vi.waitFor(() => expect(transport.position()).toBe(0.31))
  expect(selectors.slice(beforeStep)).toEqual(['4', '2'])
  transport.step(1)
  transport.step(1)
  await transport.play()
  obsolete.resolve()
  lastFrame = undefined
  expect(transport.target()).toBeUndefined()
  expect(native.currentTime).toBe(0.31)
  expect(native.paused).toBe(false)
  const beforeMotion = selectors.length
  native.currentTime = 0.6
  native.dispatchEvent(new Event('timeupdate'))
  native.currentTime = 0.7
  native.dispatchEvent(new Event('timeupdate'))
  native.currentTime = 0.6
  transport.pause()
  expect(native.paused).toBe(true)
  expect(transport.picture()?.image).toBe(native)
  expect(transport.confirmedFrame()).toBeUndefined()
  expect(transport.pending()).toBe(false)
  expect(selectors).toHaveLength(beforeMotion)
  const interrupted = deferred<void>()
  vi.mocked(native.play).mockImplementationOnce(async () => {
    native.dispatchEvent(new Event('play'))
    await interrupted.promise
    throw new DOMException('Interrupted by pause', 'AbortError')
  })
  const starting = transport.play()
  await vi.waitFor(() => expect(transport.playing()).toBe(true))
  transport.pause()
  await transport.play()
  interrupted.resolve()
  await starting
  expect(transport.error()).toBeUndefined()
  expect(native.currentTime).toBe(0.6)
  expect(native.paused).toBe(false)
  expect(selectors).toHaveLength(beforeMotion)
  for (const time of [0.12, 0.29, 0.49, 0.60]) transport.scrubTime(time)
  expect(native.currentTime).toBe(0.60)
  expect(selectors).toHaveLength(beforeMotion)
  transport.seekTime(0.60)
  await vi.waitFor(() => expect(transport.frame()).toBe(3))
  expect(transport.position()).toBe(0.36)
  const firstSample = deferred<void>(), latestSample = deferred<void>()
  delayedTime = '0.2s'; timeResponse = firstSample.promise
  otherTimeResponse = latestSample.promise
  transport.scrubTime(0.2); transport.seekTime(0.2)
  await vi.waitFor(() => expect(selectors.at(-1)).toBe('0.2s'))
  const beforeSamples = transport.picture()?.image
  vi.useFakeTimers()
  try {
    for (const at of [0.4, 0.6, 0.7]) {
      await vi.advanceTimersByTimeAsync(40)
      transport.scrubTime(at); transport.seekTime(at)
    }
    firstSample.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.picture()?.image).not.toBe(beforeSamples)
    expect(transport.picture()?.image).toBeInstanceOf(HTMLImageElement)
    expect(transport.position()).toBe(0.7)
    expect(native.currentTime).toBe(0.7)
    expect(transport.pending()).toBe(true)
    transport.step(-1)
    expect(transport.target()).toEqual({ offset: -1 })
    await vi.advanceTimersByTimeAsync(40)
    otherTimeResponse = undefined
    transport.scrubTime(0.25); transport.seekTime(0.25)
    transport.step(1); transport.step(1)
    await vi.advanceTimersByTimeAsync(110)
    expect(transport.position()).toBe(0.36)
    expect(transport.frame()).toBe(3)
    expect(transport.pending()).toBe(false)
    latestSample.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.position()).toBe(0.36)
    expect(transport.frame()).toBe(3)
  } finally { vi.useRealTimers() }
  for (const abandon of [false, true]) {
    const precedingCommit = deferred<void>()
    delayedTime = '0.2s'; timeResponse = precedingCommit.promise
    transport.scrubTime(0.2); transport.seekTime(0.2)
    await vi.waitFor(() => expect(selectors.at(-1)).toBe('0.2s'))
    if (abandon) vi.useFakeTimers()
    try {
      transport.scrubTime(0.7)
      native.dispatchEvent(new Event('seeked'))
      if (abandon) {
        await vi.advanceTimersByTimeAsync(40)
        transport.scrubTime(0.65)
        await vi.advanceTimersByTimeAsync(40)
        transport.scrubTime(0.7)
        await vi.advanceTimersByTimeAsync(30)
        expect(timeSignal?.aborted).toBe(true)
        expect(transport.pending()).toBe(false)
      }
      precedingCommit.resolve()
      await vi.waitFor(() => expect(transport.pending()).toBe(false))
      expect(transport.picture()?.image).toBe(native)
      native.dispatchEvent(new Event('seeked'))
      expect(transport.picture()?.image).toBe(native)
      expect(transport.position()).toBe(0.7)
      expect(native.currentTime).toBe(0.7)
    } finally { if (abandon) vi.useRealTimers() }
    transport.seekTime(0.6)
    await vi.waitFor(() => expect(transport.position()).toBe(0.36))
  }
  await transport.play()
  transport.setLoop(false)
  native.currentTime = 0.96
  native.dispatchEvent(new Event('timeupdate'))
  expect(native.currentTime).toBe(0.92)
  expect(transport.frame()).toBe(4)
  expect(native.paused).toBe(true)
  transport.step(-1)
  await vi.waitFor(() => expect(transport.position()).toBe(0.36))
  const delayed = deferred<void>()
  lastFrame = delayed.promise
  transport.step(1)
  setRange({ start: 1, end: 3 })
  delayed.resolve()
  await vi.waitFor(() => expect(transport.position()).toBe(0.31))
  expect(transport.frame()).toBe(2)
  expect(transport.atLast()).toBe(true)
  transport.step(-1)
  await vi.waitFor(() => expect(transport.position()).toBe(0.08))
  expect(transport.atFirst()).toBe(true)
  const changedRange = deferred<void>()
  delayedTime = `${0.9 - 1e-6}s`; timeResponse = changedRange.promise
  const previousPicture = transport.picture()
  setRange({ start: 0.32, end: 0.9, unit: 'seconds' })
  expect(transport.picture()).toBeUndefined()
  expect(transport.pending()).toBe(true)
  native.dispatchEvent(new Event('loadeddata'))
  expect(transport.picture()).toBeUndefined()
  changedRange.resolve()
  await vi.waitFor(() => expect(transport.position()).toBe(0.36))
  expect(transport.picture()?.image).toBeInstanceOf(HTMLImageElement)
  expect(transport.picture()).not.toBe(previousPicture)
  setRange({ start: 0.08, end: 0.36, unit: 'seconds' })
  transport.seekTime(0.08)
  await vi.waitFor(() => expect(transport.pending()).toBe(false))
  expect(transport.frame()).toBe(1)
  expect(transport.position()).toBe(0.08)
  const rangeResponse = deferred<void>()
  delayedTime = `${0.35 - 1e-6}s`; timeResponse = rangeResponse.promise
  setRange({ start: 0, end: 0.35, unit: 'seconds' })
  transport.seekTime(0.31)
  rangeResponse.resolve()
  await vi.waitFor(() => expect(transport.position()).toBe(0.31))
  setRange({ start: 0.08, end: 0.36, unit: 'seconds' })
  transport.seekTime(0.08)
  await vi.waitFor(() => expect(transport.position()).toBe(0.08))
  transport.step(1)
  await vi.waitFor(() => expect(transport.position()).toBe(0.31))
  expect(transport.atLast()).toBe(true)
  vi.useFakeTimers()
  try {
    await transport.play()
    native.currentTime = 0.34
    await vi.advanceTimersByTimeAsync(51)
    expect(native.paused).toBe(false)
    native.currentTime = 0.36
    await vi.advanceTimersByTimeAsync(21)
    expect(native.currentTime).toBe(0.31)
    expect(native.paused).toBe(true)
    transport.setLoop(true)
    await transport.play()
    presented(0, { mediaTime: 0.31 } as VideoFrameCallbackMetadata)
    expect(transport.display()).toBe(0.31)
    native.currentTime = 0.36
    await vi.advanceTimersByTimeAsync(51)
    expect(native.currentTime).toBe(0.08)
    expect(native.paused).toBe(false)
    // The browser reports a rounded clock while finishing the wrap. Another
    // seek here would restart decoding before the next picture can advance.
    native.currentTime = 0.079
    native.dispatchEvent(new Event('timeupdate'))
    native.dispatchEvent(new Event('seeked'))
    expect(native.currentTime).toBe(0.079)
    expect(transport.position()).toBe(0.08)
    expect(transport.display()).toBe(0.08)
    // A completed seek can leave the decoder waiting with the next frame buffered.
    Object.defineProperty(native, 'buffered', { configurable: true, value: { length: 1, start: () => 0, end: () => 0.96 } })
    const seeks = vi.spyOn(native, 'currentTime', 'set')
    for (let wrap = 0; wrap < 2; wrap++) {
      native.currentTime = 0.36
      native.dispatchEvent(new Event('timeupdate'))
      native.dispatchEvent(new Event('seeked'))
      seeks.mockClear()
      native.dispatchEvent(new Event('waiting'))
      await vi.advanceTimersByTimeAsync(250)
      expect(seeks).toHaveBeenCalledWith(0.08)
      native.dispatchEvent(new Event('waiting'))
      await vi.advanceTimersByTimeAsync(250)
      expect(seeks).toHaveBeenCalledTimes(1)
    }
    seeks.mockRestore()
    native.currentTime = 0.14
    native.dispatchEvent(new Event('timeupdate'))
    expect(transport.position()).toBe(0.14)
    transport.pause()
  } finally { vi.useRealTimers() }
  setRange({ start: 0.09, end: 0.9, unit: 'seconds' })
  transport.seekTime(0.09)
  await vi.waitFor(() => expect(transport.position()).toBe(0.31))
  expect(transport.display()).toBe(0.09)
  transport.scrubTime(0.9)
  expect(native.currentTime).toBe(0.36)
  expect(transport.display()).toBe(0.9)
  transport.seekTime(0.9)
  await vi.waitFor(() => expect(transport.pending()).toBe(false))
  expect(transport.frame()).toBe(3)
  expect(transport.position()).toBe(0.36)
  expect(transport.display()).toBe(0.9)
  setRange({ start: 0.09, end: 0.96, unit: 'seconds' })
  await vi.waitFor(() => expect(transport.rangeFrameCount()).toBe(3))
  expect(transport.position()).toBe(0.36)
  expect(transport.display()).toBeUndefined()
  setRange({ start: 1, end: 4, unit: 'frames' })
  await vi.waitFor(() => expect(transport.rangeFrameCount()).toBe(3))
  transport.scrubTime(0.9)
  expect(native.currentTime).toBe(0.36)
  expect(transport.display()).toBe(4)
  transport.seek(3)
  await vi.waitFor(() => expect(transport.pending()).toBe(false))
  expect(transport.frame()).toBe(3)
  expect(transport.position()).toBe(0.36)
  expect(transport.display()).toBe(4)
  transport.step(-1)
  await vi.waitFor(() => expect(transport.position()).toBe(0.31))
  expect(transport.display()).toBeUndefined()
  lastFrame = undefined
  setRange(undefined)
  for (const count of [24, 1]) {
    setIncomingInspection({ ...inspection, frameCount: count, frameCountKind: 'estimated' })
    await vi.waitFor(() => expect(transport.pending()).toBe(false))
    expect(transport.error()).toBeUndefined()
    transport.seekTime(0.6)
    await vi.waitFor(() => expect(transport.position()).toBe(0.36))
    expect(transport.frame()).toBe(3)
    transport.step(1)
    await vi.waitFor(() => expect(transport.position()).toBe(0.92))
    expect(transport.atLast()).toBe(true)
  }
  const rejected = deferred<void>()
  let obsoleteFailed = false
  lastFrame = rejected.promise.then(() => { obsoleteFailed = true; throw new Error('Obsolete range refused') })
  setIncomingInspection({ ...inspection })
  setRange({ start: 1, end: 3 })
  transport.seekTime(0.08)
  await vi.waitFor(() => expect(transport.pending()).toBe(false))
  rejected.resolve()
  await vi.waitFor(() => expect(obsoleteFailed).toBe(true))
  expect(transport.error()).toBeUndefined()
})

it('selects the first frame with Home when playback is already at zero', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const { root } = mount({
    index: 0, count: 1, duration: 0.01, canSelectFrame: true,
    request: async () => ({ available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'frame', kind: 'frame', frameIndex: 0, frameTime: 0 }),
    select: async () => { throw new Error('No second video') },
  })
  const timing = root.querySelector('[data-testid="video-timing"]')!
  const slider = root.querySelector<HTMLElement>('[role="slider"][aria-label="Video position"]')!
  expect(slider.getAttribute('aria-valuenow')).toBe('0')
  expect(timing.textContent).toBe('0:00.0 / 0:00.0')
  slider.focus()
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(timing.textContent).toBe('Frame 1'))
  expect(root.querySelector('.video-preview-frame')).not.toBeNull()
})

it.each([
  ['exact', 24, 24, 'Frame 13 / 24', '1280\u00d7720, 24 fps'],
  ['header', 24, 23.976, 'Frame 13 / 24', '1280\u00d7720, 23.976 fps'],
  ['estimated', 1, 24, 'Frame 13 / \u22481', '1280\u00d7720, 24 fps'],
  [undefined, 24, 24, 'Frame 13 / \u224824', '1280\u00d7720, 24 fps'],
] as const)('reads the time, then the frame while stepping, for %s counts', async (frameCountKind, frameCount, fps, frameText, factsText) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const facts = vi.fn()
  const root = document.createElement('div')
  document.body.append(root)
  disposers.push(render(() => <VideoPreview media={{ kind: 'video', src: 'blob:initial', mime: 'video/mp4', videoInspection: {
    duration: 65.9, fps, frameCount, width: 1280, height: 720, ...(frameCountKind === undefined ? {} : { frameCountKind }),
    index: 0, count: 1, canSelectFrame: true,
    request: async () => ({ available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'frame', kind: 'frame', frameIndex: 12, frameTime: 0.5 }),
    select: async () => { throw new Error('No second video') },
  } } as VideoNodePreview} preferences={{ autoplay: false, muted: true, loop: true }} onFacts={facts} />, root))
  const timing = root.querySelector('[data-testid="video-timing"]')!
  expect(timing.textContent).toBe('0:00 / 1:05')
  expect(facts).toHaveBeenLastCalledWith(factsText)
  expect(root.querySelector('[aria-label="Play video"]')?.getAttribute('data-tooltip-label')).toBe('Play video')
  root.querySelector<HTMLButtonElement>('[aria-label="Next frame"]')!.click()
  await vi.waitFor(() => expect(timing.textContent).toBe(frameText))
  root.querySelector<HTMLButtonElement>('[aria-label="Play video"]')!.click()
  expect(timing.textContent).toBe('0:00 / 1:05')
})

it('replaces a superseded scrub without waiting for its obsolete picture', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:final')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const first = deferred<RenditionResult>()
  const last = deferred<RenditionResult>()
  const request = vi.fn<VideoInspection['request']>().mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise)
  const { root } = mount({ index: 0, count: 1, duration: 2, canSelectFrame: true, request,
    select: async () => { throw new Error('No second video') } })
  const slider = root.querySelector<HTMLElement>('[aria-label="Video position"]')!
  const advance = () => slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
  vi.useFakeTimers()
  try {
    advance()
    await vi.advanceTimersByTimeAsync(40)
    expect(request).toHaveBeenCalledOnce()
    const signal = request.mock.calls[0]![1].signal!
    await vi.advanceTimersByTimeAsync(10)
    advance()
    advance()
    expect(root.querySelector('video')!.currentTime).toBeCloseTo(0.3)
    await vi.advanceTimersByTimeAsync(109)
    expect(request).toHaveBeenCalledOnce()
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal.aborted).toBe(true)
    expect(request.mock.calls.map(([, options]) => options.frame)).toEqual(['0.1s', '0.3s'])
    first.resolve({ available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'old', kind: 'frame', frameIndex: 2, frameTime: 0.08 })
    await vi.advanceTimersByTimeAsync(0)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(root.querySelector('video')!.currentTime).toBeCloseTo(0.3)
    last.resolve({ available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'last', kind: 'frame', frameIndex: 7, frameTime: 0.28 })
    await vi.advanceTimersByTimeAsync(0)
    expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('Frame 8')
    expect(URL.createObjectURL).toHaveBeenCalledOnce()
    expect(root.querySelector('video')!.currentTime).toBe(0.28)
  } finally { vi.useRealTimers() }
})

it('keeps the original audible until the smaller decoder is ready and cancels the handoff on pause', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 320))
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  const root = document.createElement('div')
  document.body.append(root)
  let offer!: (url: string) => void
  const load = async () => ({ src: '/original.mp4', mime: 'video/mp4', dispose() {} })
  const media: VideoNodePreview = { kind: 'video', src: '/original.mp4',
    videoInspection: fileVideoInspection({ width: 1920, height: 1080, duration: 130 }, { url: '/frames' })!,
    videoSource: { deferred: true, load, fallback: load, windows: (_, __, ready) => {
      offer = ready
      return { require() {}, update() {}, dispose() {} }
    } } }
  disposers.push(render(() => <VideoPreview media={media} preferences={{ autoplay: false, muted: false, loop: false }} />, root))
  root.querySelector<HTMLButtonElement>('[aria-label="Play video"]')!.click()
  await vi.waitFor(() => expect(offer).toBeDefined())
  const original = root.querySelector('video')!
  Object.defineProperties(original, { duration: { value: 130 }, videoWidth: { value: 1920 } })
  original.dispatchEvent(new Event('loadedmetadata'))
  offer('blob:smaller')
  expect(original.isConnected).toBe(true)
  expect(original.paused).toBe(false)
  expect(original.getAttribute('src')).toBe('/original.mp4')
  expect(original.muted).toBe(false)
  expect(original.volume).toBe(1)
  expect(root.querySelector<HTMLVideoElement>('video[src="blob:smaller"]')!.volume).toBeCloseTo(0)
  root.querySelector<HTMLButtonElement>('[aria-label="Pause video"]')!.click()
  expect([...root.querySelectorAll('video')]).toEqual([original])
  expect(root.querySelector('[aria-label="Play video"]')).not.toBeNull()
})

it('finishes repeated paused seeks without buffering motion when the original is unavailable', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first').mockReturnValue('blob:next')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const inspection: VideoInspection = {
    index: 0, count: 1, duration: 130, canSelectFrame: true,
    request: async (_, { frame }) => ({ available: true, bytes: new ArrayBuffer(1), mime: 'image/png',
      fingerprint: 'picture', kind: 'frame', frameTime: Number.parseFloat(String(frame)) }),
    select: async () => { throw new Error('No second video') },
  }
  const { root, setMedia } = mount(inspection)
  const load = async () => { throw new Error('Original unavailable') }
  setMedia({ kind: 'video', src: 'saved', videoInspection: inspection, videoSource: { deferred: true, load, fallback: load,
    windows: () => ({ require() {}, update() {}, dispose() {} }) } })
  const slider = root.querySelector('[aria-label="Video position"]')!
  for (const [key, picture] of [['End', 'blob:first'], ['PageDown', 'blob:next']] as const) {
    slider.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('.video-preview-frame img')?.getAttribute('src')).toBe(picture))
    expect(root.textContent).not.toContain('Loading video...')
  }
})

it('holds the edited picture through a seek and applies rapid steps to the requested frame', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first').mockReturnValue('blob:next')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const seek = deferred<RenditionResult>()
  const picture = (frameIndex: number): RenditionResult => ({
    available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'picture', kind: 'frame', frameIndex, frameTime: frameIndex / 30,
  })
  const request = vi.fn<VideoInspection['request']>().mockResolvedValueOnce(picture(0)).mockReturnValueOnce(seek.promise)
    .mockImplementation(async (_, { frame = 0, offset = 0 }) => picture((typeof frame === 'number' ? frame : Math.floor(Number.parseFloat(frame) * 30)) + offset))
  const inspection = { index: 0, count: 1, duration: 2, canSelectFrame: true, request,
    select: async () => { throw new Error('No second video') } }
  const { root, setMedia } = mount(inspection)
  const load = async () => { throw new Error('Paused inspection needs no playback') }
  setMedia({ kind: 'video', src: 'edited', videoInspection: inspection, videoSource: { edited: true, load, fallback: load } })
  const shown = () => root.querySelector('.video-preview-frame img')?.getAttribute('src')
  await vi.waitFor(() => expect(shown()).toBe('blob:first'))
  root.querySelector('[aria-label="Video position"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  root.querySelector('[aria-label="Video position"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
  const next = root.querySelector<HTMLButtonElement>('[aria-label="Next frame"]')!
  next.click(); next.click()
  expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('0:00.200 / 0:02.0')
  expect(root.textContent).toContain('Stepping...')
  expect(shown()).toBe('blob:first')
  expect(root.querySelector('[role="status"]')?.textContent).toBe('Stepping...')
  seek.resolve(picture(3))
  await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('Frame 9'))
  expect(shown()).toBe('blob:next')
  expect(root.querySelector('[role="status"]')).toBeNull()
})

it('continues from the confirmed engine time when a browser presentation callback rounds it', async () => {
  let presented!: VideoFrameRequestCallback
  vi.spyOn(HTMLVideoElement.prototype, 'requestVideoFrameCallback').mockImplementation(callback => { presented = callback; return 0 })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const times = [300 + 1 / 30, 300 + 2 / 30]
  const request = vi.fn<VideoInspection['request']>().mockImplementation(async () => ({
    available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'picture', kind: 'frame',
    frameTime: times[request.mock.calls.length - 1]!,
  }))
  const { root } = mount({ index: 0, count: 1, duration: 1500, fps: 30, frameCount: 45000, frameCountKind: 'header', canSelectFrame: true, request,
    select: async () => { throw new Error('No second video') } })
  const player = root.querySelector('video')!
  player.currentTime = 300
  player.dispatchEvent(new Event('loadedmetadata'))
  presented(0, { mediaTime: 300 } as VideoFrameCallbackMetadata)
  const next = root.querySelector<HTMLButtonElement>('[aria-label="Next frame"]')!
  next.click()
  await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('5:00.033 / 25:00'))
  expect(root.textContent).toContain('Frame \u22489,002 / 45,000')
  presented(0, { mediaTime: 300.033333 } as VideoFrameCallbackMetadata)
  next.click()
  await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('5:00.067 / 25:00'))
  expect(request.mock.calls.map(([, options]) => [options.frame, options.offset])).toEqual([
    ['300s', 1], [`${times[0]}s`, 1],
  ])
})

it.each([[false, false], [true, false], [false, true]])('seeks outside the buffer only with native ranges (pause: %s, native: %s)', async (pause, nativeSeek) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:still')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const load = vi.fn(async () => ({ src: 'blob:stream', mime: 'video/mp4', nativeSeek, dispose() {} }))
  const request = vi.fn<VideoInspection['request']>().mockImplementation(async (_, { frame }) => ({
    available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'picture', kind: 'frame',
    frameIndex: frame === '0s' ? 0 : 2, frameTime: frame === '0s' ? 0 : 0.25,
  }))
  const inspection = { index: 0, count: 1, duration: 2, canSelectFrame: true, request,
    select: async () => { throw new Error('No second video') } }
  const { root, setMedia } = mount(inspection)
  setMedia({ kind: 'video', src: 'edited', videoInspection: inspection, videoSource: { edited: true, load, fallback: load } })
  await vi.waitFor(() => expect(root.querySelector('.video-preview-frame img')).toBeTruthy())
  expect(load).not.toHaveBeenCalled()
  root.querySelector<HTMLButtonElement>('[aria-label="Play video"]')!.click()
  await vi.waitFor(() => expect(root.querySelector('video')).toBeTruthy())
  const player = root.querySelector('video')!
  let end = 0.15
  let readyState = 1
  let seeking = false
  let currentTime = 0
  Object.defineProperties(player, {
    videoWidth: { value: 320 }, videoHeight: { value: 180 },
    seeking: { get: () => seeking },
    currentTime: { get: () => currentTime, set: (value: number) => { currentTime = value; seeking = true } },
    readyState: { get: () => readyState }, buffered: { value: { length: 1, start: () => 0, end: () => end } },
  })
  player.dispatchEvent(new Event('loadedmetadata'))
  expect(play).toHaveBeenCalledOnce()
  readyState = 4
  player.dispatchEvent(new Event('canplay'))
  const slider = root.querySelector<HTMLElement>('[aria-label="Video position"]')!
  for (let i = 0; i < 3; i++) slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
  await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('Frame 3'))
  expect(request.mock.calls.map(([, options]) => options.frame)).toEqual(['0s', '0.3s'])
  expect(slider.getAttribute('aria-valuenow')).toBe('0.3')
  expect(player.currentTime).toBeCloseTo(nativeSeek ? 0.3 : 0)
  if (pause) root.querySelector<HTMLButtonElement>('[aria-label="Pause video"]')!.click()
  end = 1
  player.dispatchEvent(new Event('canplay'))
  expect(player.currentTime).toBeCloseTo(0.3)
  seeking = false
  player.dispatchEvent(new Event('seeked'))
  expect(play).toHaveBeenCalledTimes(pause ? 1 : 2)
  expect(load).toHaveBeenCalledOnce()
})

it('steps a picked file by its frame rate when the engine offers no frame pictures', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const request = vi.fn(async (): Promise<RenditionResult> => ({ available: false, status: 406, reason: 'unadvertised-rendition', error: 'none' }))
  const root = document.createElement('div')
  document.body.append(root)
  disposers.push(render(() => <VideoPreview media={{ kind: 'video', src: 'blob:picked', mime: 'video/mp4', videoInspection: {
    fps: 24, duration: 2, frameCount: 48, frameCountKind: 'exact', index: 0, count: 1, canSelectFrame: false,
    request, select: async () => { throw new Error('No second video') },
  } } as VideoNodePreview} preferences={{ autoplay: false, muted: true, loop: false }} />, root))
  const video = root.querySelector('video')!
  const timing = root.querySelector('[data-testid="video-timing"]')!
  const step = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
  expect(step('Previous frame')!.disabled).toBe(true)
  expect(timing.textContent).toBe('0:00.0 / 0:02.0')
  step('Next frame')!.click()
  step('Next frame')!.click()
  expect(timing.textContent).toBe('Frame \u22483 / 48')
  expect(root.textContent).toContain('0:00.083 / 0:02.0')
  expect(step('Previous frame')!.disabled).toBe(false)
  expect(video.currentTime).toBeCloseTo(2.5 / 24, 6)
  video.currentTime = 47.5 / 24
  root.querySelector<HTMLElement>('[role="slider"][aria-label="Video position"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
  expect(timing.textContent).toBe('Frame \u224848 / 48')
  expect(step('Next frame')!.disabled).toBe(true)
  expect(step('Previous frame')!.disabled).toBe(false)
  expect(request).not.toHaveBeenCalled()
})

it('preserves pending and displayed indexed frames across equivalent media and autoplay refreshes', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const frame = deferred<RenditionResult>()
  const inspection: VideoInspection = {
    index: 0, count: 1, canSelectFrame: true, frameCount: 24, frameCountKind: 'exact',
    request: () => frame.promise,
    select: async () => { throw new Error('No second video') },
  }
  const [media, setMedia] = createSignal<VideoNodePreview>({ kind: 'video', src: 'blob:initial', mime: 'video/mp4', videoInspection: inspection })
  const [preferences, setPreferences] = createSignal({ autoplay: true, muted: true, loop: true })
  const root = document.createElement('div')
  document.body.append(root)
  disposers.push(render(() => <VideoPreview media={media()} preferences={preferences()} />, root))
  const next = root.querySelector<HTMLButtonElement>('[aria-label="Next frame"]')!
  await vi.waitFor(() => expect(next.disabled).toBe(false))
  next.click()
  setMedia({ ...media() })
  setPreferences({ ...preferences() })
  frame.resolve({ available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'frame', kind: 'frame', frameIndex: 0, frameTime: 0 })
  await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('Frame 1 / 24'))
  setMedia({ ...media() })
  setPreferences({ ...preferences() })
  expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('Frame 1 / 24')
  expect(root.querySelector('.video-preview-frame')).not.toBeNull()
  setPreferences({ ...preferences(), autoplay: false })
  setPreferences({ ...preferences(), autoplay: true })
  expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('0:00 / 0:00')
  expect(root.querySelector('.video-preview-frame')).toBeNull()
  next.click()
  await vi.waitFor(() => expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('Frame 1 / 24'))
  setMedia({ ...media(), src: 'blob:replacement' })
  expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('0:00 / 0:00')
  expect(root.querySelector('.video-preview-frame')).toBeNull()
})

it.each(['video', 'frame'] as const)('downloads the whole file while showing a %s through Desktop rather than a browser anchor', async (kind) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:indexed-frame')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const fetchBytes = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([0, 255, 13, 128])))
  const browserDownload = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const saveFile = vi.fn(async (_bytes: Uint8Array, _name: string) => ({ status: 'closed' as const }))
  const previous = window.dinksterDesktop
  window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: true }), chooseDirectory: async () => undefined, saveFile }
  const inspection: VideoInspection = {
    index: 0, count: 1, canSelectFrame: true,
    request: async () => ({ available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'frame', kind: 'frame', frameIndex: 0, frameTime: 0 }),
    select: async () => { throw new Error('No second video') },
  }
  const root = document.createElement('div')
  document.body.append(root)
  const media: VideoNodePreview = { kind: 'video', src: 'blob:video', mime: 'video/mp4', videoInspection: inspection,
    download: { src: 'blob:original', name: 'original.mp4' } }
  // Stepping changes the selected frame, never the whole-file download.
  const [download, setDownload] = createSignal<NonNullable<VideoNodePreview['download']>>()
  const dispose = render(() => <>
    <VideoPreview media={media} preferences={{ autoplay: false, muted: true, loop: true }} onDownload={setDownload} />
    {download() && <PreviewDownload testId="heading-download" download={download()!} label="Download" />}
  </>, root)
  disposers.push(dispose)
  try {
    if (kind === 'frame') {
      root.querySelector<HTMLButtonElement>('[aria-label="Next frame"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('.video-preview-frame')).not.toBeNull())
    }
    const link = root.querySelector<HTMLAnchorElement>('[data-testid="heading-download"]')!
    expect(link.href).toBe('blob:original')
    expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false)
    await vi.waitFor(() => expect(saveFile).toHaveBeenCalledOnce())
    expect(Array.from(saveFile.mock.calls[0]![0])).toEqual([0, 255, 13, 128])
    expect(saveFile.mock.calls[0]![1]).toBe('original.mp4')
    expect(fetchBytes.mock.calls[0]![0]).toBe('blob:original')
    expect(browserDownload).not.toHaveBeenCalled()
    expect(root.querySelector('[role="alert"]')).toBeNull()
  } finally {
    if (previous) window.dinksterDesktop = previous
    else delete window.dinksterDesktop
  }
})

it.each(['success', 'refusal'] as const)('keeps old thumbnail %s bound to the previous selection', async (outcome) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:new-video').mockReturnValue('blob:new-thumbs')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const selected = deferred<Awaited<ReturnType<VideoInspection['select']>>>()
  const oldThumbs = deferred<RenditionResult>()
  const request = vi.fn<VideoInspection['request']>(() => oldThumbs.promise)
  const initial: VideoInspection = { index: 0, count: 2, canSelectFrame: false, thumbnailCount: 2, request, select: () => selected.promise }
  const nextRequest = vi.fn<VideoInspection['request']>(async () => ({ available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'new', kind: 'thumbs' }))
  const next: VideoInspection = { ...initial, index: 1, thumbnailCount: 5, request: nextRequest }
  const { root, setMedia } = mount(initial)
  const controls = root.querySelector('[role="group"]')!
  controls.dispatchEvent(new Event('pointerenter'))
  expect(request).toHaveBeenCalledOnce()
  root.querySelector<HTMLButtonElement>('[aria-label="Next video"]')!.click()
  controls.dispatchEvent(new Event('pointerenter'))
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]![1].signal?.aborted).toBe(true)
  selected.resolve({ bytes: new ArrayBuffer(1), mime: 'video/mp4', node: 'n', output: 'second', inspection: next })
  await vi.waitFor(() => expect(root.querySelector('.video-preview-navigation')?.textContent).toContain('2 / 2'))
  setMedia({ kind: 'video', src: 'blob:initial', mime: 'video/mp4', videoInspection: { ...initial, fps: 30 } })
  expect(root.querySelector('.video-preview-navigation')?.textContent).toContain('2 / 2')
  expect(root.querySelector('video')?.getAttribute('src')).toBe('blob:new-video')
  oldThumbs.resolve(outcome === 'success'
    ? { available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'old', kind: 'thumbs', colorTransform: 'old color' }
    : { available: false, status: 406, reason: 'unavailable-rendition', error: 'old refusal' })
  await oldThumbs.promise
  expect(root.querySelector('.video-preview-thumbs img')).toBeNull()
  expect(root.textContent).not.toContain('old color')
  expect(root.textContent).not.toContain('old refusal')
  controls.dispatchEvent(new Event('pointerenter'))
  await vi.waitFor(() => expect(root.querySelector('.video-preview-thumbs img')?.getAttribute('src')).toBe('blob:new-thumbs'))
  expect(root.querySelector('.video-preview-thumbs img')?.getAttribute('alt')).toBe('5 video timeline thumbnails')
})

it.each(['disposal', 'replacement'] as const)('cancels output selection on %s before another rendition starts', async (action) => {
  const peekGate = deferred<void>()
  const peekReleased = deferred<void>()
  let hold = false
  let selectionSignal: AbortSignal | null | undefined
  const requests: URL[] = []
  const values = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (input, options) => {
    const url = new URL(String(input))
    requests.push(url)
    if (hold && url.searchParams.get('outputId') === 'second' && !url.searchParams.has('rendition')) {
      selectionSignal = options?.signal
      await peekGate.promise
      peekReleased.resolve()
    }
    if (url.searchParams.has('rendition')) return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } })
    return new Response(JSON.stringify({ available: true, descriptor: { typeId: 'VIDEO', fingerprint: 'video' }, renditions: [{ kind: 'poster', mime: 'image/png' }] }))
  } })
  const candidates = [{ node: 'n', output: 'first', mediaKind: 'video' }, { node: 'n', output: 'second', mediaKind: 'video' }] as const
  const initial = await fetchPeekRendition(values, 'job', candidates)
  const inspection = (await videoInspectionFor(initial, values, candidates))!
  const selected = vi.spyOn(inspection, 'select')
  const { root, dispose, setMedia } = mount(inspection)
  hold = true
  root.querySelector<HTMLButtonElement>('[aria-label="Next video"]')!.click()
  if (action === 'disposal') dispose()
  else setMedia({ kind: 'video', src: 'blob:replacement', mime: 'image/png' })
  expect(selectionSignal?.aborted).toBe(true)
  const requestCount = requests.length
  peekGate.resolve()
  await peekReleased.promise
  await expect(selected.mock.results[0]!.value).rejects.toThrow()
  expect(requests.slice(requestCount)).toEqual([])
  expect(root.textContent).not.toContain('Video 2 unavailable')
})

it('keeps the poster warning until local playback starts and reports the next failed step', async () => {
  const inspection = fileVideoInspection({ fps: 10, frames: 20, duration: 2 }, {
    url: '/edited.mp4', fetch: async () => new Response(null, { status: 422 }),
  })!
  const { root, setMedia } = mount(inspection)
  const window = { offset: 0, duration: 2, sourceDuration: 2, width: 64, height: 32, box: { x: 0, y: 0, width: 64, height: 32 } }
  const load = async () => ({ src: '/original.mp4', mime: 'video/mp4', dispose() {} })
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLVideoElement) {
    if (!this.getAttribute('src')) return
    Object.defineProperties(this, { duration: { value: 2 }, videoWidth: { value: 64 }, videoHeight: { value: 32 } })
    this.dispatchEvent(new Event('loadedmetadata'))
  })
  const starting = deferred<HTMLMediaElement>()
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) { starting.resolve(this) })
  setMedia({ kind: 'video', src: 'edited', videoInspection: inspection, videoSource: {
    edited: true, load, fallback: load, local: { window, original: { load, fallback: load } },
  } })
  const warning = () => root.querySelector('[role="alert"]')?.textContent
  await vi.waitFor(() => expect(warning()).toBe('This frame could not be shown.'))
  root.querySelector<HTMLButtonElement>('[aria-label="Play video"]')!.click()
  const video = await starting.promise
  expect(warning()).toBe('This frame could not be shown.')
  video.dispatchEvent(new Event('play'))
  expect(warning()).toBeUndefined()
  root.querySelector<HTMLButtonElement>('[aria-label="Next frame"]')!.click()
  await vi.waitFor(() => expect(warning()).toBe('This frame could not be shown.'))
})

it('keeps failures scoped to the unusable video or frame and reports editor playback failure once', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('Blocked', 'NotAllowedError'))
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const inspection: VideoInspection = {
    index: 0, count: 2, duration: 1, canSelectFrame: true, thumbnailCount: 4,
    request: async () => ({ available: false, status: 406, reason: 'unavailable-rendition', error: 'Internal decoder detail' }),
    select: async () => { throw new Error('Internal selection detail') },
  }
  const { root, setMedia } = mount(inspection)
  const button = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  button('Play video').click()
  await Promise.resolve()
  expect(root.querySelector('[role="alert"]')).toBeNull()
  root.querySelector('[role="group"]')!.dispatchEvent(new Event('pointerenter'))
  await Promise.resolve()
  expect(root.querySelector('[role="alert"]')).toBeNull()
  button('Next frame').click()
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('This frame could not be shown.'))
  expect(root.querySelector('[role="alert"] svg')).not.toBeNull()
  expect(button('Play video').disabled).toBe(false)
  expect(root.querySelector('[data-testid="video-timing"]')).not.toBeNull()
  button('Next video').click()
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('Video 2 could not be loaded.'))
  expect(button('Next video').disabled).toBe(false)
  root.querySelector('video')!.dispatchEvent(new Event('error'))
  expect(root.querySelector('.dinkster-message')?.textContent).toBe('This video could not be played.')
  expect(root.querySelector('.video-preview-picture, .video-preview-controls, [data-testid="video-timing"]')).toBeNull()
  expect(root.textContent).not.toMatch(/decoder|selection detail|Autoplay was blocked/)
  setMedia({ kind: 'video', src: 'blob:recovered', mime: 'video/mp4', videoInspection: inspection })
  expect(root.querySelector('[role="alert"]')).toBeNull()
  expect(button('Play video').disabled).toBe(false)
  setMedia({ kind: 'video', src: 'blob:poster', mime: 'image/png', videoInspection: inspection })
  expect(root.querySelector('.dinkster-message')?.textContent).toBe('This video could not be played.')
  expect(root.querySelector('.video-preview-controls')).toBeNull()

  const appView = document.createElement('div')
  document.body.append(appView)
  const [revision, setRevision] = createSignal(0)
  const loader = createPreviewLoader({
    assetUrlForExecution: () => '', assetUrlForInput: () => undefined,
    onDecoded: () => setRevision((value) => value + 1),
  })
  const source = { key: 'asset:video', load: async (): Promise<VideoNodePreview> => ({ kind: 'video', src: 'blob:app-video', mime: 'video/mp4' }) }
  disposers.push(loader.dispose)
  disposers.push(render(() => <AppPreviewSurface ariaLabelledBy="video-title" loader={loader} surface={(() => {
    revision()
    const preview = loader.resolve(source)
    return { source, ...(preview === undefined ? {} : { preview }) }
  })()} />, appView))
  await vi.waitFor(() => expect(appView.querySelector('video')).not.toBeNull())
  appView.querySelector('video')!.dispatchEvent(new Event('error'))
  expect(appView.querySelector('.dinkster-message')?.textContent).toBe('This video could not be played.')
  expect(appView.querySelector('.video-preview-controls')).toBeNull()

})

it('advances a held target past a blocked read, clamps and reverses without fetching skipped frames', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const slow = deferred<void>()
  const request = vi.fn<VideoInspection['request']>(async (_kind, options) => {
    const index = Math.max(0, Math.min(4, (typeof options.frame === 'number' ? options.frame : 0) + (options.offset ?? 0)))
    if (index === 1) await slow.promise
    return { available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'frame', kind: 'frame', frameIndex: index, frameTime: index / 24 }
  })
  const { root } = mount({ index: 0, count: 1, canSelectFrame: true, frameCount: 5, frameCountKind: 'exact', duration: 2, request,
    select: async () => { throw new Error('No second video') } })
  const button = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  expect(root.querySelector<HTMLButtonElement>('[aria-label="Previous frame"]')!.disabled).toBe(true)
  expect(root.querySelector('[data-testid="video-timing"]')?.textContent).toBe('0:00.0 / 0:02.0')
  const timing = () => root.querySelector('[data-testid="video-timing"]')?.textContent
  vi.useFakeTimers()
  try {
    button('Next frame').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(timing()).toBe('0:00.000 / 0:02.0')
    expect(root.textContent).toContain('Stepping...')
    await vi.advanceTimersByTimeAsync(640)
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
    expect(timing()).toBe('0:00.000 / 0:02.0')
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]![1].signal?.aborted).toBe(false)
    button('Previous frame').click()
    slow.resolve()
    await vi.advanceTimersByTimeAsync(300)
    expect(timing()).toBe('Frame 4 / 5')
    expect(request.mock.calls.map(([, options]) => [options.frame, options.offset])).toEqual([['0s', 1], [1, 2]])
  } finally { vi.useRealTimers() }
})

it('paints slow samples during a sustained hold and settles on the reversed target', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const painted: number[] = []
  let decoded = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { painted.push(decoded); return `blob:${decoded}` })
  const request = vi.fn<VideoInspection['request']>(async (_, { frame, offset = 0 }) => {
    await new Promise((resolve) => setTimeout(resolve, 900))
    decoded = Math.max(0, Math.min(215, (typeof frame === 'number' ? frame : 0) + offset))
    return { available: true, bytes: new ArrayBuffer(1), mime: 'image/png', fingerprint: 'frame', kind: 'frame', frameIndex: decoded, frameTime: decoded / 24 }
  })
  const { root } = mount({ index: 0, count: 1, canSelectFrame: true, frameCount: 216, frameCountKind: 'exact', duration: 9, request,
    select: async () => { throw new Error('No second video') } })
  const press = (label: string) => root.querySelector(`[aria-label="${label}"]`)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  const release = () => document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
  const timing = () => root.querySelector('[data-testid="video-timing"]')!.textContent!
  vi.useFakeTimers()
  try {
    press('Next frame')
    await vi.advanceTimersByTimeAsync(4000)
    release()
    expect(painted.length).toBeGreaterThanOrEqual(3)
    const forward = painted.at(-1)!
    expect(timing()).toBe(`Frame ${forward + 1} / 216`)
    expect(root.textContent).toContain('Stepping...')
    const beforeReverse = painted.length
    await vi.advanceTimersByTimeAsync(130)
    press('Previous frame')
    expect(timing()).toBe(`Frame ${forward + 1} / 216`)
    await vi.advanceTimersByTimeAsync(2500)
    release()
    expect(painted.length - beforeReverse).toBeGreaterThanOrEqual(2)
    expect(painted.at(-1)!).toBeLessThan(painted.at(-2)!)
    await vi.advanceTimersByTimeAsync(2000)
    expect(timing()).toBe(`Frame ${painted.at(-1)! + 1} / 216`)
    expect(painted.at(-1)!).toBeLessThan(forward)
    expect(root.textContent).not.toContain('Stepping...')
    expect(request.mock.calls.length).toBeLessThanOrEqual(12)
  } finally { vi.useRealTimers() }
})
