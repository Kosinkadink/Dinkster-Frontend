import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import { SPACED_SLASH } from '@dinkster/core/display-tokens'
import Square from 'lucide-solid/icons/square'
import Save from 'lucide-solid/icons/save'
import { ProductPanelMessage } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { ProductButton } from './ProductControls.js'
import { ProductNumberInput } from '@dinkster/ui'
import { ProductSelect } from './ProductSelect.js'
import { failureMessage } from './request-failure.js'
import { Waveform } from './asset-browser/asset-tiles.js'

export interface AudioRecordingProvider {
  devices(): Promise<readonly { readonly deviceId: string; readonly label: string }[]>
  open(deviceId: string): Promise<MediaStream>
  recorder(stream: MediaStream): MediaRecorder
  /** Loudness from 0 to 1 of the open stream, read as often as the waveform moves. */
  level?(stream: MediaStream): (() => number) | undefined
}

const browserLevel = (stream: MediaStream): (() => number) | undefined => {
  if (typeof AudioContext === 'undefined') return undefined
  const context = new AudioContext()
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  context.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  for (const track of stream.getTracks()) track.addEventListener('ended', () => { void context.close() })
  return () => {
    analyser.getFloatTimeDomainData(samples)
    let peak = 0
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
    return Math.min(1, peak)
  }
}

const browserProvider = (): AudioRecordingProvider | undefined =>
  typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia ? undefined : {
    devices: async () => (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audioinput'),
    open: (deviceId) => navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true }),
    recorder: (stream) => new MediaRecorder(stream),
    level: browserLevel,
  }

/** Bars of the live waveform; the newest is at the right. */
const BARS = 48

/**
 * A new recording in the chooser's right column. It starts as soon as it
 * opens: the microphone and the limit, the live waveform, the time, and Stop.
 * Stop saves the clip, which then stands in the chooser's list, picked.
 * Choosing another microphone starts the take again with it.
 */
export function AudioRecorder(props: {
  readonly provider?: AudioRecordingProvider
  readonly disabled?: boolean
  /** Saves the clip; true once it is in the list. */
  readonly onSave: (file: File) => Promise<boolean>
  /** The recording is saved, or cannot go on. */
  readonly onDone: () => void
}) {
  const message = useAppMessage()
  const provider = props.provider ?? browserProvider()
  const [devices, setDevices] = createSignal<readonly { deviceId: string; label: string }[]>([])
  const [device, setDevice] = createSignal('')
  const [limit, setLimit] = createSignal(60)
  const [elapsed, setElapsed] = createSignal(0)
  const [peaks, setPeaks] = createSignal<readonly number[]>([])
  const [state, setState] = createSignal<'permission' | 'recording' | 'saving' | 'unsaved' | 'failed'>('permission')
  const [failure, setFailure] = createSignal('')
  let generation = 0
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let clock: ReturnType<typeof setInterval> | undefined
  let clip: File | undefined
  let live = true
  const release = () => {
    clearTimeout(timer)
    clearInterval(clock)
    for (const track of stream?.getTracks() ?? []) track.stop()
    stream = undefined
  }
  const discard = () => {
    generation++
    if (recorder?.state === 'recording') recorder.stop()
    recorder = undefined; release(); clip = undefined
  }
  const fail = (text: string) => { discard(); setState('failed'); setFailure(text) }
  const discover = async () => {
    const request = generation
    try {
      const available = await provider?.devices() ?? []
      if (live && generation === request) setDevices(available)
    } catch { /* The browser default microphone stays the only choice. */ }
  }
  const save = async () => {
    if (!clip) return
    setState('saving')
    try {
      const saved = await props.onSave(clip)
      if (!live) return
      if (saved) { clip = undefined; props.onDone() } else setState('unsaved')
    } catch (error) {
      if (live) { setState('unsaved'); setFailure(failureMessage(error, message('audioRecorder.saveFailed'))) }
    }
  }
  const record = async () => {
    if (!provider) return
    discard()
    const request = generation
    setFailure(''); setElapsed(0); setPeaks([]); setState('permission')
    timer = setTimeout(() => fail(message('audioRecorder.permissionTimeout')), 30_000)
    try {
      const opened = await provider.open(device())
      if (!live || generation !== request) { for (const track of opened.getTracks()) track.stop(); return }
      clearTimeout(timer)
      stream = opened
      recorder = provider.recorder(opened)
      const level = provider.level?.(opened)
      const chunks: Blob[] = []
      let bytes = 0
      const mime = recorder.mimeType
      recorder.ondataavailable = (event) => {
        if (generation !== request) return
        bytes += event.data.size
        if (bytes > 32 * 1024 * 1024) { fail(message('audioRecorder.tooLarge')); return }
        if (event.data.size) chunks.push(event.data)
      }
      recorder.onerror = () => { if (generation === request) fail(message('audioRecorder.failed')) }
      recorder.onstop = () => {
        if (!live || generation !== request) return
        release()
        if (!bytes) { fail(message('audioRecorder.empty')); return }
        const reportedMime = (mime || chunks[0]?.type || 'audio/webm').split(';', 1)[0]!.trim().toLowerCase()
        const blob = new Blob(chunks, { type: reportedMime })
        const extension = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm'
        clip = new File([blob], `recording.${extension}`, { type: blob.type })
        void save()
      }
      recorder.start(250)
      const started = Date.now()
      // The limit is read on every tick so a limit edited while recording takes effect.
      clock = setInterval(() => {
        const seconds = (Date.now() - started) / 1000
        setElapsed(Math.min(limit(), Math.floor(seconds)))
        if (level) setPeaks((previous) => [...previous, level()].slice(-BARS))
        if (seconds >= limit()) stop()
      }, 100)
      setState('recording')
      void discover()
    } catch (error) {
      if (!live || generation !== request) return
      const name = error instanceof Error ? error.name : ''
      fail(message(name === 'NotAllowedError' ? 'audioRecorder.denied'
        : name === 'NotFoundError' ? 'audioRecorder.noDevice'
          : name === 'NotReadableError' ? 'audioRecorder.busy' : 'audioRecorder.cannotStart'))
    }
  }
  const stop = () => {
    clearTimeout(timer)
    clearInterval(clock)
    if (recorder?.state === 'recording') recorder.stop()
  }
  onMount(() => { if (provider) { void discover(); void record() } })
  onCleanup(() => { live = false; discard() })
  const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return <section class="audio-recorder" aria-label={message('audioRecorder.title')} data-testid="audio-recorder">
    <h3 class="asset-chooser-name">{message('audioRecorder.title')}</h3>
    <Show when={provider} fallback={<p class="audio-recorder-note" role="status">{window.isSecureContext === false
      ? message('audioRecorder.insecure') : message('audioRecorder.unsupported')}</p>}>
      <label class="audio-recorder-field">
        <span>{message('audioRecorder.microphone')}</span>
        <ProductSelect ariaLabel={message('audioRecorder.microphone')} disabled={state() === 'saving' || props.disabled === true} selectedId={device()}
          options={[{ id: '', label: message('audioRecorder.defaultMicrophone'), value: '' }, ...devices().map((entry, index) => ({
            id: entry.deviceId, label: entry.label || message('audioRecorder.numberedMicrophone', { number: index + 1 }), value: entry.deviceId }))]}
          onSelect={(option) => { setDevice(option.value); if (state() === 'recording' || state() === 'permission') void record() }} />
      </label>
      <label class="audio-recorder-field">
        <span>{message('audioRecorder.limit')}</span>
        <ProductNumberInput ariaLabel={message('audioRecorder.limitLabel')} value={limit()} min={1} max={300} integer unit="s"
          disabled={state() === 'saving' || props.disabled === true}
          onCommit={(value) => setLimit(Math.max(1, Math.min(300, Number(value) || 60)))} />
      </label>
      <Show when={failure()}>{(text) => <ProductPanelMessage tone="error" message={text()} />}</Show>
      <Show when={state() !== 'failed'}>
        <div class="audio-recorder-wave"><Waveform peaks={peaks().length ? [...Array<number>(Math.max(0, BARS - peaks().length)).fill(0), ...peaks()] : undefined} bars={BARS} /></div>
        <span role="status" data-testid="audio-recording-time" class="dinkster-audio-time">
          {state() === 'permission' ? message('audioRecorder.waiting') : [time(elapsed()), time(limit())].join(SPACED_SLASH)}
        </span>
        <Show when={state() === 'unsaved'} fallback={
          <ProductButton icon={Square} variant="accent" data-testid="audio-recorder-stop" loading={state() === 'saving'}
            disabled={state() !== 'recording' || props.disabled === true} onClick={stop}>{message('audioRecorder.stop')}</ProductButton>
        }>
          <ProductButton icon={Save} variant="accent" disabled={props.disabled === true} onClick={() => void save()}>{message('audioRecorder.saveAgain')}</ProductButton>
        </Show>
      </Show>
    </Show>
  </section>
}
