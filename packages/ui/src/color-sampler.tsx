import { colorCode, parseColorText } from '@dinkster/widgets'
import Pipette from 'lucide-solid/icons/pipette'
import ImageIcon from 'lucide-solid/icons/image'
import { Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { ProductButton } from './controls.js'
import { formatProductString, useProductStrings } from './strings.js'

/** One exact input frame. A displayed thumbnail is never a pixel source. */
export interface ColorImageSource {
  readonly inputId: string
  readonly frame: number
  current(): boolean
  load(signal: AbortSignal): Promise<ImageData | undefined>
}

type ScreenPicker = new () => { open(options: { signal: AbortSignal }): Promise<{ sRGBHex: string }> }

export function ColorSampler(props: {
  disabled?: boolean | undefined
  imageSource?: ColorImageSource | undefined
  onSample: (rgb: string) => void
  register?: ((control: 'sample' | 'image', element: HTMLButtonElement) => void) | undefined
}) {
  const strings = useProductStrings()
  const native = window.isSecureContext ? (window as Window & { EyeDropper?: ScreenPicker }).EyeDropper : undefined
  const [screen, setScreen] = createSignal(typeof native === 'function')
  const [hint, setHint] = createSignal('')
  const [pixels, setPixels] = createSignal<ImageData>()
  let layer!: HTMLDivElement
  let picture!: HTMLCanvasElement
  let request: AbortController | undefined
  let source: ColorImageSource | undefined
  let previous: Element | null
  const close = () => {
    request?.abort()
    request = undefined
    source = undefined
    setPixels(undefined)
    if (layer.matches(':popover-open')) layer.hidePopover()
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    previous = null
  }
  onCleanup(() => request?.abort())
  createEffect(() => {
    const available = props.imageSource
    if (props.disabled && request) close()
    else if (source && source !== available) {
      request?.abort()
      setPixels(undefined)
      setHint(strings.colorImageUnavailable)
    }
  })
  const finish = (rgb: string) => {
    close()
    if (!props.disabled) props.onSample(rgb)
  }
  const start = async (image?: ColorImageSource) => {
    if (request || props.disabled) return
    previous = document.activeElement
    request = new AbortController()
    const { signal } = request
    if (!image && screen() && native) {
      // open must run during the activating click. Some desktop builds return
      // rgba(..., 0) rather than hex; the sample never owns the field's alpha.
      try {
        const result = await new native().open({ signal })
        if (signal.aborted) return
        const rgb = parseColorText(result.sRGBHex)
        if (rgb) return finish(colorCode({ ...rgb, a: 255 }))
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof DOMException && error.name === 'AbortError') return close()
      }
      setScreen(false)
    }
    source = image
    setHint(image ? strings.loading : strings.colorCanvasHint)
    layer.showPopover()
    layer.focus({ preventScroll: true })
    if (!image) return
    const data = image.current() ? await image.load(signal).catch(() => undefined) : undefined
    if (signal.aborted) return
    if (!data || !image.current() || image !== props.imageSource) return setHint(strings.colorImageUnavailable)
    setPixels(data)
    setHint(formatProductString(strings.colorImageHint, { input: image.inputId, frame: image.frame + 1 }))
  }
  const sample = (event: MouseEvent) => {
    event.stopPropagation()
    const { clientX, clientY } = event
    // Only read the hit surface, never a graph hidden under another control.
    const canvas = source ? event.target : document.elementsFromPoint(clientX, clientY).find(el => !layer.contains(el))
    if (!(canvas instanceof HTMLCanvasElement)) {
      if (!source) setHint(strings.colorCanvasMiss)
      return
    }
    const box = canvas.getBoundingClientRect()
    const x = Math.floor((clientX - box.left) * canvas.width / box.width)
    const y = Math.floor((clientY - box.top) * canvas.height / box.height)
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return
    let rgb: Uint8ClampedArray | undefined
    if (source) {
      if (source !== props.imageSource || !source.current()) {
        setPixels(undefined)
        setHint(strings.colorImageUnavailable)
        return
      }
      const data = pixels()
      if (canvas !== picture || !data) return
      const offset = (y * data.width + x) * 4
      rgb = data.data.subarray(offset, offset + 3)
    } else {
      try {
        const pixel = canvas.getContext('2d')?.getImageData(x, y, 1, 1).data
        if (pixel?.[3]) rgb = pixel
      } catch { /* Cross-origin or transferred canvases are unreadable. */ }
    }
    if (!rgb) return setHint(strings.colorCanvasMiss)
    finish(colorCode({ r: rgb[0]!, g: rgb[1]!, b: rgb[2]!, a: 255 }))
  }
  return <div class="dinkster-color-sampler">
    <ProductButton ref={el => props.register?.('sample', el)} density="panel" icon={Pipette}
      disabled={props.disabled === true} onPointerDown={event => event.preventDefault()} onClick={() => void start()}>
      {screen() ? strings.colorPickScreen : strings.colorPickCanvas}
    </ProductButton>
    <Show when={props.imageSource}>{image =>
      <ProductButton ref={el => props.register?.('image', el)} density="panel" icon={ImageIcon}
        disabled={props.disabled === true} onPointerDown={event => event.preventDefault()} onClick={() => void start(image())}>
        {strings.colorPickImage}
      </ProductButton>
    }</Show>
    <div ref={layer} popover="manual" class="dinkster-color-sampling" tabindex="-1"
      onPointerDown={event => event.stopPropagation()} onClick={sample}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Escape') { event.preventDefault(); close() }
        if (event.key === 'Tab') { event.preventDefault(); layer.querySelector('button')?.focus() }
      }}>
      <div class="dinkster-color-sampling-hint" onClick={event => event.stopPropagation()}>
        <span role="status">{hint()}</span>
        <ProductButton density="panel" onClick={close}>{strings.cancel}</ProductButton>
      </div>
      <Show when={pixels()} keyed>{data => <div class="dinkster-color-original">
        <canvas ref={el => {
          picture = el
          el.width = data.width
          el.height = data.height
          el.getContext('2d')!.putImageData(data, 0, 0)
        }} aria-label={strings.colorPickImage} />
      </div>}</Show>
    </div>
  </div>
}
