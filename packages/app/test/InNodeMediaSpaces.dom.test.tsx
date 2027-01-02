import { CanvasRegions } from '@dinkster/ui'
import { createRoot, createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { createMountedOverlayKeys } from '../src/InNodeEditorSpaces.js'
import { AudioTrimSpace } from '../src/AudioTrimSpace.js'
import { CropSpace, TrimSpace, type MediaPictureSource } from '../src/InNodeMediaSpaces.js'
import { ShapeSpace } from '../src/InNodeShapeSpace.js'
import { createVideoTransport, fileVideoInspection } from '../src/video-preview.js'

let dispose: (() => void) | undefined
afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.restoreAllMocks() })
const source: MediaPictureSource = { src: '/chosen.png', video: false,
  media: { width: 800, height: 400, box: { x: 0, y: 0, width: 800, height: 400 }, fps: 24, frames: undefined },
  duration: 6, count: 144, sourceFps: 24 }
const root = () => { const element = document.createElement('div'); document.body.append(element); return element }
const drag = (element: Element, handle: string, from: [number, number], to: [number, number], held?: () => void, cancelled = false) => {
  const svg = element.querySelector(handle)!.closest('svg')!
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
  svg.setPointerCapture = () => {}
  element.querySelector(handle)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: from[0], clientY: from[1] }))
  svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: to[0], clientY: to[1] }))
  held?.()
  svg.dispatchEvent(new PointerEvent(cancelled ? 'pointercancel' : 'pointerup', { bubbles: true, pointerId: 1 }))
}

it('edits the incoming audio in frames without turning zero into the remaining sound or losing a relative start', async () => {
  const element = root()
  const [fields, setFields] = createSignal<Record<string, number>>({ start_frame: -20, frame_count: 0, fps: 10 })
  const audio = { identity: 'source', canScrub: true, meta: { duration: 6 },
    load: async (start: number) => ({ start, duration: 2, window: new ArrayBuffer(16), diagnostics: [] }) }
  dispose = render(() => <AudioTrimSpace media={{ kind: 'audio', audio }} navigation={false}
    field={key => fields()[key]} choice={() => 'frames'} fixed={() => false}
    commit={values => { setFields(previous => ({ ...previous, ...values })) }} />, element)
  await Promise.resolve()
  const edge = (handle: string) => element.querySelector(`[data-handle="${handle}"]`)!.getAttribute('aria-valuenow')
  expect([edge('start'), edge('end')]).toEqual(['40', '40'])
  expect(element.querySelector('button[aria-label="Play audio"]')?.hasAttribute('disabled')).toBe(true)
  drag(element, '[data-handle="end"]', [667, 0], [867, 0])
  expect(fields()).toEqual({ start_frame: -20, frame_count: 12, fps: 10 })
  drag(element, '[data-handle="move"]', [800, 0], [700, 0])
  expect(fields()).toEqual({ start_frame: -26, frame_count: 12, fps: 10 })
  drag(element, '[data-handle="end"]', [767, 0], [400, 0])
  expect(fields().frame_count).toBe(0)
})

it('reuses a picture across a wide reversal but releases it at rest or during a prolonged pan', () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  try {
    createRoot(stop => {
      dispose = stop
      const [visible, show] = createSignal(['video', 'trim'])
      const [lastPan, pan] = createSignal(performance.now())
      const mounted = createMountedOverlayKeys(visible, () => true, 1, lastPan)
      show([])
      for (let step = 1; step <= 4; step++) {
        vi.advanceTimersByTime(1000)
        pan(performance.now())
        expect(mounted()).toEqual(['video'])
      }
      vi.advanceTimersByTime(1000)
      expect(mounted()).toEqual([])
      show(['trim'])
      show([])
      vi.advanceTimersByTime(1500)
      pan(performance.now())
      vi.advanceTimersByTime(1000)
      expect(mounted()).toEqual(['trim'])
      vi.advanceTimersByTime(1000)
      expect(mounted()).toEqual([])
    })
  } finally { vi.useRealTimers() }
})

it.each(['rectangle', 'edges'])('keeps the free crop axis editable with a wired %s input', mode => {
  const element = root(), commit = vi.fn(), refuse = vi.fn()
  const values: Record<string, number> = { x: 10, y: 20, width: 300, height: 200, left: 10, top: 20, right: 490, bottom: 180, multiple_of: 1 }
  const wired = mode === 'rectangle' ? 'x' : 'left'
  dispose = render(() => <CropSpace source={source} field={part => values[part]} choice={() => mode}
    fixed={part => part === wired} wireHint={part => part === wired ? wired : undefined} refuse={refuse} commit={commit} />, element)
  drag(element, '[data-edge="w"]', [10, 50], [100, 50])
  expect(refuse).toHaveBeenCalledWith(wired)
  drag(element, '[data-edge="move"]', [100, 100], [200, 100])
  expect(commit).not.toHaveBeenCalled()
  drag(element, '[data-edge="nw"]', [10, 25], [110, 75])
  expect(commit).toHaveBeenCalledWith(mode === 'rectangle' ? { y: 60, height: 160 } : { top: 60, bottom: 180 })
})

it.each([[-1, 1], [0.75, 0.75]] as const)('clips an overrun without moving the start at %s seconds', (start, resolved) => {
  const element = root(), commit = vi.fn()
  const video = { ...source, duration: 2, count: 8, sourceFps: 4, media: { ...source.media, fps: 4 } }
  dispose = render(() => <TrimSpace source={video} choice={() => 'time'} fixed={() => false}
    field={part => part === 'start_time' ? start : 1.5} commit={commit} />, element)
  expect(element.querySelector('[data-handle="start"]')?.getAttribute('aria-valuenow')).toBe(String(resolved))
  expect(element.querySelector('[data-handle="end"]')?.getAttribute('aria-valuenow')).toBe('2')
  expect(commit).not.toHaveBeenCalled()
  drag(element, '[data-handle="end"]', [1000, 0], [750, 0])
  expect(commit).toHaveBeenCalledWith({ start_time: start, duration: 1.5 - resolved })
})

it('labels a through-end cut from the current source without writing the resolved span', () => {
  const element = root(), commit = vi.fn(), preview = vi.fn()
  const [picture, change] = createSignal<MediaPictureSource>()
  const [unit, select] = createSignal('time')
  const [duration, set] = createSignal(0)
  dispose = render(() => <TrimSpace videoEdits singleRange source={picture()} choice={unit} fixed={() => false}
    field={part => ({ start_time: 1.25, duration: duration(), start_frame: 7, frame_count: 0, last_duration: 9 })[part]}
    preview={preview} commit={commit} />, element)
  expect(preview).toHaveBeenLastCalledWith(undefined, { part: 'duration', text: 'To End' })
  change(source)
  expect(preview).toHaveBeenLastCalledWith(undefined, { part: 'duration', text: '4.75 s (To End)' })
  change({ ...source, duration: 3, count: 72 })
  expect(preview).toHaveBeenLastCalledWith(undefined, { part: 'duration', text: '1.75 s (To End)' })
  set(1.75)
  expect(preview).toHaveBeenLastCalledWith(undefined)
  select('frames')
  expect(preview).toHaveBeenLastCalledWith(undefined, { part: 'frame_count', text: '65 (To End)' })
  expect(commit).not.toHaveBeenCalled()
})

it('moves a relative start without overwriting a wired follow-end duration', async () => {
  const element = root(), commit = vi.fn(), preview = vi.fn()
  const [duration, resize] = createSignal(6)
  const [offset, save] = createSignal(-2)
  dispose = render(() => <TrimSpace source={{ ...source, duration: duration() }} choice={() => 'time'}
    field={part => part === 'start_time' ? offset() : 0} fixed={part => part === 'duration'}
    preview={preview} wireHint={part => part === 'duration' ? 'duration' : undefined}
    commit={values => { commit(values); save(values.start_time!) }} />, element)
  drag(element, '[data-handle="start"]', [667, 0], [833, 0])
  expect(commit).toHaveBeenCalledWith({ start_time: -1 })
  await Promise.resolve()
  resize(10)
  expect(preview).toHaveBeenLastCalledWith(undefined, { part: 'duration', text: '1 s (To End)' })
  expect(element.querySelector('[data-handle="start"]')?.getAttribute('aria-valuenow')).toBe('9')
  expect(element.querySelector('[data-handle="end"]')?.getAttribute('aria-valuenow')).toBe('10')
})

it('shows only the empty picture message when a crop has no source, even with stored dimensions', () => {
  for (const stored of [{}, { last_width: 320 }, { last_height: 192 }, { last_width: 320, last_height: 192 }]) {
    const element = root()
    const values: Record<string, number> = { left: 17, top: 23, right: 202, bottom: 91, multiple_of: 1, ...stored }
    const stop = render(() => <CropSpace source={undefined} field={(part) => values[part]}
      choice={() => 'edges'} fixed={() => false} commit={() => {}} />, element)
    expect(element.textContent).toContain('No picture chosen yet')
    expect(element.textContent).not.toContain('Not known before a run')
    expect(element.textContent).not.toMatch(/\d+ x \d+/)
    stop()
  }
})

it('retains derived pictures across unanswered frame reads and clears a genuine refusal after recovery', async () => {
  const streams: HTMLMediaElement[] = []
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (!this.getAttribute('src')) return
    streams.push(this)
  })
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
  const refreshes = new Set<() => void>()
  let status = 200
  const inspection = fileVideoInspection({ fps: 24, frames: 144, duration: 6 }, {
    url: '/source/video?edits=[]',
    onRefresh: (listener) => { refreshes.add(listener); return () => { refreshes.delete(listener) } },
    fetch: async (url) => {
      const params = new URL(url, 'http://engine').searchParams
      const frame = params.get('frame')!
      const index = Math.max(0, Math.min(143, (frame.endsWith('s') ? Math.floor(Number(frame.slice(0, -1)) * 24) : Number(frame)) + Number(params.get('offset') ?? 0)))
      const response = status === 200 ? new Response(new Uint8Array([1]), { headers: {
        'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': String(index), 'X-Dinkster-Frame-Time': String(index / 24),
      } }) : new Response(JSON.stringify({ error: status === 502 ? 'engine-unreachable' : 'asset-not-found' }), { status })
      return response
    },
  })!
  const video = { ...source, src: '/source.mp4', video: true, inspection }
  const [start, setStart] = createSignal(0)
  const element = root()
  dispose = render(() => <>
    <TrimSpace source={video} field={(part) => part === 'start_time' ? start() : 0}
      choice={() => 'time'} fixed={() => false} commit={() => {}} />
    <CropSpace source={video} field={(part) => part === 'multiple_of' ? 1 : 0}
      choice={() => 'edges'} fixed={() => false} commit={() => {}} />
  </>, element)
  await vi.waitFor(() => expect(element.textContent).toContain('Keeps 0:00 to 0:06, 144 frames'))
  const slider = element.querySelector('[aria-label="Video position"]')!
  const disabled = () => slider.getAttribute('aria-disabled') === 'true'
  await vi.waitFor(() => expect(disabled()).toBe(false))
  // Paused inspection must not depend on either native stream having opened.
  const next = element.querySelectorAll<HTMLButtonElement>('[aria-label="Next frame"]')
  expect(next.length).toBe(2)
  for (const button of next) button.click()
  await vi.waitFor(() => expect(element.textContent?.match(/Frame 2 /g)).toHaveLength(2))
  for (const stream of streams) {
    Object.defineProperties(stream, {
      duration: { configurable: true, value: 6 }, readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 800 }, videoHeight: { configurable: true, value: 400 },
    })
    stream.dispatchEvent(new Event('loadedmetadata'))
    stream.dispatchEvent(new Event('loadeddata'))
  }
  expect(element.textContent?.match(/Frame 2 /g)).toHaveLength(2)
  status = 502
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
  expect(disabled()).toBe(false)
  expect(element.textContent).toContain('Loading video...')
  await vi.waitFor(() => expect(element.textContent).not.toContain('Loading video...'))
  await vi.waitFor(() => expect({ disabled: disabled(), unavailable: element.textContent!.includes('Picture unavailable') })
    .toEqual({ disabled: false, unavailable: false }))
  status = 200
  for (const refresh of refreshes) refresh()
  await vi.waitFor(() => expect(element.textContent).toContain('Frame 144'))
  expect(element.textContent).not.toContain('Picture unavailable')
  status = 404
  setStart(2)
  await vi.waitFor(() => expect(element.textContent).toContain('Picture unavailable'))
  status = 200
  for (const refresh of refreshes) refresh()
  await vi.waitFor(() => expect(element.textContent).not.toContain('Picture unavailable'))
  expect(element.textContent).toContain('Keeps 0:02 to 0:06, 96 frames')
})

it('previews crop numbers during a drag and holds the released box until acceptance', async () => {
  const [values, setValues] = createSignal<Record<string, number | string>>({ left: 10, top: 20, right: 30, bottom: 10, multiple_of: 1, unit: 'percent' })
  let written: unknown
  let preview: unknown
  let commits = 0
  let accept!: () => void
  const element = root()
  dispose = render(() => <CropSpace source={source} field={(part) => values()[part]}
    choice={() => 'edges'} fixed={() => false} preview={(value) => { preview = value }}
    commit={(value) => new Promise<void>((resolve) => {
      written = value; commits++
      accept = () => { setValues({ ...values(), ...value }); resolve() }
    })} />, element)
  expect(written).toBeUndefined()
  expect(element.textContent).toContain('keeps 480 x 280')
  const held = () => {
    expect(preview).toEqual({ left: 10, top: 20, right: 14.7, bottom: 29.8 })
    expect(element.textContent).toContain('keeps 602 x 201')
    expect(written).toBeUndefined()
  }
  drag(element, '[data-edge="se"]', [700, 450], [853, 351], held, true)
  expect(preview).toBeUndefined()
  expect(element.textContent).toContain('keeps 480 x 280')
  expect(commits).toBe(0)
  drag(element, '[data-edge="se"]', [700, 450], [853, 351], held)
  expect(written).toEqual({ left: 10, top: 20, right: 14.7, bottom: 29.8 })
  expect(element.textContent).toContain('keeps 602 x 201')
  expect(commits).toBe(1)
  accept()
  await Promise.resolve()
  expect(preview).toBeUndefined()
  expect(element.textContent).toContain('keeps 602 x 201')
})

it('edits the cut and crop independently on the same source picture', () => {
  const [trim, setTrim] = createSignal(false)
  const [crop, setCrop] = createSignal(false)
  const values: Record<string, number> = { start_time: 0.5, duration: 2, left: 0, top: 0, right: 0, bottom: 0, multiple_of: 1 }
  const writes: unknown[] = []
  const element = root()
  dispose = render(() => <TrimSpace videoEdits source={source} field={part => values[part]}
    choice={id => ({ unit: 'time', set_by: 'edges', trim: trim() ? 'on' : 'off', crop: crop() ? 'on' : 'off' })[id]}
    fixed={() => false} commit={value => { writes.push(value) }} />, element)
  const end = '[data-handle="end"]', corner = '[data-edge="se"]'
  expect(element.querySelector(`${end}, ${corner}`)).toBeNull()
  setCrop(true)
  setTrim(true)
  drag(element, corner, [1000, 500], [750, 300])
  drag(element, end, [417, 10], [750, 10])
  expect(writes).toEqual([{ left: 0, top: 0, right: 200, bottom: 160 }, { start_time: 0.5, duration: 4 }])
  setTrim(false)
  expect(element.querySelector(end)).toBeNull()
  expect(element.querySelector(corner)).not.toBeNull()
  setCrop(false)
  expect(element.querySelector(corner)).toBeNull()
})

it('writes the visible trim duration even when the end reaches the source end', () => {
  const values = { start_time: 0.5, duration: 2 }
  const video = { ...source, sourceFps: 100, media: { ...source.media, fps: 100 } }
  let written: unknown
  let preview: unknown
  const element = root()
  dispose = render(() => <TrimSpace source={video} field={(part) => part === 'last_duration' ? 6 : values[part as keyof typeof values]}
    choice={() => 'time'} fixed={() => false} preview={(value) => { preview = value }} commit={(value) => { written = value }} />, element)
  drag(element, '[data-handle="seek"]', [0, 10], [300, 10])
  expect(written).toBeUndefined()
  expect(preview).toBeUndefined()
  drag(element, '[data-handle="end"]', [417, 10], [750, 10], () => {
    expect(preview).toEqual({ start_time: 0.5, duration: 4 })
    expect(written).toBeUndefined()
  })
  expect(written).toEqual({ start_time: 0.5, duration: 4 })
  drag(element, '[data-handle="end"]', [417, 10], [1000, 10])
  expect(written).toEqual({ start_time: 0.5, duration: 5.5 })
  drag(element, '[data-handle="start"]', [83, 10], [58.3333333333, 10], () => {
    expect(preview).toEqual({ start_time: 0.35, duration: 5.65 })
  })
  expect(written).toEqual({ start_time: 0.35, duration: 5.65 })
})

it.each(['start', 'end'])('preserves the opposite fractional time when dragging the %s grip', handle => {
  const element = root()
  const video = { ...source, duration: 1500, media: { ...source.media, fps: 30 } }
  const commit = vi.fn()
  dispose = render(() => <TrimSpace source={video} choice={() => 'time'} fixed={() => false}
    field={part => part === 'start_time' ? 750.034 : 10} commit={commit} />, element)
  drag(element, `[data-handle="${handle}"]`, [500, 10], [handle === 'start' ? 502 : 498, 10])
  const { start_time, duration } = commit.mock.calls[0]![0]
  expect(start_time).toBe(handle === 'start' ? 753.03 : 750.034)
  expect(start_time + duration).toBe(handle === 'start' ? 760.034 : 757.03)
})

it('keeps the right grip on the source boundary while moving a time cut', () => {
  const element = root()
  dispose = render(() => <TrimSpace source={{ ...source, duration: 6.007 }} choice={() => 'time'}
    field={part => part === 'duration' ? 2 : 0} fixed={() => false} commit={() => {}} />, element)
  drag(element, '[data-handle="move"]', [100, 10], [1100, 10], () => {
    expect(element.querySelector('[data-handle="end"]')?.getAttribute('aria-valuenow')).toBe('6.007')
  })
})

it('resizes the visible window without editing and preserves both edges across unit changes', () => {
  const element = root()
  const [unit, setUnit] = createSignal('time')
  const commit = vi.fn()
  dispose = render(() => <TrimSpace source={source} choice={unit} field={() => 0} fixed={() => false} commit={commit} />, element)
  const edge = (side: string) => Number(element.querySelector(`[data-edge="${side}"]`)!.getAttribute('aria-valuenow'))
  drag(element, '[data-edge="start"]', [-5, 8], [245, 8])
  expect(edge('end')).toBe(6)
  drag(element, '[data-edge="end"]', [1005, 8], [630, 8])
  for (const [mode, start, end] of [['time', 1.5, 3.75], ['frames', 36, 90], ['time', 1.5, 3.75]] as const) {
    setUnit(mode)
    expect(edge('start')).toBeCloseTo(start)
    expect(edge('end')).toBeCloseTo(end)
  }
  expect(commit).not.toHaveBeenCalled()
})

it.each([false, true])('previews outward trim edges and restores bounds on cancellation (single range: %s)', async singleRange => {
  let native!: HTMLMediaElement
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (!this.getAttribute('src')) return
    native = this
    Object.defineProperties(this, {
      duration: { configurable: true, value: 2 }, readyState: { configurable: true, value: 2 },
    })
    this.dispatchEvent(new Event('loadedmetadata'))
  })
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
  let reads = 0, commits = 0
  const inspection = fileVideoInspection({ fps: 24, frames: 48, duration: 2 }, {
    url: '/source/video', fetch: async (url) => {
      reads++
      const params = new URL(url, 'http://engine').searchParams
      const selector = params.get('frame')!
      const index = Math.max(0, Math.min(47, (selector.endsWith('s') ? Math.floor(parseFloat(selector) * 24) : Number(selector)) + Number(params.get('offset') ?? 0)))
      return new Response(new Uint8Array([index]), { headers: {
        'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': String(index), 'X-Dinkster-Frame-Time': String(index / 24),
      } })
    },
  })!
  const element = root()
  const [unit, setUnit] = createSignal('time')
  const [fields, setFields] = createSignal<Record<string, number>>({ start_time: 0.25, duration: 1.25 })
  let settle!: () => void
  dispose = render(() => <TrimSpace source={{ ...source, video: true, src: '/source.mp4', duration: 2, count: 48, inspection }}
    singleRange={singleRange} settleUnit={() => new Promise<void>(resolve => { settle = resolve })}
    field={part => fields()[part]} choice={unit} fixed={() => false}
    commit={() => { commits++ }} />, element)
  expect(element.querySelector('[aria-label="Video position"]')).toBeNull()
  const position = () => Number(element.querySelector('.dinkster-trim-ruler')!.getAttribute('aria-valuenow'))
  await vi.waitFor(() => expect(position()).toBe(0.25))
  const summary = element.querySelector('.dinkster-media-summary')!
  await vi.waitFor(() => expect(summary.textContent).toContain('30 frames'))
  if (singleRange) {
    const before = reads
    for (const next of ['frames', 'time']) {
      setUnit(next)
      setFields({ start_frame: 6, frame_count: 30, start_time: 0.25, duration: 1.25 })
      settle()
      await Promise.resolve()
      expect(position()).toBe(next === 'frames' ? 6 : 0.25)
      expect(reads).toBe(before)
    }
  }
  for (const [handle, origin, target, expected] of [['end', 750, 900, 1.75], ['start', 125, 50, 0.0833333333]] as const) {
    const before = reads
    drag(element, `[data-handle="${handle}"]`, [origin, 10], [target, 10], () => {
      expect(native.currentTime).toBeCloseTo(expected)
      native.dispatchEvent(new Event('seeked'))
      native.dispatchEvent(new Event('timeupdate'))
      expect(position()).toBeCloseTo(expected)
      expect(reads).toBe(before)
      expect(summary.textContent).not.toContain('frames')
    }, true)
    expect(summary.textContent).toContain('30 frames')
    await vi.waitFor(() => expect(position()).toBeCloseTo(handle === 'end' ? 35 / 24 : 0.25))
    expect(commits).toBe(0)
  }
  // Ordinary playhead scrubbing still stays within the kept interval.
  drag(element, '[data-handle="seek"]', [125, 10], [1000, 10], () => {
    expect(native.currentTime).toBeCloseTo(35 / 24)
    expect(position()).toBeCloseTo(35 / 24)
  })
  await vi.waitFor(() => expect(position()).toBeCloseTo(35 / 24))
})

it('keeps the released trim range until acceptance, including a cancelled following drag, then follows Undo', async () => {
  const [values, setValues] = createSignal<Record<string, number>>({ start_time: 0, duration: 0 })
  let accept!: () => void
  const element = root()
  const video = { ...source, duration: 9, count: 36, sourceFps: 4, media: { ...source.media, fps: 4 } }
  dispose = render(() => <TrimSpace source={video} field={(part) => values()[part]}
    choice={() => 'time'} fixed={() => false} commit={(written) => new Promise<void>((resolve) => {
      accept = () => { setValues({ ...written }); resolve() }
    })} />, element)
  const start = () => Number(element.querySelector('[data-handle="start"]')!.getAttribute('aria-valuenow'))
  drag(element, '[data-handle="start"]', [0, 10], [225, 10], () => {
    expect(start()).toBe(2)
  })
  expect(values().start_time).toBe(0)
  expect(start()).toBe(2)
  drag(element, '[data-handle="start"]', [225, 10], [335, 10], () => expect(start()).toBe(3), true)
  expect(start()).toBe(2)
  accept()
  await Promise.resolve()
  expect(start()).toBe(2)
  setValues({ start_time: 0, duration: 0 })
  expect(start()).toBe(0)
})

it('shows the kept frame before the far cut resolves and ignores a superseded cut', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (this.getAttribute('src')) this.dispatchEvent(new Event('loadedmetadata'))
  })
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
  let release!: () => void, started = false
  const held = new Promise<void>(resolve => { release = resolve })
  const inspection = fileVideoInspection({ fps: 24, frames: 144, duration: 6 }, {
    url: '/source/video', signal: new AbortController().signal, fetch: async (url) => {
      const params = new URL(url, 'http://engine').searchParams
      const frame = params.get('frame')!
      const index = (frame.endsWith('s') ? Math.floor(parseFloat(frame) * 24) : Number(frame)) + Number(params.get('offset'))
      if (index === 49) { started = true; await held }
      return new Response(new Uint8Array([index]), { headers: {
        'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': String(index), 'X-Dinkster-Frame-Time': String(index / 24),
      } })
    },
  })!
  const [range, setRange] = createSignal<{ start: number; end: number; unit?: 'seconds' }>({ start: 7, end: 144 })
  const transport = createRoot((stop) => {
    dispose = stop
    return createVideoTransport({ source: () => ({ src: '/source.mp4', sourceBox: source.media.box, fps: 24, sourceFps: 24, inspection }),
      playback: () => undefined, range })
  })
  await vi.waitFor(() => expect(transport.confirmedFrame()).toBe(7))
  setRange({ start: 17, end: 49 })
  try {
    await vi.waitFor(() => expect(started).toBe(true))
    await vi.waitFor(() => expect(transport.confirmedFrame()).toBe(17))
    const picture = transport.picture()
    expect(picture).toBeDefined()
    setRange({ start: 17, end: 41 })
    expect(transport.picture()).toBe(picture)
    await vi.waitFor(() => expect(transport.rangeFrameCount()).toBe(24))
    expect(transport.picture()?.image).toBe(picture!.image)
    // The excluded picture at 49 is still blocked. A cut between frames
    // must show the first kept picture without waiting for that read.
    setRange({ unit: 'seconds', start: 49.25 / 24, end: 4 })
    await vi.waitFor(() => expect(transport.confirmedFrame()).toBe(50))
    // A ruler click before the new end resolves still selects the first kept picture.
    setRange({ unit: 'seconds', start: 12.25 / 24, end: 49.5 / 24 })
    transport.seekTime(12.25 / 24)
  } finally { release() }
  await vi.waitFor(() => expect(transport.confirmedFrame()).toBe(13))
  setRange({ start: 53, end: 71 })
  await vi.waitFor(() => expect(transport.confirmedFrame()).toBe(53))
  expect(transport.rangeFrameCount()).toBe(18)
})

it('counts decoded kept frames at both trim edges instead of multiplying seconds by average fps', async () => {
  const times = [0, 0.04, 0.19, 0.23, 0.51, 0.60, 0.94, 1.01, 1.30, 1.34, 1.80, 2]
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (!this.getAttribute('src')) return
    Object.defineProperties(this, {
      duration: { configurable: true, value: 2.1 }, readyState: { configurable: true, value: 2 },
    })
    this.dispatchEvent(new Event('loadedmetadata'))
  })
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
  const inspection = fileVideoInspection({ fps: 12 / 2.1, frames: 12, duration: 2.1 }, {
    url: '/source/video', fetch: async (url) => {
      const params = new URL(url, 'http://engine').searchParams
      const selector = params.get('frame')!
      const base = selector.endsWith('s') ? times.filter((time) => time <= Number(selector.slice(0, -1))).length - 1 : Number(selector)
      const index = Math.max(0, Math.min(times.length - 1, base + Number(params.get('offset') ?? 0)))
      return new Response(new Uint8Array([index]), { headers: {
        'Content-Type': 'image/png', 'X-Dinkster-Frame-Index': String(index), 'X-Dinkster-Frame-Time': String(times[index]),
      } })
    },
  })!
  const [video, setVideo] = createSignal<MediaPictureSource>({ ...source, video: true, src: '/source.mp4', duration: 2.1, count: 12, inspection,
    sourceFps: 12 / 2.1, media: { ...source.media, fps: 12 / 2.1 } })
  const [values, setValues] = createSignal<Record<string, number>>({ start_time: 0.19, duration: 0.90 })
  const [unit, setUnit] = createSignal('time')
  const element = root()
  dispose = render(() => <TrimSpace source={video()} field={(part) => values()[part]}
    choice={() => unit()} fixed={() => false} commit={() => {}} />, element)
  await vi.waitFor(() => expect(element.textContent).toContain('Keeps 0:00.19 to 0:01.09, 6 frames'))
  setValues({ start_time: 0.20, duration: 0.81 })
  await vi.waitFor(() => expect(element.textContent).toContain('Keeps 0:00.20 to 0:01.01, 4 frames'))
  const playhead = () => element.querySelector('.dinkster-trim-playhead')!.getAttribute('x1')
  const cut = () => element.querySelector('.dinkster-trim-kept')!.getAttribute('x')
  await vi.waitFor(() => expect(element.textContent).toContain('0:00.230'))
  expect(playhead()).toBe(cut())
  setValues({ start_time: 0.19, duration: 0.82 })
  await vi.waitFor(() => expect(element.textContent).toContain('Keeps 0:00.19 to 0:01.01, 5 frames'))
  // Expanding the range keeps the current picture, which is no longer first.
  expect(playhead()).not.toBe(cut())
  element.querySelector<HTMLButtonElement>('[aria-label="Previous frame"]')!.click()
  await vi.waitFor(() => expect(element.textContent).toContain('0:00.190'))
  expect(playhead()).toBe(cut())
  setValues({ start_time: 0.19, duration: 0 })
  await vi.waitFor(() => expect(element.textContent).toContain('Keeps 0:00.19 to 0:02.10, 10 frames'))
  setValues({ start_time: 0.65, duration: 0.18 })
  await vi.waitFor(() => expect(element.textContent).toContain('Picture unavailable'))
  setValues({ start_time: 0.19, duration: 0.90 })
  await vi.waitFor(() => expect(element.textContent).toContain('Keeps 0:00.19 to 0:01.09, 6 frames'))
  await vi.waitFor(() => expect(element.textContent).not.toContain('Picture unavailable'))
  setValues({ start_time: 0.19, duration: 0 })
  await vi.waitFor(() => expect(element.textContent).toContain('Keeps 0:00.19 to 0:02.10, 10 frames'))
  setVideo({ ...video(), inspection: { ...inspection, canSelectFrame: false } })
  expect(element.textContent).toContain('Keeps 0:00.19 to 0:02.10')
  expect(element.textContent).not.toContain('Not known before a run')
  expect(element.textContent).not.toContain('frames')
  setValues({ start_time: 0.35, duration: 0.74 })
  expect(element.textContent).toContain('Keeps 0:00.35 to 0:01.09')
  expect(element.textContent).not.toContain('Not known before a run')
  expect(element.textContent).not.toContain('frames')
  setValues({ start_frame: 2, frame_count: 0 })
  setUnit('frames')
  expect(element.textContent).toContain('Keeps 2 to 12, 10 frames')
  setValues({ start_frame: 2, frame_count: 1 })
  expect(element.querySelector('.dinkster-media-summary span:last-child')?.textContent).toBe('Keeps 1 frame')
  setVideo({ ...video(), inspection: { ...inspection, canSelectFrame: false, frameCountKind: 'estimated' } })
  expect(element.textContent).toContain('Not known before a run')
  expect(element.textContent).not.toContain('frames')
})

it('fits pasted editor ranges to shorter media without writing until dragged', () => {
  const crop = root(), trim = root()
  let cropWritten: unknown, trimWritten: unknown
  const cropValues = { x: 900, y: 450, width: 200, height: 100, multiple_of: 1 }
  const trimValues = { start_time: 30, duration: 2 }
  const stopCrop = render(() => <CropSpace source={source} field={(part) => cropValues[part as keyof typeof cropValues]}
    choice={() => 'rectangle'} fixed={() => false} commit={(value) => { cropWritten = value }} />, crop)
  const stopTrim = render(() => <TrimSpace source={source} field={(part) => trimValues[part as keyof typeof trimValues]}
    choice={() => 'time'} fixed={() => false} commit={(value) => { trimWritten = value }} />, trim)
  dispose = () => { stopCrop(); stopTrim() }
  expect(cropWritten).toBeUndefined()
  expect(trimWritten).toBeUndefined()
  expect(crop.textContent).toContain('keeps 200 x 100')
  expect(trim.querySelector('[data-handle="start"]')!.getAttribute('aria-valuenow')).toBe('4')
  expect(trim.querySelector('[data-handle="end"]')!.getAttribute('aria-valuenow')).toBe('6')
  drag(crop, '[data-edge="move"]', [800, 800], [700, 700])
  expect(cropWritten).toEqual({ x: 520, y: 220, width: 200, height: 100 })
  drag(trim, '[data-handle="move"]', [700, 10], [200, 10])
  expect(trimWritten).toEqual({ start_time: 1, duration: 2 })
  expect(cropValues.x).toBe(900)
  expect(trimValues.start_time).toBe(30)
  const partial = root()
  let partialWritten: unknown
  const partialValues = { x: 700, y: 350, width: 200, height: 100, multiple_of: 1 }
  const stopPartial = render(() => <CropSpace source={source} field={(part) => partialValues[part as keyof typeof partialValues]}
    choice={() => 'rectangle'} fixed={() => false} commit={(value) => { partialWritten = value }} />, partial)
  expect(partialWritten).toBeUndefined()
  drag(partial, '[data-edge="move"]', [800, 400], [700, 300])
  expect(partialWritten).toEqual({ x: 520, y: 220, width: 200, height: 100 })
  expect(partialValues).toEqual({ x: 700, y: 350, width: 200, height: 100, multiple_of: 1 })
  stopPartial()
  for (const kind of ['rectangle', 'ellipse', 'gradient']) {
    const element = root()
    let written: unknown
    const values = { x: 900, y: 450, shape_width: 200, shape_height: 100, origin: 'top left', start_x: 900, start_y: 450, end_x: 1100, end_y: 550 }
    const stop = render(() => <ShapeSpace source={source} color="green" field={(part) => values[part as keyof typeof values]}
      choice={(id) => id === 'shape' ? kind : 'image'} fixed={() => false} commit={(value) => { written = value }} />, element)
    expect(written).toBeUndefined()
    drag(element, kind === 'gradient' ? 'circle:last-child' : '[data-edge="move"]',
      kind === 'gradient' ? [1000, 500] : [800, 400], [700, 300])
    expect(written).toEqual(kind === 'gradient'
      ? { start_x: 600, start_y: 300, end_x: 560, end_y: 240 }
      : { x: 520, y: 220, shape_width: 200, shape_height: 100 })
    expect(values.x).toBe(900)
    stop()
  }
  const region = root()
  let regionWritten: unknown
  const stopRegions = render(() => <CanvasRegions frame={{ width: 800, height: 400 }} boxes={[{ x: 900, y: 450, width: 200, height: 100 }]}
    color="green" selected={0} label="Regions" empty="Empty" bringToFront="Front" sendToBack="Back" removeLabel="Remove" resetLabel="Reset"
    onSelect={() => {}} onAdd={() => {}} onRemove={() => {}} onOrder={() => {}} onChange={(_index, box) => { regionWritten = box }} />, region)
  const svg = region.querySelector('svg')!
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
  expect(regionWritten).toBeUndefined()
  drag(region, '[data-edge="move"]', [800, 400], [700, 300])
  expect(regionWritten).toEqual({ x: 520, y: 220, width: 200, height: 100 })
  stopRegions()
})
