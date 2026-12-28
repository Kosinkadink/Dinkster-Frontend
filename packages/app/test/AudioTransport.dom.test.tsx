import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'solid-js/web'
import { createSignal as createSolidSignal } from 'solid-js'
import { setLocale } from '@dinkster/core'
import type { NodePreview } from '@dinkster/canvas'
import { AudioTransport } from '../src/AudioTransport.js'
import { NodeMediaOverlay } from '../src/CanvasHost.js'
import { AppPreviewSurface } from '../src/AppPreviewSurface.js'
import type { PreviewLoader } from '../src/node-previews.js'
import { audioPreview } from '../src/audio-preview.js'
import { MediaVolume } from '../src/MediaVolume.js'

describe('shared audio transport lifecycle', () => {
  let root: HTMLDivElement
  let dispose: () => void
  let load: ReturnType<typeof vi.fn<NonNullable<NodePreview['audio']>['load']>>
  const next = async () => { await Promise.resolve(); await Promise.resolve() }
  beforeEach(() => {
    setLocale('en')
    root = document.createElement('div'); document.body.append(root)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:window')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    load = vi.fn(async (start) => ({ start, duration: 3, window: new ArrayBuffer(16), waveform: new ArrayBuffer(16), diagnostics: [] }))
    dispose = render(() => <AudioTransport media={{ kind: 'audio', src: '', audio: { identity: 'audio', canScrub: true, canSelectBatch: true, meta: { duration: 10, batch: 2, channels: 6, layout: '5.1', sample_rate: 48000 }, load } }} />, root)
  })
  afterEach(() => { dispose(); root.remove(); setLocale('en'); vi.restoreAllMocks() })
  it('restores the chosen level after muting, including a level changed with the slider', () => {
    dispose()
    const [level, setLevel] = createSolidSignal(0.37)
    dispose = render(() => <MediaVolume value={level()} onInput={setLevel} />, root)
    const click = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click()
    click('Volume')
    click('Mute')
    expect(level()).toBe(0)
    click('Unmute')
    expect(level()).toBe(0.37)
    root.querySelector('[role="slider"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(level()).toBe(0.38)
    click('Mute')
    click('Unmute')
    expect(level()).toBe(0.38)
    setLevel(0.7)
    const slider = root.querySelector<HTMLElement>('[role="slider"]')!
    slider.querySelector<HTMLElement>('.product-slider-rail')!.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 32, width: 100, height: 32, x: 0, y: 0, toJSON: () => ({}) })
    slider.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 70, bubbles: true }))
    slider.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 25, bubbles: true }))
    expect(level()).toBe(0.25)
    slider.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 0, bubbles: true }))
    slider.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 0, bubbles: true }))
    expect(level()).toBe(0)
    click('Unmute')
    expect(level()).toBe(0.7)
    slider.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: 43, bubbles: true }))
    slider.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 43, bubbles: true }))
    click('Mute')
    click('Unmute')
    expect(level()).toBe(0.43)
  })
  it('shows known empty audio without a failure and still reports failed loads when length is positive or unknown', async () => {
    const values = { peek: vi.fn(), rendition: vi.fn(async () => { throw new Error('Audio request failed') }) }
    const renditions = [{ kind: 'window', mime: 'audio/wav', version: 'window-v1', parameters: ['window'], limits: { durationSeconds: 3, sampleValues: 48000 } }]
    for (const appView of [false, true]) {
      dispose()
      const preview = (identity: string, duration: number | null) => ({ kind: 'audio' as const, src: '', audio: audioPreview(values,
        { jobId: identity, nodeId: 'audio', outputId: 'out' },
        { typeId: 'AUDIO', fingerprint: identity, meta: { duration, sample_rate: 48000, channels: 1 } }, renditions) })
      const [media, setMedia] = createSolidSignal(preview('empty', 0))
      const source = { key: 'audio', load: async () => media() }
      dispose = render(() => appView
        ? <AppPreviewSurface ariaLabelledBy="audio-title" surface={{ source, preview: media() }} loader={{} as PreviewLoader} />
        : <NodeMediaOverlay media={media()} heading={{}} rect={{ x: 0, y: 0, width: 500, height: 300 }} scale={1}
          canvas={document.createElement('canvas')} canvasBounds={new DOMRect(0, 0, 500, 300)} />, root)
      for (const duration of [0, 0.01, null, 0]) {
        setMedia(preview(`duration-${duration}`, duration))
        await vi.waitFor(() => {
          if (duration === 0) {
            expect(root.textContent).toContain('Nothing to show.')
            expect(root.querySelector('[role="alert"]')).toBeNull()
            expect(root.querySelector('[aria-label="Play audio"]')).toBeNull()
            expect(root.querySelector('audio')?.getAttribute('src')).toBeNull()
            expect(root.querySelector(appView ? '[data-testid="app-preview-caption"]' : '[data-testid="media-heading-facts"]')?.textContent).toContain('0:00')
          } else {
            expect(root.querySelector('[role="alert"]')?.textContent).toBe('Sound did not load. Open the preview again to retry.')
            expect(root.textContent).not.toContain('Nothing to show.')
          }
        })
      }
    }
  })
  it.each([false, true].flatMap((appView) => [false, true].map((bounded) => ({ appView, bounded }))))(
    'keeps decode failures inside the preview (App: $appView, bounded: $bounded)', async ({ appView, bounded }) => {
      dispose()
      const media = { kind: 'audio' as const, src: 'blob:legacy', ...(bounded ? { audio: { identity: 'audio', meta: {}, load } } : {}) }
      const source = { key: 'audio', load: async () => media }
      dispose = render(() => appView
        ? <AppPreviewSurface ariaLabelledBy="audio-title" surface={{ source, preview: media }} loader={{} as PreviewLoader} />
        : <NodeMediaOverlay media={media} rect={{ x: 0, y: 0, width: 500, height: 300 }} scale={1}
          canvas={document.createElement('canvas')} canvasBounds={new DOMRect(0, 0, 500, 300)} />, root)
      await next()
      root.querySelector('audio')!.dispatchEvent(new Event('error'))
      expect(root.querySelector('[role="alert"]')?.textContent).toBe('This sound cannot be played.')
      expect(root.querySelector('.audio-waveform')).toBeNull()
      for (const label of ['Play audio', 'Audio position', 'Loop', 'Preview volume']) {
        expect(root.querySelector(`[aria-label="${label}"]`)).toBeNull()
      }
    },
  )
  it('scrubs effective time, cancels superseded work, pages batches and releases URLs', async () => {
    await next()
    expect(load).toHaveBeenCalledTimes(1)
    const firstSignal = load.mock.calls[0]![2]
    root.querySelector<HTMLElement>('[aria-label="Audio position"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    await next()
    expect(firstSignal.aborted).toBe(true)
    expect(load.mock.calls.at(-1)![0]).toBe(0.1)
    root.querySelector<HTMLButtonElement>('[aria-label="Next audio batch"]')!.click(); await next()
    expect(load.mock.calls.at(-1)!.slice(0, 2)).toEqual([0, 1])
    expect(root.textContent).toContain('2 of 2')
    const signal = load.mock.calls.at(-1)![2]
    dispose()
    expect(signal.aborted).toBe(true)
    expect(URL.revokeObjectURL).toHaveBeenCalled()
  })
  it('keeps a pending seek visible while the previous window emits time updates', async () => {
    await next()
    let finish!: (value: Awaited<ReturnType<NonNullable<NodePreview['audio']>['load']>>) => void
    load.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const slider = root.querySelector<HTMLElement>('[aria-label="Audio position"]')!
    const audio = root.querySelector('audio')!
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    audio.dispatchEvent(new Event('timeupdate'))
    expect(slider.getAttribute('aria-valuenow')).toBe('0.1')
    finish({ start: 0.1, duration: 3, window: new ArrayBuffer(16), diagnostics: [] })
    await next()
    audio.currentTime = 0.25
    audio.dispatchEvent(new Event('timeupdate'))
    expect(slider.getAttribute('aria-valuenow')).toBe('0.35')
  })
  it('seeks with the position bar by pointer and keyboard', async () => {
    await next()
    const positions = root.querySelectorAll('[role="slider"][aria-label="Audio position"]')
    expect(positions).toHaveLength(1)
    const position = positions[0] as HTMLElement
    expect(root.querySelector('.audio-waveform image')?.getAttribute('href')).toBe('blob:window')
    vi.spyOn(position, 'getBoundingClientRect').mockReturnValue({ left: 50, width: 100 } as DOMRect)
    position.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 87, bubbles: true }))
    await next()
    expect(position.getAttribute('aria-valuenow')).toBe('3.7')
    expect(root.textContent).toContain('0:03 / 0:10')
    position.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await next()
    expect(position.getAttribute('aria-valuenow')).toBe('3.69')
    position.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    await next()
    expect(position.getAttribute('aria-valuenow')).toBe('0')
  })
  it('keeps a late failed window from replacing a newer successful selection', async () => {
    await next()
    let finish!: (value: Awaited<ReturnType<NonNullable<NodePreview['audio']>['load']>>) => void
    load.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const slider = root.querySelector<HTMLElement>('[aria-label="Audio position"]')!
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    await next()
    finish({ start: 0.1, duration: 3, diagnostics: ['obsolete failure'] }); await next()
    expect(root.textContent).not.toContain('obsolete failure')
    expect(root.querySelector('audio')?.getAttribute('src')).toBe('blob:window')
  })
  it('retains the playhead when the same audio source is refreshed and resets for a different source', async () => {
    dispose()
    const audio = { identity: 'first', canScrub: true, meta: { duration: 10 }, load }
    const [media, setMedia] = createSolidSignal<NodePreview>({ kind: 'audio', src: '', audio })
    dispose = render(() => <AudioTransport media={media()} />, root)
    await next()
    const slider = root.querySelector<HTMLElement>('[aria-label="Audio position"]')!
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    await next()
    expect(slider.getAttribute('aria-valuenow')).toBe('0.1')
    setMedia({ kind: 'audio', src: '', audio: { ...audio } })
    await next()
    expect(slider.getAttribute('aria-valuenow')).toBe('0.1')
    setMedia({ kind: 'audio', src: '', audio: { ...audio, identity: 'second' } })
    await next()
    expect(slider.getAttribute('aria-valuenow')).toBe('0')
  })
  it('advances windows on end and loops the effective timeline rather than one window', async () => {
    await next()
    const audio = root.querySelector('audio')!
    Object.defineProperty(audio, 'duration', { value: 3 })
    audio.dispatchEvent(new Event('loadedmetadata'))
    audio.dispatchEvent(new Event('ended')); await next()
    expect(load.mock.calls.at(-1)!.slice(0, 2)).toEqual([3, 0])
    root.querySelector<HTMLElement>('[aria-label="Audio position"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    await next()
    root.querySelector<HTMLButtonElement>('[aria-label="Loop"]')!.click()
    audio.dispatchEvent(new Event('ended')); await next()
    expect(load.mock.calls.at(-1)!.slice(0, 2)).toEqual([0, 0])
  })
  it('does not mistake a window duration for an unknown effective duration', async () => {
    dispose()
    dispose = render(() => <AudioTransport media={{ kind: 'audio', src: '', audio: { identity: 'unknown', meta: { duration: null, frames: null, shape: [1, 2, null] }, load } }} />, root)
    await next()
    const audio = root.querySelector('audio')!
    Object.defineProperty(audio, 'duration', { value: 3 })
    audio.dispatchEvent(new Event('loadedmetadata'))
    expect(root.querySelector('[aria-label="Audio position"]')?.getAttribute('aria-disabled')).toBe('true')
    expect(root.querySelector('.media-player-time')?.textContent).toBe('0:00')
    expect(root.textContent).not.toContain('Not reported')
    expect(root.textContent).not.toMatch(/NaN|Infinity/)
    const requests = load.mock.calls.length
    audio.dispatchEvent(new Event('ended')); await next()
    expect(load).toHaveBeenCalledTimes(requests)
  })
  it('uses the advertised batch default while keeping absent controls disabled', async () => {
    dispose()
    dispose = render(() => <AudioTransport media={{ kind: 'audio', src: '', audio: { identity: 'limited', initialBatch: 1, meta: { batch: 4, duration: 12 }, load } }} />, root)
    await next()
    expect(load.mock.calls.at(-1)!.slice(0, 2)).toEqual([0, 1])
    expect(root.querySelector<HTMLButtonElement>('[aria-label="Next audio batch"]')!.disabled).toBe(true)
    expect(root.querySelector('[aria-label="Audio position"]')?.getAttribute('aria-disabled')).toBe('true')
    expect(root.textContent).toContain('2 of 4')
    expect(root.textContent).not.toContain('backend')
  })
})
