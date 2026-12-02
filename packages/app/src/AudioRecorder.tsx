import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { Mic, Save, Square, Trash2 } from 'lucide-solid'
import { ProductPanelMessage } from '@dinkster/ui'
import './audio-controls.css'
import { useAppMessage } from './locale.js'
import { ProductButton } from './ProductControls.js'
import { ProductNumberInput } from './ProductNumberInput.js'
import { ProductSelect } from './ProductSelect.js'
import { failureMessage } from './request-failure.js'

export interface AudioRecordingProvider {
  devices(): Promise<readonly { readonly deviceId: string; readonly label: string }[]>
  open(deviceId: string): Promise<MediaStream>
  recorder(stream: MediaStream): MediaRecorder
}

const browserProvider = (): AudioRecordingProvider | undefined =>
  typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia ? undefined : {
    devices: async () => (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audioinput'),
    open: (deviceId) => navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true }),
    recorder: (stream) => new MediaRecorder(stream),
  }

export function AudioRecorder(props: {
  readonly provider?: AudioRecordingProvider
  readonly disabled?: boolean
  readonly onSave: (file: File) => Promise<boolean>
  readonly onPendingChange?: (pending: boolean) => void
  /** Starts recording as it opens, as when Record on a node opened the chooser. */
  readonly start?: boolean
}) {
  const appMessage = useAppMessage()
  const provider = props.provider ?? browserProvider()
  const [devices, setDevices] = createSignal<readonly { deviceId: string; label: string }[]>([])
  const [device, setDevice] = createSignal('')
  const [limit, setLimit] = createSignal(60)
  const [elapsed, setElapsed] = createSignal(0)
  const [state, setState] = createSignal<'idle' | 'permission' | 'recording' | 'ready' | 'saving'>('idle')
  createEffect(() => props.onPendingChange?.(state() !== 'idle'))
  const [message, setMessage] = createSignal('')
  const [failure, setFailure] = createSignal('')
  let generation = 0
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let clock: ReturnType<typeof setInterval> | undefined
  let clip: File | undefined
  let showReadyMessage = false
  let live = true
  const release = () => {
    clearTimeout(timer)
    clearInterval(clock)
    for (const track of stream?.getTracks() ?? []) track.stop()
    stream = undefined
  }
  const cancel = () => {
    generation++
    if (recorder?.state === 'recording') recorder.stop()
    recorder = undefined; release(); clip = undefined; showReadyMessage = false
    setState('idle'); setMessage('Recording cancelled. No clip saved.'); setFailure('')
  }
  const discover = async () => {
    const request = generation
    try {
      const available = await provider?.devices() ?? []
      if (!live || generation !== request) return
      setDevices(available)
    } catch { if (live && generation === request) setMessage('Could not find microphones. Check your browser microphone permission.') }
  }
  onMount(() => { if (provider) void discover() })
  const stop = () => { if (recorder?.state === 'recording') recorder.stop(); release() }
  const record = async () => {
    if (!provider) return
    const request = ++generation
    clip = undefined; showReadyMessage = false; setFailure(''); setElapsed(0); setState('permission'); setMessage('Waiting for explicit browser microphone permission...')
    timer = setTimeout(() => { cancel(); setMessage('Microphone permission request timed out. No clip saved.') }, 30_000)
    try {
      const opened = await provider.open(device())
      if (!live || generation !== request) { for (const track of opened.getTracks()) track.stop(); return }
      clearTimeout(timer)
      stream = opened
      recorder = provider.recorder(opened)
      const chunks: Blob[] = []
      let bytes = 0
      const mime = recorder.mimeType
      recorder.ondataavailable = (event) => {
        if (generation !== request) return
        bytes += event.data.size
        if (bytes > 32 * 1024 * 1024) { cancel(); setMessage(''); setFailure('Recording reached the size limit. No clip saved.'); return }
        if (event.data.size) chunks.push(event.data)
      }
      recorder.onerror = () => { if (generation !== request) return; cancel(); setMessage('Microphone recording failed. No clip saved.') }
      recorder.onstop = () => {
        if (!live || generation !== request) return
        release()
        if (!bytes) { setState('idle'); setMessage('Microphone returned an empty recording.'); return }
        const reportedMime = (mime || chunks[0]?.type || 'audio/webm').split(';', 1)[0]!.trim().toLowerCase()
        const blob = new Blob(chunks, { type: reportedMime })
        const extension = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm'
        clip = new File([blob], `recording.${extension}`, { type: blob.type })
        showReadyMessage = true; setState('ready')
      }
      recorder.start(250)
      const started = Date.now()
      clock = setInterval(() => setElapsed(Math.min(limit(), Math.floor((Date.now() - started) / 1000))), 250)
      setState('recording'); setMessage('')
      void discover()
      timer = setTimeout(() => { stop() }, limit() * 1000)
    } catch (error) {
      if (!live || generation !== request) return
      release(); setState('idle')
      const name = error instanceof Error ? error.name : ''
      setMessage(name === 'NotAllowedError' ? 'Microphone permission denied. Allow microphone access in your browser to record.'
        : name === 'NotFoundError' ? 'No microphone device is available. Connect a microphone to record.'
          : name === 'NotReadableError' ? 'The microphone could not be opened. Close other apps using it and try again.'
            : 'Recording could not start. Check your microphone and browser permission, then try again.')
    }
  }
  onMount(() => { if (props.start === true) void record() })
  const save = async () => {
    if (!clip) return
    showReadyMessage = false; setState('saving')
    try {
      const saved = await props.onSave(clip)
      if (!live) return
      setState(saved ? 'idle' : 'ready')
      if (saved) { clip = undefined; setMessage('Recording saved to the asset selection. Apply to use this AUDIO input.') }
      else setMessage('Recording upload failed. Clip retained for retry; see the upload diagnostic.')
    } catch (error) { if (live) { setState('ready'); setMessage(failureMessage(error, 'Recording upload failed.')) } }
  }
  onCleanup(() => { live = false; cancel() })
  const idle = () => state() === 'idle' || state() === 'ready'
  const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return <section class="audio-recorder" aria-label="Record audio">
    <Show when={provider} fallback={<p role="status">{window.isSecureContext === false
      ? 'Recording is not available over this connection. Open Dinkster on the computer it runs on to record.'
      : 'Recording is not available in this browser. Try a browser that supports microphone recording.'}</p>}>
    <Show when={failure()}>{(text) => <ProductPanelMessage tone="error" message={text()} />}</Show>
    <Show when={message() || state() === 'ready'}><p role="status">{state() === 'ready' && showReadyMessage
      ? appMessage('audioRecorder.ready')
      : message()}</p></Show>
    <Show when={state() === 'idle'}>
      <label>Microphone <ProductSelect
        ariaLabel="Microphone"
        disabled={!idle() || props.disabled === true}
        selectedId={device()}
        options={[{ id: '', label: 'Browser default', value: '' }, ...devices().map((entry, index) => ({ id: entry.deviceId, label: entry.label || `Microphone ${index + 1}`, value: entry.deviceId }))]}
        onSelect={(option) => setDevice(option.value)}
      /></label>
      <label>Limit (s) <ProductNumberInput ariaLabel="Recording limit in seconds" value={limit()} min={1} max={300} integer disabled={!idle() || props.disabled === true} onCommit={(value) => setLimit(Math.max(1, Math.min(300, Number(value) || 60)))} /></label>
      <ProductButton icon={Mic} type="button" variant="accent" disabled={props.disabled} onClick={() => void record()}>{appMessage('inNodeAudio.record')}</ProductButton>
    </Show>
    <Show when={state() === 'recording'}>
      <span role="status" data-testid="audio-recording-time" class="dinkster-audio-time">{time(elapsed())} / {time(limit())}</span>
      <ProductButton icon={Square} type="button" variant="danger" onClick={stop}>Stop recording</ProductButton>
    </Show>
    <Show when={state() !== 'idle'}><ProductButton icon={Trash2} type="button" variant="ghost" disabled={state() === 'saving'} onClick={cancel}>Discard recording</ProductButton></Show>
    <Show when={state() === 'ready'}><ProductButton icon={Save} type="button" variant="primary" disabled={props.disabled} onClick={() => void save()}>Save recording</ProductButton></Show>
    </Show>
  </section>
}
