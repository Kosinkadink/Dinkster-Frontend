import { defaultTokens } from '@dinkster/canvas'
import {
  CanvasEditorButtons,
  CanvasEditorChoice,
  CanvasEditorControls,
  CanvasEditorLine,
  CanvasEditorPicture,
} from '@dinkster/ui'
import { CompareNumber } from './CompareNumber.js'
import { createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js'
import type { CompareFrame } from './image-compare-frames.js'
import { useAppMessage } from './locale.js'

export function CompareAudio(props: {
  a: CompareFrame['audio']
  b: CompareFrame['audio']
  measured: ((height: number) => void) | undefined
}) {
  const message = useAppMessage()
  let canvas!: HTMLCanvasElement
  const [start, setStart] = createSignal(0)
  const [selected, select] = createSignal(0)
  const [error, setError] = createSignal(false)
  const [buffers, setBuffers] = createSignal<readonly AudioBuffer[]>()
  const [playing, setPlaying] = createSignal(false)
  const labels = () => ['A', 'B', message('inNodeCompare.residual')]
  let context: AudioContext | undefined
  let offset = 0,
    began = 0
  const duration = () => Number(props.a?.meta.duration ?? 0)
  const identity = createMemo(() => JSON.stringify([props.a?.identity, props.b?.identity, start()]))
  createEffect(
    on(identity, () => {
      const a = props.a,
        b = props.b,
        time = start()
      setBuffers(undefined)
      setPlaying(false)
      offset = 0
      const controller = new AbortController()
      onCleanup(() => {
        controller.abort()
        void context?.close()
        context = undefined
      })
      const rate = Number(a?.meta.sample_rate)
      const mismatch =
        !a ||
        !b ||
        !rate ||
        ['sample_rate', 'duration', 'channels', 'shape', 'offset', 'layout'].some(
          (key) => JSON.stringify(a.meta[key]) !== JSON.stringify(b.meta[key]),
        )
      setError(mismatch)
      if (mismatch) return
      const decode = async (audio: NonNullable<CompareFrame['audio']>) => {
        const data = await audio.load(time, audio.initialBatch ?? 0, controller.signal)
        if (!data.window) throw new Error(data.diagnostics.join('; '))
        // Decoding detaches its input. The values cache still owns this window on reset.
        return new OfflineAudioContext(1, 1, rate).decodeAudioData(data.window.slice(0))
      }
      void Promise.all([decode(a), decode(b)])
        .then(([left, right]) => {
          if (controller.signal.aborted) return
          if (left.length !== right.length || left.numberOfChannels !== right.numberOfChannels) {
            setError(true)
            return
          }
          setBuffers([left, right])
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true)
        })
    }),
  )
  createEffect(() => {
    const pair = buffers(),
      side = selected()
    canvas.width = 1024
    canvas.height = 384
    const pen = canvas.getContext('2d')!
    if (!pair) return
    pair.forEach((buffer, row) => {
      pen.strokeStyle = row === side || side === 2 ? defaultTokens.colors.pressedIcon : defaultTokens.colors.swatchCheckerAlt
      pen.beginPath()
      const halfTrack = canvas.height / pair.length / 2
      const center = (row * 2 + 1) * halfTrack
      for (let x = 0; x < canvas.width; x++) {
        let peak = 0
        for (let c = 0; c < buffer.numberOfChannels; c++) {
          const data = buffer.getChannelData(c)
          for (let i = Math.floor((x * data.length) / canvas.width); i < ((x + 1) * data.length) / canvas.width; i++)
            peak = Math.max(peak, Math.abs(data[i]!))
        }
        const height = Math.max(pen.lineWidth, peak * halfTrack)
        pen.moveTo(x, center - height)
        pen.lineTo(x, center + height)
      }
      pen.stroke()
    })
  })
  // Both sources start on the same audio clock. A switch changes gains only.
  createEffect(() => {
    const pair = buffers()
    if (!pair || !playing()) return
    const clock = (context ??= new AudioContext({ sampleRate: pair[0]!.sampleRate }))
    void clock.resume()
    began = clock.currentTime + 0.01
    const gains = pair.map((buffer) => {
      const node = clock.createBufferSource(),
        gain = clock.createGain()
      node.buffer = buffer
      node.connect(gain).connect(clock.destination)
      node.start(began, offset)
      onCleanup(() => {
        node.onended = null
        node.stop()
        node.disconnect()
        gain.disconnect()
      })
      return { node, gain }
    })
    gains[0]!.node.onended = () => {
      offset = 0
      setPlaying(false)
    }
    createEffect(() => {
      const side = selected(),
        now = clock.currentTime
      gains[0]!.gain.gain.setValueAtTime(side === 1 ? 0 : 1, now)
      gains[1]!.gain.gain.setValueAtTime(side === 2 ? -1 : side, now)
    })
  })
  return (
    <>
      <CanvasEditorPicture
        loading={!error() && !buffers()}
        message={error() ? message('inNodeCompare.audioError') : undefined}
      >
        <canvas ref={canvas} role="img" aria-label={message('inNodeCompare.waves')} />
      </CanvasEditorPicture>
      <CanvasEditorControls measured={props.measured}>
        <CanvasEditorLine>
          <CanvasEditorChoice
            label={message('inNodeCompare.listen')}
            options={labels()}
            value={labels()[selected()]!}
            onChange={(label) => select(labels().indexOf(label))}
          />
          <CanvasEditorButtons
            buttons={[
              {
                label: message(playing() ? 'audioPreview.pause' : 'audioPreview.play'),
                disabled: !buffers(),
                onClick: () => {
                  if (context && playing()) offset += Math.max(0, context.currentTime - began)
                  setPlaying(!playing())
                },
              },
            ]}
          />
        </CanvasEditorLine>
        <CanvasEditorLine>
          <CompareNumber
            initial={0}
            label={message('inNodeCompare.window')}
            min={0}
            max={Math.max(0, duration() - 0.001)}
            step={0.01}
            precision={2}
            value={start()}
            onChange={setStart}
          />
        </CanvasEditorLine>
      </CanvasEditorControls>
    </>
  )
}
