import { createEffect, createSignal, onCleanup, onMount } from 'solid-js'

let textContext: CanvasRenderingContext2D | null | undefined
let fontsReady: Promise<FontFaceSet> | undefined

/** Keep the extension and its preceding six characters when a name is clipped. */
export function FileName(props: {
  readonly value: string
  readonly class?: string
}) {
  const [visible, setVisible] = createSignal(props.value)
  let element!: HTMLSpanElement
  let available = 0
  const measure = () => {
    if (!element.isConnected) return
    if (!available) {
      setVisible(props.value)
      return
    }
    textContext ??= document.createElement('canvas').getContext('2d')
    const context = textContext
    if (!context) return
    context.font = getComputedStyle(element).font
    const width = (value: string) => context.measureText(value).width
    if (width(props.value) <= available) {
      setVisible(props.value)
      return
    }
    const characters = [
      ...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
        props.value,
      ),
    ]
    const extension = props.value.lastIndexOf('.')
    const extensionIndex =
      extension > 0
        ? characters.findIndex((part) => part.index === extension)
        : characters.length
    const split = Math.max(0, extensionIndex - 6)
    const suffix = characters
      .slice(split)
      .map((part) => part.segment)
      .join('')
    let low = 0
    let high = split
    const text = (count: number) =>
      `${characters
        .slice(0, count)
        .map((part) => part.segment)
        .join('')}...${suffix}`
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (width(text(middle)) <= available) low = middle
      else high = middle - 1
    }
    setVisible(text(low))
  }
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      available = entry?.contentRect.width ?? 0
      measure()
    })
    observer.observe(element)
    // Reading fonts.ready flushes layout; share it across mounted names.
    void (fontsReady ??= document.fonts?.ready)?.then(measure)
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    props.value
    queueMicrotask(measure)
  })
  return (
    <span
      ref={element}
      class={`asset-file-name${props.class ? ` ${props.class}` : ''}`}
      data-tooltip-label={visible() !== props.value ? props.value : undefined}
      dir="auto"
    >
      {visible()}
    </span>
  )
}
