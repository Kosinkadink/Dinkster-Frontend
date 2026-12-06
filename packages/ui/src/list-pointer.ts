import { createSignal } from 'solid-js'

/** Pointer candidates follow scrolling without asking the list to reveal them. */
export function createListPointer(onHighlight: (index: number) => void) {
  const [visible, setVisible] = createSignal(true)
  const [shouldReveal, setShouldReveal] = createSignal(true)
  let pointer: { x: number; y: number } | undefined
  const highlight = (index: number) => {
    setShouldReveal(false)
    setVisible(true)
    onHighlight(index)
  }
  return {
    visible,
    shouldReveal,
    keyboard: () => {
      setShouldReveal(true)
      setVisible(true)
    },
    move: (event: PointerEvent, index: number) => {
      pointer = { x: event.clientX, y: event.clientY }
      highlight(index)
    },
    wheel: (event: MouseEvent) => {
      pointer = { x: event.clientX, y: event.clientY }
      setShouldReveal(false)
    },
    leave: () => {
      pointer = undefined
    },
    scroll: (list: HTMLElement) => {
      if (shouldReveal()) return
      const row =
        pointer === undefined
          ? null
          : document
              .elementFromPoint(pointer.x, pointer.y)
              ?.closest('[role="option"]')
      const options = [...list.querySelectorAll('[role="option"]')]
      const index = row ? options.indexOf(row) : -1
      if (index >= 0 && row?.getAttribute('aria-disabled') !== 'true')
        highlight(index)
      else setVisible(false)
    },
  }
}
