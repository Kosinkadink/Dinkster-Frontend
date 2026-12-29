import { Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { ProductIconButton } from '@dinkster/ui'
import Volume1 from 'lucide-solid/icons/volume-1'
import Volume2 from 'lucide-solid/icons/volume-2'
import VolumeX from 'lucide-solid/icons/volume-x'
import { ProductSlider } from '@dinkster/ui'
import { useAppMessage } from './locale.js'

/**
 * A preview's Volume button opens its slider and mute button. Unmuting
 * restores the level before muting or dragging to zero; outside presses
 * and Escape close it.
 */
export function MediaVolume(props: { readonly value: number; readonly unmutedValue?: number; readonly onInput: (value: number) => void; readonly disabled?: boolean }) {
  const message = useAppMessage()
  const [open, setOpen] = createSignal(false)
  let previousVolume = props.value > 0 ? props.value : 1
  let root: HTMLDivElement | undefined
  let button: HTMLButtonElement | undefined
  let popup: HTMLDivElement | undefined
  createEffect(() => {
    if (!open()) return
    const onPicture = root?.closest('.dinkster-canvas-editor-picture')
    if (root && (onPicture || root.closest('.dinkster-canvas-editor-controls')) && popup) {
      const owner = root
      const surface = popup
      const transport = onPicture && owner.closest('.media-player-row')
      surface.setAttribute('popover', 'manual')
      surface.showPopover()
      const place = (): void => {
        const anchor = owner.getBoundingClientRect()
        const scale = anchor.width / owner.offsetWidth
        const gap = parseFloat(getComputedStyle(surface).getPropertyValue('--dinkster-space-4')) * scale
        surface.style.scale = String(scale)
        const width = surface.offsetWidth * scale
        const above = (transport?.getBoundingClientRect().top ?? anchor.top) - gap - surface.offsetHeight * scale
        const left = onPicture ? anchor.left : anchor.right - width
        surface.style.left = `${Math.max(gap, Math.min(left, window.innerWidth - gap - width))}px`
        surface.style.top = `${onPicture && above >= gap ? above : anchor.bottom + gap}px`
      }
      let frame = 0
      const follow = (): void => { place(); frame = requestAnimationFrame(follow) }
      follow()
      onCleanup(() => { cancelAnimationFrame(frame); surface.hidePopover() })
    }
    const outside = (event: PointerEvent): void => {
      if (!root?.contains(event.target as Node | null)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    onCleanup(() => document.removeEventListener('pointerdown', outside, true))
  })
  return (
    <div ref={root} class="media-volume" onKeyDown={(event) => {
      if (event.key !== 'Escape' || !open()) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      button?.focus()
    }}>
      <ProductIconButton ref={button} fill="outline" label={message('mediaPlayer.volume')}
        disabled={props.disabled}
        icon={props.value <= 0 ? VolumeX : props.value < 0.5 ? Volume1 : Volume2}
        aria-expanded={open()} onClick={() => setOpen(!open())} />
      <Show when={open()}>
        <div ref={popup} class="media-volume-popup">
          <ProductIconButton fill="outline" label={message(props.value <= 0 ? 'mediaPlayer.unmute' : 'mediaPlayer.mute')}
            disabled={props.disabled} icon={props.value <= 0 ? VolumeX : Volume2}
            onClick={() => {
              if (props.value > 0) previousVolume = props.value
              props.onInput(props.value <= 0 ? props.unmutedValue ?? previousVolume : 0)
            }} />
          <ProductSlider ariaLabel={message('mediaPlayer.volume')} disabled={props.disabled === true} min={0} max={1} step={0.01} value={props.value} onInput={props.onInput}
            onCommit={(value, previous) => {
              if (value > 0) previousVolume = value
              else if (previous > 0) previousVolume = previous
            }} />
        </div>
      </Show>
    </div>
  )
}

/**
 * Presses `action` once on pointer down, then again while the pointer stays
 * down, each time `ready` allows, so holding a step button keeps stepping.
 */
export function holdToRepeat(action: () => void, ready: () => boolean): {
  readonly onPointerDown: (event: PointerEvent) => void
  readonly onClick: (event: MouseEvent) => void
} {
  let timer: ReturnType<typeof setTimeout> | undefined
  let held = false
  const stop = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    document.removeEventListener('pointerup', stop, true)
    document.removeEventListener('pointercancel', stop, true)
  }
  const tick = (): void => {
    if (ready()) action()
    timer = setTimeout(tick, 80)
  }
  onCleanup(stop)
  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return
      stop()
      held = true
      action()
      document.addEventListener('pointerup', stop, true)
      document.addEventListener('pointercancel', stop, true)
      timer = setTimeout(tick, 400)
    },
    // A pointer press already stepped; keyboard presses arrive only as clicks.
    onClick: (event) => {
      if (held && event.detail > 0) { held = false; return }
      held = false
      action()
    },
  }
}
