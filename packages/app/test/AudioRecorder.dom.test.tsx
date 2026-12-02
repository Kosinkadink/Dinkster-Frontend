import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '@dinkster/core'
import { render } from 'solid-js/web'
import { AudioRecorder, type AudioRecordingProvider } from '../src/AudioRecorder.js'

describe('audio recording in the chooser', () => {
  let root: HTMLDivElement
  let dispose: () => void
  let recorder: MediaRecorder
  let provider: AudioRecordingProvider
  let stopTrack: ReturnType<typeof vi.fn>
  let save: ReturnType<typeof vi.fn>
  let done: ReturnType<typeof vi.fn>
  const click = (text: string) => { Array.from(root.querySelectorAll('button')).find((button) => button.textContent === text)!.click() }
  const flush = async () => { await Promise.resolve(); await Promise.resolve() }
  const mount = () => { dispose = render(() => <AudioRecorder provider={provider} onSave={save} onDone={done} />, root) }
  beforeEach(() => {
    setLocale('en')
    vi.useFakeTimers()
    root = document.createElement('div'); document.body.append(root)
    stopTrack = vi.fn()
    recorder = {
      state: 'inactive', mimeType: 'audio/webm;codecs=opus',
      start: vi.fn(() => { Object.assign(recorder, { state: 'recording' }) }),
      stop: vi.fn(() => { Object.assign(recorder, { state: 'inactive' }); queueMicrotask(() => { recorder.ondataavailable?.call(recorder, { data: new Blob(['clip'], { type: 'audio/webm' }) } as BlobEvent); recorder.onstop?.call(recorder, new Event('stop')) }) }),
    } as unknown as MediaRecorder
    provider = {
      devices: vi.fn(async () => []),
      open: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }) as unknown as MediaStream),
      recorder: vi.fn(() => recorder),
    }
    save = vi.fn(async () => true)
    done = vi.fn()
  })
  afterEach(() => { dispose(); root.remove(); setLocale('en'); vi.useRealTimers() })
  it('starts when it opens, stops at the limit, releases the microphone and saves the clip once', async () => {
    mount(); await flush()
    expect(recorder.start).toHaveBeenCalledWith(250)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(root.querySelector('[data-testid="audio-recording-time"]')!.textContent).toBe('0:07 / 1:00')
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(53_000)
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledOnce()
    expect(save.mock.calls[0]![0]).toMatchObject({ name: 'recording.webm', type: 'audio/webm' })
    expect(done).toHaveBeenCalledOnce()
  })
  it('stops at a limit lowered while recording', async () => {
    mount(); await flush()
    const input = root.querySelector('input')!
    input.value = '2'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(1_500)
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(save).toHaveBeenCalledOnce()
    expect(root.querySelector('[data-testid="audio-recording-time"]')!.textContent).toBe('0:02 / 0:02')
  })
  it('keeps the clip after a failed upload and saves the same file again', async () => {
    save.mockResolvedValueOnce(false)
    mount(); await flush()
    click('Stop'); await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledOnce()
    expect(done).not.toHaveBeenCalled()
    click('Save recording'); await flush()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[0]![0]).toBe(save.mock.calls[1]![0])
    expect(done).toHaveBeenCalledOnce()
  })
  it('says why when the microphone is refused, and saves nothing', async () => {
    vi.mocked(provider.open).mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
    mount(); await flush()
    expect(root.textContent).toContain('Microphone permission denied')
    expect(root.textContent).not.toContain('Stop')
    expect(save).not.toHaveBeenCalled()
  })
  it('times out the permission request without letting a late stream record', async () => {
    let complete!: (stream: MediaStream) => void
    vi.mocked(provider.open).mockReturnValueOnce(new Promise((resolve) => { complete = resolve }))
    mount(); await vi.advanceTimersByTimeAsync(30_000)
    expect(root.textContent).toContain('permission request timed out')
    complete({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream); await flush()
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(provider.recorder).not.toHaveBeenCalled()
  })
  it('refuses an oversized recording without saving it', async () => {
    mount(); await flush()
    const data = new Blob(['oversized'])
    Object.defineProperty(data, 'size', { value: 32 * 1024 * 1024 + 1 })
    recorder.ondataavailable!.call(recorder, { data } as BlobEvent)
    await vi.advanceTimersByTimeAsync(0)
    expect(root.textContent).toContain('Recording reached the size limit')
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
  })
  it('discards the take and releases the microphone when it closes', async () => {
    mount(); await flush()
    dispose(); await vi.advanceTimersByTimeAsync(0)
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
    dispose = () => {}
  })
})
