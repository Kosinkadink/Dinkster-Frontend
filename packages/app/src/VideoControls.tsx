import { Show, type JSX } from 'solid-js'
import { ProductIconButton } from '@dinkster/ui'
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

export function VideoControls(props: {
  readonly playing: boolean
  readonly disabled: boolean
  readonly time: JSX.Element
  readonly detail?: string | undefined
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
  const previous = holdToRepeat(() => props.step?.onStep(-1), () => props.step?.previousDisabled === false)
  const next = holdToRepeat(() => props.step?.onStep(1), () => props.step?.nextDisabled === false)
  return <div class="media-player-row" onKeyDown={(event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || !props.step) return
    if (event.key !== ',' && event.key !== '.') return
    event.preventDefault(); event.stopPropagation()
    const forward = event.key === '.'
    if (!(forward ? props.step.nextDisabled : props.step.previousDisabled)) props.step.onStep(forward ? 1 : -1)
  }}>
    <ProductIconButton fill="outline" disabled={props.disabled} icon={props.playing ? Pause : Play}
      label={message(props.playing ? 'videoPreview.pauseLabel' : 'videoPreview.playLabel')} onClick={props.onPlayPause} />
    <Show when={props.onVolumeInput}>{(onInput) =>
      <MediaVolume value={props.volume ?? 0} unmutedValue={props.unmutedVolume} onInput={onInput()} />
    }</Show>
    <span class="media-player-time" data-testid="video-timing">{props.time}</span>
    <Show when={props.detail}><span class="video-preview-detail">{props.detail}</span></Show>
    <Show when={props.target}><span role="status" aria-busy="true">{message('videoPreview.stepping')}</span></Show>
    <span class="media-player-gap" />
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
