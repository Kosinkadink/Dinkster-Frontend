import { Show, createEffect, createSignal, on, onCleanup, onMount, type JSX } from 'solid-js'
import { formatMediaClock, formatMediaTimestamp, ProductIconButton, scheduleMeasurement } from '@dinkster/ui'
import Pause from 'lucide-solid/icons/pause'
import Maximize from 'lucide-solid/icons/maximize'
import Minimize from 'lucide-solid/icons/minimize'
import Play from 'lucide-solid/icons/play'
import Repeat from 'lucide-solid/icons/repeat'
import SkipBack from 'lucide-solid/icons/skip-back'
import SkipForward from 'lucide-solid/icons/skip-forward'
import { MediaVolume, holdToRepeat } from './MediaVolume.js'
import { useAppMessage } from './locale.js'
import type { FrameTarget } from './frame-steps.js'
import type { VideoInspection } from './video-preview.js'

export function createVideoOverlay(playing: () => boolean) {
  const [touch, setTouch] = createSignal(globalThis.matchMedia?.('(hover: none)').matches === true)
  const [idle, setIdle] = createSignal(false)
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  const reveal = () => {
    setIdle(false)
    clearTimeout(hideTimer)
    if (playing()) hideTimer = setTimeout(() => setIdle(true), 1800)
  }
  createEffect(on(playing, reveal))
  onCleanup(() => clearTimeout(hideTimer))
  return {
    reveal,
    enter(event: PointerEvent) { setTouch(event.pointerType === 'touch'); reveal() },
    state: (fullscreen = false) => idle() ? 'idle' : touch() || fullscreen ? 'shown' : 'hover',
  }
}

export function VideoControls(props: {
  readonly seekBar?: JSX.Element
  readonly playing: boolean
  readonly disabled: boolean
  readonly position: number
  readonly duration: number
  readonly inspection: VideoInspection | undefined
  readonly frame: number | undefined
  readonly precise: boolean
  readonly loading?: boolean
  readonly target: FrameTarget | undefined
  readonly onPlayPause: () => void
  readonly fullscreen?: boolean
  readonly onFullscreen?: (() => void) | undefined
  readonly step?: {
    readonly timingKnown: boolean | undefined
    readonly previousDisabled: boolean
    readonly nextDisabled: boolean
    readonly onStep: (delta: -1 | 1) => void
  } | undefined
  readonly loop: boolean
  readonly onLoop: () => void
  readonly volume?: number | undefined
  readonly unmutedVolume: number
  readonly onVolumeInput?: ((value: number) => void) | undefined
}) {
  const message = useAppMessage()
  const clock = () => `${props.precise ? formatMediaTimestamp(props.position) : formatMediaClock(props.position, props.duration)} / ${formatMediaClock(props.duration, props.duration)}`
  const clockReserve = () => `${formatMediaTimestamp(props.duration)} / ${formatMediaClock(props.duration, props.duration)}`
  const frameText = (reserve = false) => {
    const { fps, frameCount: count, frameCountKind, canSelectFrame } = props.inspection ?? {}
    const approximate = !['exact', 'header', 'decoded'].includes(frameCountKind ?? '')
    if (reserve) {
      const frame = Math.max((props.frame ?? -1) + 1, count ?? 0, Math.ceil(props.duration * (fps ?? 0)))
      if (!frame) return
      if (!count) return message('videoPreview.estimatedFrame', { frame })
      return message(approximate ? 'videoPreview.estimatedPair' : 'videoPreview.estimatedFrameOf', { frame, count })
    }
    if (props.frame !== undefined && canSelectFrame) {
      const frame = props.frame + 1
      return count === undefined ? message('videoPreview.frame', { frame })
        : message(approximate ? 'videoPreview.frameOfAbout' : 'videoPreview.frameOf', { frame, count })
    }
    // A nominal rate cannot identify an exact frame on a variable-rate timeline.
    if (!fps || props.playing || props.target) return
    const frame = (props.frame ?? Math.max(0, Math.floor(props.position * fps + 1e-6))) + 1
    if (!count) return message('videoPreview.estimatedFrame', { frame })
    if (approximate) return message('videoPreview.estimatedPair', { frame, count })
    return message('videoPreview.estimatedFrameOf', { frame: Math.min(frame, count), count })
  }
  const [stacked, setStacked] = createSignal(false)
  let slot!: HTMLElement, labels!: HTMLElement, gap!: HTMLElement
  onMount(() => {
    if (typeof ResizeObserver === 'undefined') return
    // The gap occupies the same space between buttons when the labels move up.
    const measure = () => {
      const wrap = labels.offsetWidth > (stacked() ? gap : slot).clientWidth
      return () => setStacked(wrap)
    }
    const observer = new ResizeObserver(() => scheduleMeasurement(measure))
    for (const element of [slot, labels, gap]) observer.observe(element)
    onCleanup(() => observer.disconnect())
  })
  const previous = holdToRepeat(() => props.step?.onStep(-1), () => props.step?.previousDisabled === false)
  const next = holdToRepeat(() => props.step?.onStep(1), () => props.step?.nextDisabled === false)
  return <div class="media-player-row" data-stacked={stacked()} onKeyDown={(event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || !props.step) return
    if (event.key !== ',' && event.key !== '.') return
    event.preventDefault(); event.stopPropagation()
    const forward = event.key === '.'
    if (!(forward ? props.step.nextDisabled : props.step.previousDisabled)) props.step.onStep(forward ? 1 : -1)
  }}>
    {props.seekBar}
    <ProductIconButton fill="outline" disabled={props.disabled} icon={props.playing ? Pause : Play}
      label={message(props.playing ? 'videoPreview.pauseLabel' : 'videoPreview.playLabel')} onClick={props.onPlayPause} />
    <Show when={props.onVolumeInput}>{(onInput) =>
      <MediaVolume value={props.volume ?? 0} unmutedValue={props.unmutedVolume} onInput={onInput()} />
    }</Show>
    <span ref={slot} class="video-preview-timing"><span ref={labels} class="video-preview-labels">
      <span class="video-preview-label" data-clock={props.frame === undefined}>
        <span class="video-preview-reserve" aria-hidden="true" data-reserve={props.frame === undefined ? clockReserve() : frameText(true)} />
        <Show when={!props.loading} fallback={<span role="status">{message('videoPreview.loading')}</span>}>
          <span class="media-player-time" data-testid="video-timing">{props.frame === undefined ? clock() : frameText()}</span>
        </Show>
      </span>
      <Show when={props.frame === undefined ? frameText(true) : clockReserve()}>{reserve => <span class="video-preview-label" data-clock={props.frame !== undefined}>
        <span class="video-preview-reserve" aria-hidden="true" data-reserve={reserve()} />
        <span>{!props.loading && (props.frame === undefined ? frameText() : clock())}</span>
      </span>}</Show>
      <Show when={props.target}><span role="status" aria-busy="true">{message('videoPreview.stepping')}</span></Show>
    </span></span>
    <span ref={gap} class="media-player-gap" />
    <Show when={props.step}>
      <ProductIconButton fill="outline" data-frame-step="" label={message('videoPreview.previousFrame')} icon={SkipBack}
        data-tooltip-label={message(props.step?.timingKnown === false ? 'videoPreview.noFrameSteps' : 'videoPreview.previousFrame')}
        data-tooltip-shortcut={props.step?.timingKnown ? ',' : undefined}
        disabled={props.step?.previousDisabled} onPointerDown={previous.onPointerDown} onClick={previous.onClick} />
      <ProductIconButton fill="outline" data-frame-step="" label={message('videoPreview.nextFrame')} icon={SkipForward}
        data-tooltip-label={message(props.step?.timingKnown === false ? 'videoPreview.noFrameSteps' : 'videoPreview.nextFrame')}
        data-tooltip-shortcut={props.step?.timingKnown ? '.' : undefined}
        disabled={props.step?.nextDisabled} onPointerDown={next.onPointerDown} onClick={next.onClick} />
    </Show>
    <ProductIconButton data-toggle="" fill="outline" label={message('videoPreview.loopLabel')} icon={Repeat} aria-pressed={props.loop} onClick={props.onLoop} />
    <Show when={props.onFullscreen}>{(toggle) =>
      <ProductIconButton fill="outline" icon={props.fullscreen ? Minimize : Maximize}
        label={message(props.fullscreen ? 'videoPreview.exitFullscreen' : 'videoPreview.fullscreen')} onClick={toggle()} />
    }</Show>
  </div>
}
